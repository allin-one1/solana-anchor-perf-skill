#!/usr/bin/env ts-node
/**
 * Solana Anchor CU Analyzer
 * Usage: npx ts-node tools/analyze.ts <path-to-rust-file>
 * 
 * Scans Anchor program code for CU anti-patterns,
 * then sends to Claude API for a detailed analysis report.
 */

import * as fs from "fs";
import * as path from "path";

// ─── Types ────────────────────────────────────────────────────────────────────

interface AntiPattern {
  id: string;
  name: string;
  severity: "HIGH" | "MEDIUM" | "LOW";
  line: number;
  match: string;
  hint: string;
}

interface AnalysisResult {
  file: string;
  lines: number;
  patterns: AntiPattern[];
  claudeReport: string;
}

// ─── Static Pattern Detectors ─────────────────────────────────────────────────

const DETECTORS: Array<{
  id: string;
  name: string;
  severity: "HIGH" | "MEDIUM" | "LOW";
  regex: RegExp;
  hint: string;
}> = [
  {
    id: "P01",
    name: "Missing zero_copy on large account",
    severity: "HIGH",
    regex: /pub\s+\w+:\s*Vec<[^>]+>/g,
    hint: "Vec<T> in account structs triggers heap allocation on every load. Consider fixed-size arrays + zero_copy.",
  },
  {
    id: "P02",
    name: "Unnecessary mut on account",
    severity: "MEDIUM",
    regex: /#\[account\(mut(?:,\s*[^)]+)?\)\]\s*\n\s*pub\s+\w+:\s*Account<'info,\s*\w+>/g,
    hint: "Every #[account(mut)] triggers serialization on exit (~500 CU). Remove mut if you only read the account.",
  },
  {
    id: "P03",
    name: "msg! in hot path",
    severity: "LOW",
    regex: /msg!\s*\(/g,
    hint: "Each msg!() costs ~100 CU. Remove all debug logs before mainnet deployment.",
  },
  {
    id: "P04",
    name: "CPI inside loop",
    severity: "HIGH",
    regex: /for\s+\w+\s+in[\s\S]{0,200}(invoke|invoke_signed|token::transfer|system_program::transfer)/g,
    hint: "CPI inside a loop costs 1000+ CU per iteration base cost. Restructure to single CPI or batch pattern.",
  },
  {
    id: "P05",
    name: "String field in account struct",
    severity: "MEDIUM",
    regex: /pub\s+\w+:\s*String/g,
    hint: "String is heap-allocated and expensive to deserialize. Replace with [u8; N] fixed array.",
  },
  {
    id: "P06",
    name: "No ComputeBudget instruction",
    severity: "MEDIUM",
    regex: /ComputeBudgetProgram|setComputeUnitLimit/g,
    hint: "No explicit compute budget found. Add ComputeBudgetProgram.setComputeUnitLimit() in your client.",
    // This is inverted — we flag when it's ABSENT, handled specially below
  },
  {
    id: "P07",
    name: "Secp256k1 verify on-chain",
    severity: "HIGH",
    regex: /secp256k1|verify_signature|SecpSignatureOffsets/g,
    hint: "Secp256k1 verification costs ~750,000 CU on-chain. Use Solana's native precompile via instruction instead.",
  },
  {
    id: "P08",
    name: "Large account without AccountLoader",
    severity: "MEDIUM",
    regex: /Account<'info,\s*\w+>/g,
    hint: "Standard Account<T> copies full account data to heap. For accounts > 1KB, use AccountLoader<T> with zero_copy.",
  },
];

// ─── Scanner ──────────────────────────────────────────────────────────────────

function scanFile(filePath: string): AntiPattern[] {
  const source = fs.readFileSync(filePath, "utf8");
  const lines = source.split("\n");
  const found: AntiPattern[] = [];

  for (const detector of DETECTORS) {
    // Special case: P06 — flag if compute budget is NOT present
    if (detector.id === "P06") {
      if (!detector.regex.test(source)) {
        found.push({
          id: detector.id,
          name: detector.name,
          severity: detector.severity,
          line: 0,
          match: "(not found in file)",
          hint: detector.hint,
        });
      }
      continue;
    }

    // Reset regex state
    const re = new RegExp(detector.regex.source, detector.regex.flags);
    let match: RegExpExecArray | null;

    while ((match = re.exec(source)) !== null) {
      // Find line number
      const upToMatch = source.slice(0, match.index);
      const lineNum = upToMatch.split("\n").length;

      found.push({
        id: detector.id,
        name: detector.name,
        severity: detector.severity,
        line: lineNum,
        match: match[0].slice(0, 80).replace(/\n/g, " "),
        hint: detector.hint,
      });
    }
  }

  return found;
}

// ─── Claude API Call ──────────────────────────────────────────────────────────

async function analyzeWithClaude(
  sourceCode: string,
  patterns: AntiPattern[],
  fileName: string
): Promise<string> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return "[ANTHROPIC_API_KEY not set — skipping AI analysis. Set it to get full CU report.]";
  }

  const patternSummary =
    patterns.length === 0
      ? "No static anti-patterns detected."
      : patterns
          .map((p) => `- [${p.severity}] ${p.name} (line ${p.line}): ${p.hint}`)
          .join("\n");

  const prompt = `You are an expert Solana/Anchor performance engineer specializing in Compute Unit (CU) optimization.

Analyze this Anchor program file: ${fileName}

## Static analysis already found these potential issues:
${patternSummary}

## Source code:
\`\`\`rust
${sourceCode.slice(0, 6000)}${sourceCode.length > 6000 ? "\n... [truncated]" : ""}
\`\`\`

Provide a structured CU optimization report with:

1. **CU Estimate** — Rough CU range for each instruction you can identify (e.g., "transfer: ~15,000–25,000 CU")
2. **Top 3 Fixes** — The highest-impact changes with before/after code snippets and estimated CU savings
3. **Quick Wins** — Small changes (remove msg!, fix mut) that each save CU with no refactor needed
4. **Risk Assessment** — Any changes that could affect security or behavior

Be specific and quantitative. If you cannot estimate CU without running the code, say so and explain why.
Format output as clean markdown.`;

  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: "claude-sonnet-4-6",
      max_tokens: 1500,
      messages: [{ role: "user", content: prompt }],
    }),
  });

  if (!response.ok) {
    const err = await response.text();
    return `[Claude API error ${response.status}: ${err}]`;
  }

  const data = (await response.json()) as {
    content: Array<{ type: string; text: string }>;
  };
  return data.content
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("\n");
}

// ─── Report Printer ───────────────────────────────────────────────────────────

function printReport(result: AnalysisResult): void {
  const sep = "─".repeat(60);

  console.log(`\n${sep}`);
  console.log(`  Solana Anchor CU Analyzer`);
  console.log(`${sep}`);
  console.log(`  File : ${result.file}`);
  console.log(`  Lines: ${result.lines}`);
  console.log(`  Issues found: ${result.patterns.length}`);
  console.log(`${sep}\n`);

  if (result.patterns.length === 0) {
    console.log("✅ No static anti-patterns detected.\n");
  } else {
    const high = result.patterns.filter((p) => p.severity === "HIGH");
    const med = result.patterns.filter((p) => p.severity === "MEDIUM");
    const low = result.patterns.filter((p) => p.severity === "LOW");

    if (high.length > 0) {
      console.log("🔴 HIGH SEVERITY");
      for (const p of high) {
        console.log(`  [${p.id}] ${p.name} — line ${p.line || "N/A"}`);
        console.log(`        ${p.hint}`);
        if (p.match && p.match !== "(not found in file)") {
          console.log(`        Code: ${p.match}`);
        }
        console.log();
      }
    }

    if (med.length > 0) {
      console.log("🟡 MEDIUM SEVERITY");
      for (const p of med) {
        console.log(`  [${p.id}] ${p.name} — line ${p.line || "N/A"}`);
        console.log(`        ${p.hint}`);
        console.log();
      }
    }

    if (low.length > 0) {
      console.log("🟢 LOW SEVERITY (quick wins)");
      for (const p of low) {
        console.log(`  [${p.id}] ${p.name} — line ${p.line || "N/A"}`);
        console.log(`        ${p.hint}`);
        console.log();
      }
    }
  }

  console.log(`${sep}`);
  console.log("  AI ANALYSIS (Claude)");
  console.log(`${sep}\n`);
  console.log(result.claudeReport);
  console.log(`\n${sep}\n`);
}

// ─── Save JSON Report ─────────────────────────────────────────────────────────

function saveReport(result: AnalysisResult, outputPath: string): void {
  fs.writeFileSync(outputPath, JSON.stringify(result, null, 2));
  console.log(`📄 Full report saved to: ${outputPath}`);
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const args = process.argv.slice(2);

  if (args.length === 0 || args[0] === "--help") {
    console.log(`
Solana Anchor CU Analyzer

Usage:
  npx ts-node tools/analyze.ts <path-to-rust-file> [--save]

Options:
  --save    Save JSON report to ./cu-report.json

Examples:
  npx ts-node tools/analyze.ts ./programs/my_program/src/lib.rs
  npx ts-node tools/analyze.ts ./src/lib.rs --save

Environment:
  ANTHROPIC_API_KEY   Required for AI analysis (get at console.anthropic.com)
    `);
    process.exit(0);
  }

  const filePath = args[0];
  const shouldSave = args.includes("--save");

  if (!fs.existsSync(filePath)) {
    console.error(`❌ File not found: ${filePath}`);
    process.exit(1);
  }

  if (!filePath.endsWith(".rs")) {
    console.warn(`⚠️  Expected a .rs file, got: ${filePath}`);
  }

  console.log(`\n🔍 Scanning ${path.basename(filePath)}...`);

  const source = fs.readFileSync(filePath, "utf8");
  const lines = source.split("\n").length;
  const patterns = scanFile(filePath);

  console.log(`✓ Static scan complete — ${patterns.length} issues found`);
  console.log(`🤖 Sending to Claude for AI analysis...`);

  const claudeReport = await analyzeWithClaude(source, patterns, path.basename(filePath));

  const result: AnalysisResult = {
    file: filePath,
    lines,
    patterns,
    claudeReport,
  };

  printReport(result);

  if (shouldSave) {
    saveReport(result, "./cu-report.json");
  }
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
