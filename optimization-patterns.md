# Anchor Optimization Patterns

Anti-patterns that waste CU and the correct alternatives. Each section is self-contained — load only what's relevant.

---

## Pattern 1: Account Layout (High Impact)

### ❌ Anti-pattern: Unordered fields cause padding waste

```rust
// BAD: Rust adds hidden padding bytes → bigger account → more CU to deserialize
#[account]
pub struct BadState {
    pub is_active: bool,      // 1 byte
    // 7 bytes padding added by compiler!
    pub amount: u64,          // 8 bytes
    pub owner: Pubkey,        // 32 bytes
    pub count: u8,            // 1 byte
    // 7 bytes padding!
    pub timestamp: i64,       // 8 bytes
}
// Total on-chain: 64 bytes (but only 51 bytes of real data)
```

```rust
// GOOD: Largest fields first, group same-size types
#[account]
pub struct GoodState {
    pub owner: Pubkey,        // 32 bytes
    pub amount: u64,          // 8 bytes
    pub timestamp: i64,       // 8 bytes
    pub count: u8,            // 1 byte
    pub is_active: bool,      // 1 byte
    // 6 bytes padding at end (unavoidable but minimal)
}
// Total on-chain: 58 bytes — saves 6 bytes × every deserialization
```

**Rule:** Order fields largest → smallest. Group u64/i64/Pubkey first, booleans/u8 last.

---

## Pattern 2: Zero-Copy Accounts (High Impact for Large Accounts)

### When to use `zero_copy`

Use when your account is > 1KB or contains large arrays/Vecs.

```rust
// BAD: Standard Anchor account with large Vec
#[account]
pub struct BigState {
    pub entries: Vec<Entry>,  // 1000 entries × 64 bytes = 64KB
    // Anchor will deserialize ALL 64KB on every access → massive CU
}
```

```rust
// GOOD: Zero-copy with fixed-size array
use anchor_lang::prelude::*;

#[account(zero_copy)]
#[repr(C)]
pub struct BigState {
    pub entries: [Entry; 1000],  // Same data, zero-copy access
    pub count: u64,
}

// In your account struct:
#[derive(Accounts)]
pub struct MyInstruction<'info> {
    #[account(zero_copy)]  // <-- key: use AccountLoader, not Account
    pub big_state: AccountLoader<'info, BigState>,
}

// In your instruction:
pub fn my_instruction(ctx: Context<MyInstruction>) -> Result<()> {
    let state = ctx.accounts.big_state.load()?;  // No heap allocation
    // Access fields directly — OS maps memory, no copy
    let entry = state.entries[42];
    Ok(())
}
```

**CU savings:** 10x–50x reduction for large accounts. Standard `Account<T>` copies entire account to heap. `AccountLoader<T>` doesn't.

**Constraints:**
- Account must be `#[repr(C)]` (no padding surprises)
- No `Vec` — use fixed-size arrays `[T; N]`
- No `String` — use `[u8; N]`
- Requires `bytemuck::Pod + bytemuck::Zeroable` derives

---

## Pattern 3: Redundant Account Reads

### ❌ Anti-pattern: Reading accounts you don't need

```rust
// BAD: Loading full account just to check one field
#[derive(Accounts)]
pub struct CheckOwner<'info> {
    pub config: Account<'info, Config>,       // 500 CU to deserialize
    pub user_state: Account<'info, UserState>, // 800 CU to deserialize
    // But you only need config.owner ...
}
```

```rust
// GOOD: Use constraints to validate without loading
#[derive(Accounts)]
pub struct CheckOwner<'info> {
    #[account(
        constraint = config.owner == user.key() @ ErrorCode::InvalidOwner
    )]
    pub config: Account<'info, Config>,
    // Only load what you actually use in the instruction body
    /// CHECK: We only need the key, not the data
    pub user: UncheckedAccount<'info>,
}
```

```rust
// ALSO GOOD: Use AccountInfo for key-only checks
#[derive(Accounts)]
pub struct TransferAuthority<'info> {
    /// CHECK: Only checking the key matches stored authority
    pub authority: AccountInfo<'info>,
}
```

**Rule:** If you only need an account's `key()`, use `AccountInfo` or `UncheckedAccount`. Only use `Account<T>` when you need the deserialized data.

---

## Pattern 4: CPI Call Optimization

### ❌ Anti-pattern: CPI inside a loop

```rust
// BAD: Each CPI costs ~1000 CU base + callee execution
pub fn distribute_rewards(ctx: Context<Distribute>) -> Result<()> {
    for recipient in ctx.accounts.recipients.iter() {
        // This CPI runs N times — N × (1000 + transfer CU)
        token::transfer(
            ctx.accounts.transfer_ctx(),
            amount,
        )?;
    }
    Ok(())
}
```

```rust
// GOOD: Batch where possible, or restructure to single CPI
// Option A: Use a dedicated batch transfer instruction
// Option B: Accumulate state on-chain, let users claim individually
// Option C: Use Token-2022 transfer hooks for complex logic

// If you must loop, minimize what's inside the loop:
pub fn distribute_rewards(ctx: Context<Distribute>) -> Result<()> {
    let cpi_accounts = token::Transfer {
        from: ctx.accounts.vault.to_account_info(),
        to: ctx.accounts.recipient.to_account_info(),
        authority: ctx.accounts.authority.to_account_info(),
    };
    // Build CPI context ONCE outside the loop
    let cpi_ctx = CpiContext::new(
        ctx.accounts.token_program.to_account_info(),
        cpi_accounts,
    );
    token::transfer(cpi_ctx, total_amount)?; // Single CPI
    Ok(())
}
```

---

## Pattern 5: Unnecessary Serialization

### ❌ Anti-pattern: Modifying accounts you don't need to save

```rust
// BAD: Account marked mut but only read
#[derive(Accounts)]
pub struct ReadOnly<'info> {
    #[account(mut)]  // <-- unnecessary mut adds ~500 CU for write-back
    pub config: Account<'info, Config>,
}
```

```rust
// GOOD: Only mark accounts mut when you actually write to them
#[derive(Accounts)]
pub struct ReadOnly<'info> {
    pub config: Account<'info, Config>,  // Read-only = no write-back CU
}
```

**Rule:** Every `#[account(mut)]` triggers serialization on instruction exit. Remove `mut` from accounts you only read.

---

## Pattern 6: String and Vec Storage

### ❌ Anti-pattern: Dynamic strings on-chain

```rust
// BAD: Vec<u8> and String are heap-allocated, expensive to deserialize
#[account]
pub struct BadMetadata {
    pub name: String,           // Dynamic, unknown size
    pub description: Vec<u8>,   // Same problem
}
```

```rust
// GOOD: Fixed-size byte arrays
#[account]
pub struct GoodMetadata {
    pub name: [u8; 32],         // Fixed, zero-copy friendly
    pub description: [u8; 128], // Pad to max expected size
}

// Helper to convert:
impl GoodMetadata {
    pub fn set_name(&mut self, name: &str) {
        let bytes = name.as_bytes();
        let len = bytes.len().min(32);
        self.name[..len].copy_from_slice(&bytes[..len]);
    }
    
    pub fn get_name(&self) -> &str {
        let end = self.name.iter().position(|&b| b == 0).unwrap_or(32);
        std::str::from_utf8(&self.name[..end]).unwrap_or("")
    }
}
```

---

## Pattern 7: Anchor Constraint Ordering

Anchor evaluates constraints in order. Put cheap checks first:

```rust
// BAD: Expensive account load happens before cheap check fails
#[derive(Accounts)]
pub struct BadOrder<'info> {
    #[account(mut, has_one = authority)]  // Loads + deserializes first
    pub state: Account<'info, State>,
    #[account(constraint = clock.unix_timestamp > 1000000)]  // Then checks time
    pub clock: Sysvar<'info, Clock>,
    pub authority: Signer<'info>,
}
```

```rust
// GOOD: Sysvar checks are cheap, do them first via instruction logic
// Or structure accounts so signers (free) validate before loads
#[derive(Accounts)]
pub struct GoodOrder<'info> {
    pub authority: Signer<'info>,          // Free — just key check
    #[account(mut, has_one = authority)]   // Now load + check owner
    pub state: Account<'info, State>,
}
```

---

## Pattern 8: Event Emission vs Logging

```rust
// BAD: msg! with large data is expensive
pub fn transfer(ctx: Context<Transfer>, amount: u64) -> Result<()> {
    msg!("Transfer from {} to {} amount {}", 
         ctx.accounts.from.key(),   // Pubkey formatting is expensive
         ctx.accounts.to.key(), 
         amount);
    Ok(())
}
```

```rust
// GOOD: Use emit! for structured data (cheaper, indexable)
#[event]
pub struct TransferEvent {
    pub from: Pubkey,
    pub to: Pubkey,
    pub amount: u64,
}

pub fn transfer(ctx: Context<Transfer>, amount: u64) -> Result<()> {
    emit!(TransferEvent {
        from: ctx.accounts.from.key(),
        to: ctx.accounts.to.key(),
        amount,
    });
    Ok(())
}
```

---

## Quick Reference: CU Reduction Checklist

| Fix | Typical CU Saving |
|---|---|
| Reorder account fields (largest first) | 5–15% |
| Switch large accounts to `zero_copy` | 50–90% |
| Remove unnecessary `mut` from accounts | 3–8% per account |
| Replace `Account<T>` with `AccountInfo` for key-only checks | 10–30% |
| Remove `msg!` debug logs | 1–5% (100 CU each) |
| Move CPI out of loops | 30–70% |
| Replace `Vec`/`String` with fixed arrays | 10–40% |
| Add `ComputeBudgetProgram` instruction | Prevents failures, no CU saving |
