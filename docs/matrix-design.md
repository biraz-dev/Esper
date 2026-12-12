# Matrix: piece moulds from a live form

*Design note. First draft 2026-11-16; revised the same day after an outside review. No feature code until you say go.*

Matrix turns a sturdy, closed form (a figure, a figurine, a bust, a character in a dynamic pose) into rigid plaster piece moulds. Two blocks where two will do, as in most figure moulds; more pieces, held in a mother mould, where they will not. For each plaster piece it makes a two-part mould you can 3D print to cast that piece in plaster. There is no silicone at any step. It is for slip casting first, and for plaster and concrete as well.

What stays fixed through this revision:

- **live feedback on how mouldable the form is, while you sculpt;**
- **a preference for two blocks;**
- **rigid plaster pieces, made in printed moulds;**
- **registration by the seam's own broad shape, never by fragile half balls;**
- **work done in small steps that can each be tested.**

What changed is mostly precision: what each check proves, what the solver's answers mean, how resolution limits the answers, and an early physical test. Section 17 lists the changes.

**Contents**

1. Four checks, kept apart
2. What you see and do
3. What your moulds show
4. Definitions: draft, interference, trap depth, tolerance
5. Resolution and uncertainty
6. How pieces are proposed
7. Seams: construction and limits
8. Whole-piece removal and the removal order
9. The printed moulds of moulds
10. Scale, and the casting workflow
11. The early physical test (seam test kit)
12. Live updates and lasting adjustments
13. The stages, with their checks
14. The engine: what exists, what is new
15. Speed on integrated graphics
16. The research: established results and my adaptations
17. Risks
18. Milestone 1: the release classifier and its benchmark
19. Your decisions, and what is still open
20. Changes from the first draft

---

## 1. Four checks, kept apart

The first draft moved too quickly from "this patch of surface faces its pull and nothing is in the way" to "the finished pieces come off". These are different questions, answered at different stages:

| Check | What it asks | Made in |
|---|---|---|
| **A. Surface release** | Does each patch of the form's surface leave the cast along its piece's pull? | Stage 1 (the live preview) |
| **B. Piece removal** | Does each whole plaster piece clear the cast *and every other piece* along its entire path, in some order? | Stage 3 |
| **C. Mother mould** | Does the mother mould go together, hold every piece, come apart again, and print without support in its chosen orientation? | Stage 4 |
| **D. Tooling release** | Do the printed cup and lid leave the whole plaster solid, including side walls, seam waves, lettering and buttons? | Stage 5 |

A fifth question, whether the mould can be filled, drained and handled, belongs with stages 4 and 5 (section 10).

**What stage 1 promises.** Only check A: a proposal of pieces from the surface. Its readout says so in words, every time: *Surface proposal: solid pieces not yet checked*. The exploded view of stage 3 is the first place where a piece is shown coming off as a solid.

---

## 2. What you see and do

### The live preview (stages 1 and 2)

**Matrix** is a button beside Draft Analysis (also in command search). While it is on, every point of the surface shows one of five states:

| State | What it means | How it looks |
|---|---|---|
| **Clear** | Releases along its piece's pull with at least the comfortable draft (3 degrees by default). | The piece's colour. |
| **Low draft** | Releases, but with less than the comfortable draft. Expected in a narrow band along every parting line. | The piece's colour, shaded towards amber. Never a demand for another piece by itself. |
| **Tolerated** | Slip casting only: blocked, but by an overlap no larger than your allowance (0.3 mm by default). | The piece's colour with a light dotted hatch, counted separately. |
| **Trapped** | Blocked for every pull tested, by more than the allowance. | Dull red diagonal hatching. |
| **Unresolved** | Too fine for the check at its current resolution. Esper does not pretend to know. | Grey stipple, refined at rest where it can be. |

Section 4 defines these precisely.

**The count line** at the bottom of the view gives the two-block answer first, then the best arrangement found, and always says what kind of answer it is. For example:

> *Two blocks: 1 trapped area on Nose (1.2 mm), 1 tolerated (0.2 mm) · Best found: 4 pieces, nothing trapped · Surface proposal: solid pieces not yet checked*

Clicking an area in the line turns the view to it.

- **Areas are named after the shape in the Scene list that makes that part of the form**, so the line says "on Nose" if you named the shape Nose.
  - Esper cannot recognise anatomy. On an unnamed shape, or a single converted mesh, it names the place by position instead: *front, upper middle*.
- **The wording is honest about what the search did:**
  - *best found*, never *fewest possible*;
  - *no pull found among the 642 tested*, never *impossible*;
  - *unresolved at 2 mm*, never a silent pass.

**The pieces slider** sets how many physical pieces you allow (section 6 explains how). If the budget cannot be met, the line says so: *Best found within 5 pieces: 2 areas trapped; none trapped at 7*.

**While you sculpt:**

- the draft shading follows your edits at once, from each pixel's own normal;
- the division into pieces and the hatching catch up after you pause, rough first, then fine;
- until then, the line shows *updating…* and the piece colours are drawn slightly paler, so you can always tell a current division from a stale one.

### Adjusting: Esper proposes, you adjust (stage 2)

You correct the proposal the way a mould maker marks seams on a model:

- **turn a piece's pull** by dragging its arrow;
- **paint** surface from one piece into another;
- **draw a seam** on the surface;
- **merge** two pieces;
- **lock** a piece;
- **propose again**, which clears what is not locked.

How these survive later edits to the form is in section 12. A lock keeps your intent; it cannot promise that an edited piece still releases, and Matrix says when it no longer does.

### What comes out (stages 3 to 5)

- **An exploded view.** Each piece slides off along its pull, in the removal order Matrix found (section 8).
- **A mother mould** for three pieces or more, in two or three parts, with clamp lugs and the pour opening. Two blocks carry their own lugs.
- **For each plaster piece, a printed cup and lid.**
  - The cup holds a copy of that patch of your form and forms the piece's sides.
  - The lid forms its back and carries the name.
- **Export**: one named file per printed part, a sheet listing the pieces and their order, and every part checked (section 9).

---

## 3. What your moulds show

The five photos you sent were a ring of upright pieces on the wheel, a bust, a raccoon, the Sugar Skull and the Skull Bong:

- **Two halves do most figures.** The bust, the raccoon and both skulls are cast in two blocks pulling in opposite directions, with the seam along the widest outline.
  - On the Sugar Skull the seam runs straight down the face, through the detail, and is cleaned off each cast.
  - So seams *prefer* ridges and plain areas, but crossing detail is acceptable when it saves a piece.
- **The seam faces are broad flat lands beyond the form.** The round keys on those lands are what you have since ruled out for slip-casting plaster (decision 3).
- **The outsides are blocks or follow the form.** The skull moulds are chamfered upright blocks; the bust and raccoon moulds follow the figure loosely.
- **Names are cut into the plaster's outside**, large and reading the right way round.
- **Pour openings are where the form is already open or flat**: the bust's plinth, the top of the skull's tube, the raccoon's base.
- **Awkward parts are cast on their own and joined**, as the Diamond Slide is.
- **The ring of upright pieces** pull straight outwards round an axis, with flat seams that point out from the centre.

---

## 4. Definitions: draft, interference, trap depth, tolerance

### Pull and draft

A piece's **pull** is the straight direction it lifts off in. At a point of the form, the **draft** for a pull is the angle by which the surface leans towards that pull:

- 90 degrees on a face square to the pull;
- 0 at a wall parallel to the pull;
- negative on a surface that faces away from it.

### Low draft is not an undercut

Take a sphere split into two halves along its equator. Its surface approaches zero draft at the parting line, yet the halves separate perfectly. A hard minimum of 3 degrees, or even 1, would fail a band round the equator on both halves and demand more pieces for an ideal mould. So:

- **draft is a practical margin, not a test of possibility.** The 3 degrees (decision 2) marks where a surface stops being comfortable: below it is *low draft* (amber), still releasable.
- **at a parting line the draft passes through zero by definition.** A point whose draft is within a small angular tolerance of zero (0.5 degrees by default, covering normals and float arithmetic) may belong to the pieces on either side, and the seam runs through such points.
- **low draft over a large area is still worth knowing**, for example the whole side of a cylinder pulled along its axis: that drags and may stick. Matrix reports the *area* of low draft for each piece and weighs it in the proposal (section 6), but it never turns low draft by itself into a trap.

### Actual interference

A point is in **interference** with a pull, which makes it not releasable, in two cases:

1. **It faces away:** its draft is more negative than the tolerance. It belongs to another piece.
2. **Something is in the way:** a straight path from the point along the pull meets the form again, by more than the uncertainty of the check (section 5).

In stage 3, "the form" in case 2 widens to the cast and every other plaster piece (section 8).

### Trap depth, defined

The draft spoke of "depth" loosely, and several different quantities go by that name: the distance along a blocked ray, how far an undercut reaches, and how much a cast would have to bend to come out. Matrix measures one of them, and names it accordingly:

> **Overlap:** for a blocked point and a given pull, the smallest sideways shift, square to the pull, that clears the path. Searched in 16 sideways directions. For an area, the largest overlap of its points. In millimetres at the working mould's scale (section 10).

- **What it means physically:** how far an overhanging lip reaches over the hollow beneath it, seen along the pull. A groove 3 mm deep round a cylinder, pulled along the cylinder's axis, has an overlap of 3 mm.
- **For a trapped area,** it is reported for the pull that comes closest to releasing it.
- **What it does not say:** whether a leather-hard cast will flex past it. That depends on the clay, the wall, the lip's shape and the moment you open the mould. It is a geometric measure, to be related to real releases by the test kit (section 11) and your experience.

### Tolerated overlap (slip casting)

- **Your 0.3 mm allowance is a setting, in force from stage 1.** For slip casting, areas whose overlap is at or under it are *tolerated*: shown and listed separately from clear areas, and not counted as trapped. For plaster and concrete the allowance is zero.
- **Tolerated is never shown as clear.** A tolerated area may still tear or drag a cast, and the readout says *tolerated*, not *releases*.
- (The first draft both accepted this allowance and deferred it to stage 6. It now starts in stage 1.)

---

## 5. Resolution and uncertainty

*Revised after milestone 1 (2026-11-16): the first version of this section planned a coarse grid of exact distances; measuring showed why the classifier works the other way round. The report is `docs/matrix-milestone-1.md`.*

### Why the paths are cast against the mesh

The form's own distance costs about 0.9 µs a point for a bust of eight blended shapes. A fine pass sends about a million paths, each needing tens of distance values, which would take far too long. So:

- **The paths are cast against the form's mesh**, the one its Detail makes (what Esper exports and prints), through a search tree over its triangles, at about 1.5 µs a path.
- **The form itself, its field, is still the judge.** It is used in four places:
  - it places every point on the surface, with its exact normal;
  - it measures how far the mesh lies from the form (the *mesh error*);
  - it finds cells where the mesh lost or added material (*doubtful cells*), for example a thin fin a coarse Detail dropped;
  - it settles every close call, by marching along the path through the field itself.

### Certain, uncertain and unresolved

- **Certainly clear:** the path never enters the mesh and passes no doubtful cell. Then it cannot go into the form by more than the mesh error, and the interference tolerance is never less than that.
- **Certainly blocked:** the path goes into the mesh deeper than the tolerance plus the mesh error.
- **Uncertain:** a shallow dip into the mesh, a stretch through a doubtful cell, or a path along an edge. Each is marched through the field. The steps are no longer than the field's own value allows, and never more than a quarter of the tolerance near the surface, so nothing deeper than the tolerance is stepped over.
- **What the march cannot settle stays *unresolved*.** It is grey on the surface and counted in the readout, and never becomes a pass.

### What limits the answer, stated in the readout

| Source | Size | What it does |
|---|---|---|
| The mesh's error | Measured: 0.10 mm for the bust at the finest Detail, 0.31 mm for Suzanne converted | The interference tolerance is raised to one and a half times it: going in by less is not seen. A finer Detail tightens the check. |
| Overlap near your allowance | The mesh's error, either side of 0.3 mm | An overlap that close to the allowance is *unresolved*, not tolerated or trapped. |
| Surface sampling | The spacing (2 mm in the fine pass) | A place smaller than the spacing may have no point on it. A path can find an obstacle of any size; the points can miss a *place*. |
| Lost detail | The doubtful-cell check's cell (4 mm) | Material the mesh dropped is found where the field is a true distance. Where blends make the field fall short, the check allows for it, and is less sensitive there. |
| Arithmetic | The 0.5 degree angular tolerance, float precision | Mostly at the parting line. |

The readout carries the result, for example: *checked to 0.15 mm at 2 mm spacing; smaller places may be missed*.

**Planned, not yet built:** sampling that adapts, adding points where neighbours disagree and around trapped, tolerated and unresolved areas. At export, every check runs again at full detail.

---

## 6. How pieces are proposed

### What the search can claim

Trying 162 or 642 directions does not try every possible pull, and a quick greedy choice followed by a graph cut does not find the fewest possible pieces. So Matrix reports the **best solution found**. When a point has no releasing pull, it reports **no pull found among the directions tested**, and it keeps apart:

- **an obstruction:** the nearest tested pulls are certainly blocked, by overlaps clearly above the uncertainty;
- **a search limit:** a narrow window of release could lie between the tested directions. A deep socket open only within a couple of degrees of its axis is one example. Matrix refines the search near the closest miss before calling anything trapped, and says *closest miss 0.4 mm at 3 degrees from the nearest tested pull*;
- **a resolution limit:** the verdict is unresolved (section 5).

### The steps

1. **Directions.**
   - Evenly spread over all directions: 162 (about 16 degrees apart) for the rough pass, 642 (about 8 degrees apart) at rest.
   - Plus the six square views, and any pull you have pinned.
   - Each chosen pull, and each closest miss, is then refined locally down to about 1 degree.
2. **The table.** For each sample and direction, the class of section 4 and, if blocked, the overlap.
3. **Two blocks first.** Every opposite pair among the tested directions (321 pairs at rest), each refined locally, is scored as a two-block mould. The best is always reported first.
4. **More pieces, only for what two blocks leave.**
   - A greedy choice of extra pulls covers what is trapped or tolerated beyond the allowance.
   - A graph cut then gives every sample one pull. It balances the release classes against seam cost: seams are cheap along ridges, creases, plain areas and hidden places, as Alderighi and others (2021) push seams towards occluded areas, and dear across smooth open surface and fine detail.
5. **Physical pieces, not labels.**
   - Patches with the same pull that do not touch are separate pieces.
   - A patch below the smallest workable size (a setting, from the plaster wall) joins a neighbour that can release it. If none can, its area becomes trapped or tolerated, honestly.
   - Every count Matrix shows is a count of these connected pieces.
6. **The budget.**
   - The slider sets the most physical pieces allowed.
   - Matrix raises the cost of each piece until the count, *after* splitting disconnected patches and merging small ones, fits the budget.
   - Fewer pieces allowed means more area trapped or tolerated, and the line shows both numbers.
   - If nothing within 12 pieces clears everything, it says *best found within 12: 1 area trapped*, not that the form cannot be moulded.

### The balance

The proposal weighs, in order of default importance:

1. trapped area;
2. tolerated area and its overlap;
3. number of pieces (two blocks strongly preferred);
4. low-draft area;
5. seam placement and length;
6. handling: no piece too small to hold, none too large to lift.

Every weight is a setting, but the defaults should give what a mould maker would try first.

---

## 7. Seams: construction and limits

The first draft said seams "lean halfway between the pulls". Here is what that means exactly, and where it fails.

### The local rule

At a point where pieces A and B meet, the seam surface rises from the parting line on the form out to the pieces' backs. Three things fix its orientation there:

- **the parting line's direction** along the form (call it *t*): the seam surface must contain it;
- **the two pulls**, *a* for A and *b* for B;
- **the seam draft** δ (5 degrees, decision 2).

Let *n* be the seam's normal, pointing from B into A. The seam must satisfy:

```
n · t = 0           the seam contains the parting line
n · a ≥ sin δ       A can lift away from B (and A's printed cup can release A's side wall)
n · b ≤ −sin δ      B can lift away from A (and B's cup can release B's side wall)
```

The two inequalities are, in essence, the seam condition of Herholz and others (2015), with draft added. Within the first condition, *n* can only turn about *t*. Matrix chooses the *n* that makes the smaller of the two margins as large as possible. When the two pulls make equal angles with the parting line, that is the halfway direction between them, which is what the first draft meant. The seam then sweeps outward from the line, square to *n*.

### The cases

- **Opposite pulls (two blocks):** *b = −a*.
  - A parting line square to the pull gives a flat land square to the pull, the full 90-degree margin. This is your two-block moulds.
  - Where the parting line climbs along the pull, the margin shrinks. Past 85 degrees of climb it is below the seam draft, and Matrix flags the stretch.
- **Pulls at an angle (a quarter turn):** with the parting line square to both pulls, the seam leans 45 degrees from each. That leaves room for draft and for a seam wave.
- **Nearly parallel pulls:** the margin is about half the angle between the two pulls, as seen along the parting line. With 5 degrees of seam draft, the pulls must differ by at least 10 degrees there. Below that, the two pieces should be one, or the seam should move.
- **A parting line running along a pull** (*t* nearly parallel to *a* or *b*): no seam orientation gives that piece its draft. Matrix flags the stretch, and you move the seam.
- **Curved parting lines:** the seam is a surface swept out from a curve, and two things go wrong only away from the line itself:
  - it twists as it goes out, so its draft can fall;
  - on a tightly curved stretch, neighbouring sweeps can cross each other.
  - Matrix smooths the sweep along the line and checks the draft over the whole seam surface, not only at the line. Where the sweeps cross, it shortens them or splits the seam into flatter facets, and reports what it could not fix.
- **Where three or more pieces meet:**
  - all their seams must share one line running out from the meeting point;
  - Matrix chooses that line to give the worst of the seams there the largest margin;
  - it also keeps every piece's corner there above a smallest angle (a setting, about 30 degrees), so that no thin wedge of plaster chips.
  - If no line satisfies every seam, it says so at that point, and you move a seam or merge a piece.

### Registration by the seam's shape (decision 3)

- **The joggle.** Along each seam, the face carries a broad, low, rounded wave, with ridges running outward from the form and repeating along the seam. It stops the pieces sliding along each other. Nothing stands proud and thin.
- **Slopes.** Every slope of the wave must still meet both inequalities above, so a wave fits only where the seam has margin to spare.
  - Two blocks have plenty.
  - A quarter turn has about 40 degrees.
  - Nearly parallel pulls have little or none, so their seam stays plain and the other seams register the pieces.
- **The bearing land.** The narrow band of each seam nearest the cavity, a few millimetres wide, is made line to line: no clearance, because that is where slip would leak.
  - Beyond the land the seam is relieved by a small clearance, so that the pieces bear on the land and not on the outer seam.
  - The wave's flanks lie in the relieved part.
  - The land's width and the relief are settings, to be set by the test kit (section 11).

---

## 8. Whole-piece removal and the removal order (stage 3)

Local seam draft does not guarantee that the whole assembly comes apart. A piece can also collide with a piece it does not touch, or with the cast, far from any seam: an arm reaching over a piece of the chest, for example. So stage 3 checks the complete paths:

- **Each piece's path.**
  - From points all over the solid piece, not only its face, straight paths along its pull are tested against the cast and every other piece.
  - The paths are followed until the piece is clear of everything.
  - The same ray tests as stage 1 are used, with the same uncertainty rules.
- **The order.**
  - Matrix removes any piece that nothing remaining blocks, then repeats.
  - With one straight pull per piece, taking a piece away only ever removes obstacles. So this simple search finds an order whenever one exists.
  - If every piece is free from the start, the order does not matter, and the sheet says *any order*. That is the aim, not a promise.
  - Otherwise the exploded view and the sheet show the order.
  - If no order exists, Matrix names the pieces that block each other, and says that it found no order.
- **The mother mould comes off first**, its parts along their own pulls, checked in the same way against the pieces' backs and the locating buttons (stage 4).

---

## 9. The printed moulds of moulds (stage 5)

The claim "a releasable face plus a drafted back means two printed halves will do" is not enough on its own. A cup and lid can cast a plaster piece only if **every straight line along the piece's pull meets the piece in one stretch**, entering through the cup's side and leaving through the lid's. The research calls such a solid a double height field (Alderighi and others, 2021).

**What the construction gives, and what it does not.** By construction:

- the face releases along the pull (check A);
- the side walls flare (section 7);
- the back is shaped to face the pull.

That makes the condition likely, not certain. Twists in a seam, a wave, the lettering, a locating button, or a piece wrapped round a corner of the form can each break it. Stage 5 therefore tests the **complete solid**:

- **Lines along the pull** across the whole piece, each counted for how many stretches it meets.
- **The cup's and lid's draft** on every face.
- **Lettering.**
  - Names are cut into the back only where the back faces the pull within 30 degrees.
  - The letters' walls are drafted.
  - A font is needed: Emboss today raises a selected 3D design and has no text. The font comes with its licence in `src/public/licenses/`.
- **Locating buttons**, drafted for both the lid and the mother mould's part.
- **Block sides.** Straight-sided blocks, like your skull moulds, would have zero draft against the printed cup. Matrix's blocks taper by the draft instead, or the plain sides are moved to the lid's part.
- **Enclosed features.** A piece with a hole right through it cannot be made in two parts, and is reported.

If any test fails, the piece is named with the failure shown on it, and nothing is exported for it.

**Printing.** Each cup prints opening upwards, in fine layers (decision 9). Every printed part is checked in its chosen orientation (section 10) and against the printer's 300 × 300 × 350 mm.

---

## 10. Scale, and the casting workflow

### Scale (verified against the code)

- **Stats already records what the model's size stands for**: *fired* or *wet* (`SizeBasis` in `src/hud.ts`). Its shrinkage is measured against the wet size: fired = wet × (1 − s).
  - So for a model sized as fired, every mould dimension is **fired ÷ (1 − s)**: ×1.0753 for the current body's 7 percent, not ×1.07.
  - For a model sized as wet, there is no enlargement.
  - Nothing in Esper applies shrinkage to exports today. Matrix will be the first.
- **Three separate corrections, never folded into one:**
  1. **clay shrinkage** (fired to working size);
  2. **plaster's setting expansion** (the printed cup shrunk so that the plaster piece comes out at its designed size);
  3. **printer compensation** (if the printer's parts come out off size).
  - Expansion and printer error are **measured process values**, zero until the test kit measures them.
- **All tolerances are at the working mould's scale**, where cast and mould meet: the 0.3 mm allowance, the clearances, the overlap readout and the uncertainty. The readout says so.
- **Error does not simply multiply with the number of pieces.**
  - Systematic errors, such as expansion or printer scale, grow with size, and are corrected once measured.
  - Random errors are local to each seam, and the bearing land takes them.
  - Where a ring of pieces closes on itself, the leftover gathers at one seam, which Matrix places where it does least harm.

### Slip casting: filling, draining, handling, planned together

- **Filling:** the mould stands with the opening up, and a funnel-shaped spare holds a reserve of slip that sinks as the plaster drinks.
- **Draining:** the mould is turned over and the slip runs out through the same opening. So the opening must be the lowest point when turned over, and nothing inside may hold a pocket of slip. Matrix checks both.
- **Handling:** where the mould rests while the cast stiffens, and how it opens, are part of the plan.
- **The opening's place:** the form's top, along the scene's up, is only the first suggestion (decision 6). You move it, and the checks follow.

### Plaster and concrete

- **One pour hole and vents** at every high point in the pouring orientation where air would be caught: pockets that face down when the mould stands for pouring.

### Two kinds of opening

- **The cast's opening**, through which slip, plaster or concrete fills the finished mould.
- **The tooling's openings**: the pour hole and vent of each printed cup and lid, through which you pour each plaster piece. They are separate, and both are shown.

### The mother mould (three pieces or more)

- **Two or three parts is the intended default, not a promise.** Stage 4 tests that the parts actually come off the pieces' backs and buttons, and each other, along their pulls (section 8). If they do not, it proposes another part or reshapes the backs, and says which.
- **Support-free printing is tested on the complete part as it will print**, not on bar angles alone:
  - no downward face steeper than 45 degrees (today's Overhang analysis);
  - no part of it starting in mid-air;
  - no bridge longer than a setting.

---

## 11. The early physical test (seam test kit)

Waiting for a five-piece bust after stage 5 is too late to test the assumptions every mould will share. So a small kit comes first, prepared alongside stage 1 and independent of it.

**The kit:**

1. **Two neighbouring plaster pieces with opposite pulls** (a two-block seam) over a simple dome, with:
   - a joggle of the proposed shape;
   - a bearing land at the cavity edge;
   - relief beyond the land.
2. **If practical, two pieces at a quarter turn**, with a leaning seam and its shallower wave.
3. **The printed cup and lid for each piece**, with their pour holes and vents.
4. **Variants side by side:**
   - two wave heights (about 1.5 and 3 mm);
   - two land widths (about 3 and 6 mm);
   - three reliefs (0, 0.15 and 0.3 mm).

**What to look at and measure:**

| Question | How |
|---|---|
| Release | Do the cups and lids come off the plaster cleanly? Do the pieces come off a slip cast? |
| Registration | The step across the seam on the cast, by feeler gauge or callipers. |
| Leakage | The width of the fin of slip at the seam. |
| Chipping | The wave and the land after 20 openings. |
| Repeatability | The same measurements over several casts. |
| Surface finish | Layer lines from the printed cup on the plaster, and on the cast. |
| Expansion and printer error | Printed and plaster sizes against the design, with callipers. |

Its measurements set the defaults for land, relief, wave, expansion and printer compensation. Its lessons go into this note before stage 3.

**How it is made:** a small generator that writes the kit's files directly, so that the kit uses the same seam and wave construction Matrix will use. That is code, so it waits for your go (decision B).

---

## 12. Live updates and lasting adjustments

### Stable pieces

- **Identity.** After each recomputation, new pieces are matched to the old ones by the surface they share and the closeness of their pulls. A piece keeps its colour and number through small edits. A new piece gets a new colour; one that disappears gives its number up.
- **Awaiting.** While a recomputation is due or running, the line says *updating…* and the colours are paler. The draft shading stays live from each pixel's own normal.

### Adjustments that survive edits

- **Painted areas and drawn seams are stored on the shapes they were drawn on.** Each point is kept in the local space of the Scene-list shape under it, so moving, turning or scaling that shape carries them along. On a converted mesh, they sit in its own space.
- **After an edit, each point is projected back to the surface.** A point that has moved too far, landed on another shape, or whose stroke has broken in two is not quietly dropped or guessed: it appears in a *needs repair* list, shown on the form, until you redraw it or let it go.
- **A lock keeps the piece's pull and its outline.**
  - If an edit makes the locked piece fail (part of it becomes trapped, or its outline no longer fits the surface), it is marked and listed.
  - The lock is never silently overridden, and never shown as a pass.
- **All of it is saved** in the project (`src/project.ts` and `rust/src/project.rs`, which checks every project file), with one undo step per adjustment.

### Dependable work on the workers

- **Every request carries the edit's revision number.** A result older than the latest edit is thrown away on arrival.
- **The meshing workers already do this.** They give each job an id and drop work that is no longer wanted (`src/sdf-worker.ts`, `src/sdf-worker-queue.ts`), and Matrix follows the same pattern.
- **Long passes run in chunks** that check for a newer revision between chunks, so a new edit stops old work within one chunk.

---

## 13. The stages, with their checks

| Stage | What you get | Checks it adds |
|---|---|---|
| **0. Seam test kit** (beside stage 1) | Printable kit files; your measurements. | The process values (section 11). |
| **1a. Release classifier** (milestone 1) | No display yet: the classifier, the overlap measure, the uncertainty rules, and a benchmark with error and time figures (section 18). | A, as a tested engine. |
| **1b. Live preview** | The five states, the count line, two blocks first, the best found, the slider, the arrows. | A, on screen, labelled *surface proposal*. |
| **2. Adjusting** | Pull, paint, seam, merge, lock, propose again; saved; repair list. | Locks and repairs flagged. |
| **3. Pieces as solids** | Seam surfaces with waves and land, plaster wall, backs with buttons, the exploded view, the removal order. | B. |
| **4. Mother mould and casting plan** | The split, the grid frame, flanges, lugs, the spare, vents, filling and draining. | C, and the casting checks. |
| **5. Moulds of moulds and export** | A cup and lid for each piece, names, print check, files and sheet. | D, and the printing checks. |
| **6. Loose pieces and refinements** | Pieces held by a larger piece; seams that settle into creases. | B and D for the new pieces. |

Each stage ships with its STATUS entry before the next begins. After stage 5, a real bust of four or five pieces is the full test. By then the kit will have settled the seams.

---

## 14. The engine: what exists, what is new (checked in the repository, 2026-11-16)

**Exists, and Matrix builds on it:**

- **The field at any points:** `sdfFieldAt` and `sdfFieldAtAsync` (`src/sdf.ts`), the second on the workers, exact near converted meshes' triangles. Hidden shapes and branch-scoped cutters are already respected (`rust/src/scope.rs`).
- **A bound on how fast the field changes** (`lipschitz` in `src/sdf-raymarch.ts`), raised for blends, stretched shapes, deformers and volumes.
- **Draft Analysis, coloured per pixel** from the exact normal on the GPU display, with occlusion skipped while it is on. It also has an Overhang mode at 45 degrees.
- **Workers with job ids and dropped obsolete jobs**, and the Helper threads setting.
- **The deepest-place search for Panel keys** (`panelKeys` in `src/panel-cuts.ts`), and Panels' hard-cut pieces.
- **The Hollower's guaranteed minimum wall; the Mesh Master print check and decimation.**
- **Stats' clay body with its fired-or-wet size basis** (`src/hud.ts`).
- **Project checking** in `rust/src/project.rs`.

**Does not exist yet:**

- **text outlines for names** (Emboss reliefs a selected 3D design seen from the workplane; there are no fonts);
- **any bust model in the repository** (Suzanne is built in; `src/public/examples/` holds a torus);
- **shrinkage applied to any export.**

**New for Matrix** (names proposed, none exist):

- `rust/src/matrix.rs`: the release classifier, the overlap, the search, the labelling;
- `src/matrix-*.ts`: the worker client, the preview, the panel;
- a Pieces mode in `src/sdf-raymarch.ts`.

---

## 15. Speed on integrated graphics

The measure is your Stats on the Adreno X1-85 Chromebook and the Ryzen AI Max machines. The reference today is 60 frames a second while turning, with 5 to 8 ms of graphics work a frame.

- **On the graphics card:** the Pieces mode should add about one small texture read per pixel (the piece number near the surface), plus arithmetic.
  - Occlusion is already skipped while Analysis is on.
  - Budget: no more than 0.5 ms a frame added on the Adreno, measured before and after, moving and at rest.
- **On the workers:** the grid, the rays, the refinement and the choosing, spread over the Helper threads, in chunks, with old revisions dropped. The page's own thread only receives small results.
- **Nothing runs when nothing changes**, and with Matrix off nothing runs at all.
- **No speed figure in this note is a promise.** Milestone 1 measures the whole pipeline: grid building, sampling, rays, refinement, transfers between workers and page, and choosing. Stage 1b adds the texture upload and the frame cost. Each is reported separately, rough and fine, at 1 and 4 workers, in this container.
  - A small benchmark page then gives the same figures on your machines.
  - Targets to test against, not promises: the rough pass within 100 ms and the fine pass within 1 s for a bust on 4 workers.
- **Measured in milestone 1** (`docs/matrix-milestone-1.md`): neither target is met yet. On a 257,000-triangle bust, the rough pass takes about 0.7 s and the fine pass about 1.5 s on four workers. The report names where the time goes and the options for stage 1b.

---

## 16. The research: established results and my adaptations

Two papers were read in full: Herholz, Matusik and Alexa (2015) and Alderighi and others (2021). The others are known from their abstracts and from later papers. The 2025 Shape Cast paper could not be reached from this container, so nothing here relies on it.

### Established, and what Matrix takes from it

- **Release along a pull** is visibility: the surface faces the pull, and a ray along it meets nothing. This goes back to Chen, Chou and Woo (1993), and was run on graphics hardware by Khardekar, Burton and McMains (2006).
- **Herholz, Matusik and Alexa (2015), read in full.**
  - They sample about 600 directions, refined adaptively.
  - Pieces are chosen by a multi-label graph cut whose energy is:
    - forbidden labels, where a face cannot be released;
    - seam length;
    - a cost per label, the device behind Matrix's piece budget.
  - Small undercut areas are let into a patch below a size limit. On their lion vase, that limit took the count from 50 parts to 9 and then 5.
  - **Their seam condition (C3) is the local test of section 7**: the contact face between neighbouring pieces must be visible from each piece's own direction.
  - **They state plainly that this is not enough.** In their words: they "do not take global assembly constraints for multi-piece molds into account", so "mold pieces might not be removable". They also report that a kitten failed outright.
  - They fix what remains trapped by deforming the shape, which Matrix will not do.
  - Their runs take 20 to 35 minutes on a quad-core, for meshes of up to 200,000 vertices.
- **Alderighi and others (2021), read in full.**
  - Each part of the object must be a double height field. They test this as *accessibility against the whole object's surface*: the ray from a point along its direction meets the surface only once. That also lets the parts separate by straight moves.
  - They use 512 directions, tetrahedral cells, a graph cut, and a seam cost that pushes seams into occluded places.
  - **Internal boundaries are not left as cut**:
    - the raw cuts "can exhibit some undercuts";
    - they are smoothed and pushed out of an infeasible region;
    - where that fails, material is carved away inside.
  - **Their tolerance** lets a cast "snap out of mild undercuts" by ignoring hits within ε of the surface. They used 0.4 mm with rigid polyurethane in printed moulds, the nearest published parallel to your 0.3 mm. Their measure is defined differently from Matrix's overlap.
  - Their method has no draft. Draft is named as future work, because tall walls stick.
  - Runs take seconds to tens of minutes on 8 cores.
  - They split the *object* into parts that are glued, not the *mould* around one object.
- **Exact fewest-piece methods** exist: Chen and Stoyan (2013), and Hu and others (2014). Both are too slow to run live.
- **Ceramic precedent:** Shape Cast (Lyons, CHI 2024) prints moulds for casting plaster slip-casting moulds, for forms turned about an axis. The 2025 follow-up, "Crafting the Curve", is known by title only here.

### My adaptations, which no paper proves

- choosing the seam's orientation to make its smaller margin as large as possible, with the failing cases of section 7;
- the joggle and the bearing land;
- the overlap measure, and its use for the slip allowance;
- certain, uncertain and unresolved verdicts from a grid of exact distances;
- the short argument that a straight-pull removal order is found whenever one exists (section 8);
- one cup and one lid per plaster piece, and their check (section 9);
- doing any of this live, while you sculpt.
  - The published runs take minutes on a desktop processor. Matrix's live preview depends on a coarse first pass and on refining only where it matters.
  - That it can be fast enough is the main thing milestone 1 has to show.

---

## 17. Risks

- **The fit of pieces cast separately.** The bearing land, the relief, and measured expansion and printer error are the answers; the test kit is the proof.
- **Layer lines.** The cup's printed layers reach the plaster and every cast. The Skull Bong cast in your photos appears to show such lines. Fine layers and the test kit's finish check.
- **Thin plaster where three pieces meet.** The smallest corner angle; warnings where it cannot hold.
- **Seams with no valid orientation.** These are reported, not hidden.
- **Places smaller than the sample spacing.** Adaptive sampling, the stated spacing, and the full check at export.
- **Tolerated overlaps that still tear.** The allowance is a setting, tolerated areas are shown apart, and the kit relates overlap to real releases.
- **Unresolved areas.** Shown honestly. On a large converted mesh at a coarse Detail there may be many; a finer Detail is the remedy.
- **Esper knows shapes, not anatomy.** Names come from the Scene list.
- **Scope.** Six stages, several weeks of work. Stage 1 is useful by itself, and milestone 1 tells us early whether its foundations hold.

---

## 18. Milestone 1: the release classifier and its benchmark

**What it is.** The engine of check A, with no display:

- the coarse grid with exact corner values;
- surface samples with adaptive refinement;
- the classes of section 4;
- the overlap measure;
- the three kinds of verdict and the re-check against the form;
- revision numbers and chunked cancellation.

It is written in Rust, called from the workers, with Node tests and a benchmark report in `docs/`. No page code changes, so the browser suite is not needed for it.

**The forms.** All are at working scale, in millimetres:

1. **Sphere**, 100 mm across, pulls straight up and down.
2. **Known undercut.** A cylinder, 60 mm across and 80 mm tall, with a groove round it, pulled along its axis, in three variants:
   - a 3 mm groove (trapped);
   - a 0.5 mm groove (trapped beyond the allowance);
   - a 0.2 mm groove (tolerated for slip casting).
3. **Thin feature below the coarse grid.** A block with a fin 0.8 mm thick and 10 mm wide reaching out over a ledge, with a 2 mm coarse grid. Pulled upwards, the ledge beneath the fin is blocked. A second fin standing parallel to the pull blocks nothing.
4. **Representative head and bust:**
   - Suzanne converted with To SDF;
   - a bust built from blended primitives (head, brow, nose, chin, neck, shoulders);
   - one of your own busts, if you share one (decision C).

**The reference.** For each form: the field itself, not the grid; samples every 0.5 mm; 2,562 directions (about 4 degrees apart); fine ray steps. Where the shape is simple enough, the sphere and the grooves, exact values worked out by hand.

*As run:*

- **The sphere, the grooves and the fin** were checked against exact values worked out by hand.
- **The head and bust** were checked against the field itself, marched along every path the run's own 400 points faced, at 162 pulls each. This was finer in its steps than the classifier, but not every 0.5 mm, nor over 2,562 directions: at 0.9 µs a field value, that would take hours.
- The results are in `docs/matrix-milestone-1.md`.

**Acceptance criteria:**

| # | Criterion |
|---|---|
| 1 | **No false clear.** No sample–pull pair that the reference finds blocked is classed clear or low draft, on any form. |
| 2 | **Few false blocks.** At most 0.5 percent of sample–pull pairs on the head and bust are classed blocked where the reference finds them releasable. |
| 3 | **The sphere.** Every sample releases along one of its two pulls. Nothing is trapped or unresolved after refinement. The low-draft band matches the 3-degree latitude band, to within one sample spacing of its edges. |
| 4 | **The grooves.** The trapped areas match the grooves, to within one sample spacing. The overlap is within 0.05 mm or 10 percent of the groove's depth, whichever is larger. The 0.2 mm groove is tolerated, and the 0.5 mm and 3 mm grooves are trapped. |
| 5 | **The fin.** The ledge beneath the fin is never classed clear: it is blocked, or uncertain and then blocked after the re-check. The parallel fin causes no blocks. |
| 6 | **Unresolved is honest.** After refinement, at most 1 percent of the head's and bust's samples are unresolved. Every one of them lies where the reference's own margin is within the stated uncertainty. |
| 7 | **Same input, same output.** Identical bytes, by hash, on repeat runs and with 1 or 4 workers. |
| 8 | **Cancellation.** A newer revision stops an older pass within one chunk, and an older result arriving late is thrown away (tested). |
| 9 | **Benchmark.** For the head and bust, a breakdown of time by step, rough and fine, at 1 and 4 workers, plus the error figures above, recorded in a `docs/` report and the STATUS entry. The speed targets of section 15 are reported against, not required. Missing them sends us back to the design before stage 1b. |

---

## 19. Your decisions, and what is still open

### Decided (2026-11-16)

Every value below is a setting with this default. The rule is: get started, and revise the tool as it develops.

1. **Smallest plaster wall:** 25 mm for slip casting and never under 15 mm; 15 mm for plaster and concrete.
2. **Draft:** 3 degrees is the comfortable draft on the form; below it is amber, low draft, never failing by itself (section 4). 5 degrees on surfaces Matrix shapes itself: seams, backs, cups and lids.
3. **Registration: no half balls, which break off in slip-casting plaster.** The seam's own broad wave, a joggle, with a bearing land (section 7).
4. **Clamps:** cheap 2 to 3 inch spring clamps.
   - Lugs in pairs about 20 mm thick together, gripped within 25 mm of the edge, each with a dimple for the clamp's pad.
   - To be checked on a real clamp.
5. **Mother mould (three pieces or more):** printed, as an organic grid. It must print without support, tested on the whole part as it will print (section 10).
6. **Pour opening:** usually from above; the form's top is the first suggestion, then planned with filling and draining.
7. **Size:** follows Stats' size basis. Moulds are fired ÷ (1 − shrinkage) for a fired-size model, with no enlargement for plaster and concrete.
8. **Shallow overlaps:** up to 0.3 mm tolerated for slip casting from stage 1, shown apart and never as clear. None for plaster and concrete.
9. **Cups** in fine layers (0.08 to 0.12 mm); lids and mother mould in normal layers.
10. **Names** cut into the plaster's outside, reading the right way round, up to about 20 mm tall (*Bust 3*), raised on the printed halves with *cup* or *lid*.
11. **The count line** gives two blocks first, then the best found. The slider starts at the fewest pieces found to leave nothing trapped, up to 12.
12. **Loose pieces** wait for stage 6. Casting awkward parts on their own remains an option.
13. **Outside:** chamfered blocks for two-block moulds, tapered by the draft; form-following pieces inside a mother mould.

### Still open: only you can answer these

- **A. Is "overlap" the measure you mean by the 0.3 mm?**
  - Overlap is how far an overhanging lip reaches sideways over the hollow beneath it, seen along the pull (section 4).
  - *Recommendation:* yes. It is the closest geometric measure to what a stiffening cast must pass.
- **B. The seam test kit: may I write its generator as the first task after your go, alongside milestone 1?** Will you print and cast it?
  - *Recommendation:* yes, two-block seam first, with the quarter-turn pair if time allows. It is the cheapest way to find out whether the joggle and land work before any of stage 3 is built.
- **C. A bust for the benchmark.** Can you share one of your own (an STL, or a `.esper` project) for milestone 1?
  - *Recommendation:* yes, if you have one you are happy to have in the repository's tests. Otherwise I will keep it outside the repository, or use Suzanne and a blended-primitive bust only.

---

## 20. Changes from the first draft

- **Four checks** (surface, piece removal, mother mould, tooling) are kept apart. Stage 1 promises only the first, and says so on screen.
- **Seams:** a precise rule, with its failing cases (nearly parallel pulls, parting lines along a pull, curved seams, junctions).
- **Removal:** a whole-path check against every piece, and a removal order that is found, shown, or reported missing.
- **Tooling:** the two-part condition is tested on the complete plaster solid, not assumed.
- **Draft:** low draft is a margin, not an undercut; the sphere case is handled.
- **Trap depth** is defined, as overlap.
- **The 0.3 mm allowance** applies from stage 1, as *tolerated*, shown apart from clear.
- **Resolution:** the coarse grid's exact corner values, certain and uncertain verdicts, the re-check against the form, and *unresolved* shown, never passed.
- **The solver:** *best found* and *no pull found among those tested*; pieces counted as connected solids; the budget explained.
- **The seam test kit** comes before stage 3, and the clearance rules (bearing land, relief) stop the cavity edge from leaking.
- **Scale:** fired ÷ (1 − s) from Stats' size basis; shrinkage, expansion and printer error kept apart; tolerances at working scale.
- **Casting:** filling, spare, draining and handling planned together; the cast's opening kept apart from the tooling's.
- **Live updates:** stable piece identities, a visible *updating* state, adjustments anchored to shapes, a repair list, revision numbers.
- **Facts checked in the repository**, with corrections: Emboss has no text yet; there is no bust in the repository.
- **Research:** two papers read in full; established results kept apart from my adaptations; live speed named as the open question.
- **Milestone 1** now has test forms, a reference and acceptance criteria.
