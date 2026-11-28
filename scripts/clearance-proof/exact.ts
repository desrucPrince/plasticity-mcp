// Exact reference for the body-clearance proof. Integer coordinates, BigInt arithmetic, no rounding anywhere.
// It shares no code with src/plasticity/body-clearance.ts and uses a different method: bodies are unions of convex
// pieces; two bodies overlap when two pieces have a separating-axis-free pair, and their distance is the minimum
// over piece pairs of the exact distance of two convex polytopes.

export type IVec = [bigint, bigint, bigint];
/** A convex polytope: faces are ordered vertex loops. */
export interface ConvexPiece { vertices: IVec[]; edges: Array<[number, number]>; faces: number[][] }
/** n / d with d > 0. */
export interface Fraction { n: bigint; d: bigint }

export const isub = (a: IVec, b: IVec): IVec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const iadd = (a: IVec, b: IVec): IVec => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const iscale = (a: IVec, k: bigint): IVec => [a[0] * k, a[1] * k, a[2] * k];
export const idot = (a: IVec, b: IVec): bigint => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const icross = (a: IVec, b: IVec): IVec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const isZero = (a: IVec): boolean => a[0] === 0n && a[1] === 0n && a[2] === 0n;
export const fractionLess = (a: Fraction, b: Fraction): boolean => a.n * b.d < b.n * a.d;
export const fractionEqual = (a: Fraction, b: Fraction): boolean => a.n * b.d === b.n * a.d;
export const gcd = (a: bigint, b: bigint): bigint => { a = a < 0n ? -a : a; b = b < 0n ? -b : b; while (b) [a, b] = [b, a % b]; return a; };
export const lcm = (a: bigint, b: bigint): bigint => (a / gcd(a, b)) * b;

/** n / d as a double, correctly rounded to within one unit in the last place. n >= 0, d > 0. */
export function fractionToNumber(value: Fraction): number {
  if (value.n === 0n) return 0;
  const negative = value.n < 0n;
  const n = negative ? -value.n : value.n;
  const shift = 120 - (n.toString(2).length - value.d.toString(2).length);
  const quotient = shift >= 0 ? (n << BigInt(shift)) / value.d : n / (value.d << BigInt(-shift));
  // quotient has about 120 bits; Number() rounds it once.
  let result = Number(quotient);
  let remaining = -shift;
  while (remaining !== 0) {
    const step = Math.max(-900, Math.min(900, remaining));
    result *= 2 ** step;
    remaining -= step;
  }
  return negative ? -result : result;
}

/** A normal of the face from the first corner that is not collinear. */
export function faceNormal(piece: ConvexPiece, face: number[]): IVec {
  const origin = piece.vertices[face[0]!]!;
  for (let index = 1; index + 1 < face.length; index += 1) {
    const normal = icross(isub(piece.vertices[face[index]!]!, origin), isub(piece.vertices[face[index + 1]!]!, origin));
    if (!isZero(normal)) return normal;
  }
  throw new Error("Reference piece has a face without area");
}

/** Whether the interiors of two convex polytopes share a point: no axis separates them, not even weakly. */
export function interiorsOverlap(p: ConvexPiece, q: ConvexPiece): boolean {
  const axes: IVec[] = [];
  for (const face of p.faces) axes.push(faceNormal(p, face));
  for (const face of q.faces) axes.push(faceNormal(q, face));
  const directions = (piece: ConvexPiece): IVec[] => {
    const unique: IVec[] = [];
    for (const [a, b] of piece.edges) {
      const direction = isub(piece.vertices[b]!, piece.vertices[a]!);
      if (!unique.some((other) => isZero(icross(other, direction)))) unique.push(direction);
    }
    return unique;
  };
  const qDirections = directions(q);
  for (const first of directions(p)) for (const second of qDirections) {
    const axis = icross(first, second);
    if (!isZero(axis)) axes.push(axis);
  }
  for (const axis of axes) {
    let pMin: bigint | undefined; let pMax: bigint | undefined; let qMin: bigint | undefined; let qMax: bigint | undefined;
    for (const vertex of p.vertices) { const value = idot(axis, vertex); if (pMin === undefined || value < pMin) pMin = value; if (pMax === undefined || value > pMax) pMax = value; }
    for (const vertex of q.vertices) { const value = idot(axis, vertex); if (qMin === undefined || value < qMin) qMin = value; if (qMax === undefined || value > qMax) qMax = value; }
    if (pMax! <= qMin! || qMax! <= pMin!) return false;
  }
  return true;
}

function pointSegmentSquared(point: IVec, a: IVec, b: IVec): Fraction {
  const direction = isub(b, a);
  const offset = isub(point, a);
  const along = idot(offset, direction);
  const length = idot(direction, direction);
  if (along <= 0n) return { n: idot(offset, offset), d: 1n };
  if (along >= length) { const end = isub(point, b); return { n: idot(end, end), d: 1n }; }
  const foot = isub(iscale(offset, length), iscale(direction, along));
  return { n: idot(foot, foot), d: length * length };
}

function segmentSegmentSquared(p1: IVec, q1: IVec, p2: IVec, q2: IVec): Fraction {
  let best = pointSegmentSquared(p1, p2, q2);
  for (const candidate of [pointSegmentSquared(q1, p2, q2), pointSegmentSquared(p2, p1, q1), pointSegmentSquared(q2, p1, q1)]) {
    if (fractionLess(candidate, best)) best = candidate;
  }
  const d1 = isub(q1, p1);
  const d2 = isub(q2, p2);
  const r = isub(p1, p2);
  const a = idot(d1, d1); const e = idot(d2, d2); const b = idot(d1, d2); const c = idot(d1, r); const f = idot(d2, r);
  const determinant = a * e - b * b;
  if (determinant > 0n) {
    const s = b * f - c * e;
    const t = a * f - b * c;
    if (s >= 0n && s <= determinant && t >= 0n && t <= determinant) {
      const w = isub(iadd(iscale(r, determinant), iscale(d1, s)), iscale(d2, t));
      const candidate = { n: idot(w, w), d: determinant * determinant };
      if (fractionLess(candidate, best)) best = candidate;
    }
  }
  return best;
}

/** Squared distance from a vertex to a convex face along the face normal, or null when its foot is outside. */
function vertexFaceSquared(vertex: IVec, piece: ConvexPiece, face: number[]): Fraction | null {
  const normal = faceNormal(piece, face);
  let sign = 0;
  for (let index = 0; index < face.length; index += 1) {
    const a = piece.vertices[face[index]!]!;
    const b = piece.vertices[face[(index + 1) % face.length]!]!;
    const side = idot(normal, icross(isub(b, a), isub(vertex, a)));
    if (side === 0n) continue;
    const current = side > 0n ? 1 : -1;
    if (sign !== 0 && current !== sign) return null;
    sign = current;
  }
  const height = idot(normal, isub(vertex, piece.vertices[face[0]!]!));
  return { n: height * height, d: idot(normal, normal) };
}

/** Squared distance between the boundaries of two convex polytopes whose interiors do not overlap. */
export function convexDistanceSquared(p: ConvexPiece, q: ConvexPiece): Fraction {
  let best: Fraction | undefined;
  const take = (candidate: Fraction | null): void => { if (candidate && (!best || fractionLess(candidate, best))) best = candidate; };
  for (const vertex of p.vertices) for (const face of q.faces) take(vertexFaceSquared(vertex, q, face));
  for (const vertex of q.vertices) for (const face of p.faces) take(vertexFaceSquared(vertex, p, face));
  for (const [a, b] of p.edges) for (const [c, d] of q.edges) take(segmentSegmentSquared(p.vertices[a]!, p.vertices[b]!, q.vertices[c]!, q.vertices[d]!));
  return best!;
}

export interface UnionTruth { overlap: boolean; distanceSquared: Fraction; piecePairsExamined: number }

/** The truth for two unions of convex pieces: whether their interiors overlap, and the exact squared distance of the two solids. */
export function unionTruth(first: ConvexPiece[], second: ConvexPiece[]): UnionTruth {
  const ball = (piece: ConvexPiece): { center: number[]; radius: number } => {
    const points = piece.vertices.map((vertex) => vertex.map(Number));
    const center = [0, 1, 2].map((axis) => points.reduce((sum, point) => sum + point[axis]!, 0) / points.length);
    return { center, radius: Math.max(...points.map((point) => Math.hypot(point[0]! - center[0]!, point[1]! - center[1]!, point[2]! - center[2]!))) };
  };
  const firstBalls = first.map(ball);
  const secondBalls = second.map(ball);
  const pairs: Array<{ i: number; j: number; lower: number; slack: number }> = [];
  first.forEach((_, i) => second.forEach((__, j) => {
    const a = firstBalls[i]!; const b = secondBalls[j]!;
    const centers = Math.hypot(a.center[0]! - b.center[0]!, a.center[1]! - b.center[1]!, a.center[2]! - b.center[2]!);
    // The ball bound is in doubles; slack covers its rounding with a wide margin.
    pairs.push({ i, j, lower: centers - a.radius - b.radius, slack: 1e-6 * (centers + a.radius + b.radius) + 1e-9 });
  }));
  pairs.sort((x, y) => x.lower - y.lower);
  let overlap = false;
  let best: Fraction | undefined;
  let examined = 0;
  for (const pair of pairs) {
    const lower = pair.lower - pair.slack;
    if (best && lower > 0 && lower * lower > fractionToNumber(best) * (1 + 1e-6)) continue;
    examined += 1;
    if (lower <= 0 && interiorsOverlap(first[pair.i]!, second[pair.j]!)) { overlap = true; best = { n: 0n, d: 1n }; break; }
    const candidate = convexDistanceSquared(first[pair.i]!, second[pair.j]!);
    if (!best || fractionLess(candidate, best)) best = candidate;
  }
  return { overlap, distanceSquared: best!, piecePairsExamined: examined };
}
