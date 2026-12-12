# Reviewing Matrix: a guide for one or two sittings

*26 November 2026. A reading guide only: nothing here changes the site. Everything it points to is already in the design notes and in [`STATUS.md`](STATUS.md); where they say more, they win.*

## What is live, and how to answer

Everything from the seams to the mother mould is live on **https://biraz.dev/Esper/** (the last step went live at 18:25 UTC on 25 November). Each new part sits behind a tick or a slider that starts off, so until you use them Matrix looks and behaves as it did before.

**Every pick below is built and yours to change.** I chose each one the most cautious way I could while you were away. To answer, give the note and the number with a word, for example:

- "Blocks 11: keep."
- "Mother 15: lugs 40 mm wide."
- "Mother 50: lay the halves out ready for the slicer instead."

Anything you do not mention stays as it is. "Keep the rest" is a perfectly good answer.

**Before you start:** hard refresh the page (a cached old build has caused false alarms before), and open Stats → Performance, so you can note the frame time at each stop (see the last section).

**A good form to begin with** is a ball with two holes at right angles, which makes three pieces. It is the form every step was tested on, made as the tests make it. With Settings → Scene units on mm (without units Matrix has to guess the form's size, and the sizes this guide quotes will not match):

- a sphere 40 mm across;
- two cylinders 6 mm across and 30 mm long, each set to Subtract: one lying left to right with its middle on the ball's right-hand side, the other lying front to back with its middle on the ball's front. So each hole goes 15 mm in and stops 5 mm short of the middle, and the two never meet (the tests keep them apart on purpose);
- Blend set to 0 on all three shapes, so the holes are hard cuts. A new shape starts at Blend 0.25, and a cut is as soft as the softer of its own Blend and the ball's.

Then a plain ball 40 mm across, which makes two pieces. Then one of your own figures.

## The walk-through, in the order you would use it

### 1. Matrix on: the colours and the count

**Press** Matrix in the View panel (under draft Analysis) and wait a few seconds for the fine check. Detail (Normal or Fine) is on the Matrix bar.

**You should see:** the form coloured by piece, an arrow for each pull, and the line at the top of the view giving the pieces, any trapped areas and, at the end, what the solid pieces do ("Solid pieces: they come off in any order", an order, or which pieces are stuck). Take a piece out (click its arrow) to see its draft as a heat map. On the bar, **Heat: Thermal** runs blue through green and yellow to red and white-hot.

**This lets you judge:** the seven questions of check B (answered on 21 November, [table](#check-b-the-solid-pieces-matrix-check-bmd)); the Thermal colours, whether its yellow should follow your draft setting, and whether the faint red stripe on held surface is enough while turning (not in any note; yours since 22 November, [table](#picks-that-live-only-in-status)); and whether a pop remains when you let go of a pull's arrow.

### 2. Seams

**Press** the **Seams** tick on the Matrix bar.

**You should see:** a see-through ribbon standing off each border out to the 25 mm wall. It is slate where the seam has its 5 degrees of draft and red where it does not, or cannot be judged. Along each seam there is a pale blue band (the bearing land), and beyond it light and dark stripes with a rippled edge (the joggle's waves). Four sizes appear beside the tick: **Land** 4, **Waves every** 30, **high** 3, **Relief** 0.2 mm. Change one and the ribbons follow at once. The line counts the seams ("3 seams, 1 with a joggle, 2 plain, …") and names any faults: "has no draft", "loses its draft further out", "runs back into the form", "where pieces 1, 2 and 3 meet there is no draft", "cross in the wall".

**This lets you judge:** the six seams questions ([table](#the-seams-matrix-seamsmd)). Also the joggle's six picks and the three picks for where pieces meet, which are only in STATUS ([table](#picks-that-live-only-in-status)). And one question asked on 23 November: **a seam rounding a corner often shows some red even when it is sound. Does that get in the way on your real forms?**

### 3. Explode

**Drag** the **Explode** slider (on the Matrix bar, between Heat and Wall) to the right. Each time it leaves its rest on the left, the fine check runs once more (a second or two, longer with Wall or Mother ticked): while the slider rests, nothing of the exploded view is kept, neither the pieces' patches nor their walls.

**You should see:** each piece's patch of surface sliding off along its pull, one at a time in the order found, with the form left behind in its colours. On the ball they slide together ("any order"). A stuck piece stays on the form striped red; a piece that is not certain slides striped pale. With Seams ticked, each piece carries its ribbons. The line ends "Exploded view: one piece at a time, in the order 1, 2, 3".

**This lets you judge:** blocks questions 1 to 9 ([table](#the-blocks-matrix-blocksmd)). Also: do pale stripes on most pieces help, or are they noise? On real forms "not certain" is common today.

### 4. Wall: shells, blocks and backs

**Press** the **Wall** tick (just right of Explode), with Explode moved to the right.

**You should see, by number of pieces:**

- **Two pieces (the ball):** two **chamfered blocks**. Each is a box square to the pulls, with 10 mm chamfers and sides tapered 5 degrees. The cavity is inside and the seam faces (with land and waves) make the parting. The line says, for example, "Wall: two chamfered blocks, 90 × 90 mm across, 45 and 45 mm tall; their outsides meet nothing as they come off; 25 mm all round". The solid pieces' words become "Solid pieces as chamfered blocks: …".
- **Three pieces or more (the ball with two holes):** each piece comes off with a **back**, a wall off the form, smoothed so that a two-part mother mould can lift off along one of the scene's three directions (the lift). Where the form hollows in, the backs fill the hollow. The buttons are shallow round hollows, up to two on each back, only where the back faces the lift. On this form the lift runs sideways (left and right, or front and back: the two holes are alike, so it can be either), so the two pieces pulled along the lift have one button each, and the third, pulled across it, has none. Two boxes appear beside the tick, **Buttons** 20 **deep** 5 mm; a change runs the check once more. The line names the lift and the buttons, for example "lifting off left and right; buttons 20 mm across and 5 mm deep: one on pieces 1 and 2, none on piece 3 (no room on its back facing the lift)".
- **Where blocks or backs cannot be made** (pulls not near enough opposite, no seam judged, a form over about 0.6 m): plain **shells**, 25 mm thick, striped pale. A wall thinner than 15 mm is red and named on the line; between 15 and 25 mm it is only said.

**This lets you judge:** blocks questions 10 to 12, 14 to 40 ([table](#the-blocks-matrix-blocksmd)). Question 23, the thin wedge where two pieces meet in a crease or a hole, is the one to look at hardest on your own forms. It is mostly settled for two blocks. For three pieces or more it stays open until a form's seams are sound all along. Also one question of 27 November that is only in STATUS ([table](#picks-that-live-only-in-status)): should the button and joggle sizes travel with a project? Today they are kept in this browser only.

### 5. Mother: the halves, keys, lugs, pour, grid and sections

**Press** the **Mother** tick (beside Wall, after the button sizes). The fine check runs once more (several seconds), with two pieces too: they get no mother mould, but the pour opening and its filling and draining check are worked out then. Unticking it with three pieces or more runs the check again as well, so that the backs' buttons go back to where Wall alone puts them (with Mother they keep clear of the pour opening); with two pieces, unticking asks nothing. Then move Explode a little to the right, so the halves are just lifting.

**You should see:**

- **The halves:** two printed halves in pale grey (the lower one a shade darker). They lift off first, one each way along the lift, and then the pieces come off in their order. They are called upper and lower whichever way the lift runs: where it runs sideways, as on this form, the upper half is the one that moves to the right (or towards the front). The parting flange is 20 mm wide and drawn paler. Raised buttons on the insides are in the colour of the piece each sits in.
- **Keys:** three small cones on the lower flange, unevenly spaced so the halves close only one way, with sockets in the upper flange.
- **Clamp lugs:** tabs 25 mm out past the flange in pairs across the mould, each with a shallow dimple for a clamp's pad. On two blocks the lugs sit on the blocks' long sides instead, and the line says "Mother: none for two pieces (the blocks clamp on their own; …)".
- **The pour:** a funnel at the form's top, 25 mm across where it meets the form, widening to 45 mm, carved into the pieces it crosses, with a plaster collar. Over it is a hole 55 mm across through the mother mould: through the upper half where the lift is up and down; where it runs sideways, as on this form, the hole crosses the parting and each half has a notch of it (the line says "split by the parting"). The line adds "· Pour: … fills and drains", or names a high point where air would be caught.
- **The grid:** each half is ribs with openings (rings and staggered struts), solid round the flange, the buttons and the hole. Where its outside reaches furthest along the lift it is cut flat, a foot to stand on as it prints, cavity up: on this form the feet are on the sides, since the lift runs sideways. The flange is chamfered underneath as it prints.
- **The printing check and sections:** the line says each half's size at the mould's size and whether it fits the H2S as it prints. On this ball the only places wanting support are the lugs' tabs (and one small place on each half, a few millimetres out, where the hole notches the flange). For **sections**, make the same ball with two holes five times larger (a ball 200 mm across, its holes 30 mm across and 75 mm deep): it still makes three pieces, and each half is cut into 2 sections with a ridge along the cut for clamps. A plain ball that size will not do: it makes two pieces, and two pieces get no mother mould. The large ball also shows question 56: on a form that large the halves have no keys.
- **Stats' size basis:** switch fired and wet with Mother ticked. Where a half was cut into sections, the check runs again at the new size.

**This lets you judge:** mother questions 1 to 46 ([table](#the-mother-mould-matrix-mothermd)), above all 3 (the skin, now the grid), 6 (the parting), 14 and 15 (the clamps), 16 (the pour), 21 (what a pair of lugs is), 29 (the pour only with Mother ticked), 34 (what "fills and drains" means), 37 (the grid's pattern), 40 (the tabs wanting support) and 44 and 45 (how sections are cut and clamped).

### 6. Make blocks

**Press** **Make blocks** (on the bar after Mother, before Seams; shown while Wall is ticked). It is greyed until blocks or backs are showing with the pieces apart and no piece stays on the form; its tip says why. The press takes tens of seconds, and the button reads Cancel meanwhile.

**You should see:** a new group in the Scene list ("… · blocks", or "… · pieces with backs"), with one object per piece, placed together as the mould closes, beside the form, at the mould's size (× 1.0753 for a model sized as fired). One Undo takes the whole set away. If you press with **Mother ticked**, you also get the lugs (two blocks) and the spare carved in, and with three pieces or more **Mother upper** and **Mother lower** (or "Mother upper 1 of 2" and so on), standing closed round the pieces. If a piece is in doubt, the first press says why and a second press makes the set anyway, with the doubt in each name.

**This lets you judge:** blocks questions 13 and 41 to 52, mother questions 47 to 55. The two I most want your eye on are mother 50 (halves closed round the pieces, or laid out ready for the slicer) and mother 52 (keep a failing section named, or add nothing).

### 7. Mesh Master and export

**Select** a block or a half and open **Mesh Master**. Its print check should pass, and it exports as an STL like any mesh. In the slicer, lay a half on its flat foot, cavity up.

**This lets you judge:** blocks 46 and 50 (the seam faces are plain for now: no joggle cut in, and neighbours meet within half a lattice step), and the whole set as a thing you would print.

## Every open question, by note

The picks below are copied from the notes. "(changed)" marks a pick that was changed after it was first written, by you or on review.

### The blocks ([`matrix-blocks.md`](matrix-blocks.md))

| # | The question | The pick that is built | See it at |
|---|---|---|---|
| 1 | One at a time, or together? | One at a time; together only for "any order" | Explode |
| 2 | How far a piece slides | Its own depth along its pull, then 35% of the form's longest side; no second slider | Explode |
| 3 | Stuck pieces | They stay on the form, striped red | Explode |
| 4 | Pieces not certain | Slide in their turn, striped pale, named on the line | Explode |
| 5 | Is the slider remembered? | No | Explode |
| 6 | The form under the pieces | Left as it is, in its piece colours | Explode |
| 7 | Tiles or a smooth skin | Tiles (the shells of Wall have real faces) | Explode |
| 8 | With a piece out | Every piece slides; only the piece out carries its ribbons | Explode, Seams |
| 9 | A Play button | Not built; say if you want it | — |
| 10 | Where 25 mm does not fit | A core is solid; flag under 15 mm; never thin a wall silently | Wall |
| 11 | The chamfered block's outline | The box: square to the pull, 10 mm chamfers, 5° taper | Wall, two pieces |
| 12 | Buttons on the backs | Hollows, two a piece, 20 mm across, 5 mm deep; sizes as settings | Wall, three or more |
| 13 | When blocks become real objects | (changed by you, 24 Nov: "Build it now") A Make blocks button now | Make blocks |
| 14 | Which size is shown | Model size on screen, mould size in what is made | Wall, Make blocks |
| 15 | Seam test kit not cast | Go on with the guesses (land 4, waves every 30 and 3 high, relief 0.2 mm) | Seams, Wall |
| 16 | How the wall is shown | A tick of its own, Wall, off, not remembered | Wall |
| 17 | What counts as a narrow place | (changed on review) Any angle between two pieces; more than 120° only for a core of one piece | Wall |
| 18 | A wall between 15 and 25 mm | Said on the line, not red | Wall |
| 19 | Which pieces get a shell | Only a piece that slides off, once off the form; stuck ones none | Wall |
| 20 | When a shell is striped pale | Whenever it cannot be relied on (not certain, a seam fault, under 15 mm); a thin back is solid red | Wall |
| 21 | The sides and the back | Sides are the seam faces, opaque, to the full wall; back straight off, a wall away | Wall (shells) |
| 22 | Joggle sizes on the sides | (changed 26 November) The sizes set now: a change with Wall ticked gives up the walls on show and asks the check for them again at once, as the buttons' sizes do | Wall, Seams sizes |
| 23 | The thin wedge at a seam in a crease or hole | Flagged in shells; not flagged for two blocks near a sound seam (step 3); for three or more, only beside a seam trusted whole (step 4), so in practice still open | Wall |
| 24 | Which two pieces get blocks | Pulls within 45° of opposite; otherwise shells | Wall, two pieces |
| 25 | How the box is turned about the pull | The tightest (tried every 3°) | Wall, two pieces |
| 26 | Where the box is widest | Midway between the seam's lowest and highest; both blocks narrow 5° from there | Wall, two pieces |
| 27 | The parting beyond the ribbons | Flat, square to the pull, blended between the nearest ribbons | Wall, two pieces |
| 28 | When blocks are checked, where it is said | (changed on review) Only with the tick; "Solid pieces as chamfered blocks: …" while shown | Wall, the line |
| 29 | A wedge at a seam | Not thin near a sound seam place where the parting stands 30° or more; otherwise red under 15 mm | Wall |
| 30 | A seam that could not be judged | It shapes no parting; none judged gives "shells, not blocks" | Wall |
| 31 | A form that fills a corner of the box | A narrower chamfer; the box is not enlarged | Wall, two pieces |
| 32 | The mother mould's lift | One of the scene's three axes, the least plaster | Wall, three or more |
| 33 | "A mother mould can lift off them" | The cautious reading: 5° on every face, hollows filled in | Wall, three or more |
| 34 | Sharing the plaster beyond the wall | Nearest surface; by a trusted seam's face near it; faces drawn as grid steps | Wall, three or more |
| 35 | Where the buttons go | Where the back faces the lift within 30°, wholly on its piece, as far apart as it allows | Wall, three or more |
| 36 | The buttons' shape | Part of a ball, never deeper than a quarter of its width | Wall, three or more |
| 37 | Button sizes as settings | Two boxes beside Wall, remembered in this browser | Wall |
| 38 | The check on the backs | Only with the tick, where an order was found; "Solid pieces with their backs: …" | Wall, the line |
| 39 | Question 23 with the backs | As for two blocks, beside a seam trusted whole | Wall |
| 40 | A form too large for backs (about 0.6 m) | No backs: shells, striped pale, said | Wall |
| 41 | How a block becomes a closed solid | Sampled, meshed, cleaned and checked; kept as meshes | Make blocks |
| 42 | How fine the lattice is | 128 steps at Normal, 192 at Fine | Make blocks |
| 43 | Where made pieces go | Together as the mould closes, beside the form along x; form untouched | Make blocks |
| 44 | A second press | A new group each time | Make blocks |
| 45 | Pieces in doubt | First press says which; a second makes them, doubt in their names | Make blocks |
| 46 | The joggle and land in the solids | Not cut yet: plain seam faces, said | Make blocks, Mesh Master |
| 47 | Two blocks' cavities | A piece with surface on the other block's side is in doubt, named | Make blocks |
| 48 | The mould's size | Stats' size basis and clay (7%: × 1.0753 when sized as fired); nothing yet for plaster expansion or the printer | Make blocks |
| 49 | How far solids are simplified | Within a quarter of a lattice step | Make blocks |
| 50 | Neighbours simplified apart | Measured and said: within half a step; keeping shared faces fixed is the next step if you want it | Mesh Master |
| 51 | Blocks that land during a drag | (changed 26 November) Added after it, in their own undo step; refused, saying why, if the form, the pieces on show, the buttons' or joggle's sizes, or the Wall or Mother tick changed meanwhile, or after two minutes | Make blocks |
| 52 | A piece that cannot be closed | Nothing added for it; the others are; said | Make blocks |

### The mother mould ([`matrix-mother.md`](matrix-mother.md))

| # | The question | The pick that is built | See it at |
|---|---|---|---|
| 1 | Printed or plaster | Printed | Mother |
| 2 | How many parts | Two, along the backs' lift | Mother |
| 3 | The skin | 5 mm solid at first; now the grid, ribs at least 6 mm wide and 12 mm deep | Mother |
| 4 | Flange width | 20 mm | Mother |
| 5 | Flange thickness | 10 mm each half (20 together) | Mother |
| 6 | Where the halves part | Follows the backs' rim, drafted at least 5° | Mother |
| 7 | How the buttons fit | Exactly; a clearance once measured | Mother |
| 8 | How it comes off in Explode | First, on the same slider | Mother, Explode |
| 9 | The pieces under it | Shown assembled under it | Mother, Explode |
| 10 | Which size is said | Model size on screen, mould size in words and in the fit | Mother, the line |
| 11 | "Fits the printer" | (changed on review, then replaced by 43) Judged as each half prints, cavity up | Mother, the line |
| 12 | Doubt | Drawn, striped pale, said | Mother |
| 13 | Keys between the halves | Three cones, 10 mm base, 6 mm tall, sides 10°, unevenly spaced | Mother, flange |
| 14 | Where the clamps go | Lugs in pairs across the flange, never fewer than four, only where the flange leans under 15°; spacing read as picks 21 and 22 say: at least one lug every 120 mm of rim | Mother, flange |
| 15 | The lugs' size | 30 mm wide, 25 mm out, 20 mm thick together, dimple 12 mm across and 1.5 mm deep; to check on a real clamp | Mother, lugs |
| 16 | The pour opening and spare | At the highest point: 25 mm opening, spare 30 mm tall widening to 45 mm, carved into the pieces, hole 10 mm wider in the mother mould | Mother, Pour |
| 17 | A half too large for the printer | Clamped sections, a ridge along each cut | Mother, large form |
| 18 | Printing pose | Cavity up, on a flat foot | Mother, the line |
| 19 | Two-piece moulds | No mother mould; lugs on the blocks' four long sides | Mother, two pieces |
| 20 | When the blocks' lugs show | With the Mother tick | Mother, two pieces |
| 21 | What a lug and its pair are | A lug is one clamp; pairs across the mould | Mother, lugs |
| 22 | How the 120 mm is measured | (changed on review) Round the flange's edge, evenly, then slid, then measured again; a lug more in any gap still over 120 mm | Mother, lugs |
| 23 | A key on a leaning flange | (changed on review) Square to the lift, 6 mm over the lowest of the flange under it, only where that rises 2 mm at most | Mother, keys |
| 24 | A lug's parting | Flat, fitted to the flange beside it | Mother, lugs |
| 25 | Where a dimple sits | The tab's middle | Mother, lugs |
| 26 | Plaster left over a socket | 4 mm, nothing added | Mother, keys |
| 27 | The blocks' lugs | The four long sides, straight across | Mother, two pieces |
| 28 | Lugs and the printer | The lugs count (50 mm more across) | Mother, the line |
| 29 | Which tick the spare lives behind | (changed on review) Mother | Mother, Pour |
| 30 | Buttons and the opening | (changed on review) Kept clear only with Mother | Mother |
| 31 | Plaster thicker than the spare | Funnel carried up through it at 5° | Mother, Pour |
| 32 | The collar | A plaster collar, 5 mm lip | Mother, Pour |
| 33 | Where the spare is split | 48 ways round, by the plaster's sharing | Mother, Pour |
| 34 | What "fills and drains" means | One test, straight up and straight over, high points over 2 mm named | Mother, the line |
| 35 | The opening on the top | Over the highest point, 25 mm whatever the top; a narrower top named | Mother, Pour |
| 36 | The hole where the lift is sideways | A notch in each half, split by the parting | Mother, Pour |
| 37 | The grid's pattern | Rings and staggered struts round the foot | Mother, grid |
| 38 | Where the skin stays solid | Round the flange, the buttons and the hole | Mother, grid |
| 39 | The flange as it prints | Chamfered underneath (about 48°) | Mother, grid |
| 40 | The lugs' tabs as they print | Flat, a little support under each, said | Mother, the line |
| 41 | The foot | Ribs carried down to a flat foot | Mother, grid |
| 42 | What the printing check counts | Over 45°, mid-air, bridges over 25 mm; ledges under 2 mm and creases let be | Mother, the line |
| 43 | "Fits the printer" as it prints | Cavity up only: on the 300 × 300 bed, no taller than 350 mm | Mother, the line |
| 44 | Where the cuts go | Along the plan's rows or columns, as few sections as fit, up to 4 × 4 | Mother, large form |
| 45 | How sections clamp | A ridge, 10 mm each side, 20 mm off; clamps at each end and every 120 mm | Mother, large form |
| 46 | Which size halves are split at | Stats' size, asked again when it changes | Mother, size basis |
| 47 | How a half becomes a solid | The worker's own triangles, cleaned only where a section has slivers | Make blocks |
| 48 | One object a section | Yes | Make blocks |
| 49 | Names and group | In the pieces' group: "Mother upper", "Mother lower 1 of 2" | Make blocks |
| 50 | Where they stand | Closed round the pieces, not laid in the printing pose | Make blocks |
| 51 | Their size | (changed on review) The press's size; a size basis change meanwhile refused only where the halves would be cut otherwise | Make blocks |
| 52 | A section failing the print check | Kept, named "not print ready", said | Make blocks |
| 53 | Doubt | Said in their names | Make blocks |
| 54 | When the halves are made | With the Mother tick, through Make blocks | Make blocks |
| 55 | What the line says of printing | How each half was kept and the print check; the support places stay on the Matrix line | Make blocks |
| 56 | Keys on a large form, where a 20 mm flange has no room (new, 26 November) | **Not built: yours to choose** (a wider flange, a key that fits the coarse plan, or a finer plan; I recommend the second). Today such forms have no keys, and the line says so | Mother, the ball with two holes five times larger (200 mm across) |

### The seams ([`matrix-seams.md`](matrix-seams.md))

All six answered on 22 November ("Go with your picks on all six. We can always adjust after testing"). Listed so you can adjust them now you can see them.

| # | The question | The pick that is built | See it at |
|---|---|---|---|
| 1 | Seam test kit printed and cast? | Steps 1 and 2 went ahead; step 3 on the guessed sizes | Seams |
| 2 | Where the ribbons show | A tick, off to begin with | Seams |
| 3 | How far a ribbon reaches | The full 25 mm wall, see-through | Seams |
| 4 | Mend a red seam? | Only show it; you paint or draw the seam | Seams |
| 5 | Step 3 sizes | Land 4 mm, waves 30 mm apart and 3 mm high, relief 0.2 mm, as settings | Seams sizes |
| 6 | Where three pieces meet | Red like any other stretch, the pieces named | Seams, the line |

### Check B, the solid pieces ([`matrix-check-b.md`](matrix-check-b.md))

All seven answered on 21 November ("Go with your picks on all seven").

| # | The question | The pick that is built | See it at |
|---|---|---|---|
| 1 | A core in a straight hole | Left to the seams | The line, Seams |
| 2 | A ragged line between two pieces | Shown; you paint it straight | Matrix colours |
| 3 | Which wall to check with | Two-block moulds as chamfered blocks once drawn | Wall |
| 4 | Where to show it | The end of the Matrix line | The line |
| 5 | Large forms | Say "rough look"; Detail is yours; the eight-box limit kept | The line |
| 6 | While you drag | Wait for the fine check | The line |
| 7 | How much to let pass at a seam | About 2 mm on a 100 mm form until the seams are drawn | The line |

### Picks that live only in STATUS

These were built with picks written into their STATUS entries, not into a note. The last is a question only: nothing was built for it.

| Where | # | The question | The pick that is built |
|---|---|---|---|
| The joggle (23 Nov) | 1 | The wave's shape | A rounded sine |
| | 2 | Which way the waves stand | Half to either side of the plain face |
| | 3 | The ridges' direction | Straight out along the seam's rise, until the kit is cast |
| | 4 | Colours of land and waves | Pale blue land; ridges lighter, hollows darker |
| | 5 | The shortest waved stretch | One pitch, the waves stretched to fit |
| | 6 | When a seam counts as "with a joggle" | Any waved stretch |
| Where three meet (24 Nov) | 1 | How far red runs from a meeting without draft | Half the wall along each seam |
| | 2 | The joggle beside meetings | Plain beside every meeting, sound ones too |
| | 3 | The words | "where pieces 1, 2 and 3 meet there is no draft", "… cross in the wall", "not judged where …" |
| Thermal (22 Nov) | 1 | The gradient's colours; should yellow follow your draft setting? | As built; yours to adjust once seen |
| | 2 | Is the faint red stripe on held surface enough while turning? | As built: held surface white-hot under a faint red stripe |
| The sizes in a project (27 Nov) | — | Should Matrix's button and joggle sizes travel with a project (today they are per browser)? | Not built: per browser, as today, until the seam test kit settles the sizes (my recommendation) |

## Sizes that are guesses until something is printed or cast

- **Seams:** land 4 mm, waves every 30 mm and 3 mm high, relief 0.2 mm, until the **seam test kit** is cast.
- **Buttons:** 20 mm across, 5 mm deep.
- **Fit of printed parts:** no clearance between buttons and hollows, or keys and sockets (perhaps 0.2 mm wanted). Plaster's setting expansion and the printer's correction are set to nothing.
- **Clamp lugs:** 30 mm wide, 25 mm out, 10 mm a half, dimple 12 mm across and 1.5 mm deep, at least one every 120 mm, and the 15 degree lean limit. All of these want a real 2 to 3 inch spring clamp tried on a print.
- **Keys:** 10 mm across, 6 mm tall, sides 10 degrees, with 4 mm of flange left over each socket.
- **Mother mould:** 5 mm skin, flange 20 mm wide and 10 mm thick, ribs at least 6 mm wide and 12 mm deep, openings about 18 mm, a foot 2 mm into the outside, the chamfer under the flange at about 48 degrees, and the sections' clamping ridge (10 mm each side, 20 mm out). None of it has been sliced or printed yet.
- **Pour:** opening 25 mm, spare 30 mm tall widening to 45 mm, collar lip 5 mm, hole 55 mm, and pockets named over 2 mm.
- **Blocks:** 10 mm chamfers. The 25 mm wall (15 mm at the least) and the 5 degrees of draft are your own decisions, not guesses, but the wall is where step 2 flagged most forms as thin.

## Waiting only on your Stats from the Chromebook

Hard refresh first. Send a screenshot of Stats → Performance with the Display line showing, at each of these:

1. **Matrix while moving (option B, live since 22 November):** turn a heavy scene under Matrix. Resolution while moving should read "100% while moving" almost always, and come back to 100% within seconds after a hitch.
2. **Tighter boxes for converted meshes:** Suzanne as a To SDF object, **Matrix off**, turning, with Settings → Troubleshooting → "Tighter boxes for converted meshes" ticked, then unticked. That pair decides whether it stays, and only after it come the other two ideas for a cheaper converted mesh.
3. **Seams ticked** while turning (the ribbons are see-through, so they cost some overdraw).
4. **An arrow being dragged** (the border follows the arrow).
5. **Explode across**, at Normal and at Fine (35,000 to 41,000 more triangles at Normal).
6. **Wall ticked with Explode across**: shells, blocks and backs, at Normal and at Fine.
7. **Mother ticked with Explode across**: the halves as grids (about 55,000 triangles), with the spare.
8. **Make blocks:** how long a press takes on your helpers, and the frame time with a made set (pieces and halves) in the scene.
