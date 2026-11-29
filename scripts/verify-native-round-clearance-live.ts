#!/usr/bin/env node
// Live proof of plasticity_measure_body_clearance on bodies with round features, in a disposable Plasticity document.
//
// The kernel builds pins, tubes, plates with drilled holes, plates with round-ended slots, keys with round ends and
// blocks with filleted edges (cylinders, Booleans, the fillet command), then rotates and moves them. Each body is also
// known as a prism over a profile of lines and arcs. For each pair the script compares
//   - the tool's distance with a bracket from the proven flat path on polygon prisms inside and around the model;
//   - the designed fits with their designed gaps;
//   - the tool's status with the kernel's interference check;
//   - the two closest points with the kernel's point-to-body distance (Eval.DistancesToPoints): each must be the
//     reported distance from the other body;
//   - points spread over each body's whole boundary: the kernel must find none nearer to the other body.
// The measurement must not change the document.

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import { discoverPlasticityTargets } from "../src/cdp/discovery.ts";
import { measurePolyhedronClearance } from "../src/plasticity/body-clearance.ts";
import { nativeFunction } from "../src/plasticity/native-function.ts";
import { PlasticityRuntime } from "../src/plasticity/runtime.ts";
import { randomSource } from "./clearance-proof/bodies.ts";
import { type Pose, type Prism, circleLoop, poseFromQuaternion, prismSamples, prismToFlatInput, rectangleLoop, roundedRectangleLoop, stadiumLoop } from "./clearance-proof/round-bodies.ts";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const KERNEL_TOLERANCE_MM = 2e-5;
const BRACKET_SEGMENTS = 720;

interface Options { help: boolean; target?: string; allow: boolean; output?: string; scenes: number; bodies: number; seed: number }
export function parseRoundClearanceLiveArgs(argv: string[]): Options {
  const options: Options = { help: argv.length === 0, allow: false, scenes: 3, bodies: 24, seed: 1 };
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
  if (!options.target || !options.allow || !options.output) throw new Error("Live round-clearance acceptance requires --target ID, --allow-disposable-mutations and --output NEW_DIRECTORY");
  return options;
}

type Step =
  | { op: "box"; originMm: number[]; sizeMm: number[] }
  | { op: "cylinder"; centerMm: number[]; radiusMm: number; heightMm: number }
  | { op: "union" | "difference"; tools: number }
  | { op: "fillet-vertical"; radiusMm: number }
  /** hold: set the body built so far aside and start the next one. join: unite the held body with the one just built. */
  | { op: "hold" } | { op: "join" };
/** A body as a prism (the model) and as kernel steps that build the same solid in the prism's own frame. */
/** prisms: the body is their union (one prism, or two that share a face: a boss on a plate, a blind hole, a stepped shaft). */
interface Entity { name: string; prisms: Prism[]; steps: Step[]; q: [number, number, number, number]; t: [number, number, number]; pose: Pose; bodyId?: number }
type Random = ReturnType<typeof randomSource>;
const g = (random: Random, low: number, high: number): number => Math.round((low + (high - low) * random.next()) * 20) / 20;

function make(name: string, prism: Prism, steps: Step[]): Entity { return { name, prisms: [prism], steps, q: [1, 0, 0, 0], t: [0, 0, 0], pose: poseFromQuaternion([1, 0, 0, 0], [0, 0, 0]) }; }
const pinEntity = (name: string, r: number, z0: number, z1: number, x = 0, y = 0): Entity => make(name, { loops: [circleLoop([x, y], r, false)], z0, z1 }, [{ op: "cylinder", centerMm: [x, y, z0], radiusMm: r, heightMm: z1 - z0 }]);
const blockEntity = (name: string, x0: number, y0: number, x1: number, y1: number, z0: number, z1: number): Entity => make(name, { loops: [rectangleLoop(x0, y0, x1, y1)], z0, z1 }, [{ op: "box", originMm: [x0, y0, z0], sizeMm: [x1 - x0, y1 - y0, z1 - z0] }]);
function holedPlate(name: string, w: number, d: number, z0: number, z1: number, holes: Array<[number, number, number]>): Entity {
  return make(name, { loops: [rectangleLoop(-w, -d, w, d), ...holes.map(([x, y, r]) => circleLoop([x, y], r, true))], z0, z1 },
    [{ op: "box", originMm: [-w, -d, z0], sizeMm: [2 * w, 2 * d, z1 - z0] }, ...holes.map(([x, y, r]): Step => ({ op: "cylinder", centerMm: [x, y, z0 - 2], radiusMm: r, heightMm: z1 - z0 + 4 })), { op: "difference", tools: holes.length }]);
}
const tubeEntity = (name: string, outer: number, bore: number, z0: number, z1: number): Entity => make(name, { loops: [circleLoop([0, 0], outer, false), circleLoop([0, 0], bore, true)], z0, z1 },
  [{ op: "cylinder", centerMm: [0, 0, z0], radiusMm: outer, heightMm: z1 - z0 }, { op: "cylinder", centerMm: [0, 0, z0 - 2], radiusMm: bore, heightMm: z1 - z0 + 4 }, { op: "difference", tools: 1 }]);
const keyEntity = (name: string, x0: number, x1: number, r: number, z0: number, z1: number): Entity => make(name, { loops: [stadiumLoop(x0, x1, 0, r, false)], z0, z1 },
  [{ op: "box", originMm: [x0, -r, z0], sizeMm: [x1 - x0, 2 * r, z1 - z0] }, { op: "cylinder", centerMm: [x0, 0, z0], radiusMm: r, heightMm: z1 - z0 }, { op: "cylinder", centerMm: [x1, 0, z0], radiusMm: r, heightMm: z1 - z0 }, { op: "union", tools: 2 }]);
const slottedPlate = (name: string, w: number, d: number, half: number, r: number, z0: number, z1: number): Entity => make(name, { loops: [rectangleLoop(-w, -d, w, d), stadiumLoop(-half, half, 0, r, true)], z0, z1 },
  [{ op: "box", originMm: [-w, -d, z0], sizeMm: [2 * w, 2 * d, z1 - z0] }, { op: "box", originMm: [-half, -r, z0 - 2], sizeMm: [2 * half, 2 * r, z1 - z0 + 4] }, { op: "cylinder", centerMm: [-half, 0, z0 - 2], radiusMm: r, heightMm: z1 - z0 + 4 }, { op: "cylinder", centerMm: [half, 0, z0 - 2], radiusMm: r, heightMm: z1 - z0 + 4 }, { op: "difference", tools: 3 }]);
const filletedBlock = (name: string, w: number, d: number, r: number, z0: number, z1: number): Entity => make(name, { loops: [roundedRectangleLoop(-w, -d, w, d, r)], z0, z1 },
  [{ op: "box", originMm: [-w, -d, z0], sizeMm: [2 * w, 2 * d, z1 - z0] }, { op: "fillet-vertical", radiusMm: r }]);

/** Two bodies built one after the other and joined: the model is the union of their prisms. */
function joined(name: string, first: Entity, second: Entity): Entity {
  return { ...first, name, prisms: [...first.prisms, ...second.prisms], steps: [...first.steps, { op: "hold" }, ...second.steps, { op: "join" }] };
}
const bossPlate = (name: string, w: number, d: number, thick: number, r: number, h: number): Entity => joined(name, blockEntity(name, -w, -d, w, d, -thick, 0), pinEntity(name, r, 0, h));
const blindHolePlate = (name: string, w: number, d: number, floor: number, depth: number, r: number): Entity => joined(name, blockEntity(name, -w, -d, w, d, -floor, 0), holedPlate(name, w, d, 0, depth, [[0, 0, r]]));
const steppedShaft = (name: string, r1: number, l1: number, r2: number, l2: number, lift = 0): Entity => joined(name, pinEntity(name, r1, lift - l1, lift), pinEntity(name, r2, lift, lift + l2));
const counterboredPlate = (name: string, w: number, d: number, r1: number, t1: number, r2: number, t2: number): Entity => joined(name, holedPlate(name, w, d, -t1, 0, [[0, 0, r1]]), holedPlate(name, w, d, 0, t2, [[0, 0, r2]]));

function randomEntity(name: string, random: Random): Entity {
  const kind = random.pick(["pin", "pin", "tube", "holed", "holed", "key", "slotted", "filleted", "block", "boss", "blind", "stepped", "counterbore"] as const);
  const z0 = -g(random, 1, 8); const z1 = g(random, 1, 8);
  if (kind === "boss") return bossPlate(`${name} boss plate`, g(random, 6, 12), g(random, 6, 12), g(random, 1, 5), g(random, 1, 4), g(random, 1, 8));
  if (kind === "blind") return blindHolePlate(`${name} blind-hole plate`, g(random, 6, 12), g(random, 6, 12), g(random, 1, 4), g(random, 1, 6), g(random, 1, 4));
  if (kind === "stepped") { const r1 = g(random, 1, 5); return steppedShaft(`${name} stepped shaft`, r1, g(random, 1, 8), r1 + g(random, 0.5, 3), g(random, 1, 8)); }
  if (kind === "counterbore") { const r1 = g(random, 1, 3); return counterboredPlate(`${name} counterbored plate`, g(random, 7, 12), g(random, 7, 12), r1, g(random, 1, 4), r1 + g(random, 0.5, 2), g(random, 1, 4)); }
  if (kind === "pin") return pinEntity(`${name} pin`, g(random, 1, 7), z0, z1);
  if (kind === "tube") { const bore = g(random, 1.5, 6); return tubeEntity(`${name} tube`, bore + g(random, 1, 4), bore, z0, z1); }
  if (kind === "key") { const half = g(random, 2, 10); return keyEntity(`${name} key`, -half, half, g(random, 1, 5), z0, z1); }
  const w = g(random, 6, 14); const d = g(random, 6, 14);
  if (kind === "block") return blockEntity(`${name} block`, -w, -d, w, d, z0, z1);
  if (kind === "filleted") return filletedBlock(`${name} filleted block`, w, d, g(random, 1, 3), z0, z1);
  if (kind === "slotted") { const r = g(random, 1, 3); return slottedPlate(`${name} slotted plate`, w, d, g(random, 1, w - r - 2), r, z0, z1); }
  const r = g(random, 1, Math.min(w, d) - 2);
  return holedPlate(`${name} holed plate`, w, d, z0, z1, [[g(random, -0.5, 0.5), g(random, -0.5, 0.5), r]]);
}

interface Designed { first: string; second: string; expected: "clear" | "touching" | "interfering"; distanceMm?: number }
function designed(): Array<{ entities: Entity[]; pairs: Designed[] }> {
  return [
    // A 9.6 mm pin in a 10 mm hole, 0.05 mm off centre: 0.15 mm at the near side.
    { entities: [holedPlate("plate", 12, 12, 0, 8, [[0, 0, 5]]), pinEntity("pin", 4.8, -4, 14, 0.05, 0)], pairs: [{ first: "plate", second: "pin", expected: "clear", distanceMm: 0.15 }] },
    // The same pin through a second plate with two holes: nearest hole wall 0.2 mm.
    { entities: [holedPlate("two-hole plate", 20, 10, 0, 6, [[-8, 0, 3], [8, 0, 3]]), pinEntity("left pin", 2.8, -3, 9, -8, 0), pinEntity("right pin", 2.5, 1, 5, 8, 0.25)], pairs: [{ first: "two-hole plate", second: "left pin", expected: "clear", distanceMm: 0.2 }, { first: "two-hole plate", second: "right pin", expected: "clear", distanceMm: 0.25 }, { first: "left pin", second: "right pin", expected: "clear", distanceMm: Math.hypot(16, 0.25) - 5.3 }] },
    // A key with round ends in a slot with round ends: 0.1 mm at the sides.
    { entities: [slottedPlate("slot plate", 16, 8, 6, 3, 0, 5), keyEntity("key", -5.5, 5.8, 2.9, -1, 7)], pairs: [{ first: "slot plate", second: "key", expected: "clear", distanceMm: 0.1 }] },
    // A shaft in a tube: 0.3 mm all round.
    { entities: [tubeEntity("tube", 8, 5, 0, 20), pinEntity("shaft", 4.7, -5, 25)], pairs: [{ first: "tube", second: "shaft", expected: "clear", distanceMm: 0.3 }] },
    // A pin standing 0.35 mm over a block; a pin resting on it; a pin lying beside a filleted block, 0.4 mm from the fillet.
    { entities: [blockEntity("table", -15, -15, 15, 15, -4, 0), pinEntity("hovering pin", 3, 0.35, 9, -6, -6), pinEntity("resting pin", 3, 0, 9, 6, 6)], pairs: [{ first: "table", second: "hovering pin", expected: "clear", distanceMm: 0.35 }, { first: "table", second: "resting pin", expected: "touching" }] },
    { entities: [filletedBlock("filleted block", 8, 6, 2, 0, 10), pinEntity("corner pin", 1.5, 2, 8, 6 + (2 + 1.5 + 0.4) * Math.SQRT1_2, 4 + (2 + 1.5 + 0.4) * Math.SQRT1_2)], pairs: [{ first: "filleted block", second: "corner pin", expected: "clear", distanceMm: 0.4 }] },
    // A pin in a blind hole: 0.2 mm at the side, 0.3 mm above the floor.
    { entities: [blindHolePlate("blind plate", 10, 10, 3, 6, 4), pinEntity("blind pin", 3.8, 0.3, 9)], pairs: [{ first: "blind plate", second: "blind pin", expected: "clear", distanceMm: 0.2 }] },
    // A boss in the hole of a second plate: 0.25 mm round the boss, the plates 0.5 mm apart.
    { entities: [bossPlate("boss plate", 10, 10, 3, 3, 6), holedPlate("cover", 9, 9, 0.5, 4, [[0, 0, 3.25]])], pairs: [{ first: "boss plate", second: "cover", expected: "clear", distanceMm: 0.25 }] },
    // A stepped shaft in a counterbored plate: 0.1 and 0.15 mm radial, 0.05 mm at the shoulder.
    { entities: [counterboredPlate("counterbored plate", 10, 10, 2, 4, 4, 3), steppedShaft("stepped shaft", 1.9, 6, 3.85, 5, 0.05)], pairs: [{ first: "counterbored plate", second: "stepped shaft", expected: "clear", distanceMm: 0.05 }] },
    // A pin that passes through the middle of a plate: shared volume, no edge of either touches the other.
    { entities: [blockEntity("solid plate", -15, -15, 15, 15, 0, 4), pinEntity("through pin", 3, -5, 9)], pairs: [{ first: "solid plate", second: "through pin", expected: "interfering" }] },
  ];
}

interface Live { client: Client; runtime: PlasticityRuntime; revision: string; ids: Set<number>; mutations: number }

async function main(): Promise<void> {
  const options = parseRoundClearanceLiveArgs(process.argv.slice(2));
  if (options.help) { console.log("Usage: node scripts/verify-native-round-clearance-live.ts --target ID --allow-disposable-mutations --output NEW_DIRECTORY [--scenes 3] [--bodies 24] [--seed 1]\nNeeds PLASTICITY_CDP_URL of an isolated Plasticity with an empty document."); return; }
  const endpoint = process.env.PLASTICITY_CDP_URL;
  if (!endpoint) throw new Error("PLASTICITY_CDP_URL of an isolated Plasticity is required");
  const output = resolve(options.output!);
  await mkdir(output, { recursive: false, mode: 0o700 });
  const evidence: Record<string, any> = { schemaVersion: 1, startedAt: new Date().toISOString(), targetId: options.target, options: { scenes: options.scenes, bodies: options.bodies, seed: options.seed }, bracketSegments: BRACKET_SEGMENTS, kernelToleranceMm: KERNEL_TOLERANCE_MM, scenes: [], failures: [] as string[] };
  const fail = (message: string): void => { if (evidence.failures.length < 200) evidence.failures.push(message); console.error(`FAIL ${message}`); };
  const transport = new StdioClientTransport({ command: process.execPath, args: [join(projectRoot, "scripts", "run-server.ts")], cwd: projectRoot, env: Object.fromEntries(["PATH", "HOME", "TMPDIR", "PLASTICITY_CDP_URL"].flatMap((key) => (typeof process.env[key] === "string" ? [[key, process.env[key]!]] : []))), stderr: "pipe" });
  const client = new Client({ name: "plasticity-round-clearance-live", version: "1.0.0" });
  await client.connect(transport);
  const target = (await discoverPlasticityTargets(endpoint)).find((item) => item.id === options.target);
  if (!target) throw new Error("Explicit Plasticity target was not found");
  const runtime = await PlasticityRuntime.connect(target);
  try {
    const initial = await call(client, "plasticity_connect", { targetId: options.target });
    if (initial.bodies.length !== 0) throw new Error("Refusing disposable mutations in a document that is not empty");
    const live: Live = { client, runtime, revision: initial.revision, ids: new Set(), mutations: 0 };
    const random = randomSource(options.seed);
    const fits = designed();
    for (const copy of [false, true]) {
      const groups = fits.map((fit, index) => {
        const q: [number, number, number, number] = copy ? [random.int(1, 9), random.int(-9, 9), random.int(-9, 9), random.int(-9, 9)] : [1, 0, 0, 0];
        return fit.entities.map((item) => ({ ...item, name: `${item.name}${copy ? " rotated" : ""}`, q, t: [index * 120 + 200, copy ? 150 : -150, 0] as [number, number, number] }));
      });
      const pairs = fits.flatMap((fit) => fit.pairs.map((pair) => ({ ...pair, first: `${pair.first}${copy ? " rotated" : ""}`, second: `${pair.second}${copy ? " rotated" : ""}` })));
      evidence.scenes.push(await runScene(live, `designed fits${copy ? ", rotated" : ""}`, groups, pairs, fail));
    }
    for (let scene = 1; scene <= options.scenes; scene += 1) {
      const spread = 16 * Math.cbrt(options.bodies);
      const groups: Entity[][] = [];
      for (let index = 0; index < options.bodies; index += 1) {
        const item = randomEntity(`s${scene}.${index + 1}`, random);
        item.q = random.chance(0.2) ? [1, 0, 0, 0] : [random.int(1, 9), random.int(-9, 9), random.int(-9, 9), random.int(-9, 9)];
        item.t = [g(random, 0, spread), g(random, 0, spread), g(random, 0, spread)];
        groups.push([item]);
      }
      evidence.scenes.push(await runScene(live, `random scene ${scene}`, groups, undefined, fail));
    }
    evidence.mutations = live.mutations;
    evidence.completedAt = new Date().toISOString();
    evidence.ok = evidence.failures.length === 0;
    await writeFile(join(output, "evidence.json"), `${JSON.stringify(evidence, null, 2)}\n`, { flag: "wx" });
    console.log(JSON.stringify({ ok: evidence.ok, failures: evidence.failures.length, scenes: evidence.scenes.map((scene: any) => scene.summary) }, null, 2));
    if (!evidence.ok) process.exitCode = 1;
  } catch (error) {
    evidence.failure = String((error as Error)?.stack ?? error).slice(0, 4000);
    await writeFile(join(output, "failure.json"), `${JSON.stringify(evidence, null, 2)}\n`, { flag: "wx" }).catch(() => {});
    throw error;
  } finally { runtime.close(); await client.close().catch(() => {}); }
}

async function runScene(live: Live, name: string, groups: Entity[][], designedPairs: Designed[] | undefined, fail: (message: string) => void): Promise<Record<string, any>> {
  const began = Date.now();
  const edit = async (tool: string, args: Record<string, unknown>): Promise<number[]> => {
    const before = live.ids;
    const state = await call(live.client, tool, { ...args, intent: "Disposable round-clearance acceptance", revision: live.revision });
    live.revision = state.revision; live.mutations += 1;
    live.ids = new Set<number>(state.groups.flatMap((entry: { bodyIds: number[] }) => entry.bodyIds));
    return [...live.ids].filter((id) => !before.has(id));
  };
  const entities: Entity[] = [];
  for (const group of groups) {
    for (const item of group) {
      const made: number[] = [];
      const held: number[] = [];
      for (const step of item.steps) {
        if (step.op === "hold") { held.push(...made.splice(0)); continue; }
        if (step.op === "join") { await edit("plasticity_boolean", { targetIds: [held[0]], toolIds: [made[0]], operation: "union" }); made.splice(0, made.length, held.pop()!); continue; }
        if (step.op === "box") made.push((await edit("plasticity_create_box", { originMm: step.originMm, sizeMm: step.sizeMm }))[0]!);
        else if (step.op === "cylinder") made.push((await edit("plasticity_create_cylinder", { centerMm: step.centerMm, axis: [0, 0, 1], radiusMm: step.radiusMm, heightMm: step.heightMm }))[0]!);
        else if (step.op === "fillet-vertical") {
          const detail = (await call(live.client, "plasticity_body_info", { id: made[0] })).body;
          const position = new Map<number, number[]>(detail.vertices.map((vertex: any) => [vertex.id, vertex.positionMm]));
          const vertical = detail.edges.filter((edge: any) => edge.line && edge.vertexIds.length === 2 && Math.hypot(position.get(edge.vertexIds[0])![0]! - position.get(edge.vertexIds[1])![0]!, position.get(edge.vertexIds[0])![1]! - position.get(edge.vertexIds[1])![1]!) < 1e-9).map((edge: any) => edge.id);
          if (vertical.length !== 4) throw new Error(`${item.name}: expected four vertical edges, found ${vertical.length}`);
          await edit("plasticity_fillet", { id: made[0], edgeIds: vertical, radiusMm: step.radiusMm });
        } else { const tools = made.splice(made.length - step.tools, step.tools); await edit("plasticity_boolean", { targetIds: [made[0]], toolIds: tools, operation: step.op }); }
      }
      if (made.length !== 1 || !live.ids.has(made[0]!)) throw new Error(`${item.name}: the build did not end in one body`);
      item.bodyId = made[0]!;
      item.pose = poseFromQuaternion(item.q, item.t);
      entities.push(item);
    }
    const ids = group.map((item) => item.bodyId!);
    const [w, x, y, z] = group[0]!.q;
    const length = Math.hypot(x, y, z);
    if (length > 0) await edit("plasticity_rotate", { ids, pivotMm: [0, 0, 0], axis: [x / length, y / length, z / length], degrees: (2 * Math.atan2(length, w) * 180) / Math.PI });
    if (group[0]!.t.some((value) => value !== 0)) await edit("plasticity_move", { ids, deltaMm: group[0]!.t });
  }

  // The kernel's body must be the model: every kernel vertex is a model corner, and the face kinds are planes and cylinders.
  let placementErrorMm = 0;
  const info = new Map<number, any>();
  for (const item of entities) {
    const detail = (await call(live.client, "plasticity_body_info", { id: item.bodyId })).body;
    info.set(item.bodyId!, detail);
    const corners = item.prisms.flatMap((prism) => prismToFlatInput(prism, item.pose, "inner", 8).vertices.map((vertex) => vertex.positionMm));
    const model = item.prisms.flatMap((prism) => prism.loops.flatMap((loop) => ("corners" in loop ? loop.corners.map((corner) => corner.at) : [])));
    for (const vertex of detail.vertices) {
      if (model.length === 0) { fail(`${item.name}: the kernel body has vertices, the model none`); break; }
      placementErrorMm = Math.max(placementErrorMm, Math.min(...corners.map((point) => Math.hypot(point[0] - vertex.positionMm[0], point[1] - vertex.positionMm[1], point[2] - vertex.positionMm[2]))));
    }
    const kinds = new Set<string>(detail.faces.map((face: any) => face.surfaceType));
    if ([...kinds].some((kind) => kind !== "Plane" && kind !== "Cylinder")) fail(`${item.name}: unexpected face kinds ${[...kinds].join(", ")}`);
  }
  if (placementErrorMm > 1e-6) fail(`${name}: kernel vertices are up to ${placementErrorMm} mm from the model`);

  const byName = new Map(entities.map((item) => [item.name, item]));
  const pairs: Array<{ a: Entity; b: Entity; design?: Designed }> = [];
  if (designedPairs) for (const pair of designedPairs) pairs.push({ a: byName.get(pair.first)!, b: byName.get(pair.second)!, design: pair });
  else for (let i = 0; i < entities.length; i += 1) for (let j = i + 1; j < entities.length; j += 1) pairs.push((i + j) % 2 === 0 ? { a: entities[i]!, b: entities[j]! } : { a: entities[j]!, b: entities[i]! });

  const before = await call(live.client, "plasticity_status", {});
  const results: any[] = [];
  for (let offset = 0; offset < pairs.length; offset += 32) {
    const chunk = pairs.slice(offset, offset + 32);
    results.push(...(await call(live.client, "plasticity_measure_body_clearance", { pairs: chunk.map((pair) => ({ firstBodyId: pair.a.bodyId, secondBodyId: pair.b.bodyId })), revision: live.revision })).pairs);
  }
  const after = await call(live.client, "plasticity_status", {});
  if (after.revision !== before.revision || after.undoDepth !== before.undoDepth || after.redoDepth !== before.redoDepth) fail(`${name}: the measurement changed the document`);
  const kernel: any[] = [];
  for (let offset = 0; offset < pairs.length; offset += 6) {
    const chunk = pairs.slice(offset, offset + 6);
    kernel.push(...(await call(live.client, "plasticity_check_interference", { pairs: chunk.map((pair) => ({ firstBodyId: pair.a.bodyId, secondBodyId: pair.b.bodyId })), revision: live.revision })).pairs);
  }

  // Kernel point-to-body distances: both closest points of each clear pair, and samples of each body's whole boundary.
  const samples = new Map<number, number[][]>(entities.map((item) => [item.bodyId!, item.prisms.flatMap((prism) => prismSamples(prism, item.pose, 96, 4))]));
  const queries = new Map<number, number[]>(); const slots = new Map<string, number>();
  const ask = (bodyId: number, key: string, point: number[]): void => { const list = queries.get(bodyId) ?? []; queries.set(bodyId, list); slots.set(`${bodyId}|${key}`, list.length / 3); list.push(...point); };
  pairs.forEach((pair, index) => {
    const result = results[index];
    if (result?.status !== "clear") return;
    ask(pair.b.bodyId!, `w${index}`, result.closestPointsMm.first); ask(pair.a.bodyId!, `w${index}`, result.closestPointsMm.second);
    for (const [from, to] of [[pair.a, pair.b], [pair.b, pair.a]] as const) samples.get(from.bodyId!)!.forEach((point, at) => { if (!slots.has(`${to.bodyId}|s${from.bodyId}:${at}`)) ask(to.bodyId!, `s${from.bodyId}:${at}`, point); });
  });
  const kernelDistances = new Map<number, number[]>();
  for (const [bodyId, points] of queries) for (let offset = 0; offset < points.length; offset += 3 * 3000) kernelDistances.set(bodyId, [...(kernelDistances.get(bodyId) ?? []), ...(await pointDistances(live.runtime, bodyId, points.slice(offset, offset + 3 * 3000)))]);
  const kernelAt = (bodyId: number, key: string): number => kernelDistances.get(bodyId)![slots.get(`${bodyId}|${key}`)!]!;
  // The samples themselves must lie on their own body (this checks the model against the kernel's surfaces).
  let modelErrorMm = 0;
  // (A joined body is skipped: sample points on the face its two prisms share are inside it, not on its boundary.)
  for (const item of entities) { if (item.prisms.length > 1) continue; const own = await pointDistances(live.runtime, item.bodyId!, samples.get(item.bodyId!)!.flat()); modelErrorMm = Math.max(modelErrorMm, ...own); }
  if (modelErrorMm > KERNEL_TOLERANCE_MM) fail(`${name}: model boundary points are up to ${modelErrorMm} mm off the kernel bodies`);

  const summary = { name, bodies: entities.length, pairs: pairs.length, clear: 0, touching: 0, interfering: 0, unresolved: 0, unsupported: 0, method: {} as Record<string, number>, closestPairKinds: {} as Record<string, number>, maxWitnessErrorMm: 0, maxDesignErrorMm: 0, widestBracketMm: 0, sampleChecks: 0, minSampleSlackMm: Infinity, nearestSampleExcessMm: 0, smallestGapMm: Infinity, placementErrorMm, modelErrorMm, seconds: 0 };
  const records: any[] = [];
  pairs.forEach((pair, index) => {
    const label = `${pair.a.name} / ${pair.b.name}`;
    const result = results[index];
    if (!result) { fail(`${label}: no result`); return; }
    summary.method[result.method ?? "none"] = (summary.method[result.method ?? "none"] ?? 0) + 1;
    if (result.status === "unsupported") { summary.unsupported += 1; fail(`${label}: unsupported (${result.reasons.join("; ")})`); return; }
    const kind = String(result.closestPairKind).replace(" (second on first)", "");
    summary.closestPairKinds[kind] = (summary.closestPairKinds[kind] ?? 0) + 1;
    // Bracket from the flat path on polygon prisms.
    // The distance of two unions is the least distance of their parts, so the bracket is taken part by part.
    const contained = (relation: string): boolean => relation.includes("inside");
    let high = Infinity; let low = Infinity;
    const inner = { relation: "apart" }; const outer = { relation: "apart" };
    for (const partA of pair.a.prisms) for (const partB of pair.b.prisms) {
      const inside = measurePolyhedronClearance(prismToFlatInput(partA, pair.a.pose, "inner", BRACKET_SEGMENTS, "a"), prismToFlatInput(partB, pair.b.pose, "inner", BRACKET_SEGMENTS, "b"));
      const around = measurePolyhedronClearance(prismToFlatInput(partA, pair.a.pose, "outer", BRACKET_SEGMENTS, "a"), prismToFlatInput(partB, pair.b.pose, "outer", BRACKET_SEGMENTS, "b"));
      high = Math.min(high, contained(inside.relation) ? 0 : inside.surfaceDistanceMm); low = Math.min(low, contained(around.relation) ? 0 : around.surfaceDistanceMm);
      if (contained(inside.relation)) inner.relation = inside.relation;
      if (around.relation !== "apart") outer.relation = around.relation;
    }
    summary.widestBracketMm = Math.max(summary.widestBracketMm, high - low);
    const d = result.status === "clear" ? result.minimumDistanceMm : 0;
    if (d > high + 1e-7) fail(`${label}: distance ${d} is above the inner-polygon bound ${high}`);
    if (d < low - 1e-7) fail(`${label}: distance ${d} is below the outer-polygon bound ${low}`);
    if (outer.relation === "apart" && low > 1e-3 && result.status !== "clear") fail(`${label}: outer polygons are ${low} apart but the tool says ${result.status}`);
    if (contained(inner.relation) && result.status === "clear") fail(`${label}: inner polygons overlap but the tool says clear`);
    const kernelStatus = kernel[index]?.status;
    if ((result.status === "clear" || result.status === "touching") && kernelStatus !== "no-volumetric-interference") fail(`${label}: tool says ${result.status}, the kernel interference check says ${kernelStatus}`);
    if (result.status === "interfering" && kernelStatus !== "interfere") fail(`${label}: tool says interfering, the kernel interference check says ${kernelStatus}`);
    if (pair.design) {
      if (result.status !== pair.design.expected) fail(`${label}: designed ${pair.design.expected}, tool says ${result.status}`);
      if (pair.design.distanceMm !== undefined) { const error = Math.abs(d - pair.design.distanceMm); summary.maxDesignErrorMm = Math.max(summary.maxDesignErrorMm, error); if (!(error <= 1e-9)) fail(`${label}: designed gap ${pair.design.distanceMm}, tool says ${d}`); }
    }
    records.push({ first: pair.a.name, second: pair.b.name, status: result.status, minimumDistanceMm: result.minimumDistanceMm, method: result.method, kind, bracketMm: [low, high], kernel: kernelStatus, overlapVolumeMm3: result.interference?.overlapVolumeMm3 });
    if (result.status === "contact-unresolved") summary.unresolved += 1;
    else if (result.status === "touching") summary.touching += 1;
    else if (result.status === "interfering") summary.interfering += 1;
    else {
      summary.clear += 1; summary.smallestGapMm = Math.min(summary.smallestGapMm, d);
      for (const [bodyId, side] of [[pair.b.bodyId!, "first"], [pair.a.bodyId!, "second"]] as const) {
        const witness = kernelAt(bodyId, `w${index}`);
        summary.maxWitnessErrorMm = Math.max(summary.maxWitnessErrorMm, Math.abs(witness - d));
        if (!(Math.abs(witness - d) <= KERNEL_TOLERANCE_MM)) fail(`${label}: the kernel puts the ${side} closest point ${witness} mm from the other body, the tool says ${d}`);
      }
      let nearest = Infinity;
      for (const [from, to] of [[pair.a, pair.b], [pair.b, pair.a]] as const) samples.get(from.bodyId!)!.forEach((_, at) => {
        const value = kernelAt(to.bodyId!, `s${from.bodyId}:${at}`);
        summary.sampleChecks += 1; nearest = Math.min(nearest, value);
        summary.minSampleSlackMm = Math.min(summary.minSampleSlackMm, value - d);
        if (!(value - d >= -KERNEL_TOLERANCE_MM)) fail(`${label}: a boundary point of ${from.name} is ${d - value} mm nearer to ${to.name} than the reported minimum ${d}`);
      });
      summary.nearestSampleExcessMm = Math.max(summary.nearestSampleExcessMm, nearest - d);
    }
  });
  await edit("plasticity_delete", { ids: entities.map((item) => item.bodyId!) });
  if (live.ids.size !== 0) fail(`${name}: cleanup left bodies in the document`);
  summary.seconds = (Date.now() - began) / 1000;
  console.error(`${name}: ${JSON.stringify(summary)}`);
  return { summary, pairs: records.length <= 120 ? records : records.filter((record) => record.status !== "clear" || record.minimumDistanceMm < 1).slice(0, 300) };
}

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
