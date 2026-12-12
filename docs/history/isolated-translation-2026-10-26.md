# Isolated analytic translation experiment

Branch: a working branch.
Published an earlier commit / private version 7 remains unchanged. Local candidate only.

## Scope and mechanism

A settled lone analytic SDF sphere/torus previously scheduled a complete resolution-1 mesh for each translated input, despite the display snapshot already moving immediately. Release then rebuilt at requested quality. Ordinary mesh spheres do not use this path. Camera-only changes do not change SDF geometry keys. Connected relative movement still needs completed geometry; this change does not accelerate those jobs.

The coordinator now defers preview extraction only when an entire scene consists of independent, visible, root analytic union operands with completed singleton captures. It compares current metadata, source identities, quality, and every nontranslation matrix component to one completed revision. Current influence groups are recomputed, so entering a blend resumes ordinary processing. Pending work, failures, unknown dependencies, instances, parents, helpers, volumes, rotation/scale changes and incomplete/singular captures take the existing path. Unrelated ordinary meshes also conservatively disqualify this narrow optimization.

Only the requested key/serial advances; published geometry does not pretend to be new. The existing display proxy translates completed geometry, supplying the same surface for picking, bounds, outlines and render passes. No new presentation implementation, mesh clone per input, sampling change or persistent cache is introduced. Release, `whenIdle`, exact command barriers and current guards call `update(false)` and use normal extraction/cache validation. Returning exactly to the original pose may reuse the actual exact cache. Reset/disposal clears proof; failures and explicit retry also clear it.

This preserves the completed tessellation during a translation gesture rather than replacing it with lower-resolution intermediate tessellations. Final output remains the usual requested-quality output. It is not a byte-equivalence claim for intermediate surfaces compared with repeatedly resampling them.

## Measurements

Evidence and reproducible harness: `/workspace/esper-translation-evidence-2026-10-26/compare.mjs` and `compare.jsonl`. Baseline coordinator loaded from Git at 9526237, candidate loaded from current source, unchanged dependencies and generated Rust Wasm. Three rounds, alternating order, each a fresh coordinator and settled initial resolution-2 surface, six translated inputs completed sequentially, then release at resolution 2. Same server process/toolchain, no browser/worker transport/GPU. No artificial worker delay. Host uncontrolled; three rounds are not tail-latency or statistical-equivalence evidence.

Median milliseconds across three rounds:

| Fixture | Baseline initial job + publication | Candidate initial | Baseline six moves + release | Candidate six moves + release |
| --- | ---: | ---: | ---: | ---: |
| SDF sphere | 210.0 | 224.0 | 873.7 | 236.0 |
| SDF torus | 680.6 | 650.0 | 2497.9 | 625.8 |

Six-move jobs: 6 → 0. Including release: 7 → 1. Six-move coordinator/modifier/display path median: sphere 632.9 → 1.20 ms; torus 1824.4 → 0.94 ms. Release still costs about 233 ms sphere / 619 ms torus; this change does not speed final meshing. Cold sphere difference +6.6%, torus -4.5% in this small noisy sample; no cold speedup claim. Final STL SHA-256 identical baseline/candidate for every round of both fixtures.

Retained display buffers identical: sphere 1,590,528 bytes; torus 5,780,640 bytes. Measured display-retention high-water mark did not rise and dropped to zero after disposal. This is buffer accounting, not process/GPU heap peak. The proof references one completed input's rows/metadata, replaced on publication and cleared on reset/disposal; it adds no geometry arrays or leases. The 200-edit regression reuses the identical displayed geometry, retains constant bytes, and submits zero jobs until release.

## Correctness and review

Focused cases cover 200 moves, immediate proxy poses, ray picking/stable identities, bounds and render proxy use; entering/leaving influence; rotation/scale/parameters/quality/visibility changes; instance/parent/lattice/field/radial fallbacks; identity replacement; command abort/reset/delete/replacement/new motion/failure; undo/redo; return-to-origin; near-singular poses; explicit retry; and real Wasm torus export/Floor barriers. Real export after translation matches a fresh extraction byte-for-byte. Floor waits for the exact latest geometry before grounding.

Independent review found an explicit-retry gap: a retained proof could suppress retry while interaction resumed. Proof clearing on failure and retry plus a specific regression resolves it. Reviewer confirmed no remaining blocker. Actual browser event/render timing, real AO/outline pixels, iGPU behavior and device smoothness remain unverified. Final checks: 578 Node tests and 30 Rust tests passed; production/standalone builds, TypeScript, native volume tests, Rust formatting and Clippy all passed. The new file contains 24 focused tests. Full logs are in the evidence directory. No browser tests were run; existing WebGL/sandbox limitations remain unchanged.

## Unverified fallback issue — no change in this candidate

If worker startup is unavailable, the compatibility runner uses synchronous main-thread meshing. The existing pause warning is volume-only, so analytic fallback can pause without that warning. This is a source finding, not evidence that the user's browser entered fallback.

Smallest existing observable check: record a short browser DevTools Performance trace during a lone SDF drag and inspect whether long mesh work runs on the main thread or the worker thread. Worker presence alone is not proof that a particular job used it. No security settings need changing. If a product diagnostic is later wanted, extend the existing fallback warning to all SDF jobs; it is not part of this change. User confirmation of move/scale versus orbit lag is still pending. This isolated-translation candidate is not a confirmed fix for all reported interaction symptoms.
