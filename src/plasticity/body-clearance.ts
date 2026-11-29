// Exact minimum distance between two solids whose faces are all planar and whose edges are all straight.
//
// The distance between two such boundaries is reached on one of three kinds of feature pair:
//   1. a vertex of one body and a point of a trimmed face of the other, along the face normal;
//   2. a point of an edge of one body and a point of an edge of the other;
//   3. an edge of one body that passes through a trimmed face of the other (distance 0).
// Every other closest pair (two parallel faces, an edge parallel to a face) also reaches its distance on a pair of
// kind 1 or 2. The whole set of pairs is examined, with bounding-box pruning that never drops a closer pair.
//
// When the boundaries are apart, one body can still lie inside the material of the other. A ray-parity test of one
// vertex per connected boundary component decides that.
//
// Arithmetic: IEEE doubles. Each reported distance is the distance between two points of the two boundaries (the
// closest points), right to a few units in the last place of the largest coordinate. The one ill-conditioned step, the closest points of two nearly parallel edges, is solved in exact integer arithmetic.

export type Vector3 = [number, number, number];

export interface ClearanceBodyInput {
  vertices: Array<{ id: number | string; positionMm: Vector3 }>;
  /** start and end are indices into vertices. */
  edges: Array<{ id: string; start: number; end: number }>;
  /** edges are indices into edges: every boundary edge of the face, outer loop and holes, in any order. */
  faces: Array<{ id: string; edges: number[]; normal?: Vector3 }>;
}

export type ClearanceFeature =
  | { type: "vertex"; id: number | string }
  | { type: "edge"; id: string }
  | { type: "face"; id: string };

export type ClearanceRelation = "apart" | "surfaces-in-contact" | "first-inside-second" | "second-inside-first";

export interface PolyhedronClearance {
  /** Minimum distance between the two boundaries. */
  surfaceDistanceMm: number;
  closestPointsMm: { first: Vector3; second: Vector3 };
  closestFeatures: { first: ClearanceFeature; second: ClearanceFeature };
  relation: ClearanceRelation;
  /** How the minimum was found. */
  closestPairKind: "vertex-face" | "face-vertex" | "edge-edge" | "edge-through-face" | "face-through-edge";
  counts: { vertexFaceTests: number; edgePairTests: number; exactEdgePairSolves: number; edgeFaceTests: number; rays: number };
}

export class UnsupportedClearanceBody extends Error {
  readonly reason: string;
  constructor(reason: string, detail: string) {
    super(detail);
    this.name = "UnsupportedClearanceBody";
    this.reason = reason;
  }
}

/** Boundaries closer than this count as in contact: Parasolid's linear resolution (1e-8 m). */
export const CONTACT_TOLERANCE_MM = 1e-5;
const PLANARITY_TOLERANCE_MM = 1e-7;
const MAX_EDGE_PAIRS = 40_000_000;
const NEAR_PARALLEL = 1e-2;

interface PreparedFace {
  id: string;
  normal: Vector3;
  origin: Vector3;
  u: Vector3;
  v: Vector3;
  /** ax, ay, bx, by per boundary edge, in the face's own 2D frame. */
  segments: Float64Array;
  edgeIndices: number[];
  min: Vector3;
  max: Vector3;
}

export interface PreparedClearanceBody {
  label: string;
  vertexIds: Array<number | string>;
  points: Vector3[];
  edgeIds: string[];
  edgeStart: Int32Array;
  edgeEnd: Int32Array;
  edgeMin: Float64Array;
  edgeMax: Float64Array;
  faces: PreparedFace[];
  /** One vertex index per connected component of the boundary. */
  componentVertices: number[];
  min: Vector3;
  max: Vector3;
}

export function prepareClearanceBody(input: ClearanceBodyInput, label: string): PreparedClearanceBody {
  const fail = (reason: string, detail: string): never => { throw new UnsupportedClearanceBody(reason, `${label}: ${detail}`); };
  if (input.vertices.length < 4 || input.edges.length < 6 || input.faces.length < 4) fail("incomplete-topology", "a closed flat-faced body needs at least 4 vertices, 6 edges and 4 faces");
  const points = input.vertices.map((vertex) => {
    if (!Array.isArray(vertex.positionMm) || vertex.positionMm.length !== 3 || !vertex.positionMm.every(Number.isFinite)) fail("incomplete-topology", `vertex ${vertex.id} has no finite position`);
    return [vertex.positionMm[0], vertex.positionMm[1], vertex.positionMm[2]] as Vector3;
  });
  const edgeCount = input.edges.length;
  const edgeStart = new Int32Array(edgeCount);
  const edgeEnd = new Int32Array(edgeCount);
  const edgeMin = new Float64Array(edgeCount * 3);
  const edgeMax = new Float64Array(edgeCount * 3);
  const parent = Int32Array.from(points, (_, index) => index);
  const find = (index: number): number => {
    let root = index;
    while (parent[root] !== root) root = parent[root]!;
    while (parent[index] !== root) { const next = parent[index]!; parent[index] = root; index = next; }
    return root;
  };
  input.edges.forEach((edge, index) => {
    if (!Number.isInteger(edge.start) || !Number.isInteger(edge.end) || edge.start < 0 || edge.end < 0 || edge.start >= points.length || edge.end >= points.length || edge.start === edge.end) {
      fail("incomplete-topology", `edge ${edge.id} needs two different vertices`);
    }
    const a = points[edge.start]!;
    const b = points[edge.end]!;
    if (!(distance(a, b) > 0)) fail("incomplete-topology", `edge ${edge.id} has zero length`);
    edgeStart[index] = edge.start;
    edgeEnd[index] = edge.end;
    for (let axis = 0; axis < 3; axis += 1) {
      edgeMin[index * 3 + axis] = Math.min(a[axis]!, b[axis]!);
      edgeMax[index * 3 + axis] = Math.max(a[axis]!, b[axis]!);
    }
    parent[find(edge.start)] = find(edge.end);
  });

  const edgeUse = new Int32Array(edgeCount);
  const vertexUsed = new Uint8Array(points.length);
  const faces = input.faces.map((face): PreparedFace => {
    if (face.edges.length < 3) fail("incomplete-topology", `face ${face.id} has fewer than three edges`);
    if (new Set(face.edges).size !== face.edges.length) fail("incomplete-topology", `face ${face.id} lists an edge twice`);
    const degree = new Map<number, number>();
    for (const edgeIndex of face.edges) {
      if (!Number.isInteger(edgeIndex) || edgeIndex < 0 || edgeIndex >= edgeCount) fail("incomplete-topology", `face ${face.id} refers to an unknown edge`);
      edgeUse[edgeIndex] = edgeUse[edgeIndex]! + 1;
      for (const vertex of [edgeStart[edgeIndex]!, edgeEnd[edgeIndex]!]) degree.set(vertex, (degree.get(vertex) ?? 0) + 1);
    }
    for (const [vertex, count] of degree) {
      vertexUsed[vertex] = 1;
      if (count % 2 !== 0) fail("open-face-boundary", `the boundary of face ${face.id} is not closed at vertex ${input.vertices[vertex]!.id}`);
    }
    const facePoints = [...degree.keys()].map((vertex) => points[vertex]!);
    const origin: Vector3 = [0, 0, 0];
    for (const point of facePoints) for (let axis = 0; axis < 3; axis += 1) origin[axis] = origin[axis]! + point[axis]! / facePoints.length;
    const fitted = fitNormal(face.edges.map((edgeIndex) => subtract(points[edgeEnd[edgeIndex]!]!, points[edgeStart[edgeIndex]!]!)));
    if (!fitted) fail("degenerate-face", `face ${face.id} has no area`);
    let normal = fitted!;
    if (face.normal) {
      if (!face.normal.every(Number.isFinite) || !(Math.hypot(...face.normal) > 0)) fail("incomplete-topology", `face ${face.id} has no usable normal`);
      const given = scale(face.normal, 1 / Math.hypot(...face.normal));
      if (Math.abs(dot(given, fitted!)) < 1 - 1e-6) fail("normal-mismatch", `the normal of face ${face.id} does not match its vertices`);
      normal = given;
    }
    let extent = 0;
    for (const point of facePoints) {
      const offset = subtract(point, origin);
      extent = Math.max(extent, Math.hypot(...offset));
      if (Math.abs(dot(offset, normal)) > PLANARITY_TOLERANCE_MM + 1e-12 * extent) fail("face-not-planar", `a vertex of face ${face.id} is off its plane`);
    }
    const reference: Vector3 = Math.abs(normal[0]) <= Math.abs(normal[1]) && Math.abs(normal[0]) <= Math.abs(normal[2]) ? [1, 0, 0] : Math.abs(normal[1]) <= Math.abs(normal[2]) ? [0, 1, 0] : [0, 0, 1];
    const uRaw = cross(reference, normal);
    const u = scale(uRaw, 1 / Math.hypot(...uRaw));
    const v = cross(normal, u);
    const segments = new Float64Array(face.edges.length * 4);
    const min: Vector3 = [Infinity, Infinity, Infinity];
    const max: Vector3 = [-Infinity, -Infinity, -Infinity];
    face.edges.forEach((edgeIndex, index) => {
      const a = subtract(points[edgeStart[edgeIndex]!]!, origin);
      const b = subtract(points[edgeEnd[edgeIndex]!]!, origin);
      segments[index * 4] = dot(a, u);
      segments[index * 4 + 1] = dot(a, v);
      segments[index * 4 + 2] = dot(b, u);
      segments[index * 4 + 3] = dot(b, v);
      for (let axis = 0; axis < 3; axis += 1) {
        min[axis] = Math.min(min[axis]!, edgeMin[edgeIndex * 3 + axis]!);
        max[axis] = Math.max(max[axis]!, edgeMax[edgeIndex * 3 + axis]!);
      }
    });
    return { id: face.id, normal, origin, u, v, segments, edgeIndices: [...face.edges], min, max };
  });
  for (let index = 0; index < edgeCount; index += 1) {
    if (edgeUse[index] === 0 || edgeUse[index]! % 2 !== 0) fail("open-boundary", `edge ${input.edges[index]!.id} is used by ${edgeUse[index]} faces; a closed boundary needs an even number`);
  }
  const componentVertices: number[] = [];
  const seenRoots = new Set<number>();
  const min: Vector3 = [Infinity, Infinity, Infinity];
  const max: Vector3 = [-Infinity, -Infinity, -Infinity];
  points.forEach((point, index) => {
    if (!vertexUsed[index]) fail("incomplete-topology", `vertex ${input.vertices[index]!.id} is on no face`);
    const root = find(index);
    if (!seenRoots.has(root)) { seenRoots.add(root); componentVertices.push(index); }
    for (let axis = 0; axis < 3; axis += 1) {
      min[axis] = Math.min(min[axis]!, point[axis]!);
      max[axis] = Math.max(max[axis]!, point[axis]!);
    }
  });
  return { label, vertexIds: input.vertices.map((vertex) => vertex.id), points, edgeIds: input.edges.map((edge) => edge.id), edgeStart, edgeEnd, edgeMin, edgeMax, faces, componentVertices, min, max };
}

export function measurePolyhedronClearance(first: ClearanceBodyInput, second: ClearanceBodyInput): PolyhedronClearance {
  return measurePreparedClearance(prepareClearanceBody(first, "first body"), prepareClearanceBody(second, "second body"));
}

export function measurePreparedClearance(a: PreparedClearanceBody, b: PreparedClearanceBody): PolyhedronClearance {
  if (a.edgeIds.length * b.edgeIds.length > MAX_EDGE_PAIRS) {
    throw new UnsupportedClearanceBody("too-many-edges", `the two bodies have ${a.edgeIds.length} and ${b.edgeIds.length} edges; at most ${MAX_EDGE_PAIRS} edge pairs are examined`);
  }
  const counts = { vertexFaceTests: 0, edgePairTests: 0, exactEdgePairSolves: 0, edgeFaceTests: 0, rays: 0 };
  let best = Infinity;
  let bestSquared = Infinity;
  let pointA: Vector3 = [NaN, NaN, NaN];
  let pointB: Vector3 = [NaN, NaN, NaN];
  let featureA: ClearanceFeature = { type: "vertex", id: -1 };
  let featureB: ClearanceFeature = { type: "vertex", id: -1 };
  let kind: PolyhedronClearance["closestPairKind"] = "edge-edge";
  let bestEdgePair: [number, number] | undefined;

  // 1. Vertex against trimmed face, both ways.
  const vertexFace = (vertexBody: PreparedClearanceBody, faceBody: PreparedClearanceBody, vertexIsFirst: boolean): void => {
    for (let vertexIndex = 0; vertexIndex < vertexBody.points.length; vertexIndex += 1) {
      const point = vertexBody.points[vertexIndex]!;
      if (boxPointDistanceSquared(faceBody.min, faceBody.max, point) >= bestSquared) continue;
      for (const face of faceBody.faces) {
        const offset = subtract(point, face.origin);
        const height = dot(offset, face.normal);
        if (Math.abs(height) >= best) continue;
        counts.vertexFaceTests += 1;
        if (!insideFace(face, dot(offset, face.u), dot(offset, face.v))) continue;
        best = Math.abs(height);
        bestSquared = best * best;
        const foot = subtract(point, scale(face.normal, height));
        if (vertexIsFirst) {
          pointA = point; pointB = foot; kind = "vertex-face";
          featureA = { type: "vertex", id: vertexBody.vertexIds[vertexIndex]! }; featureB = { type: "face", id: face.id };
        } else {
          pointB = point; pointA = foot; kind = "face-vertex";
          featureB = { type: "vertex", id: vertexBody.vertexIds[vertexIndex]! }; featureA = { type: "face", id: face.id };
        }
      }
    }
  };
  vertexFace(a, b, true);
  vertexFace(b, a, false);

  // 2. Edge against edge.
  for (let i = 0; i < a.edgeIds.length; i += 1) {
    const p1 = a.points[a.edgeStart[i]!]!;
    const q1 = a.points[a.edgeEnd[i]!]!;
    for (let j = 0; j < b.edgeIds.length; j += 1) {
      let gapSquared = 0;
      for (let axis = 0; axis < 3; axis += 1) {
        const gap = Math.max(a.edgeMin[i * 3 + axis]! - b.edgeMax[j * 3 + axis]!, b.edgeMin[j * 3 + axis]! - a.edgeMax[i * 3 + axis]!, 0);
        gapSquared += gap * gap;
      }
      if (gapSquared >= bestSquared) continue;
      counts.edgePairTests += 1;
      const p2 = b.points[b.edgeStart[j]!]!;
      const q2 = b.points[b.edgeEnd[j]!]!;
      const closest = closestSegmentPoints(p1, q1, p2, q2, bestSquared, counts);
      if (closest.distanceSquared < bestSquared) {
        bestSquared = closest.distanceSquared;
        best = Math.sqrt(bestSquared);
        pointA = closest.first; pointB = closest.second; kind = "edge-edge";
        bestEdgePair = closest.s > 0 && closest.s < 1 && closest.t > 0 && closest.t < 1 ? [i, j] : undefined;
        featureA = closest.s === 0 ? { type: "vertex", id: a.vertexIds[a.edgeStart[i]!]! } : closest.s === 1 ? { type: "vertex", id: a.vertexIds[a.edgeEnd[i]!]! } : { type: "edge", id: a.edgeIds[i]! };
        featureB = closest.t === 0 ? { type: "vertex", id: b.vertexIds[b.edgeStart[j]!]! } : closest.t === 1 ? { type: "vertex", id: b.vertexIds[b.edgeEnd[j]!]! } : { type: "edge", id: b.edgeIds[j]! };
      }
    }
  }

  // The winning pair, when it is interior to both edges, is solved once more in exact arithmetic: the solve in doubles
  // loses accuracy in proportion to 1 / sin of the angle between the edges.
  if (kind === "edge-edge" && bestEdgePair) {
    const [i, j] = bestEdgePair;
    const p1 = a.points[a.edgeStart[i]!]!; const q1 = a.points[a.edgeEnd[i]!]!;
    const p2 = b.points[b.edgeStart[j]!]!; const q2 = b.points[b.edgeEnd[j]!]!;
    counts.exactEdgePairSolves += 1;
    const exact = exactInteriorClosest(p1, q1, p2, q2);
    if (exact) {
      bestSquared = exact.distanceSquared;
      best = Math.sqrt(bestSquared);
      pointA = [p1[0] + (q1[0] - p1[0]) * exact.s, p1[1] + (q1[1] - p1[1]) * exact.s, p1[2] + (q1[2] - p1[2]) * exact.s];
      pointB = [p2[0] + (q2[0] - p2[0]) * exact.t, p2[1] + (q2[1] - p2[1]) * exact.t, p2[2] + (q2[2] - p2[2]) * exact.t];
    }
  }

  // 3. Edge through trimmed face, both ways.
  const edgeThroughFace = (edgeBody: PreparedClearanceBody, faceBody: PreparedClearanceBody, edgeIsFirst: boolean): void => {
    for (let edgeIndex = 0; edgeIndex < edgeBody.edgeIds.length && best > 0; edgeIndex += 1) {
      const start = edgeBody.points[edgeBody.edgeStart[edgeIndex]!]!;
      const end = edgeBody.points[edgeBody.edgeEnd[edgeIndex]!]!;
      for (const face of faceBody.faces) {
        let apart = false;
        for (let axis = 0; axis < 3; axis += 1) {
          if (edgeBody.edgeMin[edgeIndex * 3 + axis]! > face.max[axis]! || edgeBody.edgeMax[edgeIndex * 3 + axis]! < face.min[axis]!) { apart = true; break; }
        }
        if (apart) continue;
        const startHeight = dot(subtract(start, face.origin), face.normal);
        const endHeight = dot(subtract(end, face.origin), face.normal);
        if (!(startHeight * endHeight < 0)) continue;
        counts.edgeFaceTests += 1;
        const parameter = startHeight / (startHeight - endHeight);
        const hit: Vector3 = [start[0] + (end[0] - start[0]) * parameter, start[1] + (end[1] - start[1]) * parameter, start[2] + (end[2] - start[2]) * parameter];
        const offset = subtract(hit, face.origin);
        if (!insideFace(face, dot(offset, face.u), dot(offset, face.v))) continue;
        best = 0; bestSquared = 0; pointA = hit; pointB = hit;
        if (edgeIsFirst) { kind = "edge-through-face"; featureA = { type: "edge", id: edgeBody.edgeIds[edgeIndex]! }; featureB = { type: "face", id: face.id }; }
        else { kind = "face-through-edge"; featureB = { type: "edge", id: edgeBody.edgeIds[edgeIndex]! }; featureA = { type: "face", id: face.id }; }
        return;
      }
    }
  };
  edgeThroughFace(a, b, true);
  edgeThroughFace(b, a, false);

  if (!Number.isFinite(best)) throw new UnsupportedClearanceBody("no-closest-pair", "no closest feature pair was found");

  let relation: ClearanceRelation = "surfaces-in-contact";
  if (best > CONTACT_TOLERANCE_MM) {
    relation = "apart";
    if (a.componentVertices.some((vertex) => insideSolid(b, a.points[vertex]!, counts))) relation = "first-inside-second";
    else if (b.componentVertices.some((vertex) => insideSolid(a, b.points[vertex]!, counts))) relation = "second-inside-first";
  }
  return {
    surfaceDistanceMm: best,
    closestPointsMm: { first: [...pointA] as Vector3, second: [...pointB] as Vector3 },
    closestFeatures: { first: featureA, second: featureB },
    relation,
    closestPairKind: kind,
    counts,
  };
}

/** Even-odd test of a point of the face plane against the face boundary (outer loop and holes). */
function insideFace(face: PreparedFace, x: number, y: number): boolean {
  const segments = face.segments;
  let inside = false;
  for (let index = 0; index < segments.length; index += 4) {
    const ay = segments[index + 1]!;
    const by = segments[index + 3]!;
    if ((ay > y) === (by > y)) continue;
    const ax = segments[index]!;
    const bx = segments[index + 2]!;
    if (x < ax + (bx - ax) * ((y - ay) / (by - ay))) inside = !inside;
  }
  return inside;
}

function faceBoundaryDistance(face: PreparedFace, x: number, y: number): number {
  const segments = face.segments;
  let nearest = Infinity;
  for (let index = 0; index < segments.length; index += 4) {
    const ax = segments[index]!;
    const ay = segments[index + 1]!;
    const dx = segments[index + 2]! - ax;
    const dy = segments[index + 3]! - ay;
    const parameter = Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
    nearest = Math.min(nearest, Math.hypot(x - ax - dx * parameter, y - ay - dy * parameter));
  }
  return nearest;
}

// Fixed ray directions with no special relation to the axes.
const RAY_DIRECTIONS: Vector3[] = (() => {
  const directions: Vector3[] = [];
  let seed = 0x9e3779b9;
  const next = (): number => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  while (directions.length < 48) {
    const candidate: Vector3 = [next() * 2 - 1, next() * 2 - 1, next() * 2 - 1];
    const length = Math.hypot(...candidate);
    if (length < 0.3 || length > 1 || candidate.some((value) => Math.abs(value) < 0.05 * length)) continue;
    directions.push(scale(candidate, 1 / length));
  }
  return directions;
})();

/**
 * Whether a point that is not on the boundary lies in the material of the body: the parity of the boundary crossings
 * of a ray. A ray that passes too close to a face boundary or runs along a face decides nothing and another is taken.
 * Three rays that decide must agree.
 */
function insideSolid(body: PreparedClearanceBody, point: Vector3, counts: PolyhedronClearance["counts"]): boolean {
  if (boxPointDistanceSquared(body.min, body.max, point) > 0) return false;
  const size = Math.max(1e-9, Math.hypot(...subtract(body.max, body.min)));
  let votes = 0;
  let verdict: boolean | undefined;
  for (const direction of RAY_DIRECTIONS) {
    counts.rays += 1;
    let crossings = 0;
    let decided = true;
    for (const face of body.faces) {
      const along = dot(face.normal, direction);
      const height = dot(subtract(point, face.origin), face.normal);
      // The point is inside the bounding box, so a hit lies within one box diagonal: a ray this close to parallel
      // reaches the plane only from a height below 1e-7 of the size.
      if (Math.abs(along) < 1e-7) {
        if (Math.abs(height) < 1e-6 * size) { decided = false; break; }
        continue;
      }
      const travel = -height / along;
      if (travel <= 0) continue;
      const hit = subtract(add(point, scale(direction, travel)), face.origin);
      const x = dot(hit, face.u);
      const y = dot(hit, face.v);
      if (faceBoundaryDistance(face, x, y) < 1e-9 * size) { decided = false; break; }
      if (insideFace(face, x, y)) crossings += 1;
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

export interface SegmentClosest { distanceSquared: number; first: Vector3; second: Vector3; s: number; t: number }

/**
 * Closest points of two segments. The minimum lies at an end of one segment or where both parameters are interior.
 * The four end cases are point-to-segment projections. The interior case is the common perpendicular of the two
 * lines; for nearly parallel lines it is solved in exact integer arithmetic when it could beat limitSquared.
 */
export function closestSegmentPoints(p1: Vector3, q1: Vector3, p2: Vector3, q2: Vector3, limitSquared: number, counts: { exactEdgePairSolves: number }): SegmentClosest {
  const d1 = subtract(q1, p1);
  const d2 = subtract(q2, p2);
  const r = subtract(p1, p2);
  const a = dot(d1, d1);
  const e = dot(d2, d2);
  const b = dot(d1, d2);
  const c = dot(d1, r);
  const f = dot(d2, r);
  let best: SegmentClosest = { distanceSquared: Infinity, first: p1, second: p2, s: 0, t: 0 };
  const consider = (s: number, t: number): void => {
    const first: Vector3 = s === 0 ? p1 : s === 1 ? q1 : [p1[0] + d1[0] * s, p1[1] + d1[1] * s, p1[2] + d1[2] * s];
    const second: Vector3 = t === 0 ? p2 : t === 1 ? q2 : [p2[0] + d2[0] * t, p2[1] + d2[1] * t, p2[2] + d2[2] * t];
    const x = first[0] - second[0];
    const y = first[1] - second[1];
    const z = first[2] - second[2];
    const distanceSquared = x * x + y * y + z * z;
    if (distanceSquared < best.distanceSquared) best = { distanceSquared, first, second, s, t };
  };
  consider(0, clamp01(f / e));
  consider(1, clamp01((b + f) / e));
  consider(clamp01(-c / a), 0);
  consider(clamp01((b - c) / a), 1);
  const determinant = a * e - b * b;
  if (determinant > NEAR_PARALLEL * a * e) {
    const s = (b * f - c * e) / determinant;
    const t = (a * f - b * c) / determinant;
    if (s > 0 && s < 1 && t > 0 && t < 1) consider(s, t);
    return best;
  }
  // Nearly parallel. The interior minimum is below the best end case by at most 4 det / (a + e) in squared distance
  // (the smaller eigenvalue of the quadratic times the squared size of the parameter square).
  const determinantBound = Math.max(determinant, 0) + 1e-12 * a * e;
  if (best.distanceSquared - 4 * determinantBound / (a + e) >= limitSquared) return best;
  counts.exactEdgePairSolves += 1;
  const exact = exactInteriorClosest(p1, q1, p2, q2);
  if (exact) {
    const first: Vector3 = [p1[0] + d1[0] * exact.s, p1[1] + d1[1] * exact.s, p1[2] + d1[2] * exact.s];
    const second: Vector3 = [p2[0] + d2[0] * exact.t, p2[1] + d2[1] * exact.t, p2[2] + d2[2] * exact.t];
    if (exact.distanceSquared < best.distanceSquared) best = { distanceSquared: exact.distanceSquared, first, second, s: exact.s, t: exact.t };
  }
  return best;
}

/** The interior closest pair of two segments in exact arithmetic on the doubles, or null when it does not exist. */
export function exactInteriorClosest(p1: Vector3, q1: Vector3, p2: Vector3, q2: Vector3): { s: number; t: number; distanceSquared: number } | null {
  const { integers, exponent } = toCommonIntegers([...p1, ...q1, ...p2, ...q2]);
  const at = (index: number): bigint => integers[index]!;
  const d1 = [at(3) - at(0), at(4) - at(1), at(5) - at(2)];
  const d2 = [at(9) - at(6), at(10) - at(7), at(11) - at(8)];
  const r = [at(0) - at(6), at(1) - at(7), at(2) - at(8)];
  const dotBig = (x: bigint[], y: bigint[]): bigint => x[0]! * y[0]! + x[1]! * y[1]! + x[2]! * y[2]!;
  const a = dotBig(d1, d1);
  const e = dotBig(d2, d2);
  const b = dotBig(d1, d2);
  const c = dotBig(d1, r);
  const f = dotBig(d2, r);
  const determinant = a * e - b * b;
  if (determinant <= 0n) return null;
  const sNumerator = b * f - c * e;
  const tNumerator = a * f - b * c;
  if (sNumerator <= 0n || sNumerator >= determinant || tNumerator <= 0n || tNumerator >= determinant) return null;
  const w = [0, 1, 2].map((axis) => r[axis]! * determinant + sNumerator * d1[axis]! - tNumerator * d2[axis]!);
  // Squared distance = |w|^2 / det^2 in units of 2^(2 exponent).
  const scaleBits = BigInt(-2 * exponent);
  const numerator = dotBig(w, w);
  const denominator = determinant * determinant;
  const distanceSquared = scaleBits >= 0n ? ratioToNumber(numerator, denominator << scaleBits) : ratioToNumber(numerator << -scaleBits, denominator);
  return { s: ratioToNumber(sNumerator, determinant), t: ratioToNumber(tNumerator, determinant), distanceSquared };
}

const FLOAT_VIEW = new DataView(new ArrayBuffer(8));

/** The doubles as integers times one common power of two: value = integer * 2^exponent, exactly. */
function toCommonIntegers(values: number[]): { integers: bigint[]; exponent: number } {
  const parts = values.map((value) => {
    FLOAT_VIEW.setFloat64(0, value);
    const high = FLOAT_VIEW.getUint32(0);
    const low = FLOAT_VIEW.getUint32(4);
    const biased = (high >>> 20) & 0x7ff;
    let mantissa = (BigInt(high & 0xfffff) << 32n) | BigInt(low);
    if (biased !== 0) mantissa |= 1n << 52n;
    return { mantissa: high >>> 31 ? -mantissa : mantissa, exponent: (biased === 0 ? 1 : biased) - 1075 };
  });
  const exponent = Math.min(...parts.filter((part) => part.mantissa !== 0n).map((part) => part.exponent), 0);
  return { integers: parts.map((part) => (part.mantissa === 0n ? 0n : part.mantissa << BigInt(part.exponent - exponent))), exponent };
}

/** numerator / denominator as the nearest double or its neighbour; numerator >= 0, denominator > 0. */
function ratioToNumber(numerator: bigint, denominator: bigint): number {
  if (numerator === 0n) return 0;
  const shift = 80 - (numerator.toString(2).length - denominator.toString(2).length);
  const quotient = shift >= 0 ? (numerator << BigInt(shift)) / denominator : numerator / (denominator << BigInt(-shift));
  let value = Number(quotient);
  let remaining = -shift;
  while (remaining !== 0) {
    const step = Math.max(-1000, Math.min(1000, remaining));
    value *= 2 ** step;
    remaining -= step;
  }
  return value;
}

/**
 * A unit normal of a planar face from two of its edges: the longest one and the one most across it. Each edge vector
 * is the difference of two neighbouring vertices, so a long thin face keeps its short direction to full precision
 * (two far corners of such a face are nearly in line and their cross product loses it). Null when all edges are parallel.
 */
function fitNormal(edgeVectors: Vector3[]): Vector3 | null {
  let longest: Vector3 | null = null;
  let longestLength = 0;
  for (const vector of edgeVectors) {
    const length = Math.hypot(...vector);
    if (length > longestLength) { longestLength = length; longest = vector; }
  }
  if (!longest) return null;
  const along = scale(longest, 1 / longestLength);
  let normal: Vector3 | null = null;
  let widest = 0;
  for (const vector of edgeVectors) {
    const candidate = cross(along, scale(vector, 1 / Math.hypot(...vector)));
    const sine = Math.hypot(...candidate);
    if (sine > widest) { widest = sine; normal = candidate; }
  }
  return normal && widest > 1e-9 ? scale(normal, 1 / widest) : null;
}

function boxPointDistanceSquared(min: Vector3, max: Vector3, point: Vector3): number {
  let total = 0;
  for (let axis = 0; axis < 3; axis += 1) {
    const gap = Math.max(min[axis]! - point[axis]!, point[axis]! - max[axis]!, 0);
    total += gap * gap;
  }
  return total;
}

function clamp01(value: number): number { return value > 0 ? (value < 1 ? value : 1) : 0; }
function add(a: Vector3, b: Vector3): Vector3 { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
function subtract(a: Vector3, b: Vector3): Vector3 { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
function scale(a: readonly number[], factor: number): Vector3 { return [a[0]! * factor, a[1]! * factor, a[2]! * factor]; }
function dot(a: Vector3, b: Vector3): number { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function cross(a: Vector3, b: Vector3): Vector3 { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
function distance(a: Vector3, b: Vector3): number { return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]); }
