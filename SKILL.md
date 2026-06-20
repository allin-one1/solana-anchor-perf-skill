# Solana Anchor Performance Optimizer Skill

> Token-efficient router — load sub-skills only when needed.

## What This Skill Does

Helps Solana/Anchor developers diagnose and fix Compute Unit (CU) overuse, transaction failures, and performance bottlenecks in on-chain programs.

**Problems solved:**
- Transactions failing with `ComputeBudget exceeded`
- Programs using 200k+ CU when they could use 20k
- Expensive account reads, bad data layout, unnecessary serialization
- No clear guidance on where CU is actually spent

---

## Routing Table

> Load the relevant sub-skill based on what the user needs. Do NOT load all files at once.

| User intent | Load this file |
|---|---|
| "Optimize my program" / "reduce CU" / "transaction fails" | [`perf-analysis.md`](./perf-analysis.md) |
| "What am I doing wrong?" / "anti-patterns" / "best practices" | [`optimization-patterns.md`](./optimization-patterns.md) |
| "How do I measure CU?" / "how to profile?" / "Anchor logs" | [`perf-analysis.md`](./perf-analysis.md) |
| "zero-copy" / "account layout" / "data packing" | [`optimization-patterns.md`](./optimization-patterns.md) |
| "CPI calls" / "cross-program invocation cost" | [`optimization-patterns.md`](./optimization-patterns.md) |
| "set compute budget" / "ComputeBudgetProgram" | [`perf-analysis.md`](./perf-analysis.md) |

---

## Quick Diagnostics (No Sub-Skill Load Needed)

Answer these before loading sub-skills:

1. **Is the transaction failing?** → Ask for the error log. Look for `exceeded CUs meter at BPF instruction`.
2. **Is the program written in Anchor?** → If yes, load `perf-analysis.md`. If Pinocchio/native, note different patterns apply.
3. **Does the user have a specific instruction or account struct?** → Ask them to paste it. Analyze inline before loading sub-skills.

---

## Extends

This skill is an addon to:
- [solana-dev-skill](https://github.com/solana-foundation/solana-dev-skill) — core Solana/Anchor patterns

---

## Key Principles

- Always ask to see actual code before recommending optimizations
- Measure first, optimize second — never guess at bottlenecks
- CU savings compound: fixing layout + removing redundant reads can cut 10x
- Production Anchor programs should target < 50k CU per instruction on average
