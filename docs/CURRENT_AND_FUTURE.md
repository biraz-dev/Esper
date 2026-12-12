# Current and future development recommendations

These are recommendations and hypotheses for review, **not new implementation commitments**. Accepted runtime remains v9. Initial Claude work is read-only review. Product constraints and queued work are in [REVIEW_HANDOFF](history/REVIEW_HANDOFF.md); evidence and exact branches are in the [development history](history/DEVELOPMENT_HISTORY.md).

## Immediate priorities

1. **Protect the demonstrated gains.** Preserve v9's primitive/compiler improvements, excellent user-reported camera behavior, coherent publication, shared evaluation and exact geometry-command barriers. Do not trade these away for a Suzanne-only median.
2. **Establish reliable device-level evidence.** Profile a fixed connected manipulation on a supported browser/device, separating input/scheduling, source construction, distance queries, extraction, adoption and presentation. Record worker mode rather than assuming fallback. Include cold startup and first job, repeated warmed jobs, tails, memory and quality. Serialize comparisons; keep every sample. Server A/A noise currently prevents accepting small CPU gains.
3. **Target imported-mesh nearest-distance work.** Existing counters identify this as substantial work; sign classification is not repeated in the measured extension loop. Use exact samples and complete derived output as the correctness gate, not a smooth-looking screenshot alone.
4. **Keep costs and failure behavior explicit.** Budgets, source/capture lifetimes, cancellation, scene revisions, undo, Drop to Floor, instances, modifiers, export and error outcomes remain acceptance criteria. Cold construction and extra bytes can erase a warm arithmetic gain.

## Research options, not approved integrations

| Option | Potential value | Required challenge before implementation |
| --- | --- | --- |
| R-tree or alternative nearest queries | Different pruning/locality for mesh-derived distances | Compare against current CPU/Wasm with the same sign/grid/inputs. Include build, memory and batching; native/Rayon claims are not browser evidence. |
| Order-preserving arithmetic or layout changes | Reduce repeated computation or improve locality without changing numerical selection | Edge precomputation already passed selected parity checks but has an unproven payoff and +48 bytes/triangle. Do not silently revive it. Packing/layout/SIMD must preserve predicates, precision, ownership and full output, and earn whole-path gains. |
| Certified regional pruning | Skip evaluations known unable to affect the field | A candidate for additive volume operands, certified far-field caps with an exact mesher-stencil recomputation, is on branch a working branch pending acceptance; see [far-field caps](history/far-field-caps-2026-10-28.md). Operators and deformers still need their own bounds. The archived localized-shell probe was an earlier exact-output example. |
| Revision-aware bounded reuse | Reuse unchanged source work or exact values | Source-construction reuse was too small in prior attribution; stable-grid reuse failed earlier gates. Require exact invalidation for geometry, transforms, field/lattice changes, instances and old/new influence support, plus bounded lifetime. |
| Neighbor-triangle hints | Shadow study reduced triangle work in the selected corpus | IDs themselves are unobservable, but hints influence later pruning. General signed-Float32/error equivalence is unresolved. Do not treat matching finite samples as proof or a release recommendation. |

See [annotated research index](RESEARCH_INDEX.md) for sources, inspection limits and license cautions. These options do not authorize new dependencies or replacement of the established engine.

## Longer-term architectural choices

**Interactive display separate from final meshing:** potentially reduce perceived latency while export retains full detail. Both paths must represent the same intended geometry and agree about cuts, deformations, selection, picking, normals and final command results. Avoid an attractive preview concealing missing thin features or an export that changes shape. This is a deliberate design decision, not an optimization patch or shading trick.

**Incremental native Rust/Tauri path:** retaining the web UI while moving selected computation behind a native backend may preserve more established behavior than rewriting the app. Measure serialization/IPC, buffer ownership, cancellation, threading and final adoption, not just native kernels. Existing native Rust and C++ query comparisons are linked in the history; they are server/kernel evidence, not guaranteed desktop UI improvement. No migration or new native dependency was approved.

**Bevy or another native renderer/UI:** potentially offers a different rendering/runtime foundation, but requires much more work to preserve UI, modifiers, commands, scene format, picking and export. Treat it as a larger product/architecture proposal. Do not assume a renderer switch fixes mesh-distance cost.

**Desktop then possible Android:** a user-interest direction, not a release plan. Validate target-device CPU/iGPU, memory, input ergonomics, lifecycle, platform support and distribution before committing. Do not extrapolate desktop/server results to Android. Official starting points for future verification are [Tauri](https://v2.tauri.app/), [Bevy](https://bevy.org/) and [Rust targets](https://doc.rust-lang.org/rustc/platform-support.html); this handoff does not certify their current device suitability.

## Feature queue, kept sequential

- **Queued after current interaction review:** scale-handle sensitivity and accidental sign-crossing protection. Preserve intentional negative numeric scale. Lattice point scaling must allow exact zero for planar flattening; it is not an object-matrix singularity policy.
- **Deferred next quality step:** crisp cylinder rims and hard-surface extraction. Separate silhouette/topology error from shading normals and export/reimport behavior. Global smoothing is not an approved workaround.
- **Ideas only:** control cages, adaptive preview resolution, inspection/shading toggles and related UI refinements. No new implementation commitment; adaptive density previously threatened thin features.
- **Out of scope:** Freeze/Unfreeze transforms and Nudge. Naming changes, brush workflows and broad feature expansion are not part of Cast Iron Core hardening.

## Suggested review agenda and questions

1. Are the observable correctness requirements stated precisely enough? Which invariants can be demonstrated at the signed-Float32 boundary, and which internal differences truly matter?
2. Does the current query corpus represent actual mesh conditioning, query order, deformer/instance use and device behavior? What single missing fixture would most change the decision?
3. Can profiling identify a dominant repeatable cost without confusing instrumented overhead, GC/JIT, host noise and browser presentation?
4. Are budget estimates conservative at meaningful limits? Where do Wasm high-water, temporary buffers, shared display ownership and allocator RSS diverge?
5. Which source-level improvement has the smallest proof and ownership surface, and what explicit early-stop rule prevents another inconclusive experiment chain?
6. If a larger display/native architecture is justified, what minimum vertical slice tests the premise while preserving save format, UI and exact commands?

Return prioritized findings and one bounded recommendation with evidence, costs and uncertainties. Do not import a library, rewrite a subsystem or merge an archived experiment during initial review.

“Absorb but respect”: learn from contributors, preserve provenance and license notices, and verify permission before copying. Publicly visible code or a persuasive demo does not waive contributor wishes.
