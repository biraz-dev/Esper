# Sliced pieces stay apart: the two pieces of a Slice never blend with each other

Decided by the owner on 13 December: **"other pieces blend as before but the two that were sliced dont. Option 1."**, and on the picks proposed with it, **"Go ahead on your picks, note first"**. On 14 December they settled the open pick on exports: **"keep the two pieces seperate. As longs as the verticies don't weld, I can seperate them in printing slicer"** (pick 4, below). This is that note: what the rule means, what you will see, what is still to pick, and how it will be proved before it ships. Nothing is built yet, and nothing in it has been run: where it says "to measure", it has only been read from the code.

## What you reported, and what it was

You sliced a hollowed converted form (the funky slice) and saw a shelf across it at the cut.

- A Slice leaves two pieces in the same place, each a live form with its own cutter. The engine took them for two shapes that touch and blended them into one, with the form's own Blend. Yours is 16.5 mm (Bake SDF gives a baked form the largest Blend of its shapes).
- A blend between two faces that touch raises a welt along the cut, a quarter of the Blend high (4.1 mm here), and a collar inside the hollow. The exported mesh has it too.
- Measured on your project: the pieces alone hold 4,330 and 12,956 mm³, 17,286 together, exactly the form before the Slice. Shown together they measured 28,943 mm³.
- Either piece shown alone is right. It needs neither a converted mesh nor a wall: any blended form whose two pieces stay in place gets the welt. It is the item "sliced pieces should not blend with each other", open since Slice was built on 13 November.
- The display drawing the funky slice's other piece wrongly is another fault, in hand on its own; this note does not cover it.

## The rule

- **A Slice marks its pieces as belonging together.** Nothing shows the mark: no new row in the Scene list, no new setting.
- **Pieces of one Slice never blend with each other**, wherever they stand. Where they touch or overlap they join plainly, with no rounding between them.
- **Each piece still blends with every other shape exactly as before.**
- **Slice a piece again** and the new piece carries the same mark: all the pieces of the original stay apart from one another.
- **It lives in the Slice**, not in a general "don't blend" group. Add, Subtract, Intersect and groups stay as they are. A general "keep these apart" group could still come later.
- **No more work per frame than today.** The engine joins the pieces plainly first, then blends that with the rest: the same shapes are read, and one blend fewer is worked out.

## What you will see and do

- Slice as now. Straight after, the form looks as it did before the Slice: no welt, no collar. This has been tried on your project by setting both pieces' Blend to 0, which joins the two exactly as the rule will: the welt is gone, and the two together measure 17,284 mm³ against the form's 17,286. Where the other 2 mm³ went is the first thing to measure.
- W pulls the selected piece away, and each shows a clean cut face. Push it back and it closes with no ridge, at any distance (today the welt returns as soon as the two are within a Blend of each other).
- A third shape that blends into both pieces blends as before.
- **In place, everything on the outside is the form before the Slice. Two things that work on the inside see two pieces**, as they will once one is pulled away: a Shell group that holds both, and a cutter with a Blend that crosses the cut (picks 5 and 6).

## The picks

| | What | State |
|---|---|---|
| 1 | **Copies.** Copy both pieces together and the copies stay apart from each other, but blend with the originals like any other shape. | decided |
| 2 | **Slices made before this ships** are not marked. Slice again, or set Blend to 0. | decided |
| 3 | **A tick to let a piece blend with its other side again**: not until asked for. Until then, a copy of one piece pasted alone is an ordinary shape: paste it and delete the piece. | decided |
| 4 | **Exporting both pieces together while they touch.** Today: one solid, with the welt and the collar. With the rule: **two solids in the one file, each closed across its cut, and no corner of one joined to the other**, so a slicer can take them apart (the owner, 14 December; the note had recommended one solid). The export line says so ("two sliced pieces touch and are written as two solids"). See "What changes in exports". | decided |
| 5 | **A Shell group that holds both pieces** hollows each as a solid of its own: each gets its wall across its cut face, and in place the two walls stand back to back across the hollow. It is so today wherever the Blend is under four times the wall. Pick: **leave it**; it is what you get once a piece is pulled away, and it agrees with the owner's "keep the two pieces seperate" (taken as accepted with pick 6; theirs to change). A form hollowed first (a shape with a wall of its own, as the Hollower's Bake SDF gives; a hollow baked into a converted mesh; a Shell group of several shapes sliced whole) shows the open ring at the cut and its hollow runs through. | new, with a pick |
| 6 | **A cutter with a Blend that crosses the cut** rounds each piece's own edge, so a fine V runs along the cut inside its fillet. Hard cuts (everything the cut tools make) leave none. Pick: **leave it**, for the same reason. | new, with a pick |
| 7 | **A piece moved a hair, turned or scaled**: the two are plain solids. A gap shows as a gap, an overlap joins with a crisp edge, no welt at any distance. | new, follows from the rule |
| 8 | **A piece hidden or deleted**: the other is alone, exactly as today. Its mark stays and does nothing; Undo brings the pair back. | new, follows from the rule |
| 9 | **Grouped (G)**, alone or with its other side: stays apart. A piece dragged into a Shell group, or a group with a cutter of its own, that its other side is not in counts as part of that group, and the group blends with the other side like any shape. Ungroup a group a Slice made and its shapes are ordinary again (and its cutter cuts everything at that level, as today). Pick: **leave all three**. | new, with a pick |
| 10 | **Bake SDF** of both makes one form as it looks, whole, with no mark. The **Slice command** that bakes two meshes and **Make Panels** make meshes, which never blend. A **later Line cut across both** holds them in one group, where they stay apart. A **Field or Lattice** bends both as today. | new, nothing to pick |
| 11 | **A fine line where the cut meets the surface** may show, on screen and in the mesh: the shading and the mesher both look a hair inside the surface there. To measure first. Pick: **none in the export** (the mesher is given the care it needs before this ships); on screen it is yours to judge once seen. | new, with a pick |

## What changes in exports

**Built on 14 December (Export STL only; Mesh Master, the Hollower and Bake SDF still take the form as drawn):**

- **Both pieces exported together are separate solids in the one file.** Each piece is meshed as the form is drawn, cut at its side of the Slice: its job holds the whole form, every shape in its place in the fold (so each fillet takes the Blend it is drawn with), and one hard cut more, after all else, that keeps the piece's side. A hard cut is the larger of two distances, so away from the cut the piece's triangles are the drawn form's own, to the bit, and the pieces' sides meet at one cut with nothing left out and nothing in both: each pair of cutters a Slice made stands for one cut, the pair's first. (Until 14 December each later piece was meshed alone, without the other piece's shapes: Blend carries forward through the fold in the order of the shapes' ids, so a fillet near one piece could take another Blend than drawn, up to 3% of the volume beside it; the reviewer's finding.) Where the sides cannot be told (a piece turned or moved more than a hundredth of its cutter's size while it still touches the other, a cutter deleted or hidden, a bent cutter standing for a pair, solids copied or bent differently after meshing), the form is written as one solid, as drawn, and the line says " · Sliced pieces whose cut could not be followed are written as one solid, as drawn". The first piece is written as it is meshed, to the bit. The pieces' meshes have nearly all their corners on the shared face in the very same places, and a slicer makes one corner of those, so each later piece is **set back 0.01 mm**: every corner of it that lies within 0.005 mm of a corner of an earlier piece moves a hundredth of a millimetre into its own piece, square to the cut (at the rim of the cut, along the form's own surface; at an edge of a Poly cut, along the mitre). Nothing else moves, but a corner beside one that moved follows it where its triangle would fold. The cost at the cut: that piece's cut face stands 0.01 mm back (up to 0.03 mm at a corner of the cut).
- **The export line says so**: "2 sliced pieces written as 2 separate solids, set 0.01 mm apart at the cut". The words are the owner's to change. It counts the solids the file holds (15 December, the second review): a piece whose side of the cut holds nothing (two Slices side by side across a ball leave pieces beyond both cuts empty) is left out of the file and was still counted, "8 sliced pieces written as 8 separate solids" for a file of 4; with fewer than two written it says nothing of separate solids. Mesh Master and the Hollower, which refuse sliced pieces handed over together before anything is meshed, still count the pieces as the Scene list shows them ("8 sliced pieces are here together").
- **A third shape that reaches both pieces** keeps them one form: one solid, as drawn, and the line says "Sliced pieces that another shape joins are written as one solid". It is judged by each piece's own reach: the box of a shape outside the piece, grown by its Blend, against the cutters that bound the piece (one that keeps it, Intersect, must meet that box; one that takes it away, Subtract, must not hold it wholly inside). So a handle blended into one half joins that half alone, and the pieces stay two solids. Where that cannot be told (a Poly slice's outline, judged by its box; a bent shape or cutter), it is judged as the mesher groups shapes, by their boxes grown by the Blend, and a shape that only comes near the form's box joins them.
- **Pieces that one exported instance shows together** stay one solid, as drawn.
- **No piece leaves Esper open** (15 December). Two causes of open pieces were found and cured: sharpening at a piece's cut could leave a fin (two triangles on the same three corners, facing opposite ways), now dropped as a converted mesh's export drops them; and where the pieces stand a hair apart, a piece's cut face, drawn by the other piece's shapes, was moved into the piece through another frame, its corners up to 0.00003 mm off the rest, more than the writer joins. It is now taken by the piece's own copy of those shapes where one stands in the same place, and its corners are snapped onto the piece's within a hair. Then every solid of a parted file is checked closed by itself, before it is set back (corners with the same numbers are one, and every edge is met once each way); if any is not, the form is written again whole, as drawn, and the line says " · Sliced pieces that would not close as separate solids are written as one solid, as drawn". The words are the owner's to change. Over the count below, run on to 1,400 random sliced scenes, open solids went from 6 to none. The check fired in 3 of the 1,400: in one the parted file had a seam left 0.000008 mm open in a small piece; in the other two the form as drawn is itself open, the mesher's own fault and not the Slice's, so writing it whole gains nothing there.
- **A form sliced in place is meshed as finely as before the Slice** (15 December). The mesher samples a form inside its shapes' boxes, grown by the largest Blend where shapes may blend, and the larger the box the coarser its step. The two pieces counted as two shapes, so a single shape sliced in place was sampled in a box grown by its Blend: the reviewer's torus of Blend 12 mm came out as 10,984 triangles against 29,288 unsliced. Pieces of one Slice never blend with each other, so where every shape of a form is such a piece the box is the form's own, for what leaves Esper (the view is unchanged). That torus is now 29,288 triangles and 13,390.7 mm³, the unsliced torus's own; a form of more shapes is meshed as before. A converted shape the same (15 December, the second review): alone and cut by nothing it is sampled in its own frame, turned and moved with it, and its pieces were sampled in the world's frame in a box grown by the Blend, so a turned one came out half again as coarse (lone converted shapes of Blend 6 to 12 mm: 112,462 to 163,276 triangles against 253,392 to 356,916 unsliced). Its pieces in place are now sampled in its own frame, their cutters brought into it, on the lattice it had unsliced: away from the cut, every triangle is the unsliced shape's, to the bit. Pieces a hair apart, or bent, keep the world's frame, in a box no longer grown by the Blend.
- **Counted through the page's own export** (400 random sliced scenes at 40 times the test size, forms of some 60 to 160 mm; `scripts/slice-two-solids.test.mjs` holds the tests; counted again after the cut tools' cure and each piece judged by its own reach): 194 scenes were not parted and their files are the same to the byte as before; 203 were parted into 474 solids; 3 could not be exported before or after. In 110 scenes a shape joins the pieces into one solid (113 before each piece was judged by its own reach; 2 of those now part, and a third that was joined parts after the cut tools' cure). No corner of one solid lies within 0.005 mm of a corner of another; none is open; read as a slicer reads a file (corners that coincide made one, exactly and within 0.005 mm) every file comes apart as its solids. Mesh Master's print check passes 298 of the 459 solids that could be judged, against 307 of the same pieces exported alone: 13 fail that passed alone, in 12 scenes (a few crossing triangles or one sliver beside the cut), 4 pass that failed. The larger number is not new: **a third of sliced pieces fail the print check alone today** (152 of 459), from the cut itself, which is the cure for plain cuts that waits. The form as drawn, which is what both pieces together exported as until now, passed in 143 of the 203 scenes.

What the note said before it was built (read from the code then; the proof is now the one above, not "the two single exports joined, to the byte", because of the set-back):

- **One piece selected**: as today, to the byte. Export meshes a selection on its own, and a piece alone never meets the new rule.
- **Both selected, or nothing selected with both shown, while they touch**: today one job meshes them as one form, so the file holds one solid with the welt and the collar (your 28,943 mm³). With the rule it holds **two solids, each the form as drawn on its side of the cut** (first planned as each piece exactly as it exports alone), one after the other, their cut faces lying on each other (pick 4, decided). What that asks of the export, none of it built:
  - **Each piece of a set is meshed on its own**, as a selection of one is today, and the results are written one after the other. The proof is simple and strict: the file is the two single exports joined, to the byte.
  - **Nothing may join a corner of one piece to a corner of the other.** An STL holds no shared corners, but Esper's own steps join corners that lie in the same place: the clean-up before writing (`stitchTriangleSeams`), Mesh Master's cleaning and decimation, the Hollower, and Bake SDF, which all start from the export. Each must take the pieces one at a time. To measure first: which of them join across two solids today.
  - **The print check judges each solid on its own**, and Mesh Master's line says how many there are. Judged as one mesh, two faces lying on each other read as crossings.
  - **Stats' volume** adds the two.
  - **A third shape that blends into both pieces** makes them one form, which cannot be written as two: then the file holds one solid, as drawn, and the export line says so. This is a new pick, the session's, and the owner's to change.
- **Both, pulled apart**: two solids, each as it exports alone. Today they bridge until they are a Blend apart.
- **The display and everything inside Esper** still join the two pieces with no blend (the rule above); only what is written out keeps them as two.
- **Scenes with no marked Slice**: the same to the byte.

## How this differs from the Slice rule that failed in November

- **November's rule judged what the copy holds.** It left shapes out of the copy where it judged them beyond the cutters' reach, from boxes, blends, bends and stretches. It failed review seven times, each time on such a judgement wrong in one scene: a Field or cutter left out with the shape beneath it; a far shape joining copied shapes of different blends; a stretched or turned shape whose blend reaches farther than its box; Smooth's rounding past a mesh's box; last, a small ball a Field carries across the line. A wrong judgement loses or adds material.
- **This rule judges nothing and leaves nothing out.** Both pieces hold what they hold today, and a piece alone is worked out exactly as today. One thing changes: two marked pieces join without a blend instead of with one. It reads a mark, not a distance.
- **A side effect to confirm**: what lies beyond the cutters' reach is in both pieces (the second saucer). In place today the two saucers blend into one a quarter of the Blend fatter; with the rule they are one saucer. Pulled apart there are still two, the lesser fault, unchanged.
- **Which of the failing scenes bear on it**: those with a Field or Lattice (bent shapes are worked out by the helper workers, which must apply the rule exactly as the other evaluators do); a group shared with far shapes (the mark sits on the group); shapes of different blends (the joined pieces carry the largest Blend inside them, and stand in the fold where the first piece stood); a shape with a wall of its own, and a Shell (pick 5). The scenes about reach do not bear on it, as nothing is judged by reach; they go into the search all the same.

## For the next session

### Where the mark is stored

- **`sliceId`**, an id, the same on every piece of one Slice, on each piece's top object: the shape or group Slice puts its cutter beneath (`parent` and `piece` in the cut tools' `onCommit`, `src/main-tools.ts`). It sits in `userData` beside `parentId`, not in the SDF settings: the top object is sometimes a group, which has none.
- A piece that already has one keeps it and hands it to its new other side. Slice's own copy keeps the marks inside it as they are. Every other copy (paste, Shift+drag, Emboss) deals fresh ones, one for each old one, in `relinkCopies` (`src/object-copies.ts`): pick 1.
- Read and written like `instanceSourceId`: `src/scene-state.ts` (capture and restore, so Undo and its key take it), `src/project.ts` (the row's type), `rust/src/project.rs` (an id, written only when present; without this, saving drops the mark and the welt is back on opening), and the two lists of settings that count as a change of scene (`src/preview-memo.ts`, `src/progressive-sdf.ts`).

### How the engine reads it

- **`sdfScopeGroups`** (`src/sdf-scope.ts`): a marked object is a group, and its set is one more group around it in each shape's path, under a made-up id for each set and each group the pieces sit in (so pieces under different groups are never taken for one set). The path already goes everywhere: descriptors to the workers, the workers' copies, cache keys.
- **`sdfScopeEncode`**: where two pieces or more of a set take part in one evaluation, the set gets a bit and a row (bit, 0, 5, 0), as a Shell is a row with operation 4. With fewer than two it gets nothing, and neither does a piece that is a group only by its mark: the masks and rows are today's.
- **`connected()`** (`src/sdf.ts`) and **`components()`** (`src/volume.ts`): unchanged. They still put pieces that touch into one form, so a third shape can blend with both, and one grid and one display group serve. Pieces in different forms already join plainly (the least of the forms).
- **The Rust plan**: `rust/src/scope.rs` reads operation 5 as a group whose members fold with no blend. It is a member of the group around it like any other: it stands where its first piece stands and carries the largest Blend inside it. The folds change by a line each: `scoped_group` in `rust/src/sdf.rs` (mesher, field queries), `evaluate_group` and `combine_members` in `rust/src/field.rs` (helper workers). `plan_group` should stay valid as it is (it never leaves out an inner group, and its floor is cautious); its tests are extended to show it.
- **The display's program**: `preview_program` (`rust/src/sdf.rs`) gets one new step, "close with no blend". `src/sdf-raymarch.ts` runs it in each group's compiled code (`specializedProgram`, whose key already tells steps apart) and in a second interpreter used only by groups that hold a set, so every other group's shader text is the same, character for character. `blendReach` and the hand-over walk in `previewGroup` learn the step.
- **Limits**: a set takes one of the 24 groups a form can hold, and one of the display's 8 levels.

### Why it holds, and where it stops

- **Joining first equals each piece blending on its own.** Esper's blend (`smooth_min`, the same polynomial in `sdf.rs`, `field.rs` and the shader) never falls when an input rises: its slopes are h and 1 − h, both from 0 to 1, and beyond a Blend apart it is the plain lesser. So smin(min(p1, p2), o) is min(smin(p1, o), smin(p2, o)), through every later fold and through cuts, soft and rounded ones too. It stops at a Shell that holds both, whose wall rule is not monotone: the Shell hollows the join as one thing (pick 5).
- **Two pieces in place**: min(max(f, −c), max(f, c)) is max(f, −|c|). Wherever f is at least −|c|, which is everywhere outside and on the surface, that is f itself, bit for bit. Inside it is not: it is 0 on the cut face, a sheet of zeros with no change of sign. Everything that reads inside values or zeros:

| What reads there | What happens with the two in place | What the rule does |
|---|---|---|
| The surface, blends with other shapes, shadows, occlusion | All outside: the unsliced form's | Nothing |
| A Shell group holding both | The wall follows the sheet: two walls back to back | Left, and said (pick 5) |
| A cutter with a Blend, or a soft cutting group, across the cut | Its fillet follows the sheet: a V along the cut | Left, and said (pick 6) |
| A sample exactly on the cut | The mesher counts 0 as outside: two faces lying on each other | Where both pieces are at 0 the join is taken as just inside |
| A Line slice's two boxes | Each is worked out in its own frame: on the cut they can disagree in the last bit | Measure. If they do, the cure is the same box set to Intersect with Hard edge, as Circle and Poly slices have: a change to Slice, asked first |
| The mesher on plain shapes | Its search along a cell edge stops wherever the value is within a hundred-thousandth of a step of 0, which the sheet is; and sharpening may take the cut line for a crease | Measure. Care only in forms that hold a set, as the cut cure is only for hard cuts through a converted shape |
| The mesher on converted shapes | Corners just inside, near the cut, read shallow, and a vertex is placed between corners: a groove a cell wide at most. The 2 mm³ may be this | Measure, then the same care |
| The display's shading | It samples half a pixel round the surface, about a voxel on a converted mesh, and some of those samples lie inside: a hairline along the cut | Measure (pick 11) |
| The display's march | Rays start outside and stop at the surface | Nothing |
| Matrix, draft Analysis, Stats' volume | Read the surface or the mesh | Nothing |

### Two other meanings, set beside this one

- **Whole while untouched**: while the pieces are exact complements in place, work out the unsliced form. A Shell round both and a soft cutter across the cut would then see one form too. But it needs a test of "untouched and complementary" over every shape a Slice can take (sliced twice, grouped, edited), and where that test is wrong material is lost or added: November's kind of rule. Not recommended now. It can be laid over this rule later if picks 5 and 6 get in the way, since its failure then falls back to this rule.
- **Separate forms**: pieces of a set never share a form. Each then meshes closed, but a third shape cannot blend with two forms without being drawn twice, so this rule would be needed as well, and exports would hold faces lying on each other. Not recommended.

### Files to change

`src/main-tools.ts`, `src/object-copies.ts`, `src/scene-state.ts`, `src/project.ts`, `src/preview-memo.ts`, `src/progressive-sdf.ts`, `src/sdf-scope.ts`, `src/sdf-raymarch.ts`, `src/main-files.ts` (the export line); `rust/src/project.rs`, `rust/src/scope.rs`, `rust/src/sdf.rs`, `rust/src/field.rs`. `src/sdf.ts` and `src/volume.ts` only pass on what rides in the paths.

### How it will be proved

1. **The meaning written once more, in the test**, in plain arithmetic, and every evaluator compared with it bit for bit: the mesher's field, the helper workers' field, the display's program.
2. **A broad random search**, made through Slice's own code (the harness of `scripts/screen-slice.test.mjs`): forms of one to four shapes of random kinds, sizes, poses and Blends; solid, with a wall of their own, or in a Shell group; plain, converted, or bent by a Field; in groups, with cutters and cutting groups; sliced by a random Line, Circle or Poly; some sliced twice, a piece alone or across both; some with a third shape of another Blend blending into both pieces; the pieces in place, moved a hair, moved far, hidden.
3. **Three things must hold at every sample of every scene, with nothing allowed for noise**:
   - the pieces alone hold exactly the form's material: a sample inside the sliced form is inside exactly one piece, never both, never neither;
   - the pieces together hold exactly the form's material: where the form's value is 0 or more the joined value is the same bits, and where it is less the joined value is less than 0 (scenes with a Shell round both or a soft cutter across the cut, picks 5 and 6, are held to the meaning written in the test instead);
   - scenes with no marked Slice, and a piece alone, give the same meshes, helper-worker meshes, shader text and saved project text to the byte, by hashes taken before the change (as `scripts/hard-edge.test.mjs` pins them).

   "The form" there is the first piece with its slice cutter moved far off, which keeps its place in the fold. Two kinds of sample are counted and reported apart, not passed over: one exactly on the cut, and one in a far shape of a shared group that lies beyond the cutters' reach, which is in both pieces today (the second saucer).
4. **Then the meshes**: both pieces in place against the unsliced form, the cut line included, and Mesh Master's print check over a random search of cuts (the lesson of 13 December).
5. **Then the display**: its distances against the mesher's at the cut (the lesson of the forehead seam), and the GPU display comparison.

### To measure first, in this order

1. With both Blends at 0, on a sliced blended ball and on your funky slice (today's build gives the rule's own field for a lone pair): where the 2 mm³ goes; the mesh against the unsliced form's at the cut line; Mesh Master's verdict on the two together; the display at the cut, and its distances against the mesher's there.
2. A cut laid exactly on the mesher's samples: one solid, or two faces lying on each other.
3. A Line slice's two boxes: how many samples of the search they disagree on.
4. Pictures for picks 5 and 6, as they are today at Blend 0, for you to judge.
5. The doubled far shape: that it swells today and will not.
6. A piece that meets two other shapes of different blends: whether its surface moves when its other side comes and goes (the join stands where the first piece stood, not where each stood).
7. Stats while turning a sliced form, before and after, and the wait for the new program after a Slice.
8. How many slices deep before the display runs out of levels or converted meshes (three to a form) and draws from the mesh.

## Questions for the owner

1. **Both pieces exported together while they touch: one solid, or two?** Answered 14 December: **two, with no corner joined**, so a slicer can take them apart (pick 4). The note had recommended one.
2. **A Shell group round both pieces, and a cutter with a Blend across the cut, see two pieces even while they touch** (picks 5 and 6). Taken as accepted with the same answer ("keep the two pieces seperate"); say if it is not what you meant. The way round it is the "whole while untouched" meaning above, which can lose material where it judges wrongly.
3. **New: a third shape blended into both pieces** makes them one form. Recommended: **one solid then, as drawn**, with the export line saying so.
