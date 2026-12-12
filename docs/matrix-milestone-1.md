# Matrix, milestone 1: the release classifier and its benchmark

*2026-11-16. Design: `docs/matrix-design.md`, sections 4, 5 and 18. Code: `rust/src/matrix.rs`, `src/matrix-release.ts`. Tests: `scripts/matrix-release.test.mjs`. Benchmark: `scripts/matrix-benchmark.mjs`, figures in `docs/matrix-milestone-1-measurements.json`. Nothing in the app changes yet.*

## What it is

The engine of check A, the surface. For points over a form and many pull directions, it says whether each point leaves the cast along each pull:

- **clear:** releases with at least 3 degrees of draft;
- **low draft:** releases with less;
- **blocked;**
- **unresolved;**
- **not facing:** the point faces away from the pull.

Over all the pulls tested, each point then gets one of the five states of the design note: clear, low draft, tolerated, trapped or unresolved. Where nothing releases a point, its overlap is measured: the smallest sideways shift, square to the pull, that clears its path.

**How it decides** (design note, section 5, as revised). Paths are cast in Rust against the form's mesh at its Detail. The form's own field then:

- places the points and their normals;
- measures the mesh's error;
- marks cells where the mesh lost or added material;
- settles every close call by marching along the path through the field.

## The acceptance criteria

| # | Criterion | Result |
|---|---|---|
| 1 | No false clear | **Met.** None on any test form, nor in 67,016 point–pull pairs compared with the reference on the bust and Suzanne. |
| 2 | False blocks at most 0.5 percent | **Met.** None on the bust or Suzanne. |
| 3 | The sphere | **Met.** Every point releases up or down. Low draft exactly in the band within 3 degrees of the parting line. Nothing trapped or unresolved. With every tested pull, the best two blocks leave nothing out. |
| 4 | The grooves | **Met.** Each groove is trapped where it is, and everything outside it releases. The overlap at every point of the groove is within 0.05 mm, or 10 percent, of the exact value. The 0.2 mm groove is tolerated; the 0.5 mm and 3 mm grooves are trapped. |
| 5 | The fin | **Met.** The mesh was made without the fin, as a coarse mesher might leave it. The lost material was found; the ledge under the 0.8 mm fin is blocked, never clear; the upright fin blocks nothing beside it. |
| 6 | Unresolved is honest | **Met.** No point of the bust or Suzanne is left unresolved. 4 and 10 point–pull pairs were, out of 33,700 and 33,316, and the reference could not settle 11 and 42 of its own. |
| 7 | Same input, same output | **Met.** Identical bytes on repeat runs, split in halves, and split between four workers. |
| 8 | Cancellation | **Met.** A newer revision stops a run at its next chunk, and the module is ready for the next run. |
| 9 | The benchmark | **Recorded below. The speed targets are not met:** the rough pass takes about 0.7 s against 0.1 s, and the fine pass about 1.5 s on four workers against 1 s. |

**What the reference was.** The design note planned points every 0.5 mm and 2,562 directions. That would take hours with the field at 0.9 µs a point. Instead, for each form, 400 of the run's own points were taken. For every one of the 162 pulls each faced, the field itself was marched along the whole path from the same start, with steps half as long as the classifier's. Each verdict was then compared pair by pair.

## The benchmark

*Milestone 1's first figures, before the speed round below.*

Both forms were meshed by Esper's own mesher and measured in this container (four cores, Node, no graphics card): one worker, then four, each worker with its own module.

- **Bust:** eight blended shapes, about 200 mm tall, at the finest Detail; 257,294 triangles. Its field's Lipschitz bound was measured at 1.2.
- **Suzanne:** converted with To SDF at 140 mm across; 287,396 triangles.

| | Bust, rough | Bust, fine | Suzanne, rough | Suzanne, fine |
|---|---|---|---|---|
| Points × pulls | 1,372 × 42 | 12,351 × 162 | 680 × 42 | 6,120 × 162 |
| Mesh error measured | 0.10 mm | 0.10 mm | 0.31 mm | 0.31 mm |
| Checked to (interference tolerance) | 0.15 mm | 0.15 mm | 0.47 mm | 0.47 mm |
| Doubtful cells | 350 | 350 | 24 | 24 |
| Search tree | 353 ms | 298 ms | 461 ms | 415 ms |
| Mesh error, points, doubtful cells | 265 ms | 315 ms | 76 ms | 109 ms |
| Rays | 60 ms | 1,560 ms | 29 ms | 896 ms |
| Settling close calls with the field | 21 ms | 358 ms | 70 ms | 595 ms |
| **Total, one worker** | **0.70 s** | **2.53 s** | **0.64 s** | **2.02 s** |
| Slowest of four workers | 0.71 s | 1.52 s | 1.05 s | 1.05 s |
| Same bytes with four workers | yes | yes | yes | yes |

**Two blocks** (with all 162 pulls tested):

- The bust is released completely by halves pulled left and right, as your Sugar Skull's mould splits down the face. About 1,050 of its points are at low draft, along the parting line.
- Suzanne's best pair leaves 302 points blocked and 4 unresolved. By position, they are mostly at her sides, where her ears are, and at the front, high and in the middle, where her brow and eyes are. Every one of her points is released by some pull among those tested, so more pieces would clear her.

## Where the time goes, and what would meet the targets

The targets were 0.1 s for the rough pass and 1 s for the fine pass on four workers. Here is what costs:

1. **Building the search tree** over 250,000 to 290,000 triangles takes 0.3 to 0.46 s, once for each edit. Natively it takes 78 ms for 131,000 triangles, so most of the WebAssembly time is copying and converting the triangles. That is worth a closer look.
2. **Each worker repeats the preparation:** the tree, the mesh error, the points and the doubtful cells. That is why four workers give 1.5 s, not a quarter of 2.5 s.
3. **The field costs about 0.9 µs a point**, and the fine pass asks for about half a million of them: placing points, measuring the mesh and settling close calls.
4. **The rays** cost about 1.5 µs each, about a million in the fine pass.

**Options**, for you to choose between before stage 1b. My recommendation is the first two:

- **(a) Prepare once and share.** One worker builds the tree, measures the mesh and marks the doubtful cells, then hands them to the others, which only cast rays and settle their share. *Expected fine pass on four workers: about 0.7 s for the bust.*
- **(b) A lighter mesh for the rough pass.** Decimate the mesh with Mesh Master's decimator to about 20,000 triangles, raise its tolerance to match, and check with fewer field points. *Expected rough pass: about 0.1 to 0.15 s.* Its verdicts are marked rough, as the design says.
- **(c) Settle in Rust**, with the field evaluated there and not through the page's wrapper. Worth it only if (a) and (b) are not enough.

These are estimates to be measured, not promises.

## The speed round (prepare once, rough on the preview mesh), 2026-11-16

You chose the two recommended options. Both are built, and measured in the same container (four cores, Node, no graphics card); figures are in `docs/matrix-milestone-1-measurements.json`.

- **Prepare once, share.**
  - One worker builds the search tree, measures the mesh, places the points and marks the doubtful cells (`prepareRelease`).
  - What it makes is plain numbers. Each other worker loads the tree as it is, with no rebuilding, and classifies its share (`classifyPrepared`).
  - Same bytes as one worker: tested.
- **The rough pass on the preview mesh**, the lighter mesh the mesher already makes while you drag, and its verdicts marked rough.
  - Lightening with Mesh Master's decimator was tried first: 8 s for Suzanne's 287,000 triangles, far too slow to repeat for every edit. It also refuses a mesh that is not perfectly closed.

| | Rough, one worker | Rough, four | Fine, one worker | Fine, four |
|---|---|---|---|---|
| Bust (blended shapes; fine 257,273 triangles, rough 54,822) | **0.22 s** | 0.19 s | 2.67 s | **1.74 s** |
| Suzanne (To SDF; fine 287,396, rough 71,130) | **0.21 s** | 0.26 s | 2.00 s | **1.16 s** |
| Nefertiti, your scan (487,354, no preview mesh) | 1.49 s | 1.60 s | 12.5 s | 7.9 s |

Targets: rough 0.1 s, fine 1 s on four workers.

- **The rough pass** is now about 0.2 s for the bust and Suzanne, from 0.7 s. That is twice the target, but quick enough to follow your edits a moment behind.
- **The fine pass** on four workers is 1.2 to 1.7 s, from 1.4 to 1.5 s. Preparing once, about 0.6 to 0.8 s, is now the larger part, since the rays split four ways.
  - Four workers on four cores, with the page's own thread beside them, is the worst case.
  - The Ryzen AI Max has up to 16 cores. The Chromebook's Snapdragon X has more than four.
- **Nefertiti is the slow one.**
  - Her scan has fine surface noise, so many paths graze it closely. Each of those is a close call, settled by marching the field.
  - Her field here is the distance to half a million triangles: about 1,500 field points per second, far slower than a converted shape's.
  - Almost all of her 12.5 s is that settling (8.4 s).

**Nefertiti's scan.** Esper cannot convert it with To SDF as it is:

- it has 5 duplicated triangles, 7 edges shared by more than two faces, and 754 pairs of crossing triangles (two overlapping shells);
- the converter needs a closed mesh;
- Esper's mesh repair stops at 200,000 triangles.

So the benchmark took her as she is, her field the distance to her own triangles. On the classifier she gives:

- 33 of 7,286 points trapped for every pull tested;
- as two blocks, 272 points blocked (3.7 percent), mostly at the front, in the middle.
- Against the reference: no false clear, no false block.

The scan is used outside the repository only; its licence has not been read (the pages could not be reached from here).

**What would bring the fine pass under 1 s,** for a later round:

- spread the preparation over the workers too (the points and the doubtful cells only need the field);
- for a mesh whose field is its own distance, as Nefertiti's here, settle close calls in Rust on the mesh itself;
- and, once the preview is on screen, measure on your machines rather than here.

## Limits found

- **A coarse Detail coarsens the check.** The interference tolerance is never below one and a half times the mesh's error. For Suzanne at the Detail used here that is 0.47 mm, larger than your 0.3 mm allowance. Overlaps within the mesh's error of the allowance are reported as unresolved, not tolerated or trapped. A finer Detail tightens both.
- **Blends make the lost-detail check less sensitive.** Near a blend the field falls short of the true distance, by up to a quarter of the blend's width. The check allows for that, so lost detail smaller than that, close to a blend, could be missed.
- **Points are evenly spaced, not yet adaptive.** A place smaller than the spacing (2 mm in the fine pass) may have no point on it.
- **The Lipschitz bound was measured for the benchmark**, not taken from the display. Stage 1b takes the display's own bound.
