# First constraint: preserve Esper's functionality

The owner explicitly requires the UI work and Claude's additional suggestions to integrate without breaking Esper. The purpose is to make the existing application more comfortable, legible and direct. A visually cleaner surface is not a successful result if a working tool or workflow is lost.

## Preserve

- Current tool capabilities, selection semantics, transforms, units and numeric parsing/expressions.
- Geometry, Boolean scope, modifier order and evaluated results.
- Undo/redo transaction boundaries except a separately specified, narrowly scoped correction.
- Editable project compatibility, import/export, recovery and existing saved interface preferences.
- User hotkeys, marking menus, custom category initials, icon aliases, pins and valid layouts.
- The latest engine, worker, rendering and performance work already on the branch.
- Access to every working command when rearranging or hiding the interface.

Do not copy the mockup's simplified state into production. Do not replace existing handlers with placeholders. Do not disable a difficult tool to make the layout fit. Do not change the engine to accommodate the design. Do not apply old whole-file snapshots over current code.

## Integration method

1. Establish the current branch and baseline checks. Identify local/in-flight work and shared integration points before editing. Existing failures should be recorded, not silently attributed to the UI patch or treated as passing.
2. Reuse existing command handlers and state. Add an adapter or a mountable view only where needed. Keep visual changes separate from behavioral fixes so reviewers can understand the consequence of each.
3. Make small reversible commits/increments. Verify the relevant existing paths after each meaningful change. Preserve a functional route while an alternative is being integrated; do not ship two conflicting controllers.
4. If a design conflicts with the implementation, adapt the design. Explain what could not safely fit and why. Suggestions should include a bounded path to integration and its validation, rather than assuming a rewrite is harmless.
5. Merge a completed increment only after its relevant checks pass and it has no known regression introduced by this work. Keep incomplete work isolated and reported. Do not describe an untested branch as stable.

## Intentional interaction corrections

The package identifies limited corrections: Cancel versus Finish, Exit Isolate versus Show All, edge marking origin, and ordinary camera-on-create behavior. These are explicit before/after UX contracts with targeted regressions. Preserve adjacent tool capabilities and saved-data semantics. A correction here does not authorize broader changes to modeling behavior.

## Before/after evidence

Use representative existing scenes and existing tests. Confirm selection/transform, Boolean and modifier results, dimensions/units, numeric edits and undo, save/reopen, recovery, and export. Compare evaluated geometry using the app's existing tolerances and invariants; don't introduce fragile screenshot equality as a geometry test. Exercise old saved interface configuration as well as a fresh profile.

Run the current typecheck/build and required relevant regressions. Test the actual application with WebGL 2 for gesture and viewport behavior. Report the checks actually run, observed results and any environment limit. Package validation alone cannot establish that Esper still works.

A stable trial version is the stopping point: preserve the functional baseline, integrate the agreed UI increment, then allow time for real making before further expansion.
