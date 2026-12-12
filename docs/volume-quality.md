# Volume quality and RAM

Suzanne's former conversion used about 40 source cells across its longest side,
then only 20 for display. That produced about 4,900 preview triangles while using
only about 10 MiB of estimated geometry memory. Its blockiness was primarily a
resolution issue; raising RAM without changing detail would not fix it.

The Options panel now offers named presets and separate viewport/export quality.
Raw cell sizes and surface-band width remain under Advanced. Presets always
rebuild from the immutable original mesh and preserve larger existing allowances.

| Detail | Stored cells across longest side | Viewport | Export | Minimum allowance |
|---|---:|---:|---:|---:|
| Fast | 64 | about 21 | about 21 | 256 MB |
| Balanced (default) | 96 | 48 | 48 | 1,024 MB |
| Fine | 128 | 128 | 128 | 2,048 MB |
| Extra fine | 192 | 192 | 192 | 4,096 MB |

Full detail in either quality menu allows at least 2,048 MB and preserves a
larger chosen allowance. Extra fine uses 4,096 MB of total processing headroom. The
allowance is a ceiling; it is not allocated at once. Balanced keeps normal edits
lighter, while stored detail remains available for finer output. Saved custom
steps and older project files retain their values. Old allowances below 256 MB
keep their former 256 MiB job floor; the UI displays that effective allowance.

Suzanne also has geometric polygon facets hidden by its original smooth shading
normals. Fine captures those actual surfaces more faithfully; it does not round
off the source. A checked forehead triangle spans about 14 Fine cells, and the
generated normal matches that triangle's geometric normal. Smoothing/subdivision
of source geometry is a separate modeling operation and is not added here.

The increase is implemented throughout the CPU pipeline, including the NanoVDB
WASM memory declaration, native conversion and distance-query guards, the Rust
sampled-field mesher, and Slice stitching. The STL writer has a 4 GiB allowance for
both live volumes and baked meshes, so mixing them does not reintroduce the old
cleanup limit. Jobs account for
shared buffers once and cap native work against remaining headroom. Worker
cancellation and the latest completed display remain in place. No CUDA or dedicated
GPU is needed. A larger allowance does not guarantee every browser can allocate it;
other tabs, rendering, history, and JavaScript also consume memory.

The total allowance now reaches 4 GiB across JavaScript and the two WASM heaps.
Each native WASM heap/call remains limited to 2 GiB; limits are clamped before
crossing the WASM32 ABI so a 4 GiB byte count cannot wrap to zero. The allowance
does not reserve RAM up front or guarantee availability on every device.

The sampled mesher accepts at most 8 million cells and 56 million output floats;
analytic primitive limits are unchanged. Native mesh conversion accepts up to
2,000,000 triangles and 16 million source samples, subject to the chosen budget.
The source-grid cache is bounded at 128 MiB. STL import limits files to
128 MiB/2,000,000 triangles; Repair Mesh still limits work to 200,000 triangles and
128 MiB. Project files have a 256 MB limit. Large or very thin connected
models can reach these separate limits even with spare laptop RAM.

Large imported meshes automatically receive more initial conversion headroom.
This permits a detailed STL to convert before it has volume controls of its own.
An already closed Esper export can convert directly without Repair Mesh.

Balanced keeps enough output headroom for a converted primitive combined with a
larger SDF at the ordinary default Blend. Full detail can still reach the absolute
sampling ceiling in a large connected region; lower viewport/export quality when
needed while retaining the finer stored source.

In the first quality-controls milestone, repaired Suzanne produced 32,924 Balanced preview
triangles versus the old 4,900, at about 47.4 MiB estimated working memory. A cold
conversion plus preview took about 262 + 115 ms under concurrent cloud load.
Fine produces 234,344 triangles and passes closed STL export. These are Linux
cloud CPU measurements, not physical laptop/mobile measurements.
Browser rendering is tested with Chromium 154 and SwiftShader; higher surface
counts can cost more frame time on integrated/mobile graphics.

Validation passes: 27 Rust tests, 355 Node tests, 30 browser scenarios, native CPU
checks, Rust formatting/Clippy, TypeScript, and production/standalone builds.
Tests cover the compiled 2 GiB WASM ceiling, the 4 GiB allowance at the WASM32
boundary, allocation preflights, sampling above the old limits, and large STL
cleanup. Extra fine Suzanne passes save/open/export/reimport, reconversion, and
an additional Boolean cut. Default mixed volume/SDF workflows, cancellation,
navigation, and source preservation also pass.
The existing nonblocking Vite bundle-size warning remains.

## Suzanne eye overlaps

All four repaired openings belong to Suzanne's eye sockets and the backs of its
eyeballs. After capping, those three closed shells overlap. The old even/odd ray
rule classified overlap as empty space: at `[.21, .24, .466]`, the separate head
and eye were both negative, while their combination was positive.

Conversion now uses oriented crossings with a nonzero occupancy rule. Duplicate
edge hits deduplicate within a connected shell, while crossings from different
shells remain separate. Overlapping positive shells stay solid, global winding
reversal works, and oppositely wound nested shells keep their cavities. The same
classification is used for far-field distance queries.

All 16 checked eye probes now lie inside the volume. At 192 detail, the corrected
Suzanne exports 494,372 closed triangles, with zero unmatched edges or degenerate
faces. The prior parity rule produced 533,208 triangles including false internal
cavity surfaces. Existing source arrays remain unchanged.

This corrects occupancy rather than rebuilding or smoothing the source. Nearest
triangle distances still include internal cap surfaces, so the interior field is
not exact distance to a Boolean-unioned boundary. General self-intersection
repair, source smoothing, and redistancing remain separate operations.
