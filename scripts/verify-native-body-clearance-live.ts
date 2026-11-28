#!/usr/bin/env node
// Live proof of plasticity_measure_body_clearance in a disposable Plasticity document.
//
// Bodies are built by the kernel (boxes joined by Boolean union, then rotated and moved), so the tool reads real
// B-Rep topology: merged faces, faces with holes, long edges. Each body is also known as a set of boxes under an exact
// rigid motion, and the exact reference (scripts/clearance-proof/exact.ts) gives the true distance of every pair.
// For each pair the script compares
//   - the tool's status and distance with the exact reference;
//   - the tool's status with the kernel's own interference check;
//   - the tool's closest points with the kernel's point-to-body distance (Eval.DistancesToPoints): each closest point
//     must be the reported distance from the other body, and no vertex of one body may be nearer to the other.
// The measurement must not change the document: revision and Undo depth are compared around it.

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import { discoverPlasticityTargets } from "../src/cdp/discovery.ts";
import { nativeFunction } from "../src/plasticity/native-function.ts";
import { PlasticityRuntime } from "../src/plasticity/runtime.ts";
import { type LocalBody, type Placement, commonScale, convexBody, convexPiece, placePieces, polycube, randomSource, toToolInput } from "./clearance-proof/bodies.ts";
import { fractionToNumber, unionTruth } from "./clearance-proof/exact.ts";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const UNIT = 20; // local units per millimetre: every size is a multiple of 0.05 mm
const CONTACT_TOLERANCE_MM = 1e-5;
const DISTANCE_TOLERANCE_MM = 1e-7;
const KERNEL_TOLERANCE_MM = 2e-5;

interface Options { help: boolean; target?: string; allow: boolean; output?: string; scenes: number; bodies: number; seed: number }

export function parseBodyClearanceLiveArgs(argv: string[]): Options {
  const options: Options = { help: argv.length === 0, allow: false, scenes: 3, bodies: 40, seed: 1 };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    const value = (): string => { const next = argv[++index]; if (!next) throw new Error(`${argument} requires a value`); return next; };
    if (argument === "--help") options.help = true;
    else if (argument === "--allow-disposable-mutations") options.allow = true;
    else if (argument === "--target") options.target = value();
    else if (argument === "--output") options.output = value();
    else if (argument === "--scenes") options.scenes = Number(value());
    else if (argument === "--bodies") options.bodies = Number(value());
    else if (argument === "--seed") options.seed = Number(value());
    else throw new Error(`Unknown argument: ${String(argument)}`);
  }
  if (options.help) return options;
  if (!options.target) throw new Error("Live body-clearance acceptance requires --target with an explicit window ID");
  if (!options.allow) throw new Error("Live body-clearance acceptance requires --allow-disposable-mutations");
  if (!options.output) throw new Error("Live body-clearance acceptance requires --output with a new directory");
  if (!Number.isInteger(options.scenes) || options.scenes < 0 || !Number.isInteger(options.bodies) || options.bodies < 2 || options.bodies > 64) throw new Error("--scenes needs a whole number, --bodies 2 to 64");
  return options;
}

const HELP = `Usage:
  node scripts/verify-native-body-clearance-live.ts --target ID --allow-disposable-mutations --output NEW_DIRECTORY [--scenes 3] [--bodies 40] [--seed 1]

Needs PLASTICITY_CDP_URL of an isolated Plasticity. Refuses a document that is not empty.
Builds disposable bodies, measures every pair, deletes the bodies, and writes evidence.json.`;

interface Entity { name: string; local: LocalBody; placement: Placement; boxes: Array<{ originMm: number[]; sizeMm: number[] }>; chamfer?: { ends: [number[], number[]]; distanceMm: number }; bodyId?: number }
interface Group { entities: Entity[]; q: Placement["q"]; t: [number, number, number] }

type Random = ReturnType<typeof randomSource>;

/** A shape as grid planes (in local units) and a fill rule; every shape is one face-connected lump. */
function shape(kind: string, random: Random): { xs: bigint[]; ys: bigint[]; zs: bigint[]; filled: (i: number, j: number, k: number) => boolean } {
  const step = (min: number, max: number): bigint => BigInt(random.int(min * UNIT, max * UNIT));
  const planes = (count: number, min: number, max: number): bigint[] => { const out = [0n]; for (let index = 0; index < count; index += 1) out.push(out[index]! + step(min, max)); return out; };
  switch (kind) {
    case "box": return { xs: planes(1, 3, 20), ys: planes(1, 3, 20), zs: planes(1, 3, 20), filled: () => true };
    case "L": return { xs: planes(2, 3, 12), ys: planes(1, 3, 15), zs: planes(2, 3, 12), filled: (i, _j, k) => !(i === 1 && k === 1) };
    case "U": return { xs: planes(3, 3, 9), ys: planes(1, 3, 15), zs: planes(2, 3, 10), filled: (i, _j, k) => k === 0 || i !== 1 };
    case "T": return { xs: planes(3, 3, 9), ys: planes(1, 3, 15), zs: planes(2, 3, 10), filled: (i, _j, k) => k === 1 || i === 1 };
    case "plus": return { xs: planes(3, 3, 8), ys: planes(3, 3, 8), zs: planes(1, 3, 10), filled: (i, j) => i === 1 || j === 1 };
    case "frame": return { xs: planes(3, 3, 9), ys: planes(3, 3, 9), zs: planes(1, 3, 12), filled: (i, j) => !(i === 1 && j === 1) };
    case "pocket": return { xs: planes(3, 3, 9), ys: planes(3, 3, 9), zs: planes(2, 2, 8), filled: (i, j, k) => k === 0 || !(i === 1 && j === 1) };
    case "steps": return { xs: planes(3, 3, 8), ys: planes(1, 3, 15), zs: planes(3, 2, 6), filled: (i, _j, k) => k <= i };
    case "comb": return { xs: planes(5, 2, 6), ys: planes(1, 3, 12), zs: planes(2, 3, 10), filled: (i, _j, k) => k === 0 || i % 2 === 0 };
    default: return { xs: planes(3, 3, 8), ys: planes(1, 3, 15), zs: planes(3, 3, 7), filled: (i, _j, k) => (k === 0 && i <= 1) || (i === 1) || (k === 2 && i >= 1) };
  }
}

const SHAPES = ["box", "box", "L", "U", "T", "plus", "frame", "pocket", "steps", "comb", "Z", "chamfer", "chamfer"] as const;

function entity(name: string, xs: bigint[], ys: bigint[], zs: bigint[], filled: (i: number, j: number, k: number) => boolean): Entity {
  const local = polycube(xs, ys, zs, filled, true);
  const boxes = local.pieces.map((piece) => {
    const min = [0, 1, 2].map((axis) => Math.min(...piece.vertices.map((vertex) => Number(vertex[axis]))));
    const max = [0, 1, 2].map((axis) => Math.max(...piece.vertices.map((vertex) => Number(vertex[axis]))));
    return { originMm: min.map((value) => value / UNIT), sizeMm: max.map((value, axis) => (value - min[axis]!) / UNIT) };
  });
  return { name, local, placement: { q: [1n, 0n, 0n, 0n], unitDen: BigInt(UNIT), t: [0n, 0n, 0n], tDen: BigInt(UNIT) }, boxes };
}

/** A box with one top edge chamfered: a sloped face that is parallel to no axis, cut by the kernel's own chamfer. */
function chamferEntity(name: string, random: Random): Entity {
  const X = BigInt(random.int(6 * UNIT, 20 * UNIT)); const Y = BigInt(random.int(4 * UNIT, 20 * UNIT)); const Z = BigInt(random.int(6 * UNIT, 20 * UNIT));
  const c = BigInt(random.int(UNIT, 4 * UNIT));
  const profile: Array<[bigint, bigint]> = [[0n, 0n], [X, 0n], [X, Z - c], [X - c, Z], [0n, Z]];
  const vertices = [...profile.map(([x, z]) => [x, 0n, z] as [bigint, bigint, bigint]), ...profile.map(([x, z]) => [x, Y, z] as [bigint, bigint, bigint])];
  const local = convexBody(convexPiece(vertices, [[0, 1, 2, 3, 4], [5, 9, 8, 7, 6], [0, 5, 6, 1], [1, 6, 7, 2], [2, 7, 8, 3], [3, 8, 9, 4], [4, 9, 5, 0]]));
  const mm = (value: bigint): number => Number(value) / UNIT;
  return { name, local, placement: { q: [1n, 0n, 0n, 0n], unitDen: BigInt(UNIT), t: [0n, 0n, 0n], tDen: BigInt(UNIT) }, boxes: [{ originMm: [0, 0, 0], sizeMm: [mm(X), mm(Y), mm(Z)] }], chamfer: { ends: [[mm(X), 0, mm(Z)], [mm(X), mm(Y), mm(Z)]], distanceMm: mm(c) } };
}

function boxEntity(name: string, min: number[], max: number[]): Entity {
  const at = (values: number[], axis: number): bigint => BigInt(Math.round(values[axis]! * UNIT));
  return entity(name, [at(min, 0), at(max, 0)], [at(min, 1), at(max, 1)], [at(min, 2), at(max, 2)], () => true);
}

function randomQuaternion(random: Random): Placement["q"] {
  if (random.chance(0.15)) return [1n, 0n, 0n, 0n];
  for (;;) {
    const size = random.pick([2, 5, 12]);
    const q = [random.int(1, size), random.int(-size, size), random.int(-size, size), random.int(-size, size)].map(BigInt) as Placement["q"];
    if (q[1] !== 0n || q[2] !== 0n || q[3] !== 0n) return q;
  }
}

function setPlacement(group: Group): void {
  for (const item of group.entities) item.placement = { q: group.q, unitDen: BigInt(UNIT), t: group.t.map((value) => BigInt(Math.round(value * UNIT))) as Placement["t"], tDen: BigInt(UNIT) };
}

/** Pairs whose fit is known by design: the cases the tool exists for. */
function designedGroups(random: Random): Array<{ group: Group; pairs: Array<{ first: string; second: string; expected: string; distanceMm?: number; overlapVolumeMm3?: number }> }> {
  const out: ReturnType<typeof designedGroups> = [];
  const add = (entities: Entity[], pairs: Array<{ first: string; second: string; expected: string; distanceMm?: number; overlapVolumeMm3?: number }>): void => {
    for (const rotated of [false, true]) {
      const copies = entities.map((item) => ({ ...item, name: `${item.name}${rotated ? " rotated" : ""}` }));
      const group: Group = { entities: copies, q: rotated ? randomQuaternion(random) : [1n, 0n, 0n, 0n], t: [out.length * 150 + 300, rotated ? 200 : -200, 0] };
      out.push({ group, pairs: pairs.map((pair) => ({ ...pair, first: `${pair.first}${rotated ? " rotated" : ""}`, second: `${pair.second}${rotated ? " rotated" : ""}` })) });
    }
  };
  // A peg in a square through-hole: side clearances 0.2, 0.35, 0.25, 0.5.
  add([entity("frame", [0n, 100n, 300n, 400n], [0n, 100n, 300n, 400n], [0n, 200n], (i, j) => !(i === 1 && j === 1)), boxEntity("peg", [5.2, 5.25, -3], [14.65, 14.5, 14])],
    [{ first: "frame", second: "peg", expected: "clear", distanceMm: 0.2 }]);
  // A block in a blind pocket: side clearance 0.15 all round, 0.3 above the floor.
  add([entity("pocketed", [0n, 80n, 280n, 360n], [0n, 80n, 280n, 360n], [0n, 60n, 200n], (i, j, k) => k === 0 || !(i === 1 && j === 1)), boxEntity("insert", [4.15, 4.15, 3.3], [13.85, 13.85, 12])],
    [{ first: "pocketed", second: "insert", expected: "clear", distanceMm: 0.15 }]);
  // Two combs: finger gaps 0.25 and 0.4, tip gap 0.3, top gap 0.5.
  add([entity("comb A", [0n, 80n, 240n, 320n, 480n, 560n], [0n, 200n], [0n, 60n, 260n], (i, _j, k) => k === 0 || i % 2 === 0),
    entity("comb B", [85n, 232n, 325n, 472n], [40n, 240n], [66n, 270n, 330n], (i, _j, k) => k === 1 || i % 2 === 0)],
    [{ first: "comb A", second: "comb B", expected: "clear", distanceMm: 0.25 }]);
  // Contact without shared volume: on a face, along an edge, at a corner.
  add([boxEntity("base", [0, 0, 0], [10, 10, 10]), boxEntity("on face", [10, 2, 2], [18, 8, 8]), boxEntity("on edge", [-6, -6, 1], [0, 0, 9]), boxEntity("on corner", [10, 10, 10], [14, 14, 14])],
    [{ first: "base", second: "on face", expected: "touching" }, { first: "base", second: "on edge", expected: "touching" }, { first: "base", second: "on corner", expected: "touching" }]);
  // Shared volume: a 4 x 5 x 6 overlap, and a block wholly inside another.
  add([boxEntity("solid", [0, 0, 0], [20, 20, 20]), boxEntity("cuts in", [16, 15, 14], [30, 30, 30]), boxEntity("inside", [5, 6, 7], [8, 10, 12]), boxEntity("inside too", [12, 3, 4], [15, 7, 9])],
    [{ first: "solid", second: "cuts in", expected: "interfering", overlapVolumeMm3: 120 }, { first: "solid", second: "inside", expected: "interfering", overlapVolumeMm3: 60 }, { first: "inside too", second: "solid", expected: "interfering", overlapVolumeMm3: 60 }]);
  // Gaps of 0.05 mm at a face, 0.05 mm steps on two and three axes.
  add([boxEntity("datum", [0, 0, 0], [10, 10, 10]), boxEntity("face gap", [10.05, 1, 1], [15, 9, 9]), boxEntity("edge gap", [-5, -5.2, 0], [-0.15, -0.2, 10]), boxEntity("corner gap", [10.1, 10.2, 10.2], [13, 13, 13])],
    [{ first: "datum", second: "face gap", expected: "clear", distanceMm: 0.05 }, { first: "datum", second: "edge gap", expected: "clear", distanceMm: 0.25 }, { first: "datum", second: "corner gap", expected: "clear", distanceMm: 0.3 }]);
  return out;
}

interface Live { client: Client; runtime: PlasticityRuntime; revision: string; undoDepth: number; mutations: number; ids: Set<number> }

async function main(): Promise<void> {
  const options = parseBodyClearanceLiveArgs(process.argv.slice(2));
  if (options.help) { console.log(HELP); return; }
  const endpoint = process.env.PLASTICITY_CDP_URL;
  if (!endpoint) throw new Error("PLASTICITY_CDP_URL of an isolated Plasticity is required");
  const output = resolve(options.output!);
  await mkdir(output, { recursive: false, mode: 0o700 });
  const evidence: Record<string, any> = { schemaVersion: 1, startedAt: new Date().toISOString(), targetId: options.target, options: { scenes: options.scenes, bodies: options.bodies, seed: options.seed }, tolerancesMm: { distance: DISTANCE_TOLERANCE_MM, kernel: KERNEL_TOLERANCE_MM }, scenes: [], failures: [] as string[] };
  const fail = (message: string): void => { if (evidence.failures.length < 200) evidence.failures.push(message); console.error(`FAIL ${message}`); };

  const transport = new StdioClientTransport({
    command: process.execPath, args: [join(projectRoot, "scripts", "run-server.ts")], cwd: projectRoot,
    env: Object.fromEntries(["PATH", "HOME", "TMPDIR", "PLASTICITY_CDP_URL"].flatMap((key) => (typeof process.env[key] === "string" ? [[key, process.env[key]!]] : []))), stderr: "pipe",
  });
  const client = new Client({ name: "plasticity-body-clearance-live", version: "1.0.0" });
  await client.connect(transport);
  const target = (await discoverPlasticityTargets(endpoint)).find((item) => item.id === options.target);
  if (!target) throw new Error("Explicit Plasticity target was not found");
  const runtime = await PlasticityRuntime.connect(target);
  try {
    const initial = await call(client, "plasticity_connect", { targetId: options.target });
    if (initial.bodies.length !== 0) throw new Error("Refusing disposable mutations in a document that is not empty");
    const tool = (await client.listTools()).tools.find((item) => item.name === "plasticity_measure_body_clearance");
    if (tool?.annotations?.readOnlyHint !== true) fail("plasticity_measure_body_clearance is not registered read-only");
    const live: Live = { client, runtime, revision: initial.revision, undoDepth: initial.undoDepth, mutations: 0, ids: new Set() };
    const random = randomSource(options.seed);

    // Scene 0: the designed fits.
    const designed = designedGroups(random);
    evidence.scenes.push(await runScene(live, "designed fits", designed.map((item) => item.group), designed.flatMap((item) => item.pairs), fail));
    for (let scene = 1; scene <= options.scenes; scene += 1) {
      const groups: Group[] = [];
      const spread = 20 * Math.cbrt(options.bodies);
      for (let index = 0; index < options.bodies; index += 1) {
        const kind = random.pick(SHAPES);
        const label = `s${scene} ${kind} ${index + 1}`;
        let made: Entity;
        if (kind === "chamfer") made = chamferEntity(label, random);
        else { const { xs, ys, zs, filled } = shape(kind, random); made = entity(label, xs, ys, zs, filled); }
        const at = (): number => Math.round(random.next() * spread * UNIT) / UNIT;
        groups.push({ entities: [made], q: randomQuaternion(random), t: [at(), at(), at()] });
      }
      evidence.scenes.push(await runScene(live, `random scene ${scene}`, groups, undefined, fail));
    }
    evidence.mutations = live.mutations;
    evidence.completedAt = new Date().toISOString();
    evidence.ok = evidence.failures.length === 0;
    await writeFile(join(output, "evidence.json"), `${JSON.stringify(evidence, null, 2)}\n`, { flag: "wx" });
    console.log(JSON.stringify({ ok: evidence.ok, failures: evidence.failures.length, scenes: evidence.scenes.map((scene: any) => scene.summary), evidence: join(output, "evidence.json") }, null, 2));
    if (!evidence.ok) process.exitCode = 1;
  } catch (error) {
    evidence.failure = String((error as Error)?.stack ?? error).slice(0, 4000);
    await writeFile(join(output, "failure.json"), `${JSON.stringify(evidence, null, 2)}\n`, { flag: "wx" }).catch(() => {});
    throw error;
  } finally {
    runtime.close();
    await client.close().catch(() => {});
  }
}

async function runScene(live: Live, name: string, groups: Group[], designed: Array<{ first: string; second: string; expected: string; distanceMm?: number; overlapVolumeMm3?: number }> | undefined, fail: (message: string) => void): Promise<Record<string, any>> {
  const began = Date.now();
  const edit = async (tool: string, args: Record<string, unknown>): Promise<any> => {
    const state = await call(live.client, tool, { ...args, intent: "Disposable body-clearance acceptance", revision: live.revision });
    live.revision = state.revision; live.undoDepth = state.undoDepth; live.mutations += 1;
    live.ids = new Set<number>(state.groups.flatMap((entry: { bodyIds: number[] }) => entry.bodyIds));
    return state;
  };
  // Build: boxes at local coordinates, one union per body, then one rotation and one move per group.
  const entities: Entity[] = [];
  for (const group of groups) {
    setPlacement(group);
    for (const item of group.entities) {
      const ids: number[] = [];
      for (const box of item.boxes) {
        const before = live.ids;
        await edit("plasticity_create_box", { originMm: box.originMm, sizeMm: box.sizeMm });
        const added = [...live.ids].filter((id) => !before.has(id));
        if (added.length !== 1) throw new Error(`${item.name}: a box did not add exactly one body`);
        ids.push(added[0]!);
      }
      if (ids.length > 1) await edit("plasticity_boolean", { targetIds: [ids[0]], toolIds: ids.slice(1), operation: "union" });
      item.bodyId = ids[0]!;
      if (item.chamfer) {
        const detail = (await call(live.client, "plasticity_body_info", { id: item.bodyId })).body;
        const position = new Map<number, number[]>(detail.vertices.map((vertex: any) => [vertex.id, vertex.positionMm]));
        const near = (p: number[], q: number[]): boolean => Math.hypot(p[0]! - q[0]!, p[1]! - q[1]!, p[2]! - q[2]!) < 1e-6;
        const edge = detail.edges.find((candidate: any) => candidate.vertexIds.length === 2 && item.chamfer!.ends.every((end) => candidate.vertexIds.some((id: number) => near(position.get(id)!, end))));
        if (!edge) throw new Error(`${item.name}: the edge to chamfer was not found`);
        await edit("plasticity_chamfer", { id: item.bodyId, edgeIds: [edge.id], distanceMm: item.chamfer.distanceMm });
        if (!live.ids.has(item.bodyId)) throw new Error(`${item.name}: the chamfer changed the body ID`);
      }
      entities.push(item);
    }
    const ids = group.entities.map((item) => item.bodyId!);
    const [w, x, y, z] = group.q.map(Number) as [number, number, number, number];
    const length = Math.hypot(x, y, z);
    if (length > 0) await edit("plasticity_rotate", { ids, pivotMm: [0, 0, 0], axis: [x / length, y / length, z / length], degrees: (2 * Math.atan2(length, w) * 180) / Math.PI });
    if (group.t.some((value) => value !== 0)) await edit("plasticity_move", { ids, deltaMm: group.t });
  }

  // The kernel's bodies must be the bodies of the exact model: same vertices, within the kernel's own rounding.
  const info = new Map<number, any>();
  let placementErrorMm = 0;
  for (const item of entities) {
    const detail = (await call(live.client, "plasticity_body_info", { id: item.bodyId })).body;
    info.set(item.bodyId!, detail);
    const expected = toToolInput(item.local, item.placement).vertices.map((vertex) => vertex.positionMm);
    if (detail.type !== "Solid" || detail.vertices.length !== expected.length) { fail(`${item.name}: the kernel body has ${detail.vertices?.length} vertices, the model ${expected.length}`); continue; }
    for (const vertex of detail.vertices) {
      const nearest = Math.min(...expected.map((point) => Math.hypot(point[0] - vertex.positionMm[0], point[1] - vertex.positionMm[1], point[2] - vertex.positionMm[2])));
      placementErrorMm = Math.max(placementErrorMm, nearest);
    }
    if (detail.faces.length !== item.local.faces.length || detail.edges.length !== item.local.edges.length) fail(`${item.name}: kernel topology ${detail.faces.length} faces, ${detail.edges.length} edges; model ${item.local.faces.length}, ${item.local.edges.length}`);
  }
  if (placementErrorMm > 1e-6) fail(`${name}: kernel vertices are up to ${placementErrorMm} mm from the exact model`);

  // Every pair, or the designed ones.
  const byName = new Map(entities.map((item) => [item.name, item]));
  const pairs: Array<{ a: Entity; b: Entity; design?: { expected: string; distanceMm?: number; overlapVolumeMm3?: number } }> = [];
  if (designed) for (const pair of designed) pairs.push({ a: byName.get(pair.first)!, b: byName.get(pair.second)!, design: pair });
  else for (let i = 0; i < entities.length; i += 1) for (let j = i + 1; j < entities.length; j += 1) pairs.push((i + j) % 2 === 0 ? { a: entities[i]!, b: entities[j]! } : { a: entities[j]!, b: entities[i]! });

  const before = await status(live);
  const results: any[] = [];
  for (let offset = 0; offset < pairs.length; offset += 64) {
    const chunk = pairs.slice(offset, offset + 64);
    const evidence = await call(live.client, "plasticity_measure_body_clearance", { pairs: chunk.map((pair) => ({ firstBodyId: pair.a.bodyId, secondBodyId: pair.b.bodyId })), revision: live.revision });
    if (evidence.measurementSource !== "native-brep" || evidence.pairs.length !== chunk.length) fail(`${name}: unexpected evidence shape`);
    results.push(...evidence.pairs);
  }
  const after = await status(live);
  if (after.revision !== before.revision || after.undoDepth !== before.undoDepth || after.redoDepth !== before.redoDepth || JSON.stringify(after.ids) !== JSON.stringify(before.ids)) fail(`${name}: the measurement changed the document`);

  // The kernel's interference answer for every pair.
  const kernel: any[] = [];
  for (let offset = 0; offset < pairs.length; offset += 8) {
    const chunk = pairs.slice(offset, offset + 8);
    kernel.push(...(await call(live.client, "plasticity_check_interference", { pairs: chunk.map((pair) => ({ firstBodyId: pair.a.bodyId, secondBodyId: pair.b.bodyId })), revision: live.revision })).pairs);
  }

  // Kernel point-to-body distances: every vertex of every other measured body, and both closest points of each clear pair.
  const queries = new Map<number, number[]>();
  const slots = new Map<string, number>();
  const ask = (bodyId: number, key: string, point: number[]): void => {
    const list = queries.get(bodyId) ?? [];
    queries.set(bodyId, list);
    slots.set(`${bodyId}|${key}`, list.length / 3);
    list.push(...point);
  };
  pairs.forEach((pair, index) => {
    const result = results[index];
    if (result?.status !== "clear") return;
    ask(pair.b.bodyId!, `w${index}`, result.closestPointsMm.first);
    ask(pair.a.bodyId!, `w${index}`, result.closestPointsMm.second);
    for (const [from, to] of [[pair.a, pair.b], [pair.b, pair.a]] as const) info.get(from.bodyId!).vertices.forEach((vertex: any) => { if (!slots.has(`${to.bodyId}|v${from.bodyId}:${vertex.id}`)) ask(to.bodyId!, `v${from.bodyId}:${vertex.id}`, vertex.positionMm); });
  });
  const kernelDistances = new Map<number, number[]>();
  for (const [bodyId, points] of queries) {
    for (let offset = 0; offset < points.length; offset += 3 * 2000) {
      const part = await pointDistances(live.runtime, bodyId, points.slice(offset, offset + 3 * 2000));
      kernelDistances.set(bodyId, [...(kernelDistances.get(bodyId) ?? []), ...part]);
    }
  }
  const kernelAt = (bodyId: number, key: string): number => kernelDistances.get(bodyId)![slots.get(`${bodyId}|${key}`)!]!;

  const summary = { name, bodies: entities.length, pairs: pairs.length, clear: 0, touching: 0, interfering: 0, unresolved: 0, unsupported: 0, nearThreshold: 0, maxDistanceErrorMm: 0, maxWitnessErrorMm: 0, vertexBoundChecks: 0, minVertexBoundSlackMm: Infinity, smallestGapMm: Infinity, largestGapMm: 0, placementErrorMm, closestPairKinds: {} as Record<string, number>, seconds: 0 };
  const records: any[] = [];
  pairs.forEach((pair, index) => {
    const label = `${pair.a.name} / ${pair.b.name}`;
    const result = results[index];
    const scale = commonScale(pair.a.placement, pair.b.placement);
    const truth = unionTruth(placePieces(pair.a.local, pair.a.placement, scale), placePieces(pair.b.local, pair.b.placement, scale));
    const exact = Math.sqrt(fractionToNumber({ n: truth.distanceSquared.n, d: truth.distanceSquared.d * scale * scale }));
    const expected = truth.overlap ? "interfering" : exact === 0 ? "touching" : "clear";
    const record: Record<string, any> = { first: pair.a.name, second: pair.b.name, exact: { relation: expected, distanceMm: exact }, tool: { status: result?.status, minimumDistanceMm: result?.minimumDistanceMm, surfaceDistanceMm: result?.surfaceDistanceMm, kind: result?.closestPairKind, reasons: result?.reasons }, kernel: { status: kernel[index]?.status, overlapVolumeMm3: kernel[index]?.overlapVolumeMm3 } };
    records.push(record);
    if (pair.design) {
      if (pair.design.expected !== expected) fail(`${label}: designed as ${pair.design.expected}, the exact reference says ${expected}`);
      if (pair.design.distanceMm !== undefined && Math.abs(pair.design.distanceMm - exact) > 1e-12) fail(`${label}: designed gap ${pair.design.distanceMm}, the exact reference says ${exact}`);
      if (pair.design.overlapVolumeMm3 !== undefined && !(Math.abs((result?.interference?.overlapVolumeMm3 ?? NaN) - pair.design.overlapVolumeMm3) < 1e-6)) fail(`${label}: overlap volume ${result?.interference?.overlapVolumeMm3}, designed ${pair.design.overlapVolumeMm3}`);
    }
    if (!result) { fail(`${label}: no result`); return; }
    if (result.status === "unsupported") { summary.unsupported += 1; fail(`${label}: unsupported (${result.reasons.join("; ")})`); return; }
    if (result.status === "contact-unresolved") summary.unresolved += 1;
    summary.closestPairKinds[result.closestPairKind] = (summary.closestPairKinds[result.closestPairKind] ?? 0) + 1;
    const nearThreshold = !truth.overlap && exact > 0 && exact < 3 * CONTACT_TOLERANCE_MM;
    if (nearThreshold) summary.nearThreshold += 1;
    else if (result.status !== expected) fail(`${label}: tool says ${result.status}, the exact reference says ${expected} (${exact} mm)`);
    if (expected === "clear") { summary.smallestGapMm = Math.min(summary.smallestGapMm, exact); summary.largestGapMm = Math.max(summary.largestGapMm, exact); }
    if (!truth.overlap) {
      const error = Math.abs(result.surfaceDistanceMm - exact);
      summary.maxDistanceErrorMm = Math.max(summary.maxDistanceErrorMm, error);
      if (!(error <= DISTANCE_TOLERANCE_MM)) fail(`${label}: distance ${result.surfaceDistanceMm}, exact ${exact}`);
    }
    // Kernel interference must agree.
    const kernelStatus = kernel[index]?.status;
    if (result.status === "clear" || result.status === "touching") { if (kernelStatus !== "no-volumetric-interference") fail(`${label}: tool says ${result.status}, the kernel interference check says ${kernelStatus}`); }
    else if (result.status === "interfering" && kernelStatus !== "interfere") fail(`${label}: tool says interfering, the kernel interference check says ${kernelStatus}`);
    if (result.status === "clear") {
      summary.clear += 1;
      const d = result.minimumDistanceMm;
      for (const [bodyId, side] of [[pair.b.bodyId!, "first"], [pair.a.bodyId!, "second"]] as const) {
        const witness = kernelAt(bodyId, `w${index}`);
        summary.maxWitnessErrorMm = Math.max(summary.maxWitnessErrorMm, Math.abs(witness - d));
        if (!(Math.abs(witness - d) <= KERNEL_TOLERANCE_MM)) fail(`${label}: the kernel puts the ${side} closest point ${witness} mm from the other body, the tool says ${d}`);
      }
      for (const [from, to] of [[pair.a, pair.b], [pair.b, pair.a]] as const) for (const vertex of info.get(from.bodyId!).vertices) {
        const slack = kernelAt(to.bodyId!, `v${from.bodyId}:${vertex.id}`) - d;
        summary.vertexBoundChecks += 1;
        summary.minVertexBoundSlackMm = Math.min(summary.minVertexBoundSlackMm, slack);
        if (!(slack >= -KERNEL_TOLERANCE_MM)) fail(`${label}: vertex ${vertex.id} of ${from.name} is ${-slack} mm nearer to ${to.name} than the reported minimum ${d}`);
      }
    } else if (result.status === "touching") summary.touching += 1;
    else if (result.status === "interfering") summary.interfering += 1;
  });

  await edit("plasticity_delete", { ids: entities.map((item) => item.bodyId!) });
  if ((await status(live)).ids.length !== 0) fail(`${name}: cleanup left bodies in the document`);
  summary.seconds = (Date.now() - began) / 1000;
  console.error(`${name}: ${JSON.stringify(summary)}`);
  return { summary, pairs: records.length <= 200 ? records : records.filter((record) => record.exact.relation !== "clear" || record.exact.distanceMm < 2).slice(0, 400) };
}

async function status(live: Live): Promise<{ revision: string; undoDepth: number; redoDepth: number; ids: number[] }> {
  const ids: number[] = [];
  let state = await call(live.client, "plasticity_status", { bodyLimit: 200 });
  const first = state;
  for (;;) {
    ids.push(...state.bodies.map((body: { id: number }) => body.id));
    const next = state.bodyPagination?.nextOffset;
    if (typeof next !== "number") break;
    state = await call(live.client, "plasticity_status", { bodyOffset: next, bodyLimit: 200, expectedRevision: first.revision });
  }
  return { revision: first.revision, undoDepth: first.undoDepth, redoDepth: first.redoDepth, ids: ids.sort((a, b) => a - b) };
}

/** The kernel's distance from points to a whole body (Eval.DistancesToPoints), in millimetres. A read: no body changes. */
async function pointDistances(runtime: PlasticityRuntime, bodyId: number, pointsMm: number[]): Promise<number[]> {
  const result = await runtime.readNative<{ distancesMm: number[]; errors: number[] }>(nativeFunction`async function (pk_default, args) {
    const kernel = pk_default?.a ?? pk_default;
    const matches = [];
    for (const [versionId, item] of nativeApi.geo.geometryModel) if (nativeApi.db.lookupStableId(versionId) === args.bodyId) matches.push(item);
    if (matches.length !== 1) throw new Error('Requested body is unavailable');
    const count = args.pointsMm.length / 3;
    const answer = new kernel.Eval(kernel.Context.Get()).DistancesToPoints(Int32Array.of(matches[0].model.Id()), Float64Array.from(args.pointsMm, value => value / 1000), Int32Array.of(0, count));
    return { distancesMm: Array.from(answer.distances, value => Number(value) * 1000), errors: Array.from(answer.errors ?? [], Number) };
  }`, ["pk_default"], [{ bodyId, pointsMm }], 60_000);
  if (result.distancesMm.length !== pointsMm.length / 3 || result.errors.some((code) => code !== 0)) throw new Error("The kernel range read failed");
  return result.distancesMm;
}

async function call(client: Client, name: string, args: Record<string, unknown>): Promise<any> {
  const response: any = await client.callTool({ name, arguments: args });
  const text = response.content?.find((entry: any) => entry?.type === "text")?.text;
  if (typeof text !== "string") throw new Error(`${name} returned no text`);
  if (response.isError) throw new Error(`${name}: ${text.slice(0, 2000)}`);
  return JSON.parse(text);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main().catch((error) => { console.error(String((error as Error)?.stack ?? error).slice(0, 4000)); process.exitCode = 1; });
