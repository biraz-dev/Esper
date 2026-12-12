# Matrix stage 3, next step: the seam surfaces

*A short note, 22 November 2026. **Approved the same day: "Go with your picks on all six. We can always adjust after testing."** So: steps 1 and 2 go ahead; the ribbons sit behind a Seams tick that starts off; they reach the full wall, see-through; a flagged seam is shown, not mended; step 3 uses the guessed sizes as settings until the test kit says otherwise; a meeting of three pieces that cannot be given draft is flagged and the pieces named. Nothing here is built yet. The rules it rests on are section 7 of [`matrix-design.md`](matrix-design.md) and your decisions there (5 degrees of draft on seams; a joggle with a bearing land, no half balls). This note says what comes first, what you would see, and what only you can decide.*

## Why seams come next

The line now says what the solid pieces do, but it often has to add "not certain". The reason is that two neighbouring pieces are parted by "whichever surface is nearer", which is not how plaster is parted. A real seam is a face that rises from the parting line on the form out to the back of the plaster, leaning so that both pieces lift off it. Once Matrix builds those faces, the check can give a firm answer, and you can see where a seam cannot be made at all.

![How a seam leans between two pulls](images/matrix-seam-lean.svg)

## What Matrix would build, in three steps

Each step ships on its own, with its entry in the status notes, before the next begins.

**Step 1: see the seams.** With Matrix on, each border between two pieces grows a thin ribbon standing off the form, out to the plaster wall (25 mm), leaning by the rule above.

- The ribbon is the colour of slate where it has its 5 degrees of draft for both pieces, and **red where no lean gives both pieces their draft**: where the parting line runs along a pull, where two pulls are nearly parallel, or where the line climbs too steeply. Those are the places a mould maker would move the seam.
- The line gains a count: "3 seams, 2 stretches without draft".
- Take a piece out and only its own seams are shown, so you can look along its pull and see them edge on.
- The ribbons follow as you turn a pull or paint, like the borders do.

**Step 2: the check uses them.** The check of the solid pieces parts neighbours along these seams, not by the nearer surface. "Not certain" then remains only where a seam itself is flagged, or on forms too large for the detail chosen.

**Step 3: the joggle and the bearing land.** Each seam face gets its broad low waves and the narrow land at the cavity edge. Waves appear only where the seam has draft to spare, so nearly parallel pulls keep a plain seam and the other seams register the pieces.

![The parts of a seam face](images/matrix-seam-parts.svg)

After these come the outsides: chamfered blocks for two-block moulds, backs for pieces in a mother mould. They are not part of this note.

## The six questions, as they were put (all answered with the picks)

1. **Have you printed and cast the seam test kit?** Its measurements (the step across the seam, the fin of slip, whether the joggle releases) are what should set the sizes in step 3.
   *My pick: steps 1 and 2 do not need it, so they go ahead; step 3 waits for the kit, or for you to say "use your guesses".*
2. **Where the ribbons show.** Always while Matrix is on, or only on a tick ("Seams") on the Matrix bar?
   *My pick: a tick, off to begin with. The ribbons stand off the form and would clutter painting.*
3. **How far out a ribbon reaches.** The full 25 mm wall, or a short stub?
   *My pick: the full wall, since a seam can fail further out than it starts; drawn see-through so the form stays readable.*
4. **A seam flagged red: should Matrix try to mend it?** It could nudge the parting line sideways until the seam has its draft, or leave the line where it is and only show the fault.
   *My pick: only show it in step 1. You paint or draw the seam where you want it; a "mend" button can follow once you have seen what the faults look like on your own forms.*
5. **Guesses for step 3, if the kit has not been cast:** a land 4 mm wide; waves 30 mm from ridge to ridge and 3 mm high; 0.2 mm of relief beyond the land.
   *My pick: these, as settings you can change, until the kit says otherwise.*
6. **Where three pieces meet**, all their seams must share one line running out from the meeting point. Where no such line gives every seam its draft, Matrix says so at that point.
   *My pick: flag it in red like any other stretch, and name the three pieces on the line.*

## What it costs

- The ribbons are worked out by the same check that already runs when you let go, on the helpers, not while the view turns. Drawing them is a few hundred thin triangles: nothing the Chromebook would feel.
- Step 2 replaces work in the check, so it should take about as long as today.

## Where the three steps stand (23 November 2026)

- **All three steps are built.** Step 1 (see the seams) and step 2 (the check uses them) are live; step 3 (the joggle and the bearing land) is shown on the ribbons and said on the line, at the guessed sizes, which are settings beside the Seams tick ([`STATUS.md`](STATUS.md), "the joggle and the bearing land are shown on the seams").
- **Where a seam carries waves:** where its face has the seam's 5 degrees of draft and the waves' steepest flank together (17.4 degrees for waves 3 mm high every 30 mm: 22.4 in all) against both pulls, out to the wall, along a run at least one pitch long. Everything else is plain: red, not judged, or sound without that much to spare. Pulls less than about 45 degrees apart keep a plain seam between them.
- **A seam is judged where it leaves the form and out along the wall** ([`STATUS.md`](STATUS.md), "seams are judged out along the wall"): its face against both pulls at four heights, whether its sides close and cross on a curved border, and whether its ribbon runs back into the form. Red wherever any of these fails, and the line names which ("has no draft", "loses its draft further out", "runs back into the form"); red also, and counted apart as "not judged", where the border is too ragged, turns too sharply where the seam is not flat, or the seam is too short to tell.
- **Where three pieces or more meet** (question 6; [`STATUS.md`](STATUS.md), "where three pieces meet is judged"): all the seams there must share one line running out from the place. Matrix looks for the line that leaves the worst-off seam the most draft, and judges each seam's face from that line to its own lean half a wall along, out to the wall. Where no line serves, the seams are red from the place for half a wall and the line names the pieces ("where pieces 1, 2 and 3 meet there is no draft"); where the meeting cannot be judged, red and "not judged where pieces 1, 2 and 3 meet". The shared line is judged, not yet drawn: the ribbons beside a meeting still each lean their own way.
- **Two seams whose faces cross within the wall** are red where they cross, and named ("the seams between pieces 1 and 2 and between 2 and 3 cross in the wall"). Beside a sound meeting it is the faces from the shared line that are tried, so ribbons that merely start together are not taken for a crossing. One seam's own flat face met twice (as on the bust, under the chin and on the chest) is not a crossing; two different seams are tried however shallow the angle between them.
- **The check of the solid pieces** parts two pieces along their seam only where the whole seam was judged and is sound; where a seam was judged and has no draft, its pair is "not certain"; where it could not be judged, the pair is checked the old way and the line says so; and a seam never turns a certain block into clear.
- **The ribbons do not yet follow while a pull is turned** (the note below says they would): no check runs while an arrow is held, so they are put away until the fine answer lands.

## What it does not do

- **Still unseen in a seam:** a part of the form thinner than about a spacing and a half, or one that passes between two places' ribbons; the smallest corner of plaster where three pieces meet; the shared line of a meeting against the form itself. A rounded corner where the seam is not flat is always red or "not judged" somewhere, for caution.

- It does not move your seams (question 4).
- It does not yet make blocks, backs, the mother mould or the printed moulds of moulds.
- A ribbon is a preview of where the seam face will stand, not yet a solid you can export. The joggle's waves and the land are drawn on it; the 0.2 mm of relief is kept for the blocks and is too small to draw.
- It does not yet check that the seams together hold every piece against every slide: ridges that run outward stop a piece sliding along its border, not outward along them.
