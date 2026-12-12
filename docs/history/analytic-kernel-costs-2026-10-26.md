# Analytic kernel breakdown and rejected tetrahedron shortcut


## Cost attribution

Scratch evidence: `/workspace/esper-kernel-breakdown-2026-10-26/`. `instrument.py` modifies only `profile-rust`, adding a Wasm clock import and counters around sample allocation/initialization, initial sampling, gradients, triangle-owner field calls, edge-slot allocation/initialization, the extraction loop, output growth and vertex-cache growth. `profile.mjs` alternates instrumented and baseline builds, with one first round and four warm rounds per fixture. Twenty full-output hash pairs match.

Instrumented warm medians, milliseconds:

| Fixture | Initial sampling | Gradients | Triangle owner field | Extraction residual | Sample / slot allocation-init | Output / vertex growth |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Sphere control | 8.49 | 18.27 | 6.29 | 45.19 | .07 / .77 | .14 / .11 |
| Two spheres | 26.35 | 25.58 | 13.14 | 54.53 | .15 / 1.05 | .14 / .06 |
| Three spheres | 35.34 | 40.28 | 18.21 | 57.60 | .20 / 1.56 | 1.32 / .25 |
| Two tori | 46.37 | 53.15 | 21.90 | 59.51 | .11 / 1.24 | 1.20 / .21 |

Extraction residual is calculated per sample by subtracting measured gradient, owner and growth time from the extraction loop, then taking its median. It contains cell/tetrahedron traversal, interpolation, cache accesses, orientation, packing and clock instrumentation overhead. The gradient timer includes its six field calls and finite-difference arithmetic; normal normalization outside the gradient function remains in the residual. Allocation columns measure allocator calls/initialization, not later cache effects, process peak memory or JS adoption allocations. Imported clock calls perturb the profile, especially fine-grained regions: these are attribution estimates, not uninstrumented production timings, and individual medians do not add exactly.

The evidence points to multiple material costs, not an allocation bottleneck. Both gradients and triangle-owner lookup resample the field; reusing arbitrary nearby samples would change normals or ownership and is not justified by this profile. The mesh-derived Suzanne volume path remains query-dominated as separately documented; these analytic results are not a Suzanne improvement claim.

## Candidate and uninstrumented comparison

Candidate: skip the outward-vector calculation when a tetrahedron has zero or four negative corners. The existing match emits no triangle for either case. This removes pure unused arithmetic, without altering crossing tetrahedra, zero ties, edge caching, normals, ownership, buffers or traversal order. Candidate source is isolated under `candidate-rust`; no application source or generated app artifact was replaced.

Both baseline and candidate are uninstrumented release builds using the installed compiler and the repository's opt-level=s/LTO configuration. `compare.mjs` and reverse-fixture/order `confirm.mjs` execute the full synchronous `executeSDFJob` plus geometry validation/adoption/bounds/disposal. Same fixed identities and moving positions, resolution 1, no decimation. Each pass separates its first round and measures eight warm positions per fixture, alternating baseline/candidate order. Hashing happens after timing. All 72 paired outputs match exactly, including vertices, normals, indices and triangle order. No worker transport, input scheduling, rendering or GPU timing is included.

Warm median milliseconds, baseline → candidate:

| Fixture | First pass | Reverse-order confirmation |
| --- | ---: | ---: |
| Sphere control | 82.29 → 71.83 | 81.83 → 69.65 |
| Two connected spheres | 134.92 → 127.86 | 148.03 → 131.21 |
| Three connected spheres | 169.45 → 173.83 | 176.52 → 184.08 |
| Two connected tori | 208.13 → 205.83 | 213.45 → 208.70 |

Decision: **reject the candidate**. The two-sphere gain is encouraging, but torus gains are small and three-sphere median times worsen in both orders (+2.6% / +4.3%). These distributions do not support a dependable representative-case improvement. Compiler layout and host/JIT noise may influence this result; no precise regression mechanism is established. Removing apparently unused arithmetic is insufficient evidence of a broad speedup.

The scratch change adds no heap arrays, cache or retained revisions by inspection. Actual peak memory was not measured. First rounds exist in the logs but are not independent-process cold trials. After the representative warm gate failed, fresh-process cold trials, thin-feature/transform parity expansion, lifetime stress and aggregate candidate tests were deliberately not run; none are claimed passed. This is an early rejection, not a production-ready patch.

## Review, checks and next decision

Independent read-only review found the early continue equivalent for output, confirmed the paired hashes and flagged the three-sphere performance concern. The candidate remains outside the repository. Profile and candidate scratch release builds succeeded; the initial profiling build failed because injected declarations preceded module doc comments, was corrected only in scratch, and rebuilt successfully. No tool/security/access blocker occurred.

No runtime changes: the prior checkpoint's 587 Node / 30 Rust tests, build/type/native/fmt/Clippy results remain applicable and were not rerun for this documentation-only outcome. The immediately preceding diagnostic also passed 46 focused progressive/worker tests. Browser/iGPU input-to-visible latency remains unverified; no graphics/security workaround was attempted. No pushes, merges or deployments occurred.

Next bounded decision: before another runtime patch, consider an isolated release-code-generation comparison (existing compiler, size optimization versus speed optimization) against exact output, full-job warm/cold latency and Wasm download/memory budgets. This would target the measured CPU work without changing field, grid or renderer semantics, but it is not yet benchmarked or recommended for production. If that does not earn a representative gain, further speed work requires a deliberate algorithm/quality design choice rather than accumulating micro-optimizations. Current smooth camera feedback does not establish worker mode on the user's device.
