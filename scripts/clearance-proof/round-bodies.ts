// Bodies with round features for the proof of the round clearance path: prisms over profiles made of lines and
// circular arcs (plates with holes, pins, tubes, slots with round ends, blocks with rounded corners).
// Each prism can also be given as a flat-faced prism that lies inside it or around it (arcs replaced by polygons), so
// that the proven flat tool brackets the true distance from both sides.

import type { ClearanceBodyInput, Vector3 } from "../../src/plasticity/body-clearance.ts";
import type { RoundBodyInput, RoundEdgeInput, RoundFaceInput } from "../../src/plasticity/body-clearance-round.ts";

export type Point2 = [number, number];
/**
 * One boundary loop, material on the left as it is walked (outline counter-clockwise, holes clockwise).
 * A corner list: each corner may carry an arc to the next corner (centre, and whether it turns counter-clockwise).
 * Or one full circle.
 */
export type Loop =
  | { corners: Array<{ at: Point2; arc?: { centre: Point2; ccw: boolean } }> }
  | { circle: { centre: Point2; radius: number; ccw: boolean } };

export interface Prism { loops: Loop[]; z0: number; z1: number }
/** x -> rotation x + translation. rotation is a 3x3 matrix by rows. */
export interface Pose { rotation: [Vector3, Vector3, Vector3]; translation: Vector3 }

export const IDENTITY_POSE: Pose = { rotation: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], translation: [0, 0, 0] };

export function poseFromQuaternion(q: [number, number, number, number], translation: Vector3): Pose {
  const length = Math.hypot(...q);
  const [w, x, y, z] = q.map((value) => value / length) as [number, number, number, number];
  return {
    rotation: [
      [1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
      [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
      [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)],
    ],
    translation,
  };
}

export function compose(outer: Pose, inner: Pose): Pose {
  const row = (i: number): Vector3 => [0, 1, 2].map((j) => outer.rotation[i]![0] * inner.rotation[0]![j]! + outer.rotation[i]![1] * inner.rotation[1]![j]! + outer.rotation[i]![2] * inner.rotation[2]![j]!) as Vector3;
  return { rotation: [row(0), row(1), row(2)], translation: place(outer, inner.translation) };
}

export function turn(pose: Pose, v: Vector3): Vector3 { return pose.rotation.map((row) => row[0] * v[0] + row[1] * v[1] + row[2] * v[2]) as Vector3; }
export function place(pose: Pose, p: Vector3): Vector3 { const r = turn(pose, p); return [r[0] + pose.translation[0], r[1] + pose.translation[1], r[2] + pose.translation[2]]; }

/** The prism as the round tool sees it. */
export function prismToRoundInput(prism: Prism, pose: Pose, prefix = ""): RoundBodyInput {
  const vertices: RoundBodyInput["vertices"] = [];
  const edges: RoundEdgeInput[] = [];
  const faces: RoundFaceInput[] = [];
  const vertex = (p: Point2, z: number): number => { vertices.push({ id: vertices.length + 1, positionMm: place(pose, [p[0], p[1], z]) }); return vertices.length - 1; };
  const edge = (value: Record<string, unknown>): number => { edges.push({ ...value, id: `${prefix}e${edges.length + 1}` } as RoundEdgeInput); return edges.length - 1; };
  const face = (value: Record<string, unknown>): void => { faces.push({ ...value, id: `${prefix}f${faces.length + 1}` } as RoundFaceInput); };
  const up = turn(pose, [0, 0, 1]);
  const bottom: number[] = []; const top: number[] = [];
  const arcEdge = (centre: Point2, radius: number, from: number, to: number, ccw: boolean, z: number, ends: number[]): number => {
    const sweep = ccw ? ((to - from) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) || 2 * Math.PI : -(((from - to) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) || 2 * Math.PI);
    const at = (angle: number): Vector3 => place(pose, [centre[0] + radius * Math.cos(angle), centre[1] + radius * Math.sin(angle), z]);
    return edge({ kind: "arc", centerMm: place(pose, [centre[0], centre[1], z]), radiusMm: radius, normal: up, startMm: ends.length ? vertices[ends[0]!]!.positionMm : at(from), midpointMm: at(from + sweep / 2), endMm: ends.length ? vertices[ends[1]!]!.positionMm : at(from), vertices: ends });
  };
  for (const loop of prism.loops) {
    if ("circle" in loop) {
      const { centre, radius, ccw } = loop.circle;
      const low = arcEdge(centre, radius, 0, 0, ccw, prism.z0, []);
      const high = arcEdge(centre, radius, 0, 0, ccw, prism.z1, []);
      bottom.push(low); top.push(high);
      face({ kind: "cylinder", axisOriginMm: place(pose, [centre[0], centre[1], prism.z0]), axisDirection: up, radiusMm: radius, edges: [low, high] });
      continue;
    }
    const count = loop.corners.length;
    const lows = loop.corners.map((corner) => vertex(corner.at, prism.z0));
    const highs = loop.corners.map((corner) => vertex(corner.at, prism.z1));
    const rulings = loop.corners.map((_, index) => edge({ kind: "line", start: lows[index]!, end: highs[index]! }));
    loop.corners.forEach((corner, index) => {
      const next = (index + 1) % count;
      let low: number; let high: number;
      if (corner.arc) {
        const { centre, ccw } = corner.arc;
        const radius = Math.hypot(corner.at[0] - centre[0], corner.at[1] - centre[1]);
        const from = Math.atan2(corner.at[1] - centre[1], corner.at[0] - centre[0]);
        const to = Math.atan2(loop.corners[next]!.at[1] - centre[1], loop.corners[next]!.at[0] - centre[0]);
        low = arcEdge(centre, radius, from, to, ccw, prism.z0, [lows[index]!, lows[next]!]);
        high = arcEdge(centre, radius, from, to, ccw, prism.z1, [highs[index]!, highs[next]!]);
        face({ kind: "cylinder", axisOriginMm: place(pose, [centre[0], centre[1], prism.z0]), axisDirection: up, radiusMm: radius, edges: [low, high, rulings[index]!, rulings[next]!] });
      } else {
        low = edge({ kind: "line", start: lows[index]!, end: lows[next]! });
        high = edge({ kind: "line", start: highs[index]!, end: highs[next]! });
        face({ kind: "plane", edges: [low, high, rulings[index]!, rulings[next]!] });
      }
      bottom.push(low); top.push(high);
    });
  }
  face({ kind: "plane", normal: turn(pose, [0, 0, -1]), edges: bottom });
  face({ kind: "plane", normal: up, edges: top });
  return { vertices, edges, faces };
}

/**
 * A flat-faced prism inside the round one (inner) or around it. Each arc becomes a polygon of segments spanning at
 * most 2 pi / perCircle: chords where that keeps the polygon on the wanted side, tangent corners otherwise.
 */
export function prismToFlatInput(prism: Prism, pose: Pose, side: "inner" | "outer", perCircle: number, prefix = ""): ClearanceBodyInput {
  const polygons: Point2[][] = prism.loops.map((loop) => {
    const out: Point2[] = [];
    const arcPoints = (centre: Point2, radius: number, from: number, sweep: number, ccw: boolean, closed: boolean): void => {
      // A counter-clockwise arc of a loop with material on the left bulges out of the material's convex side.
      const convex = ccw;
      const chords = (side === "inner") === convex;
      const steps = Math.max(2, Math.ceil((Math.abs(sweep) / (2 * Math.PI)) * perCircle));
      const delta = sweep / steps;
      if (chords) { for (let index = closed ? 0 : 1; index < steps; index += 1) out.push([centre[0] + radius * Math.cos(from + delta * index), centre[1] + radius * Math.sin(from + delta * index)]); return; }
      const reach = radius / Math.cos(delta / 2);
      for (let index = 0; index < steps; index += 1) out.push([centre[0] + reach * Math.cos(from + delta * (index + 0.5)), centre[1] + reach * Math.sin(from + delta * (index + 0.5))]);
    };
    if ("circle" in loop) { arcPoints(loop.circle.centre, loop.circle.radius, 0, loop.circle.ccw ? 2 * Math.PI : -2 * Math.PI, loop.circle.ccw, true); return out; }
    loop.corners.forEach((corner, index) => {
      out.push(corner.at);
      if (!corner.arc) return;
      const next = loop.corners[(index + 1) % loop.corners.length]!;
      const { centre, ccw } = corner.arc;
      const from = Math.atan2(corner.at[1] - centre[1], corner.at[0] - centre[0]);
      const to = Math.atan2(next.at[1] - centre[1], next.at[0] - centre[0]);
      const span = ((ccw ? to - from : from - to) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) || 2 * Math.PI;
      arcPoints(centre, Math.hypot(corner.at[0] - centre[0], corner.at[1] - centre[1]), from, ccw ? span : -span, ccw, false);
    });
    return out;
  });
  const vertices: ClearanceBodyInput["vertices"] = [];
  const edges: ClearanceBodyInput["edges"] = [];
  const faces: ClearanceBodyInput["faces"] = [];
  const bottom: number[] = []; const top: number[] = [];
  for (const polygon of polygons) {
    const base = vertices.length; const count = polygon.length;
    for (const z of [prism.z0, prism.z1]) for (const point of polygon) vertices.push({ id: vertices.length + 1, positionMm: place(pose, [point[0], point[1], z]) });
    const edgeBase = edges.length;
    for (let index = 0; index < count; index += 1) edges.push({ id: `${prefix}e${edges.length + 1}`, start: base + index, end: base + (index + 1) % count });
    for (let index = 0; index < count; index += 1) edges.push({ id: `${prefix}e${edges.length + 1}`, start: base + count + index, end: base + count + (index + 1) % count });
    for (let index = 0; index < count; index += 1) edges.push({ id: `${prefix}e${edges.length + 1}`, start: base + index, end: base + count + index });
    for (let index = 0; index < count; index += 1) {
      bottom.push(edgeBase + index); top.push(edgeBase + count + index);
      faces.push({ id: `${prefix}f${faces.length + 1}`, edges: [edgeBase + index, edgeBase + count + index, edgeBase + 2 * count + index, edgeBase + 2 * count + (index + 1) % count] });
    }
  }
  faces.push({ id: `${prefix}f${faces.length + 1}`, edges: bottom, normal: turn(pose, [0, 0, -1]) });
  faces.push({ id: `${prefix}f${faces.length + 1}`, edges: top, normal: turn(pose, [0, 0, 1]) });
  return { vertices, edges, faces };
}

// ------------------------------------------------------------------------------------------------------------- profiles

export function rectangleLoop(x0: number, y0: number, x1: number, y1: number): Loop {
  return { corners: [{ at: [x0, y0] }, { at: [x1, y0] }, { at: [x1, y1] }, { at: [x0, y1] }] };
}

/** A rectangle with every corner rounded by one radius. */
export function roundedRectangleLoop(x0: number, y0: number, x1: number, y1: number, r: number): Loop {
  return { corners: [
    { at: [x0 + r, y0] }, { at: [x1 - r, y0], arc: { centre: [x1 - r, y0 + r], ccw: true } },
    { at: [x1, y0 + r] }, { at: [x1, y1 - r], arc: { centre: [x1 - r, y1 - r], ccw: true } },
    { at: [x1 - r, y1] }, { at: [x0 + r, y1], arc: { centre: [x0 + r, y1 - r], ccw: true } },
    { at: [x0, y1 - r] }, { at: [x0, y0 + r], arc: { centre: [x0 + r, y0 + r], ccw: true } },
  ] };
}

/** A slot or key with half-round ends along x: centre line from (x0, y) to (x1, y), half width r. As a hole when hole is true. */
export function stadiumLoop(x0: number, x1: number, y: number, r: number, hole: boolean): Loop {
  if (!hole) return { corners: [{ at: [x0, y - r] }, { at: [x1, y - r], arc: { centre: [x1, y], ccw: true } }, { at: [x1, y + r] }, { at: [x0, y + r], arc: { centre: [x0, y], ccw: true } }] };
  return { corners: [{ at: [x0, y - r], arc: { centre: [x0, y], ccw: false } }, { at: [x0, y + r] }, { at: [x1, y + r], arc: { centre: [x1, y], ccw: false } }, { at: [x1, y - r] }] };
}

export function circleLoop(centre: Point2, radius: number, hole: boolean): Loop { return { circle: { centre, radius, ccw: !hole } }; }

/** Points spread over the whole boundary of a prism: its side walls, and its two end faces. For sampled checks. */
export function prismSamples(prism: Prism, pose: Pose, perLoop: number, levels: number): Vector3[] {
  const out: Vector3[] = [];
  const outlines: Point2[][] = prism.loops.map((loop) => {
    const points: Point2[] = [];
    if ("circle" in loop) { for (let index = 0; index < perLoop; index += 1) { const angle = (2 * Math.PI * index) / perLoop; points.push([loop.circle.centre[0] + loop.circle.radius * Math.cos(angle), loop.circle.centre[1] + loop.circle.radius * Math.sin(angle)]); } return points; }
    const share = Math.max(2, Math.floor(perLoop / loop.corners.length));
    loop.corners.forEach((corner, index) => {
      const next = loop.corners[(index + 1) % loop.corners.length]!;
      for (let step = 0; step < share; step += 1) {
        const t = step / share;
        if (!corner.arc) { points.push([corner.at[0] + (next.at[0] - corner.at[0]) * t, corner.at[1] + (next.at[1] - corner.at[1]) * t]); continue; }
        const { centre, ccw } = corner.arc;
        const radius = Math.hypot(corner.at[0] - centre[0], corner.at[1] - centre[1]);
        const from = Math.atan2(corner.at[1] - centre[1], corner.at[0] - centre[0]);
        const to = Math.atan2(next.at[1] - centre[1], next.at[0] - centre[0]);
        const span = ((ccw ? to - from : from - to) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) || 2 * Math.PI;
        const angle = from + (ccw ? span : -span) * t;
        points.push([centre[0] + radius * Math.cos(angle), centre[1] + radius * Math.sin(angle)]);
      }
    });
    return points;
  });
  for (const outline of outlines) for (const point of outline) for (let level = 0; level <= levels; level += 1) out.push(place(pose, [point[0], point[1], prism.z0 + ((prism.z1 - prism.z0) * level) / levels]));
  // End faces: a grid over the outline's box, kept where it is in the material (even-odd over the sampled outlines).
  const all = outlines.flat();
  const min: Point2 = [Math.min(...all.map((p) => p[0])), Math.min(...all.map((p) => p[1]))]; const max: Point2 = [Math.max(...all.map((p) => p[0])), Math.max(...all.map((p) => p[1]))];
  const inside = (x: number, y: number): boolean => {
    let odd = false;
    for (const outline of outlines) for (let index = 0; index < outline.length; index += 1) {
      const a = outline[index]!; const b = outline[(index + 1) % outline.length]!;
      if ((a[1] > y) !== (b[1] > y) && x < a[0] + ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1])) odd = !odd;
    }
    return odd;
  };
  const cells = Math.max(4, Math.round(Math.sqrt(perLoop * 2)));
  for (let i = 0; i < cells; i += 1) for (let j = 0; j < cells; j += 1) {
    const x = min[0] + ((max[0] - min[0]) * (i + 0.5)) / cells; const y = min[1] + ((max[1] - min[1]) * (j + 0.5)) / cells;
    // The outlines are sampled polygons: keep a point only when it is clear of them, so that it is surely on the face.
    const margin = 0.05;
    if ([[0, 0], [margin, 0], [-margin, 0], [0, margin], [0, -margin]].every(([dx, dy]) => inside(x + dx!, y + dy!))) out.push(place(pose, [x, y, prism.z0]), place(pose, [x, y, prism.z1]));
  }
  return out;
}
