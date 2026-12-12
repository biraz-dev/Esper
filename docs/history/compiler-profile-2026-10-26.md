# Retained compiler speed profile


## Change and rationale

Change only Rust release `opt-level` from `"s"` to `3`, retaining LTO. Add four permanent exact-output regressions for sphere, connected pair, three spheres and tori. No algorithm, sampling, topology, floating-point mode, dependency, worker or UI change. No unsafe fast-math flags. This profile also applies to native Rust release builds; both debug and release Rust tests are checked. Generated Wasm remains a build artifact, not committed binary data.

Existing trusted toolchain: rustc 1.99.1 (58cf8f9c3, LLVM 23.1.1), Node 24.19.0. Isolated copies of identical sources were built with default `s`, `CARGO_PROFILE_RELEASE_OPT_LEVEL=2` and `=3`, same release LTO and wasm32-unknown-unknown target. Rebuilt baseline bytes exactly match the original artifact. Final ordinary repository build matches the scratch level-3 binary exactly. No installs or access changes.

Level 3 is retained because representative analytic gains repeated in both orders without an observed extended-fixture median regression. Level 2 is a useful comparator, but was generally slower analytically and its small lattice median regression did not favor retention. Level 3 is not universally fastest for every fixture. These are server CPU results, not a promise of browser smoothness.

## Whole-path warm comparisons

Evidence: `/workspace/esper-compiler-profiles-2026-10-26/`. `compare.mjs` and `confirm.mjs` rotate all three profile orders, reverse fixture order in confirmation, separate the first round and measure eight subsequent moving positions. Timed path: synchronous executeSDFJob plus adoption/validation/bounds/disposal. Hashing is outside timing. No profiling imports or instrumentation in the binaries. Transport, scheduling, rendering and GPU costs are excluded. Medians in ms:

| Fixture | Baseline / level 3, first pass | Baseline / level 3, confirmation |
| --- | ---: | ---: |
| Sphere control | 69.22 / 60.29 | 66.24 / 49.93 |
| Two spheres | 127.43 / 90.49 | 110.33 / 81.55 |
| Three spheres | 174.39 / 129.27 | 147.33 / 102.26 |
| Two tori | 207.14 / 142.71 | 183.37 / 130.22 |

Connected analytic reductions were roughly 26–31% by these medians; first-pass sphere reduction was smaller. Absolute timing varied between runs, so do not combine these with historical sessions into a speedup claim.

`extended.mjs` uses the unchanged NanoVDB binary and identical preconverted Suzanne source grid, Field and lattice blends, reflected subtraction and a thin plate. Rotating order, first round separated, three warm positions per fixture. Baseline / level-3 medians: Suzanne 1886.05 / 1732.24; Field 4641.25 / 4202.77; lattice 3497.09 / 3438.63; mirrored cut 135.50 / 104.16; plate 423.18 / 311.84. The lattice difference is near-neutral and too small/sample-limited to call a reliable gain. Suzanne's query-dominated path is not solved; these extended runs use export quality and must not be compared numerically with earlier preview-quality timings.

All 92 three-profile groups across the two analytic runs and extended run have byte-identical geometry hashes (276 result rows). This covers positions, normals, indices and order, not changing timing metadata. Another 30 three-profile repeated-job groups also match. Four sampled-field golden checks pass on the level-3 binary, including zero planes, thin box and empty output. Fifteen ordinary primitive results match across profiles (three sphere radii, two primitive kinds); invalid sphere input still rejects. These are representative exact checks, not a proof of every possible scene.

## Cold/startup and package tradeoffs

`run-cold.py` launches 36 independent processes: four per fixture/profile, rotating launch order. Module bytes are read before timing; WebAssembly compile and instantiate are timed separately from first complete job. TS module loading, browser/network startup and OS cold filesystem caches are not included. Median baseline / level 3:

| Fixture | Compile ms | Instantiate ms | First complete job ms |
| --- | ---: | ---: | ---: |
| Sphere | 2.40 / 1.32 | .36 / .19 | 172.46 / 136.54 |
| Pair | 1.95 / 1.32 | .30 / .19 | 220.59 / 188.29 |
| Tori | 1.72 / 1.76 | .19 / .20 | 313.91 / 259.86 |

Observed first-job ranges baseline / candidate: sphere 159–185 / 126–145; pair 207–242 / 184–204; tori 301–439 / 237–278 ms. No cold regression demonstrated in this small sample; no cold-tail or modest-device guarantee.

Binary bytes (raw / gzip / Brotli): baseline 89,661 / 28,071 / 24,439; level 2 78,009 / 27,760 / 23,653; level 3 82,637 / 28,754 / 24,350. Thus level 3 saves 7,024 raw bytes, adds 683 gzip bytes and saves 89 Brotli bytes. Compression is measured offline with Node defaults; actual hosting encoding was not changed or verified. This is a modest package tradeoff, not a measured download time.

## Memory and safety

All profiles reached identical Rust linear-memory high-water in the extended sequence: 86,638,592 bytes. Thirty successive moving-pair jobs per profile held a constant 18,546,688-byte linear-memory size, with geometry disposed after adoption and exact paired outputs. This is allocated Wasm linear memory, which need not shrink after free; it is not live allocation count, JS heap, compiled-code storage, RSS, GPU memory or a browser leak proof. No cache/ownership/allocation policy changes are made. Existing lifecycle/recovery/export/command regressions remain required and unchanged.

## Review and final validation

Independent reviewer verified matching sources/baseline rebuild, all warm comparison groups, tradeoffs and the narrow change. Final checks passed: 591 Node tests; 30 Rust debug and 30 Rust release tests; production and standalone builds including TypeScript; native NanoVDB tests; Rust formatting and Clippy. Aggregate Node duration was 152.5 seconds. The final generated artifact still matches the measured level-3 binary after test-triggered rebuilds. Independent review found no remaining blocker. All runtime changes are limited to the one Cargo profile setting. No rejected tetrahedron/indexing/grid experiments are included.

Browser/iGPU input-to-visible latency, mobile compiled-code memory and browser startup remain unverified. No sandbox/security workaround was attempted. This is a tested local performance candidate for review, not a claim of buttery connected blending. No push, merge, deployment or private-preview update is authorized in this pass.
