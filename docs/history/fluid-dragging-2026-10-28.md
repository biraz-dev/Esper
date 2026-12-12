# Toward fluid dragging: stages 1–3 (2026-10-28)

Three commits on a working branch, after the far-field caps work. Each one can be reverted on its own, newest first.

| Stage | Commit | What it does | Changes output? |
| --- | --- | --- | --- |
| 1 | – | Samples and meshes on one fixed world lattice | **Yes, slightly** (see below) |
| 2 | – | Reuses a lone volume's mesh while it is moved or rotated | No: equals a fresh computation |
| 3a | – | Keeps static volumes' distance results between poses | No: warm equals cold byte for byte |
| 3b | – | Meshes in 16-cell chunks and reuses unchanged chunks | No: equals the whole-grid triangle set |
| 3c | earlier commits, `2600014` | Meshes only each chunk's own cells in Rust; tighter hot loops | No: same triangles |

## Stage 1: one world lattice

Before, the sampling grid followed the scene's bounds, so every sample moved whenever anything moved, and nothing could be reused. Now samples sit on one fixed lattice:

- spacing is exactly the voxel size;
- the lattice is offset by fixed fractions (.173, .319, .437) so samples avoid axis-aligned planes;
- coordinates are computed from global integer indices, integer part first, so a sample shared by two poses has bit-identical coordinates;
- the Rust mesher (`sdf_mesh_lattice`) builds corners and gradient taps from those global indices in double precision.

**This is the one geometry change.** Output is no longer byte-identical to v9: vertices move by a fraction of a grid step, because the samples sit elsewhere. The stable-grid prototype measured a median of 0.004–0.014 grid steps, with a handful of vertices beyond one step at thin features, whose sampled shape already depends on where the lattice falls. In exchange, surfaces far from a moving object stop shimmering, and every later stage becomes possible.

## Stage 2: lone volumes move rigidly

A volume alone in its component is sampled in its own rigid frame, keeping only the residual scale (rounded to 12 significant digits). Moving or rotating it reuses the cached local mesh and transforms it. Measured: dragging a lone Suzanne took about 200 ms per update, and now takes 1–6 ms once cached.

## Stage 3: reuse between poses when objects interact

**3a, distances.** Each static volume keeps, per lattice point, its stored value, its exact distance when computed, and the largest cap known to be reached. A capped query that the cache can already answer resolves in JavaScript with the same bits the kernel would return.

**3c, cheaper chunks (later the same day).** The Rust mesher now takes the chunk's own cell range, so it no longer meshes the margin only for JavaScript to discard those triangles. A new Rust test shows that disjoint ranges reproduce the whole grid bit for bit. Chunk signatures reuse the whole grid's stencil. Empty-space skipping lists its samples in one pass instead of collecting and sorting them.

**3b, meshing.** The lattice is cut into fixed 16-cell chunks. Each chunk is meshed from its own samples plus a one-sample margin (what gradient taps and zero ties read), keeping the triangles whose centroid lies in its own cells. A chunk is reused when everything the mesher reads from it is unchanged: every sample's sign, and exact values within one sample of a sign change. Capped far-field stand-ins can change freely without forcing a re-mesh.

## Measurements

Node on a 4-vCPU cloud container, shipped Suzanne at preview quality, blend .25. A sphere moves by .02 per update. "Cold" clears every cache before each update; "warm" is a normal drag. Medians:

| Scene | Cold total | Warm total | Warm sampling | Warm meshing |
| --- | ---: | ---: | ---: | ---: |
| Suzanne + .35 sphere | 194 ms | **57 ms** | 34 ms | 22 ms |
| Suzanne + Suzanne-sized sphere | 285 ms | **152 ms** | 72 ms | 79 ms |
| Lone Suzanne, moved or rotated | ~200 ms | **1–6 ms** | — | — |

For reference, v9 took about 1356 ms for the Suzanne-sized case, and the deployed speed work about 264 ms. Before 3c, warm totals were 72 ms and 215 ms.

The timings were taken three times each and varied by about 5%.

Primitives alone were already smooth. Suzanne with a sphere is faster, but still well short of 60 frames per second. The remaining time is mostly:

- sampling near the moving object, which really does change;
- for a Suzanne-sized sphere, most chunks, because its blend reaches across most of Suzanne;
- the Rust mesher's per-vertex normals (six field samples each), and welding the output into an indexed mesh.

Exact, output-preserving tuning is now near its limit. Replacing `Math.hypot` with a square root would save about 2%, but could change last-bit values, so it was left alone.

## Tests

- Node: all 609 tests pass. New ones check that:
  - rigid reuse equals a fresh computation;
  - warm results equal cold results byte for byte over a drag;
  - chunked meshing produces exactly the whole-grid triangles.
- Rust: 31 tests pass, including `overlapping_lattice_grids_share_identical_triangles`.
- Browser: all 58 Playwright tests pass.
- The byte-for-byte tests compare the fast paths against exact recomputation on the same lattice. Since stage 1, output is not expected to match v9's bytes.

## Memory

The caches are bounded: chunk meshes to 64 MB, plus the operand and rigid caches. `clearVolumeCaches()` empties all of them.

## Next steps, if wanted

- **Superseded: several workers in parallel.** The target is now Tauri, so native threads replace this; see [NATIVE_PATH.md](../NATIVE_PATH.md).
  Original note: Chunks are now independent, so a drag could be split across two to four background workers. On a 4-core device that could roughly halve the big-sphere time. The costs: each worker holds its own copy of Suzanne's grid and caches (more memory, a concern on phones), and GitHub Pages cannot enable shared memory, so data is copied between workers. This is a design change worth deciding together.

- **Chunk-level sampling.** Skip sampling chunks the moving object cannot affect. Its Lipschitz bound gives a certified radius.
- **Multi-resolution sampling.** Fine samples near small objects, coarse ones elsewhere. This is the real fix for small spheres next to Suzanne.
- **Drag-time preview at a coarser step, refined on release.** Now a ready patch: about 32 ms and 64 ms per update while dragging, with an unchanged settled result. See prototype 4. It changes what you see while dragging, so it is your call.
