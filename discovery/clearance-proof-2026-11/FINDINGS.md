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

# Extension to round features (2026-11-28, branch `feat/body-clearance-round`)

The tool now also measures Solids whose faces are planes and circular cylinders and whose edges are lines and circular
arcs (`src/plasticity/body-clearance-round.ts`): drilled holes, pins, bosses, tubes, slots with round ends, filleted
straight edges, blind holes, counterbores, stepped shafts. Pairs of flat-faced bodies still take the path proven above.

## Result

- 240,000 generated pairs: 0 failures. For 160,000 the gap is known in closed form from the construction; the largest
  error is 1.6e-13 mm. All 240,000 are also bracketed from both sides by the proven flat path on polygon bodies inside
  and around the round ones (256 segments per circle; widest bracket 0.0033 mm), and checked for the closest points,
  the order of the bodies and sliding along the closest pair.
- The round path on the 12 flat-faced families against the exact integer reference: 24,000 pairs, 0 failures,
  largest error 4.3e-12 mm.
- 27 deliberate defects planted in the round path: all 27 caught.
- 1,406 pairs of kernel-built bodies in a live 26.1.3 document: 0 failures. Every designed fit reads its designed gap
  within 1.7e-13 mm. The kernel's point-to-body distance puts every closest point at the reported distance from the
  other body within 1.8e-13 mm. Of 3,201,264 points spread over the bodies' boundaries the kernel found none nearer
  than the reported minimum. The kernel's interference check agreed with every status.

## What the kernel gives (probe, isolated instance)

| built | faces | edges |
|---|---|---|
| free cylinder | 2 Plane, 1 Cylinder | 2 Circle with no vertex |
| through hole, blind hole, boss | Plane, 1 Cylinder | Line, 2 Circle with no vertex |
| half-round notch, hole that breaks a side wall, slot with round ends | Plane, Cylinder | Line, Circle with 2 vertices (arcs), 2 rulings per cylinder face |
| tube | 2 Plane, 2 Cylinder | 4 Circle with no vertex |
| cross-drilled holes | Plane, 4 Cylinder | Line, Circle, 4 Ellipse (refused) |

A full circle has no vertex and a full cylinder face has no seam. `circleGeometry` carries centre, radius, normal,
start, midpoint and end. A cylinder face is always bounded by circles about its axis and lines parallel to it; anything
else (an ellipse where a hole meets a sloped face or another hole) is refused.

## Method

See the head of `body-clearance-round.ts` and `docs/tool-reference.md`. In short: vertex against face; edge against
edge; critical points inside an edge against the inside of a face; the common perpendicular of two skew cylinder axes;
points of the curves in which two faces cross away from every edge. Critical points along an arc are the roots of a
derivative; an interval is dropped only when a bound on the next derivative proves it holds no root, and what
survives is walked and bisected. Two arcs are searched from both sides. Every candidate is measured between two real
points on the trimmed features.

## Generated pairs (`npm run proof:round-clearance`, summaries in `round-1/`)

| family | pairs | failed | apart | in contact | one inside the other | gap known by construction | max error vs construction mm | widest bracket mm |
|---|---|---|---|---|---|---|---|---|
| aligned-round | 20000 | 0 | 13688 | 6269 | 43 | 0 | | 0.0033 |
| bar-across-pin | 20000 | 0 | 16045 | 3955 | 0 | 20000 | 9.6e-14 | 0.0000 |
| key-in-slot | 20000 | 0 | 18045 | 1955 | 0 | 20000 | 1.4e-13 | 0.0010 |
| nested | 20000 | 0 | 13290 | 0 | 6710 | 20000 | 1.3e-13 | 0.0015 |
| pin-and-block | 20000 | 0 | 16045 | 3955 | 0 | 20000 | 1.6e-13 | 0.0016 |
| pin-in-hole | 20000 | 0 | 15892 | 4108 | 0 | 20000 | 1.5e-13 | 0.0018 |
| pin-over-plate | 20000 | 0 | 15892 | 4108 | 0 | 20000 | 1.3e-13 | 0.0000 |
| pin-through | 20000 | 0 | 0 | 20000 | 0 | 20000 | | 0.0000 |
| random-round | 20000 | 0 | 7812 | 12038 | 150 | 0 | | 0.0025 |
| rim-near-axis | 20000 | 0 | 11234 | 8766 | 0 | 0 | | 0.0026 |
| tilted-shaft | 20000 | 0 | 19896 | 104 | 0 | 0 | | 0.0015 |
| two-pins | 20000 | 0 | 17001 | 2999 | 0 | 20000 | 1.4e-13 | 0.0023 |
| total | 240000 | 0 | 164840 | 68257 | 6903 | 160000 | 1.6e-13 | 0.0033 |

Families: `pin-in-hole` (coaxial and off centre; clearance R - r - offset), `pin-over-plate` (standing, lying, tilted),
`two-pins` (skew side by side, parallel, end to end with an offset: rim to rim), `pin-and-block` (pin against a face, an
edge, a filleted edge), `bar-across-pin` (a corner edge passing a pin's side), `key-in-slot` (round-ended key in a
round-ended slot), `nested` (shaft in a tube's bore; pin wholly inside a solid block), `pin-through` (a pin through the
middle of a plate, two pins through each other: shared volume with no edge contact), `tilted-shaft` (a shaft in a bore
tilted by 1e-9 to 0.01 rad), `rim-near-axis` (a rim passing within 0 to 0.3 mm of a ring's axis), `random-round` and
`aligned-round` (random prisms: pins, tubes, holed plates, rounded blocks, keys, slotted plates, blocks; random poses,
and poses with parallel or perpendicular axes).

A zero in the bracket column means the polygons happen to touch the circle exactly at the closest point (the family's
symmetry); those families have a constructed truth. For the four families without one, the truth is known only to the
width of the bracket.

Run: `sh discovery/clearance-proof-2026-11/run-round.sh FAMILY[,FAMILY...]`.

## Planted defects (`npm run proof:round-clearance-mutants`, `round-mutants/round-mutants.json`)

| defect | what is wrong | first caught by | pairs run until caught |
|---|---|---|---|
| no-vertex-face | vertices are not tested against faces | random-round seed 5 | 59 |
| no-arc-samples-on-faces | sample points of arcs are not tested against faces (families of equally near pairs) | pin-over-plate seed 1 | 2 |
| no-edge-ends | the ends of an edge are not tested against the other edge | aligned-round seed 110 | 1320 |
| no-arc-critical-points | points inside an arc are not tested against the other edge | rim-near-axis seed 1 | 10 |
| no-line-line | two straight edges are not compared | random-round seed 1 | 11 |
| no-edge-face | points inside an edge are not tested against the inside of a face | bar-across-pin seed 1 | 5 |
| no-face-face | points inside two faces are not tested | two-pins seed 1 | 3 |
| no-skew-perpendicular | the common perpendicular of two skew cylinders is not tested | two-pins seed 1 | 3 |
| no-plane-cylinder-crossing | a cylinder that crosses a plane face away from every edge is not found | pin-through seed 1 | 8 |
| no-cylinder-cylinder-crossing | two cylinders that cross away from every edge are not found | pin-through seed 3 | 32 |
| no-containment | a body inside the other is reported as apart | nested seed 1 | 7 |
| parity-inverted | inside and outside are swapped | key-in-slot seed 1 | 6 |
| containment-ignores-cylinders | rays do not count crossings of cylinder faces | key-in-slot seed 2 | 18 |
| cylinder-face-ignores-angle | a cylinder face is taken as the full ring between its circles | key-in-slot seed 2 | 18 |
| cylinder-face-untrimmed | the nearest point on a cylinder counts even when it is off the face | key-in-slot seed 1 | 6 |
| plane-face-ignores-arcs | round boundaries of a planar face are ignored in the trim test | key-in-slot seed 1 | 6 |
| arc-wrong-way-round | an arc is taken as the other part of its circle | key-in-slot seed 1 | 6 |
| arc-untrimmed | the nearest point on an arc is taken on its whole circle | key-in-slot seed 6 | 66 |
| no-line-cylinder-approach | the point of a straight edge nearest to a cylinder axis is not tested | bar-across-pin seed 1 | 5 |
| no-arc-plane-extremes | the highest and lowest points of an arc over a plane are not tested | aligned-round seed 22 | 264 |
| no-arc-cylinder-approach | the points of an arc nearest to a cylinder axis are not tested | tilted-shaft seed 1 | 9 |
| root-bound-too-small-line | the root search discards intervals with a bound that is too small (arc against line) | tilted-shaft seed 1 | 9 |
| root-bound-too-small-circle | the root search discards intervals with a bound that is too small (arc against arc) | rim-near-axis seed 1 | 10 |
| coarse-roots | a root is located to 1e-4 rad only | rim-near-axis seed 10 | 118 |
| face-face-unprojected | a point inside two faces is measured where the formula put it, not on the faces | two-pins seed 1 | 3 |
| arc-arc-weak-search | two arcs are searched along the first arc only, and a run of surviving intervals gives one root only | rim-near-axis seed 163 | 1954 |
| contact-tolerance-wide | gaps below 0.01 mm count as contact | two-pins seed 6 | 63 |

## Live (`npm run accept:native-round-clearance`, evidence in `live-round-1/evidence.json`)

The kernel built the bodies: cylinders, Boolean union and difference, the fillet command, then a rotation and a move.
Kinds: pin, tube, plate with a drilled hole, plate with a round-ended slot, key with round ends, block with four
filleted edges, plain block, and four joined bodies (boss on a plate, plate with a blind hole, stepped shaft,
counterbored plate). Each body is also known as one or two prisms; the bracket and the boundary points come from them.

- Designed fits, each also rotated (26 pairs): pin 0.05 mm off centre in a hole reads 0.15; pins in a two-hole plate
  0.2 and 0.25; key in slot 0.1; shaft in tube 0.3; pin over a block 0.35; pin resting on it: touching; pin beside a
  fillet 0.4; pin in a blind hole 0.2; boss in a cover's hole 0.25; stepped shaft in a counterbore 0.05 (at the
  shoulder); pin through the middle of a plate: interfering.
- Five random scenes of 24 bodies, every pair (1,380): 1,173 clear, 207 interfering, 0 unsupported, 0 unresolved.
  1,375 pairs took the round path, 5 the flat path.
- Brackets from 720-segment polygons: widest 0.00017 mm.

## What the proof and the review found in the round path

1. Roots of the derivative were at first taken at the middle of an interval once too many intervals survived; a slid
   pair read 1.1e-8 mm too much. Roots are now bisected.
2. Review: with two cylinder axes 5e-8 to 1e-6 rad from parallel (a shaft in a bore of an imported assembly), the
   common-perpendicular formula lost its accuracy and the pair it gave was accepted where the formula put it: a 0.1 mm
   clearance read 0.056. Every face-face candidate is now put on the first face and measured to the nearest real
   point of the second. Family `tilted-shaft` covers it.
3. Review: the guard that compares what was read with the kernel's bounds was skipped for round bodies. It is back.
4. Review: an arc that passes close to the axis of another circle could lose its closest pair. Two arcs are now
   searched from both sides and a run of surviving intervals gives every root. Family `rim-near-axis` and the planted
   defect `arc-arc-weak-search` cover it.
5. A design slip of the live check itself (a shoulder gap of 0 where 0.05 was meant) was reported by the tool as
   touching, which was right.

## Limits of the round proof

- Truth is exact for 160,000 pairs and for the designed live fits. For the random families it is a bracket of at most
  0.0033 mm (generated) or 0.00017 mm (live), plus the kernel's point-to-body distance at the closest points.
- All generated bodies are prisms. Joined bodies (bosses, blind holes, counterbores, stepped shafts) are in the live
  check only.
- Cones, spheres, tori, splines and ellipse edges are refused, so countersinks, cross-drilled holes and holes through
  sloped faces are not measured.
- The round path is solved in doubles. No exact reference exists for it; "exact" is claimed for the flat path only.
- Imported STEP bodies were not tested.
