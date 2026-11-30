#!/usr/bin/env python3
"""Week13 StageB DRAFT, open_position_v2 CPI. Requires StageA; preview by default.
Never deploy this alone: decrease/collect/close are not implemented.
"""
from pathlib import Path
from datetime import datetime,timezone
import argparse, difflib, sys
ap=argparse.ArgumentParser()
ap.add_argument('--apply',action='store_true')
ap.add_argument('--file',default='programs/simple_vault/src/lib.rs')
args=ap.parse_args()
src=Path(args.file)
if not src.exists():sys.exit('STOP: file not found '+str(src))
s=src.read_text()
if 'pub fn open_clmm_position(' in s: sys.exit('STOP: open_clmm_position already exists')
if 'pub struct PositionGuard {' not in s: sys.exit('STOP: Stage A PositionGuard not found')
if 'pub fn initialize_position_guard(' not in s:sys.exit('STOP: Stage A initialize_position_guard not found')

def r1(a,b,name):
 global s
 if s.count(a)!=1: sys.exit(f'STOP: expected unique {name}, got {s.count(a)}; nothing changed')
 s=s.replace(a,b,1)

r1('''    token::{self, Burn, Mint, MintTo, Token, TokenAccount},''', '''    associated_token::AssociatedToken,
    token::{self, Burn, Mint, MintTo, Token, TokenAccount},''','token imports')
r1('''const SWAP_V2_DISCRIMINATOR: [u8; 8] = [43, 4, 237, 11, 26, 201, 30, 98];''', '''const SWAP_V2_DISCRIMINATOR: [u8; 8] = [43, 4, 237, 11, 26, 201, 30, 98];
// Anchor discriminator: sha256("global:open_position_v2")[..8]
const OPEN_POSITION_V2_DISCRIMINATOR: [u8; 8] = [77, 184, 74, 214, 112, 86, 241, 199];''','discriminator')
marker='''    pub fn initialize_reserve(_ctx: Context<InitializeReserve>) -> Result<()> {
'''
fun='''    /// Stage B: open a real Raydium CLMM NFT position owned by VaultState PDA.
    /// IMPORTANT: token_0 is TVB and token_1 is TVA in the existing pool.
    /// Raydium requires `payer` to sign token transfers AND pay rent. Since
    /// VaultState is a data-bearing PDA, it cannot be a System Program rent
    /// payer. We temporarily approve the ADMIN as a limited SPL delegate,
    /// perform the CPI with admin as payer and VaultState as NFT owner, then
    /// revoke both approvals atomically. NFT ownership is always the Vault PDA.
    ///
    /// liquidity=0 and base_flag=Some(false) tells Raydium to calculate
    /// liquidity using amount_1_max (TVA). The supplied max_0/1 caps how many
    /// tokens Raydium may debit. This does NOT open a zero-liquidity position.
    pub fn open_clmm_position(
        ctx: Context<OpenClmmPosition>,
        tick_lower_index: i32,
        tick_upper_index: i32,
        tick_array_lower_start_index: i32,
        tick_array_upper_start_index: i32,
        amount_0_max: u64, // TVB
        amount_1_max: u64, // TVA
    ) -> Result<()> {
        let a = ctx.accounts;
        require!(a.vault_state.in_market, VaultError::NotInMarket);
        require!(!a.position_guard.active, VaultError::ActiveClmmPosition);
        require_keys_eq!(a.position_guard.pool, a.pool_state.key(), VaultError::WrongPool);
        require!(
            amount_0_max > 0 && amount_0_max <= a.vault_token_account_b.amount
                && amount_1_max > 0 && amount_1_max <= a.vault_token_account_a.amount,
            VaultError::InsufficientInput
        );
        require!(tick_lower_index < tick_upper_index, VaultError::WrongPool);
        require!(a.vault_token_account_b.owner == a.vault_state.key()
            && a.vault_token_account_a.owner == a.vault_state.key(), VaultError::WrongAuthority);
        require_keys_eq!(a.vault_token_account_b.mint, a.mint_b.key(), VaultError::WrongMint);
        require_keys_eq!(a.vault_token_account_a.mint, a.mint_a.key(), VaultError::WrongMint);
        require_keys_eq!(a.pool_token_vault_0.mint, a.mint_b.key(), VaultError::WrongPool);
        require_keys_eq!(a.pool_token_vault_1.mint, a.mint_a.key(), VaultError::WrongPool);

        // Raydium `personal_position` PDA: [b"position", nft_mint] under CLMM.
        let (expected_position, _) = Pubkey::find_program_address(
            &[b"position", a.position_nft_mint.key().as_ref()], &RAYDIUM_CLMM_DEVNET
        );
        require_keys_eq!(a.personal_position.key(), expected_position, VaultError::WrongPool);

        // NFT must be minted to the Vault PDA's associated token account.
        let expected_nft_ata = anchor_spl::associated_token::get_associated_token_address(
            &a.vault_state.key(), &a.position_nft_mint.key()
        );
        require_keys_eq!(a.position_nft_account.key(), expected_nft_ata, VaultError::WrongAuthority);
        let mint = a.vault_state.token_mint;
        let bump = [a.vault_state.bump];
        let signer_seeds: &[&[&[u8]]] = &[&[b"vault", mint.as_ref(), &bump]];

        // Delegation lasts ONLY inside this transaction. If CPI or revocation
        // fails, the entire transaction reverts including any NFT/liquidity.
        token::approve(CpiContext::new_with_signer(
            a.token_program.to_account_info(),
            token::Approve {
                to: a.vault_token_account_b.to_account_info(),
                delegate: a.admin.to_account_info(),
                authority: a.vault_state.to_account_info(),
            }, signer_seeds,
        ), amount_0_max)?;
        token::approve(CpiContext::new_with_signer(
            a.token_program.to_account_info(),
            token::Approve {
                to: a.vault_token_account_a.to_account_info(),
                delegate: a.admin.to_account_info(),
                authority: a.vault_state.to_account_info(),
            }, signer_seeds,
        ), amount_1_max)?;

        // Raydium OpenPositionV2 argument order is positional and Borsh encoded:
        // 4*i32, u128 liquidity, 2*u64 caps, bool with_metadata,
        // Option<bool> base_flag. None of these data are wallet secrets.
        let mut data = Vec::with_capacity(59);
        data.extend_from_slice(&OPEN_POSITION_V2_DISCRIMINATOR);
        for tick in [tick_lower_index, tick_upper_index,
                     tick_array_lower_start_index, tick_array_upper_start_index] {
            data.extend_from_slice(&tick.to_le_bytes());
        }
        data.extend_from_slice(&0_u128.to_le_bytes()); // let Raydium calculate liquidity
        data.extend_from_slice(&amount_0_max.to_le_bytes());
        data.extend_from_slice(&amount_1_max.to_le_bytes());
        data.push(0); // with_metadata=false (no metadata created)
        data.extend_from_slice(&[1, 0]); // base_flag=Some(false), based on amount_1_max

        // 22 fixed accounts for Raydium open_position_v2. Match official IDL.
        let accounts: Vec<(AccountInfo<'_>, bool, bool)> = vec![
            (a.admin.to_account_info(), true, true), // payer
            (a.vault_state.to_account_info(), false, false), // NFT owner: Vault PDA
            (a.position_nft_mint.to_account_info(), true, true),
            (a.position_nft_account.to_account_info(), false, true),
            (a.metadata_account.to_account_info(), false, true),
            (a.pool_state.to_account_info(), false, true),
            (a.protocol_position.to_account_info(), false, false),
            (a.tick_array_lower.to_account_info(), false, true),
            (a.tick_array_upper.to_account_info(), false, true),
            (a.personal_position.to_account_info(), false, true),
            (a.vault_token_account_b.to_account_info(), false, true), // token_0 TVB
            (a.vault_token_account_a.to_account_info(), false, true), // token_1 TVA
            (a.pool_token_vault_0.to_account_info(), false, true),
            (a.pool_token_vault_1.to_account_info(), false, true),
            (a.rent.to_account_info(), false, false),
            (a.system_program.to_account_info(), false, false),
            (a.token_program.to_account_info(), false, false),
            (a.associated_token_program.to_account_info(), false, false),
            (a.metadata_program.to_account_info(), false, false),
            (a.token_program_2022.to_account_info(), false, false),
            (a.mint_b.to_account_info(), false, false), // vault_0_mint TVB
            (a.mint_a.to_account_info(), false, false), // vault_1_mint TVA
        ];
        let metas: Vec<AccountMeta> = accounts.iter().map(|(info, signer, writable)| {
            if *writable { AccountMeta::new(info.key(), *signer) }
            else { AccountMeta::new_readonly(info.key(), *signer) }
        }).collect();
        let mut infos: Vec<AccountInfo<'_>> = accounts.into_iter().map(|x| x.0).collect();
        infos.push(a.clmm_program.to_account_info());
        invoke(&Instruction { program_id: RAYDIUM_CLMM_DEVNET, accounts: metas, data }, &infos)?;

        token::revoke(CpiContext::new_with_signer(
            a.token_program.to_account_info(),
            token::Revoke { source: a.vault_token_account_b.to_account_info(),
                            authority: a.vault_state.to_account_info() }, signer_seeds,
        ))?;
        token::revoke(CpiContext::new_with_signer(
            a.token_program.to_account_info(),
            token::Revoke { source: a.vault_token_account_a.to_account_info(),
                            authority: a.vault_state.to_account_info() }, signer_seeds,
        ))?;

        let guard = &mut a.position_guard;
        guard.position_nft_mint = a.position_nft_mint.key();
        guard.personal_position = a.personal_position.key();
        guard.active = true;
        msg!("Week13 position opened: NFT={} position={}",
            guard.position_nft_mint, guard.personal_position);
        Ok(())
    }

'''
r1(marker,fun+marker,'instruction insertion')
marker='''/// Week 13 recovery: cannot unlock while position is open.
#[derive(Accounts)]
pub struct SyncVault<'info> {
'''
accounts='''/// OpenPositionV2 on our existing Raydium Devnet pool (TVB/token_0, TVA/token_1).
/// This uses the already deployed Vault PDA for NFT ownership and reserves.
#[derive(Accounts)]
pub struct OpenClmmPosition<'info> {
    #[account(mut, has_one = admin, has_one = vault_token_account_b,
        seeds = [b"vault", vault_state.token_mint.as_ref()], bump = vault_state.bump)]
    pub vault_state: Box<Account<'info, VaultState>>,
    #[account(mut, has_one = vault_state,
        seeds = [b"position_guard", vault_state.key().as_ref()], bump = position_guard.bump)]
    pub position_guard: Box<Account<'info, PositionGuard>>,
    #[account(mut, address = vault_state.vault_token_account,
        token::mint = mint_a, token::authority = vault_state)]
    pub vault_token_account_a: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = mint_b, token::authority = vault_state)]
    pub vault_token_account_b: Box<Account<'info, TokenAccount>>,
    #[account(address = vault_state.token_mint)]
    pub mint_a: Box<Account<'info, Mint>>,
    #[account(address = vault_state.token_mint_b)]
    pub mint_b: Box<Account<'info, Mint>>,
    #[account(mut)]
    pub admin: Signer<'info>,
    /// CHECK: exact Raydium Devnet program is executable.
    #[account(address = RAYDIUM_CLMM_DEVNET, executable)]
    pub clmm_program: UncheckedAccount<'info>,
    /// CHECK: this is our week11 CLMM pool.
    #[account(mut, address = AYLA_WEEK11_POOL, owner = RAYDIUM_CLMM_DEVNET)]
    pub pool_state: UncheckedAccount<'info>,
    /// New mint keypair must sign the outer transaction for Raydium `init`.
    #[account(mut)]
    pub position_nft_mint: Signer<'info>,
    /// CHECK: Raydium validates ATA derivation and creates it via CPI.
    #[account(mut)]
    pub position_nft_account: UncheckedAccount<'info>,
    /// CHECK: Raydium verifies metadata PDA; with_metadata=false does not create it.
    #[account(mut)]
    pub metadata_account: UncheckedAccount<'info>,
    /// CHECK: deprecated Raydium protocol position placeholder.
    pub protocol_position: UncheckedAccount<'info>,
    /// CHECK: Raydium derives and creates/checks these tick arrays.
    #[account(mut)]
    pub tick_array_lower: UncheckedAccount<'info>,
    /// CHECK: Raydium derives and creates/checks these tick arrays.
    #[account(mut)]
    pub tick_array_upper: UncheckedAccount<'info>,
    /// CHECK: personal_position PDA Raydium initializes.
    #[account(mut)]
    pub personal_position: UncheckedAccount<'info>,
    #[account(mut, token::mint = mint_b)]
    pub pool_token_vault_0: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = mint_a)]
    pub pool_token_vault_1: Box<Account<'info, TokenAccount>>,
    pub rent: Sysvar<'info, Rent>,
    pub system_program: Program<'info, System>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    /// CHECK: Raydium validates the Token Metadata program ID.
    #[account(executable)]
    pub metadata_program: UncheckedAccount<'info>,
    pub token_program_2022: Program<'info, Token2022>,
}

'''
r1(marker,accounts+marker,'accounts insertion')
base=s.split('pub struct VaultState {')[1].split('\n}',1)[0]
orig=src.read_text().split('pub struct VaultState {')[1].split('\n}',1)[0]
assert base==orig, 'STOP: VaultState layout changed'
assert 'pub fn open_clmm_position(' in s and 'guard.active = true;' in s
if not args.apply:
 diff=list(difflib.unified_diff(src.read_text().splitlines(),s.splitlines(),fromfile='current',tofile='week13-stageB-open',lineterm=''))
 print('\n'.join(diff[:220]));print(f'\nPREVIEW ONLY: {len(diff)} diff lines. No changes written.');sys.exit(0)
bak=src.with_name('lib.rs.before-week13-stageB-'+datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')+'.bak')
bak.write_text(src.read_text())
src.write_text(s)
print('OK: StageB draft open_clmm_position added.')
print('OK: VaultState layout unchanged, no Devnet transactions sent.')
print('NOTE: Do not deploy! Close/collect not implemented; build+IDL+local tests first.')
print('BACKUP:',bak)
