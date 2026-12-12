# Independent geometry command readiness

Base: local context-restoration checkpoint
an earlier commit, on published private v7
an earlier commit.
Branch: a working branch. Local only.

## Demonstrated problem and retained scope

A selected ordinary cube with current valid geometry could not run a geometry
command if an unrelated SDF failed. The old `withCurrent` barrier accepted target
objects, but used them only to include hidden SDF sources and then awaited global
SDF readiness. The retained prior reproducer has the cube at y=4 and the unrelated
SDF at x=100: the unrelated failure rejects the command before any action runs.

The new path applies only to a nonempty explicit set of live targets whose full
descendant closure is known to evaluate synchronously: ordinary sphere, cube,
cylinder, Suzanne, imported/baked mesh, locator, or instances resolving through
valid chains to those kinds. A locator group is independent only when its entire
branch qualifies. Ordinary modifier evaluation uses current source buffers and
modifier parameters/frames; it does not need completed geometry of other objects
merely sharing a modifier.

Any SDF dependency, unknown kind, explicit modifier helper, unresolved/cyclic
instance or unspecified target scope retains the existing full barrier. Invalid
target identities and pre-aborted/disposed commands reject before action. This
does not make separately valid SDF components independently publishable, and does
not clear or suppress the unrelated failure from the evaluator.

## Safety and call-site changes

Both paths refresh evaluator state before checking readiness. This matters when
an instance was previously SDF-backed: cached managed membership must change
before the live modifier evaluator can replace its old shared geometry.

The ordinary path yields only a microtask, preserving cancellation and context
checks without waiting for SDF work. Lifetime, epoch, scene revision and captured
definition checks still run before action. Main also checks selection and
workplane identity and then refreshes live modifiers before measuring/mutating.
Changes during that boundary abort rather than using stale geometry. Later SDF
completion must not overwrite the ordinary command's transform.

Drop to Floor previously explicitly requested an unspecified/global scope (`[]`).
It now declares the selected branch's visible measured objects (or all visible
branches if nothing is selected), using the same visibility predicate as floor
measurement. Hidden sources are not newly forced to mesh by that declaration.
Actual branch movement and floor measurement remain unchanged.

Conservative limitation: `withCurrent` expands descendants again. Hidden SDF
descendants or modifier-helper descendants can therefore still force a global
wait even if Floor would not measure them. No unsafe relaxation was introduced
to eliminate that remaining availability limitation.

Export implementation is unchanged. A regression verifies that a refreshed
ordinary instance chain exports its current radial-modified geometry, and the
aggregate suite retains existing SDF export/cut tests. This is not browser
download validation or proof of every command UI sequence.

## Regression evidence

25 added tests plus the existing progressive tests passed independently (52 total):

- Ordinary targets finish despite unrelated pending/failed SDFs; the evaluator
  continues reporting the unrelated failure.
- Related SDF instances wait, fail without acting, and succeed only after explicit
  retry/completion. SDF descendants, helpers, unknown kinds, missing/cyclic links
  and unspecified scope retain waiting.
- Ordinary instance chains, source radial modifiers and locator groups refresh
  correctly, including SDF→ordinary relinking and STL triangle counts.
- Abort, disposal, reset, deletion, same-ID replacement, transform/modifier edits
  and relinking during the command boundary prevent action.
- Tests execute the actual private main adapter and Floor handler through test
  injection: changed selection/workplane blocks action; Floor declares `[cube]`,
  grounds it and commits once while the unrelated SDF is pending. Later SDF
  completion leaves the grounded transform unchanged.
- 200 floor-command attempts across 20 resets: 171 successful mutations and 29
  intentional cancellations. At most two captured inputs; every mock worker
  request settled and pending input count returned to zero after disposal.

This accounts for request lifetimes, not heap/RSS or GPU memory. The new dependency
walk retains only transient sets for the command; no new geometry buffers, worker
pool, persistent cache or per-frame work was added. No throughput/smoothness claim.

Independent read-only design and code reviews found no unsafe bypass. Actual
browser events, GPU rendering, downloads and device interaction remain unverified;
no browser/security workaround was used.

Final aggregate validation: **549 Node tests and 30 Rust tests passed**, along
with production/standalone builds, TypeScript checks, native CPU volume tests,
Rust formatting and Clippy with warnings denied. No separate JS lint script is
defined. Logs are retained at
`/workspace/esper-command-readiness-evidence-2026-10-26`.

## Remaining work

The highest-value validation is a supported-device check of Floor/alignment/cage
creation after ordinary and SDF edits, plus the retained context-restoration fix.
Further isolation of valid SDF groups or hidden/helper-only dependencies would
need a separate scoped readiness design; it is not silently included here.

No push, merge, deployment, dependencies, UI redesign, sampling/geometry changes,
scale/cylinder work or incorporation of performance experiments. Private v7 and
all previous checkpoints remain available unchanged.
