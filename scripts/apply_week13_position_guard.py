#!/usr/bin/env python3
"""Ayla Vault Week 13 / Stage A. Explicit opt-in only; backup and exact source assertions."""
from pathlib import Path
from datetime import datetime, timezone
import argparse
import difflib
import sys

p = argparse.ArgumentParser()
p.add_argument('--apply', action='store_true', help='Write only after creating timestamped backup')
p.add_argument('--file', default='programs/simple_vault/src/lib.rs', help='Source file relative to current working directory')
args = p.parse_args()
source = Path(args.file)
if not source.is_file():
    sys.exit(f'ERROR: source file missing: {source}')
original = source.read_text(encoding='utf-8')


def replace_once(content: str, old: str, new: str, label: str) -> str:
    if content.count(old) != 1:
        sys.exit(f'STOP: expected exactly one {label} in source, found {content.count(old)}. Nothing changed.')
    return content.replace(old, new, 1)

if 'pub struct PositionGuard {' in original:
    sys.exit('STOP: PositionGuard appears to be installed already. Nothing changed.')
if 'pub fn initialize_position_guard(' in original:
    sys.exit('STOP: initialize_position_guard appears already. Nothing changed.')

content = original
old = '''    pub fn sync_vault(ctx: Context<SyncVault>) -> Result<()> {
        let a = ctx.accounts;
        require!(a.vault_state.in_market, VaultError::NotInMarket);
        require_keys_neq!(a.vault_state.token_mint_b, Pubkey::default(), VaultError::PairNotConfigured);
        require!(a.vault_token_account_b.amount == 0, VaultError::TokenBNotZero);
        a.vault_state.total_tokens = a.vault_token_account_a.amount;
'''
new = '''    pub fn sync_vault(ctx: Context<SyncVault>) -> Result<()> {
        let a = ctx.accounts;
        require!(a.vault_state.in_market, VaultError::NotInMarket);
        require_keys_neq!(a.vault_state.token_mint_b, Pubkey::default(), VaultError::PairNotConfigured);
        // Week 13: a separate PDA records the NFT owned by this Vault.
        // Never unlock withdrawals while a position is still open.
        require_position_closed(&a.position_guard)?;
        require!(a.vault_token_account_b.amount == 0, VaultError::TokenBNotZero);
        a.vault_state.total_tokens = a.vault_token_account_a.amount;
'''
content = replace_once(content, old, new, 'sync_vault body')
old = '''    pub fn initialize_reserve(_ctx: Context<InitializeReserve>) -> Result<()> {
'''
new = '''    /// Week 13 / Stage A: create a position registry without resizing VaultState.
    /// Create once for each VaultState; future Raydium CPI instructions will
    /// atomically set active=true on open and false only after position close.
    pub fn initialize_position_guard(ctx: Context<InitializePositionGuard>) -> Result<()> {
        // Allow initialization even if Week-12 Vault is already in_market.
        // Otherwise a previous in-flight swap could become unrecoverable.
        require_keys_neq!(
            ctx.accounts.vault_state.token_mint_b,
            Pubkey::default(),
            VaultError::PairNotConfigured
        );
        let guard = &mut ctx.accounts.position_guard;
        guard.vault_state = ctx.accounts.vault_state.key();
        guard.pool = AYLA_WEEK11_POOL;
        guard.position_nft_mint = Pubkey::default();
        guard.personal_position = Pubkey::default();
        guard.active = false;
        guard.bump = ctx.bumps.position_guard;
        msg!("PositionGuard created: {}", guard.key());
        Ok(())
    }

    pub fn initialize_reserve(_ctx: Context<InitializeReserve>) -> Result<()> {
'''
content = replace_once(content, old, new, 'initialize_reserve insertion')
old = '''/// Week 12 recovery. Only vault admin may synchronize after all Token B is gone.
#[derive(Accounts)]
pub struct SyncVault<'info> {
'''
new = '''/// Set up the dedicated guard PDA once without changing the existing
/// VaultState (which is already deployed and funded in Devnet).
#[derive(Accounts)]
pub struct InitializePositionGuard<'info> {
    #[account(has_one = admin,
        seeds = [b"vault", vault_state.token_mint.as_ref()], bump = vault_state.bump)]
    pub vault_state: Account<'info, VaultState>,
    #[account(init, payer = admin, space = 8 + PositionGuard::INIT_SPACE,
        seeds = [b"position_guard", vault_state.key().as_ref()], bump)]
    pub position_guard: Account<'info, PositionGuard>,
    #[account(mut)]
    pub admin: Signer<'info>,
    pub system_program: Program<'info, System>,
}

/// Week 13 recovery: cannot unlock while position is open.
#[derive(Accounts)]
pub struct SyncVault<'info> {
'''
content = replace_once(content, old, new, 'SyncVault account declaration')
old = '''pub struct SyncVault<'info> {
    #[account(mut, has_one = admin, has_one = vault_token_account_b,
        seeds = [b"vault", vault_state.token_mint.as_ref()], bump = vault_state.bump)]
    pub vault_state: Box<Account<'info, VaultState>>,
'''
new = '''pub struct SyncVault<'info> {
    #[account(mut, has_one = admin, has_one = vault_token_account_b,
        seeds = [b"vault", vault_state.token_mint.as_ref()], bump = vault_state.bump)]
    pub vault_state: Box<Account<'info, VaultState>>,
    #[account(has_one = vault_state,
        seeds = [b"position_guard", vault_state.key().as_ref()], bump = position_guard.bump)]
    pub position_guard: Account<'info, PositionGuard>,
'''
content = replace_once(content, old, new, 'SyncVault guarded PDA')
old = '''#[account]
#[derive(InitSpace)]
pub struct UserCard {
'''
new = '''/// Stage A: only a registry. It does NOT pretend that a Raydium position
/// was opened. Stage B must atomically mark the actual CPI-owned NFT here.
/// Separate PDA prevents changing any existing VaultState account size.
#[account]
#[derive(InitSpace)]
pub struct PositionGuard {
    pub vault_state: Pubkey,
    pub pool: Pubkey,
    pub position_nft_mint: Pubkey,
    pub personal_position: Pubkey,
    pub active: bool,
    pub bump: u8,
}

fn require_position_closed(guard: &PositionGuard) -> Result<()> {
    require!(!guard.active, VaultError::ActiveClmmPosition);
    Ok(())
}

#[cfg(test)]
mod week13_position_guard_tests {
    use super::*;

    fn example_guard(active: bool) -> PositionGuard {
        PositionGuard {
            vault_state: Pubkey::default(),
            pool: AYLA_WEEK11_POOL,
            position_nft_mint: Pubkey::default(),
            personal_position: Pubkey::default(),
            active,
            bump: 255,
        }
    }

    #[test]
    fn closed_position_allows_sync_gate() {
        assert!(require_position_closed(&example_guard(false)).is_ok());
    }

    #[test]
    fn open_position_blocks_sync_gate() {
        assert!(require_position_closed(&example_guard(true)).is_err());
    }
}

#[account]
#[derive(InitSpace)]
pub struct UserCard {
'''
content = replace_once(content, old, new, 'PositionGuard state before UserCard')
old = '''    #[msg("All Token B must be swapped back to Token A first")]
    TokenBNotZero,
'''
new = '''    #[msg("All Token B must be swapped back to Token A first")]
    TokenBNotZero,
    #[msg("CLMM position is still open; close it before synchronizing the Vault")]
    ActiveClmmPosition,
'''
content = replace_once(content, old, new, 'VaultError ActiveClmmPosition')

# Check hard security invariants and that VaultState existing layout is untouched.
assert 'pub fn initialize_position_guard' in content
assert 'require_position_closed(&a.position_guard)?;' in content
assert 'pub struct PositionGuard {' in content
state_before = original.split('pub struct VaultState {', 1)[1].split('\n}', 1)[0]
state_after = content.split('pub struct VaultState {', 1)[1].split('\n}', 1)[0]
assert state_before == state_after, 'STOP: VaultState layout changed'

if not args.apply:
    lines = list(difflib.unified_diff(original.splitlines(), content.splitlines(), fromfile='lib.rs (current)', tofile='lib.rs (week13 guard)', lineterm=''))
    print('\n'.join(lines[:220]))
    print(f'\nPREVIEW ONLY: {len(lines)} diff lines. VaultState layout unchanged. Nothing written.')
    print('To apply: python3 scripts/apply_week13_position_guard.py --apply')
    sys.exit(0)

stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')
backup = source.with_name(f'{source.name}.week13-before-{stamp}.bak')
if backup.exists():
    sys.exit('STOP: backup already exists. Nothing changed.')
backup.write_text(original, encoding='utf-8')
source.write_text(content, encoding='utf-8')
print('OK: PositionGuard PDA added; sync_vault now refuses active positions.')
print('OK: Rust unit tests added for open/closed position gate.')
print('OK: VaultState layout unchanged; no Devnet transaction, no keys read.')
print('BACKUP:', backup)
print('NEXT: anchor build; anchor idl build --out /tmp/ayla-week13-guard-idl.json')
