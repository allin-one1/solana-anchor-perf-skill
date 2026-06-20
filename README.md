# Solana Anchor Performance Optimizer Skill

A Claude Code skill that helps Solana/Anchor developers diagnose and fix **Compute Unit (CU) overuse** in on-chain programs.

> **Extends**: [solana-dev-skill](https://github.com/solana-foundation/solana-dev-skill)

---

## The Problem

Solana programs have a hard limit of 1.4M CU per transaction (200k default without explicit budget). Anchor developers frequently hit:

- Transactions failing with `exceeded CUs meter`
- Programs burning 200k+ CU when 20k is achievable
- No clear tooling to find *where* CU is being spent
- Anti-patterns (unordered account fields, unnecessary `mut`, missing `zero_copy`) that silently multiply costs

This skill gives Claude Code the context to diagnose and fix these issues with concrete, tested patterns.

---

## What's Included

```
solana-perf-skill/
├── CLAUDE.md                        # Claude configuration
├── README.md                        # This file
├── install.sh                       # Installer
│
├── skill/
│   ├── SKILL.md                    # Router — loads sub-skills on demand
│   ├── perf-analysis.md            # How to measure CU (Anchor logs, LiteSVM, CLI)
│   └── optimization-patterns.md    # Anti-patterns + fixes with CU estimates
│
├── agents/
│   └── optimizer-agent.yaml        # Anchor performance analysis agent
│
├── commands/
│   └── analyze-cu.md               # /analyze-cu command
│
└── rules/
    └── perf-rules.md               # Agent behavior rules
```

---

## AI-Powered CU Analyzer

The skill ships with a TypeScript CLI tool that combines static analysis with Claude AI:

```bash
# Analyze an Anchor program
npx ts-node tools/analyze.ts ./programs/my_program/src/lib.rs

# Save full JSON report
npx ts-node tools/analyze.ts ./programs/my_program/src/lib.rs --save
```

**What it does:**
1. Static scan — detects 8 anti-pattern types via regex (no API needed)
2. AI analysis — sends code + findings to Claude for CU estimates and before/after fixes

**Example output:**
```
🔍 Scanning lib.rs...
✓ Static scan complete — 12 issues found
🤖 Sending to Claude for AI analysis...

🔴 HIGH SEVERITY
  [P01] Missing zero_copy on large account — line 54
        Vec<T> triggers heap allocation. Use fixed-size arrays + zero_copy.

  [P04] CPI inside loop — line 22
        1000+ CU per iteration base cost. Restructure to single CPI.

🟡 MEDIUM SEVERITY
  [P06] No ComputeBudget instruction
        Add ComputeBudgetProgram.setComputeUnitLimit() in your client.
...

── AI ANALYSIS (Claude) ──
## CU Estimates
- initialize: ~8,000–12,000 CU
- distribute_rewards: ~45,000–80,000 CU  ← main bottleneck

## Top 3 Fixes
...
```

**Requirements:**
- Node.js 18+
- `ANTHROPIC_API_KEY` env var for AI analysis (static scan works without it)

```bash
export ANTHROPIC_API_KEY=sk-ant-...
npx ts-node tools/analyze.ts ./src/lib.rs
```

---

## Installation

```bash
git clone https://github.com/YOUR_USERNAME/solana-perf-skill
cd solana-perf-skill
chmod +x install.sh
./install.sh
```

Non-interactive:
```bash
./install.sh -y
```

---

## Usage

After installation, use in Claude Code:

```
"Optimize my Anchor instruction for CU"
"My transaction fails with ComputeBudget exceeded — here's the code"
"Analyze this account struct for performance anti-patterns"
"How do I measure CU consumption in my Anchor tests?"
/analyze-cu
```

---

## Skill Coverage

### perf-analysis.md
- Measuring CU with `getTransaction` in TypeScript tests
- `solana logs` CLI profiling
- LiteSVM local measurement
- CU checkpoint technique with `msg!`
- Setting `ComputeBudgetProgram` in production
- Diagnosing `exceeded CUs meter` errors

### optimization-patterns.md

| Pattern | Typical CU Saving |
|---|---|
| Account field ordering (largest first) | 5–15% |
| `zero_copy` for large accounts | 50–90% |
| Remove unnecessary `#[account(mut)]` | 3–8% per account |
| `AccountInfo` instead of `Account<T>` for key checks | 10–30% |
| Remove debug `msg!()` | ~100 CU each |
| Move CPI out of loops | 30–70% |
| Fixed arrays instead of `Vec`/`String` | 10–40% |

---

## Design Principles

- **Progressive loading** — SKILL.md routes to sub-files only when relevant. No full context load on every query.
- **Measure first** — The skill always asks for actual code and CU numbers before recommending optimizations.
- **Security non-negotiable** — Rules explicitly forbid removing Anchor constraints for CU savings.
- **No dependencies** — Pure markdown skill files. Nothing to install except this repo.

---

## License

MIT — see [LICENSE](./LICENSE)
