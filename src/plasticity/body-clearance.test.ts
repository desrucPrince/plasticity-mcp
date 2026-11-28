import assert from "node:assert/strict";
import { test } from "node:test";

import { UnsupportedClearanceBody, measurePolyhedronClearance, type ClearanceBodyInput, type Vector3 } from "./body-clearance.ts";
import { clearanceInputFromBody, measureBodyClearance, measureBodyClearancePairs } from "./body-clearance-measure.ts";
import type { NativeInterferencePairResult } from "./interference.ts";
import type { PlasticityRuntime, RuntimeState } from "./runtime.ts";

const LOOPS = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];
const NORMALS: Vector3[] = [[0, 0, -1], [0, 0, 1], [0, -1, 0], [1, 0, 0], [0, 1, 0], [-1, 0, 0]];

/** A box as a body of the runtime state: the shape the tool reads from Plasticity. */
function stateBox(id: number, min: Vector3, max: Vector3): RuntimeState["bodies"][number] {
  const corners: Vector3[] = [[min[0], min[1], min[2]], [max[0], min[1], min[2]], [max[0], max[1], min[2]], [min[0], max[1], min[2]], [min[0], min[1], max[2]], [max[0], min[1], max[2]], [max[0], max[1], max[2]], [min[0], max[1], max[2]]];
  const edgeIds = new Map<string, string>();
  const edges: Array<{ id: string; line: boolean; vertexIds: number[] }> = [];
  const faces = LOOPS.map((loop, index) => ({
    id: `f${index + 1}`, planar: true, normal: NORMALS[index]!,
    edgeIds: loop.map((a, at) => {
      const b = loop[(at + 1) % 4]!;
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      if (!edgeIds.has(key)) { edgeIds.set(key, `e${edges.length + 1}`); edges.push({ id: `e${edges.length + 1}`, line: true, vertexIds: [a + 100, b + 100] }); }
      return edgeIds.get(key)!;
    }),
  }));
  return { id, versionId: id, type: "Solid", name: null, boundsMm: { min, max }, faceIds: faces.map((face) => face.id), edgeIds: edges.map((edge) => edge.id), faces, edges, vertices: corners.map((positionMm, index) => ({ id: index + 100, positionMm, edgeIds: [], faceIds: [] })) } as unknown as RuntimeState["bodies"][number];
}

function box(min: Vector3, max: Vector3): ClearanceBodyInput { return clearanceInputFromBody(stateBox(1, min, max)); }

function state(...bodies: Array<RuntimeState["bodies"][number]>): RuntimeState {
  return { documentToken: "doc-1", revision: "r1", undoDepth: 0, redoDepth: 0, bodies } as unknown as RuntimeState;
}

test("measures face, edge and corner gaps between boxes with the closest features", () => {
  const first = box([0, 0, 0], [10, 10, 10]);
  const face = measurePolyhedronClearance(first, box([13, 2, 2], [20, 8, 8]));
  assert.equal(face.surfaceDistanceMm, 3);
  assert.equal(face.relation, "apart");
  assert.deepEqual([face.closestFeatures.first.type, face.closestFeatures.second.type], ["face", "vertex"]);
  assert.equal(face.closestPointsMm.first[0], 10);
  assert.equal(face.closestPointsMm.second[0], 13);

  const edge = measurePolyhedronClearance(first, box([13, 14, 2], [20, 20, 8]));
  assert.equal(edge.surfaceDistanceMm, 5);
  assert.equal(edge.closestPairKind, "edge-edge");

  const corner = measurePolyhedronClearance(first, box([12, 13, 16], [20, 20, 20]));
  assert.equal(corner.surfaceDistanceMm, 7);
  assert.deepEqual([corner.closestFeatures.first.type, corner.closestFeatures.second.type], ["vertex", "vertex"]);
  assert.deepEqual(corner.closestPointsMm, { first: [10, 10, 10], second: [12, 13, 16] });
});

test("tells contact, crossing boundaries and containment from separation", () => {
  const first = box([0, 0, 0], [10, 10, 10]);
  assert.equal(measurePolyhedronClearance(first, box([10, 0, 0], [20, 10, 10])).relation, "surfaces-in-contact");
  const crossing = measurePolyhedronClearance(first, box([5, 5, 5], [20, 20, 20]));
  assert.equal(crossing.surfaceDistanceMm, 0);
  assert.equal(crossing.relation, "surfaces-in-contact");
  const inner = measurePolyhedronClearance(box([2, 3, 4], [5, 6, 7]), first);
  assert.equal(inner.relation, "first-inside-second");
  assert.equal(inner.surfaceDistanceMm, 2);
  assert.equal(measurePolyhedronClearance(first, box([2, 3, 4], [5, 6, 7])).relation, "second-inside-first");
  // A gap at the kernel's resolution is contact; just above it is a gap.
  assert.equal(measurePolyhedronClearance(first, box([10.00001, 0, 0], [20, 10, 10])).relation, "surfaces-in-contact");
  assert.equal(measurePolyhedronClearance(first, box([10.00002, 0, 0], [20, 10, 10])).relation, "apart");
});

test("finds the crossing of two nearly parallel edges that their ends miss", () => {
  // Two wedges; the ridges cross at 1e-7 rad, 0.25 mm apart, far from every end.
  const wedge = (ridge: [Vector3, Vector3], side: Vector3): ClearanceBodyInput => {
    const [a, b] = ridge;
    const points: Vector3[] = [a, b, [a[0] - side[0], a[1] - side[1], a[2] + side[2]], [b[0] - side[0], b[1] - side[1], b[2] + side[2]], [a[0] + side[0], a[1] + side[1], a[2] + side[2]], [b[0] + side[0], b[1] + side[1], b[2] + side[2]]];
    const loops = [[0, 4, 2], [1, 3, 5], [0, 2, 3, 1], [0, 1, 5, 4], [2, 4, 5, 3]];
    const edges: ClearanceBodyInput["edges"] = [];
    const index = new Map<string, number>();
    const faces = loops.map((loop, at) => ({ id: `f${at}`, edges: loop.map((p, i) => {
      const q = loop[(i + 1) % loop.length]!;
      const key = p < q ? `${p}:${q}` : `${q}:${p}`;
      if (!index.has(key)) { index.set(key, edges.length); edges.push({ id: `e${edges.length}`, start: p, end: q }); }
      return index.get(key)!;
    }) }));
    return { vertices: points.map((positionMm, id) => ({ id, positionMm })), edges, faces };
  };
  const lower = wedge([[-1000, 0, 0], [1000, 0, 0]], [0, 5, -5]);
  const upper = wedge([[-3000, -0.0003, 0.25], [7000, 0.0007, 0.25]], [0, 5, 5]);
  const result = measurePolyhedronClearance(lower, upper);
  assert.equal(result.surfaceDistanceMm, 0.25);
  assert.equal(result.closestPairKind, "edge-edge");
  assert.ok(result.counts.exactEdgePairSolves > 0);
  assert.ok(Math.abs(result.closestPointsMm.first[0]) < 1e-6);
});

test("refuses bodies that are not closed flat-faced solids, with the reason", () => {
  const curved = stateBox(1, [0, 0, 0], [1, 1, 1]);
  curved.faces[2]!.planar = false;
  assert.throws(() => clearanceInputFromBody(curved), (error: unknown) => error instanceof UnsupportedClearanceBody && error.reason === "curved-face" && /f3/.test(error.message));
  const arc = stateBox(1, [0, 0, 0], [1, 1, 1]);
  arc.edges[0]!.line = false;
  assert.throws(() => clearanceInputFromBody(arc), (error: unknown) => error instanceof UnsupportedClearanceBody && error.reason === "curved-edge");
  const sheet = stateBox(1, [0, 0, 0], [1, 1, 1]);
  sheet.type = "Sheet";
  assert.throws(() => clearanceInputFromBody(sheet), (error: unknown) => error instanceof UnsupportedClearanceBody && error.reason === "not-a-solid");
  const open = box([0, 0, 0], [1, 1, 1]);
  open.faces.pop();
  assert.throws(() => measurePolyhedronClearance(open, box([3, 0, 0], [4, 1, 1])), (error: unknown) => error instanceof UnsupportedClearanceBody && error.reason === "open-boundary");
  const bent = box([0, 0, 0], [1, 1, 1]);
  bent.vertices[6]!.positionMm = [1, 1, 1.001];
  assert.throws(() => measurePolyhedronClearance(bent, box([3, 0, 0], [4, 1, 1])), (error: unknown) => error instanceof UnsupportedClearanceBody && error.reason === "face-not-planar");
});

test("measures pairs from the document state and leaves unsupported bodies unmeasured", () => {
  const cylinderLike = stateBox(9, [50, 0, 0], [60, 10, 10]);
  cylinderLike.faces[0]!.planar = false;
  const measured = measureBodyClearancePairs(state(stateBox(7, [0, 0, 0], [10, 10, 10]), stateBox(8, [10.4, 1, 1], [20, 9, 9]), cylinderLike), [{ firstBodyId: 7, secondBodyId: 8 }, { firstBodyId: 7, secondBodyId: 9 }]);
  assert.equal(measured[0]?.status, "clear");
  assert.ok(Math.abs(measured[0]!.minimumDistanceMm! - 0.4) < 1e-12);
  assert.equal(measured[1]?.status, "unsupported");
  assert.match(measured[1]!.reasons[0]!, /^curved-face: body 9/);
  assert.equal(measured[1]?.minimumDistanceMm, undefined);
  assert.throws(() => measureBodyClearancePairs(state(stateBox(7, [0, 0, 0], [1, 1, 1])), [{ firstBodyId: 7, secondBodyId: 8 }]), /Unknown current body/);
});

test("asks the kernel only for pairs in contact and reports touching, interfering and the minimum clearance", async () => {
  const current = state(stateBox(1, [0, 0, 0], [10, 10, 10]), stateBox(2, [10, 0, 0], [20, 10, 10]), stateBox(3, [5, 5, 5], [30, 30, 30]), stateBox(4, [0, 0, 10.3], [10, 10, 12]), stateBox(5, [2, 2, 2], [4, 4, 4]));
  const asked: unknown[] = [];
  const runtime = {
    async getState() { return current; },
    async readNative(_script: string, _names: string[], values: Array<{ pairs: Array<{ firstBodyId: number; secondBodyId: number }> }>) {
      asked.push(values[0]!.pairs);
      return values[0]!.pairs.map((pair): NativeInterferencePairResult => (pair.secondBodyId === 2
        ? { ...pair, outcome: "no-effect", clash: { firstAsTarget: { types: ["AbutNoClass"] }, secondAsTarget: { types: ["AbutNoClass"] } }, reversed: { outcome: "no-effect" } }
        : { ...pair, outcome: "intersection", intersectionBodies: [{ type: "SolidBody", faceCount: 6, boundsMm: { min: [5, 5, 5], max: [10, 10, 10] }, nativeCheckCodes: [], volumeM3: 125e-9 }] }));
    },
  } as unknown as PlasticityRuntime;
  const evidence = await measureBodyClearance(runtime, [2, 3, 4, 5].map((secondBodyId) => ({ firstBodyId: 1, secondBodyId })), "r1", "session-1", { minimumClearanceMm: 0.25 });
  assert.deepEqual(asked, [[{ firstBodyId: 1, secondBodyId: 2 }, { firstBodyId: 1, secondBodyId: 3 }, { firstBodyId: 1, secondBodyId: 5 }]]);
  const [touching, interfering, clear, inside] = evidence.pairs;
  assert.deepEqual([touching?.status, touching?.minimumDistanceMm, touching?.meetsMinimumClearance], ["touching", 0, false]);
  assert.deepEqual([interfering?.status, interfering?.minimumDistanceMm, interfering?.interference?.overlapVolumeMm3], ["interfering", 0, 125]);
  assert.equal(clear?.status, "clear");
  assert.ok(Math.abs(clear!.minimumDistanceMm! - 0.3) < 1e-12);
  assert.equal(clear?.meetsMinimumClearance, true);
  assert.equal(clear?.interference, undefined);
  assert.deepEqual([inside?.status, inside?.minimumDistanceMm, inside?.surfaceDistanceMm], ["interfering", 0, 2]);
  assert.ok(inside?.reasons.includes("second-inside-first"));
  assert.equal(evidence.contactToleranceMm, 1e-5);
  await assert.rejects(measureBodyClearance(runtime, [{ firstBodyId: 1, secondBodyId: 2 }], "r0", "session-1"), /Stale reference/);
});

test("keeps a contact pair unresolved when the kernel cannot decide", async () => {
  const current = state(stateBox(1, [0, 0, 0], [10, 10, 10]), stateBox(2, [10, 0, 0], [20, 10, 10]));
  const runtime = {
    async getState() { return current; },
    async readNative(_script: string, _names: string[], values: Array<{ pairs: Array<{ firstBodyId: number; secondBodyId: number }> }>) {
      return values[0]!.pairs.map((pair): NativeInterferencePairResult => ({ ...pair, outcome: "error", error: "kernel failure" }));
    },
  } as unknown as PlasticityRuntime;
  const evidence = await measureBodyClearance(runtime, [{ firstBodyId: 1, secondBodyId: 2 }], "r1", "session-1", { minimumClearanceMm: 1 });
  assert.equal(evidence.pairs[0]?.status, "contact-unresolved");
  assert.equal(evidence.pairs[0]?.minimumDistanceMm, undefined);
  assert.equal(evidence.pairs[0]?.meetsMinimumClearance, undefined);
});
