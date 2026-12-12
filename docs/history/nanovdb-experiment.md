# NanoVDB CPU experiment

The measurements and limits below describe the initial milestone. See
[Volume quality and RAM](../volume-quality.md) for the current presets and capacities.

This experiment imports a closed STL as an editable source, converts it to a real NanoVDB signed-distance grid, applies existing Field deformers before SDF Boolean operations, and exports the evaluated solid as STL. Geometry processing runs on the CPU. Three.js continues to display cached triangle meshes; CUDA, compute shaders, dedicated graphics, and cross-origin isolation are not required.

## Run the examples

Build and serve Esper using the README instructions. Use **Open project** to open [nanovdb-field-cut.esper](../../src/public/examples/nanovdb-field-cut.esper). Select **Volume box** in the Outliner and press **F** to frame the solid; the Field's large influence sphere otherwise makes framing the entire scene very wide. Export STL to reproduce the checked result.

The project retains a 10 × 8 × 6 source box, its conversion settings, a child Field with scale 0.5, and a negative cube cutting everything beyond world X = 1.5. The expected solid measures 4 × 4 × 3 scene units. Changing or removing the Field or cutter remains editable; the original 12-triangle mesh is preserved.

For a curved example, import [closed-torus.stl](../../src/public/examples/closed-torus.stl), then choose **Mesh → NanoVDB**. This closed torus contains 3,072 triangles, with major radius 10 and tube radius 2. For the measured settings, use source/export voxel step 0.3 and preview step 0.6. Add a Field, set radius 1,000 and translation X = 2, then export. These files are also copied into the built site's `examples/` directory.

## CPU stages

1. **Mesh → SDF:** a focused C++ triangle BVH calculates closest-surface distance and parity determines the sign. The pinned NanoVDB 12.1.1 CPU builder stores the signed, narrow-band field in a serialized Float grid. No full OpenVDB or GPU dependency is needed. Native, Node WebAssembly, and actual browser-worker tests check signed probes and NanoVDB's `0x314244566f6e614e` signature.
2. **Existing Field deformation:** the existing Rust mesher extracts the source surface; Esper's existing Field code deforms it; the CPU converter stores the deformed surface in a derived NanoVDB grid. Boolean operations then evaluate this field with Esper's sphere, cube, and cone SDFs. The main-thread source-grid LRU is capped at 32 MiB; worker source-surface and derived-grid caches are each capped at 16 MiB.
3. **SDF → mesh:** Rust's existing marching-tetrahedra mesher now accepts sampled scalar grids. This is marching tetrahedra, not Marching Cubes or dual contouring. Preview and export have separate sampling steps. Export meshes the current evaluated result rather than the original STL or a coarse preview.

All voxel-step controls and the distance band use source-local units. World sampling multiplies the requested preview/export step by the object's smallest scale; distances use the same conservative handling for nonuniform transforms. Output controls cannot request a step finer than the source. Analytic operands can require finer combined sampling, but that does not recover missing source detail; refine the source to improve the imported surface. The stored source mesh and settings survive project save/open and undo; transient NanoVDB buffers regenerate as needed.

Workers keep expensive CPU processing off the interface thread. A newer edit cancels obsolete work by terminating the worker, while the last successful preview remains visible. Where workers are blocked, the compatibility path is reported and runs on the interface thread. The experiment guards conversion at up to 128 MiB, estimates a combined geometry working set below 256 MiB, and limits sampled cell counts. Those guards do not cap the entire browser's memory.

## Measurements (initial experiment)

These retained measurements precede the [interoperability fixes](nanovdb-interop-fixes.md) and describe the original experiment settings. One measured run on 2026-10-24: Linux x86-64 container, AMD EPYC 9V45, four-CPU quota, 32 GiB container memory, Node 24.19.0, Chromium 154.0.8037.57. WebGL used ANGLE **SwiftShader software rendering**, with AO disabled. No physical integrated-GPU or mobile device was tested. Full readings, software versions, stage timings, worker evidence, and RSS samples are in [nanovdb-measurements.json](nanovdb-measurements.json).

| Measurement | Box + Field + cut | Torus + Field translation |
| --- | ---: | ---: |
| STL import → displayed source | 372 ms | 373 ms |
| Initial conversion → displayed volume | 530 ms | 600 ms |
| Initial mesh-to-NanoVDB CPU stage | 16 ms | 44 ms |
| Measured edit → completed preview | 274 ms | 950 ms |
| Export click → STL download | 668 ms | 606 ms |
| Export worker evaluation | 219 ms | 407 ms |
| Source NanoVDB at measured quality | 1.86 MiB | 0.88 MiB |
| Rust + C++ Wasm heap at export | 43.5 + 19.1 MiB | 21.8 + 8.3 MiB |
| Conservative geometry peak estimate | 227.7 MiB | 102.7 MiB |
| Sampled browser-process-tree peak RSS | 1,054.6 MiB | 927.0 MiB |
| Preview / export triangles | 9,888 / 40,256 | 20,088 / 77,452 |

The initial conversion stage uses automatic source steps (box 0.25; torus 0.6). Subsequent measured geometry uses box source/export 0.125 and preview 0.25; torus source/export 0.3 and preview 0.6. UI wall times include event dispatch, worker transfer, rendering, and download handling. Wasm heaps are actual allocated linear memory; the geometry estimate includes scratch/output allowances. Browser RSS is a simultaneous process-tree sum sampled every 100 ms, includes software rendering and browser services, and is not an exact allocation peak or a mobile-memory forecast.

During the measured box edit, a 5 ms interface timer fired 54 times and animation callbacks ran 14 times; the longest timer gap was 15.7 ms. During the torus edit, they fired 149 and 17 times respectively, with a 46.7 ms maximum gap while orbiting. Obsolete torus work was terminated and the final translation was exported correctly. Initial STL import still produced a roughly 240–273 ms timer gap because STL parsing and first rendering remain on the interface thread. These checks show continuing interaction during volume evaluation; they do not establish a target frame rate on real mobile hardware.

## Validation and limits

The exported box is closed with outward winding, measures approximately **4.000008 × 4.000011 × 3.000007**, and encloses 47.7816 cubic scene units versus the ideal 48 (0.46% loss). Its planar cut remains at X = 1.5; applying the Boolean before the Field would incorrectly put it at X = 0.75. The torus export is also closed, has no zero-area triangles, and encloses 760.31 cubic units versus the source mesh's 779.33 (2.44% loss at these voxel settings). Exact Float32 and 1e-6-weld topology checks agree; a tiny nonzero-area triangle is reported separately at a coarser 1e-5 tolerance.

Retained tests cover actual Wasm ABI/data, world transforms including mirroring and nonuniform parent transforms, immutable sources, export quality, selected linked-instance export, project roundtrip, memory rejection without clearing the last preview, worker cancellation, production subpath assets, and standalone HTML worker integration. Run `npm test`, `npm run build`, and `npm run test:browser`; the README explains browser setup. To reproduce JSON and STL measurements, run:

```sh
ESPER_VOLUME_REPORT=/tmp/esper-volume npm run test:browser -- scripts/browser/volume.spec.mjs
```

This small path supports **Field deformers**; other existing deformers attached to a volume report an explicit unsupported-operation message. Closed, reasonably well-formed triangle meshes are required. Open/nonmanifold inputs are rejected, but robust self-intersection repair and aggressive Field-fold handling are absent. Thin features, sharp edges, and strong deformation can lose detail through sampling and revoxelization. Smooth blends can extend beyond the stored narrow band using CPU closest-surface distance queries. This is not a printability guarantee.

The next useful step is testing physical low-power devices and larger real closed sculptures, then reducing repeated surface extraction/revoxelization cost and memory. Broader deformer support and higher-quality meshing should follow those measurements.
