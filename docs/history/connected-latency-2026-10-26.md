# Connected blend latency: bounded follow-up


User device feedback distinguishes smooth camera movement from delayed object-through-object blending. This audit leaves camera controls and all runtime code unchanged. It does not infer worker fallback on the device.

## Findings and decision

No further small scheduling/adoption fix is justified by this pass. Connected jobs still require substantially more time than an interactive frame, and ordinary in-flight work is useful intermediate feedback. Cancelling it on every pointer event would discard that feedback and warm state; delaying it would add input latency. Rejected source-band/grid/cache and indexing-copy experiments remain excluded.

The next useful engineering measurement is a scratch-only breakdown of the analytic Rust kernel into initial distance sampling, edge-normal evaluation and triangle extraction/ownership; current analytic timing combines them. A device performance trace of one connected-sphere drag would establish actual worker mode and input-to-publication delay. Neither requires a renderer rewrite or a quality reduction. These are recommendations, not implemented improvements or evidence that a small change can achieve real-time feedback.

## Current measured paths

Evidence scripts and JSON lines: `/workspace/esper-connected-latency-2026-10-26/`. Existing generated release Wasm, Node on this executor; first job separated, six warm positions per fixture, resolution 1, decimation 0. Analytic profiles execute real mesh, indexing, pack and adoption paths. Individual medians do not necessarily add. All times ms.

| Fixture | Total mesh through adoption | Rust field/extraction | Indexing | Adoption |
| --- | ---: | ---: | ---: | ---: |
| Sphere control | 86.9 | 46.8 | 16.4 | 2.7 |
| Two connected spheres | 157.6 | 104.8 | 13.9 | 1.4 |
| Three connected spheres | 184.7 | 129.3 | 16.4 | 1.7 |
| Two connected tori | 246.3 | 195.1 | 20.6 | 1.7 |

Remaining analytic time includes owner splitting, local-coordinate transforms, copies and bounds. No new duplicate full evaluation was demonstrated. These profiles exclude worker transport, capture/modifier publication, browser rendering and GPU work. Runtime meshing code is unchanged from v8; d8aa only adds the fallback notice. This is stage attribution, not a before/after speedup.

Suzanne uses the actual repaired mesh source, normalized to unit bounding sphere, voxel size longest extent/96, preview step twice that size, small sphere scale .35 and blend .25. It is a mesh-derived volume, not an analytic primitive. `volume-cached.mjs` retains the returned source grid for subsequent jobs, matching normal source reuse. The first job includes conversion; warm jobs explicitly report sourceCached=true. Warm median whole job plus adoption was 990.0 ms, of which extended distance queries took 711.7 ms, Rust sampled extraction 60.9 ms and adoption 1.2 ms. First measured job was 1851.3 ms including 649.3 ms source conversion; module startup was excluded. These are small host-timing samples, not cold-tail guarantees.

`volume.jsonl` is an uncached-source control, not representative warm interaction: it rebuilds the volume each job. Do not use its conversion cost to claim production redundantly rebuilds source volumes. `volume-cached-repeat.jsonl` records a separate confirmation run: six warm samples had medians 860.7 ms total, 655.3 ms extended queries, 48.3 ms extraction and 1.5 ms adoption. Timings vary with host/JIT state. Cached and uncached native source builds are not asserted byte-identical by this timing study; no candidate geometry change is proposed.

## Scheduling, publication and lifetime

`scheduling.mjs` uses the actual queue, progressive coordinator, modifiers and display snapshots with a Node worker_threads adapter and real analytic Wasm. Two rounds of 24 nominal 16 ms edits to a connected sphere pair completed input in 413.8/398.5 ms. Three/four jobs completed including release; one/two increasing publication changes were observed at input ticks. This does not count actual rendered frames. Release convergence took 585.0/697.8 ms including the exact settled-quality job. Maximum update-call cost was 2.36/.74 ms, pending captures never exceeded two. Final geometry hashes matched between rounds. Accounted retained display storage was 2,148,840 bytes and zero after disposal, not total JS/Wasm/RSS peak.

Independent scheduler audit also exercised a deterministic longer sustained-input fixture: 23 publications, 25 dispatches, one worker, at most two captures and exact final convergence. Failure recovery, split/rejoin and return-to-active-input checks passed (3/3). Relevant source: progressive-sdf update coalescing and publish-before-next-start; sdf-worker-queue fair replacement; sdf matching-group reuse. No queue edit was made.

## Validation boundaries

Focused progressive/worker regressions passed 46/46 (`focused.log`, 3.15 seconds). No runtime changes, so the d8aa checkpoint's 587 Node tests, 30 Rust tests, production/standalone build, type checking, native test, fmt and Clippy remain the applicable aggregate results; they were not rerun or relabeled as new results. Existing exact export, command barriers, undo and Drop to Floor behavior are unchanged. No new cache, allocation policy, quality setting or geometry format was introduced.

Browser input-to-visible latency, WebGL frames and iGPU behavior remain unmeasured here. The known unsupported graphics/sandbox route was not retried or weakened. Smooth camera feedback does not identify worker mode. No push, merge, deployment or private-preview update occurred.

Independent review verified the analytic and confirmation medians, cached-source handling and scoped conclusions. It caught a summary taken before the first volume run finished; the final six-sample medians above replace that preliminary summary. No methodological blocker remains after correction.
