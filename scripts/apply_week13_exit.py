#!/usr/bin/env python3
"""Stage C for existing Ayla Vault Stage B: decrease/collect/close via Raydium CPI.
Preview by default; --apply writes backup and patched lib.rs.
No RPC calls or transactions; do not deploy until full integration test passes.
"""
from pathlib import Path
from datetime import datetime, timezone
import argparse, difflib, hashlib, sys
ap=argparse.ArgumentParser()
ap.add_argument('--apply', action='store_true')
ap.add_argument('--file',default='programs/simple_vault/src/lib.rs')
args=ap.parse_args()
p=Path(args.file)
if not p.exists(): sys.exit('STOP: lib.rs not found; run from Ayla project root')
old=p.read_text(); s=old
if 'pub fn decrease_clmm_position(' in s:sys.exit('STOP: Stage C already installed, not reapplying')
for t in ['pub fn open_clmm_position(', 'pub struct PositionGuard {', 'pub struct OpenClmmPosition', 'pub fn sync_vault(']:
 if t not in s:sys.exit('STOP: missing Stage B anchor '+t)
def repl_once(a,b,description):
 global s
 if s.count(a)!=1:sys.exit('STOP: expected exactly one '+description+f', found {s.count(a)}')
 s=s.replace(a,b,1)

new_consts='''// Discriminators match Anchor SHA256(global:<name>) first 8 bytes.
const DECREASE_LIQUIDITY_V2_DISCRIMINATOR: [u8; 8] = [58, 127, 188, 62, 79, 82, 196, 96];
const CLOSE_POSITION_DISCRIMINATOR: [u8; 8] = [123, 134, 81, 0, 49, 68, 98, 98];
'''
# Compute known discriminators programmatically at generation time to prevent typo.
for nm, disc in [('decrease_liquidity_v2',[58, 127, 188, 62, 79, 82, 196, 96]),('close_position',[123,134,81,0,49,68,98,98])]:
 true=list(hashlib.sha256(('global:'+nm).encode()).digest()[:8]);
 if disc!=true:sys.exit(f'STOP: wrong discriminator for {nm}: expected {true}; update script')

repl_once('''#[program]
pub mod simple_vault {''',new_consts+'''\n#[program]
pub mod simple_vault {''','program marker')

functions=r'''    /// Week 13: remove some or all liquidity from Vault-owned CLMM position.
    /// Raydium DecreaseLiquidityV2 automatically transfers accrued fees to
    /// recipient Vault PDA reserve accounts; it does not close the NFT.
    pub fn decrease_clmm_position(
        ctx: Context<DecreaseClmmPosition>,
        liquidity: u128,
        amount_0_min: u64, // TVB
        amount_1_min: u64, // TVA
    ) -> Result<()> {
        require!(liquidity > 0, VaultError::InsufficientInput);
        execute_clmm_decrease(ctx.accounts, liquidity, amount_0_min, amount_1_min)
    }

    /// Raydium collects accumulated fees using DecreaseLiquidityV2(0,0,0),
    /// without burning any liquidity. Never clears active guard here.
    pub fn collect_clmm_fees(ctx: Context<DecreaseClmmPosition>) -> Result<()> {
        execute_clmm_decrease(ctx.accounts, 0, 0, 0)
    }

    /// After withdrawing ALL liquidity and collecting fees/rewards, close
    /// the actual NFT position through Raydium. Only then clear PositionGuard.
    /// The Vault remains in_market until TVB is swapped to TVA and sync_vault.
    pub fn close_clmm_position(ctx: Context<CloseClmmPosition>) -> Result<()> {
        let a = ctx.accounts;
        require!(a.vault_state.in_market, VaultError::NotInMarket);
        require!(a.position_guard.active, VaultError::ClmmPositionNotActive);
        require_keys_eq!(a.position_guard.position_nft_mint, a.position_nft_mint.key(), VaultError::WrongMint);
        require_keys_eq!(a.position_guard.personal_position, a.personal_position.key(), VaultError::WrongPool);
        require_keys_eq!(a.position_guard.pool, AYLA_WEEK11_POOL, VaultError::WrongPool);
        require_keys_eq!(a.position_nft_account.owner, a.vault_state.key(), VaultError::WrongAuthority);
        require_keys_eq!(a.position_nft_account.mint, a.position_nft_mint.key(), VaultError::WrongMint);
        require!(a.position_nft_account.amount == 1, VaultError::InsufficientInput);
        let (expected_position, _) = Pubkey::find_program_address(
            &[b"position", a.position_nft_mint.key().as_ref()], &RAYDIUM_CLMM_DEVNET
        );
        require_keys_eq!(expected_position, a.personal_position.key(), VaultError::WrongPool);
        require_keys_eq!(
            anchor_spl::associated_token::get_associated_token_address(&a.vault_state.key(), &a.position_nft_mint.key()),
            a.position_nft_account.key(), VaultError::WrongAuthority
        );
        let mint = a.vault_state.token_mint;
        let bump = [a.vault_state.bump];
        let seeds: &[&[&[u8]]] = &[&[b"vault", mint.as_ref(), &bump]];
        let accounts: Vec<(AccountInfo<'_>, bool, bool)> = vec![
            (a.vault_state.to_account_info(), true, true),
            (a.position_nft_mint.to_account_info(), false, true),
            (a.position_nft_account.to_account_info(), false, true),
            (a.personal_position.to_account_info(), false, true),
            (a.system_program.to_account_info(), false, false),
            (a.token_program.to_account_info(), false, false),
        ];
        let metas = accounts.iter().map(|(info, signer, writable)| {
            if *writable { AccountMeta::new(info.key(), *signer) }
            else { AccountMeta::new_readonly(info.key(), *signer) }
        }).collect();
        let mut infos: Vec<AccountInfo<'_>> = accounts.into_iter().map(|x| x.0).collect();
        infos.push(a.clmm_program.to_account_info());
        invoke_signed(&Instruction {
            program_id: RAYDIUM_CLMM_DEVNET, accounts: metas,
            data: CLOSE_POSITION_DISCRIMINATOR.to_vec(),
        }, &infos, seeds)?;
        a.position_guard.active = false;
        a.position_guard.position_nft_mint = Pubkey::default();
        a.position_guard.personal_position = Pubkey::default();
        msg!("Week13: closed Vault-controlled Raydium position NFT; guard cleared");
        Ok(())
    }

'''
repl_once('''    pub fn initialize_reserve(_ctx: Context<InitializeReserve>) -> Result<()> {''',functions+'''    pub fn initialize_reserve(_ctx: Context<InitializeReserve>) -> Result<()> {''','functions location')

# Helper outside program, before accounts block. Existing Stage B has #[derive(Accounts)] pub struct... called InitializePositionGuard.
helper=r'''/// The single Raydium CPI used for fee collection AND liquidity withdrawal.
/// Token_0=TVB; token_1=TVA in the verified Week 11 pool.
fn execute_clmm_decrease<'info>(
    a: &DecreaseClmmPosition<'info>, liquidity: u128, amount_0_min: u64, amount_1_min: u64,
) -> Result<()> {
    require!(a.vault_state.in_market, VaultError::NotInMarket);
    require!(a.position_guard.active, VaultError::ClmmPositionNotActive);
    require_keys_eq!(a.position_guard.pool, a.pool_state.key(), VaultError::WrongPool);
    require_keys_eq!(a.position_guard.personal_position, a.personal_position.key(), VaultError::WrongPool);
    require_keys_eq!(a.position_guard.position_nft_mint, a.position_nft_account.mint, VaultError::WrongMint);
    require_keys_eq!(a.position_nft_account.owner, a.vault_state.key(), VaultError::WrongAuthority);
    require!(a.position_nft_account.amount == 1, VaultError::InsufficientInput);
    let (position_pda, _) = Pubkey::find_program_address(
        &[b"position", a.position_guard.position_nft_mint.as_ref()], &RAYDIUM_CLMM_DEVNET
    );
    require_keys_eq!(a.personal_position.key(), position_pda, VaultError::WrongPool);
    require_keys_eq!(a.vault_token_account_b.mint, a.mint_b.key(), VaultError::WrongMint);
    require_keys_eq!(a.vault_token_account_a.mint, a.mint_a.key(), VaultError::WrongMint);
    require_keys_eq!(a.vault_token_account_b.owner, a.vault_state.key(), VaultError::WrongAuthority);
    require_keys_eq!(a.vault_token_account_a.owner, a.vault_state.key(), VaultError::WrongAuthority);
    require_keys_eq!(a.pool_token_vault_0.mint, a.mint_b.key(), VaultError::WrongPool);
    require_keys_eq!(a.pool_token_vault_1.mint, a.mint_a.key(), VaultError::WrongPool);
    let mint=a.vault_state.token_mint;
    let bump=[a.vault_state.bump];
    let signer_seeds: &[&[&[u8]]] = &[&[b"vault", mint.as_ref(), &bump]];
    let mut data=Vec::with_capacity(40);
    data.extend_from_slice(&DECREASE_LIQUIDITY_V2_DISCRIMINATOR);
    data.extend_from_slice(&liquidity.to_le_bytes());
    data.extend_from_slice(&amount_0_min.to_le_bytes());
    data.extend_from_slice(&amount_1_min.to_le_bytes());
    // 16 fixed accounts in the official Raydium DecreaseLiquidityV2 IDL.
    let accounts: Vec<(AccountInfo<'_>, bool, bool)> = vec![
        (a.vault_state.to_account_info(), true, false),
        (a.position_nft_account.to_account_info(), false, false),
        (a.personal_position.to_account_info(), false, true),
        (a.pool_state.to_account_info(), false, true),
        (a.protocol_position.to_account_info(), false, false),
        (a.pool_token_vault_0.to_account_info(), false, true),
        (a.pool_token_vault_1.to_account_info(), false, true),
        (a.tick_array_lower.to_account_info(), false, true),
        (a.tick_array_upper.to_account_info(), false, true),
        (a.vault_token_account_b.to_account_info(), false, true),
        (a.vault_token_account_a.to_account_info(), false, true),
        (a.token_program.to_account_info(), false, false),
        (a.token_program_2022.to_account_info(), false, false),
        (a.memo_program.to_account_info(), false, false),
        (a.mint_b.to_account_info(), false, false),
        (a.mint_a.to_account_info(), false, false),
    ];
    let metas=accounts.iter().map(|(info, signer, writable)| {
        if *writable { AccountMeta::new(info.key(), *signer) }
        else { AccountMeta::new_readonly(info.key(), *signer) }
    }).collect();
    let mut infos: Vec<AccountInfo<'_>> = accounts.into_iter().map(|x|x.0).collect();
    infos.push(a.clmm_program.to_account_info());
    invoke_signed(&Instruction { program_id: RAYDIUM_CLMM_DEVNET, accounts: metas, data },
        &infos, signer_seeds)?;
    msg!("Week13 Raydium DecreaseLiquidityV2: liquidity={}, min_B={}, min_A={}",
        liquidity, amount_0_min, amount_1_min);
    Ok(())
}

'''
repl_once('''/// Set up the dedicated guard PDA once without changing the existing''',helper+'''/// Set up the dedicated guard PDA once without changing the existing''','helper before structs')

structs=r'''/// Withdraw liquidity OR collect fees using Raydium DecreaseLiquidityV2.
/// The NFT is owned by Vault PDA; recipient tokens MUST return to its reserves.
#[derive(Accounts)]
pub struct DecreaseClmmPosition<'info> {
    #[account(has_one = admin, has_one = vault_token_account_b,
        seeds = [b"vault", vault_state.token_mint.as_ref()], bump = vault_state.bump)]
    pub vault_state: Box<Account<'info, VaultState>>,
    #[account(has_one = vault_state,
        seeds = [b"position_guard", vault_state.key().as_ref()], bump = position_guard.bump)]
    pub position_guard: Box<Account<'info, PositionGuard>>,
    pub admin: Signer<'info>,
    /// CHECK: validated by SPL Token, token mint and amount constraints.
    #[account(token::authority = vault_state, constraint = position_nft_account.amount == 1)]
    pub position_nft_account: Box<Account<'info, TokenAccount>>,
    /// CHECK: Raydium checks personal position PDA, stored exact address in guard.
    #[account(mut, address = position_guard.personal_position, owner = RAYDIUM_CLMM_DEVNET)]
    pub personal_position: UncheckedAccount<'info>,
    /// CHECK: fixed Week11 pool and owned by Raydium.
    #[account(mut, address = AYLA_WEEK11_POOL, owner = RAYDIUM_CLMM_DEVNET)]
    pub pool_state: UncheckedAccount<'info>,
    /// CHECK: deprecated protocol position, required placeholder.
    pub protocol_position: UncheckedAccount<'info>,
    #[account(mut, token::mint = mint_b)]
    pub pool_token_vault_0: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = mint_a)]
    pub pool_token_vault_1: Box<Account<'info, TokenAccount>>,
    /// CHECK: Raydium verifies tick array account and pool association.
    #[account(mut, owner = RAYDIUM_CLMM_DEVNET)]
    pub tick_array_lower: UncheckedAccount<'info>,
    /// CHECK: Raydium verifies tick array account and pool association.
    #[account(mut, owner = RAYDIUM_CLMM_DEVNET)]
    pub tick_array_upper: UncheckedAccount<'info>,
    #[account(mut, address = vault_state.vault_token_account_b,
        token::mint = mint_b, token::authority = vault_state)]
    pub vault_token_account_b: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = vault_state.vault_token_account,
        token::mint = mint_a, token::authority = vault_state)]
    pub vault_token_account_a: Box<Account<'info, TokenAccount>>,
    #[account(address = vault_state.token_mint)]
    pub mint_a: Box<Account<'info, Mint>>,
    #[account(address = vault_state.token_mint_b)]
    pub mint_b: Box<Account<'info, Mint>>,
    pub token_program: Program<'info, Token>,
    pub token_program_2022: Program<'info, Token2022>,
    /// CHECK: official SPL Memo ID.
    #[account(address = MEMO_PROGRAM_ID, executable)]
    pub memo_program: UncheckedAccount<'info>,
    /// CHECK: exact Raydium Devnet program, executable.
    #[account(address = RAYDIUM_CLMM_DEVNET, executable)]
    pub clmm_program: UncheckedAccount<'info>,
}

/// Close a zero-liquidity, zero-fee position. Never clear guard before CPI succeeds.
#[derive(Accounts)]
pub struct CloseClmmPosition<'info> {
    #[account(mut, has_one = admin,
        seeds = [b"vault", vault_state.token_mint.as_ref()], bump = vault_state.bump)]
    pub vault_state: Box<Account<'info, VaultState>>,
    #[account(mut, has_one = vault_state,
        seeds = [b"position_guard", vault_state.key().as_ref()], bump = position_guard.bump)]
    pub position_guard: Box<Account<'info, PositionGuard>>,
    pub admin: Signer<'info>,
    /// CHECK: NFT mint exact match verified in handler and Raydium CPI.
    #[account(mut, address = position_guard.position_nft_mint)]
    pub position_nft_mint: UncheckedAccount<'info>,
    #[account(mut, token::mint = position_nft_mint, token::authority = vault_state,
        constraint = position_nft_account.amount == 1)]
    pub position_nft_account: Box<Account<'info, TokenAccount>>,
    /// CHECK: bound to guard and Raydium program.
    #[account(mut, address = position_guard.personal_position, owner = RAYDIUM_CLMM_DEVNET)]
    pub personal_position: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
    pub token_program: Program<'info, Token>,
    /// CHECK: verified Raydium executable program.
    #[account(address = RAYDIUM_CLMM_DEVNET, executable)]
    pub clmm_program: UncheckedAccount<'info>,
}

'''
repl_once('''/// Week 13 recovery: cannot unlock while position is open.''',structs+'''/// Week 13 recovery: cannot unlock while position is open.''','account structs')
repl_once('''    #[msg("CLMM position is still open; close it before synchronizing the Vault")]
    ActiveClmmPosition,''','''    #[msg("CLMM position is still open; close it before synchronizing the Vault")]
    ActiveClmmPosition,
    #[msg("No active CLMM position is recorded for this Vault")]
    ClmmPositionNotActive,''','error variant')
old_fields=old.split('pub struct VaultState {')[1].split('\n}',1)[0]
new_fields=s.split('pub struct VaultState {')[1].split('\n}',1)[0]
assert old_fields==new_fields, 'STOP: VaultState has been changed'
if not args.apply:
 diff=list(difflib.unified_diff(old.splitlines(), s.splitlines(),fromfile='lib.rs/current',tofile='lib.rs/stageC',lineterm=''))
 print('\n'.join(diff[:140]));print('\nPREVIEW ONLY:',len(diff),'diff lines. NOT WRITTEN.');sys.exit(0)
bak=p.with_name('lib.rs.before-week13-stageC-'+datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')+'.bak')
bak.write_text(old);p.write_text(s)
print('OK: added decrease_clmm_position, collect_clmm_fees, close_clmm_position')
print('OK: PositionGuard clears ONLY after Raydium close CPI succeeds')
print('OK: existing VaultState layout byte-for-byte unchanged')
print('Backup:',bak)
print('Do NOT deploy or send transactions; run anchor build + anchor idl build first.')
