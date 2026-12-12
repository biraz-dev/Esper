# Morning review: consolidated local hardening

Published rollback remains private v7:
an earlier commit.
Reviewed accumulated runtime checkpoint:
an earlier commit.
Branch: a working branch.
This final acceptance adds tests/documentation only; no further runtime change.

## Exact fixes

- After WebGL restoration, an idle viewport requests one coalesced redraw.
  The render loop removes the restoration listener on disposal. It does not
  recreate the scene or claim to repair unsupported graphics environments.
- Proven-independent ordinary geometry commands no longer wait on unrelated
  SDF failure/pending work. Drop to Floor declares its visible branch inputs.
  Current definitions/modifiers, cancellation, lifetime/identity/revision checks
  and selection/workplane guards remain in force. SDF/uncertain dependencies
  retain the full barrier; hidden/helper descendants remain conservative.

## Final acceptance

- **39 focused tests passed**: the accumulated command and render-loop tests,
  plus new source-kind conversion, newly attached SDF descendant, instance-source
  reordering, same-ID source replacement and actual undo/redo restoration cases.
  Each adversarial change prevented the pending command's action.
- **1 separate published-baseline comparison passed**: the published `f76` versus
  current coordinator produced byte-identical `.esper` text and binary STL for
  one settled ordinary Drop to Floor fixture. Relevant geometry, modifiers,
  serialization/export dependencies and package inputs were verified unchanged
  from `f76`. This is not universal export parity or browser-download validation.
- Independent read-only review found no new defect in the combined runtime diff
  and reviewed the five added tests. No runtime fix was needed in acceptance.
- The prior **549 Node / 30 Rust**, production/standalone build, TypeScript,
  native volume, formatting and Clippy checks at an earlier commit still apply to the
  unchanged runtime. They were **not rerun** in this acceptance pass. New focused
  tests were run as listed above; no inflated aggregate count is claimed.

Existing stress evidence covers 200 command attempts/20 resets (171 successful
mutations, 29 deliberate cancellations), bounded captured inputs and all mock
requests settled after disposal. Render-loop coverage accounts for zero retained
listeners/queued frames after 200 lifetimes. Neither measures actual GPU memory
or whole-process memory plateaus.

Logs and the one-off baseline comparison are saved at
`/workspace/esper-overnight-acceptance-2026-10-26`. The Git-history-dependent
baseline comparison stays outside the normal test suite so shallow CI checkouts
do not gain a hidden history prerequisite.

## Limits and next decision

No claim of faster meshing, smoother SDF dragging, changed surface quality or
native-platform performance. No sampling, geometry, save-format or renderer
architecture change. Actual WebGL resource restoration, device interaction and
browser downloads still need supported-device validation; no security workaround
or sharing of private source was used.

The checkpoint is ready for local review. A later private-preview update requires
separate publication authorization; none was performed. The previous context-only
checkpoint an earlier commit, accumulated runtime an earlier commit
and published v7 remain preserved. Main, development, a pull request and both public/private
hosted builds are unchanged.
