# Geometry-changing prototypes (not applied)

These three prototypes address issues that exact optimization cannot. Each one changes geometry or a safety limit, so **none is applied to this branch's runtime**. Each is saved as a patch against an earlier commit with its evidence. Apply one with `git apply docs/prototypes/<name>.patch`, or ignore them; the runtime is unaffected either way.

All numbers come from Node on a 4-vCPU cloud container (2026-10-28), shipped Suzanne at preview quality, blend .25 unless stated. With each patch applied, all 606 Node tests passed.

## 1. Small objects next to Suzanne: `small-objects-memory.patch`

**Problem.** The grid step follows the smallest analytic operand across the whole component. A sphere of radius 0.1 or smaller next to Suzanne is refused at the default 1 GiB allowance. The refusal comes from `memoryGuard`, which reserves 512 bytes per sample.

**Measured.** I loosened the guard to measure what jobs actually use:

| Sphere radius | Samples | Rust heap | Process memory growth | Time |
| --- | ---: | ---: | ---: | ---: |
| 0.35 | 178,080 | 18 MB | 23 MB | 0.44 s |
| 0.15 | 831,060 | 51 MB | 60 MB | 1.0 s |
| 0.1 | 2,636,592 | 123 MB | 141 MB | 2.2 s |
| 0.07 | 7,463,731 | 326 MB | 309 MB | 4.7 s |
| 0.05 | ~20 million | — | — | refused by the Rust mesher's 8M-cell limit |

Real peaks are about 100 bytes per sample.

**Patch.** It reserves 192 bytes per sample, about twice the measured peak. Radius 0.1 then works at the default allowance (2.2 s per update); radius 0.07 is still refused.

**Risks.**
- The Wasm heaps never shrink once grown: one large job keeps its memory for the session.
- Mobile browsers may have tighter limits than this container.
- Two seconds per update means "works", not "fast". Fast needs a multi-resolution grid (fine near the small object, coarse elsewhere, stitched without cracks), a much larger change.

## 2. Phantom carving near Suzanne's eyes: `internal-shells.patch`

**Applied on the branch on 2026-10-29, ported to the Rust kernel** (`classify_internal` in `rust/src/volume.rs`; the patch itself targets the retired C++ kernel). One change from the prototype: a triangle also needs probes 90% of the way toward each corner inside the solid. The prototype's center and halfway probes marked triangles that partly stick out of the solid as internal (a native test with two overlapping boxes shows it), which would misplace the real surface there. On Suzanne, 178 of 4012 triangles are internal instead of 224, and the soft cut near the eye still seals no bubble (the previous code seals one).

**Problem.** Distances include triangles that lie inside the union: eye-socket caps and eyeball backs. Two consequences:
- Smooth subtraction near the eyes carves grooves along those internal surfaces and can seal bubbles inside the solid.
- Even plain blended Suzanne shows ridges around the eye socket, because nearby internal triangles pull the interpolated surface inward.

**Patch (ready to apply; updated 2026-10-28).**
- A triangle counts as internal when probe points just off both of its faces lie inside the solid. The probes are its center and three points pulled toward it, using the kernel's existing ray-crossing winding.
- The kernel classifies during each source conversion, sharing that conversion's parsed mesh and BVH (`nv_from_mesh_external`), and grids measure distance to the remaining triangles.
- Far-field searches receive the same mask (`nv_internal_triangles`) from a cache matched on mesh contents and confirmed byte for byte. Classification therefore runs once per mesh, not per pose.
- The inside/outside winding still uses every triangle.
- Mesher output, such as deformed surfaces, has no internal shells and is never classified.
- Partially internal triangles stay; this remains the main limitation.
- Tests: all 607 Node tests and the native kernel tests pass. They include a native check that a box face buried in another box is classified internal, and a Node check that a soft cut near Suzanne's eye leaves no sealed cavity.

**Evidence.** Shells and cavities in the output mesh:

| Scene (preview) | Candidate | Prototype |
| --- | --- | --- |
| Sphere r .15 at (.257, .17, .62) subtracted, blends .1/.1 | 1 outer surface + **1 sealed cavity** (volume 5.3e-5) | 1 outer surface, no cavity |
| Same, blends .25/.25 and .05/.05 | no cavity | no cavity |
| Cut away from the eyes; intersection near the eye | no cavity | no cavity |

`eye-cut-blend-0.1.png` compares the two. The top row is the candidate, the bottom the prototype; the left column is a shaded front view of the eye, the right a cross-section at y = .17. The candidate's phantom groove ring and sealed bubble (the small closed loop) are gone in the prototype.

`uncut-eye.png` shows the same region without any cut near the eye. The candidate's socket ridges are replaced by a clean eyeball and socket.

**Cost.** No measurable cost per update: alternating runs against the candidate stayed within noise, at 288/314 against 297/299 ms per job. Classification adds a one-time cost to each source conversion.

**This changes v9's canonical field and geometry near internal shells, by design.**

## 3. Stable sampling grid: `stable-grid.patch`

**Problem.** The grid's origin and spacing follow the union bounds, so every sample moves on every pose. Surfaces far from the moving object re-tessellate, and no work can be reused between poses.

**Patch.** Samples sit on one world lattice of exactly the voxel size, offset by fixed irrational fractions so they avoid axis-aligned planes. At least two voxels of padding remain on each side.

**Evidence.** The sphere moved between five consecutive poses.

| Measure | Candidate | Prototype |
| --- | --- | --- |
| Far-side Suzanne vertices (x > .3) unchanged between poses, .35 sphere | 1–3% | **82–84%** |
| Same, Suzanne-sized sphere (its blend reaches most of that region) | ~1% | 20–26% |
| Exact sample values unchanged between poses (a cache's potential), .35 sphere | — | 59% |
| Same, Suzanne-sized sphere | — | 11–20% |
| Prototype vertex to candidate surface, .35 sphere | — | median 0.014, p95 0.13, p99 0.31 grid steps; 34 of 17,607 vertices beyond one step |
| Same, Suzanne-sized sphere | — | median 0.004, p95 0.04, p99 0.17 grid steps; 4 of 45,099 beyond one step |

The few vertices beyond one step sit at thin features, whose sampled shape already depends on where the lattice falls in v9.

**What it enables.** Remote surfaces stop shimmering while you drag, and a later sample cache could reuse about 59% of samples for small objects; less for large ones.

**Not done.**
- The cache itself.
- Computing coordinates from global lattice indices, so shared samples are bitwise identical. The prototype computes `min + i·step`, which can differ in the last bit between poses.

## 4. Coarser preview while dragging: `drag-preview.patch` (added later on 2026-10-28)

**Applied on the branch on 2026-10-29.** With today's speedups, warm drag updates in Node take about 12 ms (Suzanne + .35 sphere) and 30 ms (Suzanne-sized sphere) instead of 24 and 75 ms. The patch is kept for reference.

Applies to the current branch, not to an earlier commit. It was refreshed after native stage 1 moved sampling into Rust; the coarsening still happens where TypeScript picks the lattice step. The timings below are from before that move.

**Problem.** Dragging a sphere through Suzanne still takes about 57–152 ms per update at Balanced viewport quality. That is smooth enough for small moves, but not buttery.

**Patch.** The app already drags plain SDF primitives at lower detail (meshing resolution 1 while dragging, your setting once released). This extends the same idea to volumes:
- A live preview made during a drag is marked `interactive`.
- Volume components then sample 1.5 times more coarsely.
- On release, the normal preview is computed as before, so the settled result is exactly the same as without the patch.
- A lone volume that is only moved or rotated keeps reusing its full-quality mesh (stage 2) and is not coarsened.
- Drag results are cached separately and never stand in for the settled result.

**Measured** (Node, same scenes as the stages report, warm drag):

| Scene | Now | With patch, while dragging |
| --- | ---: | ---: |
| Suzanne + .35 sphere | 57 ms | **32 ms** |
| Suzanne + Suzanne-sized sphere | 152 ms | **64 ms** |

**What you would see.** While dragging, the blended surface has about 44% of the triangles and looks softer. Each drag vertex lies within about half a preview step of the settled surface (median 0.24, p95 0.46 steps); thin features deviate by up to about 1.5 steps. When you let go, the full preview replaces it.

**Tests.** All 182 volume and SDF Node tests pass with the patch applied.

**Your call.** This changes what you see during a drag, so it waits for you. The factor (1.5) is one constant, `DRAG_COARSENING`.

## Suggested order

1. **The internal-shell fix**: visible quality, no measurable cost per update, ready to apply.
2. **The stable grid**: steadier remote surfaces, and the foundation for caching.
3. **The memory allowance**: an immediate unblock for small objects, but weigh the mobile memory risk; multi-resolution sampling is the real fix.
