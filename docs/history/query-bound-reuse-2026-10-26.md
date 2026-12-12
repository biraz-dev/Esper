# Exact query-bound reuse


## Change

During BVH traversal, the parent computes both child-box distances to choose visitation order. The recursive call previously recomputed the same box/query distance. Pass that immutable double value into the child instead. Every child still compares it against the **latest** best distance, including after its sibling returns. Right-first ties, triangle-distance calculations, finite band limits, source geometry, sign sampling and all output arithmetic remain unchanged. The root computes its bound once.

This adds one internal double argument; no ABI, heap array, cache, source handle, sampling-grid, interpolation, precision or quality change. No fast math, dependencies or renderer changes. Stack/register/code generation may differ, so this is not a claim of literally zero resource cost. Generated NanoVDB Wasm grows 421 bytes (368,112 → 368,533). Existing memory admission and failure handling are unchanged.

Reviewed earlier source-construction, wider-band, stable-grid/cache and localized-extraction experiments. Construction reuse saved too little; wider bands and changed grids altered numerical output or failed adoption gates. None is incorporated. This candidate avoids repeated arithmetic within an individual exact query, rather than reusing answers across revisions.

## Current attribution and method

Evidence: `/workspace/esper-query-bound-2026-10-26/`. Separate `profile.cpp` adds only boundary callbacks around grid sampling, mesh validation/parsing, BVH construction and the extended-query loop. Four warm instrumented Suzanne positions gave approximate medians: narrow-grid sampling 14.08 ms, parsing/validation 2.47 ms, construction 1.42 ms, extended query loop 483.53 ms. Whole instrumented job median was 629.21 ms. Stage medians do not add exactly and profiling overhead is not an optimization. Five baseline/profile output pairs match.

Uninstrumented baseline/candidate builds use the same installed WASI SDK 27, C++17, O3 and LTO. Rust uses v9's level-3 artifact. A fresh same-toolchain baseline rebuild matches the original baseline byte-for-byte. Final application NanoVDB artifact matches the measured scratch candidate byte-for-byte, including after aggregate test-triggered rebuilds. The candidate changes only BVH bound propagation, including source conversion's finite-band queries. No instrumentation is present in the final artifact.

The primary fixture is repaired shipped Suzanne plus a scale-.35 sphere, blend .25, normal moving sample bounds, preview quality, resolution 1, no decimation. A baseline-produced source grid is supplied equally to both profiles to isolate repeated updates. All timing paths execute the complete synchronous geometry job plus adoption/validation/bounds/disposal, excluding hashes. Worker transfer, command scheduling, rendering and GPU work are not timed.

## Timing evidence and its limits

Dedicated seven-position sequences separate their first round, alternate profile order and reverse it on confirmation. Six warm samples/profile/run:

| Run | Baseline median | Candidate median |
| --- | ---: | ---: |
| Dedicated Suzanne comparison | 635.24 ms | 584.47 ms |
| Reverse order | 656.34 ms | 525.81 ms |

These indicate roughly 8–20% less measured whole-job CPU time, not an 8–20% browser-latency guarantee and not real-time blending.

The first mixed sequence was noisy and **is not discarded**. With only two warm positions, Suzanne medians were 631.26 → 2612.27 ms, including a 4694.94 ms candidate sample. Field also contained a large baseline outlier (medians 7215.29 → 3612.67); lattice 3940.66 → 3293.39. The mechanism behind the outliers is unresolved; do not certify improved tail latency. A separate reverse-fixture/order sequence with three warm positions measured Suzanne 569.24 → 492.88, Field 4094.59 → 3536.62, lattice 3385.75 → 3052.78. Independent review accepted the narrow candidate based on source equivalence, dedicated repeats and this confirmation, with the noisy run disclosed. Analytic-only mirror/plate controls in the first sequence do not exercise the changed kernel and are not claimed as improvements.

Four independent cold processes per profile, alternating order, instantiate the selected kernels and prepare/convert the source before the first job. Measured cold pipeline median: 1255.52 → 1134.98 ms; first job portion: 713.71 → 672.27 ms. Cold pipeline ranges: baseline 1216–1530 ms, candidate 1118–1169 ms. This clock excludes TS/module-loader startup and includes source repair/conversion and hashing. It is not app/network startup or a cold-tail guarantee on modest devices.

## Exactness and memory checks

- Dedicated runs: 14 paired geometry hashes match. Initial and reverse mixed sequences: 15 and 12 pairs match, despite timing outliers. Cold processes: four pairs match. Hashes cover indexed positions, normals and topology/order, not timing metadata.
- Six direct query pairs use five disjoint boxes (60 triangles, multiple BVH levels), near/far and symmetric/tie queries, normal/thin shells and scales 0.0001, 1 and 10,000. Values match bit-for-bit; budget-zero rejection remains intact. Permanent regression tests retain these baseline hashes, verify source grid/triangle immutability, reject then retry, and repeat queries without linear-memory growth. Query-coordinate immutability is not separately asserted.
- Eight further full-job pairs cover thin volume, intersection, mirrored nonuniform transform and a Field-deformed volume, each in preview and export quality. All geometry hashes and output sizes match. These corrected runs use separate Rust instances and the app's existing default 1024 MiB allowance.
- The initial additional-case harness shared a growing Rust heap between profiles and used a 512 MiB fixture allowance; it stopped at a baseline mirrored-export budget rejection after 11 rows. A confirming attempt reproduced that harness limit. Those incomplete runs are not counted as complete acceptance; no production budget was changed to pass the corrected harness.
- Fair cold-process NanoVDB linear-memory high-water is identical at 6,946,816 bytes. Warm harnesses convert the shared source only in the baseline CPU instance, so their asymmetric memory values cannot establish memory savings. No new heap allocation/caching policy is introduced. Linear-memory sizes are not live allocations, JS/RSS, compiled-code or GPU memory measurements.

A first dedicated benchmark launch began before its scratch binary existed and failed with ENOENT; it produced zero timing rows and was rerun only after build completion. The final files contain complete runs. No denied action or security bypass occurred.

## Integration validation and decision

Independent review found no correctness blocker in bound propagation or the six golden regressions, and verified the corrected eight full-job case pairs. Final checks passed: 597 Node tests (including all six new query regressions), 30 Rust tests, production and standalone builds with TypeScript checking, native NanoVDB tests, Rust formatting and Clippy. Node suite duration was 118.6 seconds. Rust release tests were not repeated in this C++-only runtime pass; the v9 compiler checkpoint already passed them. Existing aggregate tests cover worker cancellation/recovery, stale-result rejection, release refinement, undo, exact geometry commands, Drop to Floor, export and snapshot ownership. No new cross-job state exists in this change.

Retain as a small exact-query optimization for review, with the timing-tail uncertainty explicit. The remaining hundreds of milliseconds still come from exact distance queries and meshing; this does not solve continuous Suzanne interaction. Browser/iGPU validation remains unavailable here. No further cache/grid/renderer work is implied, and no push, merge or deployment occurred.
