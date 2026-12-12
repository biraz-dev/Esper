# Bounded reliability hardening


## Reproduced defects and fixes

1. **Per-group bookkeeping survived completed work and deletion.** Both the SDF worker client and compatibility runner retained version-map entries for every distinct group key until full disposal. Captured scene epochs introduce new key namespaces, so repeated structural edits could grow these maps throughout an editing session. In each layer, 500 completed group requests plus 500 cancelled/deleted keys retained **1,000 entries**. Now completed and cancelled entries are released: the same regression leaves **zero entries before disposal**. A global monotonic request generation prevents an old request from becoming current again when a key is reused. This is bounded bookkeeping evidence, not total process/GPU memory measurement.

2. **Undecodable worker messages could leave geometry waits pending.** Only normal messages and worker errors were handled; `messageerror` in either direction had no recovery path. Injecting a response-decoding event left **zero of two** active/queued promises settled. The queue now treats it as a transport failure, rejects all waiting work and terminates that worker. A fresh request starts a new worker; epoch checks ignore late events from retired/disposed workers. The worker also reports request-decoding failure through the existing fatal-error envelope. A geometry-dependent command now rejects without mutation on that failure, and an explicit retry completes exactly once.

3. **Obsolete completion could influence fallback behavior.** The compatibility runner now checks generation after awaited primary/fallback results. Independent review also found that a cancelled primary's late startup failure could mark a healthy replacement unavailable. Generation validation now precedes that shared availability change. A regression cancels the old request, completes a replacement using the same key, then delivers the old startup error: subsequent work still uses the primary worker (**3 primary calls, 0 fallback calls**). Cancelled late fallback results reject instead of escaping as current output.

The existing distinction remains: startup worker unavailability may use the compatibility fallback; warm geometry/transport failures report an error and permit retry. No automatic repeated meshing or quality reduction was introduced.

## Validation and limits

Initial focused reproduction had three failures: two retained-map counts (1,000 versus zero) and two promises remaining unsettled (zero versus two). Fixes and follow-up regressions pass **58 focused tests** covering the SDF queue/client, progressive publication and geometry-command barrier. Independent review ran the prior 57-test set and then the new stale-startup-error regression separately; no remaining blocker was identified in the bounded diff.

The decoding tests inject browser-style events with controllable workers; they do not establish browser-specific failure frequency. They exercise the actual queue/client/coordinator control flow. Existing CPU tests cover scene revisions, repeated edits/disposal, linked instances/modifiers, Drop to Floor and malformed/degenerate geometry; this pass does not claim a comprehensive engine audit or new input-validation algorithms.

A worker that stalls without emitting a result or error still has no new watchdog in this change. Other subsystems' resource lifetimes were not rewritten. These fixes do not address the known stepped interaction or thin-feature/cylinder quality limitations.

No supported WebGL/iGPU validation was available; the known sandbox failure was not bypassed or needlessly repeated. No hands-on smoothness, device FPS or total-memory claim. Publication requires separate approval; this pass remains local.

## Final aggregate checks

- Final-source `npm test`: **490 Node tests passed, 0 failed; 30 Rust tests passed, 0 failed**. Six focused regressions were added; no skips/cancellations. Final Node aggregate took about166 seconds on this host; that is suite duration, not an interaction benchmark.
- `npm run check`: passed TypeScript checking.
- `npm run build`: passed Wasm preparation, TypeScript, production assets and standalone preview builds. Vite emitted its existing large-chunk advisory; no build errors.
- `npm run test:volume:native`: passed.
- `cargo fmt --manifest-path rust/Cargo.toml --check`: passed.
- `cargo clippy --manifest-path rust/Cargo.toml --all-targets -- -D warnings`: passed.
- `git diff --check`: passed. No separate lint command is defined by the package.

The full test aggregate was repeated after the final review fix so the retained source is checked. Build/native/format/Clippy checks completed after that source edit as well. No processes intentionally remain running. This is a local reviewable checkpoint, not a published or visually device-validated release.
