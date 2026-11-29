// Runs proof cases and writes one summary per family. Deterministic: a case is its family name and seed.
//   node scripts/clearance-proof/run.ts --out DIR [--families a,b] [--count N] [--start S] [--tool PATH]
// A family whose summary file exists in DIR is skipped, so an interrupted run can be started again.

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { checkCase, type CaseOutcome, type Measure } from "./check.ts";
import { FAMILIES } from "./families.ts";
import * as roundTool from "../../src/plasticity/body-clearance-round.ts";

const args = new Map<string, string>();
for (let index = 2; index < process.argv.length; index += 2) args.set(process.argv[index]!.replace(/^--/, ""), process.argv[index + 1] ?? "");
const out = resolve(args.get("out") ?? "clearance-proof-out");
const count = Number(args.get("count") ?? 1000);
const start = Number(args.get("start") ?? 1);
const families = (args.get("families") ?? Object.keys(FAMILIES).join(",")).split(",").filter(Boolean);
const toolPath = resolve(args.get("tool") ?? new URL("../../src/plasticity/body-clearance.ts", import.meta.url).pathname);
// --round true: the same flat-faced pairs through the round path (lines and planes only), against the same reference.
const round = args.get("round") === "true";
const tool = round
  ? { measurePolyhedronClearance: ((first, second) => {
      const convert = (body: Parameters<Measure>[0]) => ({ vertices: body.vertices, edges: body.edges.map((edge) => ({ ...edge, kind: "line" as const })), faces: body.faces.map((face) => ({ ...face, kind: "plane" as const })) });
      return roundTool.measureRoundClearance(convert(first), convert(second)) as unknown as ReturnType<Measure>;
    }) as Measure }
  : await import(pathToFileURL(toolPath).href) as { measurePolyhedronClearance: Measure };
mkdirSync(out, { recursive: true });

for (const family of families) {
  const make = FAMILIES[family];
  if (!make) throw new Error(`Unknown family ${family}`);
  const summaryPath = join(out, `${family}.${start}-${start + count - 1}.summary.json`);
  if (existsSync(summaryPath)) {
    const earlier = JSON.parse(readFileSync(summaryPath, "utf8")) as { failed: number; generatorErrors: number };
    if (earlier.failed > 0 || earlier.generatorErrors > 0) process.exitCode = 1;
    console.log(`${family}: summary exists, skipped`);
    continue;
  }
  const failurePath = join(out, `${family}.${start}-${start + count - 1}.failures.jsonl`);
  const began = Date.now();
  const summary = {
    family, firstSeed: start, lastSeed: start + count - 1, cases: 0, passed: 0, failed: 0, generatorErrors: 0,
    truth: { apart: 0, touching: 0, overlap: 0 }, toolRelation: {} as Record<string, number>, closestPairKind: {} as Record<string, number>,
    withConstructedTruth: 0, exactSolves: 0, maxAbsErrorMm: 0, maxAbsErrorSeed: 0, maxErrorUlps: 0, maxCoordinateMm: 0,
    smallestPositiveGapMm: Infinity, largestGapMm: 0, seconds: 0, tool: toolPath,
  };
  for (let seed = start; seed < start + count; seed += 1) {
    let outcome: CaseOutcome;
    try {
      const proofCase = make(seed);
      if (proofCase.constructed) summary.withConstructedTruth += 1;
      outcome = checkCase(proofCase, tool.measurePolyhedronClearance);
    } catch (error) {
      summary.generatorErrors += 1;
      appendFileSync(failurePath, `${JSON.stringify({ family, seed, generatorError: String((error as Error)?.stack ?? error) })}\n`);
      continue;
    }
    summary.cases += 1;
    if (outcome.ok) summary.passed += 1; else { summary.failed += 1; appendFileSync(failurePath, `${JSON.stringify(outcome)}\n`); }
    summary.truth[outcome.truth.overlap ? "overlap" : outcome.truth.distanceMm === 0 ? "touching" : "apart"] += 1;
    if (outcome.tool) {
      summary.toolRelation[outcome.tool.relation] = (summary.toolRelation[outcome.tool.relation] ?? 0) + 1;
      summary.closestPairKind[outcome.tool.kind] = (summary.closestPairKind[outcome.tool.kind] ?? 0) + 1;
      summary.exactSolves += outcome.tool.exactSolves;
    }
    if (outcome.absErrorMm !== undefined && outcome.absErrorMm > summary.maxAbsErrorMm) { summary.maxAbsErrorMm = outcome.absErrorMm; summary.maxAbsErrorSeed = seed; }
    if (outcome.errorUlps !== undefined) summary.maxErrorUlps = Math.max(summary.maxErrorUlps, outcome.errorUlps);
    summary.maxCoordinateMm = Math.max(summary.maxCoordinateMm, outcome.maxCoordinateMm);
    if (!outcome.truth.overlap && outcome.truth.distanceMm > 0) {
      summary.smallestPositiveGapMm = Math.min(summary.smallestPositiveGapMm, outcome.truth.distanceMm);
      summary.largestGapMm = Math.max(summary.largestGapMm, outcome.truth.distanceMm);
    }
  }
  summary.seconds = (Date.now() - began) / 1000;
  writeFileSync(summaryPath, `${JSON.stringify(summary, null, 2)}\n`);
  if (summary.failed > 0 || summary.generatorErrors > 0) process.exitCode = 1;
  console.log(`${family}: ${summary.passed}/${summary.cases} passed, ${summary.failed} failed, ${summary.generatorErrors} generator errors, max error ${summary.maxAbsErrorMm} mm, ${summary.seconds.toFixed(1)} s`);
}
