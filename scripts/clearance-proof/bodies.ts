// Bodies for the body-clearance proof, in exact integer coordinates. Each body carries two descriptions:
//   - its boundary (vertices, edges, faces as edge sets), which is what the tool is given, rounded to doubles;
//   - its convex pieces, which is what the exact reference is given.
// A placement is an exact rigid motion: a rotation from an integer quaternion (its matrix is rational) and a
// rational translation.

import type { ClearanceBodyInput, Vector3 } from "../../src/plasticity/body-clearance.ts";
import { type ConvexPiece, type IVec, fractionToNumber, icross, idot, isZero, isub, lcm } from "./exact.ts";

export interface LocalBody {
  vertices: IVec[];
  edges: Array<[number, number]>;
  faces: Array<{ edges: number[]; normal: IVec }>;
  pieces: ConvexPiece[];
}

/** world = R(q) local / unitDen + t / tDen, in millimetres. */
export interface Placement { q: [bigint, bigint, bigint, bigint]; unitDen: bigint; t: IVec; tDen: bigint }

export const IDENTITY: Placement = { q: [1n, 0n, 0n, 0n], unitDen: 1n, t: [0n, 0n, 0n], tDen: 1n };

export function rotationMatrix(q: Placement["q"]): { m: IVec[]; n: bigint } {
  const [w, x, y, z] = q;
  const n = w * w + x * x + y * y + z * z;
  if (n === 0n) throw new Error("Zero quaternion");
  return {
    n,
    m: [
      [w * w + x * x - y * y - z * z, 2n * (x * y - w * z), 2n * (x * z + w * y)],
      [2n * (x * y + w * z), w * w - x * x + y * y - z * z, 2n * (y * z - w * x)],
      [2n * (x * z - w * y), 2n * (y * z + w * x), w * w - x * x - y * y + z * z],
    ],
  };
}

export function rotate(m: IVec[], p: IVec): IVec { return [idot(m[0]!, p), idot(m[1]!, p), idot(m[2]!, p)]; }

/** The smallest scale at which both placements give integer world coordinates: world_mm = integer / scale. */
export function commonScale(...placements: Placement[]): bigint {
  let scale = 1n;
  for (const placement of placements) scale = lcm(lcm(scale, rotationMatrix(placement.q).n * placement.unitDen), placement.tDen);
  return scale;
}

export function placePoint(p: IVec, placement: Placement, scale: bigint): IVec {
  const { m, n } = rotationMatrix(placement.q);
  const rotated = rotate(m, p);
  const k = scale / (n * placement.unitDen);
  const s = scale / placement.tDen;
  return [rotated[0] * k + placement.t[0] * s, rotated[1] * k + placement.t[1] * s, rotated[2] * k + placement.t[2] * s];
}

export function placePieces(body: LocalBody, placement: Placement, scale: bigint): ConvexPiece[] {
  return body.pieces.map((piece) => ({ ...piece, vertices: piece.vertices.map((vertex) => placePoint(vertex, placement, scale)) }));
}

/** The boundary as the tool sees it: doubles in millimetres, each the nearest double of the exact coordinate. */
export function toToolInput(body: LocalBody, placement: Placement, options: { normals: boolean; idPrefix?: string } = { normals: true }): ClearanceBodyInput {
  const scale = commonScale(placement);
  const { m } = rotationMatrix(placement.q);
  const prefix = options.idPrefix ?? "";
  return {
    vertices: body.vertices.map((vertex, index) => {
      const world = placePoint(vertex, placement, scale);
      return { id: index + 1, positionMm: world.map((value) => fractionToNumber({ n: value, d: scale })) as Vector3 };
    }),
    edges: body.edges.map(([start, end], index) => ({ id: `${prefix}e${index + 1}`, start, end })),
    faces: body.faces.map((face, index) => {
      if (!options.normals) return { id: `${prefix}f${index + 1}`, edges: face.edges };
      const world = rotate(m, face.normal).map(Number);
      const length = Math.hypot(...world);
      return { id: `${prefix}f${index + 1}`, edges: face.edges, normal: world.map((value) => value / length) as Vector3 };
    }),
  };
}

/** A body from faces given as vertex loops (the first loop of a face is its outline, the others are holes). */
export function fromLoops(vertices: IVec[], faceLoops: number[][][], pieces: ConvexPiece[]): LocalBody {
  const edgeIndex = new Map<string, number>();
  const edges: Array<[number, number]> = [];
  const edgeOf = (a: number, b: number): number => {
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    let index = edgeIndex.get(key);
    if (index === undefined) { index = edges.length; edges.push([a, b]); edgeIndex.set(key, index); }
    return index;
  };
  const faces = faceLoops.map((loops) => {
    const faceEdges: number[] = [];
    for (const loop of loops) loop.forEach((vertex, index) => faceEdges.push(edgeOf(vertex, loop[(index + 1) % loop.length]!)));
    const outline = loops[0]!;
    let normal: IVec = [0n, 0n, 0n];
    for (let index = 1; index + 1 < outline.length; index += 1) {
      const part = icross(isub(vertices[outline[index]!]!, vertices[outline[0]!]!), isub(vertices[outline[index + 1]!]!, vertices[outline[0]!]!));
      normal = [normal[0] + part[0], normal[1] + part[1], normal[2] + part[2]];
    }
    if (isZero(normal)) throw new Error("Generated face has no area");
    return { edges: faceEdges, normal };
  });
  return { vertices, edges, faces, pieces };
}

export function convexPiece(vertices: IVec[], loops: number[][]): ConvexPiece {
  const seen = new Set<string>();
  const edges: Array<[number, number]> = [];
  for (const loop of loops) loop.forEach((a, index) => {
    const b = loop[(index + 1) % loop.length]!;
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    if (!seen.has(key)) { seen.add(key); edges.push([a, b]); }
  });
  return { vertices, edges, faces: loops };
}

const BOX_LOOPS = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];

export function boxPiece(min: IVec, max: IVec): ConvexPiece {
  const [x0, y0, z0] = min; const [x1, y1, z1] = max;
  if (!(x0 < x1 && y0 < y1 && z0 < z1)) throw new Error("Box needs positive size");
  return convexPiece([[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], BOX_LOOPS);
}

export function convexBody(piece: ConvexPiece): LocalBody {
  return fromLoops(piece.vertices, piece.faces.map((loop) => [loop]), [piece]);
}

export function box(min: IVec, max: IVec): LocalBody { return convexBody(boxPiece(min, max)); }

/** The convex hull of points in general position (no four coplanar): every face is a triangle. Null when not in general position. */
export function simplicialHull(points: IVec[]): LocalBody | null {
  const count = points.length;
  for (let a = 0; a < count; a += 1) for (let b = a + 1; b < count; b += 1) for (let c = b + 1; c < count; c += 1) {
    const normal = icross(isub(points[b]!, points[a]!), isub(points[c]!, points[a]!));
    if (isZero(normal)) return null;
    for (let d = c + 1; d < count; d += 1) if (idot(normal, isub(points[d]!, points[a]!)) === 0n) return null;
  }
  const loops: number[][] = [];
  for (let a = 0; a < count; a += 1) for (let b = a + 1; b < count; b += 1) for (let c = b + 1; c < count; c += 1) {
    const normal = icross(isub(points[b]!, points[a]!), isub(points[c]!, points[a]!));
    let positive = 0; let negative = 0;
    for (let d = 0; d < count; d += 1) {
      if (d === a || d === b || d === c) continue;
      if (idot(normal, isub(points[d]!, points[a]!)) > 0n) positive += 1; else negative += 1;
    }
    if (positive === 0) loops.push([a, b, c]); else if (negative === 0) loops.push([a, c, b]);
  }
  const used = [...new Set(loops.flat())].sort((x, y) => x - y);
  const remap = new Map(used.map((old, index) => [old, index]));
  return convexBody(convexPiece(used.map((index) => points[index]!), loops.map((loop) => loop.map((index) => remap.get(index)!))));
}

/**
 * A prism over a polygon that is star-shaped about the origin, optionally with a hole that is star-shaped about the
 * origin too and has one vertex per outline vertex. Without a hole the pieces are the fan triangles; with a hole they
 * are the two triangles of each ring quad.
 */
export function starPrism(outline: Array<[bigint, bigint]>, z0: bigint, z1: bigint, hole?: Array<[bigint, bigint]>): LocalBody {
  const n = outline.length;
  if (hole && hole.length !== n) throw new Error("Hole needs one vertex per outline vertex");
  const vertices: IVec[] = [];
  for (const [x, y] of outline) vertices.push([x, y, z0]);
  for (const [x, y] of outline) vertices.push([x, y, z1]);
  if (hole) { for (const [x, y] of hole) vertices.push([x, y, z0]); for (const [x, y] of hole) vertices.push([x, y, z1]); }
  const ring = (offset: number): number[] => Array.from({ length: n }, (_, index) => offset + index);
  const faces: number[][][] = [];
  faces.push(hole ? [ring(0), ring(2 * n)] : [ring(0)]);
  faces.push(hole ? [ring(n), ring(3 * n)] : [ring(n)]);
  for (let index = 0; index < n; index += 1) {
    const next = (index + 1) % n;
    faces.push([[index, next, n + next, n + index]]);
    if (hole) faces.push([[2 * n + index, 2 * n + next, 3 * n + next, 3 * n + index]]);
  }
  const pieces: ConvexPiece[] = [];
  const triangle = (a: [bigint, bigint], b: [bigint, bigint], c: [bigint, bigint]): void => {
    const area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    if (area === 0n) return;
    const [p, q, r] = area > 0n ? [a, b, c] : [a, c, b];
    pieces.push(convexPiece(
      [[p[0], p[1], z0], [q[0], q[1], z0], [r[0], r[1], z0], [p[0], p[1], z1], [q[0], q[1], z1], [r[0], r[1], z1]],
      [[0, 2, 1], [3, 4, 5], [0, 1, 4, 3], [1, 2, 5, 4], [2, 0, 3, 5]],
    ));
  };
  for (let index = 0; index < n; index += 1) {
    const next = (index + 1) % n;
    if (hole) { triangle(outline[index]!, outline[next]!, hole[next]!); triangle(outline[index]!, hole[next]!, hole[index]!); }
    else triangle([0n, 0n], outline[index]!, outline[next]!);
  }
  return fromLoops(vertices, faces, pieces);
}

/**
 * A union of grid cells. xs, ys, zs are the grid planes (increasing); filled(i, j, k) says whether a cell is material.
 * Faces are the connected coplanar patches of the boundary with the same outward direction; a patch can have holes.
 * With mergeCollinear, a vertex where two collinear edges meet and nothing else is removed, as a CAD kernel does.
 */
export function polycube(xs: bigint[], ys: bigint[], zs: bigint[], filled: (i: number, j: number, k: number) => boolean, mergeCollinear: boolean): LocalBody {
  const grid = [xs, ys, zs];
  const cells = [xs.length - 1, ys.length - 1, zs.length - 1];
  const isFilled = (index: number[]): boolean => index.every((value, axis) => value >= 0 && value < cells[axis]!) && filled(index[0]!, index[1]!, index[2]!);
  const vertexIndex = new Map<string, number>();
  const vertices: IVec[] = [];
  const vertexOf = (index: number[]): number => {
    const key = index.join(",");
    let found = vertexIndex.get(key);
    if (found === undefined) { found = vertices.length; vertices.push([xs[index[0]!]!, ys[index[1]!]!, zs[index[2]!]!]); vertexIndex.set(key, found); }
    return found;
  };
  const edgeIndex = new Map<string, number>();
  const edges: Array<[number, number]> = [];
  const edgeOf = (a: number, b: number): number => {
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    let found = edgeIndex.get(key);
    if (found === undefined) { found = edges.length; edges.push([a, b]); edgeIndex.set(key, found); }
    return found;
  };
  const faces: LocalBody["faces"] = [];
  for (let axis = 0; axis < 3; axis += 1) {
    const ua = (axis + 1) % 3;
    const va = (axis + 2) % 3;
    for (let plane = 0; plane <= cells[axis]!; plane += 1) for (const direction of [1, -1]) {
      // A boundary square at (u, v) of this plane faces +axis when the cell below is material and the one above is not.
      const present = (u: number, v: number): boolean => {
        if (u < 0 || v < 0 || u >= cells[ua]! || v >= cells[va]!) return false;
        const below = [0, 0, 0]; const above = [0, 0, 0];
        below[axis] = plane - 1; above[axis] = plane; below[ua] = above[ua] = u; below[va] = above[va] = v;
        return direction === 1 ? isFilled(below) && !isFilled(above) : !isFilled(below) && isFilled(above);
      };
      const label = new Map<string, number>();
      for (let u = 0; u < cells[ua]!; u += 1) for (let v = 0; v < cells[va]!; v += 1) {
        if (!present(u, v) || label.has(`${u},${v}`)) continue;
        const patch = faces.length;
        const faceEdges = new Set<number>();
        const stack = [[u, v]];
        label.set(`${u},${v}`, patch);
        while (stack.length > 0) {
          const [cu, cv] = stack.pop()!;
          const corner = (du: number, dv: number): number => { const index = [0, 0, 0]; index[axis] = plane; index[ua] = cu! + du; index[va] = cv! + dv; return vertexOf(index); };
          const sides: Array<[number, number, number, number, number, number]> = [[-1, 0, 0, 0, 0, 1], [1, 0, 1, 0, 1, 1], [0, -1, 0, 0, 1, 0], [0, 1, 0, 1, 1, 1]];
          for (const [nu, nv, a0, a1, b0, b1] of sides) {
            if (present(cu! + nu, cv! + nv)) {
              const key = `${cu! + nu},${cv! + nv}`;
              if (!label.has(key)) { label.set(key, patch); stack.push([cu! + nu, cv! + nv]); }
            } else faceEdges.add(edgeOf(corner(a0, a1), corner(b0, b1)));
          }
        }
        const normal: IVec = [0n, 0n, 0n];
        normal[axis] = BigInt(direction);
        faces.push({ edges: [...faceEdges], normal });
      }
    }
  }
  const pieces: ConvexPiece[] = [];
  const taken = new Set<string>();
  const free = (i: number, j: number, k: number): boolean => isFilled([i, j, k]) && !taken.has(`${i},${j},${k}`);
  for (let i = 0; i < cells[0]!; i += 1) for (let j = 0; j < cells[1]!; j += 1) for (let k = 0; k < cells[2]!; k += 1) {
    if (!free(i, j, k)) continue;
    let i1 = i; while (free(i1 + 1, j, k)) i1 += 1;
    let j1 = j;
    grow: for (;;) { for (let a = i; a <= i1; a += 1) if (!free(a, j1 + 1, k)) break grow; j1 += 1; }
    let k1 = k;
    growZ: for (;;) { for (let a = i; a <= i1; a += 1) for (let b = j; b <= j1; b += 1) if (!free(a, b, k1 + 1)) break growZ; k1 += 1; }
    for (let a = i; a <= i1; a += 1) for (let b = j; b <= j1; b += 1) for (let c = k; c <= k1; c += 1) taken.add(`${a},${b},${c}`);
    pieces.push(boxPiece([grid[0]![i]!, grid[1]![j]!, grid[2]![k]!], [grid[0]![i1 + 1]!, grid[1]![j1 + 1]!, grid[2]![k1 + 1]!]));
  }
  if (pieces.length === 0) throw new Error("Empty polycube");
  const body: LocalBody = { vertices, edges, faces, pieces };
  return mergeCollinear ? mergeCollinearEdges(body) : body;
}

function mergeCollinearEdges(body: LocalBody): LocalBody {
  const edges: Array<[number, number] | null> = body.edges.map((edge) => [...edge] as [number, number]);
  const faceEdges = body.faces.map((face) => new Set(face.edges));
  const facesOfEdge = new Map<number, number[]>();
  faceEdges.forEach((set, face) => set.forEach((edge) => facesOfEdge.set(edge, [...(facesOfEdge.get(edge) ?? []), face])));
  const incident = new Map<number, Set<number>>();
  edges.forEach((edge, index) => edge!.forEach((vertex) => incident.set(vertex, (incident.get(vertex) ?? new Set()).add(index))));
  for (const [vertex, set] of incident) {
    if (set.size !== 2) continue;
    const [keep, drop] = [...set] as [number, number];
    const keepEdge = edges[keep]!; const dropEdge = edges[drop]!;
    const a = keepEdge[0] === vertex ? keepEdge[1] : keepEdge[0];
    const b = dropEdge[0] === vertex ? dropEdge[1] : dropEdge[0];
    if (a === b) continue;
    if (!isZero(icross(isub(body.vertices[a]!, body.vertices[vertex]!), isub(body.vertices[b]!, body.vertices[vertex]!)))) continue;
    edges[keep] = [a, b];
    edges[drop] = null;
    for (const face of facesOfEdge.get(drop) ?? []) faceEdges[face]!.delete(drop);
    incident.get(b)!.delete(drop);
    incident.get(b)!.add(keep);
    incident.delete(vertex);
  }
  const vertexMap = new Map<number, number>();
  const vertices: IVec[] = [];
  const edgeMap = new Map<number, number>();
  const outEdges: Array<[number, number]> = [];
  edges.forEach((edge, index) => {
    if (!edge) return;
    const mapped = edge.map((vertex) => {
      let found = vertexMap.get(vertex);
      if (found === undefined) { found = vertices.length; vertices.push(body.vertices[vertex]!); vertexMap.set(vertex, found); }
      return found;
    }) as [number, number];
    edgeMap.set(index, outEdges.length);
    outEdges.push(mapped);
  });
  return { vertices, edges: outEdges, faces: body.faces.map((face, index) => ({ normal: face.normal, edges: [...faceEdges[index]!].map((edge) => edgeMap.get(edge)!) })), pieces: body.pieces };
}

/** Deterministic random numbers (sfc32). */
export function randomSource(seed: number): { next(): number; int(min: number, max: number): number; pick<T>(items: readonly T[]): T; chance(p: number): boolean } {
  let a = 0x9e3779b9 ^ seed; let b = 0x243f6a88 + seed; let c = 0xb7e15162 ^ (seed * 2654435761); let d = 1;
  const next = (): number => {
    a |= 0; b |= 0; c |= 0; d |= 0;
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0; a = b ^ (b >>> 9); b = (c + (c << 3)) | 0; c = (c << 21) | (c >>> 11); c = (c + t) | 0;
    return (t >>> 0) / 4294967296;
  };
  for (let index = 0; index < 20; index += 1) next();
  const int = (min: number, max: number): number => min + Math.floor(next() * (max - min + 1));
  return { next, int, pick: (items) => items[int(0, items.length - 1)]!, chance: (p) => next() < p };
}
