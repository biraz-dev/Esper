# Adaptive export: the build plan (hand-over)

Written 6 December for whoever continues. **Nothing is built yet**; this records the decisions and the
design worked out against the real code, so the next session does not have to find them again.
The measurements and the questions are in `docs/adaptive-grid.md`.

## What the owner decided (6 December)

All five picks of `docs/adaptive-grid.md`, each still theirs to change:

1. **Export first**, the screen later.
2. **4 times finer, with room for 8.** The first step for the live site is 2 times.
3. **A tick on a converted object**, off by default (say "Finer where detailed", under Detail).
   Read and written in `rust/src/project.rs`. With the tick off, an export is byte for byte today's.
4. **Detail is wherever today's result misses the true surface by more than a twentieth of a cell**,
   not creases only.
5. **Smooth may keep creases over 30 degrees**, as an option, today's 60 staying the default. Small
   and separate (`src/smooth-source.ts`).

Their own words: jagged detail in the exported mesh is the concern, because it shows in the print; they
want to stay in pure SDF; "adaptive is the way to go"; they feel a factor of ten short.

## What the code turned out to be

- An export's field is sampled on one world lattice (`rust/src/field.rs`), meshed in chunks by
  `sdf::mesh_lattice` (`triangulate_with` in `rust/src/sdf.rs`: six tetrahedra a cell, all sharing the
  body diagonal 0 to 6; vertices by linear interpolation in global index order; zero-area triangles
  dropped by `triangle()`; `tied_sample` lifts lone zeros). The soup is 21 floats a triangle.
- `assemble_chunks` (field.rs) then tags owners, runs `sharp::sharpen` (when `plan.exact_near`) and
  `transfer_source_normals`. **This is where the adaptive pass belongs: after `sharpen`, before the
  normals transfer.** It has `dynamic.field.values`, `dynamic.dims`, the lattice and
  `dynamic.plan.evaluate_at(&volumes, p, reach)` for exact values at any point.
- `exact_near` (bit 2 of plan header 17, set by `fieldPlan` in `src/volume.ts`) is on for settled and
  export jobs alike. The tick must reach Export STL only: add a new bit (4) that only the export sets.
- **The trap the note missed: signs.** `volume_at` gives the exact distance near the surface but takes
  its sign from the stored grid's trilinear reading. At lattice points between the grid's own samples
  that sign is wrong within about half a voxel of a crease, exactly where finer cells are wanted. So
  finer export cells need **exact signs from the source triangles**. The conversion's own tool does
  this: a +Z ray and the winding below the point (`Bvh::scanline`, `merge_crossings`, the offsets
  `voxel * 1.414213562e-7` and `1.732050808e-7`, a second pair if the crossings do not balance; see
  `grid_from_mesh` and the `winding` closure in `external_decisions`, `rust/src/volume.rs`). Winding
  counts **every** triangle; distances use the outer ones only (`Bvh::from_mesh(.., external)`), so a
  source volume needs a second index of all its triangles (add `scan: Option<Bvh>` to field.rs's
  `Volume`, built before the pass).
  A stored sign is provably right when the exact distance is over 0.87 voxel (trilinear of exact
  corner values), so ask the ray only when the distance is under one voxel.
- `sharpen` leaves vertices decided by a stored volume where they are (`pins`), so on a pure converted
  mesh it should change little. It does give primitives and cuts (the owner's cube pad) exact edges,
  and after it triangles are no longer confined to their cells. Do not run it on the finer cells in
  the first step, and do not undo it where it worked.

## The design (watertight by construction, no tables)

Refining the six-tetrahedra cell by two gives the same six-tetrahedra pattern in each of the eight
smaller cells, and each coarse face triangle becomes four fine ones. That makes a simple join possible.

1. **Plain copy.** Mesh every surface cell again with a small per-cell mesher that reproduces
   `triangulate_with`'s positions bit for bit (unit-test it against `mesh_lattice`). A cell is
   **plain** when all its triangles are found, bit for bit, in the sharpened soup; otherwise sharpen
   changed it: set N.
2. **Detail map.** For each triangle of the sharpened soup, the exact field at its centroid and
   corners (`evaluate_at` with a reach of 1.5 steps); over a twentieth of a step marks the centroid's
   cell: set M. (Known limit: a thin part the base lattice misses entirely has no triangle to mark.)
3. **Fine cells** F = M grown by one cell, less N grown by one cell. So every neighbour of a fine cell
   is plain, sharpened edges are never replaced, and there is no cascade along a crisp edge.
4. **Fine values.** On the lattice f times finer inside F: a point gets its **true** value (exact
   distance, exact sign) only when every base cell holding it is in F. Points on a base edge, or in
   a base face, shared with a cell outside F take the **coarse cell's linear value**: along an edge
   `a + (b - a) * k / f`; along a face diagonal the same between its ends; elsewhere in a face the
   two-step path from the face's lowest corner (larger fraction first, ties one fixed way). Compute
   in f64 from the tied samples, then round. These rules depend only on the edge or face, so both
   cells agree, and values along an edge are monotone, so there is exactly one sign change where the
   coarse edge has one. A fine cell with any corner further than 1.75 steps from the surface holds
   no surface: skip its evaluations and give its points a corner's sign.
5. **Mesh the fine cells** with the same six tetrahedra on the fine lattice, vertices kept in a map
   by fine edge. A fine edge lying on a base edge or base face diagonal that carries coarse values
   takes **the coarse vertex itself** (same formula, same bits).
6. **Join.** On a face between a fine and a plain coarse cell, the fine side's boundary inside each
   coarse face triangle is a chain of points from one coarse vertex to the other, lying on the coarse
   triangle's edge. Build the chain from the fine triangles' own edges in that face (by adjacency,
   not by sorting). Replace the coarse cell's triangle that owns that edge by a fan over the chain
   (from the opposite corner when one edge is split, from the centroid when more are). Everything is
   matched by position bits, as the weld downstream does.
7. **Output** = the sharpened soup, less the plain triangles of F and of its face neighbours, plus the
   fine triangles and the fans. Owners as `assemble_chunks` tags them; fine corners' normals from
   their tetrahedron's gradient (the normals transfer runs afterwards).
8. **Report** block count and added memory for a Stats line ("Detail blocks: 2,200, 4.6 MB"), and say
   so in the export's line.

Later steps: 4 times (the same code with f = 4; consider spreading the evaluations over helpers and a
flood of signs from points whose free ball covers their neighbours), sharpening inside the fine
cells, then the same map on screen (needs the GPU display comparison), 8 times last.

## Tests it must pass before it ships

- With no cell marked, the output equals today's, as a set of triangles, bit for bit.
- A broad random search (random blobs, cuts, converted meshes at random poses; f = 2 and 4): every
  export closed and manifold after the weld, passing the print check, nothing allowed for noise.
- The owner's STL (private: never copied into the repository; read by path only) and Suzanne: crease
  error at least halves at f = 2. The measuring scripts are in the scratchpad under
  `adaptive/measure/` (they will not outlive the container; `docs/adaptive-grid.md` has the method).
- An old project opens; a project with the tick saves and opens with it; tick off is byte for byte.
- A scene with a cube pad beside a converted mesh keeps the pad's crisp edges.

## Costs to watch

At f = 2 on the owner's model: roughly 0.7 million exact evaluations with rays (a few seconds on one
helper) and about twice the triangles in the fine cells. The export must stay off the page's thread.
