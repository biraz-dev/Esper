# Float32 seam repair

The supplied SDF-generated STL contained 52,152 valid triangles and 438 open
edges. Its faces were present, but independent Float32 coordinate round trips
left tiny gaps. The previous repair capped two small loops, leaving 430 open
edges, then correctly refused to invent a large nonplanar cap. A microscopic
legitimate edge elsewhere had limited the general weld tolerance too severely.

Repair now makes a separate boundary-only proposal before hole filling. It
matches unique, mutually reversed open edges within Float32 precision and local
feature-size limits. It applies the proposal only after checking every face and
edge for collapse, reversal, duplication, or conflicting adjacency. Ambiguous
matches and exceeded memory/work budgets leave that stage unchanged. The general
weld and hole-cap safeguards remain in place.

The specimen repairs with 155 vertex joins, no added or removed faces, identical
bounds, and zero open/nonmanifold/conflicting edges. Maximum corner movement is
8.43e-8 scene units. The original upload is preserved and is not included in the
repository or public site. Synthetic tests cover its precision failure pattern.

Two current recurrence paths were also reproduced and fixed: derived SDF
modifiers retain export-cleanup provenance, and Slice closes baked positions
before they become ordinary mesh sources. Slice preserves the original smooth
normals and refuses an unsafe seam-normalization result. Project save/load keeps
the corrected coordinates without relying on transient geometry metadata.

Validation includes genuine NanoVDB WASM conversion, Rust meshing, STL export,
exact edge checks, and the actual specimen through the production browser build's
mesh worker. Checks passed: 25 Rust tests, 320 Node tests, 26 repository browser
scenarios plus the private specimen, native CPU volume tests, TypeScript, Rust
format/lint, and the production/standalone builds. Vite retains its existing
large-bundle warning. Testing used Linux cloud CPU hardware and Chromium with software
WebGL; no physical Chromebook, mobile, or integrated-GPU device was tested.
Self-intersections and vertex-link manifoldness are not analyzed. This repairs
precision cracks; it is not a general missing-surface reconstruction system.
