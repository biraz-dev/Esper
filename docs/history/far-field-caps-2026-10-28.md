# Certified far-field caps for imported-mesh blending


## Summary

- Suzanne blended with a Suzanne-sized sphere (radius 1, blend .25) is the slow case the owner reported. After the third round below, median process CPU per complete `executeVolumeJob` is **1358 ms in v9 and 316 ms here**, with wall time 1356 → 264 ms. The paired ratio was 0.24 (range 0.19–0.31) over 10 rounds; the first round alone gave 0.33, the second 0.30.
- The archived .35 sphere fixture went from 590 to 214 ms CPU, and from 562 to 173 ms wall.
- Output bytes equal true v9 in every timed round, and in 12 scene/quality cases run against v9's own TypeScript and NanoVDB build.
- Triangle evaluations, which are deterministic, fall to 2.5–14% of v9's in the measured scenes.
- Seven runtime commits, each separately revertible. Each is exact by construction, or by the argument below plus tests.

## Commits on this branch

| Commit | Change | Why output is unchanged |
| --- | --- | --- |
| – | Records main (an earlier commit, tree equal to) as merged into the v9 line | No content change; only ancestry |
| – | Query-bound reuse, cherry-picked from archive a working branch () with its original authorship ([report](query-bound-reuse-2026-10-26.md)) | Every pruning comparison uses the same value; box tests halve, triangle evaluations are identical |
| – | Writes out `Vector3.set` plus `applyMatrix4` for each sampling point | Same arithmetic in the same order, so the points are bit-identical; under the profiler the method calls cost about 170 ms per job |
| – | Certified far-field caps | The argument and evidence below |
| – | Three.js and Rust standard library license notices | No runtime change |
| – | Test-only CI workflow for branches and pull requests | No runtime change; it never deploys |
| – | Second round: whole trilinear cells read from one leaf, inline point loop, stencil by column sums | Same values in the same order (4.59 million samples bit-identical); identical stencils in 90 cases |
| – | Second round: interior cap and tight outside cap | The second-round argument below, plus tests |
| – | Third round: the worker skips bounding spheres it would discard | Bounds never reach the output buffers |
| – | Third round: skip sampling blocks certified to keep one sign | The third-round argument below, plus tests |

## Why far-field queries dominated

The NanoVDB grid stores a narrow band: samples at or beyond band − one voxel are saturated. When a blend exceeds that band (`extendsBeyondBand`), v9 replaces every saturated sample with an exact BVH distance to the source triangles. In the Suzanne-sized sphere scene that means 475,111 queries and 37.9 million triangle evaluations per job.

Most of those samples lie far from both surfaces. The mesher reads only their sign there, and the sign comes from the grid, not the query.

## How the caps work

For each additive volume operand at step *j* of the smooth union, with *k* the blend smoothMin uses at that step:

1. **Per-sample cap.** `smoothMin(a, b, k)` returns exactly `min(a, b)` once `|a − b| ≥ k`. So any distance beyond `previous + k` leaves both value and owner unchanged.
   - The kernel searches from that cap and returns `min(exact, cap)`. The cap is inflated by 10⁻⁵ relative, so Float32 rounding can never bring it back inside `previous + k`.
   - Where `previous + k ≤ 0`, every positive distance qualifies, and the stored band value stands.
   - An operand that comes first uses the next operand as `previous` when that operand is analytic.
2. **Certified cap.** Where the per-sample cap would exceed C<sub>j</sub>, the search starts from C<sub>j</sub>, and samples that return it are flagged:

   C<sub>j</sub> = 1.25 · (1 + 10⁻⁴) · Σ<sub>s ≥ max(j,1)</sub> k<sub>s</sub> + slack

   The slack defaults to √3 times the largest grid step.
3. **Exact stencil.** After the field is combined, flagged samples are recomputed exactly through the same combination code when they lie at a corner of a cell with mixed signs, or within one sample of one.
   - The ±1 stencil covers everything the mesher reads beyond signs: edge interpolation, the quarter-cell gradient taps, zero-tie neighbors and the owner lookup at triangle centroids.
   - A sign check on recomputed samples falls back to an exact whole field. It has never triggered.

The kernel gains `nv_sample_extended_capped`. `nv_sample_extended` is its uncapped case, so v9's export and behavior remain. A kernel built without the new export answers exactly, which satisfies every cap.

## Why the output is unchanged

The argument has six steps:

1. **Monotone field.** `smoothMin` never decreases when either argument increases. Subtraction, intersection and the screen cut never decrease when the accumulated value increases. A certified cap only lowers an operand sample, `min(exact, C) ≤ exact`, so the capped field is at most the exact field everywhere.
2. **Per-sample caps change nothing.** Each one is computed from the capped field's own previous value, so its step equals the exact step given that history.
3. **Where the fields differ, the capped field stays positive.**
   - A certified sample enters at or above C<sub>j</sub>, where `previous + k > C`.
   - Each later additive step either gives both fields the same value (the new operand lies at least *k* below), or lowers the capped value by less than 1.25 *k*, because `smin ≥ min − k/4`.
   - Operators never lower a value.
   - So a differing sample ends above the slack in the capped field. Since the capped field is at most the exact field, the sample is positive in both.
4. **Rounding.** Per step, rounding moves a value by at most about 6 × 10⁻⁸ of C. The relative term in C covers that plus the 10⁻⁵ inflation for components of up to about 1,500 additive operands.
5. **Signs agree everywhere.** So the cells with mixed signs, and the stencil, are the same as for the exact field.
6. **Every value the mesher reads is exact.**
   - A flagged sample in the stencil is recomputed.
   - An unflagged certified sample returned less than its cap, so it is exact.
   - So the mesher's inputs equal the exact field's wherever it reads them, and the vertex and index bytes are identical.

The kernel returns exact distances below each cap because of the pruning-safety property behind v9's own exact bits: a node's computed squared box distance is at most the squared distance of every triangle in it. That property was checked empirically, not proven:

- 705,501 extended queries against brute force;
- 2.83 billion query/triangle pairs;
- 32 million adversarial fuzz pairs, with no violation.

### What changes inside

The internal sampled field now differs from v9 at far samples whose values the mesher never reads. Their signs are preserved. The handoff warns against approximate field replacement. The observable field, meaning the mesh, is unchanged here, but the owner should decide whether this internal difference is acceptable.

The job option `exactExtension: true` restores v9's internal field for diagnostics.

## Correction found during self-review

An earlier draft of the kernel kept a stored band value whenever it already reached the cap, to skip those searches. Trilinear band values near the band's outer edge can exceed the exact distance:

| Shipped Suzanne, grid voxel | Saturated positive samples | Exact distance below band value | Largest overshoot |
| --- | ---: | ---: | ---: |
| extent / 96 (default) | 11,353,804 | 107,342 (0.95%) | 0.081 voxel |
| extent / 48 | 2,429,319 | 42,070 (1.73%) | 0.081 voxel |

A cap landing in that sliver would have returned the band value for a sample whose exact distance lies below the cap. That breaks both arguments above.

No tested scene's output changed, but the contract was wrong. The kernel now always searches from a positive cap; only a cap at or below zero keeps the band value. A new test sets caps to the stored band values on a dense slab:

- the draft kernel returns the band value for all 425 overshooting samples there;
- the committed kernel returns the exact distance for every one.

The fix costs about 0.1% more triangle evaluations.

## Evidence

### Deterministic work

The counts come from counter-instrumented builds that use the production flags:

- v9's kernel source;
- this branch's source in exact mode (`exactExtension: true`);
- this branch's source in capped mode.

v9 and exact mode perform identical triangle evaluations, because query-bound reuse changes only box tests.

| Scene (preview, blend .25) | Triangle evaluations, v9 → capped | Ratio | Box tests, v9 → exact → capped | Samples capped | Recomputed |
| --- | ---: | ---: | ---: | ---: | ---: |
| Archived .35 sphere, pose 0 | 13,385,772 → 4,264,676 | 0.319 | 20,884,515 → 10,530,787 → 4,967,690 | 108,622 | 0 |
| Suzanne-sized sphere, x = −1 | 37,928,984 → 3,127,984 | 0.082 | 58,475,471 → 29,475,291 → 4,039,376 | 332,396 | 21 |
| Suzanne-sized sphere, x = −.5 | 33,830,235 → 2,546,375 | 0.075 | 51,054,267 → 25,731,457 → 3,414,451 | 290,724 | 22 |
| Suzanne-sized sphere, x = 0, sphere first | 29,546,640 → 1,314,486 | 0.044 | 44,081,894 → 22,217,160 → 2,759,723 | 249,200 | 33 |

Output hashes were equal across all three builds in every row, and there were no fallbacks.

### Paired timing

| Scene, 10 rounds | v9 CPU median | Candidate CPU median | Paired ratio (range) | Wall median, v9 → candidate |
| --- | ---: | ---: | ---: | ---: |
| Archived .35 sphere, moving pose | 721.3 ms | 382.1 ms | 0.528 (0.368–0.852) | 613.1 → 295.4 ms |
| Suzanne-sized sphere, moving pose | 1313.9 ms | 443.4 ms | 0.330 (0.314–0.398) | 1294.6 → 380.8 ms |

Method:

- Node 22.22.0 on a 4-vCPU cloud container.
- Two warmup jobs per pipeline, then rounds in alternating order. The sphere moves each round, as in an interactive drag.
- CPU is process user plus system time for one complete `executeVolumeJob`.
- "v9" is v9's own TypeScript with a NanoVDB Wasm built from v9 source (368,112 bytes) by the same WASI SDK 27 and flags. The Rust geometry Wasm is shared, because `rust/` is unchanged since v9.
- Output hashes were compared every round.

These numbers are not browser frame times or device evidence. The A/A noise documented in the handoff is not solved, which is why the deterministic counts above carry the main claim. `node scripts/volume-extension-report.mjs [rounds] [baseline.wasm]` repeats the comparison and refuses to report if any output differs.

### Tests

- `npm test`: Rust 30/30 and Node 603/603. The Node count includes 6 new tests in `scripts/volume-capped-extension.test.mjs` and the 6 golden-hash tests from the query-bound commit.
- Native C++ kernel test, with new cap assertions.
- TypeScript check and production build, including the standalone preview.
- Byte comparison against true v9 in 12 scene/quality cases:
  - archived poses 0 and 3;
  - the Suzanne-sized sphere at three positions, in both operand orders;
  - soft subtraction, soft intersection, a mirrored non-uniform transform and a lone blended volume;
  - export quality.
- Browser suite (Playwright, headless Chromium, one worker): 57/57 passed on this candidate build in 18.9 minutes. WebGL was unavailable, as noted under "Not verified".
- `cargo fmt --check` and `cargo clippy --all-targets -- -D warnings` are clean. Rust is unchanged since v9.

### Where the remaining time goes

The Suzanne-sized sphere scene was rerun with exact and capped modes alternated in ABBA order: 12 jobs each after warmup, with the sphere moving. Wall-clock medians per job:

| Mode | Total | Sampling | Meshing |
| --- | ---: | ---: | ---: |
| Capped | 381.8 ms | 249.4 ms | 133.8 ms |
| Exact | 1024.9 ms | 888.0 ms | 139.7 ms |

Meshing is unchanged, as expected: the field and the mesh are the same. Single jobs in either mode occasionally spent about 270 ms meshing.

A first run without alternation showed a 247 ms meshing median for the capped mode only, because it ran first. This is the same kind of order effect the handoff warns about.

Sampling is still about two-thirds of a job. It is the next place to look.

## Second round: interior and tight caps

The first round left about 250 ms of sampling per update. Timing the kernel call inside the job split its roughly 150 ms into three parts:
- about 66 ms of trilinear grid lookups;
- about 35 ms of exact searches for saturated samples inside Suzanne, which the first round never capped;
- about 75 ms of outside searches bounded by the certified cap, about 0.38 in the two-object scene.

### Changes

1. **Whole cells from one leaf** (). When a trilinear cell lies inside one 8³ leaf block, its eight corners come straight from that leaf, or from the one tile or background value covering a missing leaf. The values and their summation order are unchanged. Lookups fell from about 66 to 39 ms. The same commit restores the inline whole-grid point loop and computes the stencil from running column sums.
2. **Interior cap** (). Every saturated negative sample of an additive volume searches from one cap: U = 1.25 · (1 + 10⁻⁴) · Σ k<sub>op</sub> + slack, summed over the soft subtract and intersect operators (hard cuts add nothing).
   - Union steps never raise a value. So once a capped interior sample enters, both fields stay at or below −U.
   - Each soft operator either gives both fields the same value, when the cutter lies more than its blend away, or raises them by less than 1.25 times its blend.
   - The screen cut leaves both negative or makes them equal.
   - So those samples stay negative in both fields. With no operators, as in Suzanne plus a sphere, U is just the slack.
3. **Tight outside cap** (). At the step where an operand meets the value it blends into, call that value *s*. Wherever *s* is at least (R + k)(1 + 10⁻⁵), smoothMin returns the capped value itself. So the search only needs radius R: the larger of the margin still owed to later additive steps and five grid steps. Five steps keep these samples clear of the mesher's stencil, so few need recomputing. In a two-object scene with no operators, the owed margin is just the slack.

**Signs, combined.** At any sample, if some operand was interior-capped, both fields are at or below −U from that step on, and the operator argument applies. Otherwise only outside caps occurred, which only lower operand values, and the first-round argument applies with the tighter cap. Signs therefore agree everywhere. Every cap the kernel returns is flagged, and flagged samples the mesher reads are recomputed exactly, as before.

### Evidence

Deterministic triangle evaluations, using counter builds as above:

| Scene | v9 | First round | Now | Recomputed |
| --- | ---: | ---: | ---: | ---: |
| Archived .35 sphere, pose 0 | 13,385,772 | 4,264,676 | 1,871,611 (14.0%) | 1,917 |
| Suzanne-sized sphere, x = −1 | 37,928,984 | 3,127,984 | 1,433,271 (3.8%) | 1,173 |
| Suzanne-sized sphere, x = −.5 | 33,830,235 | 2,546,375 | 1,759,443 (5.2%) | 53 |
| Suzanne-sized sphere, x = 0, sphere first | 29,546,640 | 1,314,486 | 732,189 (2.5%) | 33 |

Output hashes were equal in every row, with no fallbacks.

Paired timing against v9, 10 rounds, identical every round:

| Scene | v9 CPU | Now CPU | Paired ratio (range) | Wall median, v9 → now |
| --- | ---: | ---: | ---: | ---: |
| Archived .35 sphere | 644.2 ms | 308.7 ms | 0.462 (0.301–0.590) | 594.4 → 209.4 ms |
| Suzanne-sized sphere | 1379.6 ms | 418.7 ms | 0.296 (0.272–0.319) | 1389.9 → 344.0 ms |

Triangle work fell far more than time did. In the Suzanne-sized sphere scene, a job now spends about 209 ms sampling and 139 ms meshing. Within sampling, the kernel call is about 106 ms and the rest is JavaScript, most of it the sphere's `Math.hypot`. Replacing that call would change output bits.

Tests:
- `npm test`: Node 605/605 and Rust 30/30. New cases cover the interior-cap kernel contract, a soft cavity carved inside Suzanne, two soft operators, and a hard interior cut.
- Native kernel test, with interior-cap assertions.
- The 12-case byte comparison against v9.

### Small objects next to Suzanne

Sweeping the sphere radius (preview, blend .25, sphere touching Suzanne's side) on this branch:

| Sphere radius | Grid cells | v9 triangle evaluations | This branch | Wall median, v9 → here (4 rounds) |
| --- | ---: | ---: | ---: | ---: |
| 1.0 | 516,880 | 40,681,144 | 1,638,933 | 1578 → 525 ms |
| 0.5 | 198,432 | 14,722,687 | 1,869,968 | 688 → 303 ms |
| 0.35 | 178,080 | 13,385,772 | 1,871,611 | 597 → 209 ms |
| 0.2 | 372,186 | 27,310,131 | 2,798,802 | 1114 → 339 ms |
| 0.15 | 831,060 | 59,757,838 | 4,141,395 | 2395 → 572 ms |
| 0.1, 0.07, 0.05 | refused | refused | refused | — |

The caps flatten the search cost. But the grid step still follows the smallest analytic operand across the whole component, so the cell count grows roughly cubically as the sphere shrinks. At the default 1 GiB allowance, a sphere of radius 0.1 or smaller next to Suzanne is refused with a memory-budget error: `memoryGuard` allows 512 bytes per sample.

The earlier review's native harness bypassed that guard, so it reported times for radius 0.1 that the app would not reach. Fixing this means changing the grid policy, which changes geometry. That is a decision for the owner, not an exact optimization.

## Third round: certified empty-space skipping

### The argument

**Bound on each operand.** Each operand is within E of an L-Lipschitz signed distance:
- Analytic primitives are exactly that: their SDFs are compositions of 1-Lipschitz operations.
- A volume's canonical value lies within 2√3 voxels of its true signed distance. In the trilinear branch, every corner is within one voxel diagonal of the point, and clamping changes no corner by more than that. In the extension branch, it is exact.
- In world units, L is the shape's distance scale times the Frobenius norm of its inverse transform, and E scales with it.

**Bound on the field.** smoothMin's gradient is a convex combination of its operands' gradients. Subtraction, intersection and the screen cut are no steeper. So the field changes by at most L·r + 2E across a block of radius r.

**Skipping.** For each 4³ block:
- Compute the field at its center sample.
- If the center's magnitude exceeds that bound, with a 10⁻⁴ relative and a small absolute allowance, every sample in the block has the center's sign.
- Those samples take the center's value and are flagged, so any the mesher reads is recomputed exactly, as with the caps.

**Centers.** Block centers use the capped sampler with every cap raised to at least the margin. That keeps certification valid:
- A positive capped value is a lower bound on the exact field; only outside caps can have acted there.
- A negative capped value is either exact, or at or below −U with U above the margin.

### Evidence

- In the Suzanne-sized sphere scene, about 281,000 of 462,000 samples are skipped. Sampling fell from about 209 to 158 ms per job.
- The worker also stopped computing two bounding spheres per output geometry that transfer would discard.
- Output still matches v9 byte for byte:
  - in all 12 comparison cases;
  - in every timed round;
  - in new tests with Suzanne translated to (1000, −250, 40), where Float32 coordinates are coarsest, and stretched and rotated.
- `npm test`: 606/606 Node, 30/30 Rust.

| Scene | v9 CPU | Now CPU | Paired ratio (range) | Wall median, v9 → now |
| --- | ---: | ---: | ---: | ---: |
| Archived .35 sphere | 590.4 ms | 213.5 ms | 0.375 (0.248–0.625) | 561.8 → 173.3 ms |
| Suzanne-sized sphere | 1357.5 ms | 316.1 ms | 0.238 (0.185–0.306) | 1356.0 → 263.9 ms |

### Considered and not done

- **Rust mesher micro-optimizations.** Its time is spread across many small functions. The largest separable pieces, the edge-slot table fill and output reallocations, add up to about 13 ms, too little to justify the review burden.
- **Skipping the identity transform before welding.** Not exact: re-normalizing normals can change their last bit.

## Memory

The JavaScript side holds three transient buffers per sample: caps (4 bytes), a certification flag (1 byte) and a capped flag (1 byte). The kernel also copies the caps (4 bytes per sample). All of this fits within `memoryGuard`'s allowance of 512 bytes per sample.

If the kernel's budget cannot hold the caps, the call fails before any work. That operand is then answered exactly, as in v9.

## Rollback

- **Whole candidate:** use a working branch (an earlier commit runtime). It is untouched.
- **Individual changes:** revert in reverse order: `git revert dd233f6`, then earlier commits. Each later commit builds on the code of the one before. The license and CI commits are independent.
- **Diagnostics without reverting:** `exactExtension: true` on a volume job answers every far-field query exactly.

## Not verified

- Browser frame times, device feel and integrated-GPU smoothness. Cloud WebGL is disabled.
- GitHub CI. The new Test workflow runs on push; its first result is the branch's evidence, not this report's.
- A proof of the pruning-safety property. It rests on the empirical checks above, as v9's exact bits already do.
- Analytic-only scenes, lattices and deformers. This change only touches additive volume operands whose blend exceeds the band.

## Known issues left as they were in v9

- **Smooth subtraction or intersection near Suzanne's internal shells** (eye sockets and eyeball backs) carves phantom grooves and sealed bubbles.
  - Cause: interior distances include triangles that lie inside the union.
  - Union is unaffected.
  - Direction: exclude fully internal triangles from distance queries and keep winding for the sign. Partially internal triangles need care. This changes the field, so it is a separate, reviewed step.
- **The grid follows union bounds.** Its origin and spacing move on every pose.
- **Small analytic operands refine the grid for the whole component**, a cubic cost cliff.
- **The hybrid field has a seam** at the extension threshold.
- **Lattice exact-zero flattening is unavailable** while gizmo scale is clamped to [0.01, 100] (`src/tools.ts`).
- **Certified bounds for operators and deformers** would extend this pruning further. Each needs its own argument.
