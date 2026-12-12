# Mesh repair and reliability pass

This pass tightens the existing CPU mesh → NanoVDB → SDF edit → STL workflow.
The design, materials, modeling graph and shortcuts are retained. One **Repair
Mesh** button is added next to import and conversion.

Repair works on a source snapshot in a dedicated worker. Small seam welding,
duplicate/invalid/degenerate removal, consistent winding, nested-shell orientation
and bounded planar/near-planar caps produce a proposed replacement. The editor
commits only a closed result. Failed, incomplete or cancelled work preserves the
original, and late worker results cannot overwrite a newer state. Clean meshes do
not create extra undo entries.

The repaired source stays on the same scene object. Undo and project data retain
the first original mesh and repair report without putting geometry in `userData`
or copying full buffers into history fingerprints. Existing smooth normals are
preserved on unchanged faces; caps have face normals. Simple source repairs stay
independent of existing deformers and later NanoVDB conversion.

The initial Suzanne has four openings. This routine closes them with 76 added
triangles (3,936 → 4,012), reports the near-planar approximation, and the result
passes genuine NanoVDB conversion. A separate damaged-box test combines an open
cap, seam mismatch, duplicate, degenerate and reversed faces, then verifies repair,
undo/redo, save/open, conversion, Boolean editing and closed STL export.

Other reliability fixes:

- STL parsing, normal generation and bounds now run off the interface thread.
  Input size and triangle counts are checked before large parser allocations.
- File actions, parameter handles and selection gestures respect the same busy
  state, preventing concurrent operations from corrupting a history transaction.
- Escape cancels mesh jobs and volume/export rebuilds. Import cancellation also
  stops waiting for a pending file read; the bounded native read may finish without
  committing anything.
- Export evaluates only the selected dependencies. A failed unrelated additive
  volume no longer blocks exporting an ordinary object or a valid SDF subset.
- Project-opening messages retain geometry-generation warnings. Automatic names
  avoid existing object names after load, restore or copy operations.
- File buttons wrap on narrow layouts without changing the toolbar design.

Repair has a 200,000-triangle ceiling and a conservative 128 MiB estimate. It caps
only simple loops with at most 1,024 edges and at most 5% out-of-plane deviation,
subject to a bounded triangulation work budget.
Nonplanar, branched and ambiguous boundaries are reported. Full self-intersection
repair, large-scan reconstruction and manufacturing validation are outside this
routine. A closed result does not establish that the model is printable.

A later boundary-limit regression uses a planar 430-edge cylinder opening. The
original 128-edge limit refused this otherwise straightforward cap. Larger simple
loops now stay within a bounded CPU operation budget. Failure messages include
the skip reason alongside the remaining edge count. An edge count does not identify
holes or establish that the user's mesh has the same defect; the actual mesh is
needed to diagnose a particular failure.

No new runtime dependency or GPU geometry processing was added. NanoVDB remains
the storage backend; Rust still meshes evaluated distance fields. CPU fallback in
a viewer that blocks workers may pause the interface and is reported explicitly.

Validation passes: 25 Rust tests, 304 Node tests, 23 browser scenarios, native CPU
checks, Rust formatting/Clippy, TypeScript, and the production/standalone build.
The boundary follow-up also passes 309 Node tests, including 20 repair tests,
and eight browser repair scenarios covering long-loop conversion and refusal
diagnostics. The browser tests run the actual worker and Wasm modules under a production URL
subdirectory. They include cancellation/stale replies, source provenance,
undo/redo, project round trips, failed-job isolation and the complete repaired
mesh → NanoVDB → SDF → closed STL workflow.

Tests ran in Linux x86-64 with Chromium 154 and SwiftShader software WebGL.
Physical mobile and integrated-GPU devices remain untested. Vite retains its
nonblocking JavaScript bundle-size warning. No setup/build failure remains.

The tested milestone is tagged `esper-volume-milestone-2026-10-24`. The previous
working version is preserved as `esper-pre-reliability-9f4c68f`; normal Git revert
commits can roll this pass back without rewriting repository history.
