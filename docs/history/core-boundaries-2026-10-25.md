# Cast Iron Core: result-boundary hardening

Local follow-up from c8369e2f10dd24d80c65564e0fc8542ea74c3fbd. No deployment, geometry algorithm, sampling, UI, dependencies or quality changes.

## Demonstrated failures and repairs

- Incomplete packed vertices, nonfinite positions/normals and invalid triangle indices were accepted into geometry. Validate before constructing geometry; valid typed arrays are borrowed without copying.
- A failed reconstruction could leave previously reconstructed batch surfaces undisposed. Reject duplicate owners, release all reconstructed outputs on failure, and adopt volume cache metadata only after the complete geometry batch validates.
- A truncated connected batch resolved successfully and changed two 3-vertex surfaces into 0/3 vertices. Both production executors emit explicit empty results, so missing owners now reject; valid explicit empties still clear surfaces intentionally. Last successful connected surfaces remain displayed until a valid retry.
- A successfully decoded null worker envelope threw in the receiver and left an active request pending. Validate envelopes and use existing worker failure/recovery: settle active and queued requests, terminate, fence late messages, and allow a fresh worker. This is defensive protocol hardening; no normal worker trigger or explanation of user-reported lag is claimed.

## Squad coverage

Four scoped audits covered input/command correctness, ownership/budgets, worker lifecycle, and avoidable work. Only the worker auditor edited separately assigned files; integration owned decoder/batch changes. A fifth independent reviewer found no blockers in the combined changes and passed 28 focused tests.

Input/command audit passed 60 project/pivot/alignment/progressive tests and 8 floor tests. Ownership audit passed 52 tests; its 60-revision fixture observed 120 output geometries and zero retained after disposal. Source-grid cache remains globally bounded at 128 MiB; this intentional cache is not total process/GPU memory. Neither audit demonstrated another fix-worthy defect. No speculative optimization was added.

## Cost and geometry preservation

`node scripts/measure-sdf-result-validation.mjs` compares complete decoder calls against c8369e2 with alternating order, 10 warmups and 60 measured samples per implementation. Two Node CPU runs, indexed synthetic inputs:

| Vertices | Input MiB | Baseline median ms | Validated median ms |
| --- | --- | --- | --- |
| 30,000 | 0.80 | 0.52–0.59 | 1.05–1.18 |
| 150,000 | 4.01 | 2.77–3.06 | 5.05–6.01 |
| 600,000 | 16.02 | 11.93–12.20 | 22.04–22.75 |

Linear finite/index scans add CPU cost; no geometry buffers are copied, retained revisions added, or output values modified. This is a reliability tradeoff, not a whole-pipeline performance improvement. Concurrent audit activity affects tail measurements. Browser/iGPU render feel and total device memory remain unverified. Do not infer smoothness from these synthetic timings.

## Acceptance and limits

Regressions exercise malformed buffers and metadata, duplicate/missing owners, partial disposal, volume cache non-adoption, last-surface retention, explicit empty output, retry, malformed protocol startup/active/queued behavior, and late worker events. Existing aggregate tests cover progressive snapshots, commands, instances, modifiers and floor behavior. No new browser launch workaround or security change is used.

Next useful bounded step: hands-on v4 testing when available, or investigate a specific reproducible lifecycle failure. No evidence from this audit justifies another engine redesign or generic performance patch.

An integration rerun of the committed benchmark script produced median baseline→validated times of 0.416→0.926 ms (30k), 2.306→3.962 ms (150k), and 9.164→16.799 ms (600k). Variation reinforces that these are diagnostic CPU costs rather than device latency promises.

Final checks: 497 Node tests and 30 Rust tests passed (aggregate Node duration 223.44 s); 54 focused tests passed. Production Wasm/TypeScript/Vite/standalone build, native NanoVDB tests, Rust fmt, Clippy with warnings denied, and diff whitespace checks passed. Initial aggregate invocation lacked Cargo on PATH; rerun with the installed toolchain environment succeeded. Browser/WebGL/iGPU tests were not run because the previously established supported-launch limitation remains; no security settings changed.

## Final combined lifetime acceptance

A final test-only pass on 56d3c4e combines the real progressive coordinator, modifier/display ownership and worker queue with a controlled worker double. It runs 200 sequential edits across 20 complete system disposals/recreations in one process. Each cycle injects an incomplete geometry batch, malformed decoded envelope, aborted command, invalidated revision, valid retry, and disposal with a command pending. Late events from terminated workers are delivered deliberately. No further production defect was demonstrated; runtime code remains identical to 56d3c4e.

| Acceptance | Result | Scope/limit |
| --- | --- | --- |
| Command settlement | 300 of 300 settled | Failures, aborts, retries and disposal; bounded drain and test timeout detect hangs |
| Successful command application | Exactly 200 mutations | Explicit assertion; failed/obsolete commands do not mutate |
| Worker lifetime | 60 created, 60 terminated | Controlled transport, not actual browser Worker/Wasm memory |
| Observed output lifetime | 400 nonempty displayed outputs observed; zero retained after each disposal | Disposal events, not garbage-collector or GPU release |
| Sampled display plateau | Two observed geometries, 156 bytes maximum; no growth across resets | Tiny triangle fixture; excludes unpublished/intermediate buffers, JS/Wasm heaps and GPU resources |
| Pending input bound | Maximum one in this sequence | Sequential edits; earlier sustained-drag fixture separately verifies at most two |
| Recovery | Valid retries converge after every injected failure | Published buffers remain coherent; explicit empty-output behavior covered separately |

The independent reviewer passed the stress sequence and requested an explicit exactly-200-mutations assertion; that assertion was added and the focused suite rerun. No production instrumentation, sampling or behavior changes were made.

A fresh isolated alternating baseline/candidate decoder benchmark (10 warmups, 60 samples each) measured:

| Vertices | Baseline median / p95 ms | Validated median / p95 ms |
| --- | --- | --- |
| 30,000 | 0.475 / 1.008 | 0.947 / 1.600 |
| 150,000 | 2.627 / 3.327 | 4.872 / 6.211 |
| 600,000 | 11.079 / 15.107 | 20.079 / 25.342 |

These compare complete decoder calls with identical buffers against c8369e2, not the full meshing/rendering pipeline. Validation overhead is measurable and largest payloads may affect main-thread responsiveness. No speedup is claimed. Real browser/device acceptance, actual Worker/Wasm lifetime stress, WebGL allocation release and end-to-end input latency remain open. Existing supported CPU/native/Wasm tests are not substitutes for those checks. Published v4 is untouched.

Final acceptance rerun: 498 Node tests and 30 Rust tests passed (Node suite 124.56 s); the final focused progressive suite passed 27 tests, and protocol suite passed 2. No runtime/build inputs changed after the prior successful production build, native checks, fmt and Clippy. Whitespace checks remain clean. The added explicit mutation assertion passed in its focused rerun. No browser check was rerun or bypassed.
