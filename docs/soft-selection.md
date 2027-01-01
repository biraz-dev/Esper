# Soft selection that leaves a Field (design note, 27 December)

Approved by the owner on 27 December ("Sounds like a good plan. Let's see how this goes."); every pick is still theirs to change. **Built so far**: stage 1 on a Cage in Volume mode: the transform tool ("Moved points"), the gradient on the clay, and the Field left behind with nudges joining and Collapse; and stage 2's Volume on every other shape; see "What is built" at the end.

## What was asked

The owner, 27 December: soft selection with proportional falloff, for the Cage and for Esper's other objects, as intuitive as Maya's and XSI's, in three modes (**Volume**, **Surface**, **Object**), with "a beautiful gradient to see the effect", and the result left as "a proper field deformer … grouped appropriately with the object", so the work stays non-destructive.

Their answers the same day:

1. A soft move always leaves a Field ("let's try it. If it's way too clunky, let's see what's possible").
2. Nudges of one kind in a row are one Field; "move 3x, rotate, then move again" is three ("This may be very hard to manage. We'll see.").
3. The order: Volume, Object, Surface on Cages, Surface on other shapes.
4. "Maybe for cages, soft selection can be both modalities, a transform tool and a field maker."

## What you would see

1. Select what you want to move: a Cage's points, edges or faces; whole objects; or, on a shape with no parts of its own, a spot pressed on its surface.
2. Press **B** (Maya's key; a pick) or tick **Soft** in the Inspector. The form is tinted from the selection outward: full colour where it moves fully, fading to nothing at the reach.
3. Hold **B and drag** sideways in the view to set the reach, as in Maya. A mode switch beside it says Volume, Surface or Object.
4. Move, turn or scale with the usual gizmo (W, E, R). The form follows as you drag.
5. Let go. A **Field** is in the Scene list, grouped with the object, holding that move. Select it to change its reach, its falloff or its move; hide it to see the form without it; delete it to take the move back.
6. Keep nudging the same way and the same Field takes it. Change from moving to turning, or change the selection, and the next let-go leaves a new Field.

## What Esper has today

- **The Field**: a ball with a radius and a strength; it moves, turns and scales what lies inside it, fading by a smooth curve to nothing at its edge. It bends every shape, Cages too, and is aimed at its parent or at named siblings.
- **Paint** on a Cage's points: a weight for each point, so a move carries them unequally. It changes the cage itself.
- **A limit that matters here**: the fast display bends one form by **three Fields or Lattices at most** (two orders of bending). With more, the form is drawn from its mesh, which is slower to follow a drag. Each bend costs every pixel a search for where the clay came from. (Raised to twelve on 30 December, where the graphics card has the room.)

## How each mode would work

**Volume.** The Field learns two things: a **core** inside which the move is whole (so a ring round a tube moves as one, with the fade beginning outside it), and a choice of **falloff curve** (smooth, linear, sharp, dome). Its ball is fitted to the selection, stretched to an egg where the selection is long. Nothing else about a Field changes, and old Fields read as before.

**Object.** A tick on the Field: **Move shapes whole**. Each shape in its reach moves by the weight at its own pivot, without bending. For scattering and arranging.

**Surface.** The weight goes by distance along the form, not through the air, so one finger moves without the one beside it.
- On a **Cage** the distance is walked along the cage itself, point to point. Cheap, and exact enough.
- On **other shapes** there is no mesh to walk. The distance is measured through the clay on a grid, when the selection is made and again when the form changes. This is the hard stage: it costs time and memory, and has to be measured before it is promised.

## The Cage: the Field moves the cage's points (the main pick)

A Field over a Cage can work in two ways:

| | Bends the finished clay (as Fields do today) | Moves the cage's points (recommended) |
|---|---|---|
| Limit of three on the fast display | Counts against it | None: any number |
| The Cage's smooth light | Lost (a bent group is lit the plain way) | Kept |
| Cost while dragging | A search per pixel per Field | As dragging a point |
| Surface mode | Needs the grid measurement | Falls out of the cage's own layout |
| The form | The clay itself is bent | The cage is bent and the clay follows, as in Maya |

In both the Cage's own record is untouched: the Field holds the move, and hiding or deleting it gives the form back. The pick: a Field made by soft-selecting a Cage's parts moves that Cage's points. A Field added by hand stays as it is.

## On a Cage, two ways to use it (the owner's fourth answer)

A switch on the bar beside Soft: **Move points** or **Leave a Field**.

- **Move points**: the transform tool. The cage's own points move by their weights and nothing is left behind, as a plain drag does. Ctrl+Z is the way back.
- **Leave a Field**: the field maker. The same gesture, the same gradient, the same form on screen; the cage's points stay where they were and a Field holds the move.

Because a soft Field on a Cage moves the cage's points (the pick above), the two are the same sums: a Field is a soft move that is kept apart, and **Collapse** turns a Field into moved points. So the form you see while dragging is the same either way, and you can change your mind afterwards.

## The gradient

- Drawn only while the soft tool is out, by a display variant of its own (the bent-group display is already at the edge of what the test browser compiles; see the lessons in `CLAUDE.md`).
- Volume and Object: the weight is worked out at each pixel from the selection's shape. One short sum a pixel.
- Surface, and every mode on a Cage: the weights are laid into a small coarse texture and read once a pixel.
- Handles and the cage's wire are tinted by the same weights, so the effect reads even at half resolution while moving.
- To be measured on integrated graphics before it ships; the aim is no more than about 1 ms a frame on the Adreno.

## When nudges join (the owner's rule)

A new let-go goes into the last Field when all of these hold; otherwise it leaves a new one:

- the same selection, the same mode and the same reach;
- the same kind of move as the last (move after move, turn after turn, scale after scale);
- nothing else was done in between.

Undo steps back one nudge at a time either way.

## Picks, all theirs to change

1. **B** switches soft selection on and off; B held and dragged sets the reach.
2. The gradient runs from the selection colour (orange) through yellow to nothing, as Maya's does.
3. The Field left behind is named for what it moved ("Soft move", "Soft turn", "Soft scale") and numbered.
4. On a Cage, the Field moves the cage's points (the table above).
5. Falloff curves: smooth (today's), linear, sharp, dome. No curve editor yet.
6. A **Collapse** command: a Cage takes a Field into its own points (with stage 1, since it is the same sums); other shapes use Bake SDF.
7. Paint's weights stay as they are for now; once Surface mode is in, Paint could become a way to draw the soft selection by hand.
8. On a Cage the switch starts at **Leave a Field** (their first answer) and is remembered while the page is open.

## Stages

1. **Volume on a Cage**, in two steps. First the transform tool (Move points): B, the reach, the falloff, the gradient. It is the smaller piece, and the owner can judge the feel of the controls and the gradient on it. Then the field maker (Leave a Field), nudges joining, and Collapse.
2. **Volume on other shapes** (a spot pressed on the surface) and **Object**.
3. **Surface on a Cage.**
4. **Surface on other shapes**, after measuring what the grid costs.

## Not known yet

- What the gradient costs on the Adreno.
- Whether a Field that moves a Cage's points feels the same as one that bends the clay where the cage is coarse (few points inside the reach means a blunt fade).
- How many Fields on one object stay manageable in the Scene list.
- Surface mode on shapes without a cage: time, memory, and how it behaves where a form changes under its Field.

## What is built (27 December, the first step of stage 1)

The transform tool on a Cage, in Volume mode: `src/cage-soft.ts` (the sums), `src/cage-soft-view.ts` (the Inspector's row) and `src/cage-handles.ts` (the flow).

- **B** switches soft selection while a Cage's points show; **B held and dragged** sideways in the view sets the reach, with a dashed ring round what is chosen showing how far. The Inspector has a **Soft** row: a tick, the reach in millimetres and the falloff (Smooth, Linear, Sharp, Dome).
- With it on, every point within the reach of what is chosen (points, edges or faces) moves with it, by a weight that falls from 1 to 0 with its distance, measured straight through space between the places the points show at. A chosen edge is measured from along its whole length, a face from its sides and diagonals. Pinned points are never carried.
- The carried points' handles are tinted: yellow where they move nearly whole, through orange to a dim red where they barely move. With edges or faces picked, each handle shows the mean of its points.
- A drag of a handle, and the gizmo's move, turn and scale, carry them along, in one Undo step. The gizmo stands at what is chosen, not at the middle of all that moves. After each move the weights are measured again from where the points now are, as Maya does.
- The cage's own points move: this is the "Move points" way. Nothing is left behind.

**The gradient on the clay** (pull request #22): the display tints each pixel of the surface by its distance from what is chosen, by the same falloff (`src/soft-tint.ts` is the holder the handles fill and the display reads; the lines are behind `SOFT_TINT` in `src/sdf-raymarch.ts`, in a variant program made only while a soft selection asks). Not where shapes are drawn as meshes, in a bent group, or under Analysis and Matrix. At most 32 stretches.

In a turn a carried point goes its weight's share of the angle round the same centre (`src/turn-share.ts`), so it keeps its distance from the axis, as in Maya (the angle is the one the hand has turned through since the gesture began, past a half turn and past whole ones: a matrix alone knows only the shorter way round); in a move or a scale, its share of the straight way. Paint's own weights go the straight way in a turn too, as they always have.

How it is done: the carried points are extra targets after the chosen ones (marked `selectionSoft`, with a `selectionWeight`), so the handles' drag and the gizmo move them by the weights they already honoured for Paint; nothing in how a Cage's move is worked out changed (`src/cage-edit.ts`).

Picks made while building, theirs to change:

1. **B is soft selection while a Cage's points show, ahead of the Mood Board**, which has B everywhere else (its button and Search still switch it there).
2. **The reach starts at 35% of the Cage's longest side**, and is kept from Cage to Cage while the page is open.
3. **A value typed into the Inspector's Position moves only what is chosen**, not the points carried along.
4. **The settings are not saved with the project** (they are the tool's, not the form's).

**The Field left behind** (pull request #23): with **Leaves: A Field** in the Soft row (the start; **Moved points** is the transform tool above), a move, a turn or a scale leaves a Field under the Cage and the Cage's own points stay.

- **What a soft Field is**: an ordinary Field object whose data has a `soft` part: what was chosen as stretches in the Field's own frame (seven numbers each: two ends and a weight; at most 256) and the falloff. Its Radius is the reach, its Strength multiplies the weights, and its Translate, Rotate and Scale are the move. It stands under its Cage in the Scene list (`parentId`).
- **It bends no clay**: the display, the mesher, the meshes' own bending and the grouping rule never see it (`scopedModifiers` and `bender` in `src/sdf-deformation.ts` and the scopes in `src/modifiers.ts` leave it out). Instead the Cage's form is its own record with each of its visible soft Fields' moves applied to its points, in the list's order (`cageForm` in `src/cage-fields.ts`), and that form is what the grid is made of (`src/cage-volumes.ts`), so the display, exports, bakes and Detail all have it. A pinned point stays; a hidden Field takes no part.
- **The sums** are the soft drag's: a point's weight is the Strength times the greatest of (stretch weight × falloff of its distance from the stretch); it turns by its weight's share of the angles, scales by its share, and travels its share. `scripts/cage-fields.test.mjs` holds a Field made from a move, a turn, an even and a tilted scale against the drag itself, for all four falloffs.
- **From a gesture to a Field** (`softFieldMade`): a move stands at the middle of what was chosen; a turn on the turn's line, its Y along it; a scale at the point that stays, its axes along the scale's. Anything else (a turn with a slide, a shear) leaves none and the points move. So does a gesture in which what is chosen whole did not all make the one change, or the carried points did not come along: a value typed in a Position box.
- **While dragging** the Field is shown before it is kept (`previewCageField`), so the form on screen is the form that stays. Escape leaves nothing: the page lays the points out once more after it and ends the gesture, and the handles do nothing with that. At the let-go the page makes the Field's row inside the gesture's own Undo step.
- **Joining** (`softFieldJoined`, and `kept` in `src/cage-handles.ts`): the next let-go goes into the last Field when it is the same kind (a turn about the same direction, a scale along the same axes), the same parts are chosen with the same weights, the reach and falloff are the same, and neither the Cage's own record nor that Field changed in between. A turn about a line beside the Field's own is, with it, one turn about a third line, and a scale about another point one scale about a third: the Field goes to stand there, its stretches kept where they are in the world (the gizmo stands on the surface, which shifts with every nudge, so this is the usual case), unless that is farther off than the Field reaches. A turn within half a degree of the Field's direction counts as along it (the gizmo's ring that faces the eye leans by a hair as the gizmo shifts).
- **Collapse** (`cageCollapsed`): the Field and the soft Fields above it are written into the Cage's own points and removed; the form stays. It stops where one of them is hidden.
- **A point dragged under Fields with soft off**, or with Moved points, goes where the hand puts it: its own place is solved backwards through the Fields (`cageBaseUnder`).
- **A selected soft Field** shows its reach as the gradient on its Cage (`softFieldShown`), and a drag of it by the gizmo draws the Cage as a drag of its points does.
- **In the project**: `rust/src/project.rs` reads and writes the `soft` part and refuses an unsound one.

Picks made while building this, theirs to change: the nine listed in its STATUS entry (27 December), chief among them that with A Field the reach is measured between the cage's own points, not between the places the points show at, so that what was chosen moves whole.

**Volume on other shapes** (pull request #24, stage 2): `src/soft-spot.ts` is the flow, wired in `src/main-tools.ts`.

- **A spot in place of points**: with Soft on and one shape or group selected, a press on its surface chooses a spot, a target such as a Lattice's point is (`userData.softSpot`), which the gizmo, the Inspector's boxes and a drag of its button move. It is let go when the shape is moved by anything else.
- **What a nudge leaves is an ordinary Field** under the shape, its ball centred where the spot was, its radius the reach. It bends the clay as Fields always have, and has no `soft` part. It is in the scene from the drag's first step, so the form on screen is the form that stays; Escape takes it out. Nudges join by the sums a Cage's soft Fields use (`softFieldMade`, `softFieldJoined`): what was chosen is kept beside the Field in memory only.
- **Fields that flow** (`flow` in the Field's data, `fieldSteps` in `src/field.ts`): the Field's change is carried out in equal steps, the last a part-step, each centred where the one before brought the middle. A step is at most a quarter of the radius, 12 degrees, or a scale of 1.25, and there are at most 32. A plain Field folds once its move passes 8/15 of its radius (the falloff's steepest slope is 15/8). A change within one step is the plain Field, to the bit, and Fields without `flow` are untouched. `rust/src/project.rs` reads and writes it.
- **On the display** (`src/sdf-warp.ts`, `src/sdf-raymarch.ts`): the bent group's program runs the steps. Ahead of a long pull space is squeezed too hard for the warp texture to hold a guess, so the rest point is found by undoing each step in turn (`warpBack`); a ray goes no farther than to the tube the ball sweeps, and by a tenth of the ball within it (`warpRoom`); and the least stretch is read off the inverse, since a float has not the digits to square it (`mostStretch`).

**In one press and drag** (30 December, the owner's word of 29 December): with Soft on, a press on the selected shape's clay is *armed* and the pointer's first 4 pixels are held back from the view; dragged on, `pull()` in `src/soft-spot.ts` chooses the spot where the press was and goes on as a drag of its button does. It listens on the press's way up, after the gizmo has had it, and lets the release go on to the view, which counts the pointers that are down. **Pull** (`free` or `normal`) says how the clay goes; on the shown side of a mirror the hand's move is turned over with the place (`flip` in `spotPlace`). The gizmo at a spot stands along the surface unless Axes is World (`orientation()` in `src/tools.ts`).

**What is drawn on a pulled form** (31 December). A cut tool puts its cutter beneath the shape it cuts, and a Field or a Lattice bends all that stands there. So a line across a horn that a spot had pulled out went with the clay, and took nothing off. On surface puts a shape beside the one it is drawn on, so in a group that had been pulled the new shape was carried off its place in the same way. Now both keep the ids of what bent the form when they were drawn (`staysAsDrawn`; `userData.unbentBy`, in project files too). Those do not bend them, nor what stands beneath them (`bentBy` in `src/sdf-deformation.ts`, the one place that says what a Field or a Lattice bends), and what comes later bends all of it. So the first pull after a cut leaves a Field of its own and is no nudge of the one before (`last` in `src/main-tools.ts`). A form then has a set of bends for each time it was cut and pulled again. The display draws two, and sends a third to the form's mesh.

**Object (28 December, stage 2's second half).** A shape's own place stays the place it is seen at, always; the Field keeps each shape's share of its move (`whole`, by id, in its data), and `src/whole-fields.ts` moves the shapes on or back by the difference whenever a Field is changed, hidden, shown or removed: at each frame, and before each step of Undo is kept. So the display, picking, Align, cuts, the engine and exports need know nothing of it, and such a Field bends nothing. The other way, places at rest with the move worked out whenever they are read, would have reached every one of them. The tool is `src/soft-objects.ts`, behind the same switch and row as the spot (`src/soft-spot.ts`). What goes along, the picks and the limits are in the STATUS entry of 28 December.

**Surface on a Cage** (pull request #26, 28 December, stage 3). The Soft row's **Mode** says Volume or Surface, and so does a soft Field's own row.

- **The weights** (`softAlong` in `src/cage-soft.ts`): the shortest way from point to point over the faces of all the cage's cells, along their sides and straight across them (`cageLinks`), by the falloff. It begins at the points that were chosen, never at one that is merely near them on another finger.
- **The Field** keeps its stretches, as in Volume, and `soft.along`: which of the cage's points its stretches end on, and how it stood on the cage then. While it stands so, the reach goes out from those points. When a tool cuts or merges the cage, `softFieldsHold` gives it their new numbers in the same Undo step (a point merged away hands over to the one next to it along the cage); when the Field itself is moved, it takes hold of the points nearest it there. Its weights are walked anew on the cage as the Fields before it leave it (`sharesAlong` in `src/cage-fields.ts`).
- **A point dragged under such a Field** changes the ways along the cage, so all that are dragged are solved together (`cageBaseUnder`, Anderson's sums, 40 rounds at most, the best kept). Walking the ways again round by round, with no look at whether it came nearer, threw the point far off once the Field had moved more than half its reach.
- **The gradient** (`src/cage-tint.ts`, since 30 December): how far out each of the cage's points lies along the form is spread over the clay's own skin (the engine's patches, sent with each grid as `CageBuilt.skin`), smoothed there by about a third of a patch, and laid into a grid of about 44 steps along the longest side (32 while a drag's previews come). The display reads it once a pixel, in the texture slot Matrix uses (the two are never on together, and WebGL promises no more slots), and then takes the falloff. What is kept is how far out, not the tint: where two parts touch, the mean of chosen and far off is the reach's end, not half the tint. The patches' own places are used, not those brought to the surface: a buried place would be brought out onto the part that buries it. Until then each pixel went by the 64 nearest of the cage's points, which coloured a part that only came close (the owner's picture of 29 December); more points, at the middles of edges and faces, gave fewer such patches and a gradient broken into cells.

**Strength** (28 December, the owner's wish: "something for opacity"): `src/soft-strength.ts`. The hand's own change is softened before anything is made of it: the gizmo's in `applyGroup` (`src/tools.ts`, asked for by `softShare`), a dragged handle's or spot's where its travel is read. A move goes its share of the way, a turn its share of the angle, a scale its share about the same point. So what the handles, the Fields and the joining of nudges read is simply a smaller move, and none of them knows of it.

Not built yet: Surface mode on other shapes (stage 4).

**First measurement for stage 4** (28 December, Node on the owner's PC, plain JavaScript, two test forms: two fingers with 4 mm of air between them, and a ball 100 mm across). The way through the clay from a spot, walked outwards on a grid over the whole form:

| Cells along the longest side | Reach 35 mm: sampling and walking | The whole form | Held as half floats |
|---|---|---|---|
| 48 | 16 to 17 ms | 18 to 65 ms | 0.04 to 0.27 MB |
| 64 | 19 to 32 ms | 34 to 158 ms | 0.08 to 0.60 MB |
| 96 | 44 to 107 ms | 78 to 608 ms | 0.25 to 1.94 MB |

At 64 the way was within 0.8 mm of the true one, over ways of 30 to 90 mm. At 48 (a step of 1.9 mm) the 4 mm of air was bridged, and the other finger's tip came out 32 mm away: a gap has to be about three steps wide to keep two fingers apart. So the walk itself is cheap enough to make at each new spot. **Not measured, and likely to decide it**: what the display pays to read that grid at every step of a ray through the bent form, on the Adreno above all; a blended or converted form's own sampling, dearer than these two; and what a Field does when the form beneath it changes, for then the grid is made again.

**The harder part is the air** (from reading how Fields are drawn, not yet tried). A Field on a Cage moves points; on any other shape it bends the space the shape stands in, air included, and the display and the mesher ask, for each place, which place of the unbent form landed there. In Volume the weight fades evenly through the air, so there is one answer. In Surface one finger has a weight near 1 and the one beside it 0, with 4 mm of air between them: across that gap space is torn or laid over itself, and a place there has two answers or none. The likely sight is a cut or a smear between the fingers, just where the mode is wanted. So a trial has to show that first, on two fingers with a small gap, before any page is built round it.
