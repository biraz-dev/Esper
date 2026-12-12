# Core stabilization milestone — 2026-10-25

Local branch: a working branch. No push, merge, or deployment.

## Diagnosis and scope

The established analytic SDF path samples on the CPU in Rust/Wasm and uses marching tetrahedra with field-gradient normals. NanoVDB volumes use the CPU worker as well. This is not a viewport raymarcher. Sampling budgets and reduced drag detail already exist; raising them globally would trade away the CPU/iGPU target. Existing numeric transform channels and group-transform infrastructure were inspected and preserved.

A concrete scheduling problem was reproduced: replacing an active SDF job terminated its worker. Repeated pointer edits could repeatedly initialize Wasm and discard worker-local volume caches. This is a plausible contributor to interaction latency, not proof of the reported visual roughness. No new tessellation or normal defect was established in this milestone.

## Change

Replacement edits now reject obsolete requests but allow the current bounded mesh job to finish in its warm worker. The queue retains only the latest waiting edit per key. Explicit cancellation (including deleted groups and disposal) still terminates active work. The client separately invalidates stale versions and checks again after completion, including when a replacement is waiting for volume bytes.

Tradeoff: the newest edit can wait for the remaining duration of one obsolete active job. No wall-clock latency or hands-on smoothness improvement is claimed. Continuously changing poses can still withhold completed obsolete surfaces until a current result is available; a broader progressive-display redesign is deferred.

## Evidence

- Deterministic regression: an initial job plus 100 edits, with worker initialization completing between edits and meshing still active, created 101 workers before the fix. Afterward it creates one worker and dispatches two mesh jobs (initial and latest), rejects all 100 obsolete promises, and returns only the latest result.
- Explicit cancellation still terminates the worker; late replies from that worker cannot commit.
- Client regression checks that replacements do not hard-cancel the queue and stale results cannot escape.
- Fifty completed edits dispose each superseded full-quality geometry; final disposal releases the last surface. This checks ownership, not browser heap or GPU-memory behavior.
- Quality levels, triangle sampling budgets, geometry algorithms, dependencies, UI, Freeze/Unfreeze and Nudge are unchanged.

## Checks

- `npm run build`: passed (Rust/Wasm, pinned NanoVDB toolchain, TypeScript `tsc --noEmit`, Vite production and standalone preview builds).
- Untouched an earlier commit snapshot: 405 Node tests passed with the configured toolchain.
- `npm test`: 30 Rust tests and 408 Node tests passed; zero failures or skips.
- `node --test scripts/sdf-async.test.mjs scripts/volume-worker.test.mjs`: 21 passed.
- `npm run test:volume:native`: passed. Its box fixture reported 62.4 ms, 742,464 NanoVDB bytes and 4,361,504 budgeted peak bytes. This is a single native correctness-fixture observation, not a browser performance comparison.
- `git diff --check`: passed. There is no lint script in this repository.
- Environment setup initially needed the existing `/workspace/.npm` cache and explicit `/workspace/.cargo` and `/workspace/.rustup` paths. An initial archived-baseline test invocation omitted Cargo from PATH and failed nine test files at setup; it was rerun with the toolchain configured.

## Remaining validation

Sandbox-enabled system Chromium aborts before page creation: the SUID sandbox helper is not configured correctly. Browser/system sandbox settings were not changed. Browser integration, image quality, frame times, and integrated-GPU behavior require a supported sandboxed browser environment. The repository's existing Playwright config disables the sandbox, so its browser suite was not run.

Next validation should cover continuous dragging of blended shapes and cutters, a deformed volume, rapid undo/redo and deletion while meshing, and an extended editing session on integrated graphics. Compare frame times and heap/GPU memory after settling; inspect silhouettes, Boolean seams and low-to-full-detail transitions. Do not infer a memory leak or solve roughness by globally increasing resolution without those measurements.
