# Stabilization after the completed Setup Esper handoff

## Integration

- New base: an earlier commit (`origin/experiment/nanovdb-cpu`).
- New local branch: a working branch in `/workspace/esper-stabilize`.
- Prior branch a working branch and an earlier commit remain intact.
- The worker change was not duplicated upstream. Cherry-pick an earlier commit applied it cleanly, retaining upstream `needsVolumeCPU` dispatch for deformed analytic primitives.
- Main remains an earlier commit; the original development checkout is untouched. No push, merge to main, publish or deployment.

## Confirmed findings and changes

Replacing a queued group deleted and reinserted its map entry, moving a frequently edited group behind later arrivals. Replacement now retains its existing queue position. Tests cover fairness after job errors, a crashed warm worker rejecting queued edits, recovery in a fresh worker, and ignoring terminated-worker replies. Prior tests cover explicit cancellation, latest-only replacement, stale results and 50-edit geometry disposal.

A 2 × 0.01 × 2 plate is severely under-resolved even though its mesh is closed. At low detail its measured thickness is 0.0021647224 (about 78% smaller than requested). Previously this was not marked limited. Additive bounds spanning fewer than four sampling steps now use the existing quality-limit feedback to warn about thin features. This is a conservative indicator, not a guarantee for all small features, cavities, or cutter gaps. Production geometry is unchanged.

At default detail the same plate exceeds the triangle-output guard. An isolated temporary Rust diagnostic build with twice the output allowance produced 806,392 triangles, confirming the cause; the production allowance remains 14,000,000 floats / 666,666 complete triangles. That diagnostic surface was still only 0.0094199465 thick. No larger allowance is shipped. The existing ABI combines capacity and invalid-input failures, so the error message now accurately mentions sampling/triangle output limits and transform validity; it does not pretend to distinguish their status codes. Failed builds return no partial surface and a subsequent lower-detail build succeeds. Lower detail is not represented as a thickness-preserving fix.

No extraction, normal, deformer, transform-channel, floor-placement, or UI algorithm was changed. Drop-to-floor's user-checked behavior and regression tests are preserved. The numerical diagnosis does not establish that memory is the cause of the reported viewport roughness.

## Equivalent-quality geometry evidence

Run `npm run wasm`, then `node scripts/sdf-surface-report.mjs`. The report separates CPU meshing time from subsequent numerical analysis, checks vertex field residuals for standalone shapes, normal lengths, exact packed topology, export topology and geometry hashes. Its timings are diagnostic observations, not a controlled latency benchmark.

Using identical production Wasm and quality levels against archived an earlier commit source and the integrated source, all six successful fixture geometry hashes match exactly:

| Fixture | Detail | Triangles | Max vertex field residual | Export nonmanifold edges |
| --- | ---: | ---: | ---: | ---: |
| Sphere | 2 | 88,360 | 0.00047660 | 0 |
| Rounded box, bevel 0.1 | 2 | 143,092 | 0.00158594 | 0 |
| Torus, tube radius 0.02 | 2 | 83,116 | 0.00152734 | 0 |
| Symmetric sphere blend | 2 | 120,112 | — | 0 |
| Sphere subtraction | 2 | 94,224 | — | 0 |
| Thin plate | 1 | 414,720 | 0.00216472 | 0 |

All successful fixtures have zero degenerate triangles and maximum normal-length error below 5.1e-8. Unit normal length alone does not prove correct normal direction. Existing tests additionally cover cavity normals, analytic surface error at centroids, mirrored transforms, and deformed Field/lattice Boolean closure.

The blend's raw owner-local-to-world Float32 round trips yield 156 exact unmatched edges; the existing export precision cleanup closes them. An initial report-proxy transform mistake incorrectly suggested broken export topology. Correcting the probe and testing real model objects in both export orders disproved that result. No speculative export-cleanup modification is retained.

## Checks and limits

`npm test` on the final code passed 30 Rust tests and 442 Node tests, with zero failures or skips. The focused integrated check set passed 58 tests, covering the worker, quality/capacity, channels, floor visibility and deformation graph. Rust formatting and clippy with warnings denied passed. Production build (including TypeScript), native CPU volume tests and `git diff --check` passed. There is no separate JavaScript lint script.

Browser checks were not run in this environment: its previously verified sandbox-enabled Chromium launch aborts because the SUID helper is misconfigured. The unchanged failure was not retried, and no security settings were changed. The handoff's reported browser results are not a fresh visual validation of this branch.

Remaining: supported-browser/iGPU checks of drag latency, settled quality transitions, cancellation/undo, silhouettes and blend shading; longer heap/GPU-memory observations; and a measured approach to thin-feature extraction within existing CPU/output budgets. Warm-worker reuse still waits behind the remaining duration of one active obsolete job. Continuous edits can withhold stale surfaces until a current result completes. Neither queue tests nor CPU fixture timings establish buttery-smooth interaction.
