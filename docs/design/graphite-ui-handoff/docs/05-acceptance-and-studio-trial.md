# Acceptance and studio trial

These are integration requirements, not results already measured. The review environment could not initialize the live WebGL 2 viewport. The handoff's checks cover assets and contracts only.

## Acceptance matrix

| ID | Scenario | Expected |
|---|---|---|
| A01 | Existing user imports their v1/v2 interface config | Keys, marking categories, custom initials, aliases, pins and valid panel positions survive |
| A02 | Fresh profile or explicit Reset Workspace | Correct six menus; left Outliner; right Channels/Inspector; top-right gnomon; centered shelf/dock |
| A03 | 1280×800, 1440×900, 1920×1080 at 100%; 125% and 150% scale | Fields and labels readable; no clipped minus/units; one shelf/dock row; overflow reachable; editor actions reachable |
| A04 | Selection-dependent command in menu/search/dock/palette | Same enabled state, reason, action and undo behavior; one invocation only |
| A05 | Icon-only controls | Accessible names; configured shortcut tooltip; active mark distinct from focus; disabled cannot execute |
| A06 | Enter Focus, change nothing, leave; repeat; enter Pure and restore | Layout widths/scroll/visibility return; no accidental overwrite of snapshot or model undo |
| A07 | Open a palette at each corner; scrub across its boundary | Stays in bounds; no jump; capture continues; no camera motion; no click-through |
| A08 | Type expression; Enter; Undo; scrub; Escape | Existing parser and units retained; one undo per edit; Escape restores gesture start without also closing palette |
| A09 | Invalid numeric input then outside click; switch selected target | Error retained without silent discard; old edit never writes to new target |
| A10 | Open another palette; pin; rehost/dock; close; reopen | Shared values; no duplicate DOM IDs/listeners; focus returns correctly; scene history untouched by layout |
| A11 | Edit palette; Try; return; Cancel; repeat and Apply; reload | Draft cancellation atomic; applied order persists; unknown IDs preserved but unavailable; conflicts explained |
| A12 | Bézier and Polygon draft Finish/Cancel | Consistent explicit contract; no unrelated changes; correct undo |
| A13 | Hide B, isolate A, exit; then Show All | B stays hidden after Exit Isolate; Show All reveals it deliberately |
| A14 | Marking flick at center, edges and corners; click and keyboard navigation | Same gesture direction means same command; clamped display does not shift gesture origin |
| A15 | Add several SDF primitives during composition | Working camera stays stable; explicit Frame still works |
| A16 | Select cutter/instance/modifier in deep hierarchy | Role/target/source legible; visibility not confused with bypass; current evaluation semantics preserved |
| A17 | Open/save/reopen named editable project; New with unsaved work; recovery restore | No silent loss; names meaningful; save/download/recovery statuses truthful |
| A18 | Mouse, trackpad, pen where available; text focus; screen reader/keyboard | Ordinary control path does not require middle button; fields suppress model hotkeys; focus path complete |
| A19 | Pure viewport with controls hidden | Real command-search/restore route works; user can return without clearing browser storage |
| A20 | Scene built before UI integration; current grid-engine branch scene | Same object/Boolean/modifier behavior and save/export results; no engine regression from UI hooks |

Check Frame versus Isolate, Shell versus Hollower, Copy versus Instance, and Boolean icons without relying solely on tooltips. If recognition is poor, adjust artwork/labels while preserving commands.

## Stop condition

The chosen trial increment has no known blocking loss/cancel/selection bug; a representative scene can be created, edited, saved and reopened; the previous layout can always be recovered; affected automated regressions pass; remaining gaps are explicitly listed. Do not describe untested gesture performance as verified.

Tag the version and let it remain stable for two or three days. Fix data loss, crashes, input capture and broken access promptly. Queue visual preference changes until the observation period ends so the artist can learn one consistent instrument.

## Three real making sessions

1. A small sculptural composition: primitives, blend/cut, transform and material.
2. An assembly with a deliberately hidden cutter, an instance and a current deformer/repeat.
3. A simple cutter/stamp or exportable object using already available tools.

Capture very short notes: “I reached for…”, “I hesitated because…”, “I was surprised when…”, and “This felt effortless…”. Keep the scene and a screenshot when helpful. The trial is making time, not a demand to exercise every button.

## What Claude should report

Base/head commit, implemented increments, changed integration points, exact tests and results, actual-device checks completed, screenshots from the real application, remaining defects or intentionally deferred increments, and the trial tag/link. Separate package checks from application checks.
