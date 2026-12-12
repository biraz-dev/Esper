# Matrix check B, first step: do the pieces come off as solids?

*Engine only: nothing on screen yet. It runs only when a Matrix check is asked for it (a switch in the request, written `solids: true`, which nothing in the app sets yet), and only in the fine check, not in the rough one made while you drag. Without the switch a Matrix check is exactly as before. The stage is section 8 of [`matrix-design.md`](matrix-design.md); the code is `src/matrix-removal.ts`, its tests `scripts/matrix-removal.test.mjs`.*

Check A, live today, asks whether each point of the surface leaves the cast along its piece's pull. Check B asks about the plaster: does each whole piece slide straight off, past the cast and past every piece still in place, and in what order?

**The rule it is built on:** a wrong "clear" is the dangerous mistake, because plaster is then cast that will not come off. A wrong "blocked" is only a nuisance. So anything the check sees and cannot call is listed as **unresolved**, and what it cannot see at all is written down below with measured sizes.

## Three words used below

- **Points and spacing.** Matrix works on points sprinkled evenly over the surface. The **spacing** is how far apart they are: about 1.3 mm in a fine check of a 100 mm form, about 1.9 mm for the 200 mm bust, half that with Detail set to Fine. Nothing smaller than the spacing can be seen, in check A or here.
- **Wall.** The thickness of plaster checked over the surface: 25 mm unless the request names another.
- **Boxes.** To know whose plaster is where, space is divided into small boxes, each about a spacing and a half wide (2 mm in a fine check of a 100 mm form).

## What is checked in this first version

For the arrangement shown (the one the slider starts on, or a number of pieces the request names):

1. **Each piece against the cast.** The plaster above the surface, carried along the piece's pull, must not meet the form.
2. **Each piece against every other piece.** Carried along its pull, it must not pass through another piece's plaster.
3. **The order.** Take away any piece that nothing still in place blocks, and repeat. With one straight pull a piece, taking a piece away only ever removes obstacles, so this finds an order whenever one exists.

Paths are followed until the plaster is clear of the form's bounding box grown by the wall's thickness.

## What stands in for a piece's solid

There are no backs or blocks yet, so a piece is stood in for by **the plaster over its patch of the surface, out to the wall's thickness, standing straight off the surface (at right angles to it)**, and, since step 2 of [`matrix-seams.md`](matrix-seams.md), **ending at its seams where they have their draft.**

- **Beside a border whose seam was judged all along and has its draft**, the seam's own face parts the two pieces' space, out to the wall. Each place along the border has a flat face through it, leaning as the seam leans. A piece's plaster ends at that face. Where the seam leans over a piece, the wedge under it is the other piece's: test places are stood in it for that piece, its boxes are marked as that piece's own ground (in a mask of their own, so its places pass through them and nothing is taken from what any other piece's boxes show), and they are carried along that piece's pull like any others, against the cast and the other pieces. The face speaks for the space within four spacings of its place along the border, and sideways for three spacings beyond the face and beyond the upright through the border, and all between. Further off, the rules below hold as before.
- **A seam never turns a certain block into clear.** Wherever a seam's faces are used, the check is made once more by the rules below alone, and any certain block that finds which the seams' faces would let pass is kept, unresolved ("piece 2 passes piece 1 only by the seam between them"). A seam may settle what was in doubt, and may add doubt; it may not take a block away until its draft is checked out along the wall.
- **Where a seam was judged and has no draft somewhere** (a red stretch, truly judged: where it leaves the form, or further out along the wall, or where its ribbon runs back into the form; the answer says which), the two pieces it parts are **never better than unresolved**, each of the other, whatever else is found; the answer names the seam ("the seam between pieces 1 and 3 has no draft"). Its faces are not used.
- **Where a seam could not be judged** (a place whose line could not be fitted; a seam whose face turns too sharply for a flat face to stand for it, more than 5 degrees for each spacing between two places within eight spacings (the face's turn, not the border's: two blocks parted square to their pulls have one flat seam however the border winds); a seam too short for its wall to be judged; a place with no judged neighbour; a border too short to have a seam), **nothing changes**: none of that seam's faces is used, the two pieces are judged throughout by the rules below, and their answer is exactly what it was before the seams. The result marks the seam as not judged, and the line adds "· 2 seams not judged (checked the old way there)" after the answer.
- **Where the plaster over two patches would cross** (a valley, a crease, a narrow gap), the nearer surface has the space. Each piece's plaster ends at the middle between the two surfaces, a quarter of a spacing short of it. (Seams do not change this: a border at the bottom of a crease is still judged by the two surfaces.)
- **Above a sharp outside edge** (the rim of a hole, the edge of a box) the plaster over the two faces fans apart and leaves a wedge. No plaster of either piece is stood in it to be tested, with a seam or without (see "Which way it errs"): at a sharp edge there is no one upright to measure a seam's lean from.
- **Beside a border** the direction a point's plaster stands in is steadied by its own piece's neighbours, so one point sitting on a sharp edge does not lay a line of plaster across its neighbour's way.
- **Where the plaster is tested.** At each surface point; at three heights or more above it, never more than four boxes apart; and at the very top of that point's plaster wherever it stops short of the wall (the middle of a gap, a crease). That top is the piece's real outer skin there. Each test place is then carried along the pull in steps of half a box.

## How a path is judged: two looks

- **The coarse look, for a certain block.** Each box is marked with the pieces whose plaster passes through it. A test place that travels through two boxes or more (three spacings) of another piece's plaster, clear of its own piece's boxes, is stopped.
- **The fine look, for everything short of that.** Wherever a test place travels through boxes another piece has any claim to, the surface's own points nearby are asked which piece's surface is nearer. Where the two surfaces face each other (a crease, a gap), the test place is in the other's space once it is a quarter of a spacing past the middle. Where they lie side by side on one face, it is in the other's space once it is over the other's patch and about a spacing and a half from its own; or, beside a seam that has its draft, once it is three quarters of a spacing past the seam's face on the other's side (and then lying over the other's patch does not count against it: under a leaning seam that is where it should be).

## The three answers

**A blocks B** when B's plaster, carried along B's pull, passes through space that is A's: within the wall's thickness above A's patch, and nearer A's surface than B's own.

| Answer | When |
|---|---|
| **Certain block** | Three test places or more of a piece are stopped by the coarse look (two boxes of path through another piece's plaster). Or three or more are stopped by the cast: that piece never comes off as it is. |
| **Unresolved** | Any test place the fine look finds in another piece's space, or that the coarse look stops, where there are too few for a certain block. Or one or two stopped by the cast. Or a path past the cast that the form's own measure of inside and outside could not settle. Or the seam between two pieces was judged and has a stretch without draft. Each is listed with its reason. (A seam that could not be judged is not a reason for doubt: it is told apart.) |
| **Clear** | Neither of the above. |

**What the check sees and cannot call is unresolved, never clear.** "Any order" is said only when nothing blocks, nothing is unresolved, the check was not a rough look (below) and check A holds nothing in that arrangement. Where pairs are unresolved, the order given is one that holds whichever way they turn out, if there is one; if there is not, the result says the order cannot be relied on.

**If no order exists**, the result names the pieces that are stuck: those in a ring, each waiting on the next, and any the cast holds. The pieces that only wait behind them are named apart.

## When the answer is only a rough look

The check needs the wall to be at least **eight boxes thick (twelve spacings)**. Under that, a crease or a narrow piece is too few points wide to be told from its neighbours, and whole pieces can be missed. The result then says so in plain words ("the points are too far apart for this wall: a rough look only"), and is never "any order" and never an order to rely on. The blocks it does find still stand.

- **A rough check** (while dragging) has its points three times as far apart: a 25 mm wall is about four boxes there. So check B is **not run in a rough check at all**; it waits for the fine one.
- **A fine check at Normal detail** gives a 25 mm wall twelve boxes on a 100 mm ball and nearly nine on the 200 mm bust. The spacing follows the form's size, measured corner to corner of the box that holds it: above about 270 mm corner to corner (a ball of 155 mm, a bust about 225 mm tall) a 25 mm wall is under eight boxes, and the check is a rough look at Normal. So is a wall thinner than 16 mm on a 100 mm ball. Detail: Fine doubles the boxes.
- **Where check A still holds part of the surface** in the arrangement, the result carries that count and is never "any order": the plaster may clear while the surface under it does not.

## Which way it errs

| Approximation | Errs towards |
|---|---|
| Plaster straight off the surface, the nearer surface winning | **Blocked.** Two pieces at an inside corner pulled across each other are reported stuck. A real seam can sometimes be leaned to free them; more often the surface there must change hands. |
| **A seam shown with draft that has none** | **Clear.** The check trusts a seam found sound to part its two pieces. Since 22 November a seam is judged out along the wall as well as where it leaves the form ([`STATUS.md`](STATUS.md), "seams are judged out along the wall"): its face at four heights out to the wall, against both pulls, with the same draft and doubt, both from how the lean changes over a run of the seam and from the faces between neighbouring places as they stand; whether its sides close and cross; and whether its ribbon runs back into the form, tested every spacing. A sharp turn of a seam that is not flat, and a seam too short to tell, are not judged. What that still cannot see: two different seams crossing each other within the wall; a part of the form thinner than a spacing and a half, or one that passes between two places' ribbons. And a certain block by the old rules is never let go on a seam's word (above). |
| The wedge above a sharp outside edge | **Clear**, inside the wedge only: it belongs to nobody and is not tested. Whether the two neighbours can part along their seam there is now the seam's own check: **a core in a straight hole is no longer passed** where its seam with the face has no draft. |
| The wedge under a seam that leans across one face | Owned and tested (one row of test places to each place along the border, about three spacings apart, and two spacings apart across the wedge, stopping half a spacing short of the seam's face): **clear** only for a part of a wedge thinner than that, which has no test place of its own. |
| Two pieces side by side on one face | **With a seam judged all along, with draft: clear only if the seam is right** (the row above). A piece cannot cross a face it has draft on, so nothing is passed "over the neighbour's side" there. In a sweep of 432 hand-made cases on a flat border none was called "any order" whose true seam lacked its draft; without seams 94 were. **With a seam judged without draft: unresolved, always.** **With a seam not judged, or no seams given: as it always was**: a piece up to **1.53 spacings** over its neighbour's side is passed as clear (2.0 mm in a fine check of a 100 mm form, 2.9 mm for the 200 mm bust; half that at Detail: Fine); from there to about two and a half spacings it is unresolved; beyond, a certain block. The line's "seams not judged" says when an answer rests on this. |
| The flat face that stands for a seam at each place | Good near the border, less so far up a seam that curves or twists: it speaks for at most four spacings along the border and three to either side, and for a tight curve the face of a neighbouring place may call a test place a little over when it is not (**unresolved**, not clear). |
| Two pieces facing each other across a crease or a gap | **Clear** only below about **half a spacing** past the middle (0.54 spacings measured, under 1 mm in a fine check of a 100 mm form). |
| A narrow piece, a few spacings wide | **Unresolved** rather than a certain block: a neighbour passing over a strip under about 10 mm wide (five spacings in the tests) is listed, not called. |
| The heights tested | A thin shelf of another piece's plaster that slips between two heights, touching neither the surface nor the top of the plaster, could be missed. None was found: the sweep below gave the same figures with one height as with ten. |
| The cast test | As check A: the same test of a straight path against the form, with the same rules for what is uncertain, so nothing shallower than its stated tolerance is seen. |

The check carries the spacing in its result, so a later readout can say "checked to …", as check A's does.

## How it was tried

Beside the tests in the repository, a sweep of 7,400 hand-made cases was run, each with the true depth worked out from its geometry: a flat border, a right-angled valley, a slot between two facing walls and a parted ball; points from 1.3 to 7 mm apart under a 25 mm wall; pulls leaning from 0 to 45 degrees and turned towards the border's own line; the border moved against the points.

- **No case was called "any order" with one piece more than 1.53 spacings into another** (3.1 mm with points 2 mm apart, on a flat border).
- **The largest miss with nothing listed at all: 1.65 spacings**, on a flat border in a rough look (7.3 mm with points 4.4 mm apart; in millimetres the largest was 10.7, with points 6.7 mm apart). Such a look is never "any order". In the valley the largest was 0.37 spacings, across the slot 0.54, on the ball 0.21.
- **Nothing was reported where nothing was in the way:** flat, valley, slot and ball pulled straight came back clean at every spacing.
- The cases the reviewer found (the valley with points 4.4 to 6.7 mm apart, a 14 mm piece beside a crease, a piece leaning 10 degrees across a 27 mm slot, a pull running along a border) are now tests, and each fails on the code as it was.

## What it does not do yet

- **The seam's whole surface:** neighbours are parted along their seams where those have their draft (step 2 of the seams note), but a seam is a flat face at each place along the border, not yet one swept surface; its draft is judged where it leaves the form, not further out. The joggle and the bearing land are step 3.
- **Seams crossing each other within the wall**, and the meeting of three pieces: see the first row of "Which way it errs".
- **The true outside of a piece:** chamfered blocks for two-block moulds, backs with buttons. Only a shell of the wall's thickness is checked, so a tall block's corner passing over another piece is not seen.
- **The smallest wall:** it does not check that 25 mm of plaster fits everywhere (a hole narrower than the wall simply holds less).
- **The mother mould** (check C) and **the printed cups and lids** (check D).
- **Overlap allowance:** the 0.3 mm slip-casting allowance belongs to the surface (check A). Plaster against plaster has none.
- **The helpers:** it runs on Matrix's one worker. It does stop at once when a newer check is asked for.

## Why this method

The design note's plan was to use check A's own test (a straight path against the form) for everything. That test answers "does this path meet the form?", not "where, and on whose patch?", and this step was to leave the compiled engine alone. So:

- **against the cast** that test is used as it is, started from the plaster's test places;
- **piece against piece** uses the boxes and the surface's points, which need no mesh, are quick, and can be tested on hand-made surfaces.

When the seams exist, each piece will have a true solid, and the same carrying along the pull and the same search for an order can run on it.

## Measured cost

In this container, one worker. The machine was heavily loaded by other work while these were taken (figures moved two-fold and more between runs), so the like-for-like line is the first: the check alone, the best of eight runs, old code against new.

| What | Points (test places) | Check B before | Check B now |
|---|---|---|---|
| The check alone, two overlapping balls made by hand | 18,300 (68,000, now 85,500) | 80 to 100 ms | 120 to 135 ms |
| Two overlapping balls (140 mm long), inside a fine check | 18,300 (68,000, now 87,600) | 100 to 150 ms | 160 to 350 ms |
| Ball with one or two blind holes, three pieces, inside a fine check | 19,000 to 20,500 (92,000 to 96,000) | 100 to 250 ms | 170 to 380 ms |
| The benchmark's bust of eight blended shapes, inside a fine check | 14,200 (55,600) | 190 to 300 ms | 180 to 300 ms |

A whole fine check of these forms takes 3 to 5 seconds, so check B stays a small part of it. A rough check no longer runs it.

A typical run now (two balls, the check alone, 120 ms): finding the borders 22 ms, marking the boxes 11, finding where each point's plaster ends 29, carrying the test places 55, the rest under 5. The new work is the fine look (the last two); the borders are found faster than before. Memory: about 22 bytes a box, at most six million boxes; 11 MB for a fine check of a 100 mm form.

**What it found, before the seams:** the balls, and the ball with holes in three pieces, come off in any order. With the core's pull turned 29 degrees off its hole the core is reported in both blocks' way, and nothing is free. Two holes at right angles shown as two blocks are stuck: the cast holds both, each is in the other's way inside the hole, and the result carries the 1,456 surface points check A still holds. On the bust, in two blocks parted down the face, nothing blocks; two pairs are unresolved (0.07 % and 0.16 % of a block's test places) where the line between the blocks wanders across the flat face under the chin, so each block reaches a little over the other's patch.

**What it finds with the seams (22 November 2026):** a ball, two overlapping balls, the bust and the app's own soft-holed ball answer exactly as before (the last three with the remark that a seam was not judged). A ball with hard-cut holes in three pieces is no longer "any order": nothing blocks, but the core's seam with a block was judged and has a stretch without draft where the blocks' own parting crosses the hole's rim (the rim runs along the block's pull there), so the answer is an order, "not certain", with the seam named. The two deliberately bad cases are stuck as before, with the same certain blocks to the figure. The seams add 60 to 100 ms to the check at Normal (finding them, and laying their faces and wedges into the boxes), and where a seam is judged all along the old check is run again beside the new, 100 to 130 ms more; at Detail: Fine 110 to 190 ms, and about a second more for the old check again. Figures, limits, and a fault found in how the surface is divided at Fine round a soft-edged hole: `seams-step-2-status.md`.

## The seven questions, answered

**Answered on 21 November 2026: "Go with your picks on all seven."** The picks: (1) leave straight cores to the seams; (2) show ragged lines and let them be painted straight; (3) check two-block moulds as chamfered blocks once the blocks are drawn; (4) the answer goes on the Matrix line; (5) say "rough look" and leave Detail to the user, keeping the limit of eight boxes; (6) waiting for the fine check is acceptable; (7) about 2 mm on a 100 mm form until the seams are drawn. The questions as they were put:

1. **A core in a straight hole.** It is passed as free, though plaster sliding on plaster with no taper drags. Should Matrix warn about it now, or leave it to the seams, which will be given their 5 degrees?
2. **A ragged line between two pieces.** Today's proposal lets the line wander where either pull would do (the bust, under the chin). Should Matrix straighten such lines before judging the pieces, or show them and let you paint them straight?
3. **Which wall to check with.** 25 mm for slip casting is used everywhere. Do you want two-block moulds checked as the tall chamfered blocks they will be, once the blocks are drawn?
4. **Where to show it.** The plan is the line's last words ("solid pieces not yet checked") becoming "any order", an order, or the pieces that block each other. Is that where you would look for it?
5. **Large forms.** Above about 270 mm corner to corner (a bust about 225 mm tall) the check at Normal detail can only give a rough look, and will not say "any order". Should Matrix run this one check at Detail: Fine on its own for such forms (slower, about four times the points), or say "rough look" and leave the choice of Detail to you? The limit of eight boxes is a cautious one: in the sweep, what was missed did not grow, counted in spacings, as the wall got thinner. It could be six boxes (forms to about 360 mm corner to corner) if you would rather.
6. **While you drag.** The check now waits for the fine check, so the line would read "solid pieces not yet checked" until that finishes. Is that acceptable, or do you want a rough answer sooner, marked as rough?
7. **How much to let pass at a seam.** A piece up to about a spacing and a half over its neighbour's side on one face is passed, so that a straight core is not doubted. Tighter would list more straight cores as unresolved; looser would hide more. Does about 2 mm on a 100 mm form sit right with you until the seams are drawn?
