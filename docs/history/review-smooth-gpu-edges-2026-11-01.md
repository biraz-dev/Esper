# Smooth feedback, the integrated GPU, and clean edges (review, 2026-11-01)

You asked for a review of everything, aimed at three goals: buttery smooth
feedback, deeper use of the integrated GPU, and edges without artifacts. The
general review is [review-2026-11-01.md](review-2026-11-01.md). This one goes
deep on those three goals, with measurements.

All numbers are from this server (no GPU, 4 cores): WebAssembly in Node, as
the worker runs it, one thread, median of five. A typical desktop CPU is
somewhat faster. Nothing here is measured on an integrated GPU; see "What I
need from you".

## What I measured

**Primitive shapes, one update each (Medium detail)**

| Scene | Finished | Of which sharpening | Drag preview 1× | Drag preview 2× |
| --- | ---: | ---: | ---: | ---: |
| Cube and sphere, blended | 176 ms | 21% | 85 ms | 24 ms |
| Sphere cut by a three-sphere subtracting group | 149 ms | 2% | 79 ms | 22 ms |
| Thin slab with 1 hole cutter | 497 ms | 31% | 230 ms | 56 ms |
| Thin slab with 8 hole cutters | 1,346 ms | 34% | 685 ms | 184 ms |
| Thin slab with 32 hole cutters | 5,239 ms | 40% | 3,434 ms | 802 ms |

- **Each extra cutter adds about 150 ms** to the slab's finished update. Every
  sampled point evaluates every shape in its connected group, however far
  away.
- **Sharpening** (crisp creases) is 2–40% of a finished update here. Natively,
  on a tilted cube, it is 45–61% (`profile_settled_meshing`).
- **Meshes are heavy:** 89,000–508,000 triangles per finished update.
  Marching tetrahedra makes many small triangles.

**Bookkeeping on the page, one drag update, meshing excluded**

| SDF objects in the scene | Main-thread time per drag update |
| ---: | ---: |
| 10 | 0.9 ms |
| 50 | 6.7 ms |
| 200 | 84 ms |

- It grows much faster than the scene: 4× the objects costs 12× the time.
  At 200 objects, no meshing speed can make a drag smooth.
- **Without cutters:** nearly the same, 77 ms at 200 objects, so it isn't the
  cutters reaching every cluster.
- **Cause:** the same scene-wide facts are recomputed for every group in
  every update. These are group paths, subtracting groups, which shapes touch
  (box tests between pairs) and lattice membership. The largest parts of the
  profile are bounding-box math, deformer lookups and garbage collection.

**What converted meshes already have and primitives don't**

| | Converted meshes | Primitives |
| --- | --- | --- |
| Drag update | 10–25 ms | whole group re-meshed |
| Settled update | 22–60 ms | see table above |
| Sampling grid | stable | moves with the shape |
| Between poses | samples reused | resampled every update |
| Re-meshing | only the region that changed | whole group |
| Cores | several | one |

The converted-mesh numbers are earlier measurements from STATUS.

Today primitives are the slow path, and they are what people drag most.

**Rendering on an integrated GPU (from the code)**

- A still frame draws:
  - the scene into a half-float target with 4× multisampling;
  - the models a second time for ambient occlusion (8 samples, half resolution);
  - a colour conversion.
- While moving, the frame drops to 2× multisampling and a smaller size, and
  ambient occlusion is off.
- The app never asks which GPU it runs on, so it can't adapt to an integrated
  one or report it.

## Findings, goal by goal

### Buttery smooth feedback

1. **Bookkeeping is the first wall** for larger scenes, and it's cheap to
   fix: compute scene-wide facts once per update, and find touching shapes
   with a spatial index instead of testing all pairs. I expect 200 objects to
   go from 84 ms to a few milliseconds.
2. **Cost per shape is the second.** Evaluating only the shapes whose bounds
   (grown by their blend) reach a block of points should bring the
   32-cutter slab close to the 1-cutter cost. This helps everything after it,
   GPU work included.
3. **Primitives should move onto the converted-mesh machinery:** stable grid,
   reused samples, re-meshing only where the drag changed something, several
   cores. That is what made converted-mesh drags 5–20× faster. It turns
   finished-quality drags into the normal case, so nothing changes when you let
   go and nothing shimmers while you drag. It is the largest item here.

### Deeper use of the integrated GPU

The GPU only draws today. All the geometry work is on the CPU. Two ways to
put the iGPU to work:

- **A GPU preview while dragging (recommended to prototype).** Draw the shapes
  you are dragging straight from their distance fields, per pixel, in a shader
  (raymarching).
  - **No new technology:** WebGL2 is enough, so no WebGPU and no new
    dependencies.
  - **Instant feedback:** nothing has to be meshed while you drag, and the
    finished mesh replaces the preview when you let go.
  - **Exact edges while moving:** every pixel is exact, so the coarse preview
    meshes and their soft or jagged edges disappear during drags.
  - **Costs and limits:**
    - A third copy of the shape math (Rust, TypeScript, shader), kept honest by
      a parity test.
    - Folding it into depth, outlines and ambient occlusion.
    - A fallback for lattices, Fields and converted meshes, which stay on the
      mesh path at first.
    - GPU cost grows with pixels × shapes, so it needs the culling from item 2
      and the existing lower resolution while moving.
  - A bounded prototype (one connected group of primitives, depth-correct, with
    its outline) would tell us on your machine whether it holds 60 fps.
- **WebGPU compute for sampling and meshing (later, if at all).**
  - **Pros:** fast sampling.
  - **Costs:** meshing, sharpening and clean-up would also have to move, a large
    port. WebGPU is not in every browser. And items 2 and 3 give much of the
    same gain on the CPU.
- **Render budget for integrated GPUs (small):**
  - Detect the GPU and show it in Stats.
  - On integrated GPUs, consider cheaper anti-aliasing than 4× multisampled
    half-float targets.
  - Draw lighter display meshes (decimated with creases kept) while exporting
    full detail.

### Edges without artifacts

- **While dragging,** the coarse preview levels soften and facet edges, and
  they pop when you let go. Either the GPU preview (exact) or finished-quality
  drags (item 3) removes this. This is the most visible edge artifact today.
- **Settled meshes** are already close. The edge benchmark's third round
  brought:

  | Measure | Before | After |
  | --- | ---: | ---: |
  | Edge points more than 0.1 cell off (of 18,732) | 278 | 32 |
  | Dents beside edges | 211 | 0 |
  | Cut creases off (of 4,500) | 51 | 13 |
  | Shading bands, corners per cube | ~1,650 | ~60 |

  The next step is to take these residuals to zero, case by case, with
  `scripts/sharp-edges.test.mjs` as the gate.
- **Thin features** under four cells are still under-resolved, and the app
  warns about them. Finer cells only near creases and thin parts (adaptive
  refinement) would fix that, and the sharpening share, without paying for
  fine cells everywhere.
- **A bolder option:** draw still frames of primitive scenes by raymarching
  too, and use the mesh only for export, picking and analysis. What you see
  would then be exact. It is a larger architectural change; the drag preview
  above would tell us whether it is worth it.

## Recommended order

1. **Bookkeeping once per update** (small): 200 objects from 84 ms to a few ms
   per drag update.
2. **Evaluate only nearby shapes** (small to medium): the 32-cutter slab close
   to the 1-cutter cost, for meshing now and the GPU later.
3. **A performance readout in Stats** (small): GPU name, frame time, worker
   time per update, preview level. This gives us evidence from your machine
   instead of mine.
4. **GPU drag preview, prototype** (medium, bounded): go or no-go on your iGPU,
   by the readout.
5. **Primitives on the regional, multi-core path** (large): finished quality
   while dragging, no shimmer, one quality.
6. **Edges:** the remaining residuals to zero, then adaptive refinement near
   creases. A lighter display mesh for integrated GPUs.

## Progress (2026-11-02)

Items 1 to 3 are on the branch. Details are in STATUS.

1. **Bookkeeping per drag update at 200 objects:** 84 → 7.5 ms with cutters,
   77 → 3.2 ms without, now close to linear.
2. **Nearby shapes only:**
   - Slab with 8 hole cutters: finished updates 1.4 s → 0.72–0.76 s.
   - Slab with 32 hole cutters: 5.7 s → 2.1–2.2 s.
   - Meshes are byte-identical. Small scenes are unchanged.
   - A coarser first pass is the next step for scenes with many cutters.
3. **Stats → Performance** shows the GPU, frame times and the worker's times.
   Items 1 to 3 are live since 2026-11-02 02:50 UTC.
4. **GPU drag preview, the prototype:** on the branch, off unless switched on
   (View → Motion). Dragged primitive groups, grouped cutters and
   subtracting groups included, are ray marched per pixel from the records
   the mesher reads, combined by a program Rust makes from its own grouping;
   silhouettes match the finished meshes in a browser test, and no drag
   meshes are made meanwhile. It needs your graphics chip's verdict:
   Stats → Performance while dragging.
5. **Several cores, a first step:** primitives now mesh on the helper workers
   too, in slices of the sampling grid joined byte for byte.
   - Finished updates on this 4-core server: 1.3–2.2× faster.
   - Sharpening, clean-up and welding still run on one core, and now take
     most of the time: about 1 s of the 32-hole slab's 1.5 s is sharpening.
   - Finer plans: each cell narrows its block's plan, so a point near the
     holes evaluates 2.5 shapes instead of 6.5 (32-hole slab on one core:
     1.9 → 1.35 s finished, 1.5 → 0.93 s per drag update). Same bytes.
   - Slices split by estimated work; drag previews from 16,384 cells spread
     too. With 3 workers the 32-hole slab's finished update is about 1.06 s
     (2.1 s before), the cube and sphere's about 126 ms (about 200 ms).
   - Second round, same bytes: the small loops the WebAssembly build left
     as calls are written out, and sharpening's corner search reads only
     nearby cells. 4 workers, welded: cube and sphere 159 → 119 ms, the
     32-hole slab 1.36 → 0.87 s; one core, cube and sphere drag updates
     44–47 → 29–34 ms. Plans kept in fold order: a point visits only the
     shapes its cell keeps (64 holes dragged 22% faster, 128 holes 23%).
   - Next: an order for sharpening that can be split. It changes the edges
     slightly, so it needs your review.
6. **Ambient occlusion, rebuilt** (your request, after this review): our own
   pass in place of three's GTAOPass. Crisp creases at about a CSS pixel per
   occlusion pixel, refined while the view is still and then reused, an
   edge-aware filter, darkening applied for the eye. Keeping it while moving
   costs about a fifth of what it did; a redraw of a still view (hover,
   selection) no longer recomputes it. Details in STATUS.

## What I need from you

- **Your machine:** your integrated GPU (for example "Intel Iris Xe" or
  "Apple M2"), your browser and your screen resolution. Once item 3 exists, the
  Stats readout will show it.
- **Scenes:** one or two saved projects where it feels sluggish or edges look
  wrong. Real scenes beat my fixtures.
- **WebGPU:** whether requiring it for an optional fast path is acceptable.
  The prototype in item 4 does not need it.

## How these were measured

- **Primitive timings:** `meshSDF` from `src/sdf.ts` with the release
  WebAssembly module. "Drag preview" is the worker's interactive quality at
  coarsening 1 and 2.
- **Bookkeeping:** `createSDF(...).update(true)` with a stub worker that never
  answers, moving one object per update. The scene is small clusters of three
  touching shapes, with an ungrouped cutter in every third cluster or with no
  cutters.
- **Native profile:** `cargo test --release profile_settled_meshing --
  --ignored --nocapture`.
- **Scripts:** kept outside the repository; I can add them as benchmarks if
  useful.
