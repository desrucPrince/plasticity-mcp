// Mutation check of the proof: each mutant is the tool with one deliberate defect. The proof is only worth its
// pass if it fails every one of them.
//   node scripts/clearance-proof/mutants.ts --out DIR [--count N]

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { checkCase, type Measure } from "./check.ts";
import { FAMILIES } from "./families.ts";

const args = new Map<string, string>();
for (let index = 2; index < process.argv.length; index += 2) args.set(process.argv[index]!.replace(/^--/, ""), process.argv[index + 1] ?? "");
const out = resolve(args.get("out") ?? "clearance-mutants-out");
const count = Number(args.get("count") ?? 400);
const sourcePath = new URL("../../src/plasticity/body-clearance.ts", import.meta.url).pathname;
const source = readFileSync(sourcePath, "utf8");
mkdirSync(out, { recursive: true });

const MUTANTS: Array<{ name: string; defect: string; find: string; replace: string }> = [
  { name: "no-vertex-face-first", defect: "vertices of the first body are not tested against faces of the second", find: "  vertexFace(a, b, true);\n", replace: "" },
  { name: "no-vertex-face-second", defect: "vertices of the second body are not tested against faces of the first", find: "  vertexFace(b, a, false);\n", replace: "" },
  { name: "no-edge-edge", defect: "edge pairs are not tested", find: "for (let i = 0; i < a.edgeIds.length; i += 1) {\n    const p1", replace: "for (let i = 0; i < 0; i += 1) {\n    const p1" },
  { name: "no-edge-through-face-first", defect: "edges of the first body through faces of the second are not found", find: "  edgeThroughFace(a, b, true);\n", replace: "" },
  { name: "no-edge-through-face-second", defect: "edges of the second body through faces of the first are not found", find: "  edgeThroughFace(b, a, false);\n", replace: "" },
  { name: "no-interior-edge-pair", defect: "two edges are only compared at their ends", find: "    if (s > 0 && s < 1 && t > 0 && t < 1) consider(s, t);\n", replace: "" },
  { name: "no-exact-near-parallel", defect: "nearly parallel edges are only compared at their ends", find: "  counts.exactEdgePairSolves += 1;\n  const exact = exactInteriorClosest(p1, q1, p2, q2);", replace: "  const exact = null as ReturnType<typeof exactInteriorClosest>;" },
  { name: "no-end-case", defect: "one of the four end cases of an edge pair is missing", find: "  consider(1, clamp01((b + f) / e));\n", replace: "" },
  { name: "wrong-end-projection", defect: "an end of one edge is projected to the wrong side", find: "  consider(clamp01(-c / a), 0);", replace: "  consider(clamp01(c / a), 0);" },
  { name: "no-containment", defect: "a body inside the other is reported as apart", find: "    if (a.componentVertices.some((vertex) => insideSolid(b, a.points[vertex]!, counts))) relation = \"first-inside-second\";\n    else if (b.componentVertices.some((vertex) => insideSolid(a, b.points[vertex]!, counts))) relation = \"second-inside-first\";\n", replace: "" },
  { name: "containment-one-lump", defect: "only one lump of a body is tested for lying inside the other", find: "a.componentVertices.some((vertex) => insideSolid(b", replace: "a.componentVertices.slice(0, 1).some((vertex) => insideSolid(b" },
  { name: "parity-inverted", defect: "inside and outside are swapped", find: "const inside = crossings % 2 === 1;", replace: "const inside = crossings % 2 === 0;" },
  { name: "edge-prune-too-eager", defect: "edge pairs are dropped by a bound that is too tight", find: "      if (gapSquared >= bestSquared) continue;", replace: "      if (gapSquared * 4 >= bestSquared) continue;" },
  { name: "vertex-prune-too-eager", defect: "vertex-face pairs are dropped by a bound that is too tight", find: "        if (Math.abs(height) >= best) continue;", replace: "        if (Math.abs(height) * 2 >= best) continue;" },
  { name: "box-prune-too-eager", defect: "vertices are dropped by a body bound that is too tight", find: "if (boxPointDistanceSquared(faceBody.min, faceBody.max, point) >= bestSquared) continue;", replace: "if (boxPointDistanceSquared(faceBody.min, faceBody.max, point) * 4 >= bestSquared) continue;" },
  { name: "vertex-face-ignores-trim", defect: "a vertex is measured to the whole plane of a face, not to the trimmed face", find: "        if (!insideFace(face, dot(offset, face.u), dot(offset, face.v))) continue;\n        best = Math.abs(height);", replace: "        best = Math.abs(height);" },
  { name: "through-face-ignores-trim", defect: "an edge that crosses the plane of a face counts as crossing the face", find: "        if (!insideFace(face, dot(offset, face.u), dot(offset, face.v))) continue;\n        best = 0;", replace: "        best = 0;" },
  { name: "face-trim-skips-edge", defect: "the last boundary edge of every face is ignored in the trim test", find: "  for (let index = 0; index < segments.length; index += 4) {\n    const ay = segments[index + 1]!;", replace: "  for (let index = 0; index < segments.length - 4; index += 4) {\n    const ay = segments[index + 1]!;" },
  { name: "contact-tolerance-wide", defect: "gaps below 0.001 mm count as contact", find: "export const CONTACT_TOLERANCE_MM = 1e-5;", replace: "export const CONTACT_TOLERANCE_MM = 1e-3;" },
  { name: "wrong-foot-point", defect: "the closest point on a face is on the wrong side of the vertex", find: "const foot = subtract(point, scale(face.normal, height));", replace: "const foot = add(point, scale(face.normal, height));" },
  { name: "wrong-feature", defect: "the closest feature names the wrong end of an edge", find: "featureA = closest.s === 0 ? { type: \"vertex\", id: a.vertexIds[a.edgeStart[i]!]! }", replace: "featureA = closest.s === 0 ? { type: \"vertex\", id: a.vertexIds[a.edgeEnd[i]!]! }" },
  { name: "float-near-parallel", defect: "nearly parallel edges are solved in doubles, not exactly", find: "  if (determinant > NEAR_PARALLEL * a * e) {", replace: "  if (determinant > 0) {" },
  { name: "float-near-parallel-bound", defect: "the test for when the exact solve is needed is too optimistic", find: "  if (best.distanceSquared - 4 * determinantBound / (a + e) >= limitSquared) return best;", replace: "  if (best.distanceSquared - 1e-6 * determinantBound / (a + e) >= limitSquared) return best;" },
];

const families = Object.keys(FAMILIES);
const report: Array<{ name: string; defect: string; killed: boolean; by?: { family: string; seed: number; failure: string }; casesRun: number }> = [];
for (const mutant of MUTANTS) {
  const parts = source.split(mutant.find);
  if (parts.length !== 2) throw new Error(`Mutant ${mutant.name}: its text occurs ${parts.length - 1} times in the tool, expected once`);
  const path = join(out, `body-clearance.${mutant.name}.ts`);
  writeFileSync(path, parts.join(mutant.replace));
  const tool = await import(pathToFileURL(path).href) as { measurePolyhedronClearance: Measure };
  let by: { family: string; seed: number; failure: string } | undefined;
  let casesRun = 0;
  search: for (let seed = 1; seed <= count; seed += 1) for (const family of families) {
    casesRun += 1;
    const outcome = checkCase(FAMILIES[family]!(seed), tool.measurePolyhedronClearance);
    if (!outcome.ok) { by = { family, seed, failure: outcome.failures[0]! }; break search; }
  }
  report.push({ name: mutant.name, defect: mutant.defect, killed: Boolean(by), ...(by ? { by } : {}), casesRun });
  console.log(`${by ? "killed  " : "SURVIVED"} ${mutant.name}${by ? ` by ${by.family} seed ${by.seed} after ${casesRun} cases: ${by.failure}` : ` after ${casesRun} cases`}`);
}
writeFileSync(join(out, "mutants.json"), `${JSON.stringify({ casesPerMutantLimit: count * families.length, mutants: report }, null, 2)}\n`);
const survivors = report.filter((entry) => !entry.killed);
console.log(`${report.length - survivors.length}/${report.length} mutants killed`);
process.exitCode = survivors.length === 0 ? 0 : 1;
