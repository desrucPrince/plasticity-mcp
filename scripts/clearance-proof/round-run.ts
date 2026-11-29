// Runs round proof cases and writes one summary per family and seed range.
//   node scripts/clearance-proof/round-run.ts --out DIR [--families a,b] [--count N] [--start S] [--segments 256] [--tool PATH]

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { checkRoundCase, type RoundMeasure, type RoundOutcome } from "./round-check.ts";
import { ROUND_FAMILIES } from "./round-families.ts";

const args = new Map<string, string>();
for (let index = 2; index < process.argv.length; index += 2) args.set(process.argv[index]!.replace(/^--/, ""), process.argv[index + 1] ?? "");
const out = resolve(args.get("out") ?? "clearance-round-out");
const count = Number(args.get("count") ?? 1000);
const start = Number(args.get("start") ?? 1);
const segments = Number(args.get("segments") ?? 256);
const families = (args.get("families") ?? Object.keys(ROUND_FAMILIES).join(",")).split(",").filter(Boolean);
const toolPath = resolve(args.get("tool") ?? new URL("../../src/plasticity/body-clearance-round.ts", import.meta.url).pathname);
const tool = await import(pathToFileURL(toolPath).href) as { measureRoundClearance: RoundMeasure };
mkdirSync(out, { recursive: true });

for (const family of families) {
  const make = ROUND_FAMILIES[family];
  if (!make) throw new Error(`Unknown family ${family}`);
  const summaryPath = join(out, `${family}.${start}-${start + count - 1}.summary.json`);
  if (existsSync(summaryPath)) {
    const earlier = JSON.parse(readFileSync(summaryPath, "utf8")) as { failed: number };
    if (earlier.failed > 0) process.exitCode = 1;
    console.log(`${family}: summary exists, skipped`);
    continue;
  }
  const failurePath = join(out, `${family}.${start}-${start + count - 1}.failures.jsonl`);
  const began = Date.now();
  const summary = { family, firstSeed: start, lastSeed: start + count - 1, cases: 0, passed: 0, failed: 0, withConstructedTruth: 0, bracketSegments: segments, toolRelation: {} as Record<string, number>, closestPairKind: {} as Record<string, number>, maxAbsErrorMm: 0, maxAbsErrorSeed: 0, maxBracketWidthMm: 0, apartByBracket: 0, smallestGapMm: Infinity, seconds: 0, tool: toolPath };
  for (let seed = start; seed < start + count; seed += 1) {
    let outcome: RoundOutcome;
    try { outcome = checkRoundCase(make(seed), tool.measureRoundClearance, { bracketSegments: segments, metamorphic: true }); } catch (error) {
      summary.cases += 1; summary.failed += 1;
      appendFileSync(failurePath, `${JSON.stringify({ family, seed, generatorError: String((error as Error)?.stack ?? error) })}\n`);
      continue;
    }
    summary.cases += 1;
    if (outcome.ok) summary.passed += 1; else { summary.failed += 1; appendFileSync(failurePath, `${JSON.stringify(outcome)}\n`); }
    if (outcome.exact) summary.withConstructedTruth += 1;
    if (outcome.tool) {
      summary.toolRelation[outcome.tool.relation] = (summary.toolRelation[outcome.tool.relation] ?? 0) + 1;
      const kind = outcome.tool.kind.replace(" (second on first)", "");
      summary.closestPairKind[kind] = (summary.closestPairKind[kind] ?? 0) + 1;
      if (outcome.tool.relation === "apart") summary.smallestGapMm = Math.min(summary.smallestGapMm, outcome.tool.distanceMm);
    }
    if (outcome.absErrorMm !== undefined && outcome.absErrorMm > summary.maxAbsErrorMm) { summary.maxAbsErrorMm = outcome.absErrorMm; summary.maxAbsErrorSeed = seed; }
    if (outcome.bracket) { summary.maxBracketWidthMm = Math.max(summary.maxBracketWidthMm, outcome.bracket.highMm - outcome.bracket.lowMm); if (outcome.bracket.outerRelation === "apart") summary.apartByBracket += 1; }
  }
  summary.seconds = (Date.now() - began) / 1000;
  writeFileSync(summaryPath, `${JSON.stringify(summary, null, 2)}\n`);
  if (summary.failed > 0) process.exitCode = 1;
  console.log(`${family}: ${summary.passed}/${summary.cases} passed, ${summary.failed} failed, max error vs construction ${summary.maxAbsErrorMm} mm, widest bracket ${summary.maxBracketWidthMm.toFixed(6)} mm, ${summary.seconds.toFixed(1)} s`);
}
