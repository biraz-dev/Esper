# Native path: desktop and Android with Tauri (2026-10-28)

## Direction (owner, 2026-10-28)

> The only reason we're using the browser and three.js is for the quick view. Ultimately I want this to run on desktop and android using tauri.

The handoff recorded Tauri and Android as explored but not approved. The owner has now set them as the target. The browser build stays as the quick view.

## What this changes

- **Speed should come from native code and threads, not browser workarounds.**
  - The "several web workers" option in the stages report is dropped. Native threads share memory directly, so Suzanne's grid and caches need no copying per thread.
  - GitHub Pages' lack of shared memory stops mattering.
- **The UI can stay.** Tauri shows the same web UI (three.js) in a system webview, while geometry runs in Rust behind it. So the interface and camera feel carry over unchanged.
- **The work so far carries over.**
  - The mesher is already Rust.
  - The far-field caps, world lattice, caches and chunking are algorithms; they don't depend on the browser.
  - What is browser-shaped is the orchestration in `src/volume.ts` (about 940 lines of TypeScript) and the C++ NanoVDB kernel compiled to WASI.

## Measured: native vs browser mesher

Real sampled grids from the Suzanne + moving sphere scenes, on a 4-vCPU cloud container. The browser figure is the same Rust code compiled to Wasm and run in Node. Triangle counts are identical in every case.

| Grid | Wasm, 1 thread | Native, 1 thread | Native, 2 threads | Native, 4 threads |
| --- | ---: | ---: | ---: | ---: |
| Suzanne + .35 sphere (75×54×48) | 22.9 ms | 17.9 ms | 10.8 ms | **8.6 ms** |
| Suzanne + Suzanne-sized sphere (92×71×72) | 57.5 ms | 44.1 ms | 23.9 ms | **16.3 ms** |

The threaded runs split the grid into slabs of owned cells, the mechanism added today for chunks; their output equals the single call's. Desktop CPUs are typically faster per core than this container. Phones are slower and vary widely, so Android must be measured on devices.

**Rough projection, not measured end to end:** the Suzanne-sized drag took about 152 ms per update before stage 1 (about 105 ms after). With sampling and meshing native on 4 threads, it could be around 40–50 ms, plus the cost of handing the mesh to the webview. With the drag-preview prototype on top, about half that.

## Progress (2026-10-28)

**Stage 2, done first: the distance kernel is Rust** (`rust/src/volume.rs`).
- It reimplements the C++ NanoVDB kernel with the same double-precision arithmetic, behind the same `nv_*` functions.
- Checked against the C++ kernel on Suzanne at four voxel sizes: metadata and 1.6 million samples (trilinear, capped and exact) are bit identical, and whole-pipeline meshes are byte identical.
- Grids use a small sparse format of 8³ blocks and are 15–42% smaller than NanoVDB's. They are a runtime cache that was never saved in projects.
- The C++ sources, vendored NanoVDB headers, WASI SDK download and their license notices are gone. Building needs only Node and Rust, and the app no longer downloads a second Wasm file.

**Stage 1, done: the volume field and its meshing are Rust** (`rust/src/field.rs`).
- Moved from `src/volume.ts`: smooth Booleans of volumes and primitives, certified far-field caps, block skipping, the operand cache, exact recomputation of what the mesher reads, chunked meshing with chunk reuse, and owner tagging. TypeScript now sends a plan and receives finished triangles.
- `rust/src/jsmath.rs` reproduces JavaScript's `Math.min`/`max` rules, V8's `Math.hypot`, and fdlibm's `sin`, `cos` and `atan2`. Each matched Node bit for bit on millions of inputs. So the Rust primitives equal the TypeScript ones exactly, and every platform (web, desktop, Android) computes the same mesh, which the system math library would not guarantee.
- A reference battery of 45 jobs is byte identical before and after: drags, primitives including torus and bevelled cone, subtraction, intersection, hard cuts, two volumes, rigid moves, field deformation, export, and budget refusals.
- The kernel reports heap bytes in use instead of its never-shrinking memory, and a tight budget drops the operand cache before refusing a job.

Drag timings, warm, in Node on the 4-vCPU container (medians; the container varies by a few ms between runs):

| Scene | Before stage 1 | After stage 1 | Now, one thread | Now, two helper workers |
| --- | ---: | ---: | ---: | ---: |
| Suzanne + .35 sphere | 57 ms | 31 ms | **25 ms** | **22 ms** |
| Suzanne + Suzanne-sized sphere | 152 ms | 105 ms | **75 ms** | **62 ms** |

Single-thread gains since stage 1, all with byte-identical output: mesher cells are classified by raw sample signs, lookup-only maps use a fast deterministic hasher, the corner weld uses a specialized open-addressing table sized for vertices, and lattice meshing no longer samples the field per triangle for an owner it does not carry.

**Helper workers.** The SDF worker starts up to six helpers (cores minus two), each with its own instance of the Rust module, and meshes a job's uncached chunks on them while meshing its own share (`src/chunk-helpers.ts`). The kernel plans the chunks, any instance meshes them, and the kernel assembles them in order, so output is identical (checked with the golden battery meshed on separate instances). This needs no cross-origin isolation, unlike shared-memory Wasm threads, which stable Rust cannot build for the browser anyway. Sampling, simplification and welding still run on one thread; they are what remains of the time.

**Level 1 (all compute out of TypeScript), in progress.** Each port is checked byte for byte against the previous TypeScript on a battery of inputs, then the TypeScript becomes a thin wrapper:
- Simplification (`rust/src/post.rs`, about 3.9× faster), welding into indexed geometry, and finishing analytic SDF meshes.
- Field, lattice and symmetry deformers and array copies (`rust/src/deform.rs`), with three.js matrix math copied term for term.
- STL precision cleanup on export (`rust/src/stl.rs`).
- Mesh repair and precision-seam stitching (`rust/src/repair.rs`): 58 meshes are identical (caps, Float32 cracks, flipped and nested shells, invalid and duplicate faces, budgets), and repair is about 6× faster. The mesh worker now receives the compiled Rust module. Its closed-shell volume threshold uses `x ** 3`, and V8 computes that with its own variant of fdlibm `pow` (different from both `x*x*x` and Rust's `powf`), so `jsmath::pow` ports V8's version. It matched Node on 11 million inputs.

**Responsiveness in the browser (2026-10-29).** A drag probe in Chromium (Suzanne converted to a volume, a sphere dragged by its gizmo, 60 moves):
- The page's main thread is idle about 93% of the drag; the JavaScript per move is small. Frame gaps of about 300 ms in this container come from its software WebGL (SwiftShader), not from the app; on a real GPU those frames are fast.
- A drag update takes about 40 ms in the worker here, against about 27 ms in Node, because the software renderer shares the container's four vCPUs.
- Helper workers therefore do not pay off in this container, while Node threads show they do on free cores (drag 22.5 → 19.5 ms, settled 54 → 45 ms with field combining spread too). Chunk meshing and field combining each measure both ways and keep the faster.
- The drag preview's coarsening adapts per preview group: 1.5 times by default, stepping to 2, 2.5 and 3 while drag updates take over 45 ms, and back down while the finer level is predicted to stay under 40 ms. The first two updates of a drag are not counted, and the last level reached is remembered on the device. Released results are unchanged.
- Field-deformed volumes follow the drag factor too: their source surface is meshed and the deformed surface revoxelized that many times more coarsely. A Field drag update in Node takes about 184 ms at 1.5x, 70 ms at 2x and 32 ms at 3x, against 620 ms before.
- Deformed primitives (a Field or lattice on an SDF primitive) keep their undeformed mesh cached, and drag previews simplify it and revoxelize at the drag factor: a Field-deformed sphere drags at about 114, 81 and 42 ms at 1.5x, 2x and 3x (with Suzanne 230, 135 and 43 ms), against about 390 and 840 ms before.
- After each settled result the worker computes one drag-quality preview in the background and discards it, so grabbing an object starts from warm caches (first drag update about 33 instead of 63 ms in Node).

**Field-deformer drags were the slowest case** (Suzanne with a Field plus a sphere): about 800 ms per drag step at the start of this work and about 620 ms at full preview detail now; drag previews now coarsen them (above). TypeScript is under 3% of it. Each step deforms the source surface (about 100k triangles), revoxelizes it and resamples, so the cost is BVH distance queries: conversion and exact extension past the band. Exact changes so far:
- Conversion skips voxels provably outside the band (an 8³ block test, then a per-voxel bound from each 4³ quarter's center distance) and stores BVH leaves contiguously. Suzanne converts in about 270 ms instead of 460, and grids are byte identical on 60 meshes.
- The extension reuses the conversion's BVH instead of validating and building it again.
- Tried and dropped (no measurable gain): seeding queries with a neighbor's distance or nearest triangle, neighbor clearance in the extension, and Wasm SIMD.

What remains needs either threads (conversion columns and extension points are independent; trivial natively, while the browser needs cross-origin isolation for Wasm threads) or a design choice such as a coarser preview while dragging a Field.

Still TypeScript: curve geometry, radial arrays, the volume `prepare` revoxelization path, building analytic SDF records, and deciding components and rigid reuse. After those, threads.

## Suggested stages

Each stage keeps the quick view working, and none needs a decision beyond the previous one.

1. ~~**Move the volume orchestration into the Rust crate.**~~ Done for sampling, caps, caches and chunked meshing (above).
2. ~~**Decide the distance kernel's future.**~~ Rewritten in Rust (above).
3. **Thread the chunk pipeline** natively with the standard library (`std::thread::scope`); no new dependencies. Chunk meshing and per-sample distance queries are independent, so they split cleanly.
4. **A Tauri desktop shell.** Load the current UI in the webview and send geometry jobs to Rust commands over Tauri's binary IPC. Measure what matters end to end: serialization, buffer hand-off, cancellation of stale drags, and adopting results.
5. **Android**, after desktop works: memory limits, touch input, app lifecycle, and testing on real devices. With no C++ left, no NDK compiler setup is needed for the geometry.

## Not done without the owner's go-ahead

- Adding Tauri or any other new dependency.
