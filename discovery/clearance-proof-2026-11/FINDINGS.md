# Proof of `plasticity_measure_body_clearance` (2026-11-28)

The tool gives the exact minimum distance between two Solids with planar faces and straight edges
(`src/plasticity/body-clearance.ts`, adapter `src/plasticity/body-clearance-measure.ts`). This file says how that was
tested and what was measured. Plasticity 26.1.3, isolated instance; tree: branch `feat/body-clearance`.

## Result

- 1,200,000 generated body pairs against an exact reference: 0 failures. Largest distance error 5.9e-12 mm
  (5.2 units in the last place of the largest coordinate of its pair). 800,000 of the pairs also carry a truth known
  from their construction alone, and the reference matched it exactly (as fractions) every time.
- 23 deliberate defects planted in the tool: the proof failed all 23.
- 3,924 pairs of bodies built by the Plasticity kernel in a live document: 0 failures. Largest difference from the
  exact reference 6.8e-14 mm. The kernel's own point-to-body distance put every closest point at the reported
  distance from the other body within 7.1e-14 mm, and found no vertex of either body nearer than the reported
  minimum in 108,348 checks. The kernel's interference check agreed with the status of every pair.
- The measurement changed nothing: revision, Undo depth, Redo depth and body list were equal before and after.

## How a pair is judged

`scripts/clearance-proof/check.ts`, per pair:

1. Exact reference (`exact.ts`). Every body is also a union of convex pieces in integer coordinates. Two bodies
   overlap when two pieces have no separating axis; else their distance is the minimum over piece pairs of the
   distance of two convex polytopes. BigInt arithmetic, no rounding, no code shared with the tool, a different method
   (the tool never sees the pieces, only the merged boundary).
2. Truth by construction, where the family has one (a peg with chosen clearances, a ridge at a chosen height). The
   reference must equal it exactly. This tests the reference.
3. The tool's distance must be within 1e-9 mm of the reference; its relation (apart, in contact, one inside the
   other) must match.
4. The two closest points must lie on the features the tool names and be the reported distance apart.
5. Swapping the bodies must give the same distance and the mirrored relation.
6. Sliding the second body along the closest pair by 0.5 and 0.999 of the distance must leave exactly the rest; by
   1.0 it must read contact; by 1.01 it must not read more than 0.01 of the distance.

## Generated pairs (`npm run proof:body-clearance`, summaries in `run-1/`)

| family | pairs | failed | apart | touching | overlap | truth by construction | exact solves | max error mm | max error ulp | gaps mm | largest coordinate mm |
|---|---|---|---|---|---|---|---|---|---|---|---|
| boxes-tiny-gap | 100000 | 0 | 78514 | 15173 | 6313 | 100000 | 179981 | 2.27e-14 | 0.97 | 1e-06 to 0.00173 | 195 |
| boxes | 100000 | 0 | 78466 | 15167 | 6367 | 100000 | 183484 | 1.35e-13 | 1.41 | 0.001 to 67.3 | 666 |
| combs | 100000 | 0 | 89900 | 10100 | 0 | 100000 | 32106 | 1.09e-13 | 1.66 | 0.001 to 0.957 | 350 |
| lumps | 100000 | 0 | 40166 | 0 | 59834 | 100000 | 0 | 9.99e-14 | 1.44 | 0.001 to 3 | 411 |
| peg | 100000 | 0 | 37680 | 18699 | 43621 | 100000 | 66619 | 4.21e-13 | 5.16 | 0.001 to 1.82 | 463 |
| polycubes-aligned | 100000 | 0 | 89478 | 1994 | 8528 | 0 | 338547 | 1.53e-13 | 5.13 | 1 to 72.3 | 267 |
| polycubes | 100000 | 0 | 81197 | 0 | 18803 | 0 | 42009 | 1.85e-13 | 4.65 | 0.000889 to 80.3 | 380 |
| random-convex | 100000 | 0 | 77996 | 0 | 22004 | 0 | 35649 | 5.23e-12 | 1.56 | 0.000514 to 177 | 2.01e+04 |
| random-stars | 100000 | 0 | 42170 | 1 | 57829 | 0 | 38935 | 1.96e-13 | 2.83 | 0.00136 to 70.1 | 403 |
| ridges-exact-input | 100000 | 0 | 66514 | 16716 | 16770 | 100000 | 148677 | 0.00e+00 | 0.00 | 0.000977 to 5 | 1.88e+05 |
| ridges | 100000 | 0 | 66514 | 16716 | 16770 | 100000 | 191364 | 5.91e-12 | 0.67 | 0.001 to 5 | 9.12e+04 |
| vertex-over-plate | 100000 | 0 | 59928 | 20072 | 20000 | 100000 | 0 | 8.88e-14 | 1.17 | 0.003 to 30 | 537 |
| total | 1200000 | 0 | 808523 | 114638 | 276839 | 800000 | 1257371 | 5.91e-12 | 5.16 | | |

Families: `boxes` (gap, touch or overlap chosen per axis; face, edge and corner gaps), `boxes-tiny-gap` (gaps from
1e-6 mm, around the contact tolerance), `vertex-over-plate` (a rotated convex body, lowest vertex at a chosen height),
`peg` (a box in a square through-hole, in a closed cavity, or in solid material), `combs` (interleaved fingers; the
closest approach is inside a slot), `lumps` (a body in two lumps, one of them inside a block or its cavity), `ridges`
(two wedges whose ridge edges cross at a chosen height, at angles down to 1e-7 rad, bodies up to 180 m long 30 mm
wide), `ridges-exact-input` (the same with coordinates that are exact doubles), `random-convex` (hulls of random
points), `random-stars` (non-convex prisms, half with a through-hole: concave edges, faces with holes, no axis
alignment), `polycubes` (unions of grid cells: L, U, T, frames, tunnels, cavities), `polycubes-aligned` (the same at
whole-unit offsets: coplanar and edge contact). Every pair gets an exact random rigid motion (rational rotation).

"exact solves" counts closest-point solves of two edges done in integer arithmetic.

Run: `sh discovery/clearance-proof-2026-11/run-all.sh FAMILY[,FAMILY...]` (100,000 seeds per family in chunks of
10,000; a chunk with a summary is skipped). Totals: `python3 discovery/clearance-proof-2026-11/summarize.py discovery/clearance-proof-2026-11/run-1`.
The runner exits non-zero when any pair fails.

## Planted defects (`npm run proof:body-clearance-mutants`, `mutants/mutants.json`)

| defect | what is wrong | first caught by | pairs run until caught |
|---|---|---|---|
| no-vertex-face-first | vertices of the first body are not tested against faces of the second | vertex-over-plate seed 1 | 3 |
| no-vertex-face-second | vertices of the second body are not tested against faces of the first | vertex-over-plate seed 1 | 3 |
| no-edge-edge | edge pairs are not tested | boxes seed 1 | 1 |
| no-edge-through-face-first | edges of the first body through faces of the second are not found | random-stars seed 3 | 34 |
| no-edge-through-face-second | edges of the second body through faces of the first are not found | random-stars seed 3 | 34 |
| no-interior-edge-pair | two edges are only compared at their ends | ridges seed 1 | 7 |
| no-exact-near-parallel | nearly parallel edges are only compared at their ends | ridges seed 8 | 91 |
| no-end-case | one of the four end cases of an edge pair is missing | polycubes seed 1 | 11 |
| wrong-end-projection | an end of one edge is projected to the wrong side | polycubes seed 29 | 347 |
| no-containment | a body inside the other is reported as apart | lumps seed 1 | 6 |
| containment-one-lump | only one lump of a body is tested for lying inside the other | lumps seed 1 | 6 |
| parity-inverted | inside and outside are swapped | vertex-over-plate seed 1 | 3 |
| edge-prune-too-eager | edge pairs are dropped by a bound that is too tight | boxes seed 1 | 1 |
| vertex-prune-too-eager | vertex-face pairs are dropped by a bound that is too tight | vertex-over-plate seed 2 | 15 |
| box-prune-too-eager | vertices are dropped by a body bound that is too tight | polycubes seed 4 | 47 |
| vertex-face-ignores-trim | a vertex is measured to the whole plane of a face, not to the trimmed face | boxes seed 1 | 1 |
| through-face-ignores-trim | an edge that crosses the plane of a face counts as crossing the face | boxes seed 1 | 1 |
| face-trim-skips-edge | the last boundary edge of every face is ignored in the trim test | vertex-over-plate seed 1 | 3 |
| contact-tolerance-wide | gaps below 0.001 mm count as contact | boxes-tiny-gap seed 1 | 2 |
| wrong-foot-point | the closest point on a face is on the wrong side of the vertex | vertex-over-plate seed 1 | 3 |
| wrong-feature | the closest feature names the wrong end of an edge | polycubes-aligned seed 1 | 12 |
| float-near-parallel | nearly parallel edges are solved in doubles, not exactly | ridges seed 20 | 235 |
| float-near-parallel-bound | the test for when the exact solve is needed is too optimistic | ridges seed 8 | 91 |

Not covered by a planted defect: the input checks of `prepareClearanceBody`, the rules for rays that decide nothing
in `insideSolid`, and the adapter. The unit tests cover the input checks and the adapter.

## Live (`npm run accept:native-body-clearance`, evidence in `live-1/evidence.json`)

Bodies were built by the kernel: boxes joined by Boolean union (L, U, T, plus, frame with a through-hole, blind
pocket, steps, comb, Z), boxes with one edge cut by the kernel's chamfer, then rotated about a random axis and moved.
So the tool read real B-Rep topology: merged faces, faces with a hole, long edges, sloped faces. The kernel's
vertices were within 2.3e-13 mm of the exact model.

- Designed fits (24 pairs, each also rotated): peg in a square through-hole with side clearances 0.2, 0.35, 0.25,
  0.5 reads 0.2; block in a blind pocket reads 0.15; two combs read 0.25; contact on a face, an edge and a corner
  reads touching; a 4 x 5 x 6 overlap reads interfering with 120 mm3; a block inside another reads interfering with
  60 mm3; gaps 0.05, 0.25, 0.3 read as built.
- Five random scenes of 40 bodies, every pair (3,900): 3,751 clear, 1 touching, 148 interfering, 0 unsupported,
  0 unresolved. Smallest gap 0.017 mm.
- Contact tolerance, measured apart from the script: boxes 2e-6, 5e-6 and 9e-6 mm apart read touching and the
  kernel's clash test reports an abutment; at 2e-5, 1e-4 and 1e-3 mm they read clear with that distance and the
  kernel reports no contact. So 1e-5 mm is where the kernel itself stops telling a gap from contact.

## What the proof found in the tool

1. A face 180 m long and 30 mm wide was refused as not planar: its normal was taken from two far corners, which are
   nearly in line. The normal now comes from two edges (1 of the first 130,000 pairs).
2. The closest points of two crossing edges were solved in doubles unless the edges were within 5.7 degrees of
   parallel; at 11 degrees the error reached 3.5e-11 mm. The winning edge pair is now solved once more in integer
   arithmetic; the largest error fell to 5.9e-12 mm.
3. An independent review found no defect in the tool. It found two false alarms of the checker (the same far-corner
   normal, in `check.ts`), a runner that exited 0 with failed pairs, and doc claims that said more than the code.
   All are corrected, and the runs above are from after the corrections.

## Limits of this proof

- Flat-faced bodies only; the tool refuses everything else and nothing here tests curved bodies.
- Live bodies are box unions and chamfered boxes. Imported STEP bodies were not tested; a body whose vertices lie
  more than 1e-7 mm off their face planes is refused (`face-not-planar`).
- The generated bodies have at most a few hundred edges. Larger bodies were only timed (4,800 x 4,788 edges: 2 s),
  not compared with the reference.
- The reference and the tool both rest on the same statement of the problem (distance of two polyhedra). The
  kernel's point-to-body distance in the live run is the one check from outside.
