# Analytic fallback notification

Branch: a working branch.

## Correction

Previously, a worker-startup failure could put analytic SDF jobs on the synchronous compatibility path without displaying the existing volume fallback warning. This change uses the same notification callback/status channel for all SDF fallback jobs, once per runner lifetime.

Exact wording:

> Background workers are unavailable. CPU geometry processing may pause the interface in this viewer.

The message is emitted only after worker startup is classified unavailable and a still-current fallback job is about to run. An added current-job check fences obsolete/disposed work before reporting; the existing check after the one-time yield fences cancellation before CPU execution. Ready-worker crashes remain ordinary failures followed by worker replacement, not fallback announcements. Existing behavior retains fallback for that runner after a startup-unavailability decision; no retry architecture was changed.

No panel, telemetry, storage, data collection, quality, geometry, export, command or scheduling architecture changes. The first analytic fallback now takes the same additional one-time timer yield previously used by volume fallback. This gives the browser an opportunity to present the status, not a guarantee that it paints before CPU work. Later fallback jobs do not add that yield or repeat the notice.

## Normal path and limits

Successful worker execution returns before the compatibility callback. The changed code is wholly inside that callback; normal jobs add no checks, reports, buffer operations, CPU initialization or timer yield. This is source-path verification, not a timing speedup claim. Focused successful-worker and actual queue replacement tests verify that no false notice is emitted.

The app's existing status text can be replaced by later messages; this patch does not introduce persistent alerts. It does not establish that the owner's device uses fallback, nor solve synchronous meshing stalls. Browser visibility and device interactivity remain unverified under the existing graphics restrictions.

## Regressions and review

Five added cases: analytic failure/retry plus mixed analytic/volume work reports the exact notice only once; successful jobs remain silent; cancellation and disposal before fallback produce neither notice nor CPU work; a ready worker crash followed by successful replacement emits no fallback notice. Existing volume notification, protocol, retry and disposal regressions remain intact.

Focused tests: 19/19 passed, independently rerun by the reviewer. Review found no blockers and confirmed the successful-worker path gains no executed operations. Final aggregate results are recorded below and in `/workspace/esper-fallback-notice-evidence-2026-10-26/`.

Private v8 remains unchanged. No push, merge or deployment.

Final checks passed on the retained code: 587 Node tests, 30 Rust tests, production and standalone builds, TypeScript, native volume tests, Rust formatting and Clippy. No browser test or device performance claim. No additional benchmark was needed for an unchanged successful execution path; its structural and focused-test verification is described above.
