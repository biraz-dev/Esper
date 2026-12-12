# Matrix: where the work stands, and how to pick it up

The handover note for Matrix (piece moulds). Read this, then the newest Matrix entries in [`STATUS.md`](STATUS.md). The design is [`matrix-design.md`](matrix-design.md); milestone 1's report, with the classifier's measurements, is [`matrix-milestone-1.md`](matrix-milestone-1.md).

Updated after each step, so a new session can start at the next one without reading the conversation that came before.

## Done

1. **Design note** (approved, with the user's decisions):
   - registration by the seam's own wave (joggle) with a bearing land; no half balls (they break off in slip-casting plaster);
   - clamp lugs for cheap 2 to 3 inch spring clamps;
   - the mother mould printed as an organic grid, without supports;
   - pouring from above for most forms;
   - overlap as the measure of a trap, with 0.3 mm of slip allowance.
2. **Milestone 1: the release classifier** (`rust/src/matrix.rs`, `src/matrix-release.ts`), its benchmark (`scripts/matrix-benchmark.mjs`), and the seam test kit (`scripts/matrix-seam-kit.mjs`).
3. **The speed round:**
   - the rough pass runs on the preview mesh;
   - one worker prepares and the others share (`prepareRelease`, `classifyPrepared`).
4. **Repair limit:** mesh repair takes up to 2,000,000 triangles, for scans.
5. **Stage 1b: the live preview, from two blocks to twelve pieces.** The **Matrix** button and the pieces slider sit under draft Analysis.
   - While it is on, every edit is checked again on Matrix's own worker: a rough pass after 250 ms of stillness, then a fine pass.
   - The GPU display colours the form by piece (blue and clay for the two blocks' halves, then ten more colours), tints low draft amber, stripes trapped areas, dots tolerated ones and stipples unresolved ones.
   - A line at the top of the view gives two blocks first, then the best found.
   - An arrow shows each piece's pull.
   - The slider starts at the fewest pieces found that leave nothing trapped. Every budget from 2 to 12 comes back with each check, so the slider needs no new one.
   - Files:
     - `src/matrix-job.ts` (worker side: two blocks, every budget, judging, labels);
     - `src/matrix-pieces.ts` (the pieces engine: greedy pulls, labels balanced against seams, physical pieces, joins to each budget);
     - `src/matrix-preview.ts` (page side);
     - `src/sdf-raymarch.ts` (analysis mode 3, `pieces()`; the palette is `MATRIX_PALETTE` in `matrix-pieces.ts`);
     - wiring in `src/main.ts`.

6. **The speed step:** the fine check's rays and overlaps are shared with the Matrix worker's helpers.
   - `src/matrix-release.ts`: `MatrixSpread.open` gives a `MatrixShare` (closed at the pass's end); `castRays`, `settleRays`, `deal`, `overlapsHeld`, `savedMesh`.
   - The rough pass's mesh is twice as coarse (`ROUGH_COARSER` in `matrix-job.ts`); passes of 6,000 points or fewer stay on one worker.
   - A fine pass is given up when an edit begins (`SDFRunner.abandon`, through the worker's queue).
   - `src/chunk-worker.ts` and `src/chunk-helpers.ts`: the helpers' side (`matrix-load`, `matrix-rays`, `matrix-overlaps`, `matrix-release`).
   - `rust/src/matrix.rs`: `nv_matrix_task_pairs` and `nv_matrix_settle`, so a class table cast on one instance is settled on another.
   - The spread path must give the same bytes as the plain loop in `classifyPrepared`; the tests compare them.
   - Stats has a **Matrix check** row; the line carries `data-ms`, `data-helpers` and `data-timings` for tests and diagnosis.
   - The line's wording is `src/matrix-line.ts`.

7. **Stage 2, first step: a pull turned by dragging its arrow.**
   - Press an arrow's head and drag: the head follows the pointer, turning about the arrow's base. Shift snaps to the square directions and the 45-degree steps. Escape gives the pull back.
   - The two blocks stay opposite (either arrow turns both); a further piece turns on its own. A turned arrow wears a collar. **Propose again** forgets the turned pulls.
   - While dragging, the arrows and the low-draft tint turn where they stand; rough checks follow one another; the fine check runs on release.
   - A turned pull is a **pin**: `MatrixPins` in `src/matrix-pins.ts` (`parting`, and `pieces` with a direction and the place its arrow stood). Pins go to the worker with the request, are added to the tested pulls, and are kept by the pieces engine (`pinned` in `matrix-pieces.ts`: the largest piece of each pinned pull is never joined away).
   - Each piece has a **role** in the result: 0 and 1 the two blocks, 2 + n the user's n-th pull, -1 Matrix's own.
   - One undo step a drag; saved with the project (`matrix` in the extras, checked in `rust/src/project.rs`).
   - Files: `src/matrix-arrows.ts` (the geometry of taking and turning a head, heads the form hides), the drag in `src/matrix-preview.ts`, wiring in `src/main.ts` (the drag counts as a gesture).
   - A turned pull keeps its direction in the room: it does not turn with the form.
   - The drag's state is small but easy to break: `drag` (a press; `turning()` once it has moved), `fresh` (one of Matrix's arrows just taken up, until an answer asked for after that), `standIn` (the piece an older answer still shows for it). `scripts/matrix-preview.test.mjs` drives it with answers landing at awkward moments; run it after any change there.
8. **A dark line where two pieces meet.** `labelsOn` in `matrix-job.ts` sets `BORDER` (bit 7) on a label whose cell touches another piece's; `matrixSeam` in `sdf-raymarch.ts` draws the line along those cell faces, reading neighbours only in marked cells. A label is now `BORDER | (state << 4) | piece`; 255 is still "no surface near".
9. **One piece alone, and Look along pull** (step 1 of the user's X-ray idea).
   - A click on an arrow's head, or a Piece chip, singles the piece out: `solo` and `soloIn` in `matrix-preview.ts`; the display fades the rest (`matrixSolo` in `sdf-raymarch.ts`, `solo` in `PiecesShading`).
   - `MatrixArrangement.shapes` (from `judge` in `matrix-job.ts`): each piece's extent across and along its pull, lowest draft, share held back. `acrossPull` in `matrix-pins.ts` gives the screen's right and up for a pull; `pieceLine` in `matrix-line.ts` words it.
   - `view.lookFrom` (`view.ts`) is the camera move, named "Along pull".
   - The line's `covers` now include `#tool-context` and `#view-cube`.
10. **Paint** (stage 2): with a piece singled out and Paint on, a drag over the form gives that surface to the piece. (Shift rubbed out until item 16.)
   - `MatrixStroke` and `paint` in `matrix-pins.ts` (role, radius, flat points; in the room); checked in `rust/src/project.rs` (`MATRIX_STROKES_LIMIT`, `MATRIX_STROKE_NUMBERS`).
   - `paintedPulls` in `matrix-job.ts` gives each surface point its painted pull; `forced` in `matrix-pieces.ts` holds it there (`FORCED` in the label costs and in `joinDown`'s sums); the two blocks honour it too.
   - The brush is in `matrix-preview.ts` (`painting`, `stroke`, `beginStroke`, `extendStroke`, `endStroke`, `showBrush`); the surface point comes from `selection.surfaceAt`.
   - Paint held comes before release when arrangements are compared (`broken` on an `Arrangement`: painted points not in their piece), in `arrangePieces` and in both "never worse than a smaller budget" loops of the job. A dab too small to be a piece is not held (`labelled` in `matrix-pieces.ts`).
   - A take-up given back after an answer knew of it is remembered as `returned` in `matrix-preview.ts` (the mirror of `fresh`), so the piece stays singled out.

11. **Merge and Lock** (stage 2): with a piece singled out, Merge then another piece gives that piece's whole surface to it; Lock keeps a piece through Propose again.
   - `fillStrokes` in `matrix-pins.ts` turns a piece's labels into strokes (large cubes away from other pieces, two-cell cubes beside them; `inset` for a lock). `locked` on the pins, checked in `rust/src/project.rs`. `withoutPieces` removes pulls and renumbers; `lockedOnly` is what Propose again keeps.
   - In `matrix-preview.ts`: `claim` (shared with the brush), `merge`, `toggleLock`, `unready` (both wait for a settled fine answer), `rerole` with `removed` (here) and `renumbered` (after an undo), `roleShown`.
   - `pullsKey` is what a check depends on; `pinsKey` adds the locks (history).

12. **Draw a seam** (stage 2): Seam on, a drag over the form draws a line no piece runs across; Shift and a drag removes; a piece it divides is two.
   - `seams` on the pins (`MatrixSeam`, `MOST_SEAMS`), in `pullsKey`, checked in `rust/src/project.rs`.
   - `seamCuts` in `matrix-job.ts` (the pairs a seam parts, and the line as taken, returned as `result.seams`); `cut` in `PiecesInput` and `neighbours(points, reach, cut)` in `matrix-pieces.ts`; cut pairs left in one piece count in `broken`; `fewest` honours what the user set.
   - The pen in `matrix-preview.ts` reuses the brush's `stroke` (`stroke.seam`), with `beginSeam`, `seamsAway`, `penStep`, `trace` and `drawSeams`.

13. **Holds and stray marks** (stage 2, section 12 of the design note, first form): what is set on a shape goes with it; what is left off the form is shown and cleared.
   - `MatrixHold` (`hold: { on, at }`) on pulls, strokes and seams; `carried()` in `matrix-hold.ts`, called from `observe()` in `matrix-preview.ts`; `shapeAt` and `place` in `main.ts`.
   - `adriftPaint` and `seamCuts`' `adrift` in `matrix-job.ts`, returned as `result.adrift`; `adrift()`, `strayWords()`, `showStrays()` and the Clear stray marks button in `matrix-preview.ts`.
14. **A pull of the user's belongs to one piece, and follows its paint** (stage 2, after the first try on the live site): two patches of one direction are two pieces, each taken up on its own; a pull taken up by painting turns to release what is painted, until its arrow is dragged or the piece locked.
    - `matrix-job.ts` (`pieceRoles`, `ownPulls`, the follows step and `pulled`), `matrix-preview.ts` (`claim`, the write-back), `follows` in the saved format.
15. **Simpler pieces, a harsh red, smooth borders** (after the same try): a further piece takes only what the two blocks cannot release; a hole a pull half draws stays one piece; a block's thin tongue beside a piece goes to the piece; paint a pull cannot release is drawn harsh red; the border between pieces is a smooth line.
    - `matrix-pieces.ts` (`SIMPLE`, the open points, `TIDIES`, the pairing of small patches), `matrix-job.ts` (`OVERPAINTED`, `edgesOn`: a byte beside each label that the display blends), `sdf-raymarch.ts` (`pieces`, one blended read near a border).
    - The label texture is twice the grid's depth: labels in the first half, the border bytes in the second (the shader has no sampler to spare).
16. **Paint only adds** (the user's rules): a stroke is its pull's wherever it is (parts of one piece, red where the pull cannot release it); Shift and a stroke begins a new pull; Ctrl and a click paints for another piece; Shift and a click on an arrow joins pieces; no rubbing out. The View panel can be kept open. What is set on a shape goes with it when the shape is deleted (`carried()` in `matrix-hold.ts`), and marks a fine check finds off the form go at the next frame at rest (`sweep`, `withoutStrays()` in `matrix-preview.ts`); nothing is shown of them.
    - `matrix-pieces.ts` (`mine`, `parts`, `pieces()` in `joinDown`), `matrix-job.ts` (`united`, `pieceRoles` by nearest point, the `fewest` rule with paint), `matrix-preview.ts` (`begun`, `pieceAt`, `pending`), `workspace.ts` (`#view-keep-open`).

## Next

The design note's stage 2 and later (section 18). Each is the user's to start:

- **More speed**, if the user's Stats ask for it. The parts of a fine check not yet shared, largest first:
  - the preparation (search tree, points, doubtful cells): 0.3 to 0.4 s;
  - choosing the pieces (`matrix-pieces.ts`, plain TypeScript): 0.1 to 0.2 s;
  - meshing: 0.1 to 0.2 s for primitives, over a second for bent and converted forms.
  - A fine answer also waits for the rough pass first; going straight to the fine pass when the last one was quick is a design question for the user.
- **Step 2 of the user's X-ray idea, proposed and waiting for solid pieces:** a slider that pulls every piece out along its arrow, like an exploded drawing. A true see-through X-ray from any angle was held back as heavy for integrated graphics.
- **Adjusting (stage 2), the rest:**
  - points pressed back onto a surface that has changed shape, and a repair list to step through (design note, section 12): holds and stray marks are the first form of it;
  - the parting of the two blocks turning with the form (a pull of the user's now turns with its shape; the parting stays put in the room).
- **Check B:** solid pieces checked as solids.
- **Then:** the seam lines and their joggle, the plaster walls, the mother mould, and the moulds of moulds.
- **Open questions for the user**, which hold some of these back:
  - the smallest plaster wall, which also sets the smallest piece (about 15 mm square today);
  - the draft angle (3 degrees today);
  - the results of the seam test kit.

## Known limits now

- **The fine pass** is shared with up to 7 helpers; the rough pass runs on one worker (0.3 to 0.6 s for primitives here). STATUS has the measurements. On the user's Chromebook (their Stats, Suzanne): rough 0.05 to 0.17 s, fine 0.66 to 1.18 s with 6 helpers.
- **A turned pull can cost a piece:** it is kept even where Matrix would have chosen otherwise, so the fewest pieces found can go up by one.
- **Bent forms** (Field, Lattice) take about 2 s even for the rough pass.
- **A form in more than twelve separate parts** gets two blocks only: separate bodies are never joined into one piece.
- **The line names a shape** only for SDF primitives.
- **Converted meshes:** their fine pass is the slowest; Nefertiti's raw scan took 7.9 s on four workers in the benchmark.
- **Only the GPU display is coloured.** With Draw meshes on (Settings → Troubleshooting), the line says to turn it off.
- **Check A only:** the line says "solid pieces not yet checked".

## How to resume

- The branch for each session is set by the session. Restart it from `main` after each merge (CLAUDE.md, "How work ships").
- Matrix's tests:
  - `node --test scripts/matrix-release.test.mjs scripts/matrix-pieces.test.mjs scripts/matrix-job.test.mjs scripts/matrix-pins.test.mjs scripts/matrix-line.test.mjs scripts/matrix-preview.test.mjs` (about a minute);
  - `scripts/browser/matrix.spec.mjs` in the browser suite.
- The benchmark: `node scripts/matrix-benchmark.mjs --forms bust,suzanne --passes rough,fine`.
  - Nefertiti stays outside the repository; her licence was not read.
  - Pass her file with `--nefertiti <path>` if the user sends it again.
- Every change gets a STATUS entry, newest first, in plain British English.
- The user's open decisions are listed at the top of `STATUS.md`.
