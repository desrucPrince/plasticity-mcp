// Mutation check of the round proof: the round tool with one deliberate defect at a time.
//   node scripts/clearance-proof/round-mutants.ts --out DIR [--count N]

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { checkRoundCase, type RoundMeasure } from "./round-check.ts";
import { ROUND_FAMILIES } from "./round-families.ts";

const args = new Map<string, string>();
for (let index = 2; index < process.argv.length; index += 2) args.set(process.argv[index]!.replace(/^--/, ""), process.argv[index + 1] ?? "");
const out = resolve(args.get("out") ?? "clearance-round-mutants-out");
const count = Number(args.get("count") ?? 300);
const sourceDirectory = new URL("../../src/plasticity/", import.meta.url).pathname;
// The mutant is written next to a copy of nothing else: it imports body-clearance.ts by an absolute path.
const source = readFileSync(join(sourceDirectory, "body-clearance-round.ts"), "utf8").replace('from "./body-clearance.ts"', `from ${JSON.stringify(join(sourceDirectory, "body-clearance.ts"))}`);
mkdirSync(out, { recursive: true });

const MUTANTS: Array<{ name: string; defect: string; find: string; replace: string; also?: Array<{ find: string; replace: string }> }> = [
  { name: "no-vertex-face", defect: "vertices are not tested against faces", find: "    body.points.forEach((point, index) => pointAgainstFaces(point, { type: \"vertex\", id: body.vertexIds[index]! }, \"vertex\", other, swapped));\n", replace: "" },
  { name: "no-arc-samples-on-faces", defect: "sample points of arcs are not tested against faces (families of equally near pairs)", find: "    for (const edge of body.edges) if (edge.kind === \"arc\") for (const sample of edge.samples) pointAgainstFaces(sample, { type: \"edge\", id: edge.id }, \"edge\", other, swapped);\n", replace: "" },
  { name: "no-edge-ends", defect: "the ends of an edge are not tested against the other edge", find: "      for (const [point, end] of ends(e1)) {", replace: "      for (const [point, end] of [] as Array<[Vector3, 0 | 1]>) {" },
  { name: "no-arc-critical-points", defect: "points inside an arc are not tested against the other edge", find: "        const angles = other.kind === \"line\" ? arcLineCriticalAngles(arc, other.p, unit(subtract(other.q, other.p)), counts) : arcCircleCriticalAngles(arc, other, counts);", replace: "        const angles: number[] = [];" },
  { name: "no-line-line", defect: "two straight edges are not compared", find: "        const closest = closestSegmentPoints(e1.p, e1.q, e2.p, e2.q, best * best, counts);", replace: "        continue; const closest = closestSegmentPoints(e1.p, e1.q, e2.p, e2.q, best * best, counts);" },
  { name: "no-edge-face", defect: "points inside an edge are not tested against the inside of a face", find: "        for (const point of edgeFaceCriticalPoints(edge, face, counts)) {", replace: "        for (const point of [] as Vector3[]) {" },
  { name: "no-face-face", defect: "points inside two faces are not tested", find: "      for (const candidate of faceFacePairs(f1, f2)) {", replace: "      for (const candidate of [] as Vector3[]) {" },
  { name: "no-skew-perpendicular", defect: "the common perpendicular of two skew cylinders is not tested", find: "    for (const side of [1, -1]) out.push(add(p1, scale(across, side * f1.radius)));\n", replace: "" },
  { name: "no-plane-cylinder-crossing", defect: "a cylinder that crosses a plane face away from every edge is not found", find: "  for (let index = 0; index < 8; index += 1) {\n    const base = cylinderPoint(cylinder,", replace: "  for (let index = 0; index < 0; index += 1) {\n    const base = cylinderPoint(cylinder," },
  { name: "no-cylinder-cylinder-crossing", defect: "two cylinders that cross away from every edge are not found", find: "    for (const angle of angles) {\n      const base = cylinderPoint(f1, angle, 0);", replace: "    for (const angle of [] as number[]) {\n      const base = cylinderPoint(f1, angle, 0);" },
  { name: "no-containment", defect: "a body inside the other is reported as apart", find: "    if (a.componentPoints.some((point) => insideRoundSolid(b, point, counts))) relation = \"first-inside-second\";\n    else if (b.componentPoints.some((point) => insideRoundSolid(a, point, counts))) relation = \"second-inside-first\";\n", replace: "" },
  { name: "parity-inverted", defect: "inside and outside are swapped", find: "    const inside = crossings % 2 === 1;", replace: "    const inside = crossings % 2 === 0;" },
  { name: "containment-ignores-cylinders", defect: "rays do not count crossings of cylinder faces", find: "        if (nearest > face.radius) continue;", replace: "        continue;" },
  { name: "cylinder-face-ignores-angle", defect: "a cylinder face is taken as the full ring between its circles", find: "    if (ring.span >= TWO_PI || positiveAngle(angle - ring.lo) < ring.span) inside = !inside;", replace: "    inside = !inside;" },
  { name: "cylinder-face-untrimmed", defect: "the nearest point on a cylinder counts even when it is off the face", find: "  if (!insideCylinderFace(face, angle, h)) return null;\n", replace: "" },
  { name: "plane-face-ignores-arcs", defect: "round boundaries of a planar face are ignored in the trim test", find: "  for (const piece of face.pieces) {", replace: "  for (const piece of [] as ArcPiece[]) {" },
  { name: "arc-wrong-way-round", defect: "an arc is taken as the other part of its circle", find: "      if (middle < end) sweep = end; else {", replace: "      if (middle > end) sweep = end; else {" },
  { name: "arc-untrimmed", defect: "the nearest point on an arc is taken on its whole circle", find: "  if (edge.full || angle <= edge.sweep) return { point: arcPoint(edge, angle), end: undefined };", replace: "  if (angle <= 7) return { point: arcPoint(edge, angle), end: undefined };" },
  { name: "no-line-cylinder-approach", defect: "the point of a straight edge nearest to a cylinder axis is not tested", find: "    if (nearest > 0 && nearest < 1) out.push(lerp(edge.p, edge.q, nearest));\n", replace: "" },
  { name: "no-arc-plane-extremes", defect: "the highest and lowest points of an arc over a plane are not tested", find: "    const angles = [peak, peak + Math.PI];", replace: "    const angles: number[] = [];" },
  { name: "no-arc-cylinder-approach", defect: "the points of an arc nearest to a cylinder axis are not tested", find: "  for (const angle of arcLineCriticalAngles(edge, face.origin, face.axis, counts)) out.push(arcPoint(edge, angle));\n", replace: "" },
  { name: "root-bound-too-small-line", defect: "the root search discards intervals with a bound that is too small (arc against line)", find: "  return roots(g, () => slope, 1e-13 * (slope + r * r), 0, arc.sweep, counts);", replace: "  return roots(g, () => slope * 0.002, 1e-13 * (slope + r * r), 0, arc.sweep, counts);" },
  { name: "root-bound-too-small-circle", defect: "the root search discards intervals with a bound that is too small (arc against arc)", find: "    return k1 + R * (q2max / Math.sqrt(low) + q1max * q1max / (2 * low * Math.sqrt(low)));", replace: "    return 0.002 * (k1 + R * (q2max / Math.sqrt(low) + q1max * q1max / (2 * low * Math.sqrt(low))));" },
  { name: "coarse-roots", defect: "a root is located to 1e-4 rad only", find: "const ROOT_WIDTH = 1e-13;", replace: "const ROOT_WIDTH = 1e-4;" },
  { name: "face-face-unprojected", defect: "a point inside two faces is measured where the formula put it, not on the faces", find: "        const p = footOnFace(f1, candidate);\n        const q = p && footOnFace(f2, p);", replace: "        const p = onFace(f1, candidate);\n        const q = p && footOnFace(f2, p) && onFace(f2, candidate);" },
  // The two halves of one safeguard: each alone is covered by the other, so they are removed together.
  { name: "arc-arc-weak-search", defect: "two arcs are searched along the first arc only, and a run of surviving intervals gives one root only", find: "      for (const arcIsFirst of e1.kind === \"arc\" && e2.kind === \"arc\" ? [true, false] : [e1.kind === \"arc\"]) {", replace: "      for (const arcIsFirst of [e1.kind === \"arc\"]) {", also: [{ find: "      if (values[step]! * values[step + 1]! < 0) { found.push(bisect(at(step), at(step + 1), values[step]!)); signChanges += 1; }", replace: "      if (signChanges === 0 && values[step]! * values[step + 1]! < 0) { found.push(bisect(at(step), at(step + 1), values[step]!)); signChanges += 1; }" }] },
  { name: "contact-tolerance-wide", defect: "gaps below 0.01 mm count as contact", find: "  if (best > CONTACT_TOLERANCE_MM) {", replace: "  if (best > 1e-2) {" },
];

const families = Object.keys(ROUND_FAMILIES);
const report: Array<{ name: string; defect: string; killed: boolean; by?: { family: string; seed: number; failure: string }; casesRun: number }> = [];
const only = args.get("only");
for (const mutant of MUTANTS.filter((item) => !only || item.name === only)) {
  const parts = source.split(mutant.find);
  if (parts.length !== 2) throw new Error(`Mutant ${mutant.name}: its text occurs ${parts.length - 1} times in the tool, expected once`);
  const path = join(out, `body-clearance-round.${mutant.name}.ts`);
  let mutated = parts.join(mutant.replace);
  for (const extra of mutant.also ?? []) {
    const pieces = mutated.split(extra.find);
    if (pieces.length !== 2) throw new Error(`Mutant ${mutant.name}: a second text occurs ${pieces.length - 1} times, expected once`);
    mutated = pieces.join(extra.replace);
  }
  writeFileSync(path, mutated);
  const tool = await import(pathToFileURL(path).href) as { measureRoundClearance: RoundMeasure };
  let by: { family: string; seed: number; failure: string } | undefined;
  let casesRun = 0;
  search: for (let seed = 1; seed <= count; seed += 1) for (const family of families) {
    casesRun += 1;
    const outcome = checkRoundCase(ROUND_FAMILIES[family]!(seed), tool.measureRoundClearance, { bracketSegments: 48, metamorphic: true });
    if (!outcome.ok) { by = { family, seed, failure: outcome.failures[0]! }; break search; }
  }
  report.push({ name: mutant.name, defect: mutant.defect, killed: Boolean(by), ...(by ? { by } : {}), casesRun });
  console.log(`${by ? "killed  " : "SURVIVED"} ${mutant.name}${by ? ` by ${by.family} seed ${by.seed} after ${casesRun} cases: ${by.failure}` : ` after ${casesRun} cases`}`);
}
writeFileSync(join(out, "round-mutants.json"), `${JSON.stringify({ casesPerMutantLimit: count * families.length, mutants: report }, null, 2)}\n`);
const survivors = report.filter((entry) => !entry.killed);
console.log(`${report.length - survivors.length}/${report.length} mutants killed`);
process.exitCode = survivors.length === 0 ? 0 : 1;
