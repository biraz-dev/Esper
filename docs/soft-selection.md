# Soft selection that leaves a Field (design note, 27 December)

Approved by the owner on 27 December ("Sounds like a good plan. Let's see how this goes."); every pick is still theirs to change. **Built so far**: the first step of stage 1, the transform tool on a Cage ("Move points"), without the gradient on the clay itself; see "What is built" at the end.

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
- **A limit that matters here**: the fast display bends one form by **three Fields or Lattices at most** (two orders of bending). With more, the form is drawn from its mesh, which is slower to follow a drag. Each bend costs every pixel a search for where the clay came from.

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

Not built yet: the gradient on the clay itself (today the points are tinted, not the surface); "Leave a Field" and Collapse; nudges joining; Surface and Object modes; other shapes.
