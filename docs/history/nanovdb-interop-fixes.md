# NanoVDB / SDF interoperability fixes

The first experiment missed normal-size objects with the ordinary default Blend.
The browser regression tests now exercise the actual toolbar workflow rather than
only large fixtures with Blend set to zero.

## Causes and corrections

- A normal converted cube stores a narrow distance band smaller than the default
  SDF Blend of 0.25. The old evaluator rejected the entire preview, leaving a newly
  created primitive empty. CPU BVH queries now recover signed distances beyond the
  stored NanoVDB band when needed. The requested Blend is preserved; saturated
  distances are not silently treated as exact values.
- One grid previously spanned every SDF whenever a volume existed. Disconnected
  components now evaluate independently, and analytic-only components reuse the
  existing Rust mesher. A distant primitive no longer consumes a scene-sized grid.
- Coarse volume samples could miss a small analytic operand entirely. Connected
  sampling now considers the operand's size. Requests that cannot fit the bounded
  dense evaluator produce an explicit limit message and retain their last display.
- New primitives retain a small Rust-generated display while their first worker
  rebuild runs or fails. Fully buried additive operands keep a faint, selectable
  frame, even when they contribute no exterior triangles.
- Mesh conversion now validates in the worker before committing a volume object.
  Failed or cancelled conversions preserve the ordinary source and hierarchy.
  Escape cancels a pending conversion. A successful rebuild clears stale errors.
- The Rust sphere now has exact poles and a closed longitude seam. Tiny floating
  point discrepancies previously made the native sphere fail strict mesh closure.
- Generated-SDF STL export now welds output-precision seams and removes collapsed
  facets after Float32 world-coordinate packing. Disconnected ranges use their
  own precision, so a distant object cannot erase a microscopic nearby object.
  Ordinary exported triangles and the live meshes remain unchanged. The two
  failing export specimens now have exact closed topology, no zero-area facets,
  and successfully reimport into the CPU NanoVDB converter.

New volumes default to source step `extent / 40`, preview step twice that value,
and export step 1.5 times it. Export remains finer than preview while leaving more
room for a default-size blending operand. Explicitly saved quality settings remain
unchanged.

## OpenVDB assessment

OpenVDB is CPU-capable and offers mature
[mesh conversion](https://github.com/AcademySoftwareFoundation/openvdb/blob/v12.1.1/openvdb/openvdb/tools/MeshToVolume.h),
[sparse Boolean operations](https://github.com/AcademySoftwareFoundation/openvdb/blob/v12.1.1/openvdb/openvdb/tools/Composite.h),
and [adaptive meshing](https://github.com/AcademySoftwareFoundation/openvdb/blob/v12.1.1/openvdb/openvdb/tools/VolumeToMesh.h).
It does not need CUDA or dedicated graphics. Its core and modeling tools depend
on TBB, so a browser build would need a separate dependency/runtime integration.
An OpenVDB WebAssembly port and physical mobile performance have not been verified.

These corrections fix Esper's integration without changing the volume storage
backend. NanoVDB still supplies storage and sampling, rather than a complete
modeling engine. OpenVDB is a credible next backend experiment for sparse operations
and adaptive meshing, especially for large models with very small tools. The
current connected-component evaluator remains dense and can reject those extreme
scale ratios; it now reports that limitation instead of silently losing geometry.

## Validation

Focused actual-WASM tests cover default Add, Negative and Intersect, reliable
out-of-band distances, prevention of phantom blends inside a cavity, disconnected
components, analytic feature sizes, and the earlier Field / cut / STL workflow.
Browser tests cover ordinary converted cubes, spheres and cylinders with a default
SDF sphere; default-quality export; a distant primitive; mixed-scale limits; and
failed Suzanne conversion. The cube test exports with the ordinary defaults,
then imports that STL and converts it to NanoVDB again. Suzanne's source is open,
so conversion rejects it without turning it into a broken volume object.

Final checks pass: 25 Rust tests, 269 Node tests, 15 actual-browser tests,
native CPU tests, Rust formatting/Clippy, TypeScript, and both production and
standalone builds. Vite retains its nonblocking JavaScript bundle-size warning.

Tests use Linux x86-64 and Chromium 154 with SwiftShader software WebGL. Physical
integrated graphics and mobile devices remain untested. The initial timing report
is retained separately and predates these corrections.
