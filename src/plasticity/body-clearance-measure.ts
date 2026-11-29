// plasticity_measure_body_clearance: the exact minimum distance between whole Solid bodies with planar faces and
// straight edges, read from the native B-Rep. The distance is computed by body-clearance.ts; pairs whose boundaries
// are in contact are handed to the kernel's interference check, which tells touching from shared volume.

import { checkBodyInterference, type BodyInterferencePair, type BodyInterferencePairEvidence } from "./interference.ts";
import {
  CONTACT_TOLERANCE_MM,
  UnsupportedClearanceBody,
  measurePreparedClearance,
  prepareClearanceBody,
  type ClearanceBodyInput,
  type ClearanceFeature,
  type PolyhedronClearance,
  type PreparedClearanceBody,
  type Vector3,
} from "./body-clearance.ts";
import { measurePreparedRoundClearance, prepareRoundBody, type PreparedRoundBody, type RoundBodyInput } from "./body-clearance-round.ts";
import type { PlasticityRuntime, RuntimeState } from "./runtime.ts";

export type BodyClearanceStatus = "clear" | "touching" | "interfering" | "contact-unresolved" | "unsupported";

export interface BodyClearancePairEvidence extends BodyInterferencePair {
  status: BodyClearanceStatus;
  /** clear: the exact minimum distance between the two bodies. touching and interfering: 0. */
  minimumDistanceMm?: number;
  /** The exact minimum distance between the two boundaries, as computed. It differs from minimumDistanceMm when one body lies inside the other. */
  surfaceDistanceMm?: number;
  closestPointsMm?: { first: Vector3; second: Vector3 };
  closestFeatures?: { first: ClearanceFeature; second: ClearanceFeature };
  closestPairKind?: string;
  /** flat: both bodies have planar faces and straight edges only (exact feature pairs). round: a body has cylinder faces or circular edges (critical points, solved in doubles). */
  method?: "flat" | "round";
  /** Present when minimumClearanceMm was given and the status is clear, touching or interfering. */
  meetsMinimumClearance?: boolean;
  reasons: string[];
  /** The kernel's interference answer, for pairs in contact or with one body inside the other. */
  interference?: Pick<BodyInterferencePairEvidence, "status" | "reasons" | "overlapVolumeMm3" | "overlapBoundsMm">;
}

export interface BodyClearanceEvidence {
  sessionId: string;
  documentToken: string;
  revision: string;
  measurementSource: "native-brep";
  method: "flat-faced-solids-closest-feature-pairs" | "plane-and-cylinder-solids-critical-points";
  contactToleranceMm: number;
  minimumClearanceMm?: number;
  pairs: BodyClearancePairEvidence[];
}

const MAX_PAIRS = 64;

export async function measureBodyClearance(
  runtime: PlasticityRuntime,
  pairs: BodyInterferencePair[],
  revision: string,
  sessionId: string,
  options: { minimumClearanceMm?: number } = {},
  readState: () => Promise<RuntimeState> = () => runtime.getState(),
): Promise<BodyClearanceEvidence> {
  if (!sessionId) throw new Error("MCP session ID is required");
  if (pairs.length === 0) throw new Error("At least one body pair is required");
  if (pairs.length > MAX_PAIRS) throw new Error(`At most ${MAX_PAIRS} body pairs can be measured at once`);
  const state = await readState();
  if (state.revision !== revision) throw new Error(`Stale reference: expected revision ${revision}, current revision is ${state.revision}`);
  const measured = measureBodyClearancePairs(state, pairs);

  // Boundaries in contact, or one body inside the other: the kernel says whether volume is shared.
  const forKernel = measured.filter((pair) => pair.pending).map(({ firstBodyId, secondBodyId }) => ({ firstBodyId, secondBodyId }));
  let kernel: BodyInterferencePairEvidence[] = [];
  let kernelError: string | undefined;
  if (forKernel.length > 0) {
    try { kernel = (await checkBodyInterference(runtime, forKernel, revision, sessionId)).pairs; } catch (error) {
      // A stale revision is the caller's to handle, as in plasticity_check_interference; any other failure leaves the pair unsettled.
      if (/^Stale reference/.test(String((error as Error)?.message))) throw error;
      kernelError = String((error as Error)?.message ?? error).slice(0, 240);
    }
  }
  const results = measured.map(({ pending, ...pair }): BodyClearancePairEvidence => {
    const settled = pending ? settleWithKernel(pair, pending, kernel.find((item) => item.firstBodyId === pair.firstBodyId && item.secondBodyId === pair.secondBodyId), kernelError) : pair;
    if (options.minimumClearanceMm === undefined || settled.minimumDistanceMm === undefined) return settled;
    return { ...settled, meetsMinimumClearance: settled.status === "clear" && settled.minimumDistanceMm >= options.minimumClearanceMm };
  });
  return {
    sessionId,
    documentToken: state.documentToken,
    revision: state.revision,
    measurementSource: "native-brep",
    method: results.some((pair) => pair.method === "round") ? "plane-and-cylinder-solids-critical-points" : "flat-faced-solids-closest-feature-pairs",
    contactToleranceMm: CONTACT_TOLERANCE_MM,
    ...(options.minimumClearanceMm !== undefined ? { minimumClearanceMm: options.minimumClearanceMm } : {}),
    pairs: results,
  };
}

type Pending = "contact" | "first-inside-second" | "second-inside-first";

/** The part that needs no kernel: every pair measured from the state. pending marks pairs the kernel must settle. */
export function measureBodyClearancePairs(state: RuntimeState, pairs: BodyInterferencePair[]): Array<BodyClearancePairEvidence & { pending?: Pending }> {
  const bodies = new Map(state.bodies.map((body) => [body.id, body]));
  const seen = new Set<string>();
  for (const pair of pairs) {
    if (!Number.isInteger(pair.firstBodyId) || pair.firstBodyId <= 0 || !Number.isInteger(pair.secondBodyId) || pair.secondBodyId <= 0) throw new Error("Clearance body IDs must be positive integers");
    if (pair.firstBodyId === pair.secondBodyId) throw new Error("A clearance pair must contain two different bodies");
    const key = [pair.firstBodyId, pair.secondBodyId].sort((left, right) => left - right).join(":");
    if (seen.has(key)) throw new Error(`Duplicate unordered clearance pair: ${key}`);
    seen.add(key);
    if (!bodies.has(pair.firstBodyId) || !bodies.has(pair.secondBodyId)) throw new Error(`Unknown current body in clearance pair: ${key}`);
  }
  // A body with planar faces and straight edges only takes the flat path. A body that also has cylinder faces and
  // circular edges takes the round path, and so does a flat body when it is paired with such a body.
  const flat = new Map<number, PreparedClearanceBody | { reason: string; curved: boolean }>();
  const round = new Map<number, PreparedRoundBody | { reason: string }>();
  const prepareFlat = (id: number): PreparedClearanceBody | { reason: string; curved: boolean } => {
    let entry = flat.get(id);
    if (!entry) {
      try { entry = prepareClearanceBody(clearanceInputFromBody(bodies.get(id)!), `body ${id}`); } catch (error) {
        if (!(error instanceof UnsupportedClearanceBody)) throw error;
        entry = { reason: `${error.reason}: ${error.message}`, curved: error.reason === "curved-face" || error.reason === "curved-edge" };
      }
      flat.set(id, entry);
    }
    return entry;
  };
  const prepareRound = (id: number): PreparedRoundBody | { reason: string } => {
    let entry = round.get(id);
    if (!entry) {
      try { entry = prepareRoundBody(roundInputFromBody(bodies.get(id)!), `body ${id}`); } catch (error) {
        if (!(error instanceof UnsupportedClearanceBody)) throw error;
        entry = { reason: `${error.reason}: ${error.message}` };
      }
      round.set(id, entry);
    }
    return entry;
  };
  return pairs.map((pair) => {
    const firstFlat = prepareFlat(pair.firstBodyId);
    const secondFlat = prepareFlat(pair.secondBodyId);
    const useRound = ("reason" in firstFlat && firstFlat.curved) || ("reason" in secondFlat && secondFlat.curved);
    let result: Pick<PolyhedronClearance, "surfaceDistanceMm" | "closestPointsMm" | "closestFeatures" | "relation"> & { closestPairKind: string };
    try {
      if (useRound) {
        const first = prepareRound(pair.firstBodyId);
        const second = prepareRound(pair.secondBodyId);
        const unsupported = [first, second].flatMap((entry) => ("reason" in entry ? [entry.reason] : []));
        if ("reason" in first || "reason" in second) return { ...pair, status: "unsupported" as const, reasons: unsupported };
        result = measurePreparedRoundClearance(first, second);
      } else {
        const unsupported = [firstFlat, secondFlat].flatMap((entry) => ("reason" in entry ? [entry.reason] : []));
        if ("reason" in firstFlat || "reason" in secondFlat) return { ...pair, status: "unsupported" as const, reasons: unsupported };
        result = measurePreparedClearance(firstFlat, secondFlat);
      }
    } catch (error) {
      if (!(error instanceof UnsupportedClearanceBody)) throw error;
      return { ...pair, status: "unsupported" as const, reasons: [`${error.reason}: ${error.message}`] };
    }
    const geometry = {
      surfaceDistanceMm: result.surfaceDistanceMm,
      closestPointsMm: result.closestPointsMm,
      closestFeatures: result.closestFeatures,
      closestPairKind: result.closestPairKind,
      method: useRound ? "round" as const : "flat" as const,
    };
    if (result.relation === "apart") return { ...pair, status: "clear" as const, minimumDistanceMm: result.surfaceDistanceMm, ...geometry, reasons: [] };
    // Not yet settled: the status is replaced once the kernel has answered.
    return { ...pair, status: "contact-unresolved" as const, ...geometry, reasons: [], pending: result.relation === "surfaces-in-contact" ? "contact" as const : result.relation };
  });
}

function settleWithKernel(pair: BodyClearancePairEvidence, pending: Pending, kernel: BodyInterferencePairEvidence | undefined, kernelError: string | undefined): BodyClearancePairEvidence {
  const interference = kernel ? {
    status: kernel.status,
    reasons: kernel.reasons,
    ...(kernel.overlapVolumeMm3 !== undefined ? { overlapVolumeMm3: kernel.overlapVolumeMm3 } : {}),
    ...(kernel.overlapBoundsMm ? { overlapBoundsMm: kernel.overlapBoundsMm } : {}),
  } : undefined;
  const withKernel = (status: BodyClearanceStatus, reasons: string[], distance: boolean): BodyClearancePairEvidence => ({
    ...pair, status, reasons, ...(distance ? { minimumDistanceMm: 0 } : {}), ...(interference ? { interference } : {}),
  });
  if (pending === "contact") {
    if (kernel?.status === "interfere") return withKernel("interfering", ["boundaries-in-contact", "kernel-found-shared-volume"], true);
    if (kernel?.status === "no-volumetric-interference") return withKernel("touching", ["boundaries-in-contact", "kernel-found-no-shared-volume"], true);
    return withKernel("contact-unresolved", ["boundaries-in-contact", kernelError ? `kernel-interference-check-failed: ${kernelError}` : "kernel-could-not-tell-touching-from-shared-volume"], false);
  }
  // A boundary lump of one body lies in the material of the other. The kernel confirms it and gives the volume; when it
  // contradicts, nothing is claimed; when it gives no answer, the pair is still reported interfering (the safe side).
  if (kernel?.status === "interfere") return withKernel("interfering", [pending, "kernel-found-shared-volume"], true);
  if (kernel?.status === "no-volumetric-interference") return withKernel("unsupported", [pending, "kernel-found-no-shared-volume", "containment-test-and-kernel-disagree"], false);
  return withKernel("interfering", [pending, kernelError ? `kernel-interference-check-failed: ${kernelError}` : "kernel-gave-no-answer"], true);
}

/** A Solid of the runtime state as clearance input, or UnsupportedClearanceBody when it is not flat-faced. */
export function clearanceInputFromBody(body: RuntimeState["bodies"][number]): ClearanceBodyInput {
  const fail = (reason: string, detail: string): never => { throw new UnsupportedClearanceBody(reason, `body ${body.id}: ${detail}`); };
  if (body.type !== "Solid") fail("not-a-solid", `it is a ${body.type}; whole-body clearance needs Solid bodies`);
  const curvedFaces = body.faces.filter((face) => !face.planar).map((face) => face.id);
  if (curvedFaces.length > 0) fail("curved-face", `${curvedFaces.length} of its ${body.faces.length} faces are not planar (${curvedFaces.slice(0, 5).join(", ")}${curvedFaces.length > 5 ? ", ..." : ""})`);
  const curvedEdges = body.edges.filter((edge) => !edge.line).map((edge) => edge.id);
  if (curvedEdges.length > 0) fail("curved-edge", `${curvedEdges.length} of its ${body.edges.length} edges are not straight (${curvedEdges.slice(0, 5).join(", ")}${curvedEdges.length > 5 ? ", ..." : ""})`);
  if (!body.vertices || body.vertices.length === 0) fail("incomplete-topology", "it has no native B-Rep vertices");
  // The state lists a face or an edge only when the renderer has a view of it. A body read short of its topology
  // could still look closed, so the lists and the extent must match the kernel's own.
  if (body.faceIds.length !== body.faces.length || body.edgeIds.length !== body.edges.length) fail("incomplete-topology", "its face or edge list is shorter than its topology");
  if (body.boundsMm) {
    for (let axis = 0; axis < 3; axis += 1) {
      const values = body.vertices!.map((vertex) => vertex.positionMm[axis]!);
      if (Math.abs(Math.min(...values) - body.boundsMm.min[axis]!) > 1e-6 || Math.abs(Math.max(...values) - body.boundsMm.max[axis]!) > 1e-6) fail("incomplete-topology", "its vertices do not span the kernel's bounds of the body");
    }
  }
  const vertexIndex = new Map(body.vertices!.map((vertex, index) => [vertex.id, index]));
  const edgeIndex = new Map(body.edges.map((edge, index) => [edge.id, index]));
  return {
    vertices: body.vertices!.map((vertex) => ({ id: vertex.id, positionMm: vertex.positionMm })),
    edges: body.edges.map((edge) => {
      const ends = edge.vertexIds.map((id) => vertexIndex.get(id));
      if (ends.length !== 2 || ends[0] === undefined || ends[1] === undefined) fail("incomplete-topology", `edge ${edge.id} does not have two known vertices`);
      return { id: edge.id, start: ends[0]!, end: ends[1]! };
    }),
    faces: body.faces.map((face) => ({
      id: face.id,
      normal: face.normal,
      edges: face.edgeIds.map((id) => {
        const index = edgeIndex.get(id);
        if (index === undefined) fail("incomplete-topology", `face ${face.id} refers to unknown edge ${id}`);
        return index!;
      }),
    })),
  };
}

/** A Solid of the runtime state with plane and cylinder faces, straight and circular edges, as round clearance input. */
export function roundInputFromBody(body: RuntimeState["bodies"][number]): RoundBodyInput {
  const fail = (reason: string, detail: string): never => { throw new UnsupportedClearanceBody(reason, `body ${body.id}: ${detail}`); };
  if (body.type !== "Solid") fail("not-a-solid", `it is a ${body.type}; whole-body clearance needs Solid bodies`);
  const otherFaces = body.faces.filter((face) => !face.planar && !(face.surfaceType === "Cylinder" && face.radiusMm !== null && face.axisOriginMm && face.axisDirection));
  if (otherFaces.length > 0) fail("curved-face", `${otherFaces.length} of its ${body.faces.length} faces are neither planes nor cylinders (${otherFaces.slice(0, 5).map((face) => `${face.id} ${face.surfaceType}`).join(", ")}${otherFaces.length > 5 ? ", ..." : ""})`);
  const otherEdges = body.edges.filter((edge) => !edge.line && !(edge.circle && edge.circleGeometry));
  if (otherEdges.length > 0) fail("curved-edge", `${otherEdges.length} of its ${body.edges.length} edges are neither straight nor circular (${otherEdges.slice(0, 5).map((edge) => `${edge.id} ${edge.curveType}`).join(", ")}${otherEdges.length > 5 ? ", ..." : ""})`);
  if (body.faceIds.length !== body.faces.length || body.edgeIds.length !== body.edges.length) fail("incomplete-topology", "its face or edge list is shorter than its topology");
  const vertices = body.vertices ?? [];
  // The same guard as on the flat path: a body read short of its topology could still look closed. Here the extent of
  // what was read is the box of its vertices and of the whole circles that carry its circular edges; the kernel's
  // bounds of the body must not reach beyond it.
  if (body.boundsMm) {
    for (let axis = 0; axis < 3; axis += 1) {
      let low = Infinity; let high = -Infinity;
      for (const vertex of vertices) { low = Math.min(low, vertex.positionMm[axis]!); high = Math.max(high, vertex.positionMm[axis]!); }
      for (const edge of body.edges) {
        const circle = edge.circleGeometry;
        if (!edge.circle || !circle) continue;
        const length = Math.hypot(...circle.normal);
        const reach = circle.radiusMm * Math.sqrt(Math.max(0, 1 - (circle.normal[axis]! / length) ** 2));
        low = Math.min(low, circle.centerMm[axis]! - reach); high = Math.max(high, circle.centerMm[axis]! + reach);
      }
      if (body.boundsMm.min[axis]! < low - 1e-6 || body.boundsMm.max[axis]! > high + 1e-6) fail("incomplete-topology", "the kernel's bounds of the body reach beyond its vertices and circular edges");
    }
  }
  const vertexIndex = new Map(vertices.map((vertex, index) => [vertex.id, index]));
  const edgeIndex = new Map(body.edges.map((edge, index) => [edge.id, index]));
  const ends = (edge: RuntimeState["bodies"][number]["edges"][number]): number[] => edge.vertexIds.map((id) => {
    const index = vertexIndex.get(id);
    if (index === undefined) fail("incomplete-topology", `edge ${edge.id} refers to an unknown vertex`);
    return index!;
  });
  return {
    vertices: vertices.map((vertex) => ({ id: vertex.id, positionMm: vertex.positionMm })),
    edges: body.edges.map((edge) => {
      const indices = ends(edge);
      if (edge.line) {
        if (indices.length !== 2) fail("incomplete-topology", `edge ${edge.id} does not have two known vertices`);
        return { id: edge.id, kind: "line" as const, start: indices[0]!, end: indices[1]! };
      }
      const circle = edge.circleGeometry!;
      return { id: edge.id, kind: "arc" as const, centerMm: circle.centerMm, radiusMm: circle.radiusMm, normal: circle.normal, startMm: circle.startMm, midpointMm: circle.midpointMm, endMm: circle.endMm, vertices: indices };
    }),
    faces: body.faces.map((face) => {
      const edges = face.edgeIds.map((id) => {
        const index = edgeIndex.get(id);
        if (index === undefined) fail("incomplete-topology", `face ${face.id} refers to unknown edge ${id}`);
        return index!;
      });
      return face.planar
        ? { id: face.id, kind: "plane" as const, normal: face.normal, edges }
        : { id: face.id, kind: "cylinder" as const, axisOriginMm: face.axisOriginMm!, axisDirection: face.axisDirection!, radiusMm: face.radiusMm!, edges };
    }),
  };
}
