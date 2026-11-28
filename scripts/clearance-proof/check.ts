// One proof case: the tool's answer against the exact reference, against the construction, and against properties
// that hold for any correct distance (order of the bodies, the closest points themselves, sliding along them).

import { CONTACT_TOLERANCE_MM, type ClearanceBodyInput, type ClearanceFeature, type PolyhedronClearance, type Vector3 } from "../../src/plasticity/body-clearance.ts";
import { fractionEqual, fractionToNumber, unionTruth } from "./exact.ts";
import { commonScale, placePieces, toToolInput } from "./bodies.ts";
import type { ProofCase } from "./families.ts";

export type Measure = (first: ClearanceBodyInput, second: ClearanceBodyInput) => PolyhedronClearance;

export interface CaseOutcome {
  family: string;
  seed: number;
  ok: boolean;
  failures: string[];
  truth: { overlap: boolean; distanceMm: number; piecePairs: number };
  tool?: { distanceMm: number; relation: string; kind: string; exactSolves: number };
  /** |tool - truth| in mm, for pairs that do not overlap. */
  absErrorMm?: number;
  /** The same error in units of the spacing of doubles at the largest coordinate. */
  errorUlps?: number;
  maxCoordinateMm: number;
  note?: string;
}

export const DISTANCE_TOLERANCE_MM = 1e-9;

export function checkCase(proofCase: ProofCase, measure: Measure, options: { metamorphic: boolean } = { metamorphic: true }): CaseOutcome {
  const failures: string[] = [];
  const scale = commonScale(proofCase.firstPlacement, proofCase.secondPlacement);
  const truth = unionTruth(placePieces(proofCase.first, proofCase.firstPlacement, scale), placePieces(proofCase.second, proofCase.secondPlacement, scale));
  const truthSquared = { n: truth.distanceSquared.n, d: truth.distanceSquared.d * scale * scale };
  const truthDistance = Math.sqrt(fractionToNumber(truthSquared));

  const built = proofCase.constructed;
  if (built) {
    const referenceRelation = truth.overlap ? "overlap" : truth.distanceSquared.n === 0n ? "touching" : "apart";
    if (referenceRelation !== built.relation) failures.push(`reference says ${referenceRelation}, construction says ${built.relation}`);
    if (built.distanceSquared && !truth.overlap && !fractionEqual(built.distanceSquared, truthSquared)) {
      failures.push(`reference distance ${truthDistance} differs from constructed ${Math.sqrt(fractionToNumber(built.distanceSquared))}`);
    }
  }

  const first = toToolInput(proofCase.first, proofCase.firstPlacement, { normals: proofCase.normals, idPrefix: "a" });
  const second = toToolInput(proofCase.second, proofCase.secondPlacement, { normals: proofCase.normals, idPrefix: "b" });
  const maxCoordinateMm = Math.max(...first.vertices.flatMap((vertex) => vertex.positionMm.map(Math.abs)), ...second.vertices.flatMap((vertex) => vertex.positionMm.map(Math.abs)), 1e-300);
  const outcome: CaseOutcome = { family: proofCase.family, seed: proofCase.seed, ok: false, failures, truth: { overlap: truth.overlap, distanceMm: truthDistance, piecePairs: truth.piecePairsExamined }, maxCoordinateMm, ...(proofCase.note ? { note: proofCase.note } : {}) };

  let result: PolyhedronClearance;
  try { result = measure(first, second); } catch (error) {
    failures.push(`tool threw: ${String((error as Error)?.message ?? error)}`);
    return outcome;
  }
  outcome.tool = { distanceMm: result.surfaceDistanceMm, relation: result.relation, kind: result.closestPairKind, exactSolves: result.counts.exactEdgePairSolves };

  if (truth.overlap) {
    if (result.relation === "apart") failures.push(`the bodies overlap but the tool says apart by ${result.surfaceDistanceMm}`);
    if (built?.inside && result.relation !== built.inside) failures.push(`expected ${built.inside}, tool says ${result.relation}`);
  } else {
    const error = Math.abs(result.surfaceDistanceMm - truthDistance);
    outcome.absErrorMm = error;
    outcome.errorUlps = error / (maxCoordinateMm * 2 ** -52);
    if (!(error <= DISTANCE_TOLERANCE_MM)) failures.push(`distance ${result.surfaceDistanceMm} differs from the exact ${truthDistance} by ${error}`);
    const nearThreshold = Math.abs(truthDistance - CONTACT_TOLERANCE_MM) < DISTANCE_TOLERANCE_MM;
    const expected = truthDistance > CONTACT_TOLERANCE_MM ? "apart" : "surfaces-in-contact";
    if (!nearThreshold && result.relation !== expected) failures.push(`expected relation ${expected}, tool says ${result.relation}`);
  }

  // The closest points are real points of the named features, and they are the reported distance apart.
  const witness = Math.hypot(...subtract(result.closestPointsMm.first, result.closestPointsMm.second));
  if (!(Math.abs(witness - result.surfaceDistanceMm) <= 1e-10 + 1e-13 * maxCoordinateMm)) failures.push(`closest points are ${witness} apart, reported ${result.surfaceDistanceMm}`);
  const onFirst = featureMiss(first, result.closestFeatures.first, result.closestPointsMm.first);
  const onSecond = featureMiss(second, result.closestFeatures.second, result.closestPointsMm.second);
  const featureTolerance = 1e-9 + 1e-12 * maxCoordinateMm;
  if (!(onFirst <= featureTolerance)) failures.push(`first closest point is ${onFirst} off its ${result.closestFeatures.first.type}`);
  if (!(onSecond <= featureTolerance)) failures.push(`second closest point is ${onSecond} off its ${result.closestFeatures.second.type}`);

  if (options.metamorphic) {
    // Order of the bodies.
    try {
      const swapped = measure(second, first);
      if (!(Math.abs(swapped.surfaceDistanceMm - result.surfaceDistanceMm) <= 1e-11 + 1e-13 * maxCoordinateMm)) failures.push(`swapped order gives ${swapped.surfaceDistanceMm}, not ${result.surfaceDistanceMm}`);
      const mirrored = swapped.relation === "first-inside-second" ? "second-inside-first" : swapped.relation === "second-inside-first" ? "first-inside-second" : swapped.relation;
      if (mirrored !== result.relation) failures.push(`swapped order gives relation ${swapped.relation}`);
    } catch (error) { failures.push(`swapped order threw: ${String((error as Error)?.message ?? error)}`); }

    // Sliding the second body along the closest pair by a share of the distance leaves exactly the rest.
    if (result.relation === "apart" && result.surfaceDistanceMm > 1e-3) {
      const d = result.surfaceDistanceMm;
      const step = subtract(result.closestPointsMm.first, result.closestPointsMm.second);
      for (const share of [0.5, 0.999, 1, 1.01]) {
        const moved: ClearanceBodyInput = { ...second, vertices: second.vertices.map((vertex) => ({ id: vertex.id, positionMm: [vertex.positionMm[0] + step[0] * share, vertex.positionMm[1] + step[1] * share, vertex.positionMm[2] + step[2] * share] as Vector3 })) };
        try {
          const slid = measure(first, moved);
          const slideTolerance = DISTANCE_TOLERANCE_MM + 1e-12 * maxCoordinateMm;
          if (share < 1) {
            if (!(Math.abs(slid.surfaceDistanceMm - (1 - share) * d) <= slideTolerance)) failures.push(`slid by ${share} of ${d}: distance ${slid.surfaceDistanceMm}, expected ${(1 - share) * d}`);
            if (slid.relation !== ((1 - share) * d > CONTACT_TOLERANCE_MM ? "apart" : "surfaces-in-contact") && Math.abs((1 - share) * d - CONTACT_TOLERANCE_MM) > 1e-8) failures.push(`slid by ${share}: relation ${slid.relation}`);
          } else if (share === 1) {
            if (!(slid.surfaceDistanceMm <= slideTolerance) || slid.relation !== "surfaces-in-contact") failures.push(`slid into contact: distance ${slid.surfaceDistanceMm}, relation ${slid.relation}`);
          } else if (!(slid.surfaceDistanceMm <= (share - 1) * d + slideTolerance)) failures.push(`slid past contact by ${share - 1} of ${d}: distance ${slid.surfaceDistanceMm}`);
        } catch (error) { failures.push(`slide ${share} threw: ${String((error as Error)?.message ?? error)}`); }
      }
    }
  }
  outcome.ok = failures.length === 0;
  return outcome;
}

/** How far a point is from the feature it is said to lie on (0 when it lies on it). Written apart from the tool. */
function featureMiss(body: ClearanceBodyInput, feature: ClearanceFeature, point: Vector3): number {
  if (feature.type === "vertex") {
    const vertex = body.vertices.find((candidate) => candidate.id === feature.id);
    return vertex ? Math.hypot(...subtract(vertex.positionMm, point)) : Infinity;
  }
  if (feature.type === "edge") {
    const edge = body.edges.find((candidate) => candidate.id === feature.id);
    return edge ? pointSegment(point, body.vertices[edge.start]!.positionMm, body.vertices[edge.end]!.positionMm) : Infinity;
  }
  const face = body.faces.find((candidate) => candidate.id === feature.id);
  if (!face) return Infinity;
  const segments = face.edges.map((index) => [body.vertices[body.edges[index]!.start]!.positionMm, body.vertices[body.edges[index]!.end]!.positionMm] as [Vector3, Vector3]);
  const toBoundary = Math.min(...segments.map(([a, b]) => pointSegment(point, a, b)));
  // Plane through three face vertices that are well spread.
  const points = [...new Set(face.edges.flatMap((index) => [body.edges[index]!.start, body.edges[index]!.end]))].map((index) => body.vertices[index]!.positionMm);
  let normal: Vector3 = [0, 0, 0];
  let widest = 0;
  for (let i = 1; i < points.length; i += 1) for (let j = i + 1; j < points.length; j += 1) {
    const candidate = cross(subtract(points[i]!, points[0]!), subtract(points[j]!, points[0]!));
    const area = Math.hypot(...candidate);
    if (area > widest) { widest = area; normal = [candidate[0] / area, candidate[1] / area, candidate[2] / area]; }
  }
  const offPlane = Math.abs(dot(subtract(point, points[0]!), normal));
  if (toBoundary <= 1e-9) return offPlane;
  // Parity of the boundary crossings of a slanted ray in the face plane: odd inside (outline and holes).
  const reference: Vector3 = Math.abs(normal[0]) < 0.6 ? [1, 0, 0] : [0, 1, 0];
  const uRaw = cross(normal, reference);
  const u: Vector3 = [uRaw[0] / Math.hypot(...uRaw), uRaw[1] / Math.hypot(...uRaw), uRaw[2] / Math.hypot(...uRaw)];
  const v = cross(normal, u);
  const ray: Vector3 = [u[0] * 0.8253 + v[0] * 0.5647, u[1] * 0.8253 + v[1] * 0.5647, u[2] * 0.8253 + v[2] * 0.5647];
  const side = cross(normal, ray);
  let crossings = 0;
  for (const [a, b] of segments) {
    const sa = dot(subtract(a, point), side); const sb = dot(subtract(b, point), side);
    if ((sa > 0) === (sb > 0)) continue;
    const along = dot(subtract(a, point), ray) + (dot(subtract(b, point), ray) - dot(subtract(a, point), ray)) * (sa / (sa - sb));
    if (along > 0) crossings += 1;
  }
  return crossings % 2 === 1 ? offPlane : Math.max(offPlane, toBoundary);
}

function pointSegment(point: Vector3, a: Vector3, b: Vector3): number {
  const direction = subtract(b, a);
  const parameter = Math.min(1, Math.max(0, dot(subtract(point, a), direction) / dot(direction, direction)));
  return Math.hypot(point[0] - a[0] - direction[0] * parameter, point[1] - a[1] - direction[1] * parameter, point[2] - a[2] - direction[2] * parameter);
}

function subtract(a: Vector3, b: Vector3): Vector3 { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
function dot(a: Vector3, b: Vector3): number { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function cross(a: Vector3, b: Vector3): Vector3 { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
