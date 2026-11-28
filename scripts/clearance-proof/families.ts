// Families of body pairs for the body-clearance proof. Every case is made from a seed and nothing else.
// "constructed" is the truth known from how the pair was built, before any distance code runs.

import { type Fraction, type IVec, idot, lcm } from "./exact.ts";
import { type LocalBody, type Placement, IDENTITY, box, convexBody, convexPiece, polycube, randomSource, rotate, rotationMatrix, simplicialHull, starPrism } from "./bodies.ts";

export type TruthRelation = "apart" | "touching" | "overlap";

export interface ProofCase {
  family: string;
  seed: number;
  first: LocalBody;
  firstPlacement: Placement;
  second: LocalBody;
  secondPlacement: Placement;
  normals: boolean;
  /** Squared distance in mm^2 and relation from the construction. Containment adds which body is inside. */
  constructed?: { relation: TruthRelation; distanceSquared?: Fraction; inside?: "first-inside-second" | "second-inside-first" };
  note?: string;
}

type Random = ReturnType<typeof randomSource>;
const big = (value: number): bigint => BigInt(Math.round(value));

function randomQuaternion(random: Random, size: number): Placement["q"] {
  for (;;) {
    const q = [random.int(-size, size), random.int(-size, size), random.int(-size, size), random.int(-size, size)].map(BigInt) as Placement["q"];
    if (q.some((value) => value !== 0n)) return q;
  }
}

/** A random exact rigid motion. unitDen is the number of local units per millimetre. */
function randomPlacement(random: Random, unitDen: bigint, reachMm: number): Placement {
  const rotation = random.chance(0.15) ? IDENTITY.q : random.chance(0.2) ? random.pick<Placement["q"]>([[1n, 1n, 0n, 0n], [1n, 0n, 1n, 0n], [1n, 0n, 0n, 1n], [0n, 1n, 0n, 0n], [1n, 1n, 1n, 1n]]) : randomQuaternion(random, random.pick([2, 5, 12, 40]));
  const tDen = BigInt(random.pick([1, 1, 8, 10, 1000]));
  const reach = reachMm * Number(tDen);
  return { q: rotation, unitDen, t: [big(random.int(-reach, reach)), big(random.int(-reach, reach)), big(random.int(-reach, reach))], tDen };
}

/** outer after inner: world = R_o (R_i p / unitDen + t_i / tDen_i) + t_o / tDen_o. */
function compose(outer: Placement, inner: Placement): Placement {
  const [a, b, c, d] = outer.q;
  const [e, f, g, h] = inner.q;
  const q: Placement["q"] = [a * e - b * f - c * g - d * h, a * f + b * e + c * h - d * g, a * g - b * h + c * e + d * f, a * h + b * g - c * f + d * e];
  const { m, n } = rotationMatrix(outer.q);
  const rotated = rotate(m, inner.t);
  const tDen = lcm(n * inner.tDen, outer.tDen);
  const k = tDen / (n * inner.tDen);
  const s = tDen / outer.tDen;
  return { q, unitDen: inner.unitDen, t: [rotated[0] * k + outer.t[0] * s, rotated[1] * k + outer.t[1] * s, rotated[2] * k + outer.t[2] * s], tDen };
}

const UNITS = [1, 2, 10, 20, 1000] as const;

/** Two axis-aligned boxes with a chosen gap, touch or overlap on each axis, then one common rigid motion. */
function boxes(seed: number, random: Random, tiny: boolean): ProofCase {
  const unit = tiny ? 1_000_000 : random.pick(UNITS);
  const size = (): bigint => big(random.int(1, 60) * (tiny ? unit : Math.max(1, unit / random.pick([1, 2, 5]))));
  const aMin: IVec = [0n, 0n, 0n];
  const aMax: IVec = [size(), size(), size()];
  const bMin: IVec = [0n, 0n, 0n];
  const bMax: IVec = [0n, 0n, 0n];
  let squared = 0n;
  let overlapAxes = 0;
  let touchAxes = 0;
  // At least one axis is not an overlap in most cases; a full overlap is the interference case.
  const modes = [0, 1, 2].map(() => random.pick(["gap", "gap", "overlap", "overlap", "touch"] as const));
  for (let axis = 0; axis < 3; axis += 1) {
    const length = size();
    const mode = modes[axis]!;
    const side = random.chance(0.5);
    if (mode === "overlap") {
      const shift = big(random.int(-Number(length) + 1, Number(aMax[axis]!) - 1));
      bMin[axis] = shift; bMax[axis] = shift + length;
      overlapAxes += 1;
    } else {
      const gap = mode === "touch" ? 0n : tiny ? big(random.pick([1, 3, 9, 10, 11, 12, 20, 50, 137, 1000])) : big(random.int(1, 40 * unit));
      if (side) { bMin[axis] = aMax[axis]! + gap; bMax[axis] = bMin[axis]! + length; } else { bMax[axis] = -gap; bMin[axis] = -gap - length; }
      squared += gap * gap;
      if (mode === "touch") touchAxes += 1;
    }
  }
  const placement = randomPlacement(random, BigInt(unit), tiny ? 50 : 500);
  const unitSquared = BigInt(unit) * BigInt(unit);
  const relation: TruthRelation = overlapAxes === 3 ? "overlap" : squared === 0n ? "touching" : "apart";
  return {
    family: tiny ? "boxes-tiny-gap" : "boxes", seed, first: box(aMin, aMax), second: box(bMin, bMax), firstPlacement: placement, secondPlacement: placement, normals: random.chance(0.5),
    constructed: { relation, ...(relation === "overlap" ? {} : { distanceSquared: { n: squared, d: unitSquared } }) },
    note: `${modes.join("/")}${touchAxes ? " touch" : ""}`,
  };
}

function randomHull(random: Random, reach: number): LocalBody {
  for (;;) {
    const count = random.int(4, 9);
    const points: IVec[] = Array.from({ length: count }, () => [big(random.int(-reach, reach)), big(random.int(-reach, reach)), big(random.int(-reach, reach))]);
    const hull = simplicialHull(points);
    if (hull) return hull;
  }
}

/** A rotated convex body whose lowest vertex is a chosen height above a plate. */
function vertexOverPlate(seed: number, random: Random): ProofCase {
  const unit = random.pick(UNITS);
  const reach = random.int(5, 40) * unit;
  const body = random.chance(0.5) ? randomHull(random, reach) : box([big(-reach), big(-reach), big(-reach)], [big(random.int(1, reach)), big(random.int(1, reach)), big(random.int(1, reach))]);
  const q = randomQuaternion(random, random.pick([3, 7, 15]));
  const { m, n } = rotationMatrix(q);
  // Heights of the rotated vertices are (row 2 of m) . p / (n unit).
  let lowest: bigint | undefined;
  for (const vertex of body.vertices) { const height = idot(m[2]!, vertex); if (lowest === undefined || height < lowest) lowest = height; }
  const mode = random.pick(["gap", "gap", "gap", "touch", "sink"] as const);
  const gapDen = BigInt(random.pick([1, 4, 1000]));
  const gap = mode === "touch" ? 0n : mode === "sink" ? -big(random.int(1, 3)) : big(random.int(1, 30 * Number(gapDen)));
  // t_z = gap / gapDen - lowest / (n unit)
  const tDen = gapDen * n * BigInt(unit);
  const inner: Placement = { q, unitDen: BigInt(unit), t: [0n, 0n, gap * n * BigInt(unit) - lowest! * gapDen], tDen };
  const half = big(reach * 4 + 10);
  const plate = box([-half, -half, -big(random.int(1, 20) * unit)], [half, half, 0n]);
  const common = randomPlacement(random, 1n, 300);
  const relation: TruthRelation = gap > 0n ? "apart" : gap === 0n ? "touching" : "overlap";
  return {
    family: "vertex-over-plate", seed, first: body, firstPlacement: compose(common, inner), second: plate, secondPlacement: { ...common, unitDen: BigInt(unit) }, normals: random.chance(0.5),
    constructed: { relation, ...(relation === "overlap" ? {} : { distanceSquared: { n: gap * gap, d: gapDen * gapDen } }) },
    note: mode,
  };
}

/** A box in the through-hole of a frame, in a closed cavity of a block, or in the material of a block. */
function pegInHole(seed: number, random: Random): ProofCase {
  const unit = random.pick([20, 100, 1000] as const);
  const u = (mm: number): bigint => big(mm * unit);
  const kind = random.pick(["through-hole", "through-hole", "cavity", "solid"] as const);
  const wall = [0, 1, 2].map(() => u(random.int(1, 8)));
  const hole = [0, 1, 2].map(() => u(random.int(4, 30)));
  const grid = [0, 1, 2].map((axis) => [0n, wall[axis]!, wall[axis]! + hole[axis]!, 2n * wall[axis]! + hole[axis]!]);
  const frame = kind === "solid"
    ? box([0n, 0n, 0n], [grid[0]![3]!, grid[1]![3]!, grid[2]![3]!])
    : polycube(grid[0]!, grid[1]!, grid[2]!, (i, j, k) => (kind === "cavity" ? !(i === 1 && j === 1 && k === 1) : !(i === 1 && j === 1)), random.chance(0.5));
  // Clearances in local units; negative means the peg cuts into the wall.
  const clearance = (): bigint => {
    const roll = random.next();
    if (kind === "solid") return big(random.int(1, unit));
    if (roll < 0.08) return 0n;
    if (roll < 0.14) return -big(random.int(1, unit / 10));
    return big(random.int(1, 2 * unit));
  };
  const pegMin: IVec = [0n, 0n, 0n];
  const pegMax: IVec = [0n, 0n, 0n];
  const side: bigint[] = [];
  for (let axis = 0; axis < 3; axis += 1) {
    if (kind === "through-hole" && axis === 2) {
      // Along the hole the peg sticks out, ends inside, or ends flush.
      pegMin[axis] = grid[axis]![0]! - u(random.int(-3, 5));
      pegMax[axis] = grid[axis]![3]! + u(random.int(-3, 5));
      if (pegMax[axis]! <= pegMin[axis]!) pegMax[axis] = pegMin[axis]! + 1n;
      continue;
    }
    const low = clearance(); const high = clearance();
    pegMin[axis] = grid[axis]![1]! + low;
    pegMax[axis] = grid[axis]![2]! - high;
    if (pegMax[axis]! <= pegMin[axis]!) { pegMin[axis] = grid[axis]![1]! + 1n; pegMax[axis] = grid[axis]![2]! - 1n; side.push(1n, 1n); } else side.push(low, high);
  }
  const placement = randomPlacement(random, BigInt(unit), 400);
  const smallest = side.reduce((a, b) => (b < a ? b : a));
  const pegFirst = random.chance(0.5);
  const peg = box(pegMin, pegMax);
  const constructed: ProofCase["constructed"] = kind === "solid"
    ? { relation: "overlap", inside: pegFirst ? "first-inside-second" : "second-inside-first" }
    : smallest < 0n ? { relation: "overlap" } : { relation: smallest === 0n ? "touching" : "apart", distanceSquared: { n: smallest * smallest, d: BigInt(unit) * BigInt(unit) } };
  return {
    family: `peg-${kind}`, seed, first: pegFirst ? peg : frame, second: pegFirst ? frame : peg, firstPlacement: placement, secondPlacement: placement, normals: random.chance(0.5), constructed,
  };
}

/** Two combs with interleaved fingers. The closest approach is inside the slots. */
function combs(seed: number, random: Random): ProofCase {
  const unit = random.pick([20, 1000] as const);
  const u = (mm: number): bigint => big(mm * unit);
  const finger = u(random.int(2, 8)); const slot = u(random.int(4, 12)); const base = u(random.int(1, 5)); const height = u(random.int(3, 15)); const depth = u(random.int(3, 20));
  const g = (): bigint => big(random.int(1, unit));
  const left = g(); const right = g(); const tip = g(); const top = g();
  const zero = random.chance(0.1) ? random.int(0, 3) : -1;
  const gaps = [left, right, tip, top].map((value, index) => (index === zero ? 0n : value));
  const ax = [0n, finger, finger + slot, 2n * finger + slot, 2n * finger + 2n * slot, 3n * finger + 2n * slot];
  const merge = random.chance(0.5);
  const a = polycube(ax, [0n, depth], [0n, base, base + height], (i, _j, k) => k === 0 || i % 2 === 0, merge);
  const bx = [ax[1]! + gaps[0]!, ax[2]! - gaps[1]!, ax[3]! + gaps[0]!, ax[4]! - gaps[1]!];
  const yShift = big(random.int(-Number(depth) + 1, Number(depth) - 1));
  const bz = [base + gaps[2]!, base + height + gaps[3]!, base + height + gaps[3]! + base];
  const b = polycube(bx, [yShift, yShift + depth], bz, (i, _j, k) => k === 1 || i % 2 === 0, merge);
  const placement = randomPlacement(random, BigInt(unit), 300);
  const smallest = gaps.reduce((x, y) => (y < x ? y : x));
  return {
    family: "combs", seed, first: a, second: b, firstPlacement: placement, secondPlacement: placement, normals: random.chance(0.5),
    constructed: { relation: smallest === 0n ? "touching" : "apart", distanceSquared: { n: smallest * smallest, d: BigInt(unit) * BigInt(unit) } },
  };
}

/** Two wedges whose ridge edges cross at a chosen height, at any angle down to 1e-7 rad. */
function ridges(seed: number, random: Random, exactInput: boolean): ProofCase {
  // 1024 units per millimetre make every coordinate of the exact-input variant a double with no rounding.
  const unit = exactInput ? 1024 : 1000;
  const length = big(random.int(20, 1000) * unit);
  const width = big(random.int(1, 20) * unit);
  const drop = big(random.int(1, 20) * unit);
  const mode = random.pick(["gap", "gap", "gap", "gap", "touch", "sink"] as const);
  const gap = mode === "touch" ? 0n : mode === "sink" ? -big(random.int(1, 50)) : big(random.pick([1, 10, 11, 100, random.int(1, 5 * unit)]));
  // First wedge: ridge on the x axis, body below.
  const first = convexBody(convexPiece(
    [[-length, 0n, 0n], [length, 0n, 0n], [-length, -width, -drop], [length, -width, -drop], [-length, width, -drop], [length, width, -drop]],
    [[0, 2, 4], [1, 5, 3], [0, 1, 3, 2], [0, 4, 5, 1], [2, 3, 5, 4]],
  ));
  // Second wedge: ridge along (p, q, 0) through a point over the first ridge, body above.
  const p = big(random.pick([0, 1, 3, 10, 1000, 100_000, 10_000_000]));
  const q = p === 0n ? 1n : big(random.pick([1, 1, 1, 2, 7]));
  const reach = big(random.int(2, 40));
  const k = (length / (p > q ? p : q)) * reach / 40n + 1n;
  const cx = big(random.int(-Number(length) + 1, Number(length) - 1));
  const back = big(random.int(1, 9)); const forward = big(random.int(1, 9));
  const start: IVec = [cx - back * k * p, -back * k * q, gap];
  const end: IVec = [cx + forward * k * p, forward * k * q, gap];
  // Any base above the ridge keeps the wedge above the plane z = gap.
  const sx = big(random.int(1, 20) * unit); const sy = big(random.int(1, 20) * unit); const rise = big(random.int(1, 20) * unit);
  const second = convexBody(convexPiece(
    [start, end, [start[0] - sx, start[1] + sy, gap + rise], [end[0] - sx, end[1] + sy, gap + rise], [start[0] + sx, start[1] - sy, gap + rise], [end[0] + sx, end[1] - sy, gap + rise]],
    [[0, 4, 2], [1, 3, 5], [0, 2, 3, 1], [0, 1, 5, 4], [2, 4, 5, 3]],
  ));
  const far = random.chance(0.3) ? big(random.int(-100_000, 100_000)) : 0n;
  const placement: Placement = exactInput ? { q: [1n, 0n, 0n, 0n], unitDen: BigInt(unit), t: [far, far, -far], tDen: 1n } : randomPlacement(random, BigInt(unit), 300);
  const relation: TruthRelation = gap > 0n ? "apart" : gap === 0n ? "touching" : "overlap";
  return {
    family: exactInput ? "ridges-exact-input" : "ridges", seed, first, second, firstPlacement: placement, secondPlacement: placement, normals: random.chance(0.5),
    constructed: { relation, ...(relation === "overlap" ? {} : { distanceSquared: { n: gap * gap, d: BigInt(unit) * BigInt(unit) } }) },
    note: `slope ${q}/${p} ${mode}`,
  };
}

/** Where to put the second body: near the first, from deep overlap to well apart. */
function nearPlacement(random: Random, unitDen: bigint, firstReachMm: number, secondReachMm: number, around: Placement): Placement {
  const placement = randomPlacement(random, unitDen, 0);
  const tDen = 1000n;
  const direction = [random.next() * 2 - 1, random.next() * 2 - 1, random.next() * 2 - 1];
  const length = Math.hypot(...direction) || 1;
  const reach = (firstReachMm + secondReachMm) * (0.15 + 1.1 * random.next());
  const centre = around.t.map((value) => Number(value) / Number(around.tDen));
  return { ...placement, t: direction.map((value, axis) => big((centre[axis]! + (value / length) * reach) * 1000)) as IVec, tDen };
}

function reachOf(body: LocalBody, unit: number): number {
  return Math.max(...body.vertices.map((vertex) => Math.hypot(Number(vertex[0]), Number(vertex[1]), Number(vertex[2])))) / unit;
}

function randomConvex(seed: number, random: Random): ProofCase {
  const unit = random.pick(UNITS);
  const first = randomHull(random, random.int(4, 60) * unit);
  const second = randomHull(random, random.int(4, 60) * unit);
  const firstPlacement = randomPlacement(random, BigInt(unit), random.pick([10, 300, 20_000]));
  return { family: "random-convex", seed, first, second, firstPlacement, secondPlacement: nearPlacement(random, BigInt(unit), reachOf(first, unit), reachOf(second, unit), firstPlacement), normals: random.chance(0.5) };
}

function randomStar(random: Random, unit: number): LocalBody {
  for (;;) {
    const count = random.int(5, 10);
    const reach = random.int(6, 40);
    const m = 12;
    const rays: Array<[bigint, bigint]> = [];
    for (let index = 0; index < count; index += 1) {
      const angle = (2 * Math.PI * (index + 0.8 * random.next())) / count;
      const radius = reach * (0.35 + 0.65 * random.next());
      rays.push([big(radius * Math.cos(angle)), big(radius * Math.sin(angle))]);
    }
    const turn = (a: [bigint, bigint], b: [bigint, bigint]): bigint => a[0] * b[1] - a[1] * b[0];
    if (!rays.every((ray, index) => turn(ray, rays[(index + 1) % count]!) > 0n)) continue;
    const outline = rays.map(([x, y]) => [x * BigInt(m * unit), y * BigInt(m * unit)] as [bigint, bigint]);
    const z0 = -big(random.int(1, 20) * m * unit); const z1 = big(random.int(1, 20) * m * unit);
    if (!random.chance(0.5)) return starPrism(outline, z0, z1);
    const hole = rays.map(([x, y]) => { const k = BigInt(random.int(3, 8) * unit); return [x * k, y * k] as [bigint, bigint]; });
    // Each ring quad must be convex for its two triangles to tile it.
    const convex = outline.every((_, index) => {
      const next = (index + 1) % count;
      const quad = [outline[index]!, outline[next]!, hole[next]!, hole[index]!];
      return quad.every((corner, at) => {
        const b = quad[(at + 1) % 4]!; const c = quad[(at + 2) % 4]!;
        return (b[0] - corner[0]) * (c[1] - b[1]) - (b[1] - corner[1]) * (c[0] - b[0]) > 0n;
      });
    });
    if (convex) return starPrism(outline, z0, z1, hole);
  }
}

/** Star-shaped prisms, half of them with a through-hole: concave edges, faces with holes, no axis alignment. */
function randomStars(seed: number, random: Random): ProofCase {
  const unit = random.pick([1, 10] as const);
  const scaleUnit = 12 * unit;
  const first = randomStar(random, unit);
  const second = random.chance(0.3) ? randomHull(random, random.int(2, 12) * scaleUnit) : randomStar(random, unit);
  const firstPlacement = randomPlacement(random, BigInt(scaleUnit), 300);
  // A small second body is often placed inside the first one's outline, where a hole can be.
  const inside = random.chance(0.35);
  const secondPlacement = nearPlacement(random, BigInt(scaleUnit), inside ? 0 : reachOf(first, scaleUnit), inside ? 0.3 * reachOf(first, scaleUnit) : reachOf(second, scaleUnit), firstPlacement);
  return { family: "random-stars", seed, first, second, firstPlacement, secondPlacement, normals: random.chance(0.5) };
}

function randomPolycube(random: Random, unit: number): LocalBody {
  const planes = (count: number): bigint[] => { const out = [big(random.int(-20, 0) * unit)]; for (let index = 0; index < count; index += 1) out.push(out[index]! + big(random.int(1, 15) * unit)); return out; };
  const nx = random.int(1, 3); const ny = random.int(1, 3); const nz = random.int(1, 3);
  const density = 0.35 + 0.6 * random.next();
  const fill = Array.from({ length: nx * ny * nz }, () => random.chance(density));
  if (!fill.some(Boolean)) fill[random.int(0, fill.length - 1)] = true;
  return polycube(planes(nx), planes(ny), planes(nz), (i, j, k) => fill[(i * ny + j) * nz + k]!, random.chance(0.5));
}

/** Unions of grid cells: L, U and T shapes, frames, tunnels, cavities, also in several lumps. */
function randomPolycubes(seed: number, random: Random, aligned: boolean): ProofCase {
  const unit = random.pick([1, 2, 10] as const);
  const first = randomPolycube(random, unit);
  const second = randomPolycube(random, unit);
  if (aligned) {
    // Same orientation and whole-unit offsets: coplanar contact, edge contact and exact overlap are frequent.
    const common = randomPlacement(random, BigInt(unit), 200);
    const shift: Placement = { q: [1n, 0n, 0n, 0n], unitDen: BigInt(unit), t: [big(random.int(-30, 30)), big(random.int(-30, 30)), big(random.int(-30, 30))], tDen: 1n };
    return { family: "polycubes-aligned", seed, first, second, firstPlacement: { ...common, unitDen: BigInt(unit) }, secondPlacement: compose(common, shift), normals: random.chance(0.5) };
  }
  const firstPlacement = randomPlacement(random, BigInt(unit), 300);
  return { family: "polycubes", seed, first, second, firstPlacement, secondPlacement: nearPlacement(random, BigInt(unit), reachOf(first, unit) * 0.7, reachOf(second, unit) * 0.7, firstPlacement), normals: random.chance(0.5) };
}

/** A body in two lumps, one of them inside the material or inside a closed cavity of a block. */
function lumps(seed: number, random: Random): ProofCase {
  const unit = random.pick([1, 10, 1000] as const);
  const u = (mm: number): bigint => big(mm * unit);
  const a = u(random.int(2, 10)); const far = u(random.int(40, 90)); const b = u(random.int(2, 10)); const h = u(random.int(2, 10));
  const xs = [0n, a, a + far, a + far + b];
  const two = polycube(xs, [0n, h], [0n, h], (i) => i !== 1, random.chance(0.5));
  const insideSecondLump = random.chance(0.5);
  const lumpMin = insideSecondLump ? xs[2]! : xs[0]!; const lumpMax = insideSecondLump ? xs[3]! : xs[1]!;
  const cavity = random.chance(0.4);
  const margins = [0, 1, 2, 3, 4, 5].map(() => big(random.int(1, 3 * unit)));
  const wall = u(random.int(1, 6));
  const inner: [IVec, IVec] = [[lumpMin - margins[0]!, -margins[1]!, -margins[2]!], [lumpMax + margins[3]!, h + margins[4]!, h + margins[5]!]];
  const block = cavity
    ? polycube([inner[0][0] - wall, inner[0][0], inner[1][0], inner[1][0] + wall], [inner[0][1] - wall, inner[0][1], inner[1][1], inner[1][1] + wall], [inner[0][2] - wall, inner[0][2], inner[1][2], inner[1][2] + wall], (i, j, k) => !(i === 1 && j === 1 && k === 1), random.chance(0.5))
    : box([inner[0][0] - wall, inner[0][1] - wall, inner[0][2] - wall], [inner[1][0] + wall, inner[1][1] + wall, inner[1][2] + wall]);
  const placement = randomPlacement(random, BigInt(unit), 300);
  const lumpsFirst = random.chance(0.5);
  const smallest = margins.reduce((x, y) => (y < x ? y : x));
  return {
    family: "lumps", seed, first: lumpsFirst ? two : block, second: lumpsFirst ? block : two, firstPlacement: placement, secondPlacement: placement, normals: random.chance(0.5),
    constructed: cavity
      ? { relation: "apart", distanceSquared: { n: smallest * smallest, d: BigInt(unit) * BigInt(unit) } }
      : { relation: "overlap", inside: lumpsFirst ? "first-inside-second" : "second-inside-first" },
    note: `${cavity ? "cavity" : "solid"} ${insideSecondLump ? "second lump" : "first lump"}`,
  };
}

export const FAMILIES: Record<string, (seed: number) => ProofCase> = {
  "boxes": (seed) => boxes(seed, randomSource(seed), false),
  "boxes-tiny-gap": (seed) => boxes(seed, randomSource(seed), true),
  "vertex-over-plate": (seed) => vertexOverPlate(seed, randomSource(seed)),
  "peg": (seed) => pegInHole(seed, randomSource(seed)),
  "combs": (seed) => combs(seed, randomSource(seed)),
  "lumps": (seed) => lumps(seed, randomSource(seed)),
  "ridges": (seed) => ridges(seed, randomSource(seed), false),
  "ridges-exact-input": (seed) => ridges(seed, randomSource(seed), true),
  "random-convex": (seed) => randomConvex(seed, randomSource(seed)),
  "random-stars": (seed) => randomStars(seed, randomSource(seed)),
  "polycubes": (seed) => randomPolycubes(seed, randomSource(seed), false),
  "polycubes-aligned": (seed) => randomPolycubes(seed, randomSource(seed), true),
};
