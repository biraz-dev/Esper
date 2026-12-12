# Progressive captured revisions — local candidate

Branch: a working branch.
No push, preview update, PR change or production change. Diagnostic an earlier commit and rejected experiments are not ancestors of this branch.

## Behavior

A captured evaluation graph owns each in-flight revision. Ordinary motion replaces only one pending input; it cannot mutate active poses, modifier parameters or dependency membership. All components in that captured revision finish before publication. Publication advances monotonically, even when newer input exists, and pending work then starts. Release requests existing settled quality and converges exactly. Sampling, meshing density and export are unchanged.

Structural membership/source changes, object replacement, explicit cancellation and scene restoration invalidate the epoch. Late results cannot resurrect those objects. Failures retain the previous display; changed input or explicit retry can recover. As before, structural deletion can temporarily retain the surviving portion of an old Boolean until replacement completes.

Captured post-modifier geometry and frames feed the existing display proxies, so picking, outlines and render passes use the same published surface. The live authoritative geometry graph remains distinct. Source buffers are pinned, not copied per frame. Input metadata is copied once per update; at most active plus latest pending input is retained. Existing per-group core caches avoid re-meshing unchanged disconnected groups. Publication waits for the whole captured scene, a deliberate latency tradeoff versus per-component publication.

## Deterministic evidence

`node --test scripts/progressive-sdf.test.mjs`:

- 60 inputs at 16 ms cadence; fake worker service 40 ms: **23 publications before input ended**, 25 total dispatches, one worker, maximum two retained inputs, final revision 61 at exact latest pose. No revision or pose backtracking. These are simulated timing values, not device timings.
- Captured radial modifier and linked-instance poses; split/join completion barrier; explicit cancellation, deletion and identity reuse; failure and retry; A→B→A coalescing; one-time completion UI notification; unchanged-group cache reuse and modifier target cache invalidation.
- 60 completed revisions: 120 tiny fixture outputs, two current outputs (156 bytes), all released on disposal. This checks lifetime, not realistic mesh size.

Independent read-only review found and resolved redundant pending-input retention, historical worker-key accumulation, missing completion notifications, and modifier target cache invalidation. Final reviewed targeted run passed 38 tests; three additional lifetime/cache tests subsequently passed locally.

## CPU and memory comparison

Reproduce after build, sequentially without other benchmarks:

```
node scripts/progressive-sdf-report.mjs --baseline
node scripts/progressive-sdf-report.mjs
```

Node v24.19.0, Xeon Platinum 8573C, actual analytic Rust/Wasm extraction, identical density and fixtures, separate processes, two warmups and seven samples. Baseline uses the unchanged default core/display flow; candidate uses captured coordinator. This harness executes meshing synchronously to isolate its cost; it is not a browser worker/input-to-screen measurement. Publication includes captured completion, live modifier evaluation and display update.

| Median / retained bytes | Two blended spheres, baseline → candidate | Eight-copy radial, baseline → candidate |
| --- | --- | --- |
| Input capture/update | 0.152 → 0.297 ms | 0.267 → 0.553 ms |
| Wasm meshing | 145.13 → 149.37 ms | 149.18 → 150.28 ms |
| Publication + live modifiers | 1.66 → 2.15 ms | **90.52 → 192.13 ms** |
| Maximum observed current raw/live/display typed-array bytes | 1,051,368 → 1,051,368 | **12,246,312 → 23,441,256** |
| Output geometry objects remaining after disposal | 0 → 0 | 0 → 0 |

These byte totals deduplicate current buffers and include authoritative plus displayed geometry. They exclude worker/Wasm heaps, source input buffers, transient old/new overlap, metadata, materials and GPU allocations; they are not total peak memory. No geometry copies occur merely to render a pending frame. The radial cost is real duplicate post-modifier evaluation, not changed meshing resolution.

## Readiness and next decision

The candidate fixes publication starvation in deterministic tests, but **is not recommended for deployment as the completed responsiveness solution**. Heavy post-modifiers roughly double synchronous publication work and current output retention. Even the unchanged analytic mesher exceeds 50 ms on this machine. No claim of buttery interaction, real-time feedback, or iGPU validation is justified.

The smallest next design is safe reuse of a captured post-modifier output by the authoritative graph only when its complete geometry/pose/dependency signature matches the current scene; keep captured and current outputs separate whenever inputs differ. That needs explicit adoption/ownership and invalidation tests, not assignment of old captured geometry under a new pose. Independent review confirms this helps equal-pose/settled cases but will usually miss during continuous dragging. Avoiding live evaluation during drag instead requires an explicit command-consistency boundary; it is not a safe one-line shortcut. Moving modifier work off-thread is a larger alternative. This pass does not silently introduce either extension, adaptive density, scaling changes or crisp-edge changes.

Browser/WebGL/iGPU QA remains unrun because of the previously established sandbox launch limitation; no security settings were weakened. Existing private preview v2 and all rollback checkpoints remain untouched.

## Final checks

- Final `npm test`: 30 Rust and 470 Node tests passed; zero failures, cancellations or skips.
- `npm run check` and final `npm run build`: passed (Wasm, TypeScript, Vite and standalone preview packaging).
- `npm run test:volume:native`: passed.
- `cargo fmt --manifest-path rust/Cargo.toml --check`: passed.
- `cargo clippy --manifest-path rust/Cargo.toml --all-targets -- -D warnings`: passed.
- `git diff --check`: passed. No separate lint script is defined.
- Browser/device validation: unrun, established sandbox limitation. No test/deployment process remains intentionally running.
