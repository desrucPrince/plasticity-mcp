// One round proof case: the round tool against the truth of the construction (when there is one), against a bracket
// from the proven flat tool on polygon prisms inside and around the round bodies, and against properties that hold
// for any correct distance.

import { CONTACT_TOLERANCE_MM, measurePolyhedronClearance, type ClearanceFeature, type Vector3 } from "../../src/plasticity/body-clearance.ts";
import type { RoundBodyInput, RoundClearance } from "../../src/plasticity/body-clearance-round.ts";
import { prismToFlatInput, prismToRoundInput } from "./round-bodies.ts";
import type { RoundCase } from "./round-families.ts";

export type RoundMeasure = (first: RoundBodyInput, second: RoundBodyInput) => RoundClearance;

export interface RoundOutcome {
  family: string; seed: number; ok: boolean; failures: string[]; note?: string;
  tool?: { distanceMm: number; relation: string; kind: string };
  exact?: { relation: string; distanceMm?: number };
  absErrorMm?: number;
  bracket?: { lowMm: number; highMm: number; innerRelation: string; outerRelation: string };
}

export const ROUND_TOLERANCE_MM = 1e-9;

export function checkRoundCase(proofCase: RoundCase, measure: RoundMeasure, options: { bracketSegments: number; metamorphic: boolean } = { bracketSegments: 256, metamorphic: true }): RoundOutcome {
  const failures: string[] = [];
  const outcome: RoundOutcome = { family: proofCase.family, seed: proofCase.seed, ok: false, failures, ...(proofCase.note ? { note: proofCase.note } : {}), ...(proofCase.exact ? { exact: proofCase.exact } : {}) };
  const first = prismToRoundInput(proofCase.first, proofCase.firstPose, "a");
  const second = prismToRoundInput(proofCase.second, proofCase.secondPose, "b");
  let result: RoundClearance;
  try { result = measure(first, second); } catch (error) { failures.push(`tool threw: ${String((error as Error)?.message ?? error)}`); return outcome; }
  outcome.tool = { distanceMm: result.surfaceDistanceMm, relation: result.relation, kind: result.closestPairKind };
  const d = result.surfaceDistanceMm;

  const exact = proofCase.exact;
  if (exact) {
    if (exact.relation === "overlap") {
      if (result.relation === "apart") failures.push(`the bodies overlap but the tool says apart by ${d}`);
      if (exact.inside && result.relation !== exact.inside) failures.push(`expected ${exact.inside}, tool says ${result.relation}`);
    } else {
      const error = Math.abs(d - exact.distanceMm!);
      outcome.absErrorMm = error;
      if (!(error <= ROUND_TOLERANCE_MM)) failures.push(`distance ${d} differs from the constructed ${exact.distanceMm} by ${error}`);
      const expected = exact.distanceMm! > CONTACT_TOLERANCE_MM ? "apart" : "surfaces-in-contact";
      if (Math.abs(exact.distanceMm! - CONTACT_TOLERANCE_MM) > 1e-8 && result.relation !== expected) failures.push(`expected relation ${expected}, tool says ${result.relation}`);
    }
  }

  // Bracket: inner prisms lie inside the round bodies, outer prisms contain them, so
  // distance(outer, outer) <= true distance <= distance(inner, inner), and likewise for overlap.
  if (options.bracketSegments > 0) {
    try {
      const inner = measurePolyhedronClearance(prismToFlatInput(proofCase.first, proofCase.firstPose, "inner", options.bracketSegments, "a"), prismToFlatInput(proofCase.second, proofCase.secondPose, "inner", options.bracketSegments, "b"));
      const outer = measurePolyhedronClearance(prismToFlatInput(proofCase.first, proofCase.firstPose, "outer", options.bracketSegments, "a"), prismToFlatInput(proofCase.second, proofCase.secondPose, "outer", options.bracketSegments, "b"));
      const overlapping = (relation: string): boolean => relation === "first-inside-second" || relation === "second-inside-first";
      // A flat pair in contact has distance 0 at most; one inside the other is shared volume.
      const high = overlapping(inner.relation) ? 0 : inner.surfaceDistanceMm;
      const low = overlapping(outer.relation) ? 0 : outer.surfaceDistanceMm;
      outcome.bracket = { lowMm: low, highMm: high, innerRelation: inner.relation, outerRelation: outer.relation };
      const toolDistance = overlapping(result.relation) ? 0 : d;
      const slack = 1e-9;
      if (toolDistance > high + slack) failures.push(`distance ${toolDistance} is above the inner-polygon bound ${high}`);
      if (toolDistance < low - slack) failures.push(`distance ${toolDistance} is below the outer-polygon bound ${low}`);
      if (overlapping(inner.relation) && result.relation === "apart") failures.push(`inner polygons have one body inside the other (${inner.relation}) but the tool says apart`);
      if (outer.relation === "apart" && low > 1e-4 && result.relation !== "apart") failures.push(`outer polygons are apart by ${low} but the tool says ${result.relation}`);
    } catch (error) { failures.push(`bracket threw: ${String((error as Error)?.message ?? error)}`); }
  }

  // The closest points are the reported distance apart and lie on the named features.
  const witness = Math.hypot(...subtract(result.closestPointsMm.first, result.closestPointsMm.second));
  if (!(Math.abs(witness - d) <= 1e-9)) failures.push(`closest points are ${witness} apart, reported ${d}`);
  for (const [body, feature, point, name] of [[first, result.closestFeatures.first, result.closestPointsMm.first, "first"], [second, result.closestFeatures.second, result.closestPointsMm.second, "second"]] as const) {
    const miss = featureMiss(body, feature, point);
    if (!(miss <= 1e-8)) failures.push(`${name} closest point is ${miss} off its ${feature.type}`);
  }

  if (options.metamorphic) {
    try {
      const swapped = measure(second, first);
      if (!(Math.abs(swapped.surfaceDistanceMm - d) <= 1e-9)) failures.push(`swapped order gives ${swapped.surfaceDistanceMm}, not ${d}`);
      const mirrored = swapped.relation === "first-inside-second" ? "second-inside-first" : swapped.relation === "second-inside-first" ? "first-inside-second" : swapped.relation;
      if (mirrored !== result.relation) failures.push(`swapped order gives relation ${swapped.relation}`);
    } catch (error) { failures.push(`swapped order threw: ${String((error as Error)?.message ?? error)}`); }
    if (result.relation === "apart" && d > 1e-3) {
      const step = subtract(result.closestPointsMm.first, result.closestPointsMm.second);
      for (const share of [0.5, 0.999, 1.01]) {
        const shift = (p: Vector3): Vector3 => [p[0] + step[0] * share, p[1] + step[1] * share, p[2] + step[2] * share];
        const moved: RoundBodyInput = {
          vertices: second.vertices.map((vertex) => ({ id: vertex.id, positionMm: shift(vertex.positionMm) })),
          edges: second.edges.map((edge) => (edge.kind === "line" ? edge : { ...edge, centerMm: shift(edge.centerMm), startMm: shift(edge.startMm), midpointMm: shift(edge.midpointMm), endMm: shift(edge.endMm) })),
          faces: second.faces.map((face) => (face.kind === "plane" ? face : { ...face, axisOriginMm: shift(face.axisOriginMm) })),
        };
        try {
          const slid = measure(first, moved);
          if (share < 1) { if (!(Math.abs(slid.surfaceDistanceMm - (1 - share) * d) <= 2e-9)) failures.push(`slid by ${share} of ${d}: distance ${slid.surfaceDistanceMm}, expected ${(1 - share) * d}`); }
          else if (!(slid.surfaceDistanceMm <= (share - 1) * d + 2e-9)) failures.push(`slid past contact by ${share - 1} of ${d}: distance ${slid.surfaceDistanceMm}`);
        } catch (error) { failures.push(`slide ${share} threw: ${String((error as Error)?.message ?? error)}`); }
      }
    }
  }
  outcome.ok = failures.length === 0;
  return outcome;
}

/** How far a point is from the surface or curve of the feature it is said to lie on. Written apart from the tool. */
function featureMiss(body: RoundBodyInput, feature: ClearanceFeature, point: Vector3): number {
  if (feature.type === "vertex") { const vertex = body.vertices.find((candidate) => candidate.id === feature.id); return vertex ? Math.hypot(...subtract(vertex.positionMm, point)) : Infinity; }
  if (feature.type === "edge") {
    const edge = body.edges.find((candidate) => candidate.id === feature.id);
    if (!edge) return Infinity;
    if (edge.kind === "line") {
      const a = body.vertices[edge.start]!.positionMm; const direction = subtract(body.vertices[edge.end]!.positionMm, a);
      const t = Math.min(1, Math.max(0, dot(subtract(point, a), direction) / dot(direction, direction)));
      return Math.hypot(point[0] - a[0] - direction[0] * t, point[1] - a[1] - direction[1] * t, point[2] - a[2] - direction[2] * t);
    }
    const offset = subtract(point, edge.centerMm);
    const normal = edge.normal; const size = Math.hypot(...normal);
    return Math.hypot(Math.hypot(...offset) - edge.radiusMm, dot(offset, normal) / size);
  }
  const face = body.faces.find((candidate) => candidate.id === feature.id);
  if (!face) return Infinity;
  if (face.kind === "cylinder") {
    const offset = subtract(point, face.axisOriginMm); const size = Math.hypot(...face.axisDirection);
    const along = dot(offset, face.axisDirection) / size;
    return Math.abs(Math.sqrt(Math.max(0, dot(offset, offset) - along * along)) - face.radiusMm);
  }
  // A planar face: three points of its boundary span the plane.
  const samples: Vector3[] = [];
  for (const index of face.edges) { const edge = body.edges[index]!; if (edge.kind === "line") samples.push(body.vertices[edge.start]!.positionMm, body.vertices[edge.end]!.positionMm); else { const out = subtract(edge.startMm, edge.centerMm); const quarter = cross(edge.normal, out); const size = Math.hypot(...edge.normal); samples.push(edge.startMm, edge.centerMm, [edge.centerMm[0] + quarter[0] / size, edge.centerMm[1] + quarter[1] / size, edge.centerMm[2] + quarter[2] / size]); } }
  let best = Infinity; let widest = 0;
  for (let i = 1; i < samples.length; i += 1) for (let j = i + 1; j < samples.length; j += 1) {
    const normal = cross(subtract(samples[i]!, samples[0]!), subtract(samples[j]!, samples[0]!));
    const area = Math.hypot(...normal);
    if (area > widest) { widest = area; best = Math.abs(dot(subtract(point, samples[0]!), normal)) / area; }
  }
  return best;
}

function subtract(a: Vector3, b: Vector3): Vector3 { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
function dot(a: Vector3, b: Vector3): number { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function cross(a: Vector3, b: Vector3): Vector3 { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
