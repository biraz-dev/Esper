# A "hard edge" on a cutter: square plugs from blended shapes

Decided by the owner on 12 December (`docs/open-picks-2026-12-06.md`, row `claude-hard-keep-inside`): **yes, as a setting on the cutter, off to begin with**, so that a Circle or Poly slice of a blended primitive can give a square plug. Later the same day the owner answered question 1 below: **new Circle and Poly slices tick it from the start**; old projects keep their slices unticked. This note says exactly what that means, where it lives and what changes.

## What happens today

A Slice with a Circle or Poly cut (Slice switched on, then Circle cut or Poly cut) makes two pieces (`src/main.ts`, the cut tools' `onCommit`):

- **The cup** is the original form with a new cutter beneath it, set to **Subtract** with a hidden "hard cut" mark (`hardCut: true`). A hard cut ignores every blend: it is applied after the form's own blends and cuts, with none of its own, so the hole's edge is square.
- **The plug** is a copy of the form with a copy of that cutter, set to **Intersect** ("… · keeps"). The hard cut mark rides along on the copy, but nothing reads it on an Intersect: the evaluators honour it only on a Subtract. So the plug is cut with the largest blend in the form (the shapes' usual 0.25), and its cut edge is rounded.

So the cup's hole is square and the plug's rim is rounded. That has a cost besides the look: **the plug is a little smaller than the hole**. Measured here on two blended balls (blend 0.25) cut by a cylinder through both:

| | volume |
|---|---|
| the form before the slice | 5.4840 |
| the cup | 4.8635 |
| the plug as today (rounded rim) | 0.5872 |
| the plug with a hard edge | 0.6204 |
| missing today | 0.0333 (0.6% of the form, 5% of the plug) |
| missing with a hard edge | 0.00002 (the mesher's own rounding) |

Today's plug therefore breaks the standing rule that a Slice never loses material: a thin ring round the plug's rim belongs to neither piece. A converted mesh (To SDF) has no blend, which is why its plug is already square and already fits.

## What "hard edge" means

**Hard edge** is a tick on a cutter set to **Intersect**. Ticked, the cutter keeps what is inside it with no blend at all, after the form's own blends and cuts, exactly as the cup's cutter already removes it. Nothing else about the form changes: the shapes still blend with each other as before, and every other cutter still cuts as it did.

- **Only the plug's cutter changes.** The cup's cutter is already hard (the Slice makes it so). With the plug's cutter ticked the two cuts are exact opposites: every point of the form lies in exactly one piece. No gap, no overlap, and the plug's rim is as square as the hole it sits in. Measured above: what is missing falls from 0.6% of the form to the mesher's rounding.
- **Off, nothing changes**, to the last bit: a cutter without the tick is evaluated exactly as today, and so is every project already made (see "What stays identical").
- A hard edge matches the cup only while the cup's cutter is itself hard. That is how Slice makes it; giving the cup's cutter a Blend of its own makes its hole soft again (as today), and the pieces no longer fit edge to edge. Nothing new there.
- Two pieces left in place still blend back together along the seam, as they do today; that is the separate "sliced pieces should not blend" question, still with the owner. Move the plug away (W) and it is a clean square-edged piece.

## Where the setting lives

- **On the cutter object**, as `sdf.hardEdge: true` (absent when off). Not on the plug's form, not on a group.
- **A new key, not the old hidden `hardCut`.** Every plug cutter made by a Slice since 13 November already carries `hardCut: true` on its Intersect (it rides along from the cup's cutter), and saving keeps it. If the evaluators started reading `hardCut` on an Intersect, every existing plug would turn square the moment its project opened. A key of its own keeps existing work as it is.
- **In the Inspector**: a **Hard edge** tick under Combine, beside Blend, shown when everything selected is an SDF shape set to Intersect (a primitive or a converted mesh). With several selected it shows ticked, unticked or mixed, and a tick sets them all, as one Undo step. Hover text: "Keeps what is inside with no blend at the cut, even where the form blends: a Circle or Poly slice's plug comes out square and fits the hole in the other piece. A Blend set on it unticks it. Off unless ticked."
- **A Blend typed or dragged on the cutter unticks it**, as Blend already clears the hidden hard cut on a Subtract: the blend asked for then shows at once, rather than being silently ignored while the tick is on.
- A group (null) set to Intersect is not offered the tick (see the questions).

## Every place the evaluation changes

The engine already has a "hard intersect": the baked Split into Two (`src/sdf-slice.ts`) keeps its inside piece with it (operation 4, "a final hard variant for complementary slice results"). The tick lets a live cutter use it.

- **TypeScript, `src/sdf.ts`**: `normalizeSDF` keeps `hardEdge: true`; `placed` gives a ticked Intersect operation 4 (`sdfOperationCode`) (a ticked Subtract stays as it is, read by its own `hardCut`); the bent-whole test that always takes intersections in takes operation 4 too. Every record the meshes, the field queries and the display are built from then carries operation 4.
- **Rust, `rust/src/sdf.rs`** (the mesher, field queries, groups with their own cutters, and the display's program): already folds operation 4 with no blend, after the soft cuts and after the hard subtractions, in the flat path, in groups (`scoped_group`) and in the display's program (`preview_program`). No change.
- **Rust, `rust/src/field.rs`** (converted meshes, and anything blended with one, on the helper workers): its shapes carry an operation and a hard-cut flag that only a Subtract honours. `src/volume.ts` sends the flag as 1 for `hardCut` as now, plus 2 for a ticked Intersect; `field.rs` honours the second on an Intersect, in the same three places it honours the first (one point, a block of points, and the safety margin it allows a cut). Rows without the tick are sent exactly as now.
- **The GPU display, `src/sdf-raymarch.ts`**: no change. Its program runner and the compiled code per group already treat operation 4 as a cut with no blend, and a group's compiled code is keyed by its operations, so a ticked cutter gets code of its own and an unticked scene's shader text is the same, character for character.
- **Also**: Bake SDF's warning about soft cutters round a Shell counts a ticked Intersect as hard; a stand-in for a far-off cutter (`src/volume.ts remoteStandIn`) keeps the tick.

## Saving, opening and Undo

- **`rust/src/project.rs`** reads `hardEdge` on an SDF's settings (true or false; anything else is refused, as `hardCut` is) and writes `"hardEdge":true` only when it is ticked. Without this, saving would silently drop it.
- **`src/project.ts`** passes an object's settings through untouched: nothing to change.
- **Old projects** have no `hardEdge` and open exactly as before; their plugs stay rounded until ticked. A project saved with the tick, opened by an older Esper, opens with the plug rounded (the key is dropped), which is the familiar look.
- **Undo** takes the scene's settings through `normalizeSDF` (`src/scene-state.ts`), so the tick is undone and redone with everything else; one tick is one Undo step.

## What stays identical when nothing is ticked

- Every record, mesh, export and field value: no shape gets operation 4 unless ticked, and `normalizeSDF` adds no key when the tick is off.
- Converted meshes' rows to the helper workers: the flag is 1 or 0 exactly as now.
- The display's shader text: no new code anywhere; the pinned shader lengths and hashes in `scripts/sdf-raymarch.test.mjs` stay.
- Saved project text: no new key unless ticked.
- New Slices: made with the plug's cutter ticked since the owner's answer to question 1 (12 December); projects saved before open with theirs unticked, exactly as they were.

## Tests

In `scripts/hard-edge.test.mjs`, `rust/src/field.rs` and `rust/src/project.rs`:

- A ticked plug's field at points near the cut rim is exactly the hard intersection of the form and the cutter (the larger of the two), and an unticked one is not (rounded there).
- Cup plus ticked plug add up to the form (meshed volumes), as Split into Two's pieces already do; and the cup with today's plug is short, pinning the finding.
- Unticked scenes, and a plug carrying the old `hardCut` on its Intersect, give byte-identical meshes, shader code and helper-worker meshes: hashes taken before the tick was built are pinned in the test.
- The tick on a Subtract or an Add changes nothing.
- A converted mesh blended with a ball and cut by a ticked cylinder (the helper workers' path) gives a square plug and conserves volume.
- The display gives a ticked cutter a cut with no blend (operation 4, code of its own).
- In the helper workers' evaluator, the Hard edge mark counts only on an Intersect and the hard cut mark only on a Subtract.
- Save and open keep the tick; an old project opens unchanged; a tick that is not true or false is refused (Node and Rust project tests).
- The Inspector's change ticks and unticks it, and a Blend set on the cutter unticks it.

## Questions for the owner

1. **Should new Circle and Poly slices tick Hard edge on their plug's cutter from the start?** Today's rounded plug is smaller than its hole and loses a thin ring of material (0.6% of the form above), which breaks the "a Slice never loses material" rule. **Recommended: yes, for new slices only** (existing projects untouched), since a plug that fits is what a slice is for. **Answered yes by the owner, 12 December, and built.**
2. **A Blend set on a ticked cutter unticks it** (as Blend already does with the hidden hard cut). The alternative is to grey out Blend while it is ticked. **Recommended: as built**, the blend you ask for shows at once.
3. **Show the tick on Subtract cutters too**, ticked where the hidden hard cut is set (every cutter the cut tools make), so both pieces' cutters can be seen and set alike? **Recommended: later, if wanted**; it changes nothing in any form, only what the Inspector shows, and it was not part of the decision.
4. **Groups set to Intersect** (several shapes cutting as one) do not get the tick: it would need a new kind of grouped cut in the engine. **Recommended: leave until asked**; a Slice's cutter is always a single shape.
