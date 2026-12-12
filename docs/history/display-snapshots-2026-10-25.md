# Coherent SDF display snapshots — 2026-10-25

## Scope and checkpoints

Local branch a working branch, based on an earlier commit (atomic split publication). The reviewed an earlier commit, draft PR and existing private preview remain unchanged. Rejected compensation prototype an earlier commit is on its separate experimental branch, not an ancestor of this change.

Before edits, fetched origin and checked clean worktree. Main remained an earlier commit; development remained an earlier commit. No push, merge, PR change or deployment. Cylinder/crisp-edge work and all mesher/normal/quality changes are deferred.

## What changed

`display-snapshots.ts` keeps stable display proxies mapped to authoritative model identities. Each proxy borrows one completed **post-modifier geometry and pose**, so it does not move an old shared mesh under a new relative transform. Modeling buffers, transforms, instance inputs, serialization and export are never compensated or rewritten for display.

SDF publishes connected ownership components and their Boolean dependencies. Display replacement waits for the component's valid completion. Split staging remains atomic; unrelated components progress independently. Linked instances inherit source readiness but retain their own display snapshot and transform frame. World-space modifiers are included in covariance checks, including modifiers on cutters.

A common transform remains immediate only when all relevant object, cutter and modifier frames covary from their completed poses. Relative edits hold the last completed surface while the gizmo/channels express the requested transform. A radial example previously produced copy positions `[1, -1.2]` under a pose-only freeze; the retained post-modifier snapshot preserves `[1, -1]`. This is a CPU geometry regression, not an image comparison.

The new geometry leases defer retirement until the last display borrower releases its reference. Proxies create no vertex/index copies. Repeated pending edits reuse the same snapshot. Intermediate modeling outputs continue to be retired normally; the display does not accumulate a revision history. Scene restore explicitly clears presentation records.

Selection outlines and masks attach to displayed surfaces; surface picking returns their actual geometry/pose and maps click identity back to the model. Vertex/surface snapping and camera framing also use displayed surfaces. Buried additive operand guides remain separately selectable at their intentional modeling pose. Proxy matrices preserve existing conservative affine bounds.

AO and analysis use the display list. Duplicate authoritative model surfaces are masked only during the synchronous draw, using `try/finally`; original layer masks and materials remain intact outside drawing, including clipboard/history. The multipass tests exercise restoration after thrown rendering errors.

## Measured costs and limits

Reproduce after building: `node scripts/display-snapshot-report.mjs`. Run alone. Measurement host: Intel Xeon Platinum 8573C, Node v24.19.0. Each timing fixture uses 100 warmups then 1,000 individual updates; the table records one run. No other intended benchmark/test process ran concurrently. These measure **added CPU presentation bookkeeping**, not worker meshing, full frame time, GPU memory, iGPU behavior or subjective smoothness.

The joined fixtures share an actual indexed default-resolution sphere buffer, have four fixed cutters, and move one member while completion is pending. Sharing isolates bookkeeping from geometry volume; it does not represent the memory cost of 128 distinct models.

| Owners | Median update | p95 | Maximum | Geometry clones |
| ---: | ---: | ---: | ---: | ---: |
| 2 | 0.0090 ms | 0.0510 ms | 1.3900 ms | 0 |
| 32 | 0.1181 ms | 0.3147 ms | 1.4173 ms | 0 |
| 128 | 0.3858 ms | 1.0962 ms | 8.7457 ms | 0 |

Common-transform decisions and Boolean dependency collection are computed once per component, avoiding repeated peer traversal for each member. Small matrices/Maps still allocate; observed timing outliers are included rather than hidden. This is not an allocation-free render loop.

Eight-copy radial fixture, 20 completed edits and 1,000 pending display updates:

- One array's typed buffers: **16,965,504 bytes**.
- Maximum retired buffers pinned solely for the previous displayed array: **16,965,504 bytes**.
- Maximum unique typed buffers referenced by snapshots, including the shared base: **18,556,032 bytes**.
- All **20 retired array outputs** released after their replacements committed.
- Snapshot bytes after disposal: **0**.

Byte counts deduplicate backing ArrayBuffers across snapshots. They exclude object/Map overhead, baseline SDF caches, active new modeling outputs, GPU allocations and GC/RSS effects. The main cost is retaining one previous post-modifier output while a replacement is pending; for a large array this is meaningful extra memory, not free sharing. There is no new global memory cap, and scene-wide cost scales with affected objects. There are no per-frame full-geometry copies or unbounded retained revisions.

## Behavior and validation boundary

Relative movement intentionally shows the last complete surface until new geometry arrives. This removes the source-reproduced split/movement tearing, but does not make CPU meshing instant. Whole-component covariant motion stays immediate. A failed rebuild keeps its last completed display and existing error feedback; another edit or retry can recover. There is no retry loop or timer delaying completed unrelated work.

Deletion removes its proxy immediately and does not keep a selectable ghost or resurrect stale results. Surviving old Boolean pieces can temporarily lack the deleted owner's contribution until their replacement completes; this step does not retain ghost owners. This distinction matters: deletion safety/lifetime is tested, but deletion is not represented as an atomic visual transaction including removed objects.

Drop-to-floor, numeric channels, undo/history and export continue to operate on authoritative requested model state. Settled behavior is unchanged. During pending relative edits the displayed surface can intentionally differ from that requested state; tools/gizmos are not moved backward to match the held preview.

Source/CPU tests cover delayed and stale completions, split and rejoin/undo, failure/retry, unrelated progress, linked instances, radial output, Boolean/deformer covariance, parent transforms, singular/mirrored recovery, selection/outline identity, surface and vertex snapping, buried guides, affine ray/frustum bounds, clipboard layers, render exceptions, repeated edits, disposal and replacement by restored model identities. These are not end-to-end browser gestures.

No browser launch retried: the known sandbox failure is unchanged, and no supported alternate WebGL execution route was established. No security changes. Actual WebGL appearance, user-observed lag, iGPU frame pacing and GPU-memory behavior remain unverified. Parent owns screenshot interpretation; no image-specific claims are made here.

## Final verification

- `npm test`: **459 Node + 30 Rust passed**, zero Node failures/cancellations/skips.
- `npm run build`: passed, including TypeScript, Wasm, Vite and standalone preview packaging.
- `npm run test:volume:native`: passed.
- `cargo fmt --manifest-path rust/Cargo.toml --check`: passed.
- `cargo clippy --manifest-path rust/Cargo.toml -- -D warnings`: passed.
- `git diff --check`: passed.
- Independent review: no remaining blocking findings; **30 snapshot/async + 6 locator/render-pass tests passed** independently. Review findings concerning covariance, guide picking, bounds and clipboard state were fixed with regressions.

This is a local, reviewable coherent-presentation milestone. Browser validation remains the next gate before calling the interaction visually verified. Publishing or updating the private preview requires the parent's next decision.
