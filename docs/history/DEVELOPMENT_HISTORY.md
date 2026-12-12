# Development history and decision trail

This is an ordered project history, not a conversation dump. Dates reflect the development sessions recorded in reports. Accepted checkpoints, superseded designs, negative results and hypotheses are distinguished explicitly. The branch index records exact SHAs and archive locations; no archive is implicitly approved for merging.

## October 25: stabilize the established application

1. The source handoff settled on development an earlier commit; main remained separate. Initial hardening retained worker reuse, recovery and quality feedback, integrated at an earlier commit. See [stabilization](stabilization-2026-10-25.md) and [handoff](stabilization-handoff-2026-10-25.md). This became private preview v1, not a main merge.
2. User testing showed transient tearing while moving a sphere through Suzanne, and rough cylinder rims. Source reproduction identified mixed scene revisions and old local meshes carried by new transforms. The an earlier commit checkpoint repaired atomic publication but did not alone solve moving-old-mesh presentation. A compensation prototype was rejected after linked-instance/modifier drift; it remains archived, not accepted.
3. The deliberate display-snapshot boundary at an earlier commit separated completed displayed geometry from authoritative modifier/instance inputs. Private v2 preserved coherence. See [display snapshots](display-snapshots-2026-10-25.md). User feedback found tearing improved but movement froze and popped, so coherence alone did not meet responsiveness acceptance.
4. Progressive captured revisions addressed publication starvation during sustained input. The intermediate `c2fe8d` design duplicated live/captured modifier work and failed performance acceptance. Shared evaluation at an earlier commit removed that duplicate work and introduced current-geometry command barriers. See [progressive revisions](progressive-revisions-2026-10-25.md) and [shared evaluation](shared-evaluation-2026-10-25.md). Private v3 improved feedback but remained stepped. Drop to Floor had positive user feedback in their scenario, not universal validation.

## October 25–26: reliability and state boundaries

5. Private v4 () hardened lifecycle and recovery. Private v5 () added worker/result-boundary safeguards and bounded stress acceptance. See [reliability](reliability-hardening-2026-10-25.md) and [core boundaries](core-boundaries-2026-10-25.md). These passes protected cancellation, malformed results and request settlement rather than expanding features.
6. State/serialization work covered save/open/undo cycles, changed volume sources, rejection preserving valid scenes, ownership and memory limits. Private v6 () accumulated these changes. See [state boundaries](state-boundaries-2026-10-25.md), [serialization](serialization-memory-2026-10-26.md) and [save budgets](save-budget-2026-10-26.md). Accounted buffers, sampled RSS and actual peaks are not interchangeable.
7. Missing-WebGL startup handling became private v7 (). The cloud renderer was disabled; this was not evidence of a modeling regression. See [startup failure](startup-failure-2026-10-26.md). Subsequent local work addressed context restoration and dependency-aware geometry command readiness so unrelated failed SDFs do not block independent valid commands. See [lifecycle](lifecycle-audit-2026-10-26.md), [command readiness](command-readiness-2026-10-26.md) and [combined acceptance](overnight-acceptance-2026-10-26.md).

## October 26: accepted interaction gains

8. Isolated analytic translation () avoids unnecessary work only under strict guards; it is not a general blend shortcut. An empty-cell work reduction () was also retained. These accumulated with recovery/readiness changes in private v8. See [translation](isolated-translation-2026-10-26.md) and [connected work](connected-work-audit-2026-10-26.md). Other scratch indexing/orientation attempts were not retained; do not confuse them with this accepted empty-cell change.
9. A one-time analytic fallback notice () prevents silent worker fallback from masquerading as normal performance. This does not establish that the user's device was falling back.
10. Rust release optimization level 3, LTO unchanged, became accepted private v9 (). [Compiler evidence](compiler-profile-2026-10-26.md) records output parity, binary/startup/memory considerations and server measurements. User feedback described markedly improved primitives, excellent camera motion and continued Suzanne slowness. No camera change is indicated by that feedback.

## Earlier architecture and query experiments: not release authority

- Rejected presentation compensation: linked-instance/modifier drift; superseded by explicit snapshots. an earlier commit.
- Rejected blanket edge-root refinement: cost/topology concerns; does not solve unsampled thin features. an earlier commit; report.
- Diagnostic responsiveness/quality alternatives; do not adopt coarse previews that erase thin features. an earlier commit; report.
- Stage attribution and initial bounded source-reuse probes. an earlier commit; report.
- Band/source-distance investigation. The wider source band changed sampled signs and was rejected; the separate localized-shell probe kept all 31 pose hashes identical (17 accelerated, ~23.5% median) and was preserved as a viable exact-output candidate, not rejected. (Corrected 2026-10-27: an earlier summary here said the study authorized no change at all.) an earlier commit; report.
- Localized extraction feasibility investigation, not a retained incremental mesher. an earlier commit; report.
- Architecture proposal with geometry, memory, latency and early-stop gates; goals are not achieved benchmarks. an earlier commit; report.
- Source construction was small compared with distance queries; construction-only reuse did not justify further complexity. an earlier commit; report.
- Stable-coordinate distance reuse failed adoption gates; not an accepted grid redesign. an earlier commit; report.
- Redundant indexing-copy ownership/performance investigation was not retained. an earlier commit; report.
- Rust native/Wasm and platform options; no desktop migration approved. an earlier commit; report.
- Native C++ versus Wasm query comparison; kernel/server results do not establish end-to-end device or IPC performance. an earlier commit; report.

## October 26–27: query optimization and measurement limits

- Query-bound reuse had matching sampled outputs and promising medians, but failed cold/tail acceptance. Rejected for release; known-good v9 was explicitly restored as the next starting point. an earlier commit; report.
- Parallel read-only audits and deterministic counters separated nearest-distance work from sign classification. Extended Suzanne queries preserve grid sign and perform roughly 13.39 million triangle evaluations at the first pose. an earlier commit; report.
- Diagnostic seeded searches matched observed distance bits and reduced triangle work; original v9 remained authoritative. No general correctness proof or timing gain was established. an earlier commit; report.
- Corrected the tie gate: source-triangle winner IDs are unobservable, so ID equality is not a product requirement. The signed Float32/error contract remains. A general numerical pruning certificate was not established; exact vertex/duplicate domains had no matches in the captured corpus. an earlier commit; report.
- Edge precomputation preserved tested samples, source grids and geometry, but added 48 bytes/triangle. The renewed identical-v9 gate stopped at 56/96 jobs and no runtime improvement was retained. an earlier commit; report.

The earlier swarm report preserves the complete 96-job A/A pilot and recovered trace. A separate trace did not reproduce the large spike and therefore did not identify its cause. Later partial A/A data also varied substantially. Keep all outliers; do not infer a mechanism or claim device smoothness from these server runs.

## October 27–28: independent review and an exact candidate (pending acceptance)

- An independent review re-checked the handoff's evidence. It found query-bound reuse exact by construction, rejected earlier only by tail gates that identical binaries also failed. It also found the localized-shell record error corrected above, phantom carving by smooth subtraction or intersection near Suzanne's internal shells, and missing Three.js and Rust standard library notices.
- Candidate branch a working branch, not accepted runtime, adds query-bound reuse, written-out sampling transforms, certified far-field and interior caps, leaf-local trilinear reads, and certified skipping of empty sampling blocks. Output bytes match v9 in tests. In paired Node runs, Suzanne with a Suzanne-sized sphere went from 1358 to 316 ms median CPU per job (wall 1356 → 264 ms). A radius sweep found that spheres of radius 0.1 or smaller next to Suzanne are refused at the default memory allowance. [report](far-field-caps-2026-10-28.md).

## Research and contributor respect

These are leads and comparators, not adopted dependencies or validated speedups:

- [CGAL AABB tree](https://doc.cgal.org/latest/AABB_tree/index.html): nearest queries/hints as algorithmic references. Its licensing is not permission to copy restricted implementation into this project.
- [mesh_to_sdf](https://github.com/Azkellas/mesh_to_sdf): alternative distance/sign acceleration; native parallel claims are not browser measurements.
- [Angle-weighted pseudonormal paper](https://orbit.dtu.dk/en/publications/signed-distance-computation-using-the-angle-weighted-pseudonormal/): sign prerequisites require validation; do not assume Suzanne qualifies. [libigl](https://github.com/libigl/libigl) is another reference, not imported code.
- [FCPW](https://github.com/rohan-sawhney/fcpw), [Mantis](https://github.com/Janos95/mantis), and [Lipschitz pruning](https://wbrbr.org/publications/LipschitzPruning/): possible future query/pruning research with platform, numerical and license checks required.
- [FieldForge](https://github.com/AonoZan/FieldForge), [Claydash rendering notes](https://github.com/antoineMoPa/claydash/blob/main/docs/rendering-performance.md), [libfive](https://github.com/libfive/libfive), and [Fidget](https://github.com/mkeeter/fidget): scheduling/meshing comparators. No native performance claim transfers automatically to Wasm; inspect version-specific JIT, licensing and browser support.
- [Womp FAQ](https://womp.com/faq), [SDF Modeler](https://sascha-rode.itch.io/sdf-modeler), and [Xiamo creator post](https://discourse.threejs.org/t/xiamo-sdf-modeling-editor-with-threejs/60253): workflow inspiration. Cloud streaming, export meshing and a separate raytracing mode do not prove the default viewport architecture or CPU/iGPU feasibility. Xiamo is not treated as open-source code.

“Absorb but respect”: preserve attribution and exact-version license obligations; no blanket permission to copy comes from a public demo. Licensing differs across these projects. Research is not approval to install, integrate or publish a dependency.

See [current and future recommendations](../CURRENT_AND_FUTURE.md) for hypotheses and review questions, explicitly separate from approved implementation scope.
