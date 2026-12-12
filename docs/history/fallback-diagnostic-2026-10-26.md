# Worker/fallback interaction diagnostic

Runtime stays at published v8 / an earlier commit. No runtime edits, quality changes, publication or new dependency. Prior translation, empty-cell and rejected-indexing audit checkpoints are preserved.

## Finding and stopping decision

A reproducible distinction exists between background worker meshing and synchronous compatibility fallback. The latter blocks delivery of main-thread input timers during each Wasm job. The normal worker queue coalesces pending revisions while input can continue. This does not establish which path the owner's browser uses, or identify the cause of camera-orbit lag.

No scheduler patch is retained. Adding another yield before a job cannot interrupt its synchronous Wasm execution. Debouncing fallback jobs changes feedback semantics and risks the previously rejected freeze/pop behavior. A resumable mesher or replacement execution environment would exceed this bounded pass. No quality reduction, security change or automatic retry loop is justified by the evidence.

## Reproducible experiment

Evidence directory: `/workspace/esper-fallback-diagnostic-2026-10-26/`.
`probe.mjs` exercises actual worker queue, compatibility runner, progressive coordinator, modifiers, display snapshots and current generated Wasm. `worker.mjs` provides a Node worker_threads adapter matching the analytical worker message contract. The fallback condition is explicitly injected by failing worker construction. It is not a browser Worker/CSP test.

Two connected SDF spheres, blend .25, initial resolution2; 24 sequential input ticks separated by a requested16ms timer, each moving one sphere .005 units; release awaits exact current resolution2. Two rounds reverse worker/fallback order. A5ms heartbeat observes main-thread event-loop service. Both modes settle to the same definitions and final geometry hash. Initial worker setup includes loading/transpiling TypeScript modules and must not be compared with application cold startup.

Final instrumented results (`final.jsonl`):

| Measurement | Worker, two rounds | Forced fallback, two rounds |
| --- | --- | --- |
| Time delivering24 sequential inputs |409 /473ms|3850 /3500ms|
| Maximum input-timer overrun during drag |2.7 /30.6ms|247.9 /218.2ms|
| Median5ms heartbeat interval |5.20 /5.20ms|157.1 /137.9ms|
| Maximum heartbeat interval including release |10.1 /48.5ms|448.5 /457.0ms|
| Largest coordinator+modifier+display update |5.4 /47.3ms|18.0 /22.5ms|
| Emitted jobs including release |4 /4|25 /25|
| Maximum pending coordinator inputs |2 /2|1 /1|
| Release wait, including full-quality work |496 /668ms|619 /629ms|

Input delivery is intentionally sequential, not a fixed wall-clock arrival stream. Fallback stretches the stimulus and therefore reduces coalescing opportunities; job counts are **not throughput comparisons**. Browser pointer-event coalescing may differ. Publication counts in raw results are revision observations at input ticks, not rendered frames (invalidation callback is a noop). No browser rendering or GPU work runs. Normal worker mode also had a47ms update outlier; this small uncontrolled server sample does not prove all main-thread work is cheap, nor isolate that outlier to a specific stage. It does demonstrate that normal mode is not systematically blocked for every job in the way synchronous fallback is.

All four final outputs share hash `71e200da70d9c34be8956cfdebd68ffb05387321694a1992ef895d211432cbd4` (positions/normals/index for this fixture). Accounted display retention is2,148,840bytes in each, zero after disposal; this is not total/process/Wasm/GPU peak memory. No promise hangs or output failures occurred in the corrected run.

Initial `results.jsonl` is incomplete and excluded: Node Buffer.slice shares memory, unlike browser Uint8Array.slice; transferring the first worker's initialization buffer detached the harness source and broke its next worker. Corrected input uses a plain Uint8Array, matching main.ts. `corrected.jsonl` and `final.jsonl` both complete; this harness error is not evidence of a production bug.

## Confirmed observability gap

Actual sdf-worker-client source emits its existing one-time fallback warning only for volume/deformation jobs. An injected unavailable-worker client processed two analytic jobs and emitted zero warnings. Independent reviewer reproduced this separately. The absence of a warning therefore does not prove background meshing is active.

The smallest product diagnostic, if needed next, is to generalize the existing one-time fallback notification to all SDF jobs, including analytic shapes, without adding a panel or changing meshing. Existing status text may later be overwritten, so a durable console event through an existing reporting hook would need consideration. This pass does not implement either behavior.

No-code device diagnostic: record a short DevTools Performance trace of (1) camera orbit only and (2) connected sphere manipulation, after initial meshing completes. Inspect whether Wasm jobs run on the worker track or main thread and whether main-thread stalls align with input, result adoption or rendering. Worker presence alone does not prove a particular job used it. No private scene upload, security change or browser installation is required. Parent still awaits whether user lag affects manipulation, orbit or both.

## Validation and review

Six focused tests passed: unavailable startup versus sampling errors; cancellation of queued fallback before execution; sustained-input progressive publication; one-time volume fallback warning; identity cleanup and late cancelled fallback rejection; analytic fallback silence. The first five use existing regressions, the last is scratch diagnostic only. Logs: `focused.log`, `observability.log`.

Independent worker review confirmed the blocking mechanism, analytic warning gap and methodology limits. It recommended classifying the device path before altering scheduling. No aggregate rerun: runtime is unchanged from ede1251's582Node/30Rust tests plus full build/type/native/fmt/clippy checks. No new browser/device validation was possible in this environment; existing graphics restrictions were not bypassed. Final recommendation is the bounded diagnostic above, not another speculative scheduling optimization.
