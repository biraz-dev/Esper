# Shared captured evaluation and exact geometry commands

Local branch: a working branch.
No publishing, preview update, main/development merge or security changes.

## Runtime boundary

SDF owners and their linked instances now borrow the captured graph's completed post-modifier Evaluation. The live evaluator adopts its geometry through an explicit lease and maps dependency frames and array-cost owners back to model identities. It retains immutable source geometry separately. Ordinary meshes continue through their existing evaluator. In-flight motion changes definitions and queues the latest input, without evaluating a second SDF-dependent modifier graph on every input. A publication updates both the shared geometry record and the coherent display snapshot. Same-buffer publications refresh metadata using the evaluation key.

This eliminates duplicate current modifier output, not the necessary previous display retained while a replacement computes. Source pins, current output, previous displayed output, and temporary replacement overlap have distinct owners; leases release on replacement/disposal. No per-frame full geometry cloning was introduced. Input/worker bounds and monotonic publication are unchanged.

## Commands

The current-geometry barrier captures an epoch, definition revision and key; requests settled quality; awaits completion; checks cancellation, identity and definitions again; then invokes a synchronous action. No history entry starts while waiting. Ordinary changes, including an A→B→A round trip, invalidate a pending action. Epoch changes fence undo/reload/deletion; Escape aborts only the waiting action. Failures do not apply it, and a fresh explicit retry is supported.

The UI wrapper also validates selected identities and workplane, reports waiting/cancellation, and uses busy ownership so completion cannot unlock a newer operation. Drop to Floor, alignment, modifier/cage fitting and Center Pivot use this barrier. Line Cut waits before beginning and validates the captured revision again at commit. Ordinary pivot manipulation remains definition-only. Picking, snapping, outlines, framing, AO and analysis continue using displayed snapshots.

Explicit hidden roots used by alignment/cage fitting request hidden source evaluation through the existing independent hidden-source path. This does not reveal hidden operands or add them to the visible Boolean union. Drop to Floor requests only visible geometry, alignment/center-pivot request selected roots, and cage fitting includes relevant descendants.

Export and slicing retain their independent exact-definition remeshing paths. Export is not routed through a new whole-scene wait: an unrelated failed volume must not block ordinary/selected valid export. Repair/conversion continue reading immutable source geometry. Undo/project capture also remain definition/source based.

## Evidence and limits

Deterministic tests preserve 23 intermediate publications during 60 inputs at 16 ms cadence with 40 ms simulated jobs, one worker, maximum two inputs, exact final convergence and no backtracking. Added coverage includes shared eight-copy buffer identity, unchanged source geometry, repeated pending edits, final disposal, post-drag Drop to Floor/cage bounds, abort/invalidate/delete/identity replacement/edit/failure, retry, edit round trips, hidden edited roots, line-cut revision guards and same-buffer metadata refresh.

The real analytic Rust/Wasm comparison uses the same report script, density, two warmups and seven samples as the rejected duplicate-evaluation candidate. Sequential baseline/candidate processes; Node v24.19.0 on Xeon Platinum 8573C. The harness measures CPU work, not browser input-to-screen latency. Current typed-array totals deduplicate raw/live/display buffers; they exclude source/worker/Wasm/GPU memory and transient replacement overlap.

The eight-copy current output total returns from 23,441,256 bytes to **12,246,312 bytes**, matching baseline. Both baseline and shared candidate dispose 36 observed outputs with zero remaining; the duplicate candidate had 54 outputs. This is the removal of avoidable duplicate current evaluation, not elimination of prior-display memory.

Remaining limitations: existing meshing and a single eight-copy modifier evaluation are still expensive; no 50 ms or real-time claim. Whole captured-scene publication remains a barrier. Exact commands can wait for the scene's pending evaluation, and worker failure cancels the command rather than measuring stale geometry. Browser/WebGL/iGPU validation remains unrun due the established sandbox limitation; no bypass attempted. Scale controls, adaptive density and crisp-edge work remain deferred.

Final sequential comparison (median milliseconds):

| Fixture | Baseline input / mesh / publication | Shared input / mesh / publication |
| --- | --- | --- |
| Two blended spheres | 0.225 / 145.05 / 1.35 | 0.705 / 151.10 / 1.59 |
| Eight-copy radial | 0.322 / 139.17 / 92.15 | 0.285 / 146.71 / 100.19 |

Timing varies across runs: an earlier sequential comparison gave 94.13 vs 94.64 ms for the eight-copy publication stage. The reproducible structural result is one shared output (12,246,312 current bytes), removing the prior 192 ms duplicate-work case; these short samples do not prove zero overhead or a device frame-rate target. Raw final samples/summaries are in `shared-evaluation-measurements.json`.

Review also found a pre-existing marquee/lasso discrepancy: object bounds used the current model pose while the display could show an earlier pose. Object-mode candidates now use displayed bounds/world positions while retaining stable model IDs; component-point candidates remain definition-based. A pending-connected-movement regression covers this query.

Independent read-only review resolved hidden-target evaluation, same-buffer metadata refresh, and buried-guide marquee bounds. Review runs passed 59 progressive/modifier/floor/alignment/pivot tests, then 38 progressive/display tests after the final guide fix. UI integration is source-reviewed; no hands-on browser behavior is claimed. Empty displayed owners retain their visible live operand-cage bounds for selection.

Verification note: one direct Node aggregate invocation omitted the configured Rust PATH, yielding 435 passed and nine test-file launch failures (`spawnSync cargo ENOENT`, with some contained tests never loaded). This was a harness error; the final verification uses the established Cargo/Rustup/WASI environment. No source workaround was applied.

Final verification on retained code:

- Correctly configured `npm test`: **30 Rust + 484 Node passed**, zero failures, cancellations or skips.
- `npm run check` and production `npm run build`: passed (Wasm, TypeScript, Vite and preview packaging).
- Native CPU tests, Rust formatting check, Clippy all-targets with warnings denied, and `git diff --check`: passed.
- Independent review: no remaining blockers. Browser/device interaction remains unrun.
- No deliberately running checks/processes remain after completion.
