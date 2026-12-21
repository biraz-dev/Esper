# The cage tool in Esper: a Cage shape

**Approved on its picks, 18 December.** The owner, the same day: "Just go with your recommendations for now. I trust you." and "If something is off, we will adjust it later." All ten questions below are taken as recommended, and each stays theirs to change once they have tried it. Stage 1 is begun on that word.

*18 December 2026. A design note for the owner's approval before any code. The owner has asked to start bringing the cage tool (`cage/`, called "the lab" below) into Esper proper. Numbers marked **measured** were measured on this computer, in Node's WebAssembly (the engine Chrome uses), on one thread, on the lab's own example cages and two made for this note. None was measured on the Chromebook or on any graphics card. Numbers marked **estimated** were not measured. Read it with `cage/PHILOSOPHY.md`: the cage expresses intent, the SDF resolves the form, the mesher resolves the deliverable.*

## In short

**What you get.** A new shape, **Cage**, under Add beside Box and Sphere, with its own row in the Scene list. Start one from one of the lab's four starting forms, or open a cage the lab saved. Select it and its points appear on its surface, as in the lab. Pick them with Click, Box, Lasso or Paint (Paint gives a soft selection), and move, scale or turn them with W, E and R on Esper's own gizmo. Escape returns to the whole cage. The form follows as you drag, and each drag is one Undo step.

Everywhere else a Cage is simply a shape, as a converted mesh is today: blends, cuts, groups, Shell, Field, Scatter, Slice, Bake SDF, Mesh Master and Matrix all take it. (Lattice, Radial and Symmetry take no converted mesh, and so no Cage either: the export says so. Corrected in the build.) **It stays live**: its points are kept, and the form is rebuilt from them whenever they move.

**Stage 1 is only that**: add a cage, move its points, see it drawn, blended and cut, save it, export it. The lab's other tools (creases, extrude, inset, loop cut, grab, brushes, pins, symmetry, bridge, weld) follow in three later stages, in an order you choose.

**What it costs.** A cage is drawn the way a converted mesh is, so a frame should cost what one costs today, however many cells the cage has: about 8 ms of graphics work on your Chromebook, by your Stats in the near/far trial. While you drag, the form updates about 12 to 18 times a second on the four starting forms, and 3 to 23 over the eleven cages, here (worked out in stage 1 from timings outside the browser: the display's textures for each pose, 43 to 337 ms, set the pace; this note's first estimate was 12 to 50, with textures of 2 to 9 ms), and the view should keep turning meanwhile, as the work is on helpers (not measured in a browser). Its fineness follows its size, as in the lab: 0.7 mm on a 100 mm form.

**What reading the code changed.** The lab's distances are true only near the surface: 8 to 13 grid steps out they are up to 42% too large (measured). Esper's blends, Shell walls and display read that far, so stage 1 adds a pass that makes them true; a trial brought them to at most 4% too large. With it, stage 1 is about **3 to 4 weeks** (the earlier guess was 2 to 3) and the whole toolset about **9 to 12 weeks** (earlier 6 to 10).

## Questions for you (all taken as recommended, 18 December)

1. **The name.** Call the new shape **Cage**. Lattice already says "Whole cage" and "Escape returns to the cage"; those become "Whole lattice" and "returns to the lattice", so each word means one thing. (Other names: Subdivision, Sculpt cage.)
   *Recommended: Cage, and the Lattice wording changes.*
2. **How it combines.** A Cage takes part in everything exactly as a converted mesh does, and has the same limits. A drawn form holds three converted meshes or cages before Esper draws it from its mesh instead. Field and Lattice bend a cage as they bend a converted mesh. To SDF is not offered on a Cage, because it is already a distance shape. Bake SDF makes a converted mesh of the form, cages included, as it does today, and the cages stay live. After a Slice, each piece is a whole Cage of its own, and moving a point of one piece leaves the other alone.
   *Recommended: yes to all of it.*
3. **Size, and the two blends.** The lab has no units, and Esper is millimetres. Pick: one lab unit is 25 mm. That brings the Rounded box in at about 36 mm across its points, near a new Box's 30 mm. The lab's Junction blend (0.24, where a cage's own branches meet) becomes 6 mm, the same as Esper's Blend for a new shape. The Inspector shows both: Blend for meeting other shapes, and Junction blend for meetings within the cage. A new cage is placed as any new shape is, On surface included.
   *Recommended: 25 mm per lab unit; both blends shown.*
4. **Which points you hold, and how freely.** Points sit on the surface by default, as in the lab. The lab's On surface switch shows the control cage around the form instead, which reaches buried points. Dragging is free and folds are allowed, as the lab's default and its PHILOSOPHY ask. The lab's Drag Limits switch is not brought over; its README already calls it a candidate for removal.
   *Recommended: yes to both.*
5. **Keys.** Esper's keys keep their meanings everywhere: Q, W, E, R, G, B, H, F, Space, the held X and the held Ctrl+Shift cut tools. The lab's own keys (1, 2 and 3, Shift+E, I, D, O, L, the square brackets and Tab) work only while a cage's points are out, and they are listed in Settings → Hotkeys like every other key. Two of the lab's keys give way to Esper's: its B (box select) to Esper's Box mode, and its G and S (typed moves) to W and E. Loop cut gets a key other than Ctrl+R, because Ctrl+R reloads the page in a browser.
   *Recommended: yes.*
6. **Undo.** One step for each finished gesture (a drag, or a tool applied), all in Esper's one history. The lab's own history list does not come over.
   *Recommended: yes.*
7. **Files.** Esper's project keeps the cage whole, exactly as the lab writes it, so nothing is lost going between the two. Open and Import read the lab's `.esper` cage files, at the size in question 3: Open makes a new scene holding the cage, and Import adds it to the scene you have. Saving a cage back out for the lab can come later, if you want it.
   *Recommended: yes; the way back only when you ask.*
8. **Detail.** Stage 1 keeps the lab's own rule: a grid step of 1/136 of the longest side, or 1/76 of the cube root of the box's volume where that is larger (a compact form: `cage/volume.rs`; corrected in the build, the note first gave 1/136 alone), finer where a part is thin. Smooth curves come out far truer than that spacing. A sharp crease rounds off at about that size, as it does in the lab's exports. A finer rebuild for export alone can follow if creases look too soft to you.
   *Recommended: the lab's rule for now.*
9. **The lab after this.** The lab stays as it is, with its own page and tests, while Esper's Cage catches up. Esper uses the lab's engine and model scripts themselves, not copies, so a fix lands in both. You decide when it retires.
   *Recommended: keep it until Esper's Cage has the tools you use.*
10. **Order of the later tools.** Stage 2 is structure: edge and face picking, creases, extrude, inset, loop cut and slide. Stage 3 is shaping: grab, brushes, proportional editing, pins, symmetry and pivot. Stage 4 is joining: bridge, weld, stroke extrude, tunnels and junctions.
    *Recommended: this order; yours to change once stage 1 is in your hands.*

---

## The technical plan (for the next session)

### 1. What a Cage is, and how it combines

- **In the code, a new kind: `sdf-cage`.** It carries two things. One is the lab's model in lab units: points, cells, creases, junction blend, pins and the rest. The other is the usual transform, which places the cage in millimetres (question 3). Moving, turning or scaling the whole Cage changes only the transform, so the cage is not rebuilt; its grid stays in its own frame, as a converted mesh's does.
- **Its distance comes from a grid, as a converted mesh's does.** So everywhere Esper handles a converted mesh, it handles a cage. Today 63 places in 20 files name converted meshes (`'sdf-volume'`). Each is visited once and moved to one helper that asks "is this a distance-grid shape?". The exceptions are the few places about a converted mesh's source mesh, which a cage does not have: Smooth, Detail, Repair, To SDF, and the exact recheck near the surface from its triangles. A test fails if new code names `'sdf-volume'` outside the helper, so no later feature can forget cages.
  Rejected: making a Cage a converted mesh whose source is a cage. It touches fewer places, but the places about source meshes would then quietly do the wrong thing.
- **How it takes part** (read from the code):

| With | What happens |
|---|---|
| Blend; Add, Subtract, Intersect; hard cuts | As with any shape; a Cage can be the cutter. Needs true distances as far as the Blend reaches (point 2). |
| Groups and their cutters (`rust/src/scope.rs`) | As with any shape: a cutter cuts only its own branch. |
| Shell | Hollowed to the wall like a converted mesh. Reads inside distances as deep as the wall (point 2). |
| Field | As a converted mesh: bent in the meshing helpers before the cuts (`src/modifiers.ts`), with the same limits. |
| Lattice, Radial, Esper's Symmetry | Not taken, as a converted mesh is not: the export says so (`src/volume-source.ts`). Corrected in the build: the note first said they took it. |
| Scatter | The copies share the cage's one grid and one display slot (read from the code: the display counts distinct grids). The lab's own symmetric editing, inside one cage, is another thing (stage 3). |
| Slice | As a converted mesh: two live pieces, each with its own cutter; each piece keeps its own cage (a pick, question 2). The Slice rule holds: nothing lost and nothing added, proved by random search (stage 1). |
| To SDF | Not offered. |
| Bake SDF | A new converted mesh of the form as it looks; the cages stay. |
| Mesh Master, Hollower, Panels, Matrix | They take the form's mesh or its distances, as for any form. Matrix's live preview follows a cage as it changes. |
| Hidden | Takes no part: not drawn, not exported, cuts nothing. One whose form has not been made yet (a project just opened) has no box, so nobody can tell yet what a cutter does to it. A cut or Slice whose cutter would go where it lies (beneath the shape cut, or in a group taken whole) says "Cage 1's form is still being made · Cut again in a moment" (or, while the cage helper cannot make it, "the cage helper could not make Cage 1's form just now · Cut again later") and does nothing, before anything else it would say; it is never said to be hidden, nor is anyone told to show it. Bake SDF and the Hollower wait for its form where their rules meet it, as they wait for one on show, and judge the bake by it (20 December). |
| Its form still being made (a new Cage, a project just opened) | Takes no part yet, and is never called hidden (with the Slice release, 19 December). A cut or Slice that may take it, or whose cutter would cut it once it comes, says "Cage 1's form is still being made · Cut again in a moment" and does nothing; so does the Slice command where the Cage is set to Subtract or Intersect (or held in a null that cuts) and would cut what is sliced, for the pieces are baked without its cut (20 December); Export STL, Mesh Master, the Hollower and Bake SDF wait for it. Export STL and Bake SDF say so while they wait ("Bake SDF · Waiting for Cage 1's form · Escape cancels"), and Escape stops the wait: nothing is written or baked. Escape closes Mesh Master or the Hollower, which stops theirs, and nothing is meshed (20 December). One whose form could not be made takes no part and stops nothing, its eye open or closed; an export or bake that leaves it out says so, whether it goes ahead or not. While the cage helper cannot make a form (in trouble, asked for again after a wait of a second at first, doubling up to a minute), each refusal says so plainly and asks for another try later, not in a moment ("the cage helper could not make Cage 1's form just now · Cut again later"). A bake that may close a cut in such a Cage gives the way out that works at once ("Bake again later, or leave Dent out of the bake: it goes on cutting"); one that would hide such a Cage beneath what it bakes does nothing ("the cage helper could not make Cage 1's form just now, and the bake would hide it unbaked · Bake again later, or take it out of Ball"), and so does the Hollower, while Mesh Master, which hides nothing, opens. Its fillet may grow, as a hidden shape's may (20 December). |

### 2. Its distance: where it comes from, how true it is, what a sample costs

**Where it comes from.** The lab's engine (`cage/`, about 32,700 lines of Rust) turns a cage into a distance grid in these steps:

- It samples the subdivision surface into triangles: 3,072 to 16,640 for the cages measured.
- It takes exact distances in a narrow band about two grid steps wide.
- It blends the contacts between the cage's own branches (the Junction blend).
- It rebuilds sharp creases below a grid step, and gives thin parts a finer grid.
- It decides inside from outside by winding, so folded and crossed cells stay right.

The result is a dense grid of 0.8 to 2.6 million points for the cages measured, spaced 1/136 of the longest side, or 1/76 of the cube root of the box's volume where that is larger. Its surface is the zero of that grid, read between grid points by trilinear interpolation, exactly as the lab draws and exports it.

**Pick: use the lab's engine as it is**, compiled for Esper, with nothing ported and nothing re-derived. It is Rust already, and it builds unchanged with the repository's pinned Rust (measured). Two alternatives were measured and rejected:

- **To SDF on the lab's export mesh** (42,000 to 107,000 triangles) took 228 to 568 ms per change, against the engine's 13 to 47 ms, and it re-derives the form from a mesh.
- **To SDF on the engine's own surface triangles** took 87 to 120 ms, and 597 ms on Crossing, whose branches pass through each other. It also loses what the engine adds: the junction fillets and the rebuilt creases.

Both stay useful as comparisons in tests.

**How true it is (measured).** The table compares the grid with the exact distance to the cage's surface triangles, at 2,500 random points tried around each of eleven cages (those within 13 grid steps of the surface count):

| Distance from the surface, in grid steps | 0 to 2 | 2 to 4 | 4 to 8 | 8 to 13 |
|---|---|---|---|---|
| Outside: largest over-estimate | 0.05 step | 2.5% | 21% (1.6 steps) | 42% (5.2 steps) |
| Outside: average | true | 0.3% | 3.4% | 10% |
| Inside: largest over-estimate | 0.02 step | 1.2% | 12% (0.9 step) | 21% (2.3 steps) |

The inside figures leave out the two cages whose branches overlap, because there the triangles are not the surface. Beyond the band, the engine extends distances by steps along the grid's axes ("Manhattan" steps). These over-estimate, by up to √3 in theory. The lab copes in its own drawing by stepping only 0.565 of the distance beyond the band. That is enough for the lab, but not for Esper:

- **Blends** read distances as far as the Blend reaches. Esper's 6 mm on a 100 mm form is about 8 grid steps, where values run up to 21% high, so a fillet would swell and shrink along a join.
- **Shell walls** read inside distances as deep as the wall. A 5 mm wall (about 7 steps) could come out about 4.5 mm thick in places, and thicker walls would be worse. That matters for firing.
- **The display** steps by distance, so an over-estimate can step through a thin part. The only cure inside the display is to shorten every step, which costs reads on the Adreno.

**Pick: a pass that makes distances true beyond the band.** It runs after the engine on every change. It leaves the engine's own values within 4 grid steps of the surface untouched, to the bit, and carries each near point's closest surface point outward across the grid. (Changed in the build, see "Decided during the build": a dragged cage can leave sheets with nothing inside them, which the pass now measures past; the surface and every value beside it stay to the bit. Changed again in the next round, stage 1c: where a cage's own parts cross, the engine's values within those 4 steps read too deep, so the pass keeps the engine's value, to the bit, only at the corners of the cells the surface crosses, with every sign, and elsewhere in the band only where it lies within half a step of the pass's own reading; the rest takes that reading. The surface stays the engine's; of the eleven example cages, nine export the same to the bit and the others move by at most about 0.04 mm at Balanced and Fine and 0.1 mm at Extra fine, the most where the Crossing's parts cross.) A trial in JavaScript (scratch only, not in the repository) ran on ten cages and was checked against exact distances at grid points:

| Values at 4 to 8 / 8 to 13 steps | Value ÷ true distance | Time, 0.8 to 2.6 million points |
|---|---|---|
| The lab's own | 1.00 to 1.17 / 1.00 to 1.41 | none |
| The pass on the full grid, one round | 0.92 to 1.04 / 0.95 to 1.05 | 62 to 273 ms |
| The pass on the full grid, two rounds | 0.92 to 1.02 / 0.95 to 1.02 | 122 to 507 ms |
| **The pass on a half-resolution grid, one round** | **0.89 to 1.04 / 0.95 to 1.03** | **14 to 61 ms** |

Values below 1 are on the safe side. They come where the cage's surface is not its triangles (junction fillets, pinches), and, on the half-resolution grid, where two parts of the surface are about equally near. **The half-resolution pass is the pick for stage 1**, while dragging and at rest alike. Using one path means nothing changes when you let go. It should be quicker in Rust than in JavaScript (estimated; to measure first in stage 1). If walls or blends show its last few per cent, two remedies can follow: a second round, or closest points taken from the engine's own nearest triangles.

**Cost per sample (measured).** Reading a cage's grid at a point takes about 20 ns, whatever the cage. Esper's own kernel, measured over a million points, takes 10.8 ns for a ball, 26.6 for a box, 40.4 for a torus, 37.5 for a ball and box blended and 72.4 for three shapes blended. So a cage costs the mesher, Matrix and exports about what a box does. Inside Esper the grid will be read through the converted-mesh code, which should cost about the same (not measured).

### 3. How it is drawn

Three ways, judged against the Adreno:

| Way | Per pixel | Verdict |
|---|---|---|
| Work the cage out in the shader | The form is a solved grid, not a formula. Junction fillets, rebuilt creases and winding signs cannot be worked out per pixel, and the subdivision surface alone would mean searching thousands of patches at each step. | Not possible within 5 to 8 ms. |
| Draw the lab's mesh while dragging | Cheap to draw (34,000 to 107,000 triangles, extracted in 5 to 17 ms, measured). But a mesh cannot blend or be cut live with other shapes, and the picture would jump between mesh and SDF at every release. | Rejected. It stays Esper's fallback for a form with more than three converted meshes. |
| **A distance texture in a converted mesh's slot** | One hardware-filtered half-float read per march step, exactly as for a converted mesh. The lab's own GPU preview reads eight unfiltered 32-bit values a step plus a normals texture; Esper's way is the cheaper one. | **Pick.** |

- **Per frame**, the shader work is the same as for a converted mesh. Stage 1 adds no lines to the display's shader, because the cage's grid becomes an ordinary converted-mesh grid. So the shader-size lesson (software WebGL losing its context) is not touched; the bent-group test still runs to confirm it.
- **When it changes**, the cage's grid becomes Esper's near and far textures, as To SDF's grids do. For the cages measured that is 1.5 to 4.9 MB of half floats, well inside the near texture's limit of about 33 million texels. Building such textures took 2 to 9 ms, measured on To SDF grids of the same cages, as first estimated; in stage 1 a Cage's own textures took 43 to 337 ms a pose (55 to 85 ms on the four starting forms), and they set the pace while dragging. They are uploaded once per update while dragging and never while still: when nothing changes, nothing is drawn or worked out. The upload cost on shared memory is to be measured on the Chromebook in stage 1; the fallback is to upload only the part that changed.
- **While dragging**, the engine uses its own quicker preview, exactly as the lab does: a slightly coarser grid when nothing touches and no crease is above 0.6. It settles at release. Half resolution while moving stays Esper's, unchanged.
- **Shading** comes from the distances, as for converted meshes. The lab shades from a stored normals texture instead, so faint grid-sized ripples might show in Esper on gentle curves (compare the converted-mesh facet lesson). That is to judge on screen. The remedy, only if needed, is one normals read at the hit point.
- **Slots:** a drawn form holds three converted meshes. A cage takes one, and its copies share it.

### 4. How it is edited

- **Esper's point editors are the pattern** (Lattice points, and the Poly shape's contour). Select the Cage and its points show. Click and Shift-click pick them. Q cycles Click, Box, Lasso and Paint as it does everywhere; Paint's weights give a soft selection, which stands in for the lab's proportional editing until stage 3. W, E and R work on the selected points with Esper's gizmo, and Ctrl gives planar moves as it does with shapes. Escape returns to the whole cage.
- **The points on the surface** come from the lab's own script, `surface-cage.js`, which needs no page. The cage helper works them out with every update and sends them with the grid. The On surface switch shows the control cage instead.
- **A drag** keeps all heavy work on a helper, never on the page's thread:
  1. The pointer moves.
  2. The cage helper packs the cage and samples its surface (0.1 to 1.3 ms, measured, with the engine doing the sampling as the lab does).
  3. The engine makes its preview build (4.6 to 31 ms).
  4. The true pass runs (14 to 61 ms in the JavaScript trial).
  5. The grid moves to the page as bytes, without a copy.
  6. The page builds the textures and uploads them.

  If the helper is still busy, only the newest pose is worked out; moves never queue. The measured parts add up to 19 to 85 ms here before the textures (the first estimate: about 12 to 52 updates a second); with the textures, measured in stage 1, it is about 3 to 23 (12 to 18 on the four starting forms). The lab alone does 31 to 210. Two helpers could overlap the engine and the pass, since there are cores to spare, at the cost of a second heap (estimated).
- **At release**, the engine makes its settled build (13 to 47 ms, measured), the pass runs, and one Undo step is recorded.
- **Undo**: Esper's history keeps snapshots of the scene. A cage adds its model: a few kilobytes, or tens to a few hundred with the lab's stored charts. Recent grids are kept, as converted meshes keep theirs, so Undo and Redo show at once: those no Cage shows up to 256 MiB (128 MiB in stage 1, as for converted meshes; raised in the next round, when an Undo through ten drags at Extra fine found its last steps' grids made way for).
- **Keys** (question 5):

| Lab key | What it does in the lab | In Esper |
|---|---|---|
| W, E, R | Move, scale, rotate | The same, on Esper's gizmo |
| G, S, then X, Y or Z and a number | Typed move and scale | Not in stage 1; G stays Group |
| B | Box select | Esper's Box mode (Q); B stays the mood board |
| 1, 2, 3 | Point, edge, face | Stage 2, cage points only |
| Shift+E | Extrude faces; crease edges | Stage 2, cage points only |
| I; L or Ctrl+R | Inset; loop cut | Stage 2; loop cut gets a new key |
| D held; [ and ] | Grab the surface; its radius | Stage 3, cage points only |
| O | Proportional editing | Paint until stage 3, then O, cage points only |
| Tab | Switch branch at a junction | Stage 4, cage points only |
| Escape | Cancel, then leave | The same: cancel the gesture, then back to the whole cage |

- **Every new key listener follows the house rules.** It obeys the box rule (`src/box-presses.ts`: a key pressed while a dialog holds the page belongs to the dialog). A held Ctrl+Shift does not interrupt a cage drag. The held X opens the marking menu unless a typed move is under way (stage 2 or later). `scripts/page-keys.test.mjs` shows how to test each of these.

### 5. How it is saved

- **In Esper's project**, the Cage is a new kind in `src/project.ts` and in `rust/src/project.rs` (its list of kinds and its checks). It has a `cage` record holding the lab's model exactly as the lab writes it: points, cells (eight point numbers each), creases (an edge "a/b" and a weight from 0 to 1), the junction blend, pins and the freeform flag. When present, it also holds the stored charts, the frozen skin and the junction widths.
- **project.rs checks the record like every other object**: numbers finite, point numbers in range, eight distinct corners per cell, weights between 0 and 1, sizes within the lab's limits (64 cells, 512 points) and within the file's own. A round-trip test covers Esper's files and the lab's example files: written, read and written again, the file comes out identical.
- **The grid is not saved**, as with converted meshes; it is rebuilt on opening. That takes 13 to 47 ms a cage (measured), plus the pass.
- **The lab's files.** Both programs use `.esper`. Esper tells them apart by the file's format field: `esper.cage` for the lab, `esper-project` for Esper. The lab's own view settings in the file (camera, mode, selection) are not used.

### 6. Code and build

- **The engine is a second crate, not merged.** `cage/` stays a crate of its own (`esper-cage`, Apache-2.0, the same owner as Esper's). Esper's `scripts/build-wasm.mjs` builds it as a second WebAssembly module beside `sphere.wasm`. Neither a merge into `rust/` nor a Cargo workspace is needed, since both crates already use the repository's pinned Rust. Two pieces of code are new: the true pass, as a new file in the cage crate (it reads the cage's grid), and the step that turns a grid into Esper's converted-mesh form, in `rust/src/volume.rs`.
- **Two modules, not one.**
  - `sphere.wasm` stays byte for byte as it is, so every scene without a cage is provably unchanged (by hash comparisons). Corrected in the build: it changed, since the step that turns a cage's grid into a converted mesh's form is Esper's own code (`rust/src/volume/samples.rs`, with guards for the values it keeps in `project.rs`, `volume.rs` and `field.rs`). Scenes without a cage are shown unchanged by their outputs instead (exports, meshing and display data compared before and after), and grids and display textures the browser stored under the old module's digest are made again once, the first time each converted mesh is opened. One change reaches converted meshes on purpose (`src/volume-kernel.ts`): a grid and its triangles handed to a helper again in new arrays, with the same bytes, keep their volume instead of its being dropped and loaded again, so their distances are the same. Before, an export or preview could fail once with "The volume is no longer loaded" after a project was opened again or after a failed job, and every time for a mesh imported twice and converted alike, with a copy, all blended together.
  - The cage module loads only when the first cage appears, on its own helper. The helper's own code and the lab's scripts come with the page's main script for now (57 KB more compressed, about 75 KB in all at start), until the next round loads them only when a Cage is added. The cage module is 1.63 MiB (0.50 MiB compressed) without the engine's optional project parts; Esper's module is 1.85 MiB (0.56 MiB compressed), against 1.79 MiB before the step for cages (all measured).
  - It is built with WebAssembly SIMD, which is standard on x86 and Arm and was 1.6 to 2.1 times faster than the plain build (measured). The plain build is the fallback, as in the lab. Stage 1 checks that the two builds give the same grid to the bit; if they do not, Esper uses one build everywhere. Esper's own kernel is built without SIMD and stays that way.
- **The engine's optional parts.** Stage 1 needs none of the project parts. Measured: the build without them keeps every call that moving points uses. It lacks 16 of the 172 calls, all for later tools: Signed Extrude and pockets, stitched welds and moving junctions. The project parts bring serde and five small companion libraries, all under permissive licences (MIT, Apache-2.0 or the Unlicense; checked). Their notices go into `src/public/licenses/` in the stage that first ships them.
- **Esper's checks.** `npm run ci:checks` gains fmt, clippy and tests for the cage crate. Today the crate has one formatting difference, and clippy's warnings-as-errors fails on two lints in its library (measured). That run stops at the library, so its tests and examples may hold a few more. The lab's own Node tests run in CI too.
- **The scripts are shared, not ported.** These lab scripts run without a page:
  - `cage.js` and `subdivision.js`, measured here running in Node;
  - `project-file.js`, which the lab's own tests run in Node;
  - `surface-cage.js`, and later the tool scripts `symmetry.js`, `edge-slide.js`, `auto-bridge.js` and `surface-grab.js`, which contain no page code (read).

  They are wrapped at build time into a module for the cage helper, with a short TypeScript description of the parts Esper calls. Copying them into TypeScript would leave two versions to drift apart.
- **The editor is rebuilt, not wrapped.** `editor.js` (3,712 lines, 196 KB) is one closure with its own canvas, camera, renderer, keys and history. Wrapping it would put a second program inside Esper. Instead, each tool is rebuilt on Esper's pieces (gizmo, selection modes, keymap, history, panels), and the lab's scripts do the geometry.
- **What remains of `cage/`**: all of it, as the lab, with its page (built by `build.py`), its tests and its review images.
- **Licences**: both crates are Apache-2.0 and have the same owner, so stage 1 adds nothing new.

### 7. Stages, with their proofs and estimates

Estimates are in weeks of work, as the earlier one was: a builder's sessions, with your reviews between stages. Reading the code moved the earlier guess (2 to 3 weeks for the core, 6 to 10 for the full toolset) to 3 to 4 and 9 to 12. There are four reasons:

- the true pass, which was measured to be needed;
- the live chain on a helper, with the textures replaced on every update (a converted mesh is built once);
- the editor cannot be lifted, so every tool is rebuilt on Esper's pieces;
- Esper's proofs take their time: random searches through the page's own export, and the browser suite.

Two things are easier than feared. The engine needs no port and builds as it is. And Esper's converted-mesh path already handles every combination and every display step a cage needs.

**Stage 1: a Cage you can shape (about 3 to 4 weeks).**

What gets built:

- the cage module and its build, the crate passing Esper's checks, and the shared scripts wrapped;
- the cage helper, the true pass, and the grid turned into Esper's converted-mesh form;
- the `sdf-cage` kind: Add → Cage with the four starting forms, its Scene list row, and the Inspector with Blend, Add/Subtract/Intersect and Junction blend; plus the 63 places;
- points on the surface and the control cage; Click, Box, Lasso and Paint; W, E and R; Escape; Undo;
- saving and opening, including the lab's files;
- export through Esper's own path.

How it is proved:

- **Rust.** The pass leaves the engine's values within 4 steps identical to the bit (since the build: the surface and every value beside it, and the rest of the band but for sheets with nothing inside them; since stage 1c: every sign and the corners of the cells the surface crosses, and the rest of the band where it agrees with the pass within half a step). Beyond that, it stays within the measured bounds of the exact distances, on the eleven cages and on random poses (mild ones, as built: on wild poses, with folds, crossings and far spikes, values 4 to 13 steps out can lie well above the bounds; see "Decided during the build"). The test must also fail on the lab's own values and on two wrong passes (one with a direction left out, one that does not carry closest points), as the lesson on testing cures asks.
- **Same results.** The cage module gives the same grid as the lab's build of the same source, to the bit, and the SIMD and plain builds are compared the same way.
- **Node.** Project round trips pass for Esper's files and the lab's example files. A drag makes one Undo step, and Undo brings back the same grid (by hash). Scenes without a cage give the same bytes as before.
- **A random search**, as the mesher lessons ask. Random cages (one to three random points of each moved by at most 8% of the cage's size along each axis: mild poses, folds not ruled out; wider drags are left for later) are blended, cut (hard and soft), shelled and sliced with random shapes. Each scene is exported through the page's own export at every Detail and run through the print check. The failures are counted and listed beside the same scenes with each cage replaced by its own To SDF mesh, and every scene that newly fails is named. Slices are checked for material lost or added, with nothing allowed for noise.
- **Display.** The distances on screen are compared with the mesher's at random points. A cage in a bent group (Field) is drawn without losing the graphics context. One browser test, drawn small. (As built, in Node: the display's near texture, as the page builds it from a Cage's grid, against the mesher's distances at its texels near the surface, on three poses whose engine grids hold sheets (`scripts/cage-sheets.test.mjs`). In the browser, `scripts/browser/cage-display.spec.mjs`: a Cage drawn on the GPU, pushed and turned by a Field, drawn small; CI runs it only with the display comparisons (`gpu_preview`).)
- **On your Chromebook, by your Stats.** Turning with one cage in the scene (expected: about a converted mesh's 8 ms), and the update rate while dragging.

What you would try: Add → Cage → Curled tentacle. Drag a point on its tip. Blend a Sphere into it, cut it with a Line cut and put it in a Shell group. Undo. Save and reopen. Export an STL and run Mesh Master's check. Open one of the lab's example files.

**Stage 2: structure (about 2 to 3 weeks).** Edge and face picking (1, 2, 3), creases (edge weights), Extrude (Shift+E) including inward pockets and cutting through, Inset (I), Loop cut and Slide edges. This stage brings in the engine's project parts and their licence notices. It is proved by the lab's own tests of these operations, run against the shared scripts, and by a random search of random sequences of operations on random cages. Each operation must be accepted or refused as in the lab, Undo must restore the same cage, and exports must pass the print check as often as the lab's own export of the same cage.

**Stage 3: shaping (about 2 weeks).** Grab the surface (D held, with its radius), the Relax and Inflate brushes with Whole model, proportional editing by Surface or Volume, pins, symmetric editing within a cage, the rotation pivot picked on the surface, Preserve Volume, and World or Normal axes. Proved as stage 2 is.

**Stage 4: joining (about 2 to 3 weeks).** Bridge and Auto Bridge, Weld, Stroke extrude (horns and handles), tunnels and junction editing (contact width, weld softness). Proved as stage 2 is, with the lab's Crossing and Open handle examples as fixed cases.

**In all: about 9 to 12 weeks.**

### Decided during the build (18 December, the lead, on the owner's word)

- **The true pass's bounds.** The module builder measured the note's own method (a trilinear read of the half-resolution grid, seeds within 4 steps, one round) at every grid node of the eleven cages, 1.5 to 20 steps out, leaving out fillets, pinches and overlapping cages (where the nearest triangle point is off the engine's surface by over 0.2 step). The value divided by the exact distance came to 0.78 to 1.06 at 4 to 8 steps (820 of 1.9 million nodes outside 0.89 to 1.04) and 0.89 to 1.05 at 8 to 13 (4,453 of 2.5 million outside 0.95 to 1.03). The bounds in section 2 came from about 2,500 random points a cage, which miss these rare nodes. Variants tried did no better at the top: carrying points and reading the nearest reached 1.10. **Pick:** build the note's method as it stands. The test holds the bounds over all nodes, rounded out a little: 0.75 to 1.07 at 4 to 8 steps and 0.85 to 1.06 at 8 to 13. It still fails on the engine's own values (up to 1.28 and 1.46) and on both wrong passes (1.24 and 1.37). The second round is left for later.
- **Sheets with nothing inside them (19 December, the fix builder, after review; its rule replaced in stage 1c, whose pass seeds only where the sign changes along a cell's edge, so that a sheet never seeds, and gives a sheet's values its own reading wherever they lie more than half a step from it).** A dragged cage can leave sheets in the engine's grid where its values fall to nearly nothing with no change of sign: a point pulled into a spike thinner than a grid step, a fold, the skins buried where branches run through each other. The mesher makes nothing of them, but the pass kept their values (they were "within 4 steps") and carried distances out from them, so a ball blended 8 mm off a spike added 78 mm³ of clay, a Shell kept about 250 mm³ of clay round a buried skin (6% of the piece), and the display could stop on them. **Pick:** a sheet is no surface. A seed's closest point counts only with a node of the other sign within the cell holding it or the ring around it; and a value within the band that lies more than 1.5 steps below the distance read past the sheet takes that distance, unless a node beside it (one of its 26) has the other sign. So the surface, and every cell it crosses, stays the engine's to the bit, and so do the eleven cages' bands (measured). Over 300 of the reviewer's random poses and the eleven cages settled and dragged (measured): nodes near zero more than 3 steps from the surface went from 37,345 to 172, values under half the exact distance from 57,622 of 6.8 million sampled to 659, and over-estimates beyond the bounds stayed as they were (3,819 sampled before, 3,813 after); the pass takes about 1.5 ms more (median 12.7 ms against 11.2 in Node). The 172 left lie 3 to 3.6 steps from the surface, where a sheet meets it. A tighter test of the closest point (within 2.25 nodes of the other sign) left 51 but dropped good seeds on a crossed Pinch, raising far values there by up to 9%; a 1-step margin left 8 but changed the Pinched curl's band, which the test of the eleven cages forbids. Both were left.
- **The bounds on wild poses (19 December, the fix builder, after review; measured, not changed).** Over 300 random poses (big drags, folds, crossings, thin cells, far spikes; a reviewer's generator) and the eleven cages settled and dragged, of 6.7 million nodes sampled (every 37th within 20 steps of the surface), 3,813 lie 4 to 13 steps out and above the bounds, in 135 of the 322 cases, the worst at 2.66 times the exact distance. The Rust test's random poses are mild and never fold. Left for a decision: a second round, or closest points taken from the engine's own nearest triangles (section 2's two remedies).
- **Scenes without a Cage (19 December, the fix builder, after review).** Since `sphere.wasm` changed, they are shown unchanged by what they give: `scripts/no-cage-run.mjs` (a reviewer's tool, brought into the repository) writes one tree's answers for seeded scenes without a Cage (Export STL at Detail 1 and 2 and the form whole, the view's meshes settled and dragged, distances at points, the display's programs and textures, the project's text and what opening it gives, the Undo key, visibility and sizes), and `scripts/no-cage-compare.mjs` compares two trees' answers. The tree before the Cage (d10469b) and this branch after review (64743df) gave the same answer in all 1,440 comparisons over 120 scenes (0 different; measured).
- **For the integrator.** Over-estimates of up to about 7% remain 4 to 13 steps out. Check how Esper's display steps through a converted mesh's distances (any factor below 1), and whether a 7% over-estimate there could step through a thin part. Say what you find. If the module builder left the true pass uncommitted while waiting for this answer, bring it in with these bounds: look in its report and its worktree.

### 8. Risks

1. **Integrated graphics.** Drawing should cost what a converted mesh costs, but that is not measured on the Adreno. The new cost is uploading 1.5 to 4.9 MB per update while dragging, through memory the processor and the graphics share. It is the first thing to measure on your Chromebook in stage 1. The fallbacks are uploading only the part that changed, or fewer updates.
2. **Drag speed on the Chromebook.** Measured in stage 1, the textures of each pose set the pace: about 3 to 23 updates a second here (12 to 18 on the four starting forms), worked out from timings outside the browser; the first estimate, before the textures were timed, was 12 to 52. The Snapdragon's cores were not measured. If it is too slow, the levers are, in order:
   - the pass in Rust;
   - the two-helper overlap;
   - the pass at fewer points while dragging. This one would bring back a small change at release, which the lab's philosophy dislikes, so it comes last.
3. **Memory.** The cage helper's heap grew to 205 MB over the eleven cages (measured); it grows to fit the largest and does not give memory back. It is the helper's own heap, so Esper's other heaps are untouched, and it is far below 4 GB. Each cage also holds its grid on the page (5 to 10 MB at full precision) and its textures (1.5 to 4.9 MB), and the recent grids kept for Undo are capped. A scene of twenty cages would hold a few hundred megabytes (estimated).
4. **Exactness for cuts and Slice.** The cage's surface and its inside and outside come from the engine, exact near the surface; the far values come from the pass. Hard cuts share today's print-check failures: about a third of random hard cuts on plain shapes fail today, while the cure is held. So stage 1's search reports cages beside plain shapes rather than promising no failures. A Slice must lose nothing and add nothing, proved by its random search.
5. **Detail.** The lab's step is coarse on a large form: 2.2 mm on a long 300 mm one, and 3.9 mm on a compact one (a 300 mm cube, where 1/76 of the cube root of its volume rules). Smooth forms are fine, but creases soften. The remedy (question 8) is a finer rebuild for export. Twice as fine means eight times the points, about 20 million, taking roughly 0.1 to 0.4 s and about 370 MB of the helper's heap (estimated).
6. **Keys and tools.** The lab's keys meet Esper's (question 5). A held tool must not interrupt another (the Ctrl+Shift lesson), and the box rule holds.
7. **The surface jumping at release.** The lab's quicker preview while dragging is slightly coarser than the settled grid. The change at release is the one the lab shows today. The true pass runs the same way in both, so it adds no jump.
8. **Shading.** Faint ripples are possible from shading by distances alone (point 3).
9. **Two places, one engine.** The lab's page and Esper share the engine and the scripts. A change made for Esper must keep the lab's tests green, and the other way round; both run in CI.

### 9. What was measured, and what was not

**Measured here.** The setting was this computer's processor, with Node 22's WebAssembly (as in Chrome), on one thread, through the shared job gate. Some runs shared the machine with other jobs, so times vary by a few tens of per cent.

- The engine builds with the repository's Rust 1.99.1, with SIMD and plain (23 s), and without its optional parts (1.61 MiB).
- **Eleven cages:**
  - the lab's starting forms Rounded box and Curled tentacle;
  - its examples Open handle, Twin horns, Crossing, Needle, Pinch and Pinched curl;
  - its review cage Concave inset;
  - two made for this note: a 32-cell arch and a 4×4×4 block of 64 cells.
- **For each cage:**
  - the build, cold and warm, with SIMD and plain;
  - a 24-step drag of one outer point, done as the lab's editor does it, then the settle;
  - the export meshes;
  - the cost per sample;
  - the accuracy against exact distances to the cage's own surface triangles.
- Esper's costs per sample (its own kernel, a million points each), and To SDF on the cages' meshes and surfaces.
- The true pass, as a JavaScript trial on ten of the cages.
- The module sizes, the fmt and clippy checks, and the module's calls with and without the optional parts.

| Cage | Cells | Grid points | Settle, SIMD / plain (ms) | Drag update (ms) | True pass, trial (ms) | Export Standard / Fine (ms) | Triangles, Standard |
|---|---|---|---|---|---|---|---|
| Rounded box | 1 | 1.16 M | 16.8 / 26.0 | 15.3 | 24 | 12.6 / 52 | 55,740 |
| Curled tentacle | 9 | 1.34 M | 18.1 / 33.8 | 9.4 | 29 | 9.8 / 46 | 60,328 |
| Open handle | 13 | 1.28 M | 25.8 / 44.5 | 12.8 | 37 | 11.1 / 51 | 77,064 |
| Twin horns | 12 | 1.29 M | 18.7 / 35.9 | 12.1 | 34 | 6.6 / 33 | 42,544 |
| Crossing (6 contacts) | 12 | 1.35 M | 46.5 / 87.5 | 29.0 | 18 | 9.2 / 43 | 58,752 |
| Needle (3 contacts) | 6 | 2.31 M | 22.5 / 35.6 | 24.9 | 61 | 13.8 / 73 | 81,396 |
| Pinch | 1 | 1.16 M | 13.2 / 26.0 | 15.3 | 17 | 8.3 / 36 | 50,360 |
| Pinched curl | 9 | 2.58 M | 30.8 / 53.5 | 32.2 | 40 | 17.1 / 87 | 107,424 |
| Concave inset | 15 | 1.16 M | 13.3 / 25.9 | 4.7 | 15 | 8.8 / 39 | 55,740 |
| 32-cell arch | 32 | 0.78 M | 24.1 / 50.8 | 7.5 | 14 | 5.2 / 23 | 34,236 |
| 64-cell block | 64 | 1.16 M | 23.4 / 40.7 | 10.7 | not run | 8.9 / 41 | 67,968 |

"Drag update" is the lab's own work per pointer move: packing and sampling the cage, then the engine's preview build (or its exact build, where parts touch or a crease is above 0.6). "True pass" is the half-resolution trial in JavaScript.

**Not measured** (estimated, or read from the code):

- anything on your Chromebook or on any graphics card: drawing cost, upload cost, and the update rate there;
- the true pass in Rust, the hand-offs between helpers, and what Esper's converted-mesh code costs to read a cage's grid;
- that Scatter, Radial and Symmetry copies share one display slot (read from the code);
- the finer rebuild for export.

## Stage 1c

The owner's word of 19 December: a Detail setting on a Cage, as To SDF has. Their answers of 20 December ("Please go with your recomendations, I approve them."): a Cage's levels are Balanced, Fine and Extra fine, at To SDF's ratios to its Balanced, with new Cages at Balanced, today's fineness; a Cage at Fine or Extra fine is dragged at Balanced and sharpens when let go; and the single-file preview carries Cages, with one build of the engine (the one with SIMD). Recommended with them, not yet the owner's word: true distances where a cage's parts cross, smoother dragging, cuts and waits that take in only the Cages concerned, a wider random search, and the Cage's code loaded only when a Cage is added. The plan, with what was measured for it, comes into this section with them.

**A Cages line in Stats** (shipped first, on its own, so that the owner's readings can judge dragging while the rest is built). While the scene holds a Cage, Stats (Performance) has a Cages line. It speaks of the Cage selected (the last chosen, of several), or else the one dragged last, or else the first, and says how many there are ('one of 3'). While any Cage is shown, hidden Cages are left out of it, even one selected; with every Cage hidden it speaks of one and adds '(hidden)'. It gives the Cage's Detail (Balanced until a Cage has a level of its own; set in one place, CAGE_DETAIL in `src/main-stats.ts`); the samples of the grid it shows and 'the helper settled it in N ms', the cage helper's own time, without the display's textures made afterwards; or, when it shows no grid of its own, 'its form could not be made' or 'its form is still being made'. During a drag and after it, 'this drag' or 'last drag R new forms a second (N in S s, pauses left out; the helper X ms a pose)': the new forms the screen drew, over only the time the form on screen was behind the hand, so that a pause or a slow hand does not lower it. A press of the gizmo or the Scale slider that moves nothing leaves the last drag as it was. Last, the memory the cage helper holds. Measured in the test browser here, with software graphics, on a Rounded box: about 3 new forms a second, one every third of a second, of which the cage helper took 78 to 122 ms a pose (about 25 ms outside a browser); the rest went on the display's textures and drawing, not timed apart.
