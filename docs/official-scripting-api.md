# Plasticity's official scripting API and MCP server

Checked on 2026-12-17 against <https://share.plasticity.xyz/scripting/> (API reference,
Concepts, Examples). The vendor marks the API "extremely experimental, and guaranteed to
change", so recheck before relying on any detail here.

## What it is

- Plasticity's own kernel API, exposed to JavaScript. The same
  functions run in two places: the **desktop beta** through a built-in MCP server, and
  Plasticity's server through a Discord bot.
- Desktop: **Preferences → Network → MCP Server**, then connect an MCP client to
  `http://127.0.0.1:8982`. The reference works offline through `help({ topic })`.
- Tools: `help`, `status`, `screenshot`, `beginTask`, `execute`, `endTask`, `undo`, `redo`.
  `capture` is called inside `execute` scripts. One task at a time; tasks expire after 5 minutes idle.
- `execute({ taskId, code, preview, expectedRevision })` runs a synchronous JS function body.
  `preview: true` rolls every edit back but keeps the return value, log and PNGs.
  A committed script is one undo entry. `expectedRevision` refuses to run on a changed document.
- Units are meters and radians, whatever the display units.
- The server path (`/v2/eval` on share.plasticity.xyz) answers `Unauthorized`. It is for the
  Discord bot, not for us.

## Is it on this Mac?

| Fact | Evidence |
| --- | --- |
| Installed: `/Applications/Plasticity.app` **26.2.7** (bundle id `com.electron.plasticity`) | `Info.plist` |
| 26.2 stable release notes (2026-10-19) do not mention MCP or scripting | doc.plasticity.xyz/release-notes/whats-new-2026.2 |
| The vendor says the MCP server is in the **desktop beta** | scripting home page |
| The app bundle is encrypted (`PLSEC001`), so a string search proves nothing either way | `app.asar` |
| 26.2.7 has `EnableNodeCliInspectArguments` **off**, like 26.2.1 | Electron fuse wire read from the framework binary |

So the beta is most likely needed, and our CDP adapter most likely cannot attach to the
installed 26.2.7 (see `plasticity-26-2-compatibility.md`). Neither is verified live yet.
To verify: open Plasticity, look for Preferences → Network → MCP Server, enable it, then run
`node scripts/probe-official-mcp.ts --help-topic guide`. The probe is read-only: it lists
tools and reads `help`, and never calls `beginTask`, `execute`, `undo` or `redo`.

Register it in Claude Code only after the probe answers:

```sh
claude mcp add --transport http plasticity-official http://127.0.0.1:8982
```

## Coverage against our server

"Official" means a documented function in the API reference. "Ours" means this repo's tools.

| Area | Official API | Gap that ours still fills |
| --- | --- | --- |
| Primitives and sketch curves | `op.makeBoxes`, `makeCylinders`, `makeSpheres`, `makeCircles`, `makeArcs`, `makeEllipses`, `makePolygons`, `makePolylines`, `makeHelices`, `makeSplines`, `makeBSplines`, `makeSheetRectangles/Circles/Polygons`, `sketch(csys, wires)`, `makeShape()` | Text, cone and torus primitives (revolve covers the last two), construction planes and the workplane |
| Solid modeling | `extrude`, `revolve`, `sweep`, `loft` (guides, edge and vector constraints), `boolean`, `fillet`, `chamfer`, `fullRound`, `makeFaceBlends` (conic, G2, hold-line chamfer), `hollow`, `thicken`, `offsetFaces`, `draftFaces`, `transformFaces`, `patternFaces`, `splitBodies`, `imprint`, `project`, `replaceFaces`, `extendFaces`, `heal`, `simplify` | Our parametric feature tools (holes, counterbores, bosses, snap fits, hinges, tongue and groove, vents, enclosures) are recipes; they can become JS scripts on top of the official ops |
| Surfacing | `makeSheetBSplines` (any degree, custom knots), `makeConstrainedSheets` (fit through points with normals and tolerances), `fillHoles` (methods `CreatePatch`, `TrimToHole`, `TrimToSheet`, `ExtendAdjacent`; G0 to G3 continuity; supporting bodies), `coverFaces`, `joinSheets`, `makeCurvesOnFaces`, `updateControlPoints`, `deleteControlPoints`, `raiseComplexity`, `insertKnotsInEdges`, `imprintIsoparams`, `makePolysplines`, `reconcilePolysplines`, `extendEdges`, `trimEdges`, `unjoin` | Named UI commands with no direct twin: Square, Edge/Surface/Project Align, Bridge curves, Untrim, Unwrap. `fillHoles` reports `XNurbsG0..G2` diagnostics, so it likely reaches the xNURBS solver, but the docs do not say so |
| Analysis | `ev.edgesContinuities` (G0/G1/G2 with interval), `facesCurvatures`, `edgesCurvaturesAtParameters`, `massProperties`, `distances`, `collisions`, `boxesCollisions`, `rayIntersections`, `faults`, `boxes`, `boxesOriented`; 58 `ev` functions in all | Strength, FEM, fastener, fracture and material-test tools are ours alone |
| Topology selection | `find.*` (faces by surface class, tangent/fillet-connected, edges by convexity, circular, boundary), `q.madeBy/derivedFrom/of/sharedBy/and/or/not`, `track` | None; `q` queries follow faces through edits, which our ID-based tools do not |
| Visual checks | `capture` with views, perspective camera, section cuts, zebra, isophotes, draft, curvature, topo, face direction, Studio and Cycles (Metal GPU, denoise), annotations, labels, continuity and curvature-comb plots | Our viewport screenshot and hidden-line SVG export |
| Scene | `scene.children/name/parent/rename/hide/unhide/move/createGroup/material`, `selection.add/remove/clear`, `viewport` | Instances (read and transform only officially), measurements as persistent objects, locking, reference meshes |
| File exchange | `io.import` and `io.export`, STEP and Parasolid only; export and Parasolid import need a paid licence | OBJ, IGES, SAT, SVG, STL/3MF for printing, reference-mesh import |
| History | `undo`, `redo`, revision checks, one undo entry per script | `changes_since`, `wait_for_change`, construction journal |

## Recommendation

1. Install the beta side by side (a Studio licence allows Stable and Beta together), but only
   with the owner's yes.
2. Probe it read-only, then register it as `plasticity-official`.
3. Move our high-level tools to generate official `execute` scripts instead of driving the
   renderer through CDP. That removes the fuse problem, survives Plasticity updates, and keeps
   our domain tools (strength, fasteners, print prep, references) as the value we add.
4. Keep the CDP adapter for 26.1.3 and prepared copies until the port is done.
