// Minimum distance between two solids whose faces are planes and circular cylinders and whose edges are straight
// lines and circular arcs: plates with drilled holes, pins, bosses, slots with round ends, filleted straight edges.
//
// On a cylinder face every edge must be a ruling (a line parallel to the axis) or a circle about the axis. Such a face
// is a set of rectangles in (angle, height), so "is this point of the cylinder on the face" is decided exactly.
//
// The minimum distance of two such boundaries is reached on a pair of points of one of these kinds:
//   - a vertex against a face;
//   - a point of an edge against a point of an edge;
//   - a point inside an edge against a point inside a face (an arc over a plane, a line or an arc beside a cylinder);
//   - a point inside a cylinder face against a point inside another (on the common perpendicular of two skew axes).
// A pair of the last three kinds is a critical point of a smooth distance function. Every critical point is found,
// either in closed form or by a root search that discards an interval only when a bound on the derivative proves it
// holds no root. Each candidate is then measured between two real points, with the closed-form nearest point on the
// actual trimmed feature. A family of equally near pairs (a pin coaxial with a hole, a circle parallel to a plane) has
// no isolated critical point; fixed sample points on every arc cover it.
//
// Two faces can also cross in a closed curve that touches no edge (a pin through the middle of a plate). Sample
// points of that curve are tested against both faces.
//
// Line against line uses the solver of body-clearance.ts, exact in integer arithmetic where doubles lose accuracy.
// Everything that involves an arc or a cylinder is solved in doubles; a root is bisected to 1e-13 rad.

import {
  CONTACT_TOLERANCE_MM,
  UnsupportedClearanceBody,
  closestSegmentPoints,
  exactInteriorClosest,
  type ClearanceFeature,
  type ClearanceRelation,
  type Vector3,
} from "./body-clearance.ts";

export type RoundEdgeInput =
  | { id: string; kind: "line"; start: number; end: number }
  /** vertices: indices of the end vertices (none for a full circle). The arc runs from startMm through midpointMm to endMm. */
  | { id: string; kind: "arc"; centerMm: Vector3; radiusMm: number; normal: Vector3; startMm: Vector3; midpointMm: Vector3; endMm: Vector3; vertices: number[] };

export type RoundFaceInput =
  | { id: string; kind: "plane"; normal?: Vector3; edges: number[] }
  | { id: string; kind: "cylinder"; axisOriginMm: Vector3; axisDirection: Vector3; radiusMm: number; edges: number[] };

export interface RoundBodyInput {
  vertices: Array<{ id: number | string; positionMm: Vector3 }>;
  edges: RoundEdgeInput[];
  faces: RoundFaceInput[];
}

export interface RoundClearance {
  surfaceDistanceMm: number;
  closestPointsMm: { first: Vector3; second: Vector3 };
  closestFeatures: { first: ClearanceFeature; second: ClearanceFeature };
  relation: ClearanceRelation;
  closestPairKind: string;
  counts: { pointFaceTests: number; edgePairTests: number; rootSearches: number; rootEvaluations: number; exactEdgePairSolves: number; rays: number };
}

const TWO_PI = 2 * Math.PI;
const GEOMETRY_TOLERANCE_MM = 1e-7;
const ROOT_WIDTH = 1e-13;
const MAX_ROOT_INTERVALS = 4096;
const ROOT_RUN_WIDTH = 1e-5;
const MAX_FEATURE_PAIRS = 40_000_000;

interface Line { kind: "line"; id: string; p: Vector3; q: Vector3; a: number; b: number; min: Vector3; max: Vector3 }
interface Arc {
  kind: "arc"; id: string; c: Vector3; r: number; n: Vector3; u: Vector3; w: Vector3; sweep: number; full: boolean;
  startVertex: number | undefined; endVertex: number | undefined; startPoint: Vector3; endPoint: Vector3; samples: Vector3[]; min: Vector3; max: Vector3;
}
type Edge = Line | Arc;
interface ArcPiece { cx: number; cy: number; r: number; ya: number; yb: number; sign: number }
interface PlaneFace { kind: "plane"; id: string; origin: Vector3; normal: Vector3; u: Vector3; v: Vector3; segments: Float64Array; pieces: ArcPiece[]; edges: number[]; min: Vector3; max: Vector3 }
interface CylinderFace { kind: "cylinder"; id: string; origin: Vector3; axis: Vector3; radius: number; e1: Vector3; e2: Vector3; rings: Array<{ h: number; lo: number; span: number }>; edges: number[]; min: Vector3; max: Vector3 }
type Face = PlaneFace | CylinderFace;

export interface PreparedRoundBody {
  label: string;
  vertexIds: Array<number | string>;
  points: Vector3[];
  edges: Edge[];
  faces: Face[];
  /** One boundary point per connected component of the boundary. */
  componentPoints: Vector3[];
  min: Vector3;
  max: Vector3;
}

export function prepareRoundBody(input: RoundBodyInput, label: string): PreparedRoundBody {
  const fail = (reason: string, detail: string): never => { throw new UnsupportedClearanceBody(reason, `${label}: ${detail}`); };
  if (input.faces.length < 2 || input.edges.length < 1) fail("incomplete-topology", "a closed body needs at least two faces and one edge");
  const points = input.vertices.map((vertex) => {
    if (!Array.isArray(vertex.positionMm) || vertex.positionMm.length !== 3 || !vertex.positionMm.every(Number.isFinite)) fail("incomplete-topology", `vertex ${vertex.id} has no finite position`);
    return [vertex.positionMm[0], vertex.positionMm[1], vertex.positionMm[2]] as Vector3;
  });
  const validVertex = (index: number): boolean => Number.isInteger(index) && index >= 0 && index < points.length;

  const edges = input.edges.map((edge): Edge => {
    if (edge.kind === "line") {
      if (!validVertex(edge.start) || !validVertex(edge.end) || edge.start === edge.end) fail("incomplete-topology", `edge ${edge.id} needs two different vertices`);
      const p = points[edge.start]!; const q = points[edge.end]!;
      if (!(distance(p, q) > 0)) fail("incomplete-topology", `edge ${edge.id} has zero length`);
      return { kind: "line", id: edge.id, p, q, a: edge.start, b: edge.end, min: [Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.min(p[2], q[2])], max: [Math.max(p[0], q[0]), Math.max(p[1], q[1]), Math.max(p[2], q[2])] };
    }
    const r = edge.radiusMm;
    if (![...edge.centerMm, ...edge.normal, ...edge.startMm, ...edge.midpointMm, ...edge.endMm, r].every(Number.isFinite) || !(r > 0) || !(norm(edge.normal) > 0)) fail("incomplete-topology", `circular edge ${edge.id} has no usable circle`);
    const c = edge.centerMm;
    const normal = unit(edge.normal);
    for (const point of [edge.startMm, edge.midpointMm, edge.endMm]) {
      const offset = subtract(point, c);
      if (Math.abs(norm(offset) - r) > GEOMETRY_TOLERANCE_MM || Math.abs(dot(offset, normal)) > GEOMETRY_TOLERANCE_MM) fail("edge-not-circular", `a point of circular edge ${edge.id} is off its circle`);
    }
    const u = unit(subtract(edge.startMm, c));
    const w0 = cross(normal, u);
    const angle = (point: Vector3): number => positiveAngle(Math.atan2(dot(subtract(point, c), w0), dot(subtract(point, c), u)));
    if (!edge.vertices.every(validVertex) || edge.vertices.length > 2) fail("incomplete-topology", `circular edge ${edge.id} has unusable vertices`);
    const full = distance(edge.startMm, edge.endMm) <= GEOMETRY_TOLERANCE_MM && edge.vertices.length < 2;
    let w = w0; let n = normal; let sweep = TWO_PI;
    if (!full) {
      const middle = angle(edge.midpointMm); const end = angle(edge.endMm);
      if (middle < end) sweep = end; else { w = scale(w0, -1); n = scale(normal, -1); sweep = TWO_PI - end; }
      if (!(sweep > 1e-9)) fail("incomplete-topology", `circular edge ${edge.id} has no length`);
    }
    let startVertex: number | undefined; let endVertex: number | undefined;
    if (!full) {
      if (edge.vertices.length !== 2 || edge.vertices[0] === edge.vertices[1]) fail("incomplete-topology", `circular arc ${edge.id} needs two different end vertices`);
      const [first, second] = edge.vertices as [number, number];
      if (distance(points[first]!, edge.startMm) <= GEOMETRY_TOLERANCE_MM && distance(points[second]!, edge.endMm) <= GEOMETRY_TOLERANCE_MM) { startVertex = first; endVertex = second; }
      else if (distance(points[second]!, edge.startMm) <= GEOMETRY_TOLERANCE_MM && distance(points[first]!, edge.endMm) <= GEOMETRY_TOLERANCE_MM) { startVertex = second; endVertex = first; }
      else fail("incomplete-topology", `the end vertices of circular arc ${edge.id} are not its ends`);
    }
    const startPoint = startVertex === undefined ? edge.startMm : points[startVertex]!;
    const endPoint = endVertex === undefined ? edge.startMm : points[endVertex]!;
    const extent: Vector3 = [r * Math.sqrt(Math.max(0, 1 - n[0] * n[0])), r * Math.sqrt(Math.max(0, 1 - n[1] * n[1])), r * Math.sqrt(Math.max(0, 1 - n[2] * n[2]))];
    const arc: Arc = { kind: "arc", id: edge.id, c, r, n, u, w, sweep, full, startVertex, endVertex, startPoint, endPoint, samples: [], min: subtract(c, extent), max: add(c, extent) };
    arc.samples = [0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875].map((share) => arcPoint(arc, share * sweep));
    if (full) arc.samples.push(startPoint);
    return arc;
  });

  const edgeUse = new Int32Array(edges.length);
  const parent = Int32Array.from(edges, (_, index) => index);
  const find = (index: number): number => { while (parent[index] !== index) { parent[index] = parent[parent[index]!]!; index = parent[index]!; } return index; };
  const faces = input.faces.map((face): Face => {
    if (face.edges.length < 1 || new Set(face.edges).size !== face.edges.length) fail("incomplete-topology", `face ${face.id} has an unusable edge list`);
    const degree = new Map<number, number>();
    const min: Vector3 = [Infinity, Infinity, Infinity]; const max: Vector3 = [-Infinity, -Infinity, -Infinity];
    for (const index of face.edges) {
      if (!Number.isInteger(index) || index < 0 || index >= edges.length) fail("incomplete-topology", `face ${face.id} refers to an unknown edge`);
      edgeUse[index] = edgeUse[index]! + 1;
      parent[find(index)] = find(face.edges[0]!);
      const edge = edges[index]!;
      const ends = edge.kind === "line" ? [edge.a, edge.b] : edge.full ? [] : [edge.startVertex!, edge.endVertex!];
      for (const vertex of ends) degree.set(vertex, (degree.get(vertex) ?? 0) + 1);
      for (let axis = 0; axis < 3; axis += 1) { min[axis] = Math.min(min[axis]!, edge.min[axis]!); max[axis] = Math.max(max[axis]!, edge.max[axis]!); }
    }
    for (const [vertex, count] of degree) if (count % 2 !== 0) fail("open-face-boundary", `the boundary of face ${face.id} is not closed at vertex ${input.vertices[vertex]!.id}`);
    const faceEdges = face.edges.map((index) => edges[index]!);

    if (face.kind === "plane") {
      let normal: Vector3 | null = null;
      if (face.normal) { if (!face.normal.every(Number.isFinite) || !(norm(face.normal) > 0)) fail("incomplete-topology", `face ${face.id} has no usable normal`); normal = unit(face.normal); }
      const arc = faceEdges.find((edge): edge is Arc => edge.kind === "arc");
      const fitted = arc ? arc.n : fitNormal(faceEdges.map((edge) => subtract((edge as Line).q, (edge as Line).p)));
      if (!fitted) fail("degenerate-face", `face ${face.id} has no area`);
      if (normal && Math.abs(dot(normal, fitted!)) < 1 - 1e-6) fail("normal-mismatch", `the normal of face ${face.id} does not match its edges`);
      const n = normal ?? fitted!;
      const first = faceEdges[0]!;
      const origin = first.kind === "line" ? first.p : first.startPoint;
      const reference: Vector3 = Math.abs(n[0]) <= Math.abs(n[1]) && Math.abs(n[0]) <= Math.abs(n[2]) ? [1, 0, 0] : Math.abs(n[1]) <= Math.abs(n[2]) ? [0, 1, 0] : [0, 0, 1];
      const u = unit(cross(reference, n));
      const v = cross(n, u);
      const flat = (point: Vector3): [number, number] => { const offset = subtract(point, origin); return [dot(offset, u), dot(offset, v)]; };
      const offPlane = (point: Vector3, what: string): void => { if (Math.abs(dot(subtract(point, origin), n)) > GEOMETRY_TOLERANCE_MM + 1e-12 * distance(point, origin)) fail("face-not-planar", `${what} of face ${face.id} is off its plane`); };
      const segments: number[] = [];
      const pieces: ArcPiece[] = [];
      for (const edge of faceEdges) {
        if (edge.kind === "line") { offPlane(edge.p, "a vertex"); offPlane(edge.q, "a vertex"); segments.push(...flat(edge.p), ...flat(edge.q)); continue; }
        offPlane(edge.c, "a circle centre");
        if (Math.abs(dot(edge.n, n)) < 1 - 1e-9) fail("face-not-planar", `circular edge ${edge.id} is not in the plane of face ${face.id}`);
        // In the face frame the arc runs from angle alpha at rate turn (+1 or -1). It is cut where y is extreme, so
        // that each piece crosses a horizontal line at most once.
        const [cx, cy] = flat(edge.c);
        const alpha = Math.atan2(dot(edge.u, v), dot(edge.u, u));
        const turn = dot(edge.w, cross(n, edge.u)) > 0 ? 1 : -1;
        const lowAngle = turn > 0 ? alpha : alpha - edge.sweep;
        const cuts = [lowAngle];
        for (let k = Math.ceil((lowAngle - Math.PI / 2) / Math.PI); ; k += 1) {
          const cut = Math.PI / 2 + k * Math.PI;
          if (cut >= lowAngle + edge.sweep) break;
          if (cut > lowAngle) cuts.push(cut);
        }
        cuts.push(lowAngle + edge.sweep);
        // The two real ends of the arc take their height from the shared vertex, so that this arc and the edge it
        // meets there agree exactly on which side of a horizontal line the vertex is.
        const lowEnd = flat(turn > 0 ? edge.startPoint : edge.endPoint)[1];
        const highEnd = flat(turn > 0 ? edge.endPoint : edge.startPoint)[1];
        for (let index = 0; index + 1 < cuts.length; index += 1) {
          const from = cuts[index]!; const to = cuts[index + 1]!;
          const heightAt = (angle: number, isLow: boolean, isHigh: boolean): number => (isLow ? lowEnd : isHigh ? highEnd : cy + edge.r * Math.round(Math.sin(angle)));
          pieces.push({ cx, cy, r: edge.r, ya: heightAt(from, index === 0, false), yb: heightAt(to, false, index + 2 === cuts.length), sign: Math.cos((from + to) / 2) >= 0 ? 1 : -1 });
        }
      }
      return { kind: "plane", id: face.id, origin, normal: n, u, v, segments: Float64Array.from(segments), pieces, edges: [...face.edges], min, max };
    }

    if (![...face.axisOriginMm, ...face.axisDirection, face.radiusMm].every(Number.isFinite) || !(face.radiusMm > 0) || !(norm(face.axisDirection) > 0)) fail("incomplete-topology", `cylinder face ${face.id} has no usable axis`);
    const axis = unit(face.axisDirection);
    const origin = face.axisOriginMm;
    const radius = face.radiusMm;
    const reference: Vector3 = Math.abs(axis[0]) <= Math.abs(axis[1]) && Math.abs(axis[0]) <= Math.abs(axis[2]) ? [1, 0, 0] : Math.abs(axis[1]) <= Math.abs(axis[2]) ? [0, 1, 0] : [0, 0, 1];
    const e1 = unit(cross(reference, axis));
    const e2 = cross(axis, e1);
    const angleOf = (point: Vector3): number => { const offset = subtract(point, origin); return Math.atan2(dot(offset, e2), dot(offset, e1)); };
    const onCylinder = (point: Vector3, what: string): void => {
      const offset = subtract(point, origin);
      const along = dot(offset, axis);
      if (Math.abs(norm(subtract(offset, scale(axis, along))) - radius) > GEOMETRY_TOLERANCE_MM) fail("unsupported-cylinder-boundary", `${what} of cylinder face ${face.id} is off the cylinder`);
    };
    // Every vertex on one ruling gets one angle, so that two arcs that end on the same ruling agree exactly.
    const vertexAngle = new Map<number, number>();
    const rulingParent = new Map<number, number>();
    const rulingFind = (vertex: number): number => { let root = vertex; while (rulingParent.get(root) !== undefined && rulingParent.get(root) !== root) root = rulingParent.get(root)!; return root; };
    for (const edge of faceEdges) {
      if (edge.kind !== "line") continue;
      const direction = subtract(edge.q, edge.p);
      if (norm(cross(direction, axis)) > 1e-9 * norm(direction) + GEOMETRY_TOLERANCE_MM) fail("unsupported-cylinder-boundary", `edge ${edge.id} of cylinder face ${face.id} is not parallel to the axis`);
      onCylinder(edge.p, "a vertex"); onCylinder(edge.q, "a vertex");
      const rootA = rulingFind(edge.a); const rootB = rulingFind(edge.b);
      rulingParent.set(rootA, rootA); rulingParent.set(rootB, rootA);
    }
    const snapped = (vertex: number): number => {
      const root = rulingParent.has(vertex) ? rulingFind(vertex) : vertex;
      let angle = vertexAngle.get(root);
      if (angle === undefined) { angle = angleOf(points[root]!); vertexAngle.set(root, angle); }
      return angle;
    };
    const rings: CylinderFace["rings"] = [];
    for (const edge of faceEdges) {
      if (edge.kind !== "arc") continue;
      const offset = subtract(edge.c, origin);
      const h = dot(offset, axis);
      if (norm(subtract(offset, scale(axis, h))) > GEOMETRY_TOLERANCE_MM || Math.abs(edge.r - radius) > GEOMETRY_TOLERANCE_MM || Math.abs(dot(edge.n, axis)) < 1 - 1e-9) fail("unsupported-cylinder-boundary", `circular edge ${edge.id} of cylinder face ${face.id} is not a circle about the axis`);
      if (edge.full) { rings.push({ h, lo: 0, span: TWO_PI }); continue; }
      const increasing = dot(edge.w, cross(axis, edge.u)) > 0;
      const lo = snapped(increasing ? edge.startVertex! : edge.endVertex!);
      const hi = snapped(increasing ? edge.endVertex! : edge.startVertex!);
      rings.push({ h, lo, span: positiveAngle(hi - lo) });
    }
    if (rings.length < 2) fail("unsupported-cylinder-boundary", `cylinder face ${face.id} is not bounded by circles about its axis`);
    return { kind: "cylinder", id: face.id, origin, axis, radius, e1, e2, rings, edges: [...face.edges], min, max };
  });

  for (let index = 0; index < edges.length; index += 1) {
    if (edgeUse[index] === 0 || edgeUse[index]! % 2 !== 0) fail("open-boundary", `edge ${edges[index]!.id} is used by ${edgeUse[index]} faces; a closed boundary needs an even number`);
  }
  const componentPoints: Vector3[] = [];
  const seen = new Set<number>();
  const min: Vector3 = [Infinity, Infinity, Infinity]; const max: Vector3 = [-Infinity, -Infinity, -Infinity];
  edges.forEach((edge, index) => {
    const root = find(index);
    if (!seen.has(root)) { seen.add(root); componentPoints.push(edge.kind === "line" ? edge.p : edge.startPoint); }
    for (let axis = 0; axis < 3; axis += 1) { min[axis] = Math.min(min[axis]!, edge.min[axis]!); max[axis] = Math.max(max[axis]!, edge.max[axis]!); }
  });
  return { label, vertexIds: input.vertices.map((vertex) => vertex.id), points, edges, faces, componentPoints, min, max };
}

export function measureRoundClearance(first: RoundBodyInput, second: RoundBodyInput): RoundClearance {
  return measurePreparedRoundClearance(prepareRoundBody(first, "first body"), prepareRoundBody(second, "second body"));
}

export function measurePreparedRoundClearance(a: PreparedRoundBody, b: PreparedRoundBody): RoundClearance {
  if (a.edges.length * b.edges.length > MAX_FEATURE_PAIRS) throw new UnsupportedClearanceBody("too-many-edges", `the two bodies have ${a.edges.length} and ${b.edges.length} edges; at most ${MAX_FEATURE_PAIRS} edge pairs are examined`);
  const counts: RoundClearance["counts"] = { pointFaceTests: 0, edgePairTests: 0, rootSearches: 0, rootEvaluations: 0, exactEdgePairSolves: 0, rays: 0 };
  let best = Infinity;
  let pointA: Vector3 = [NaN, NaN, NaN]; let pointB: Vector3 = [NaN, NaN, NaN];
  let featureA: ClearanceFeature = { type: "vertex", id: -1 }; let featureB: ClearanceFeature = { type: "vertex", id: -1 };
  let kind = "";
  let bestLinePair: [Line, Line] | undefined;
  // swapped: the candidate was found with the bodies in the other order.
  const consider = (value: number, p: Vector3, q: Vector3, fp: ClearanceFeature, fq: ClearanceFeature, label: string, swapped: boolean): boolean => {
    if (!(value < best)) return false;
    best = value; bestLinePair = undefined;
    if (swapped) { pointA = q; pointB = p; featureA = fq; featureB = fp; kind = `${label} (second on first)`; } else { pointA = p; pointB = q; featureA = fp; featureB = fq; kind = label; }
    return true;
  };

  // A point of one body against every face of the other.
  const pointAgainstFaces = (point: Vector3, feature: ClearanceFeature, label: string, other: PreparedRoundBody, swapped: boolean): void => {
    if (boxPointDistance(other.min, other.max, point) >= best) return;
    for (const face of other.faces) {
      if (boxPointDistance(face.min, face.max, point) >= best) continue;
      counts.pointFaceTests += 1;
      const foot = footOnFace(face, point);
      if (foot) consider(distance(point, foot), point, foot, feature, { type: "face", id: face.id }, `${label}-face`, swapped);
    }
  };
  for (const [body, other, swapped] of [[a, b, false], [b, a, true]] as const) {
    body.points.forEach((point, index) => pointAgainstFaces(point, { type: "vertex", id: body.vertexIds[index]! }, "vertex", other, swapped));
    for (const edge of body.edges) if (edge.kind === "arc") for (const sample of edge.samples) pointAgainstFaces(sample, { type: "edge", id: edge.id }, "edge", other, swapped);
  }

  // Edge against edge.
  const endFeature = (body: PreparedRoundBody, edge: Edge, end: 0 | 1 | undefined): ClearanceFeature => {
    if (end === undefined) return { type: "edge", id: edge.id };
    const vertex = edge.kind === "line" ? (end === 0 ? edge.a : edge.b) : end === 0 ? edge.startVertex : edge.endVertex;
    return vertex === undefined ? { type: "edge", id: edge.id } : { type: "vertex", id: body.vertexIds[vertex]! };
  };
  for (const e1 of a.edges) {
    if (boxBoxDistance(e1.min, e1.max, b.min, b.max) >= best) continue;
    for (const e2 of b.edges) {
      if (boxBoxDistance(e1.min, e1.max, e2.min, e2.max) >= best) continue;
      counts.edgePairTests += 1;
      if (e1.kind === "line" && e2.kind === "line") {
        const closest = closestSegmentPoints(e1.p, e1.q, e2.p, e2.q, best * best, counts);
        const value = Math.sqrt(closest.distanceSquared);
        const interior = closest.s > 0 && closest.s < 1 && closest.t > 0 && closest.t < 1;
        if (consider(value, closest.first, closest.second, endFeature(a, e1, closest.s === 0 ? 0 : closest.s === 1 ? 1 : undefined), endFeature(b, e2, closest.t === 0 ? 0 : closest.t === 1 ? 1 : undefined), "edge-edge", false) && interior) bestLinePair = [e1, e2];
        continue;
      }
      // The ends of each edge against the other edge.
      const ends = (edge: Edge): Array<[Vector3, 0 | 1]> => (edge.kind === "line" ? [[edge.p, 0], [edge.q, 1]] : edge.full ? [] : [[edge.startPoint, 0], [edge.endPoint, 1]]);
      for (const [point, end] of ends(e1)) { const near = nearestOnEdge(e2, point); consider(distance(point, near.point), point, near.point, endFeature(a, e1, end), endFeature(b, e2, near.end), "edge-edge", false); }
      for (const [point, end] of ends(e2)) { const near = nearestOnEdge(e1, point); consider(distance(point, near.point), near.point, point, endFeature(a, e1, near.end), endFeature(b, e2, end), "edge-edge", false); }
      // Points inside both edges: the critical points along an arc of its distance to the line or circle that carries
      // the other edge, each then measured to the other edge itself.
      // Two arcs are searched from both sides: where one arc passes close to the axis of the other circle the search
      // along it is badly conditioned, and the search along the other arc is not.
      for (const arcIsFirst of e1.kind === "arc" && e2.kind === "arc" ? [true, false] : [e1.kind === "arc"]) {
        const arc = (arcIsFirst ? e1 : e2) as Arc;
        const other = arcIsFirst ? e2 : e1;
        const angles = other.kind === "line" ? arcLineCriticalAngles(arc, other.p, unit(subtract(other.q, other.p)), counts) : arcCircleCriticalAngles(arc, other, counts);
        for (const angle of angles) {
          const point = arcPoint(arc, angle);
          const near = nearestOnEdge(other, point);
          const arcFeature = endFeature(arcIsFirst ? a : b, arc, undefined);
          const otherFeature = endFeature(arcIsFirst ? b : a, other, near.end);
          if (arcIsFirst) consider(distance(point, near.point), point, near.point, arcFeature, otherFeature, "edge-edge", false);
          else consider(distance(point, near.point), near.point, point, otherFeature, arcFeature, "edge-edge", false);
        }
      }
    }
  }
  if (bestLinePair) {
    const [e1, e2] = bestLinePair as [Line, Line];
    counts.exactEdgePairSolves += 1;
    const exact = exactInteriorClosest(e1.p, e1.q, e2.p, e2.q);
    if (exact) {
      best = Math.sqrt(exact.distanceSquared);
      pointA = lerp(e1.p, e1.q, exact.s); pointB = lerp(e2.p, e2.q, exact.t);
    }
  }

  // A point inside an edge against a point inside a face, and edges that pass through faces.
  for (const [body, other, swapped] of [[a, b, false], [b, a, true]] as const) {
    for (const edge of body.edges) {
      if (boxBoxDistance(edge.min, edge.max, other.min, other.max) >= best) continue;
      for (const face of other.faces) {
        if (boxBoxDistance(edge.min, edge.max, face.min, face.max) >= best) continue;
        for (const point of edgeFaceCriticalPoints(edge, face, counts)) {
          counts.pointFaceTests += 1;
          const foot = footOnFace(face, point);
          if (foot) consider(distance(point, foot), point, foot, { type: "edge", id: edge.id }, { type: "face", id: face.id }, "edge-face", swapped);
        }
      }
    }
  }

  // Points inside two faces: the common perpendicular of two skew cylinder axes, and curves in which two faces cross.
  for (const f1 of a.faces) {
    if (boxBoxDistance(f1.min, f1.max, b.min, b.max) >= best) continue;
    for (const f2 of b.faces) {
      if (boxBoxDistance(f1.min, f1.max, f2.min, f2.max) >= best) continue;
      // Each candidate is only a place to look: it is put on the first face, and from there the nearest point of the
      // second face is taken, so the pair that is measured is a pair of real points whatever the candidate's accuracy.
      for (const candidate of faceFacePairs(f1, f2)) {
        const p = footOnFace(f1, candidate);
        const q = p && footOnFace(f2, p);
        if (p && q) consider(distance(p, q), p, q, { type: "face", id: f1.id }, { type: "face", id: f2.id }, "face-face", false);
      }
    }
  }

  if (!Number.isFinite(best)) throw new UnsupportedClearanceBody("no-closest-pair", "no closest feature pair was found");
  let relation: ClearanceRelation = "surfaces-in-contact";
  if (best > CONTACT_TOLERANCE_MM) {
    relation = "apart";
    if (a.componentPoints.some((point) => insideRoundSolid(b, point, counts))) relation = "first-inside-second";
    else if (b.componentPoints.some((point) => insideRoundSolid(a, point, counts))) relation = "second-inside-first";
  }
  return { surfaceDistanceMm: best, closestPointsMm: { first: [...pointA] as Vector3, second: [...pointB] as Vector3 }, closestFeatures: { first: featureA, second: featureB }, relation, closestPairKind: kind, counts };
}

// ---------------------------------------------------------------------------------------------------------------- faces

/** The nearest point of the face's surface to the point, when that nearest point lies on the trimmed face; else null. */
function footOnFace(face: Face, point: Vector3): Vector3 | null {
  if (face.kind === "plane") {
    const offset = subtract(point, face.origin);
    const height = dot(offset, face.normal);
    return insidePlaneFace(face, dot(offset, face.u), dot(offset, face.v)) ? subtract(point, scale(face.normal, height)) : null;
  }
  const offset = subtract(point, face.origin);
  const h = dot(offset, face.axis);
  const radial = subtract(offset, scale(face.axis, h));
  const rho = norm(radial);
  if (rho < 1e-9 * face.radius) {
    // On the axis every direction is as near; any angle at which the face exists at this height will do.
    for (let index = 0; index < 16; index += 1) {
      const angle = (index + 0.5) * (TWO_PI / 16);
      if (insideCylinderFace(face, angle, h)) return cylinderPoint(face, angle, h);
    }
    return null;
  }
  const angle = Math.atan2(dot(radial, face.e2), dot(radial, face.e1));
  if (!insideCylinderFace(face, angle, h)) return null;
  return add(add(face.origin, scale(face.axis, h)), scale(radial, face.radius / rho));
}

/** The point itself when it lies on the trimmed face (it is assumed to be on the surface), else null. */
function onFace(face: Face, point: Vector3): Vector3 | null {
  if (face.kind === "plane") { const offset = subtract(point, face.origin); return insidePlaneFace(face, dot(offset, face.u), dot(offset, face.v)) ? point : null; }
  const offset = subtract(point, face.origin);
  const h = dot(offset, face.axis);
  const radial = subtract(offset, scale(face.axis, h));
  return insideCylinderFace(face, Math.atan2(dot(radial, face.e2), dot(radial, face.e1)), h) ? point : null;
}

/** Even-odd test in the plane of the face against its boundary lines and arcs. */
function insidePlaneFace(face: PlaneFace, x: number, y: number): boolean {
  let inside = false;
  const segments = face.segments;
  for (let index = 0; index < segments.length; index += 4) {
    const ay = segments[index + 1]!; const by = segments[index + 3]!;
    if ((ay > y) === (by > y)) continue;
    const ax = segments[index]!; const bx = segments[index + 2]!;
    if (x < ax + (bx - ax) * ((y - ay) / (by - ay))) inside = !inside;
  }
  for (const piece of face.pieces) {
    if ((piece.ya > y) === (piece.yb > y)) continue;
    const dy = y - piece.cy;
    if (x < piece.cx + piece.sign * Math.sqrt(Math.max(0, piece.r * piece.r - dy * dy))) inside = !inside;
  }
  return inside;
}

/** Even-odd test on the cylinder: the circles of the boundary above the point whose angular span holds its angle. */
function insideCylinderFace(face: CylinderFace, angle: number, h: number): boolean {
  let inside = false;
  for (const ring of face.rings) {
    if (!(ring.h > h)) continue;
    if (ring.span >= TWO_PI || positiveAngle(angle - ring.lo) < ring.span) inside = !inside;
  }
  return inside;
}

function cylinderPoint(face: CylinderFace, angle: number, h: number): Vector3 {
  const c = Math.cos(angle) * face.radius; const s = Math.sin(angle) * face.radius;
  return [face.origin[0] + face.axis[0] * h + face.e1[0] * c + face.e2[0] * s, face.origin[1] + face.axis[1] * h + face.e1[1] * c + face.e2[1] * s, face.origin[2] + face.axis[2] * h + face.e1[2] * c + face.e2[2] * s];
}

// ---------------------------------------------------------------------------------------------------------------- edges

function arcPoint(arc: Arc, angle: number): Vector3 {
  const c = Math.cos(angle) * arc.r; const s = Math.sin(angle) * arc.r;
  return [arc.c[0] + arc.u[0] * c + arc.w[0] * s, arc.c[1] + arc.u[1] * c + arc.w[1] * s, arc.c[2] + arc.u[2] * c + arc.w[2] * s];
}

/** The nearest point of an edge to a point. end says which end it is, when it is one. */
function nearestOnEdge(edge: Edge, point: Vector3): { point: Vector3; end: 0 | 1 | undefined } {
  if (edge.kind === "line") {
    const direction = subtract(edge.q, edge.p);
    const parameter = dot(subtract(point, edge.p), direction) / dot(direction, direction);
    if (parameter <= 0) return { point: edge.p, end: 0 };
    if (parameter >= 1) return { point: edge.q, end: 1 };
    return { point: lerp(edge.p, edge.q, parameter), end: undefined };
  }
  const offset = subtract(point, edge.c);
  const x = dot(offset, edge.u); const y = dot(offset, edge.w);
  const angle = x === 0 && y === 0 ? 0 : positiveAngle(Math.atan2(y, x));
  if (edge.full || angle <= edge.sweep) return { point: arcPoint(edge, angle), end: undefined };
  return distance(point, edge.startPoint) <= distance(point, edge.endPoint) ? { point: edge.startPoint, end: 0 } : { point: edge.endPoint, end: 1 };
}

/**
 * Every root of g on [lo, hi], in two steps.
 * 1. Exclusion. An interval is discarded only when |g(mid)| exceeds bound(lo, hi) * width / 2, where bound is at
 *    least max |g'| on the interval: then g cannot reach zero in it. noise is the rounding level of g. What survives
 *    is halved, down to intervals of 1e-5.
 * 2. Each run of surviving neighbours holds one or more roots, a multiple root, or a stretch where g is zero (a family
 *    of equally near pairs). The run is walked in small steps; every sign change is bisected to the last bit, and
 *    every dip of |g| without a sign change gives its lowest point. On a stretch of equally near pairs any point will
 *    do; where only part of the stretch faces the other feature, the ends of that feature and the fixed sample points
 *    of the arcs supply the pair.
 */
function roots(g: (x: number) => number, bound: (lo: number, hi: number) => number, noise: number, lo: number, hi: number, counts: RoundClearance["counts"]): number[] {
  counts.rootSearches += 1;
  let active: Array<[number, number]> = [];
  const pieces = 16;
  for (let index = 0; index < pieces; index += 1) active.push([lo + ((hi - lo) * index) / pieces, lo + ((hi - lo) * (index + 1)) / pieces]);
  while (active.length > 0 && active.length <= MAX_ROOT_INTERVALS && active[0]![1] - active[0]![0] > ROOT_RUN_WIDTH) {
    const next: Array<[number, number]> = [];
    for (const [from, to] of active) {
      const middle = (from + to) / 2;
      counts.rootEvaluations += 1;
      if (Math.abs(g(middle)) > bound(from, to) * (to - from) / 2 + noise) continue;
      next.push([from, middle], [middle, to]);
    }
    active = next;
  }
  const found: number[] = [];
  const bisect = (from: number, to: number, gFrom: number): number => {
    let low = from; let high = to; let gLow = gFrom;
    for (let step = 0; step < 80 && high - low > ROOT_WIDTH; step += 1) {
      const middle = (low + high) / 2; const gMiddle = g(middle);
      counts.rootEvaluations += 1;
      if ((gMiddle < 0) === (gLow < 0)) { low = middle; gLow = gMiddle; } else high = middle;
    }
    return (low + high) / 2;
  };
  const leastMagnitude = (from: number, to: number): number => {
    let low = from; let high = to;
    for (let step = 0; step < 60 && high - low > ROOT_WIDTH; step += 1) {
      const third = (high - low) / 3;
      counts.rootEvaluations += 2;
      if (Math.abs(g(low + third)) < Math.abs(g(high - third))) high -= third; else low += third;
    }
    return (low + high) / 2;
  };
  for (let index = 0; index < active.length;) {
    const from = active[index]![0];
    let to = active[index]![1];
    index += 1;
    while (index < active.length && active[index]![0] <= to) { to = active[index]![1]; index += 1; }
    // A run can hold several roots (where the bound is poor it stays wide). It is walked in small steps: each sign
    // change is bisected, and each dip of |g| that does not change sign gives its lowest point.
    const steps = Math.min(1024, Math.max(8, Math.ceil((to - from) / ROOT_RUN_WIDTH) * 4));
    const values: number[] = [];
    for (let step = 0; step <= steps; step += 1) values.push(g(from + ((to - from) * step) / steps));
    counts.rootEvaluations += steps + 1;
    const at = (step: number): number => from + ((to - from) * step) / steps;
    let signChanges = 0;
    for (let step = 0; step < steps; step += 1) {
      if (values[step] === 0) found.push(at(step));
      if (values[step]! * values[step + 1]! < 0) { found.push(bisect(at(step), at(step + 1), values[step]!)); signChanges += 1; }
    }
    if (values[steps] === 0) found.push(at(steps));
    for (let step = 1; step < steps; step += 1) {
      const here = Math.abs(values[step]!);
      if (here <= Math.abs(values[step - 1]!) && here <= Math.abs(values[step + 1]!) && values[step - 1]! * values[step + 1]! > 0) found.push(leastMagnitude(at(step - 1), at(step + 1)));
    }
    if (signChanges === 0) found.push(leastMagnitude(from, to));
  }
  return found;
}

/** Squared distance from the arc point at an angle to a line, as the terms of a trigonometric polynomial. */
function arcLineTerms(arc: Arc, origin: Vector3, direction: Vector3): { du: number; dw: number; dd: number; ud: number; wd: number; base: number } {
  const offset = subtract(arc.c, origin);
  return { du: dot(offset, arc.u), dw: dot(offset, arc.w), dd: dot(offset, direction), ud: dot(arc.u, direction), wd: dot(arc.w, direction), base: dot(offset, offset) + arc.r * arc.r };
}

/** Angles on the arc at which its distance to a line is stationary. */
function arcLineCriticalAngles(arc: Arc, origin: Vector3, direction: Vector3, counts: RoundClearance["counts"]): number[] {
  const t = arcLineTerms(arc, origin, direction);
  const r = arc.r;
  // f = base + 2 r (du C + dw S) - (dd + r ud C + r wd S)^2 ; g = f'.
  const g = (angle: number): number => {
    const c = Math.cos(angle); const s = Math.sin(angle);
    return 2 * r * (t.dw * c - t.du * s) - 2 * (t.dd + r * (t.ud * c + t.wd * s)) * r * (t.wd * c - t.ud * s);
  };
  const sigma = r * (Math.abs(t.ud) + Math.abs(t.wd));
  const slope = 2 * r * (Math.abs(t.du) + Math.abs(t.dw)) + 2 * (sigma * sigma + (Math.abs(t.dd) + sigma) * sigma);
  return roots(g, () => slope, 1e-13 * (slope + r * r), 0, arc.sweep, counts);
}

/** Angles on the arc at which its distance to the circle that carries another arc is stationary. */
function arcCircleCriticalAngles(arc: Arc, other: Arc, counts: RoundClearance["counts"]): number[] {
  const offset = subtract(arc.c, other.c);
  const r = arc.r; const R = other.r;
  const eu = dot(offset, arc.u); const ew = dot(offset, arc.w); const ez = dot(offset, other.n);
  const un = dot(arc.u, other.n); const wn = dot(arc.w, other.n);
  const base = dot(offset, offset) + r * r;
  // |y|^2 = base + 2 r (eu C + ew S); z = ez + r (un C + wn S); Q = |y|^2 - z^2; F = |y|^2 + R^2 - 2 R sqrt(Q).
  const parts = (angle: number): { q: number; q1: number; y1: number } => {
    const c = Math.cos(angle); const s = Math.sin(angle);
    const z = ez + r * (un * c + wn * s);
    const y1 = 2 * r * (ew * c - eu * s);
    return { q: base + 2 * r * (eu * c + ew * s) - z * z, q1: y1 - 2 * z * r * (wn * c - un * s), y1 };
  };
  const k1 = 2 * r * (Math.abs(eu) + Math.abs(ew));
  const zr = r * (Math.abs(un) + Math.abs(wn));
  const zmax = Math.abs(ez) + zr;
  const q1max = k1 + 2 * zmax * zr;
  const q2max = k1 + 2 * (zr * zr + zmax * zr);
  const g = (angle: number): number => { const p = parts(angle); return p.q > 0 ? p.y1 - R * p.q1 / Math.sqrt(p.q) : p.y1; };
  const bound = (lo: number, hi: number): number => {
    const low = parts((lo + hi) / 2).q - q1max * (hi - lo) / 2;
    if (!(low > 0)) return Infinity;
    return k1 + R * (q2max / Math.sqrt(low) + q1max * q1max / (2 * low * Math.sqrt(low)));
  };
  return roots(g, bound, 1e-13 * (k1 + R * q1max / Math.max(Math.sqrt(base), 1e-300) + r * R + r * r), 0, arc.sweep, counts);
}

/** Points of an edge at which its distance to the surface of a face is stationary or zero. */
function edgeFaceCriticalPoints(edge: Edge, face: Face, counts: RoundClearance["counts"]): Vector3[] {
  const out: Vector3[] = [];
  if (face.kind === "plane") {
    if (edge.kind === "line") {
      // A line reaches a plane only where it crosses it; elsewhere its ends are nearest.
      const from = dot(subtract(edge.p, face.origin), face.normal); const to = dot(subtract(edge.q, face.origin), face.normal);
      if (from * to < 0) out.push(lerp(edge.p, edge.q, from / (from - to)));
      return out;
    }
    // Height of the arc over the plane: A + B cos + C sin.
    const A = dot(subtract(edge.c, face.origin), face.normal); const B = edge.r * dot(edge.u, face.normal); const C = edge.r * dot(edge.w, face.normal);
    const amplitude = Math.hypot(B, C);
    if (amplitude <= 1e-13 * (Math.abs(A) + edge.r)) return out;
    const peak = Math.atan2(C, B);
    const angles = [peak, peak + Math.PI];
    if (Math.abs(A) <= amplitude) { const swing = Math.acos(Math.max(-1, Math.min(1, -A / amplitude))); angles.push(peak + swing, peak - swing); }
    for (const angle of angles) { const turned = positiveAngle(angle); if (edge.full || turned <= edge.sweep) out.push(arcPoint(edge, turned)); }
    return out;
  }
  if (edge.kind === "line") {
    // Distance from the line to the axis: |xp + t dp|, with the axial parts removed.
    const x = subtract(edge.p, face.origin); const d = subtract(edge.q, edge.p);
    const xp = subtract(x, scale(face.axis, dot(x, face.axis))); const dp = subtract(d, scale(face.axis, dot(d, face.axis)));
    const a2 = dot(dp, dp);
    if (!(a2 > 1e-24 * dot(d, d))) return out;
    const b = dot(xp, dp); const c = dot(xp, xp) - face.radius * face.radius;
    const nearest = -b / a2;
    if (nearest > 0 && nearest < 1) out.push(lerp(edge.p, edge.q, nearest));
    const discriminant = b * b - a2 * c;
    if (discriminant >= 0) for (const t of [(-b - Math.sqrt(discriminant)) / a2, (-b + Math.sqrt(discriminant)) / a2]) if (t > 0 && t < 1) out.push(lerp(edge.p, edge.q, t));
    return out;
  }
  for (const angle of arcLineCriticalAngles(edge, face.origin, face.axis, counts)) out.push(arcPoint(edge, angle));
  // Where the arc passes through the cylinder: squared distance to the axis equals the squared radius.
  const t = arcLineTerms(edge, face.origin, face.axis);
  const r = edge.r;
  const f = (angle: number): number => { const c = Math.cos(angle); const s = Math.sin(angle); const along = t.dd + r * (t.ud * c + t.wd * s); return t.base + 2 * r * (t.du * c + t.dw * s) - along * along - face.radius * face.radius; };
  const sigma = r * (Math.abs(t.ud) + Math.abs(t.wd));
  const slope = 2 * r * (Math.abs(t.du) + Math.abs(t.dw)) + 2 * (Math.abs(t.dd) + sigma) * sigma;
  if (slope > 1e-13 * (t.base + face.radius * face.radius)) for (const angle of roots(f, () => slope, 1e-13 * (t.base + face.radius * face.radius), 0, edge.sweep, counts)) out.push(arcPoint(edge, angle));
  return out;
}

/** Points on or near the first face where a pair inside both faces can be nearest or the faces can cross: see the head of the file. */
function faceFacePairs(f1: Face, f2: Face): Vector3[] {
  const out: Vector3[] = [];
  if (f1.kind === "plane" && f2.kind === "plane") return out;
  if (f1.kind === "cylinder" && f2.kind === "cylinder") {
    const n = cross(f1.axis, f2.axis);
    const sine = norm(n);
    if (sine < 1e-9) return out;
    // Closest points of the two axes.
    const w = subtract(f1.origin, f2.origin);
    const b = dot(f1.axis, f2.axis); const d = dot(f1.axis, w); const e = dot(f2.axis, w);
    const s = (b * e - d) / (1 - b * b); const t = (e - b * d) / (1 - b * b);
    const p1 = add(f1.origin, scale(f1.axis, s)); const p2 = add(f2.origin, scale(f2.axis, t));
    const gap = distance(p1, p2);
    const across = gap > 1e-9 * (f1.radius + f2.radius) ? scale(subtract(p2, p1), 1 / gap) : scale(n, 1 / sine);
    for (const side of [1, -1]) out.push(add(p1, scale(across, side * f1.radius)));
    // Where the two cylinders cross: on the rulings of the first that pass nearest to, and farthest from, the second axis.
    const normal = scale(n, 1 / sine);
    const A = dot(w, normal); const B = f1.radius * dot(f1.e1, normal); const C = f1.radius * dot(f1.e2, normal);
    const peak = Math.atan2(C, B); const amplitude = Math.hypot(B, C);
    const angles = [peak, peak + Math.PI, peak + Math.PI / 2, peak - Math.PI / 2];
    if (Math.abs(A) <= amplitude && amplitude > 0) { const swing = Math.acos(Math.max(-1, Math.min(1, -A / amplitude))); angles.push(peak + swing, peak - swing); }
    for (const angle of angles) {
      const base = cylinderPoint(f1, angle, 0);
      const x = subtract(base, f2.origin);
      const xp = subtract(x, scale(f2.axis, dot(x, f2.axis))); const dp = subtract(f1.axis, scale(f2.axis, b));
      const a2 = dot(dp, dp); const bb = dot(xp, dp); const cc = dot(xp, xp) - f2.radius * f2.radius;
      const discriminant = bb * bb - a2 * cc;
      if (discriminant < 0) continue;
      for (const h of [(-bb - Math.sqrt(discriminant)) / a2, (-bb + Math.sqrt(discriminant)) / a2]) out.push(add(base, scale(f1.axis, h)));
    }
    return out;
  }
  // A plane and a cylinder whose axis is not parallel to it cross in an ellipse; a few of its points.
  const plane = (f1.kind === "plane" ? f1 : f2) as PlaneFace;
  const cylinder = (f1.kind === "cylinder" ? f1 : f2) as CylinderFace;
  const along = dot(cylinder.axis, plane.normal);
  if (Math.abs(along) < 1e-9) return out;
  for (let index = 0; index < 8; index += 1) {
    const base = cylinderPoint(cylinder, (index + 0.25) * (TWO_PI / 8), 0);
    const point = subtract(base, scale(cylinder.axis, dot(subtract(base, plane.origin), plane.normal) / along));
    out.push(point);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------- containment

const RAY_DIRECTIONS: Vector3[] = (() => {
  const directions: Vector3[] = [];
  let seed = 0x7f4a7c15;
  const next = (): number => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  while (directions.length < 48) {
    const candidate: Vector3 = [next() * 2 - 1, next() * 2 - 1, next() * 2 - 1];
    const length = norm(candidate);
    if (length < 0.3 || length > 1 || candidate.some((value) => Math.abs(value) < 0.05 * length)) continue;
    directions.push(scale(candidate, 1 / length));
  }
  return directions;
})();

/** Whether a point off the boundary lies in the material: ray parity, three rays that decide must agree. */
function insideRoundSolid(body: PreparedRoundBody, point: Vector3, counts: RoundClearance["counts"]): boolean {
  if (boxPointDistance(body.min, body.max, point) > 0) return false;
  const size = Math.max(1e-9, distance(body.min, body.max));
  const margin = 1e-9 * size;
  const nearBoundary = (face: Face, hit: Vector3): boolean => face.edges.some((index) => distance(hit, nearestOnEdge(body.edges[index]!, hit).point) < margin);
  let votes = 0; let verdict: boolean | undefined;
  for (const direction of RAY_DIRECTIONS) {
    counts.rays += 1;
    let crossings = 0; let decided = true;
    for (const face of body.faces) {
      const hits: Vector3[] = [];
      if (face.kind === "plane") {
        const along = dot(face.normal, direction);
        const height = dot(subtract(point, face.origin), face.normal);
        if (Math.abs(along) < 1e-7) { if (Math.abs(height) < 1e-6 * size) { decided = false; break; } continue; }
        const travel = -height / along;
        if (travel > 0) hits.push(add(point, scale(direction, travel)));
      } else {
        const x = subtract(point, face.origin);
        const xp = subtract(x, scale(face.axis, dot(x, face.axis))); const dp = subtract(direction, scale(face.axis, dot(direction, face.axis)));
        const a2 = dot(dp, dp); const b = dot(xp, dp); const c = dot(xp, xp) - face.radius * face.radius;
        if (a2 < 1e-14) { if (Math.abs(Math.sqrt(dot(xp, xp)) - face.radius) < 1e-6 * size) { decided = false; break; } continue; }
        // Distance of the ray's line from the axis; a line that grazes the cylinder decides nothing.
        const nearest = Math.sqrt(Math.max(0, dot(xp, xp) - (b * b) / a2));
        if (Math.abs(nearest - face.radius) < 1e-7 * size) { decided = false; break; }
        if (nearest > face.radius) continue;
        const root = Math.sqrt(b * b - a2 * c);
        for (const travel of [(-b - root) / a2, (-b + root) / a2]) if (travel > 0) hits.push(add(point, scale(direction, travel)));
      }
      for (const hit of hits) {
        if (boxPointDistance(face.min, face.max, hit) > margin) continue;
        if (nearBoundary(face, hit)) { decided = false; break; }
        if (onFace(face, hit)) crossings += 1;
      }
      if (!decided) break;
    }
    if (!decided) continue;
    const inside = crossings % 2 === 1;
    if (verdict === undefined) verdict = inside;
    else if (verdict !== inside) throw new UnsupportedClearanceBody("boundary-not-closed", `${body.label}: ray tests disagree, so the boundary does not enclose a volume`);
    votes += 1;
    if (votes === 3) return inside;
  }
  throw new UnsupportedClearanceBody("containment-undecided", `${body.label}: no ray decided whether a point lies inside`);
}

// -------------------------------------------------------------------------------------------------------------- helpers

function fitNormal(vectors: Vector3[]): Vector3 | null {
  let longest: Vector3 | null = null; let longestLength = 0;
  for (const vector of vectors) { const length = norm(vector); if (length > longestLength) { longestLength = length; longest = vector; } }
  if (!longest) return null;
  const along = scale(longest, 1 / longestLength);
  let normal: Vector3 | null = null; let widest = 0;
  for (const vector of vectors) { const candidate = cross(along, unit(vector)); const sine = norm(candidate); if (sine > widest) { widest = sine; normal = candidate; } }
  return normal && widest > 1e-9 ? scale(normal, 1 / widest) : null;
}

function boxPointDistance(min: Vector3, max: Vector3, point: Vector3): number {
  let total = 0;
  for (let axis = 0; axis < 3; axis += 1) { const gap = Math.max(min[axis]! - point[axis]!, point[axis]! - max[axis]!, 0); total += gap * gap; }
  return Math.sqrt(total);
}

function boxBoxDistance(minA: Vector3, maxA: Vector3, minB: Vector3, maxB: Vector3): number {
  let total = 0;
  for (let axis = 0; axis < 3; axis += 1) { const gap = Math.max(minA[axis]! - maxB[axis]!, minB[axis]! - maxA[axis]!, 0); total += gap * gap; }
  return Math.sqrt(total);
}

function positiveAngle(angle: number): number { const turned = angle % TWO_PI; return turned < 0 ? turned + TWO_PI : turned; }
function add(a: Vector3, b: Vector3): Vector3 { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
function subtract(a: Vector3, b: Vector3): Vector3 { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
function scale(a: Vector3, factor: number): Vector3 { return [a[0] * factor, a[1] * factor, a[2] * factor]; }
function dot(a: Vector3, b: Vector3): number { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function cross(a: Vector3, b: Vector3): Vector3 { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
function norm(a: Vector3): number { return Math.hypot(a[0], a[1], a[2]); }
function unit(a: Vector3): Vector3 { return scale(a, 1 / norm(a)); }
function distance(a: Vector3, b: Vector3): number { return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]); }
function lerp(a: Vector3, b: Vector3, t: number): Vector3 { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]; }
