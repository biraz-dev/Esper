# Cast Iron Core: project and state boundaries

Base: published private v5, b80aca89f06160232594d7ece7e666c6117760fc. Local branch: a working branch No deployment, dependency, sampling, renderer, UI feature or scale/cylinder control changes.

## Demonstrated failures and fixes

1. **Save could silently change invalid indices.** Original floating indices NaN, Infinity, 0.5 and 4294967296 were converted to Uint32 zero before validation. Save now rejects invalid original values/layouts before conversion. Valid integer buffers retain the same serialization. This is defensive input hardening; the audit did not establish a normal UI producer of these malformed buffers.
2. **Save could produce a file Open rejects.** An infinite material-group count serialized as null and then failed Open. Both directions now use the same group constraints. Decode validates groups before constructing geometry, avoiding an untracked allocation on group rejection. Existing version-based immutable geometry-cache contract remains unchanged.
3. **Browser recovery could become permanently stuck after an open failure.** Blocked or synchronously throwing opens retained a rejected connection promise; a late successful blocked request could leak a database handle. A stale closed connection's versionchange could clear the new connection, and closing a failing promise could produce an unhandled rejection. Failed promises now clear only their own slot, late failed opens close, versionchange uses connection identity, and close handles rejection. Deterministic storage doubles reproduce blocked retry failure, synchronous retry failure, stale-event timeout, and exercise handled close. These are lifecycle tests, not proof of real-browser persistence/durability.
4. **Changed volume source could be missing from undo history.** The scene key treated every SDF geometry as derived, including authoritative sdf-volume input. Loading another project revision with the same object identity/settings but a different source mesh then produced no undo entry. A shared production sceneHistoryKey now includes volume source identity. Valid project roundtrip tests demonstrate source replacement undo/redo; regenerated analytic SDF seeds and cylinder buffers remain no-ops.

## Coverage and review

Three scoped read-only auditors covered project encoding, state/command transitions, and volume/deformer boundaries; implementation was assigned non-overlapping source sections/files. Integration owned IndexedDB recovery. An independent reviewer found no blockers and passed 27 targeted project/recovery/history tests. Integration's combined focused suite passed 39 tests including project session behavior.

Volume/deformer audit found no additional demonstrated high-risk defect: 13 numerical assertions covered nonfinite/extreme settings, complete lattice collapse and singular/nonfinite frames. Existing required-kind/finite payload checks prevented the suspected malformed-lattice project path. No speculative fix was added. Existing command/floor/project audit passed 75 tests.

## Cost and preservation

Run `node scripts/measure-project-validation.mjs`. It alternates baseline b80 and candidate full encodeProject calls, five warmups plus 25 measured samples, with identical valid indexed sphere inputs. Cold means attribute versions invalidate both encoding caches; cached means existing geometry encoding is reused. Every comparison asserts byte-identical output.

| Vertices / indices | Mode | Baseline median ms | Candidate median ms |
| --- | --- | --- | --- |
| 561 / 2,880 | Cold | 1.056 | 1.066 |
| 561 / 2,880 | Cached | 0.0425 | 0.0427 |
| 8,385 / 48,384 | Cold | 18.353 | 17.798 |
| 8,385 / 48,384 | Cached | 1.166 | 1.089 |

These Node CPU results show no material regression in these fixtures, not a speedup or a bound for maximum-size projects. Validation uses a scan of original indices instead of the prior converted-index scan; group validation temporarily allocates at most the existing 1,024-group limit per geometry. No new persistent cache or geometry copies. Volume undo correctly retains prior source buffers when an edit is recorded, under the existing history memory budget; this necessary retention must not be described as zero memory cost. Recovery stores one active connection promise; rejected late connections are closed.

## Remaining limits

No browser/iGPU/WebGL validation or security bypass. Actual IndexedDB multi-tab behavior and storage quota/durability need supported browser coverage. Geometry cache validity still depends on callers marking changed attributes with needsUpdate/version, as before. This pass does not claim to improve SDF interactive latency or crisp edges. Next bounded priority is real-browser save/reopen/recovery and volume-source undo acceptance when supported, rather than another speculative core rewrite. Private v5 and public production remain untouched.

Final validation: 507 Node tests and 30 Rust tests passed (Node aggregate 129.20 s); production Wasm/TypeScript/Vite/standalone build, native NanoVDB checks, Rust fmt, Clippy with warnings denied, and diff whitespace checks passed. The recovery close regression was tightened to use blocked rather than error after the aggregate started; its final four-test suite passed separately, and the isolated baseline fails on the now-demonstrated unhandled rejection. Runtime code did not change after aggregate launch. Browser checks were not run.

## Combined acceptance on d2f87b5

A test-only follow-up runs 20 save→open→edit→undo→redo→save cycles using the production scene capture/restore, history key, history manager, serializer and recovery manager. The IndexedDB transport is a controlled double, not a browser. Each cycle changes an authoritative volume source, verifies undo/redo source identity and saved values, rejects malformed JSON/version/groups before mutation, and exercises blocked/failed open, retry, failed quota write, preserved last committed recovery and successful subsequent write. All successful database connections are closed; blocked requests receive late success explicitly. Finally the scene is reset and history cleared.

| Gate | Measured result |
| --- | --- |
| Combined cycles | 20 completed |
| Invalid files | 60 rejected; valid scene bytes, history key and undo/redo readiness preserved |
| Recovery | 40 open attempts: 10 blocked + 10 failed; 30 successful connections including 10 late successes closed |
| History budget | Peak accounted undo memory 52,276 bytes ≤ configured 52,428.8 bytes |
| Reset | Accounted history memory zero; undo and redo unavailable |
| Valid serialization | Repeated same-state saves byte-identical; decoded/reencoded document values deeply equal |

Initial raw-byte roundtrip comparison found JSON property-order differences, not lost or changed values; no runtime change is warranted. History figures are the existing accounting model, not measured process/GPU memory. Test geometry is intentionally retained by its harness until final cleanup; this is not a garbage-collection plateau experiment. Current-scene memory is excluded from undo accounting by design.

No new production defect was demonstrated. Only acceptance tests and this documentation changed after d2f87b5; prior runtime build/native/fmt/clippy validation remains applicable.

### Prioritized remaining risks

1. **Browser storage acceptance gap:** actual IndexedDB blocked/late events, multi-tab version changes, quota failure and persistence across reload remain untested here. Mocked lifecycle success does not prove browser durability. Next useful validation is the same save/recovery sequence in a supported browser.
2. **Large-project cost not bounded by these fixtures:** serialization creates base64/JSON intermediates before enforcing the final file-size limit. The existing limit and correctness tests are not a measured worst-case heap guarantee. A bounded large-source save/load peak-memory study is more useful than another generic audit; no new leak or limit violation is claimed.
3. **Geometry mutation contract:** cached serialization assumes immutable source buffers or needsUpdate/version changes. Direct unmarked mutations remain outside that contract; no failing production caller was found in this pass.
4. **Device responsiveness remains open:** the previous result-validator benchmark adds roughly 9 ms at 600k vertices on this CPU; browser/iGPU end-to-end latency and rendering were not validated. These state fixes do not address that cost or promise smooth interaction.

Private v5 remains unchanged; no push, merge or deployment.

Combined final verification: 40 focused project/session/recovery/history tests passed; independent acceptance review passed with no blockers; diff whitespace check clean. Runtime is unchanged from d2f87b5, whose aggregate 507 Node / 30 Rust tests and build/native/fmt/clippy checks passed. The aggregate was not unnecessarily repeated for this test/documentation-only follow-up.
