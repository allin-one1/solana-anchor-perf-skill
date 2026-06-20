# Anchor Performance Analysis

How to measure, interpret, and fix Compute Unit consumption in Anchor programs.

---

## Step 1 — Measure Before You Optimize

Never optimize blind. Get real CU numbers first.

### Method A: Anchor Test Logs (Recommended)

```typescript
// In your Anchor test file
import * as anchor from "@coral-xyz/anchor";

it("measures CU for my_instruction", async () => {
  const tx = await program.methods
    .myInstruction(args)
    .accounts({ ... })
    .rpc({ commitment: "confirmed" });

  // Fetch the transaction and read compute units
  const txDetails = await provider.connection.getTransaction(tx, {
    commitment: "confirmed",
    maxSupportedTransactionVersion: 0,
  });

  const computeUnitsUsed = txDetails?.meta?.computeUnitsConsumed;
  console.log(`CU used: ${computeUnitsUsed}`);
});
```

### Method B: solana logs (CLI)

```bash
# Run a transaction and stream logs
solana logs | grep "consumed"
# Output: Program consumed 45231 of 200000 compute units
```

### Method C: LiteSVM (fast local testing, 2026 stack)

```rust
// In Rust tests using LiteSVM
use litesvm::LiteSVM;

let mut svm = LiteSVM::new();
// ... setup accounts ...
let result = svm.send_transaction(tx)?;
println!("CU used: {}", result.compute_units_consumed);
```

---

## Step 2 — Read the Anchor Log Output

When you run `anchor test`, look for these lines:

```
Program log: Instruction: MyInstruction
Program consumption: 45231 of 200000 compute units consumed
Program my_program success
```

**Red flags:**
- > 100k CU for a simple instruction → almost certainly a layout or redundant read issue
- > 200k CU → transaction will fail on mainnet without explicit budget increase
- CU spikes on specific accounts → account deserialization is expensive

---

## Step 3 — Set Compute Budget Explicitly

For production, always set a compute budget:

```typescript
import {
  ComputeBudgetProgram,
  Transaction,
} from "@solana/web3.js";

const modifyComputeUnits = ComputeBudgetProgram.setComputeUnitLimit({
  units: 80_000, // Set to ~20% above your measured usage
});

const addPriorityFee = ComputeBudgetProgram.setComputeUnitPrice({
  microLamports: 1_000, // Priority fee for faster inclusion
});

const tx = new Transaction()
  .add(modifyComputeUnits)
  .add(addPriorityFee)
  .add(yourInstruction);
```

**Rule:** Set limit to measured CU × 1.2. Never use 200k as a default.

---

## Step 4 — Isolate the Expensive Part

Add `msg!` macros as CU checkpoints inside your Anchor instruction:

```rust
#[program]
pub mod my_program {
    use super::*;

    pub fn my_instruction(ctx: Context<MyInstruction>, args: Args) -> Result<()> {
        msg!("CU checkpoint A"); // Check logs: CU at this point
        
        let account_data = &ctx.accounts.some_account;
        
        msg!("CU checkpoint B"); // How much did that account load cost?
        
        // ... logic ...
        
        msg!("CU checkpoint C");
        
        Ok(())
    }
}
```

In logs, the difference between checkpoints tells you exactly where CU is being spent.

**Remove all `msg!` before mainnet deployment** — each log costs ~100 CU.

---

## Step 5 — Common CU Costs (2026 Reference)

| Operation | Approximate CU Cost |
|---|---|
| `msg!()` log call | ~100 CU |
| Account deserialization (Anchor `Account<T>`) | 500–5000 CU depending on size |
| `zero_copy` account load | ~50 CU |
| SHA256 hash | ~200 CU per 32 bytes |
| CPI call (cross-program invocation) | ~1000 CU base + callee CU |
| Secp256k1 signature verify | ~750,000 CU — avoid on-chain |
| Iterator over Vec<T> of 100 items | ~5,000–20,000 CU |
| `emit!()` event | ~200 CU |

---

## Step 6 — Diagnosing Transaction Failures

### Error: `exceeded CUs meter at BPF instruction X`

1. Check your compute budget — you may have no `setComputeUnitLimit` instruction
2. Measure actual CU with the methods above
3. The program is likely hitting 200k default limit

### Error: `Program failed to complete`

Can be CU exhaustion OR a panic. Check:

```bash
solana logs --filter <your_program_id>
```

Look for `Program log: panicked at` vs `consumed X of Y compute units`.

### Transaction too large

If adding `ComputeBudgetProgram` instructions makes tx too large:
- Use versioned transactions (V0)
- Use address lookup tables (ALTs) for repeated accounts

---

## Profiling Checklist

Before submitting for review or deploying:

- [ ] Measured CU on all instructions with `getTransaction`
- [ ] No instruction exceeds 100k CU (or documented why)
- [ ] `ComputeBudgetProgram.setComputeUnitLimit` in all production transactions
- [ ] All debug `msg!()` removed
- [ ] Tested with LiteSVM or Mollusk locally
- [ ] Verified on devnet before mainnet
