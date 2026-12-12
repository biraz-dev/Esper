# Reliability and memory refinement

This pass preserves the modeling graph, materials, interface layout, and CPU-first
workflow. It adds no dependencies or modeling features.

- Project loading locks the editor before reading a file and ignores overlapping
  opens. Invalid or failed opens preserve the previous browser recovery. Pending
  saves of prior committed edits resume after read/validation failure; recovery
  waits for gestures and other operations to finish. Disposed sessions ignore
  stale read results and timer callbacks.
- Escape cancels either half of a Slice through the existing worker queue. Late
  results cannot replace sources, completed temporary pieces are released, and a
  cancelled Slice consumes no undo step. Retrying uses a fresh worker as needed.
- Volume preparation accounts for retained backing buffers before conversion,
  reserves remaining headroom for each native conversion and returned grid, and
  counts shared buffers once. Identical copied sources convert once per job.
  Previously nine 32 MiB grids could be allocated before the aggregate 256 MiB
  limit was checked. This remains a conservative geometry-workset estimate;
  it does not bound browser overhead or allocator/garbage-collection behavior.
- Mirrored STL export shares immutable positions and allocates only a reversed
  typed index, preserving outward winding. It avoids copying normals/UVs and
  constructing a large JavaScript index array. Indexed, interleaved, Field-deformed,
  parented, and more-than-65,535-vertex cases are covered.

A 300,000-face mirrored export produced identical STL bytes before and after.
Temporary ArrayBuffer allocation fell from 41.4 MB to 18.6 MB; median export time
in four cloud Node runs fell from about 53 ms to 37 ms. These are allocation
snapshots and a small benchmark, not browser peak-memory or mobile measurements.

The original uploaded specimen also completes repair (all 52,152 faces retained),
NanoVDB conversion, a Field edit, a Boolean cut, and closed STL export. Its upload
is unchanged and is excluded from the repository and public build.

Validation passed: 25 Rust tests, 336 Node tests, 29 browser scenarios, native CPU
checks, TypeScript, Rust format/lint, and production/standalone builds. Browser
tests use genuine NanoVDB/Rust WASM workers under the production subdirectory.
Hardware is the Linux x86-64 cloud CPU with Chromium 154/SwiftShader;
no physical mobile, Chromebook, or integrated-GPU device was tested. The existing
Vite bundle-size warning remains.

The pre-pass source is tagged `esper-pre-refinement-d12ec23`. A normal Git revert of this refinement
commit can restore that behavior without rewriting repository history.
