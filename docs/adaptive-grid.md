# Finer where the detail is: an adaptive grid for converted meshes

A design note for your decision; nothing is built. Measured in Node with the real kernels (a working branch, 6 December)
on your STL (583,050 triangles once repaired) and on Suzanne. Millimetres are for a piece 150 mm tall.

## What was measured

Each model went through To SDF at every Detail, Smooth off and on, then Export STL's own mesher; the
export was compared with the source at 200,000 points.

**Your model, exported, against the STL you gave:**

| Detail | Triangles | Plain surface: typical / 95% / worst | Along creases: typical / 95% / worst |
|---|---|---|---|
| Balanced | 135,000 | 0.012 / 0.05 / 0.74 mm | 0.27 / 0.70 / 1.22 mm |
| Fine | 241,000 | 0.007 / 0.03 / 0.56 mm | 0.19 / 0.49 / 0.69 mm |
| Extra fine | 544,000 | 0.003 / 0.012 / 0.33 mm | 0.11 / 0.28 / 0.55 mm |
| Finest | 966,000 | 0.002 / 0.007 / 0.31 mm | 0.08 / 0.24 / 0.38 mm |

- **Plain and curved surface is already right.** At Extra fine 95% of it lies within 0.008% of the piece's
  height. There are no stair-steps on curved surface, and no thin part is lost (nothing more than one cell out).
- **The jaggedness is all along creases.** Your model has about 290 units of crease (nearly eight times its
  height). There the export stands off by a seventh of a cell typically and a third to almost half a cell at
  95%, changing from cell to cell: a sawtooth one cell long (0.8 mm at Extra fine). It is the same share of
  a cell at every Detail, so each level only shrinks the teeth in proportion.
- **"It increases when you mesh it": confirmed at creases, not elsewhere.** On plain surface the export is as
  close as what the screen draws; along creases it is 1.3 to 1.5 times further out at 95% and up to twice
  at worst (0.71 of a cell against 0.38 at Extra fine). Three causes:
  1. The mesher cuts every cell into six tetrahedra and joins the surface with straight lines. A crease
     passing through a cell is cut off at a depth that depends on how it crosses those tetrahedra.
  2. The screen shades with a smoothed reading; an STL shows every flat face. About 1% of the export's edges
     (2% at Balanced) turn 10 degrees or more where the source does not, and 6% of its triangles are slivers.
  3. The mesher uses one lattice over the whole form, at the Detail's own step, at most 8 million cells.
     Your model at Finest uses 7.1 million; Suzanne 7.9 million. There is no room left to go finer.
- **The stored grid plays no part in a plain export.** Near the surface the mesher asks the original
  triangles for exact distances. All of the export's error is the mesher's own lattice and straight lines.
  (Made to read the stored grid instead, it was 40% worse on plain surface and 10% worse at creases.)
  **So a finer stored grid alone would not sharpen an export.** Mesh detail 1 to 4 gives identical files.
- **Smooth does nothing to your model**: it is dense already, so Smooth leaves it alone (identical export).

**Suzanne** (4,012 triangles; nearly all of her is crease): Smooth off, Extra fine: 95% within 0.03% of
her size, worst 0.3 to 0.6%, creases as above (0.13 / 0.35 / 0.9 of a cell). **Smooth on moves the
surface itself**: 0.09% of her size typically, 0.3% at 95%, up to 0.65% (on a 100 mm Suzanne: 0.1, 0.3 and
0.65 mm), more than Fine's whole error, and the same at every Detail. It also removes about three quarters
of her sharp crease length (34 units down to 9): every crease under 60 degrees is rounded away. Your
remark is confirmed: with Smooth her finer creases go; without it her flat facets stay. (Times here, on a
busy shared machine: your model converts in 11 to 14 s and exports in 1 to 3.5 s.)

## The idea

Keep today's grid as the base. Add **small blocks of much finer grid only where the form needs them**:
along creases, thin parts and tight curves. Everything stays distance: no baking, no mesh.

A **detail map** is worked out once at conversion: a block is marked fine where today's grid draws the
surface more than a twentieth of a cell off the source. The screen and the export read the same map.

On your model, with Extra fine as the base:

| Blocks | Share of the surface needing them | Extra texture | The same as one whole grid |
|---|---|---|---|
| 4 times finer (768 across) | 6% | about 10 MB | 417 MB |
| 8 times finer (1,536 across) | 4% | about 26 MB | 3.3 GB |

Today's Extra fine texture for this model is about 6.5 MB. Suzanne, nearly all crease, needs more (24% of
her surface: 29 MB at 4 times, 73 MB at 8).

Crease error follows the cell, so on a 150 mm piece 4 times finer gives about 0.03 mm typical, 0.07 at 95%
and 0.14 at worst; 8 times gives 0.014, 0.035 and 0.07 mm. You feel today is a factor of ten short: the
numbers agree. Bringing the worst crease under a 0.1 mm layer needs five to eight times. **Eight is the
realistic target; four is the first step.**

## On the graphics card

- **Stored as:** one extra texture holding all fine blocks side by side (each 8 cells a side plus a border,
  half floats), and a small index that says, for each place, which block if any (under 1 MB at 4 times).
- **Reads:** today a ray's step costs one read in empty space (the far texture) and two near the surface
  (far, then near). That stays. Only within about a cell of the surface would a step also look in the index,
  and where a block exists, read it: three reads in plain areas, four in detailed ones, for the last step or
  two of a ray. The shading reading can take all its samples from one block, so it should cost no more than now.
- **What the Adreno pays:** each added read depends on the one before, the costly kind on shared memory,
  but only close to the surface. My guess is 0.5 to 1.5 ms when detail fills the view, until your Stats say.
- **Where a block ends** fine and coarse readings differ slightly, so blocks get a margin of one block and
  end on plain surface, where the two agree.

## In the export

This is where your concern lies, and it is the larger piece of work. The mesher must **spend its cells where
the detail is**: the base lattice everywhere, and inside the fine blocks a lattice 2, 4 or 8 times finer, still
asking the original triangles for exact distances.

- **Joined watertight:** the mesher already cuts cells into tetrahedra. A tetrahedron beside a finer block is
  split along the edges it shares with it, by a fixed table, so both sides have the same points on the shared
  face. There are no gaps to stitch afterwards. Every export must still pass the print check (watertight,
  manifold, no self-intersections), proved by a broad random search before it ships.
- **File size:** your model at Extra fine with 4-times blocks comes to roughly 1.1 to 2.3 million triangles
  (55 to 110 MB); with 8-times blocks 2 to 4 million, past Mesh Master's 2 million. Another reason for four first.
- **A fallback** if the join proves stubborn: mesh the whole form finely in tiles and thin out the plain
  areas afterwards. Simpler to keep watertight, much slower.
- It makes the teeth four or eight times smaller, not knife-sharp. Crisp edges works with it, not against it.

## Deformers, cutters, blends, Shell

- **Field and Lattice, on screen:** the deformer bends the point that is looked up, so the grid, fine blocks
  included, bends with the form. Nothing is rebuilt while you drag.
- **Stretching** spreads the same cells over more surface: a part stretched to double has half the detail
  there, as today; fine blocks start four or eight times ahead.
- **Step safety:** the blocks hold true distances like the base grid, so they do not change how far a ray
  may safely step. The display's existing allowance for deformers (steps a third shorter) stays.
- **Field and Lattice, in the export:** today the source's triangles are moved and converted again. The
  detail map is found again on the moved form (creases travel with their triangles).
- **Cutters** are exact formulas applied after the lookup, and **blends** read distances well away from
  the surface, from the base grid: both unchanged.
- **Shell:** the outer face gains the detail. The inner face lies a wall's depth inside, beyond the blocks,
  and stays as fine as today in the first version. Copies of one object share its blocks.

## Old projects, time and memory

- It arrives as **a tick on a converted object, off by default** (say "Finer where detailed", under Detail).
  Without the tick an object's textures, picture and export are what they are today, byte for byte. The
  setting is read and written in `rust/src/project.rs`; blocks are rebuilt from the source, as the textures are.
- **Conversion** runs on helper workers, block by block: for your model a few seconds more at 4 times, some
  tens of seconds at 8 on one helper, less across several; tens of megabytes (reckoned, not measured).
- **Export** grows with the fine cells: perhaps two to four times today's few seconds at 4 times.

## What cannot be known without your machines

- What the added reads cost on the Adreno and the Radeon (your Stats, tick on against off).
- How long conversion, export and a 26 MB texture upload take on the Chromebook.
- Whether 4 times is enough to your eye: only a print and a kiln can say.
- The measurements above took your STL as the truth; whatever jaggedness it already has is kept, not added.

## Recommendation

1. Go ahead with the adaptive grid, as one detail map with two users: the export and the screen.
2. **Export first**, since the print is where it shows, and it costs the graphics card nothing.
3. **First step for the live site:** the tick affects Export STL only, with blocks twice as fine as the
   object's Detail, plus a Stats line ("Detail blocks: 2,200, 4.6 MB"). You export with and without, slice both.
4. Then 4-times blocks in the export; then the same blocks on screen, judged by your Stats; 8 times last.
5. Separately, and small: let Smooth keep more creases (question 5).

## Questions for you (each with my pick)

1. **Export first, or screen first?** My pick: export first.
2. **How fine?** 4 times (10 MB, 1 to 2 million triangles) or 8 (26 MB, 2 to 4 million)? My pick: 4, room for 8.
3. **A tick beside Detail, or a new Detail level "Adaptive"?** My pick: a tick, so any Detail can have it.
4. **What counts as detail:** creases only, or wherever today's grid misses by a twentieth of a cell (thin
   parts and tight curves too)? My pick: the second.
5. **Smooth rounds every crease under 60 degrees.** Offer "keep creases over 30 degrees" as a choice, today's
   way staying the default? My pick: yes.
