import assert from "node:assert/strict";
import { test } from "node:test";

import { UnsupportedClearanceBody, type Vector3 } from "./body-clearance.ts";
import { measureRoundClearance, type RoundBodyInput } from "./body-clearance-round.ts";
import { measureBodyClearancePairs, roundInputFromBody } from "./body-clearance-measure.ts";
import type { RuntimeState } from "./runtime.ts";

type StateBody = RuntimeState["bodies"][number];
const circle = (id: string, centre: Vector3, radius: number, normalZ: number) => ({ id, curveType: "Circle", line: false, circle: true, vertexIds: [], circleGeometry: { centerMm: centre, radiusMm: radius, normal: [0, 0, normalZ] as Vector3, reference: [1, 0, 0] as Vector3, startMm: [centre[0] + radius, centre[1], centre[2]] as Vector3, midpointMm: [centre[0] - radius, centre[1], centre[2]] as Vector3, endMm: [centre[0] + radius, centre[1], centre[2]] as Vector3 } });
const finish = (id: number, faces: any[], edges: any[], vertices: any[], min: Vector3, max: Vector3): StateBody => ({ id, versionId: id, type: "Solid", name: null, boundsMm: { min, max }, faceIds: faces.map((face) => face.id), edgeIds: edges.map((edge) => edge.id), faces, edges, vertices } as unknown as StateBody);

/** A pin along z as Plasticity describes it: two circle edges without vertices, two planes, one cylinder. */
function statePin(id: number, centre: [number, number], radius: number, z0: number, z1: number): StateBody {
  const edges = [circle("c0", [centre[0], centre[1], z0], radius, 1), circle("c1", [centre[0], centre[1], z1], radius, -1)];
  const faces = [
    { id: "bottom", surfaceType: "Plane", planar: true, normal: [0, 0, -1], radiusMm: null, axisOriginMm: null, axisDirection: null, edgeIds: ["c0"] },
    { id: "top", surfaceType: "Plane", planar: true, normal: [0, 0, 1], radiusMm: null, axisOriginMm: null, axisDirection: null, edgeIds: ["c1"] },
    { id: "side", surfaceType: "Cylinder", planar: false, normal: [1, 0, 0], radiusMm: radius, axisOriginMm: [centre[0], centre[1], z0], axisDirection: [0, 0, 1], edgeIds: ["c0", "c1"] },
  ];
  return finish(id, faces, edges, [], [centre[0] - radius, centre[1] - radius, z0], [centre[0] + radius, centre[1] + radius, z1]);
}

/** A square plate with one round through-hole at the origin. */
function statePlate(id: number, half: number, hole: number, z0: number, z1: number): StateBody {
  const corners: Vector3[] = [[-half, -half, z0], [half, -half, z0], [half, half, z0], [-half, half, z0], [-half, -half, z1], [half, -half, z1], [half, half, z1], [-half, half, z1]];
  const line = (name: string, a: number, b: number) => ({ id: name, curveType: "Line", line: true, circle: false, vertexIds: [a, b] });
  const edges: any[] = [0, 1, 2, 3].flatMap((i) => [line(`b${i}`, i, (i + 1) % 4), line(`t${i}`, 4 + i, 4 + (i + 1) % 4), line(`v${i}`, i, 4 + i)]);
  edges.push(circle("h0", [0, 0, z0], hole, 1), circle("h1", [0, 0, z1], hole, -1));
  const plane = (name: string, normal: Vector3, edgeIds: string[]) => ({ id: name, surfaceType: "Plane", planar: true, normal, radiusMm: null, axisOriginMm: null, axisDirection: null, edgeIds });
  const faces: any[] = [
    plane("bottom", [0, 0, -1], ["b0", "b1", "b2", "b3", "h0"]), plane("top", [0, 0, 1], ["t0", "t1", "t2", "t3", "h1"]),
    plane("s0", [0, -1, 0], ["b0", "t0", "v0", "v1"]), plane("s1", [1, 0, 0], ["b1", "t1", "v1", "v2"]), plane("s2", [0, 1, 0], ["b2", "t2", "v2", "v3"]), plane("s3", [-1, 0, 0], ["b3", "t3", "v3", "v0"]),
    { id: "bore", surfaceType: "Cylinder", planar: false, normal: [1, 0, 0], radiusMm: hole, axisOriginMm: [0, 0, z0], axisDirection: [0, 0, 1], edgeIds: ["h0", "h1"] },
  ];
  return finish(id, faces, edges, corners.map((positionMm, index) => ({ id: index, positionMm, edgeIds: [], faceIds: [] })), [-half, -half, z0], [half, half, z1]);
}

const measure = (first: StateBody, second: StateBody) => measureRoundClearance(roundInputFromBody(first), roundInputFromBody(second));
const state = (...bodies: StateBody[]): RuntimeState => ({ documentToken: "doc-1", revision: "r1", undoDepth: 0, redoDepth: 0, bodies } as unknown as RuntimeState);

test("a pin in a round hole reads the radial clearance, coaxial and off centre", () => {
  const plate = statePlate(1, 12, 5, 0, 8);
  const coaxial = measure(plate, statePin(2, [0, 0], 4.75, -3, 12));
  assert.ok(Math.abs(coaxial.surfaceDistanceMm - 0.25) < 1e-12);
  assert.equal(coaxial.relation, "apart");
  const offCentre = measure(plate, statePin(2, [0.1, 0.125], 4.75, 2, 6));
  assert.ok(Math.abs(offCentre.surfaceDistanceMm - (0.25 - Math.hypot(0.1, 0.125))) < 1e-12);
  // The closest points lie on the line from the hole axis through the pin axis.
  const [x, y] = offCentre.closestPointsMm.first;
  assert.ok(Math.abs(x! * 0.125 - y! * 0.1) < 1e-9);
  assert.equal(measure(plate, statePin(2, [0.25, 0], 4.75, 2, 6)).relation, "surfaces-in-contact");
  assert.equal(measure(plate, statePin(2, [0.5, 0], 4.75, 2, 6)).relation, "surfaces-in-contact");
});

test("pins against flat faces, against each other, and through a plate", () => {
  const plate = statePlate(1, 12, 5, 0, 8);
  // Standing on the plate beside the hole: every point of the rim is equally near.
  const standing = measure(statePin(2, [9, 9], 2, 8.4, 20), plate);
  assert.ok(Math.abs(standing.surfaceDistanceMm - 0.4) < 1e-12);
  // Beside the plate: cylinder side against a planar side face.
  const beside = measure(statePin(2, [15.5, 0], 3, 2, 6), plate);
  assert.ok(Math.abs(beside.surfaceDistanceMm - 0.5) < 1e-12);
  // Two parallel pins.
  const pair = measure(statePin(2, [0, 0], 3, 0, 10), statePin(3, [6, 8], 4, 5, 15));
  assert.ok(Math.abs(pair.surfaceDistanceMm - 3) < 1e-12);
  // End to end, shifted sideways: rim to rim.
  const rims = measure(statePin(2, [0, 0], 3, 0, 10), statePin(3, [10, 0], 3, 13, 20));
  assert.ok(Math.abs(rims.surfaceDistanceMm - 5) < 1e-12);
  // A thin pin through the solid part of the plate, clear of the hole and of every edge.
  const through = measure(statePin(2, [9, 9], 1, -5, 15), plate);
  assert.equal(through.surfaceDistanceMm, 0);
  assert.equal(through.relation, "surfaces-in-contact");
  // A small pin wholly inside a large one.
  assert.equal(measure(statePin(2, [0, 0], 1, 2, 4), statePin(3, [0.5, 0], 6, 0, 10)).relation, "first-inside-second");
  // A pin in the hole of the plate is not inside the plate.
  assert.equal(measure(statePin(2, [0, 0], 4, 2, 6), plate).relation, "apart");
});

test("the tool measures round bodies, keeps the flat path for flat pairs, and refuses other curved bodies", () => {
  const plate = statePlate(1, 12, 5, 0, 8);
  const pin = statePin(2, [0, 0], 4.75, -3, 12);
  const cone = statePin(3, [40, 0], 2, 0, 5);
  cone.faces[2]!.surfaceType = "Cone";
  const ellipse = statePin(4, [60, 0], 2, 0, 5);
  (ellipse.edges[0] as any).circle = false; (ellipse.edges[0] as any).curveType = "Ellipse";
  const measured = measureBodyClearancePairs(state(plate, pin, cone, ellipse), [{ firstBodyId: 1, secondBodyId: 2 }, { firstBodyId: 1, secondBodyId: 3 }, { firstBodyId: 2, secondBodyId: 4 }]);
  assert.equal(measured[0]?.status, "clear");
  assert.equal(measured[0]?.method, "round");
  assert.ok(Math.abs(measured[0]!.minimumDistanceMm! - 0.25) < 1e-12);
  assert.equal(measured[1]?.status, "unsupported");
  assert.match(measured[1]!.reasons.join(" "), /curved-face: body 3: .*Cone/);
  assert.equal(measured[2]?.status, "unsupported");
  assert.match(measured[2]!.reasons.join(" "), /curved-edge: body 4: .*Ellipse/);
});

test("refuses a cylinder face whose boundary is not made of circles about its axis and rulings", () => {
  const pin = roundInputFromBody(statePin(2, [0, 0], 3, 0, 10));
  const tilted: RoundBodyInput = { ...pin, faces: pin.faces.map((face) => (face.kind === "cylinder" ? { ...face, axisDirection: [0, 0.1, 1] as Vector3 } : face)) };
  assert.throws(() => measureRoundClearance(tilted, pin), (error: unknown) => error instanceof UnsupportedClearanceBody && error.reason === "unsupported-cylinder-boundary");
  const open: RoundBodyInput = { ...pin, faces: pin.faces.slice(0, 2) };
  assert.throws(() => measureRoundClearance(open, pin), (error: unknown) => error instanceof UnsupportedClearanceBody && error.reason === "open-boundary");
});
