//! Deposit and redemption build on the simple_vault supplied in the coursework archive.
#![allow(unexpected_cfgs)]
use anchor_lang::prelude::*;
use anchor_lang::solana_program::{
    instruction::{AccountMeta, Instruction},
    program::{invoke, invoke_signed},
};
use anchor_spl::token_2022::spl_token_2022::{
    extension::{BaseStateWithExtensions, ExtensionType, StateWithExtensions},
    state::Mint as RawMint,
};
use anchor_spl::{
    associated_token::AssociatedToken,
    token::{self, Burn, Mint, MintTo, Token, TokenAccount},
    token_interface::{
        self, Mint as AssetMint, Token2022, TokenAccount as AssetAccount, TokenInterface, TransferChecked,
    },
};

declare_id!("2BwR6nNXmBkfuzEc87uuoh62Rv1dNi58Nw4inVjbX4Wc");

const MEMO_PROGRAM_ID: Pubkey = Pubkey::new_from_array([
    5, 74, 83, 90, 153, 41, 33, 6, 77, 36, 232, 113, 96, 218, 56, 124, 124, 53, 181, 221, 188, 146,
    187, 129, 228, 31, 168, 64, 65, 5, 68, 141,
]);


// Raydium CLMM program and our own verified Devnet pool (week 11).
// Exact base58 values encoded as Pubkey bytes; no external crate is needed.
const RAYDIUM_CLMM_DEVNET: Pubkey = Pubkey::new_from_array([
    184, 152, 151, 52, 252, 179, 140, 145, 104, 216, 83, 199, 83, 182, 184, 164,
    54, 16, 205, 211, 37, 175, 187, 199, 47, 212, 21, 54, 219, 205, 194, 88,
]);
const AYLA_WEEK11_POOL: Pubkey = Pubkey::new_from_array([
    144, 118, 178, 77, 152, 159, 103, 181, 221, 32, 82, 190, 115, 29, 101, 0,
    149, 215, 129, 225, 194, 95, 56, 216, 15, 112, 139, 180, 143, 86, 254, 218,
]);
// Anchor discriminator = sha256("global:swap_v2")[..8].
const SWAP_V2_DISCRIMINATOR: [u8; 8] = [43, 4, 237, 11, 26, 201, 30, 98];
// Anchor discriminator: sha256("global:open_position_v2")[..8]
const OPEN_POSITION_V2_DISCRIMINATOR: [u8; 8] = [77, 184, 74, 214, 112, 86, 241, 199];  // replaced by patch generator

// Discriminators match Anchor SHA256(global:<name>) first 8 bytes.
const DECREASE_LIQUIDITY_V2_DISCRIMINATOR: [u8; 8] = [58, 127, 188, 62, 79, 82, 196, 96];
const CLOSE_POSITION_DISCRIMINATOR: [u8; 8] = [123, 134, 81, 0, 49, 68, 98, 98];

#[program]
pub mod simple_vault {
    use super::*;

    pub fn create_profile(ctx: Context<CreateProfile>, alias: String) -> Result<()> {
        require!(
            !alias.trim().is_empty() && alias.len() <= 32,
            VaultError::InvalidAlias
        );
        let profile = &mut ctx.accounts.profile;
        profile.owner = ctx.accounts.owner.key();
        profile.counter = 0;
        profile.alias = alias;
        Ok(())
    }

    /// Week 8: exactly one UserCard PDA per signer and Vault.
    /// Repeated creation fails because the account uses `init`, not `init_if_needed`.
    pub fn create_user_card(ctx: Context<CreateUserCard>) -> Result<()> {
        let card = &mut ctx.accounts.user_card;
        card.vault = ctx.accounts.vault_state.key();
        card.owner = ctx.accounts.user.key();
        card.deposited = 0;
        card.shares = 0;
        card.bump = ctx.bumps.user_card;
        Ok(())
    }

    pub fn increment_counter(ctx: Context<UpdateProfile>) -> Result<()> {
        let profile = &mut ctx.accounts.profile;
        profile.counter = profile
            .counter
            .checked_add(1)
            .ok_or(VaultError::MathOverflow)?;
        Ok(())
    }

    pub fn initialize_vault(ctx: Context<InitializeVault>) -> Result<()> {
        validate_asset(&ctx.accounts.asset_mint)?;
        require!(
            ctx.accounts.asset_mint.freeze_authority.is_none(),
            VaultError::UnsupportedMint
        );
        let vault = &mut ctx.accounts.vault_state;
        vault.admin = ctx.accounts.admin.key();
        vault.token_mint = ctx.accounts.asset_mint.key();
        vault.vault_token_account = Pubkey::find_program_address(
            &[b"vault_tokens", vault.token_mint.as_ref()],
            ctx.program_id,
        )
        .0;
        vault.share_mint = Pubkey::find_program_address(
            &[b"share_mint", vault.token_mint.as_ref()],
            ctx.program_id,
        )
        .0;
        vault.total_tokens = 0;
        vault.total_shares = 0;
        vault.token_mint_b = Pubkey::default();
        vault.vault_token_account_b = Pubkey::default();
        vault.in_market = false;
        vault.bump = ctx.bumps.vault_state;
        Ok(())
    }

    /// Week 12 / step 1: register Token B in the Vault.
    /// Later, swap_v2 will use this PDA-owned token account.
    pub fn add_pair_token(ctx: Context<AddPairToken>) -> Result<()> {
        let vault = &mut ctx.accounts.vault_state;
        require!(vault.token_mint_b == Pubkey::default(), VaultError::PairAlreadySet);
        require_keys_neq!(ctx.accounts.pair_mint.key(), vault.token_mint, VaultError::SameMint);
        validate_asset(&ctx.accounts.pair_mint)?;
        require!(ctx.accounts.pair_mint.freeze_authority.is_none(), VaultError::UnsupportedMint);
        vault.token_mint_b = ctx.accounts.pair_mint.key();
        vault.vault_token_account_b = ctx.accounts.vault_token_account_b.key();
        msg!("Token B configured for vault: {}", vault.token_mint_b);
        Ok(())
    }


    /// Week 12: exact-input swap executed BY THE VAULT PDA, not by admin wallet.
    /// Uses Raydium's verified Devnet CLMM program and this coursework's own pool.
    /// `a_to_b` refers to Vault TOKEN_A / TOKEN_B, NOT sorted pool mints.
    /// `amount_in = u64::MAX` means all available input tokens (for later sync_vault).
    pub fn swap_from_vault(
        mut ctx: Context<SwapFromVault>,
        amount_in: u64,
        minimum_amount_out: u64,
        a_to_b: bool,
    ) -> Result<()> {
        let a = &mut ctx.accounts;
        require!(minimum_amount_out > 0, VaultError::ZeroAmount);
        require_keys_neq!(a.vault_state.token_mint_b, Pubkey::default(), VaultError::PairNotConfigured);
        require_keys_eq!(a.vault_token_account_a.mint, a.mint_a.key(), VaultError::WrongMint);
        require_keys_eq!(a.vault_token_account_b.mint, a.mint_b.key(), VaultError::WrongMint);
        require_keys_eq!(a.vault_token_account_a.owner, a.vault_state.key(), VaultError::WrongAuthority);
        require_keys_eq!(a.vault_token_account_b.owner, a.vault_state.key(), VaultError::WrongAuthority);

        // Choose source/destination tokens from the Vault state, independent of
        // Raydium's canonical pool-mint ordering (in our pool TVB sorts first).
        let (source, destination, expected_in_mint, expected_out_mint) = if a_to_b {
            (
                a.vault_token_account_a.to_account_info(),
                a.vault_token_account_b.to_account_info(),
                a.mint_a.to_account_info(),
                a.mint_b.to_account_info(),
            )
        } else {
            (
                a.vault_token_account_b.to_account_info(),
                a.vault_token_account_a.to_account_info(),
                a.mint_b.to_account_info(),
                a.mint_a.to_account_info(),
            )
        };
        require_keys_eq!(a.pool_input_vault.mint, expected_in_mint.key(), VaultError::WrongPool);
        require_keys_eq!(a.pool_output_vault.mint, expected_out_mint.key(), VaultError::WrongPool);
        require_keys_neq!(a.pool_input_vault.key(), a.pool_output_vault.key(), VaultError::WrongPool);

        let (input_before, output_before) = if a_to_b {
            (a.vault_token_account_a.amount, a.vault_token_account_b.amount)
        } else {
            (a.vault_token_account_b.amount, a.vault_token_account_a.amount)
        };
        let effective_amount = if amount_in == u64::MAX { input_before } else { amount_in };
        require!(effective_amount > 0 && effective_amount <= input_before, VaultError::InsufficientInput);

        if !a.vault_state.in_market {
            // Before entering the market, share accounting must still match
            // the physical TOKEN_A reserve. No unaccounted TOKEN_B is allowed.
            require!(a.vault_token_account_a.amount == a.vault_state.total_tokens,
                VaultError::OutOfSync);
            require!(a.vault_token_account_b.amount == 0, VaultError::OutOfSync);
        }

        // Explicit fixed-account order of Raydium CLMM `swap_v2` (13 accounts).
        // The last accounts are CLMM tick-array(s) and optional bitmap extension.
        // No on-chain signing key is exposed: `invoke_signed` authenticates PDA.
        let mut metas = vec![
            AccountMeta::new(a.vault_state.key(), true), // payer = Vault PDA
            AccountMeta::new_readonly(a.amm_config.key(), false),
            AccountMeta::new(a.pool_state.key(), false),
            AccountMeta::new(source.key(), false),
            AccountMeta::new(destination.key(), false),
            AccountMeta::new(a.pool_input_vault.key(), false),
            AccountMeta::new(a.pool_output_vault.key(), false),
            AccountMeta::new(a.observation_state.key(), false),
            AccountMeta::new_readonly(a.token_program.key(), false),
            AccountMeta::new_readonly(a.token_program_2022.key(), false),
            AccountMeta::new_readonly(a.memo_program.key(), false),
            AccountMeta::new_readonly(expected_in_mint.key(), false),
            AccountMeta::new_readonly(expected_out_mint.key(), false),
        ];
        let mut infos = vec![
            a.vault_state.to_account_info(),
            a.amm_config.to_account_info(),
            a.pool_state.to_account_info(),
            source,
            destination,
            a.pool_input_vault.to_account_info(),
            a.pool_output_vault.to_account_info(),
            a.observation_state.to_account_info(),
            a.token_program.to_account_info(),
            a.token_program_2022.to_account_info(),
            a.memo_program.to_account_info(),
            expected_in_mint,
            expected_out_mint,
        ];
        // Anchor 0.31.1 cannot combine AccountInfo values from `accounts`
        // and `remaining_accounts` into one Vec without explicit lifetimes.
        // Use checked, named optional accounts instead, all with lifetime 'info.
        // A swap within the current range normally uses only tick_array_0.
        require!(ctx.remaining_accounts.is_empty(), VaultError::InvalidTickArrays);
        // Raydium expects the optional bitmap extension before tick arrays.
        if let Some(bitmap) = a.tick_array_bitmap_extension.as_ref() {
            metas.push(AccountMeta::new(bitmap.key(), false));
            infos.push(bitmap.to_account_info());
        }
        for tick in [
            Some(a.tick_array_0.to_account_info()),
            a.tick_array_1.as_ref().map(|x| x.to_account_info()),
            a.tick_array_2.as_ref().map(|x| x.to_account_info()),
        ].into_iter().flatten() {
            metas.push(AccountMeta::new(tick.key(), false));
            infos.push(tick);
        }
        let mut data = Vec::with_capacity(41);
        data.extend_from_slice(&SWAP_V2_DISCRIMINATOR);
        data.extend_from_slice(&effective_amount.to_le_bytes());
        data.extend_from_slice(&minimum_amount_out.to_le_bytes());
        data.extend_from_slice(&0u128.to_le_bytes()); // sqrt_price_limit_x64 = 0
        data.push(1); // is_base_input = true (exact input)
        let instruction = Instruction {
            program_id: RAYDIUM_CLMM_DEVNET,
            accounts: metas,
            data,
        };
        infos.push(a.clmm_program.to_account_info());
        let mint_a_key = a.vault_state.token_mint;
        let bump = [a.vault_state.bump];
        let seeds: &[&[u8]] = &[b"vault", mint_a_key.as_ref(), &bump];
        invoke_signed(&instruction, &infos, &[seeds])?;

        a.vault_token_account_a.reload()?;
        a.vault_token_account_b.reload()?;
        let (input_after, output_after) = if a_to_b {
            (a.vault_token_account_a.amount, a.vault_token_account_b.amount)
        } else {
            (a.vault_token_account_b.amount, a.vault_token_account_a.amount)
        };
        require!(input_before.checked_sub(input_after) == Some(effective_amount),
            VaultError::UnexpectedSwapBalances);
        require!(output_after.checked_sub(output_before)
                .map(|received| received >= minimum_amount_out) == Some(true),
            VaultError::UnexpectedSwapBalances);
        // Stop share redemptions while funds sit in Token B / CLMM positions.
        // `sync_vault` in a later step will reconcile the true Token A reserve.
        a.vault_state.in_market = true;
        msg!("Raydium swap_v2 via Vault PDA: in={}, min_out={}, A_to_B={}",
            effective_amount, minimum_amount_out, a_to_b);
        Ok(())
    }


    /// Week 12 recovery: only admin can unpause deposits/withdrawals after
    /// returning ALL Token B to Token A. For Week 13 this must additionally
    /// check that no CLMM position is open before allowing sync.
    pub fn sync_vault(ctx: Context<SyncVault>) -> Result<()> {
        let a = ctx.accounts;
        require!(a.vault_state.in_market, VaultError::NotInMarket);
        require_keys_neq!(a.vault_state.token_mint_b, Pubkey::default(), VaultError::PairNotConfigured);
        // Week 13: a separate PDA records the NFT owned by this Vault.
        // Never unlock withdrawals while a position is still open.
        require_position_closed(&a.position_guard)?;
        require!(a.vault_token_account_b.amount == 0, VaultError::TokenBNotZero);
        a.vault_state.total_tokens = a.vault_token_account_a.amount;
        a.vault_state.in_market = false;
        msg!("Vault synchronized: Token A balance = {}", a.vault_state.total_tokens);
        Ok(())
    }

    /// Week 13 / Stage A: create a position registry without resizing VaultState.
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

    /// Stage B: open a real Raydium CLMM NFT position owned by VaultState PDA.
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

    /// Week 13: remove some or all liquidity from Vault-owned CLMM position.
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

    pub fn initialize_reserve(_ctx: Context<InitializeReserve>) -> Result<()> {
        Ok(())
    }

    pub fn initialize_share_mint(_ctx: Context<InitializeShareMint>) -> Result<()> {
        Ok(())
    }

    /// Week 9: issue a proportional number of shares, not always 1:1.
    pub fn deposit(ctx: Context<VaultAction>, amount: u64) -> Result<()> {
        require!(amount > 0, VaultError::ZeroAmount);
        let a = ctx.accounts;
        require!(!a.vault_state.in_market, VaultError::InMarket);
        require!(a.vault_state.total_shares == a.share_mint.supply
            && a.vault_state.total_tokens == a.vault_token_account.amount,
            VaultError::OutOfSync);
        let shares_out = if a.vault_state.total_shares == 0 {
            amount
        } else {
            require!(a.vault_state.total_tokens > 0, VaultError::VaultEmpty);
            u64::try_from((u128::from(amount))
                .checked_mul(u128::from(a.vault_state.total_shares))
                .ok_or(VaultError::MathOverflow)?
                / u128::from(a.vault_state.total_tokens))
                .map_err(|_| error!(VaultError::MathOverflow))?
        };
        require!(shares_out > 0, VaultError::SharesTooSmall);
        token_interface::transfer_checked(
            CpiContext::new(
                a.asset_program.to_account_info(),
                TransferChecked {
                    from: a.user_token_account.to_account_info(),
                    mint: a.asset_mint.to_account_info(),
                    to: a.vault_token_account.to_account_info(),
                    authority: a.user.to_account_info(),
                },
            ),
            amount,
            a.asset_mint.decimals,
        )?;
        let asset = a.asset_mint.key();
        let seeds: &[&[u8]] = &[b"vault", asset.as_ref(), &[a.vault_state.bump]];
        token::mint_to(
            CpiContext::new_with_signer(
                a.share_program.to_account_info(),
                MintTo {
                    mint: a.share_mint.to_account_info(),
                    to: a.user_share_account.to_account_info(),
                    authority: a.vault_state.to_account_info(),
                },
                &[seeds],
            ),
            shares_out,
        )?;
        a.user_card.deposited = a.user_card.deposited
            .checked_add(amount).ok_or(VaultError::MathOverflow)?;
        a.user_card.shares = a.user_card.shares
            .checked_add(shares_out).ok_or(VaultError::MathOverflow)?;
        a.sync_balances()?;
        msg!("Deposit {} units, mint {} shares", amount, shares_out);
        Ok(())
    }

    /// Week 10: burn proportional shares via Token Program CPI, then transfer from PDA.
    pub fn withdraw(ctx: Context<VaultAction>, shares_amount: u64) -> Result<()> {
        require!(shares_amount > 0, VaultError::ZeroAmount);
        let a = ctx.accounts;
        require!(!a.vault_state.in_market, VaultError::InMarket);
        require!(a.vault_state.total_shares == a.share_mint.supply
            && a.vault_state.total_tokens == a.vault_token_account.amount,
            VaultError::OutOfSync);
        require!(a.vault_state.total_shares > 0, VaultError::VaultEmpty);
        require!(a.user_share_account.amount >= shares_amount && a.user_card.shares >= shares_amount,
            VaultError::InsufficientShares);
        let tokens_out = u64::try_from((u128::from(shares_amount))
            .checked_mul(u128::from(a.vault_state.total_tokens))
            .ok_or(VaultError::MathOverflow)?
            / u128::from(a.vault_state.total_shares))
            .map_err(|_| error!(VaultError::MathOverflow))?;
        require!(tokens_out > 0, VaultError::WithdrawTooSmall);
        token::burn(
            CpiContext::new(
                a.share_program.to_account_info(),
                Burn {
                    mint: a.share_mint.to_account_info(),
                    from: a.user_share_account.to_account_info(),
                    authority: a.user.to_account_info(),
                },
            ),
            shares_amount,
        )?;
        let asset = a.asset_mint.key();
        let seeds: &[&[u8]] = &[b"vault", asset.as_ref(), &[a.vault_state.bump]];
        token_interface::transfer_checked(
            CpiContext::new_with_signer(
                a.asset_program.to_account_info(),
                TransferChecked {
                    from: a.vault_token_account.to_account_info(),
                    mint: a.asset_mint.to_account_info(),
                    to: a.user_token_account.to_account_info(),
                    authority: a.vault_state.to_account_info(),
                },
                &[seeds],
            ),
            tokens_out,
            a.asset_mint.decimals,
        )?;
        a.user_card.deposited = a.user_card.deposited.saturating_sub(tokens_out);
        a.user_card.shares = a.user_card.shares
            .checked_sub(shares_amount).ok_or(VaultError::MathOverflow)?;
        a.sync_balances()?;
        msg!("Burn {} shares, withdraw {} units", shares_amount, tokens_out);
        Ok(())
    }

    pub fn pay(ctx: Context<Pay>, nonce: u64, amount: u64, reference: String) -> Result<()> {
        require!(amount > 0, VaultError::ZeroAmount);
        require!(
            !reference.trim().is_empty() && reference.len() <= 40,
            VaultError::InvalidReference
        );
        require_keys_neq!(
            ctx.accounts.sender.key(),
            ctx.accounts.recipient.key(),
            VaultError::SameParty
        );
        validate_asset(&ctx.accounts.asset_mint)?;

        let memo = Instruction::new_with_bytes(
            MEMO_PROGRAM_ID,
            format!("Ayla {}", reference).as_bytes(),
            vec![],
        );
        invoke(&memo, &[ctx.accounts.memo_program.to_account_info()])?;
        token_interface::transfer_checked(
            CpiContext::new(
                ctx.accounts.asset_program.to_account_info(),
                TransferChecked {
                    from: ctx.accounts.sender_tokens.to_account_info(),
                    mint: ctx.accounts.asset_mint.to_account_info(),
                    to: ctx.accounts.recipient_tokens.to_account_info(),
                    authority: ctx.accounts.sender.to_account_info(),
                },
            ),
            amount,
            ctx.accounts.asset_mint.decimals,
        )?;

        let receipt = &mut ctx.accounts.receipt;
        receipt.sender = ctx.accounts.sender.key();
        receipt.recipient = ctx.accounts.recipient.key();
        receipt.mint = ctx.accounts.asset_mint.key();
        receipt.amount = amount;
        receipt.nonce = nonce;
        receipt.timestamp = Clock::get()?.unix_timestamp;
        receipt.reference = reference;
        Ok(())
    }
}

fn validate_asset(mint: &InterfaceAccount<AssetMint>) -> Result<()> {
    let account = mint.to_account_info();
    if *account.owner == anchor_spl::token_2022::ID {
        let data = account.try_borrow_data()?;
        let raw = StateWithExtensions::<RawMint>::unpack(&data)?;
        for extension in raw.get_extension_types()? {
            require!(
                matches!(
                    extension,
                    ExtensionType::MetadataPointer | ExtensionType::TokenMetadata
                ),
                VaultError::UnsupportedMint
            );
        }
    }
    Ok(())
}

#[derive(Accounts)]
pub struct CreateProfile<'info> {
    #[account(init, payer = owner, space = 8 + Profile::INIT_SPACE,
        seeds = [b"profile", owner.key().as_ref()], bump)]
    pub profile: Account<'info, Profile>,
    #[account(mut)]
    pub owner: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct UpdateProfile<'info> {
    #[account(mut, has_one = owner, seeds = [b"profile", owner.key().as_ref()], bump)]
    pub profile: Account<'info, Profile>,
    pub owner: Signer<'info>,
}

#[derive(Accounts)]
pub struct CreateUserCard<'info> {
    #[account(init, payer = user, space = 8 + UserCard::INIT_SPACE,
        seeds = [b"user_card", vault_state.key().as_ref(), user.key().as_ref()], bump)]
    pub user_card: Account<'info, UserCard>,
    #[account(seeds = [b"vault", vault_state.token_mint.as_ref()], bump = vault_state.bump)]
    pub vault_state: Account<'info, VaultState>,
    #[account(mut)]
    pub user: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct InitializeVault<'info> {
    #[account(init, payer = admin, space = 8 + VaultState::INIT_SPACE,
        seeds = [b"vault", asset_mint.key().as_ref()], bump)]
    pub vault_state: Account<'info, VaultState>,
    #[account(mint::token_program = asset_program)]
    pub asset_mint: InterfaceAccount<'info, AssetMint>,
    #[account(mut)]
    pub admin: Signer<'info>,
    pub asset_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct AddPairToken<'info> {
    #[account(mut, has_one = admin,
        seeds = [b"vault", vault_state.token_mint.as_ref()], bump = vault_state.bump)]
    pub vault_state: Account<'info, VaultState>,
    #[account(init, payer = admin, token::mint = pair_mint,
        token::authority = vault_state, token::token_program = pair_program,
        seeds = [b"vault_tokens_b", vault_state.token_mint.as_ref()], bump)]
    pub vault_token_account_b: InterfaceAccount<'info, AssetAccount>,
    #[account(mint::token_program = pair_program)]
    pub pair_mint: InterfaceAccount<'info, AssetMint>,
    #[account(mut)]
    pub admin: Signer<'info>,
    pub pair_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}


/// All source and destination accounts are bound to our Vault PDA.
/// Pool, config, observations and remaining tick arrays are bound to Raydium Devnet.
#[derive(Accounts)]
pub struct SwapFromVault<'info> {
    #[account(mut, has_one = admin, has_one = vault_token_account_b,
        seeds = [b"vault", vault_state.token_mint.as_ref()], bump = vault_state.bump)]
    pub vault_state: Box<Account<'info, VaultState>>,
    #[account(mut, address = vault_state.vault_token_account)]
    pub vault_token_account_a: Box<InterfaceAccount<'info, AssetAccount>>,
    #[account(mut)]
    pub vault_token_account_b: Box<InterfaceAccount<'info, AssetAccount>>,
    #[account(address = vault_state.token_mint)]
    pub mint_a: Box<InterfaceAccount<'info, AssetMint>>,
    #[account(address = vault_state.token_mint_b)]
    pub mint_b: Box<InterfaceAccount<'info, AssetMint>>,
    pub admin: Signer<'info>,
    /// CHECK: fixed official Raydium CLMM Devnet program; address + executable checked.
    #[account(address = RAYDIUM_CLMM_DEVNET, executable)]
    pub clmm_program: UncheckedAccount<'info>,
    /// CHECK: the pool is our existing week-11 CLMM pool; owner checked.
    #[account(mut, address = AYLA_WEEK11_POOL, owner = RAYDIUM_CLMM_DEVNET)]
    pub pool_state: UncheckedAccount<'info>,
    /// CHECK: Raydium checks this corresponds to pool_state. Owner is verified.
    #[account(owner = RAYDIUM_CLMM_DEVNET)]
    pub amm_config: UncheckedAccount<'info>,
    /// CHECK: Raydium checks the observation belongs to the pool.
    #[account(mut, owner = RAYDIUM_CLMM_DEVNET)]
    pub observation_state: UncheckedAccount<'info>,
    #[account(mut)]
    pub pool_input_vault: Box<InterfaceAccount<'info, AssetAccount>>,
    #[account(mut)]
    pub pool_output_vault: Box<InterfaceAccount<'info, AssetAccount>>,
    pub token_program: Program<'info, Token>,
    pub token_program_2022: Program<'info, Token2022>,
    /// CHECK: restricted to the SPL Memo program.
    #[account(address = MEMO_PROGRAM_ID, executable)]
    pub memo_program: UncheckedAccount<'info>,
    /// CHECK: Raydium verifies pool ownership/start ticks; owner verified here.
    #[account(mut, owner = RAYDIUM_CLMM_DEVNET)]
    pub tick_array_0: UncheckedAccount<'info>,
    /// CHECK: optional second consecutive Raydium tick array.
    #[account(mut, owner = RAYDIUM_CLMM_DEVNET)]
    pub tick_array_1: Option<UncheckedAccount<'info>>,
    /// CHECK: optional third consecutive Raydium tick array.
    #[account(mut, owner = RAYDIUM_CLMM_DEVNET)]
    pub tick_array_2: Option<UncheckedAccount<'info>>,
    /// CHECK: optional bitmap extension (must precede tick arrays in Raydium CPI).
    #[account(mut, owner = RAYDIUM_CLMM_DEVNET)]
    pub tick_array_bitmap_extension: Option<UncheckedAccount<'info>>,
}


/// The single Raydium CPI used for fee collection AND liquidity withdrawal.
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

/// Set up the dedicated guard PDA once without changing the existing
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

/// OpenPositionV2 on our existing Raydium Devnet pool (TVB/token_0, TVA/token_1).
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

/// Withdraw liquidity OR collect fees using Raydium DecreaseLiquidityV2.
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

/// Week 13 recovery: cannot unlock while position is open.
#[derive(Accounts)]
pub struct SyncVault<'info> {
    #[account(mut, has_one = admin, has_one = vault_token_account_b,
        seeds = [b"vault", vault_state.token_mint.as_ref()], bump = vault_state.bump)]
    pub vault_state: Box<Account<'info, VaultState>>,
    #[account(has_one = vault_state,
        seeds = [b"position_guard", vault_state.key().as_ref()], bump = position_guard.bump)]
    pub position_guard: Account<'info, PositionGuard>,
    #[account(address = vault_state.vault_token_account,
        token::mint = mint_a, token::authority = vault_state,
        token::token_program = asset_program)]
    pub vault_token_account_a: Box<InterfaceAccount<'info, AssetAccount>>,
    #[account(token::mint = mint_b, token::authority = vault_state,
        token::token_program = asset_program)]
    pub vault_token_account_b: Box<InterfaceAccount<'info, AssetAccount>>,
    #[account(address = vault_state.token_mint)]
    pub mint_a: Box<InterfaceAccount<'info, AssetMint>>,
    #[account(address = vault_state.token_mint_b)]
    pub mint_b: Box<InterfaceAccount<'info, AssetMint>>,
    pub admin: Signer<'info>,
    pub asset_program: Interface<'info, TokenInterface>,
}

#[derive(Accounts)]
pub struct InitializeReserve<'info> {
    #[account(has_one = admin,
        seeds = [b"vault", asset_mint.key().as_ref()], bump = vault_state.bump)]
    pub vault_state: Account<'info, VaultState>,
    #[account(init, payer = admin, token::mint = asset_mint, token::authority = vault_state,
        token::token_program = asset_program, seeds = [b"vault_tokens", asset_mint.key().as_ref()], bump)]
    pub vault_token_account: InterfaceAccount<'info, AssetAccount>,
    #[account(mint::token_program = asset_program)]
    pub asset_mint: InterfaceAccount<'info, AssetMint>,
    #[account(mut)]
    pub admin: Signer<'info>,
    pub asset_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct InitializeShareMint<'info> {
    #[account(has_one = admin,
        seeds = [b"vault", asset_mint.key().as_ref()], bump = vault_state.bump)]
    pub vault_state: Account<'info, VaultState>,
    #[account(init, payer = admin, mint::decimals = asset_mint.decimals, mint::authority = vault_state,
        mint::token_program = share_program, seeds = [b"share_mint", asset_mint.key().as_ref()], bump)]
    pub share_mint: Account<'info, Mint>,
    pub asset_mint: InterfaceAccount<'info, AssetMint>,
    #[account(mut)]
    pub admin: Signer<'info>,
    pub share_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct VaultAction<'info> {
    #[account(mut, has_one = vault_token_account, has_one = share_mint,
        constraint = vault_state.token_mint == asset_mint.key(),
        seeds = [b"vault", asset_mint.key().as_ref()], bump = vault_state.bump)]
    pub vault_state: Account<'info, VaultState>,
    #[account(mut, token::mint = asset_mint, token::authority = vault_state,
        token::token_program = asset_program)]
    pub vault_token_account: InterfaceAccount<'info, AssetAccount>,
    #[account(mut, mint::authority = vault_state, mint::token_program = share_program)]
    pub share_mint: Account<'info, Mint>,
    #[account(mut, token::mint = asset_mint, token::authority = user,
        token::token_program = asset_program)]
    pub user_token_account: InterfaceAccount<'info, AssetAccount>,
    #[account(mut, token::mint = share_mint, token::authority = user,
        token::token_program = share_program)]
    pub user_share_account: Account<'info, TokenAccount>,
    #[account(mint::token_program = asset_program)]
    pub asset_mint: InterfaceAccount<'info, AssetMint>,
    pub user: Signer<'info>,
    pub asset_program: Interface<'info, TokenInterface>,
    pub share_program: Program<'info, Token>,
    #[account(mut,
        constraint = user_card.owner == user.key() @ VaultError::InvalidMember,
        constraint = user_card.vault == vault_state.key() @ VaultError::InvalidMember,
        seeds = [b"user_card", vault_state.key().as_ref(), user.key().as_ref()], bump = user_card.bump)]
    pub user_card: Account<'info, UserCard>,
}

impl VaultAction<'_> {
    fn sync_balances(&mut self) -> Result<()> {
        self.vault_token_account.reload()?;
        self.share_mint.reload()?;
        self.vault_state.total_tokens = self.vault_token_account.amount;
        self.vault_state.total_shares = self.share_mint.supply;
        Ok(())
    }
}

#[derive(Accounts)]
#[instruction(nonce: u64)]
pub struct Pay<'info> {
    #[account(init, payer = sender, space = 8 + Receipt::INIT_SPACE,
        seeds = [b"payment", sender.key().as_ref(), &nonce.to_le_bytes()], bump)]
    pub receipt: Account<'info, Receipt>,
    #[account(mut)]
    pub sender: Signer<'info>,
    /// CHECK: the recipient key is bound to the recipient token account authority.
    pub recipient: UncheckedAccount<'info>,
    #[account(mint::token_program = asset_program)]
    pub asset_mint: InterfaceAccount<'info, AssetMint>,
    #[account(mut, token::mint = asset_mint, token::authority = sender,
        token::token_program = asset_program)]
    pub sender_tokens: InterfaceAccount<'info, AssetAccount>,
    #[account(mut, token::mint = asset_mint, token::authority = recipient,
        token::token_program = asset_program)]
    pub recipient_tokens: InterfaceAccount<'info, AssetAccount>,
    pub asset_program: Interface<'info, TokenInterface>,
    /// CHECK: the address and executable constraints bind this account to SPL Memo.
    #[account(address = MEMO_PROGRAM_ID, executable)]
    pub memo_program: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[account]
#[derive(InitSpace)]
pub struct Profile {
    pub owner: Pubkey,
    pub counter: u64,
    #[max_len(32)]
    pub alias: String,
}

#[account]
#[derive(InitSpace)]
pub struct VaultState {
    pub admin: Pubkey,
    pub token_mint: Pubkey,
    pub vault_token_account: Pubkey,
    pub share_mint: Pubkey,
    pub total_tokens: u64,
    pub total_shares: u64,
    // New fields for Raydium market integration.
    pub token_mint_b: Pubkey,
    pub vault_token_account_b: Pubkey,
    pub in_market: bool,
    pub bump: u8,
}

/// Stage A: only a registry. It does NOT pretend that a Raydium position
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
    pub vault: Pubkey,
    pub owner: Pubkey,
    pub deposited: u64,
    pub shares: u64,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct Receipt {
    pub sender: Pubkey,
    pub recipient: Pubkey,
    pub mint: Pubkey,
    pub amount: u64,
    pub nonce: u64,
    pub timestamp: i64,
    #[max_len(40)]
    pub reference: String,
}

#[error_code]
pub enum VaultError {
    #[msg("Amount must be positive")]
    ZeroAmount,
    #[msg("Insufficient shares")]
    InsufficientShares,
    #[msg("Math overflow")]
    MathOverflow,
    #[msg("Alias must contain 1 to 32 UTF-8 bytes")]
    InvalidAlias,
    #[msg("Reference must contain 1 to 40 UTF-8 bytes")]
    InvalidReference,
    #[msg("Sender and recipient must differ")]
    SameParty,
    #[msg("Unsupported mint or Token-2022 extension")]
    UnsupportedMint,
    #[msg("Vault reserve must cover issued shares")]
    ReserveInvariant,
    #[msg("Vault member card does not match signer and vault")]
    InvalidMember,
    #[msg("Vault has no shares")]
    VaultEmpty,
    #[msg("Calculated shares would round to zero")]
    SharesTooSmall,
    #[msg("Calculated token withdrawal would round to zero")]
    WithdrawTooSmall,
    #[msg("Vault token balance and share supply must match state")]
    OutOfSync,
    #[msg("Token B is already configured")]
    PairAlreadySet,
    #[msg("Token B must differ from TOKEN_A")]
    SameMint,
    #[msg("Vault is in market; deposits and withdrawals are paused")]
    InMarket,
    #[msg("Token B must be configured first")]
    PairNotConfigured,
    #[msg("Unexpected Mint for pool or Vault token account")]
    WrongMint,
    #[msg("Unexpected token authority for Vault account")]
    WrongAuthority,
    #[msg("This is not the approved A/B Raydium pool")]
    WrongPool,
    #[msg("Input amount is zero or exceeds Vault reserve")]
    InsufficientInput,
    #[msg("Invalid Raydium tick arrays / bitmap extension")]
    InvalidTickArrays,
    #[msg("Unexpected before/after balances for Raydium swap")]
    UnexpectedSwapBalances,
    #[msg("Cannot synchronize unless Vault is in market")]
    NotInMarket,
    #[msg("All Token B must be swapped back to Token A first")]
    TokenBNotZero,
    #[msg("CLMM position is still open; close it before synchronizing the Vault")]
    ActiveClmmPosition,
    #[msg("No active CLMM position is recorded for this Vault")]
    ClmmPositionNotActive,

}
