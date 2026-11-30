//! Deposit and redemption build on the simple_vault supplied in the coursework archive.
#![allow(unexpected_cfgs)]
use anchor_lang::prelude::*;
use anchor_lang::solana_program::{instruction::Instruction, program::invoke};
use anchor_spl::token_2022::spl_token_2022::{
    extension::{BaseStateWithExtensions, ExtensionType, StateWithExtensions},
    state::Mint as RawMint,
};
use anchor_spl::{
    token::{self, Burn, Mint, MintTo, Token, TokenAccount},
    token_interface::{
        self, Mint as AssetMint, TokenAccount as AssetAccount, TokenInterface, TransferChecked,
    },
};

declare_id!("BwLjYpPwXME8wLJsarrLoFFm67WTJJpGNfg7vh2msp7V");

const MEMO_PROGRAM_ID: Pubkey = Pubkey::new_from_array([
    5, 74, 83, 90, 153, 41, 33, 6, 77, 36, 232, 113, 96, 218, 56, 124, 124, 53, 181, 221, 188, 146,
    187, 129, 228, 31, 168, 64, 65, 5, 68, 141,
]);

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
        vault.bump = ctx.bumps.vault_state;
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
    pub bump: u8,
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
}
