# Cast Iron Core: lifecycle gap pass

Branch: a working branch. Local only; no publication.

Two parallel read-only/reproducer audits covered render/context lifecycle and
geometry-command/export consistency, with one integration lead and a separate
final reviewer. Existing worker/serialization audits and rejected performance
experiments were not repeated. No dependencies, sampling, format, interface,
geometry or platform migration changes.

## Risk-ranked gaps

1. **Confirmed, fixed: idle context restoration does not request a redraw.**
   Three's installed `WebGLRenderer` restores renderer state, but does not render
   or request an animation frame. Esper's demand loop is idle after activity
   settles, and its input event list did not include context restoration. A
   restoration notification therefore left zero pending frames until another
   input or worker event happened to invalidate the view.
2. **Confirmed, retained for the next bounded fix: unrelated SDF failure blocks
   a geometry command on a valid ordinary mesh.** `withCurrent` receives targets,
   but uses them only to include hidden SDF sources; it still waits on the global
   scene evaluator. A valid cube at y=4 with an independent SDF at x=100 cannot
   execute its action if that SDF request fails. This is an availability failure,
   not demonstrated geometry corruption. A safe fix must distinguish independent
   ordinary targets from linked SDF instances and modifier dependencies. Do not
   bypass the current-geometry barrier indiscriminately.
3. **Browser/device gap:** actual restored GTAO targets, stencil outlines,
   MatCap textures and analysis shaders. Source/mocked scheduling tests cannot
   establish successful GPU recovery. No browser/security bypass was attempted.
4. **Unconfirmed:** zero-width viewport resize can pass zero aspect/target sizes;
   normal-layout reachability was not demonstrated. Verify with a supported
   resize/minimize/restore browser test before changing layout or sizing semantics.

The bounded command/export audit found no additional demonstrated cancellation or
history corruption. Existing busy guards prevent ordinary UI mutations while
export/slice waits. This is not exhaustive proof of every UI event ordering.

## Retained implementation

`createRenderLoop` accepts an optional context event source; main supplies the
renderer canvas. A restoration event calls the existing coalescing invalidator.
Three's own listener was registered during renderer construction, before this
listener. Disposal removes the listener and cancels the pending frame.

No new scene construction, recovery writes, history entries, geometry copies,
context creation probes or automatic main/reload retries. Existing no-argument
and injected-scheduler callers preserve their behavior. This does not introduce
loss-state UI or claim to repair later startup failures.

## Evidence

Three new regression tests failed on the baseline (6 existing passed, 3 new
failed), then all 9 focused tests passed after the change:

- An idle restored viewport requests one frame; duplicate notifications coalesce.
- Restoration during a frame requests exactly one follow-up, then returns idle.
- Across 200 create/dispose cycles, listener count returns to zero, queued frames
  are cancelled and post-disposal restoration does nothing.

This accounts for listener/queue ownership, not measured heap or GPU memory.
The added runtime cost is one event listener per render-loop lifetime, with no
extra per-frame work or buffers. No performance improvement claim.

Independent review reran all 9 tests and found no blocker. Read-only render audit
also passed 22 existing render/display/analysis tests. Reproducers and red/green
logs are retained at `/workspace/esper-lifecycle-evidence-2026-10-26`.
Final aggregate validation: **524 Node tests and 30 Rust tests passed**; production
and standalone builds, TypeScript checks, native CPU volume tests, Rust formatting
and Clippy with warnings denied passed. No browser test was run.
The command reproducer is deliberately a diagnostic, not a test pretending that
the outstanding dependency issue is fixed.

## Next bounded step

Scope the ordinary-geometry command dependency barrier with tests for unrelated
failed/pending SDFs, linked instances, helpers/descendants, cancellation, deletion
and reload. Keep genuine SDF dependencies waiting for exact current geometry and
preserve the user's validated Drop to Floor behavior. Actual context recovery
remains a separate supported-browser validation task, not another mock-only fix.

Private v7, production, main, development, a pull request and all rollback checkpoints remain
unchanged. No push or deployment in this pass.
