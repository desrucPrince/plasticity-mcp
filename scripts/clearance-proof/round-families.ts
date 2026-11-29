// Families of body pairs with round features. "exact" is the distance known from the construction, in closed form.
// Every pair is also bracketed by the flat tool on polygon prisms inside and around the round bodies (round-check.ts).

import type { Vector3 } from "../../src/plasticity/body-clearance.ts";
import { type Pose, type Prism, IDENTITY_POSE, circleLoop, compose, poseFromQuaternion, rectangleLoop, roundedRectangleLoop, stadiumLoop } from "./round-bodies.ts";
import { randomSource } from "./bodies.ts";

export interface RoundCase {
  family: string;
  seed: number;
  first: Prism; firstPose: Pose;
  second: Prism; secondPose: Pose;
  /** apart: distance > 0; touching: distance 0, no shared volume; overlap: shared volume. inside: one body wholly in the other's material. */
  exact?: { relation: "apart" | "touching" | "overlap"; distanceMm?: number; inside?: "first-inside-second" | "second-inside-first" };
  note?: string;
}

type Random = ReturnType<typeof randomSource>;
const pick = (random: Random, low: number, high: number): number => low + (high - low) * random.next();
/** Sizes on a 1/64 mm grid, so that sums and differences of a few of them are exact doubles. */
const grid = (random: Random, low: number, high: number): number => Math.round(pick(random, low, high) * 64) / 64;

function randomPose(random: Random, reach: number): Pose {
  const identity = random.chance(0.15);
  const q: [number, number, number, number] = identity ? [1, 0, 0, 0] : [pick(random, -1, 1), pick(random, -1, 1), pick(random, -1, 1), pick(random, -1, 1)];
  return poseFromQuaternion(q, [pick(random, -reach, reach), pick(random, -reach, reach), pick(random, -reach, reach)]);
}

/** A gap value with touching and slight overlap mixed in. */
function gapChoice(random: Random, max: number): { gap: number; relation: "apart" | "touching" | "overlap" } {
  const roll = random.next();
  if (roll < 0.1) return { gap: 0, relation: "touching" };
  if (roll < 0.2) return { gap: -grid(random, 1 / 64, Math.min(0.5, max)), relation: "overlap" };
  return { gap: random.chance(0.2) ? random.pick([1 / 1024, 1 / 256, 1 / 64]) : grid(random, 1 / 64, max), relation: "apart" };
}

const pin = (radius: number, z0: number, z1: number, centre: [number, number] = [0, 0]): Prism => ({ loops: [circleLoop(centre, radius, false)], z0, z1 });

/** A pin in a round through-hole of a plate, coaxial or off centre. Clearance = R - r - offset. */
function pinInHole(seed: number, random: Random): RoundCase {
  const R = grid(random, 2, 12); const wall = grid(random, 2, 10); const thick = grid(random, 2, 12);
  const { gap, relation } = gapChoice(random, R - 0.5);
  const offset = random.chance(0.4) ? 0 : grid(random, 0, Math.max(0, R - 0.5 - Math.max(gap, 0)));
  const r = R - offset - gap;
  const direction = pick(random, 0, 2 * Math.PI);
  const plate: Prism = { loops: [random.chance(0.5) ? rectangleLoop(-R - wall, -R - wall, R + wall, R + wall) : roundedRectangleLoop(-R - wall, -R - wall, R + wall, R + wall, Math.min(wall, 2)), circleLoop([0, 0], R, true)], z0: 0, z1: thick };
  const low = grid(random, -6, thick - 1); const high = Math.max(low, 0) + grid(random, 1, thick + 8);
  const pinPose: Pose = { rotation: IDENTITY_POSE.rotation, translation: [offset * Math.cos(direction), offset * Math.sin(direction), 0] };
  const common = randomPose(random, 300);
  const pinFirst = random.chance(0.5);
  const pinBody = pin(r, low, high);
  return {
    family: "pin-in-hole", seed, first: pinFirst ? pinBody : plate, firstPose: compose(common, pinFirst ? pinPose : IDENTITY_POSE), second: pinFirst ? plate : pinBody, secondPose: compose(common, pinFirst ? IDENTITY_POSE : pinPose),
    exact: relation === "overlap" ? { relation } : { relation, distanceMm: gap }, note: `${offset === 0 ? "coaxial" : "off centre"} ${relation}`,
  };
}

/** A pin standing on, lying on, or tilted over a plate. */
function pinOverPlate(seed: number, random: Random): RoundCase {
  const r = grid(random, 1, 8); const length = grid(random, 2, 30);
  const plate: Prism = { loops: [rectangleLoop(-80, -80, 80, 80)], z0: -grid(random, 1, 10), z1: 0 };
  const { gap, relation } = gapChoice(random, 20);
  const mode = random.pick(["standing", "lying", "tilted", "tilted"] as const);
  const tilt = mode === "standing" ? 0 : mode === "lying" ? Math.PI / 2 : pick(random, 0.05, 1.5);
  // Rotate the pin about x by tilt; its axis becomes (0, -sin, cos). Lowest point: centre of the lower end circle, less r sin(tilt).
  const rotation = poseFromQuaternion([Math.cos(tilt / 2), Math.sin(tilt / 2), 0, 0], [0, 0, 0]);
  const lowest = Math.min(0, length * Math.cos(tilt)) - r * Math.sin(tilt);
  const pinPose: Pose = { rotation: rotation.rotation, translation: [pick(random, -20, 20), pick(random, -20, 20), gap - lowest] };
  const common = randomPose(random, 300);
  const pinFirst = random.chance(0.5);
  const pinBody = pin(r, 0, length);
  return {
    family: "pin-over-plate", seed, first: pinFirst ? pinBody : plate, firstPose: compose(common, pinFirst ? pinPose : IDENTITY_POSE), second: pinFirst ? plate : pinBody, secondPose: compose(common, pinFirst ? IDENTITY_POSE : pinPose),
    exact: relation === "overlap" ? { relation } : { relation, distanceMm: gap }, note: `${mode} ${relation}`,
  };
}

/** Two pins: skew (crossing side by side), parallel side by side, or parallel and end to end with an offset. */
function twoPins(seed: number, random: Random): RoundCase {
  const r1 = grid(random, 1, 8); const r2 = grid(random, 1, 8);
  const l1 = grid(random, 10, 60); const l2 = grid(random, 10, 60);
  const mode = random.pick(["skew", "skew", "parallel", "staggered"] as const);
  const { gap, relation } = gapChoice(random, 15);
  const first = pin(r1, -l1 / 2, l1 / 2);
  const second = pin(r2, -l2 / 2, l2 / 2);
  let secondPose: Pose; let distanceMm = gap; let truth = relation;
  if (mode === "skew") {
    // Second axis in the plane x = r1 + r2 + gap, turned about x: the common perpendicular is the x axis.
    const angle = pick(random, 0.1, Math.PI - 0.1);
    secondPose = poseFromQuaternion([Math.cos(angle / 2), Math.sin(angle / 2), 0, 0], [r1 + r2 + gap, 0, 0]);
    // The feet stay inside both lengths: shift each pin along its own axis by less than half its length.
    const slide = pick(random, -0.4, 0.4) * l2;
    secondPose = compose(secondPose, { rotation: IDENTITY_POSE.rotation, translation: [0, 0, slide] });
  } else if (mode === "parallel") {
    const direction = pick(random, 0, 2 * Math.PI);
    const reach = r1 + r2 + gap;
    secondPose = { rotation: IDENTITY_POSE.rotation, translation: [reach * Math.cos(direction), reach * Math.sin(direction), pick(random, -0.45, 0.45) * (l1 + l2)] };
  } else {
    // End to end: the second pin starts above the first, moved sideways. Rim to rim when the discs do not overlap in plan.
    const lift = grid(random, 1 / 64, 10); const side = grid(random, 0, 30);
    secondPose = { rotation: IDENTITY_POSE.rotation, translation: [side, 0, l1 / 2 + l2 / 2 + lift] };
    const beside = side - r1 - r2;
    distanceMm = beside > 0 ? Math.hypot(beside, lift) : lift;
    truth = "apart";
  }
  const common = randomPose(random, 300);
  return {
    family: "two-pins", seed, first, firstPose: common, second, secondPose: compose(common, secondPose),
    exact: truth === "overlap" ? { relation: truth } : { relation: truth, distanceMm }, note: `${mode} ${truth}`,
  };
}

/** A pin beside a block: against a face, against an edge parallel to it, or with its end rim against a face. */
function pinAndBlock(seed: number, random: Random): RoundCase {
  const r = grid(random, 1, 8); const length = grid(random, 6, 40);
  const w = grid(random, 4, 30); const d = grid(random, 4, 30); const h = grid(random, 4, 30);
  const block: Prism = { loops: [rectangleLoop(0, 0, w, d)], z0: 0, z1: h };
  const { gap, relation } = gapChoice(random, 15);
  const mode = random.pick(["face", "edge", "rounded-edge"] as const);
  const low = pick(random, -length + 1, h - 1);
  let pinPose: Pose; let body = block;
  if (mode === "face") pinPose = { rotation: IDENTITY_POSE.rotation, translation: [w + r + gap, pick(random, 0.5, d - 0.5), low] };
  else {
    // Pin axis parallel to the vertical edge at (w, d), on the diagonal outside it.
    const angle = pick(random, 0.05, Math.PI / 2 - 0.05);
    const fillet = mode === "rounded-edge" ? Math.min(grid(random, 0.5, 3), w / 2 - 0.25, d / 2 - 0.25) : 0;
    if (fillet > 0) body = { loops: [roundedRectangleLoop(0, 0, w, d, fillet)], z0: 0, z1: h };
    const reach = fillet + r + gap;
    pinPose = { rotation: IDENTITY_POSE.rotation, translation: [w - fillet + reach * Math.cos(angle), d - fillet + reach * Math.sin(angle), low] };
  }
  const common = randomPose(random, 300);
  const pinFirst = random.chance(0.5);
  const pinBody = pin(r, 0, length);
  return {
    family: "pin-and-block", seed, first: pinFirst ? pinBody : body, firstPose: compose(common, pinFirst ? pinPose : IDENTITY_POSE), second: pinFirst ? body : pinBody, secondPose: compose(common, pinFirst ? IDENTITY_POSE : pinPose),
    exact: relation === "overlap" ? { relation } : { relation, distanceMm: gap }, note: `${mode} ${relation}`,
  };
}

/** A bar whose corner edge passes a pin's side at right angles: the nearest pair is inside the edge and inside the cylinder face. */
function barAcrossPin(seed: number, random: Random): RoundCase {
  const w = grid(random, 2, 10); const d = grid(random, 2, 10); const length = grid(random, 20, 60);
  const bar: Prism = { loops: [rectangleLoop(-w, -d, 0, 0)], z0: -length / 2, z1: length / 2 };
  const r = grid(random, 1, 8); const pinLength = grid(random, 6, 40);
  const { gap, relation } = gapChoice(random, 10);
  const angle = pick(random, 0.15, Math.PI / 2 - 0.15);
  const reach = r + gap;
  // The pin's axis is horizontal, at right angles to the offset direction, through the point at distance reach from the edge.
  const turnZ = poseFromQuaternion([Math.cos(angle / 2), 0, 0, Math.sin(angle / 2)], [0, 0, 0]);
  const layDown = poseFromQuaternion([Math.SQRT1_2, Math.SQRT1_2, 0, 0], [0, 0, 0]);
  const pinPose = compose({ rotation: turnZ.rotation, translation: [reach * Math.cos(angle), reach * Math.sin(angle), pick(random, -0.3, 0.3) * length] }, layDown);
  const common = randomPose(random, 300);
  const pinFirst = random.chance(0.5);
  const pinBody = pin(r, -pinLength / 2, pinLength / 2);
  return {
    family: "bar-across-pin", seed, first: pinFirst ? pinBody : bar, firstPose: compose(common, pinFirst ? pinPose : IDENTITY_POSE), second: pinFirst ? bar : pinBody, secondPose: compose(common, pinFirst ? IDENTITY_POSE : pinPose),
    exact: relation === "overlap" ? { relation } : { relation, distanceMm: gap }, note: relation,
  };
}

/** A key with round ends in a slot with round ends: side clearance and end clearances. */
function keyInSlot(seed: number, random: Random): RoundCase {
  const R = grid(random, 2, 8); const half = grid(random, 2, 20); const wall = grid(random, 2, 8); const thick = grid(random, 2, 10);
  const side = grid(random, 1 / 64, Math.min(1.5, R - 0.5)); const endLeft = grid(random, 1 / 64, Math.min(2, half - 0.5)); const endRight = grid(random, 1 / 64, Math.min(2, half - 0.5));
  const zero = random.chance(0.1);
  const r = R - (zero ? 0 : side);
  // Key ends: its end circle centres sit inside the slot's; the end gap along x is (R - r) + centre shift.
  const x0 = -half + endLeft; const x1 = half - endRight;
  const plate: Prism = { loops: [rectangleLoop(-half - R - wall, -R - wall, half + R + wall, R + wall), stadiumLoop(-half, half, 0, R, true)], z0: 0, z1: thick };
  const key: Prism = { loops: [stadiumLoop(x0, x1, 0, r, false)], z0: grid(random, -3, thick - 1), z1: thick + grid(random, -0.5, 4) };
  const common = randomPose(random, 300);
  const keyFirst = random.chance(0.5);
  // Nearest approach: the straight sides (R - r); the ends are R - r + shift, never nearer.
  return {
    family: "key-in-slot", seed, first: keyFirst ? key : plate, firstPose: common, second: keyFirst ? plate : key, secondPose: common,
    exact: { relation: zero ? "touching" : "apart", distanceMm: zero ? 0 : side }, note: zero ? "touching" : "apart",
  };
}

/** A pin inside a tube, in the bore or in the wall material; and a pin wholly inside a solid block. */
function nested(seed: number, random: Random): RoundCase {
  const mode = random.pick(["bore", "bore", "in-solid"] as const);
  const common = randomPose(random, 300);
  const pinFirst = random.chance(0.5);
  if (mode === "in-solid") {
    const block: Prism = { loops: [roundedRectangleLoop(-20, -20, 20, 20, 3)], z0: 0, z1: 30 };
    const inner = pin(grid(random, 1, 6), 5, 5 + grid(random, 2, 18));
    const pose: Pose = { rotation: poseFromQuaternion([1, pick(random, -0.1, 0.1), pick(random, -0.1, 0.1), 0], [0, 0, 0]).rotation, translation: [pick(random, -4, 4), pick(random, -4, 4), 2] };
    return { family: "nested", seed, first: pinFirst ? inner : block, firstPose: compose(common, pinFirst ? pose : IDENTITY_POSE), second: pinFirst ? block : inner, secondPose: compose(common, pinFirst ? IDENTITY_POSE : pose), exact: { relation: "overlap", inside: pinFirst ? "first-inside-second" : "second-inside-first" }, note: mode };
  }
  const bore = grid(random, 3, 10); const outer = bore + grid(random, 1, 6); const length = grid(random, 5, 30);
  const tube: Prism = { loops: [circleLoop([0, 0], outer, false), circleLoop([0, 0], bore, true)], z0: 0, z1: length };
  const clearance = grid(random, 1 / 64, bore - 0.5);
  const offset = random.chance(0.5) ? 0 : grid(random, 0, bore - 0.5 - clearance);
  const direction = pick(random, 0, 2 * Math.PI);
  const inner = pin(bore - clearance - offset, grid(random, -5, length - 1), length + grid(random, -0.5, 6));
  const pose: Pose = { rotation: IDENTITY_POSE.rotation, translation: [offset * Math.cos(direction), offset * Math.sin(direction), 0] };
  return { family: "nested", seed, first: pinFirst ? inner : tube, firstPose: compose(common, pinFirst ? pose : IDENTITY_POSE), second: pinFirst ? tube : inner, secondPose: compose(common, pinFirst ? IDENTITY_POSE : pose), exact: { relation: "apart", distanceMm: clearance }, note: mode };
}

/** A pin that passes through the middle of a plate without meeting any of its edges: shared volume, found only by the face-face test. */
function pinThroughPlate(seed: number, random: Random): RoundCase {
  const plate: Prism = { loops: [rectangleLoop(-40, -40, 40, 40)], z0: 0, z1: grid(random, 1, 6) };
  const through = pin(grid(random, 1, 6), -20, 30);
  const pose = poseFromQuaternion([1, pick(random, -0.4, 0.4), pick(random, -0.4, 0.4), pick(random, -1, 1)], [pick(random, -15, 15), pick(random, -15, 15), 0]);
  const cross = random.chance(0.5);
  // Or two pins that cross through each other's sides.
  const other = cross ? pin(grid(random, 4, 9), -30, 30) : plate;
  const crossPose = cross ? poseFromQuaternion([Math.cos(0.7), Math.sin(0.7) * 0.8, Math.sin(0.7) * 0.6, 0], [pick(random, -1, 1), 0, 0]) : pose;
  const common = randomPose(random, 300);
  const thin = cross ? pin(grid(random, 1, 3), -40, 40) : through;
  return { family: "pin-through", seed, first: thin, firstPose: compose(common, cross ? crossPose : pose), second: other, secondPose: common, exact: { relation: "overlap" }, note: cross ? "two pins crossing" : "pin through plate" };
}

function randomPrism(random: Random): Prism {
  const kind = random.pick(["pin", "tube", "holed-plate", "rounded-block", "key", "slotted-plate", "block"] as const);
  const z0 = -grid(random, 1, 12); const z1 = grid(random, 1, 12);
  if (kind === "pin") return pin(grid(random, 1, 10), z0, z1);
  if (kind === "tube") { const bore = grid(random, 1, 8); return { loops: [circleLoop([0, 0], bore + grid(random, 1, 5), false), circleLoop([0, 0], bore, true)], z0, z1 }; }
  if (kind === "key") { const half = grid(random, 1, 12); return { loops: [stadiumLoop(-half, half, 0, grid(random, 1, 6), false)], z0, z1 }; }
  const w = grid(random, 6, 20); const d = grid(random, 6, 20);
  if (kind === "block") return { loops: [rectangleLoop(-w, -d, w, d)], z0, z1 };
  if (kind === "rounded-block") return { loops: [roundedRectangleLoop(-w, -d, w, d, grid(random, 0.5, 2.5))], z0, z1 };
  if (kind === "slotted-plate") { const R = grid(random, 1, Math.min(4, d - 1.5)); const half = grid(random, 0.5, w - R - 1.5); return { loops: [rectangleLoop(-w, -d, w, d), stadiumLoop(-half, half, 0, R, true)], z0, z1 }; }
  const R = grid(random, 1, Math.min(w, d) - 1.5);
  const outline = random.chance(0.5) ? rectangleLoop(-w, -d, w, d) : roundedRectangleLoop(-w, -d, w, d, 1);
  return { loops: [outline, circleLoop([grid(random, -0.5, 0.5), grid(random, -0.5, 0.5)], R, true)], z0, z1 };
}

/** Random prisms at random poses, near each other; small ones often inside the other's outline, where a hole can be. */
function randomRound(seed: number, random: Random): RoundCase {
  const first = randomPrism(random); const second = randomPrism(random);
  const firstPose = randomPose(random, 200);
  const direction: Vector3 = [pick(random, -1, 1), pick(random, -1, 1), pick(random, -1, 1)];
  const length = Math.hypot(...direction) || 1;
  const reach = random.chance(0.3) ? pick(random, 0, 6) : pick(random, 4, 45);
  const secondPose = poseFromQuaternion([pick(random, -1, 1), pick(random, -1, 1), pick(random, -1, 1), pick(random, -1, 1)], firstPose.translation.map((value, axis) => value + (direction[axis]! / length) * reach) as Vector3);
  return { family: "random-round", seed, first, firstPose, second, secondPose };
}

/** Random prisms with the same axis direction: coaxial and parallel cases, rims level with faces, exact ties. */
function alignedRound(seed: number, random: Random): RoundCase {
  const first = randomPrism(random); const second = randomPrism(random);
  const common = randomPose(random, 200);
  const shift: Pose = { rotation: random.chance(0.5) ? IDENTITY_POSE.rotation : poseFromQuaternion([Math.SQRT1_2, random.pick([Math.SQRT1_2, 0]), 0, random.pick([Math.SQRT1_2, 0])], [0, 0, 0]).rotation, translation: [grid(random, -30, 30), grid(random, -30, 30), random.chance(0.4) ? 0 : grid(random, -30, 30)] };
  return { family: "aligned-round", seed, first, firstPose: common, second, secondPose: compose(common, shift) };
}

/** A shaft in the bore of a tube, tilted by an angle from 1e-9 rad to 0.01 rad: axes that are almost, but not, parallel. */
function tiltedShaft(seed: number, random: Random): RoundCase {
  const bore = grid(random, 3, 10); const length = grid(random, 5, 30);
  const tube: Prism = { loops: [circleLoop([0, 0], bore + grid(random, 1, 6), false), circleLoop([0, 0], bore, true)], z0: 0, z1: length };
  const clearance = grid(random, 1 / 16, Math.min(1, bore - 1));
  const offset = grid(random, 0, clearance * 0.7);
  const tilt = 10 ** pick(random, -9, -2);
  const direction = pick(random, 0, 2 * Math.PI);
  const shaft = pin(bore - clearance, -grid(random, 0, 4), length + grid(random, 0, 4));
  const tiltAxis = pick(random, 0, 2 * Math.PI);
  const pose = poseFromQuaternion([Math.cos(tilt / 2), Math.sin(tilt / 2) * Math.cos(tiltAxis), Math.sin(tilt / 2) * Math.sin(tiltAxis), 0], [offset * Math.cos(direction), offset * Math.sin(direction), 0]);
  const common = randomPose(random, 300);
  const shaftFirst = random.chance(0.5);
  // The clearance at the middle of the tube bounds the truth from above; the bracket gives both sides.
  return { family: "tilted-shaft", seed, first: shaftFirst ? shaft : tube, firstPose: compose(common, shaftFirst ? pose : IDENTITY_POSE), second: shaftFirst ? tube : shaft, secondPose: compose(common, shaftFirst ? IDENTITY_POSE : pose), note: `tilt ${tilt.toExponential(1)}` };
}

/** A pin or a thin ring whose rim passes within a hair of the axis of a ring: the search along that rim is badly conditioned. */
function rimNearAxis(seed: number, random: Random): RoundCase {
  const bore = grid(random, 2, 10);
  const ring: Prism = { loops: [circleLoop([0, 0], bore + grid(random, 0.25, 3), false), circleLoop([0, 0], bore, true)], z0: 0, z1: grid(random, 0.25, 3) };
  const r = grid(random, 1, 12);
  const other: Prism = random.chance(0.5) ? pin(r, 0, grid(random, 0.25, 6)) : { loops: [circleLoop([0, 0], r + grid(random, 0.25, 2), false), circleLoop([0, 0], r, true)], z0: 0, z1: grid(random, 0.25, 3) };
  const miss = random.pick([0, 1e-9, 1e-6, 1e-4, 0.02, 0.3]);
  // Turn the second body, then move it so that a point of its lower rim sits at distance miss from the ring's axis, at a random height.
  const turned = poseFromQuaternion([pick(random, -1, 1), pick(random, -1, 1), pick(random, -1, 1), pick(random, -1, 1)], [0, 0, 0]);
  const rimAngle = pick(random, 0, 2 * Math.PI);
  const rimRadius = "circle" in other.loops[0]! ? other.loops[0]!.circle.radius : r;
  const rimPoint = turned.rotation.map((row) => row[0] * rimRadius * Math.cos(rimAngle) + row[1] * rimRadius * Math.sin(rimAngle)) as Vector3;
  const side = pick(random, 0, 2 * Math.PI);
  const target: Vector3 = [miss * Math.cos(side), miss * Math.sin(side), pick(random, -6, 9)];
  const pose: Pose = { rotation: turned.rotation, translation: [target[0] - rimPoint[0], target[1] - rimPoint[1], target[2] - rimPoint[2]] };
  const common = randomPose(random, 300);
  const ringFirst = random.chance(0.5);
  return { family: "rim-near-axis", seed, first: ringFirst ? ring : other, firstPose: compose(common, ringFirst ? IDENTITY_POSE : pose), second: ringFirst ? other : ring, secondPose: compose(common, ringFirst ? pose : IDENTITY_POSE), note: `miss ${miss}` };
}

export const ROUND_FAMILIES: Record<string, (seed: number) => RoundCase> = {
  "pin-in-hole": (seed) => pinInHole(seed, randomSource(seed)),
  "pin-over-plate": (seed) => pinOverPlate(seed, randomSource(seed)),
  "two-pins": (seed) => twoPins(seed, randomSource(seed)),
  "pin-and-block": (seed) => pinAndBlock(seed, randomSource(seed)),
  "bar-across-pin": (seed) => barAcrossPin(seed, randomSource(seed)),
  "key-in-slot": (seed) => keyInSlot(seed, randomSource(seed)),
  "nested": (seed) => nested(seed, randomSource(seed)),
  "pin-through": (seed) => pinThroughPlate(seed, randomSource(seed)),
  "tilted-shaft": (seed) => tiltedShaft(seed, randomSource(seed)),
  "rim-near-axis": (seed) => rimNearAxis(seed, randomSource(seed)),
  "random-round": (seed) => randomRound(seed, randomSource(seed)),
  "aligned-round": (seed) => alignedRound(seed, randomSource(seed)),
};
