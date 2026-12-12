# The grid engine, measured (2026-11-05)

Converted meshes (To SDF, `sdf-volume`) are Esper's grid-based SDFs: a narrow-band distance grid in 8³ blocks built from the mesh's closed triangles (`rust/src/volume.rs`), the triangles kept for exact distances where the mesher needs them (`rust/src/field.rs`), and textures for the GPU display (`src/volume-texture.ts`). The aim this audit serves: meshes come in, become SDFs, and leave as meshes, with everything in between pure SDF and as fluid as primitives.

Measured in Node (one thread, the app's WebAssembly), medians of three, on Suzanne, an 82k-triangle icosphere, a 12-triangle box, and a 300k-triangle rippled torus, at the default detail (voxel = longest side / 96, band 4) and a fine one (/ 256).

## Conversion

| mesh | triangles | grid | leaves (share of blocks) | grid MB | ms |
|---|---:|---|---:|---:|---:|
| box | 12 | 109³ | 1,744 (64%) | 3.58 | 116 |
| Suzanne | 4,012 | 109×83×72 | 484 (35%) | 1.00 | 185 |
| icosphere | 81,920 | 109³ | 1,046 (38%) | 2.15 | 950 |
| torus | 300,000 | 110×39×110 | 620 (63%) | 1.27 | 1,098 |
| Suzanne, fine | 4,012 | 269×198×169 | 3,482 (19%) | 7.21 | 1,048 |
| torus, fine | 300,000 | 269×82×269 | 4,463 (35%) | 9.19 | 3,779 |

## Mesh in, SDF, mesh out

The unmodified volume exported, its vertices' and triangles' distance to the source surface, in voxels:

| mesh (triangles out) | ms (of which sampling) | vertices p99 / max | centroids p99 / max |
|---|---|---|---|
| box (440k) | 654 (147) | 0.17 / 0.33 | 0.12 / 0.33 |
| Suzanne (122k) | 436 (220) | 0.14 / 0.33 | 0.15 / 0.48 |
| icosphere (260k) | 1,529 (1,024) | 0.007 / 0.008 | 0.007 / 0.011 |
| torus (159k) | 4,844 (4,284) | 0.053 / 0.095 | 0.059 / 0.106 |
| Suzanne, fine (876k) | 2,620 (1,296) | 0.087 / 0.36 | 0.10 / 0.27 |
| torus, fine (1.14M) | 7,574 (5,433) | 0.022 / 0.046 | 0.023 / 0.039 |

Faithful: within half a voxel everywhere, a hundredth on smooth forms. But the output is the mesher's own tessellation at the voxel size, whatever came in (12 triangles became 440k), and the box's edges are chamfered up to 0.37 voxel, its corners 0.57.

## What the GPU display shows

| mesh | texture stride | near texels | far spacing | error on screen, p99 / max | the grid's own |
|---|---:|---:|---:|---|---|
| Suzanne | 1 | 0.70M | 2.2 voxels | 0.44 / 0.49 | the same |
| icosphere | 1 | 1.37M | 2.6 voxels | 0.006 / 0.007 | the same |
| torus | 1 | 0.51M | 2.1 voxels | 0.044 / 0.058 | the same |
| Suzanne, fine | 2 | 1.22M | 5.5 voxels | 0.92 / 0.99 | 0.44 / 0.49 |
| torus, fine | 2 | 0.83M | 5.3 voxels | 0.069 / 0.088 | 0.020 / 0.033 |

The near texture is dense and capped at 4M texels (`NEAR_TEXELS`), so past the default detail it keeps every second node: the display is half the grid's resolution. Only 19–64% of the grid's blocks hold surface; Suzanne-fine's 3,482 leaves would fit whole, at full resolution, in the same 8 MiB as a sparse atlas of bricks.

## Interaction, preview quality (ms)

| | box | Suzanne | icosphere | torus | Suzanne, fine |
|---|---|---|---|---|---|
| alone: first / moved rigidly | 408 / 2.9 | 201 / 4.2 | 477 / 5.1 | 299 / 13 | 1,783 / 15 |
| a sphere blended in: settled first / again | 783 / 537 | 566 / 241 | 1,208 / 384 | 1,720 / 302 | 1,982 / 1,903 |
| the same, while dragged | 13 | 6 | 11 | 14 | 40 |
| a subtracting cylinder: settled first / again | 1,037 / 757 | 530 / 279 | 1,021 / 503 | 588 / 216 | 3,297 / 2,795 |
| in a shell (wall a fifteenth of its size): first | 965 | 998–1,298 | 13,898–14,285 | 3,311 | 13,226 |
| shell and opening: settled first / again | 1,863 / 1,346 | 1,445 / ~380 | 18,557 / 836 | 4,072 / 384 | 15,145 / 14,716 |
| the same, while dragged: first / again | – | 210 / 24 | 2,706 / 54 | – | – |

Drags stay fluid; settled updates of shells do not. With blends, the certified far-field caps answer 0.9 to 5.1 million samples and leave 7 to 32 thousand to exact queries. With any group tree (a shell, a grouped cutter, an assembly) caps are off, so every sample of the lattice, the whole cavity included, is an exact nearest-triangle query, on one thread.

## Limits, by how much they cost the work

1. **Group trees turn off caps, block skipping and helper splitting** (`rust/src/field.rs` `capping: … && scopes.is_none()`, `src/volume.ts` `capping`). Shells and openings on imports take 13 to 18 s per settled update. Direction: skip blocks by the tree's own Lipschitz bound at their centres (any combination of distances is fine with it), and split what is left across the helpers.
2. **A lone moved volume's cached mesh ignored its shells** (`src/volume.ts` `rigidVolume`): putting it in a Shell, or out of one, showed the other state. Fixed the same day (the key holds its groups, assemblies and shells).
3. **The GPU's near texture is dense and strided** (`src/volume-texture.ts` `NEAR_TEXELS`, `rust/src/volume.rs` texture). Direction: the grid's own leaves as bricks in an atlas, with an index texture: full resolution in the same memory.
4. **Tools cannot evaluate converted meshes** (`src/sdf.ts` `sdfFieldAt` is null for them, so Make Panels refuses them). Direction: one field service in Rust that holds the volumes where tools ask.
5. **Export re-tessellates uniformly and chamfers edges.** Direction: simplify by default with features kept (Mesh Master's decimator), and sharpen with the exact near-surface samples.
6. **Settled rebuilds resample the volume at every pose** (blends 0.24 to 1.9 s, cuts 0.22 to 2.8 s). Direction: keep exact near-surface distances in the volume's own space between poses, remesh only the changed region, and spread the work.
7. **Conversion runs on one thread** (0.95 s at 82k triangles, 3.8 s at 300k fine). Direction: convert blocks on the helpers.
8. **A bent import is re-converted at every update.** Direction: bend the sample points instead, where the bend allows.
9. **Detail is fixed at a 96th of the size.** Direction: choose it from the mesh's own features, affordable once storage and display are sparse.
10. **Large exports are mostly sampling** (4.8 s at 300k triangles). Addressed by 1, 6 and 7, and tighter tree queries.

## Since the audit (the same day)

- **One more, found on the way, and the costliest: the worker forgot its volumes between jobs.**
  - The worker hands each result's grid back to the page by transfer, which empties the array the kernel knew the volume by. The next job's copy of the same volume was not recognized.
  - So every job copied the volume in again under a new id and rebuilt its distance BVH. The samples cache is keyed by content, so the samples were still reused.
  - By the code, helpers were also sent every volume again on every job. That part was not measured.
  - The audit's harness called the kernel directly, so it never saw this.
  - The kernel now keeps its own copy of each grid's bytes. Settled updates, measured through the worker's copy and transfer:

    | scene | before | after |
    |---|---:|---:|
    | 300k-triangle torus with a blended sphere | 1.8–1.9 s | 0.27–0.31 s |
    | Suzanne with a blended sphere | 0.23–0.29 s | 0.21–0.22 s |

- **1, in part.** A group tree's blocks are skipped by its own Lipschitz bound, and the rest is split across the helpers. Shells on imports are 1.7× faster on one thread.
- **1, further: a shell's wall held in the grid.**
  - A converted mesh in a Shell is stored with a band deep enough for its wall (the wall, two voxels past it, and the voxel the stored distances fall short of the band, in steps of two voxels, at most 16).
  - The wall's inner surface is then sampled from the grid, not by exact queries. On the icosphere with a wall of 6.4 voxels (band 10):

    | | before | after |
    |---|---:|---:|
    | first settled update | 9.1 s | 1.7 s |
    | with an opening | 10.4 s | 1.6 s |
    | first drag-preview frame | 2.0 s | 0.1 s |
    | conversion, once | 0.95 s | 3.4 s |

  - The inner surface's error on a box rose from p99 0.09 to 0.16 voxel.
- **2.** Fixed.
- **7.** Conversion runs on the helpers.
  - A mesh's block columns are cut into runs and dealt to every core; the runs are joined into the grid one core makes, byte for byte.
  - On 4 cores, the icosphere at band 10 converts in 0.90 s rather than 2.95 s, and the torus in 1.11 s rather than 3.02 s.
  - Helpers are taken within 1 GiB of memory growth together, about 13 times the mesh's bytes each.
  - Those figures were of repeated conversions. A source's first one also decides which of its triangles bound it from outside, and that was most of it: 4.1 s of the torus's first To SDF, repeated by every core, each probe's ray walking the whole tree. Rays now read an index of the tree's leaves by footprint (the same crossings, natively 2.97 → 1.60 s for the torus), and the cores share the decisions. The torus's first To SDF through the helper pool: 6.4 → 3.7 s with 2 helpers, 5.6 → 2.8 s with 3.
- **Found on the way: exports refused for small cutters.** At export a small analytic shape sets the whole lattice's step (28 samples across it). The icosphere shelled with a drilled opening a tenth of its size needed 9.6 million cells, over the mesher's 8 million, and was refused. Such exports now sample the small shapes as a preview does (14 across), and say so; the shelled, drilled icosphere exports in 3.5 s on one thread. The lattice spanning the whole form remains the limit behind this, and behind keys on converted meshes (the limit Panels met, below).
- **4.** Fixed.
  - Tools ask the worker for the field at points (`nv_field_points`, `volumeFieldAt`), combined as an export meshes it.
  - Converted meshes give exact distances to their triangles within the reach a tool asks for, and as deep as a shell's wall needs without one.
  - Make Panels cuts converted meshes, with Butt joints.
- **A limit Panels met: one lattice across the whole form.**
  - A form holding a converted mesh is sampled on one uniform lattice, and a small analytic shape in it sets that lattice's step (1/28 of its size, so it is not lost).
  - For a 4 × 3 × 4 box shelled at its default wall (0.15), registration keys of 0.09 (0.6 of the wall) need about 1.6 billion samples. To fit 1 GiB a key would have to be about four times the wall (0.63).
  - Keys on converted meshes are refused for now, with the reason. They need a lattice that holds samples only near the surface, the storage limit 9 already waits on.

Scripts and raw results: `audit.mjs`, `transfer.mjs` and the `*.jsonl` files of the session's scratch folder (not kept in the repository).
