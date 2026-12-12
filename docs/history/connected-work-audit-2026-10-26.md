# Connected analytic work audit

Branch: a working branch.
Private v7 / published f76 unchanged; no publication authorized.

## Risk-ranked findings

1. **Empty-cell coordinate work — retained candidate.** Rust `triangulate` constructed eight XYZ corner positions for every cell before testing whether all corners had the same sign. The point function is pure arithmetic from immutable bounds and spacing. Move that construction below the existing sign rejection: surviving cells execute exactly the same operations; empty cells avoid unused work. No sampling/grid, topology, normal, allocation, scheduling, interface or dependency change.
2. **Indexing scratch copy — future measurement only.** `indexSDFGeometry` copies six floats/corner even when its input is already tight Float32 interleaved storage. A strictly guarded borrowed read-only view could avoid 24 bytes/corner of temporary storage. Not implemented or timed here; indexing is a smaller fraction of the complete job, and layout/normalization/byte-offset guards need their own tests.
3. **Duplicate bounds traversal — not changed.** Worker extraction computes a bounding sphere, but transfer carries no bounds; adoption recomputes it. Eliminating one traversal would require preserving synchronous callers' contract. Profiling puts adoption around 2 ms; no reason to introduce a new mode in this pass.
4. **Fallback observability — documented only.** Worker-startup unavailability activates synchronous main-thread jobs. Existing volume/deformation fallback warns; analytic fallback does not. This can cause pauses, but device use of that path is unverified. A DevTools Performance trace during manipulation can distinguish main-thread meshing from worker execution without changing security settings. A future small diagnostic could extend the existing fallback warning to analytic jobs. No UI change here.

Read-only audit found no duplicate whole kernel evaluation in the connected pipeline. Existing revision coalescing and shared modifier evaluation remain intact. Camera-only updates do not remesh; viewport/GPU/input latency is not measured here.

## Stage evidence

`/workspace/esper-connected-audit-2026-10-26/profile.mjs` uses actual Rust/Wasm and TypeScript mesh/index/pack/adopt paths. First sample separated; six warm samples per fixture. Approximate medians in milliseconds (individual medians need not add):

| Fixture | Whole measured path | Rust kernel | Indexing | Pack | Adopt |
| --- | ---: | ---: | ---: | ---: | ---: |
| Sphere | 142.8 | 94.8 | 14.3 | .02 | 3.6 |
| Two connected spheres | 200.6 | 148.5 | 11.0 | .02 | 1.8 |
| Three connected spheres | 225.2 | 178.6 | 17.5 | .02 | 1.8 |
| Two connected tori | 257.4 | 217.3 | 13.7 | .02 | 2.1 |

Remaining time includes JS coordinate transforms, ownership splitting, output copying and bounds. Server scheduling varied; this is stage ranking, not a device profile.

## Candidate measurement method

`compare.mjs` and reverse-order `confirm.mjs`: baseline Wasm is byte-identical to b3da's generated/target build; scratch candidate uses the same installed compiler, Cargo release opt-level=s and LTO. Nine rounds per fixture, alternating kernel order and changing one operand translation; first round separated, eight warm samples. Complete synchronous `executeSDFJob` plus result validation/bounds/disposal, excluding transport, coordinator/UI, render and GPU. All four fixtures use resolution 1 and unchanged indexed geometry. Every paired full output hash matches (36 pairs in each pass). Four sampled-grid fixtures separately match counts and full raw bytes: sparse sphere, grid-aligned zero plane, thin box and empty field.

First pass warm medians baseline→candidate: sphere 96.9→77.2 ms; pair 194.3→168.5; three 218.2→176.7; torus pair 281.2→222.8. Reverse-order confirmation: 88.3→73.9; 156.3→126.6; 195.1→166.6; 235.0→201.1. These suggest roughly 13–21% less measured warm CPU time. This is not the older architecture milestone's 30% target, not real-time responsiveness, and not a full Suzanne/volume job speed claim.

Initial observations were noisy, including one first-pass pair candidate at 1721 ms versus baseline 412 ms, whereas the reverse pass was 136 versus 245 ms. Do not use those as startup promises; final-source and fresh-process follow-ups are recorded below.

No new heap arrays or retained caches: the same existing coordinate stack array is constructed only for crossing cells. No measured peak-RSS/GPU-memory claim. Byte-equivalence verifies output sizes as well as values. Existing lifecycle/memory regressions are retained.

## Validation and limitations

Four persistent Wasm golden regressions protect sparse exterior rejection, exact-zero ties, thin-box baseline output and empty output. Golden equality does not assert unresolved thin features are fixed. Independent review found the pure-computation move sound and verified benchmark pairs and test fixture hashes; no remaining blocker. Final checks passed: 582 Node tests, 30 Rust tests, production and standalone builds, TypeScript, native volume tests, Rust formatting and Clippy. Logs are in the evidence directory; browser tests were not run.

The smallest retained change is the empty-cell arithmetic move. Indexing, fallback warnings, scheduling, adaptive detail, scale controls and cylinder edges remain unchanged. Actual browser/device measurements remain required to determine how much this affects the user's connected manipulation. No rendering/security workaround was attempted.

## Exact rebuilt artifact confirmation

`final-compare.mjs` uses the actual final generated artifact after the full build, rather than the scratch compilation. All 36 output pairs match. Eight warm samples per fixture after the first round, reversed fixture order and alternating kernel order: sphere 103.05→81.93 ms, pair 181.61→133.90 ms, three 211.89→180.28 ms, torus pair 261.97→216.14 ms. These are approximately 20%, 26%, 15% and 17% less measured CPU work respectively. No claim of proportional viewport or Suzanne improvement.

Fresh-process follow-up (`cold.mjs`, `cold.jsonl`): four independent processes per fixture/kernel, alternating order, no application tests running concurrently. Module loading/transpilation excluded; Wasm instantiation separately measured. Median first complete job: sphere 209.87→180.83 ms, connected pair 308.98→291.76 ms. Median instantiate: sphere 3.34→1.54 ms, pair 1.81→2.12 ms. Individual pair candidate values ranged 245–434 ms versus baseline 261–344 ms, so this supports no systematic median cold regression in the small sample, not a cold-tail guarantee. Initial large outlier was not reproduced at its earlier magnitude; host scheduling/JIT remain uncontrolled.
