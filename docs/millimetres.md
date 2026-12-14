# Millimetres as the standard: a design note

*12 December 2026. For the owner's approval; nothing here is built. It follows the owner's decision of 12 December: "everything in Esper should be in millimetres — this is the universal standard. But sometimes, we need to work in other units, so I like the idea of using math in the fields to modify this millimetre amount. Like if I know I need to add 10 inches to a number, I should be able to add +10in next to 100 mm to get the combined mm amount." It answers open items 27Nov-later-q1 and 27Nov-later-q1-line (units on export), 27Nov-q18 (lengths in Settings and other fields) and 27Nov-q5 (the size limit on nulls and the mood board), all in `docs/open-picks-2026-12-06.md`.*

*Line numbers are as of 12 December, with that day's batch (3MF and OBJ import, Hard edge) in.

## Decided by the owner, 12 December

The owner has **no saved projects** ("Esper is still in dev"), so nothing old needs to open: this replaces the note's compatibility parts and settles its questions.

- **Esper is millimetres, full stop.** Every scene, size box, readout, export and import is in millimetres. Plain units, centimetres and inches go as scene settings; **the Units setting is removed** (question 1). Other units are typed only through maths in the boxes (`100 + 10in`, `+2 ft`, `1/4"`), which no longer refuses a unit.
- **Starting sizes: the owner's own** (question 2, "B"): a **300 mm grid** ("a pretty standard size for a grid"), in **10 mm squares**; new shapes about **50 mm** (a ball 50 mm across). Every other absolute default scales with them. (Their printer, a Bambu Lab H2S, prints 340 x 320 x 340 mm.)
- **New shapes are made at Scale 1 with true sizes** (question 3); arrow keys step 1 mm, 10 mm with Shift (question 10); the crease shading and other fixed distances are set for millimetres.
- **No compatibility work** (questions 4 to 9 fall away): no plain-units mode, no old-file paths. CLAUDE.md's "old project files must always open" is relaxed until the first real project is kept.
- **Order: millimetres first**, then the `main.ts` split (question 11).

The rest of the note below is the research it was built from; where it plans for old files or plain units, these decisions win.

## In short

**What changes.** A new scene starts in millimetres. The grid is 400 mm across in 10 mm squares, a new ball is 40 mm across, a new box 25 mm, Blend 5 mm, and the view opens where it does today. So the first picture looks just as it does now, but every number is a real size: a new ball's Radius reads 20, and Stats gives its weight in grams. You can type `100 + 10 in` into any size box and get 354 mm, or `+10 in` to add ten inches to what is there. This already works in a millimetre scene; today's scenes simply do not start in one.

**Exports are always millimetres.** Export STL, Mesh Master's and the Hollower's Export STL write millimetres whatever the project's unit, and the line says "in millimetres". Moulds made with Make blocks export the same way. An old project in centimetres or inches now exports at its true size; today it comes out 10 or 25.4 times too small.

**Old projects open exactly as saved.** Nothing in a saved project changes size. A project in plain units stays in plain units, with today's grid and today's new-shape sizes. One in centimetres or inches stays so. A file that recorded no unit at all opens in plain units, as it would in a fresh browser today.

**What you will notice.**
- **New scenes:** they start in millimetres. Plain units are no longer offered for a new scene (question 5).
- **Your own millimetre projects:**
  - New shapes come in at 40 mm instead of 2 mm.
  - The soft shading in creases reaches as far as it does in plain units. Today in millimetres it is nearly invisible.
  - The grid becomes 400 mm in 10 mm squares, unless you have set your own.
  - Arrow keys in a size box step 1 mm, or 10 mm with Shift.
- **Units in Settings** stays; question 1 asks what it should do from now on.

**Cost.** About three to four working sessions, in two pull requests:
- The export in millimetres first. It is small and can go now.
- Then the rest, best after the `main.ts` split, since about 25 of the places to change are in that file.

Nothing about how plain-units scenes are drawn changes, so the 80-minute display comparison is not needed. A new test checks that a millimetre scene's first ball looks the same on screen as today's.

**Risks.**
- Today's browser tests all assume the scene starts in plain units, so they need a way to start there. Each new millimetre test has to be written fresh.
- Your own millimetre projects get the new defaults (question 6).
- An old project in centimetres now exports ten times larger than before. That is your decision, and the line says so.

---

## What decides the scene's scale today

### The unit is a label, kept in two places

- **The unit itself** (`src/settings-math.ts:1-13`):
  - The choices are `'units' | 'mm' | 'cm' | 'm' | 'in'`.
  - The default is `units: 'units'`, with `gridExtent: 20` and `gridSpacing: .5`.
  - It also sets `cameraNear: .01` and `cameraFar: 2000` (line 11).
  - `normalizeSettings` falls back to `'units'` (line 26).
  - The comment at lines 15-16 says it all: "Units label coordinates; they do not silently convert existing meshes or reinterpret a unitless STL on import."
- **Settings** (`src/settings.ts`):
  - It keeps the whole state in this browser under `esper-environment-v1` (lines 28-31, 98).
  - The units choice relabels and nothing else (line 109). Its own hint says "Changing units does not resize objects. STL has no unit metadata." (line 40).
  - The footer shows "Units: scene" for plain units (`src/main.ts:3232`, `src/index.html.in:339`).
- **The project** keeps the unit as `extras.units`:
  - `src/project.ts:52`.
  - Checked and rewritten by `rust/src/project.rs:2287-2292` (any of the five, else refused).
  - Every save writes it (`src/main.ts:3268`).
- **Opening a project sets the unit only if the file has one** (`src/main.ts:3274`: `if (document.extras.units) settings.setState(...)`).
  - A file without it opens in whatever unit this browser last used.
  - Such files exist: the bundled example `src/public/examples/nanovdb-field-cut.esper` has no `units`.
  - Once new scenes start in millimetres, such a file would open labelled millimetres unless this is changed (step 3).
- **Undo.** The unit, mesh detail and workplane are settings, not edits. An undo leaves them alone, except across an opening: an undo or redo there brings back those of the project on the other side (`src/main.ts:857-875`, `projectSettings`, `enterProject`; STATUS 28 November, line 290, the fault where an undo brought back "Units: cm").
- **Restore after a reload.** A change of unit alone is saved for Restore (`scheduleSettingRecovery`, `src/main.ts:3235`; STATUS 27 November).
- **The size of new objects is also kept per project.** `spawnScale` (default 1, `src/main.ts:634`) is written in each file as `defaults.spawnScale` (`src/project.ts:47`, `rust/src/project.rs:2135, 2242`) and restored by undo (`src/scene-state.ts:57`). Every new shape, Suzanne and null is made at that scale (`src/main.ts:1111-1112, 1132, 1462`).
- **A shape's own sizes** (Radius, Width and so on) are stored only when set.
  - Missing ones fall back to the unit-sized defaults in `src/sdf-primitives.ts:44-48` (ball radius 1, box 2/√3, cylinder radius 0.75 and height 2, ring 0.7 and 0.25, polygon height 1).
  - The comment above it (line 27) says why: "so old projects keep their original primitive defaults".
  - So new defaults must be written into new shapes, never put in place of these.

### Field maths with units already exists

- **Typing a unit** (`src/number-input.ts:63-66`):
  - In a millimetre scene, `100 + 10 in` gives 354, and `+10 in` adds 254 to what is there (checked with the file as it stands).
  - In a centimetre scene the same `100 + 10 in` gives 125.4 (cm).
  - In plain units a length unit is refused: "Choose real scene units in Settings to type lengths with units".
- **Fields that take a unit.** A field takes one only if it is known to be a length (`quantityOf`, lines 165-178).
  - Settings' Grid size, Grid spacing and Camera near and far are not marked as lengths, so they say "This value takes no units" (line 68). That is 27Nov-q18.
- **Arrow keys** step by each field's own `step` attribute, ten times with Shift (lines 247-260).
  - The steps are absolute: 0.1 for a shape's sizes (`src/sdf-primitives.ts:12`) and 1 for the channel box (`step="any"`).
- **A pitfall found on the way.** A shape's size boxes (Radius, Width, …) hold the size before the object's Scale. So on a ball at Scale 20×, typing `2 in` into Radius gives a ball 20 × 50.8 mm in radius.
  - This is why the proposal below makes new shapes at Scale 1 with true sizes, instead of at Scale 20×.

### Most of Esper already sizes itself by the form

A sweep of every part that measures something found that nearly all of it is relative to the form, the pixel or the grid. A ball 40 mm across is meshed, checked, hollowed and drawn exactly as a ball 2 units across. None of these needs to change:

- **Meshing (mesh Detail).**
  - The cell is a share of the form's size and its smallest part: `sdf.ts:457-461`, `samples = [40, 56, 80, 112]`, budgets in cells.
  - The Rust mesher works in coordinates divided by the form's size (`sdf.ts:439-441, 483-495`).
  - Its tolerances are shares of a cell (`rust/src/sdf.rs:1825, 1829`).
- **To SDF.**
  - Detail is the longest side over 96, and the presets are 64 to 256 samples across (`src/volume-types.ts:137-141`, `src/volume-quality.ts:3-25`).
  - Smooth is 96 cells across (`src/smooth-source.ts:30, 86-87`).
- **Shell.** A new Shell's wall is a twentieth of the smallest side, rounded (`defaultWall` in `src/hollower.ts`, `defaultShellWall` in `src/export-selection.ts`): 2 mm on the first 40 mm ball, as 0.1 on today's 2-unit ball. *(Since 13 December, the owner's pick: one rule for Shell and the Hollower, `defaultWall` in `src/hollower.ts`. A twentieth of the smallest side to the nearest half millimetre, so 2.5 mm on a new 50 mm ball through either; under 10 mm of smallest side to one significant figure, as it was; 2.5 mm with nothing to size it by.)*
- **Panels.** Key 0.6, spacing 5 and clearance 0.04 times the wall (`src/panel-cuts.ts:50-62`). The search steps and gaps are shares of the size (`src/main.ts:1576, 1617`).
- **The Hollower.**
  - Its starting wall is the same twentieth *(and since 13 December the same rule, rounding and all: see Shell above)*.
  - Its slider range, grid and bake cell are shares of the form (`thicknessRange`, `hollowVoxelSize` and `bakeVoxelSize` in `src/hollower.ts`).
  - Its Rust margins are in cells.
- **Mesh Master, the print check and the weld.**
  - Clean-up is 5% of a triangle's longest edge (`rust/src/meshmaster.rs:68`).
  - The print check's tolerance is the form's size × 2⁻²² (`rust/src/printcheck.rs:132-138`).
  - STL clean-up uses the same rule (`rust/src/stl.rs:83-89`).
  - The weld is exact.
- **Fields and lattices from Add.** They fit the selection (`src/main.ts:1215-1230`). The cut tools reach by the form's box and the screen (`src/screen-cut.ts:24-26, 77`).
- **On surface.** It sizes by the drag in screen pixels turned into lengths at the surface (`src/surface-draw.ts:111, 134`).
- **Relief and Emboss.** The design's size comes from the selection.
- **The GPU display.** The hit test, steps, normals, outlines, soft shadows (their softness is an angle, their reach the form's box), the floor shadow, wire lines and the Analysis colours are all in pixel footprints or shares of the form (`src/sdf-raymarch.ts:2155-2201, 1917-2095, 2652-2675`; `src/wire-display.ts:116-117`). There is no scene-size number in the shaders.
- **The gizmo, the view cube, handles and light pins.** Their sizes are on screen (`src/tools.ts:46`; the handles are page buttons over the view).
- **Snapping.** It follows the grid spacing (`src/snapping.ts:140`).

### Already in millimetres

- **Matrix** is told the millimetre in the scene's unit (`src/main.ts:3334, 3352`: mm 1, cm 0.1, m 0.001, in 1/25.4, plain 0).
  - Every Matrix size is in mm times that: the 25 mm wall, 15 mm least wall, chamfers, keys, lugs, buttons, the pour opening, the H2S's 300 × 300 × 350.
  - In plain units it takes a two-hundredth of the form's diagonal as a millimetre (`src/matrix-job.ts:324`).
  - A millimetre scene needs nothing new.
- **Stats** gives sizes in the scene's unit, cm³, and grams or ounces (`src/hud.ts:25, 52-66`). For plain units it says "choose real scene units in Settings". Shrinkage is a ratio.
- **3MF import** converts to millimetres from the file's own unit and says so (`src/three-mf.ts:16, 192, 234`). Settled on 12 December: 3MF sizes stay in millimetres whatever the scene's unit.

### What is absolute, and so sets the size of the first experience

These use fixed numbers in the scene's own unit. At plain units they give today's feel. In a millimetre scene they are 20 times too small, which is why millimetre scenes feel wrong today: a new ball is 2 mm across on a 20 mm grid.

| Where | Today (any unit) | In a millimetre scene it should be |
|---|---|---|
| Grid size and spacing (`settings-math.ts:11`; `main.ts:234, 242` at start) | 20, 0.5 | 400, 10 |
| Camera near and far (`settings-math.ts:11`; `view.ts:32, 34, 49`) | 0.01, 2000 | 0.2, 40000 |
| Starting view (`view.ts:247`, camera at 4, 3, 5) | 7.1 from the middle | 141 mm (80, 60, 100) |
| Nearest zoom (`view.ts:50-52`, at most 0.3) and orthographic height (`view.ts:37`, 3) | 0.3, 3 | 6, 60 |
| Farthest zoom (`view.ts:90`, 0.9 × far) | 1800 | 36000; this also keeps the fault of 28Nov-q1b (a 400 mm ball losing its picture past Camera far) out of reach for forms under about 4 m |
| Startup Suzanne (`main.ts:1857`; sized to fit a ball of radius 1, `models.ts:5-11`) | within 2 across | within 40 mm |
| New SDF shapes (`main.ts:1117-1136`, sizes from `sdf-primitives.ts:46-48`) | ball radius 1; box 1.155; cone and cylinder radius 0.75, height 2; ring 0.7 and 0.25 | radius 20; box 25; radius 15, height 40; ring 14 and 5 |
| Drawn polygon's height (`main.ts:1137-1143`, default 1) | 1 | 20 |
| Blend (`sdf.ts:38`; field `options.ts:155`) | 0.25 | 5 |
| Blend slider (`options.ts:156`, 0 to 2; `options.ts:615`) | 0–2 | 0–40 |
| On surface, a click with no drag (`main.ts:3014`, `spawnScale`) | radius 1 | radius 20 |
| New null's size, and a Panel cut over nothing (`main.ts:1111, 1462, 1522, 1725`) | 1, 2 | 20, 40 |
| Null size held to 0.01–100 (`locator.ts:44`; `tools.ts:147` holds each drag's own step) | 0.01–100 | each drag's step only, as 27Nov-q5 picks; the mood board starts at about 200 in mm |
| Radial's radius (`radial.ts:5`) | 2 | 40 |
| Circle path (`curve-geometry.ts:28`, `main.ts:3037`) | radius 2 | 40 |
| Add with nothing to fit (`main.ts:1219`, a 2-unit box; `1220, 1230` least 0.1) | 2, 0.1 | 40, 2 |
| Emboss: relief depth, plate, margin (`relief.ts:30`) | 0.2, 0.2, 0.1 | 4, 4, 2 |
| Contour: height, cookie-cutter wall (`contour.ts:23`) | 1, 0.1 | 20, 2 |
| Shell and panel fallbacks with no shapes (`export-selection.ts:132-133`; `sdf-scope.ts:72, 103`) | 0.1; 0.06 / 0.5 / 0.004 | 2; 1.2 / 10 / 0.08 |
| To SDF fallback cell (`volume-types.ts:146`, only for a broken value) | 0.5 | 10 |
| Workplane axes (`workplane.ts:25`, 0.6) and lift (`workplane.ts:21`, 0.001) | 0.6, 0.001 | 12, 0.02 |
| Reference image height box (`index.html.in:136`, 4) | 4 | 80 |
| Channel box: dragging a label moves 0.01 a pixel, whole steps 1 (`channel-math.ts:180, 186`) | 0.01, 1 | 0.2 mm a pixel; whole steps 10 mm (one square) |
| Arrow keys in size boxes (`sdf-primitives.ts:12` step 0.1; Scatter, Radial and Lift steps 0.05 to 0.1, `options.ts:69-84`; channel box 1) | 0.1 to 1 | 1 mm, Shift 10 mm |
| **Soft shading in creases** (ambient occlusion): the Spread slider is "radius in scene units", 0.05 to 2, starting at 0.3 (`index.html.in:109`; `ambient-occlusion.ts:38, 251`; `occlusion-pass.ts:350, 1413, 1452`; `sdf-raymarch.ts:1682-1697, 1811, 1832, 1838-1843`) | reaches 0.44 (1.75 traced) | the same slider reaching 20 times as far. Today in a millimetre scene it reaches under half a millimetre, against a 5 mm blend: creases look flat, and the screen-space kind nearly vanishes once the camera is 20 times farther away |

Absolute and harmless at 20 times:
- **Float guards and sentinels** in the display (`1e-3`, `1e-5`, `1e9` and the like).
- **Limits of 1000 for sizes, blends and walls** (`sdf-primitives.ts:12, 31`; `sdf.ts:67`; `sdf-scope.ts:59-61`; `rust/src/project.rs:1776-1812`), 1 m in millimetres.
- **Contour points within ±1000.**
- **The mesh cylinder's boxes, held to 100** (`index.html.in:318-323`). The mesh cylinder is not on the Create menu.
- **The Hollower's Wall step of 0.5** (`hollower-panel.ts:66`). It is right in millimetres.
- **Matrix's "held per pixel" allowance of 0.3 mm.** It is millimetres on purpose.

### Exports and imports

- **Export STL** writes the scene's numbers as they are (`src/main.ts:2084-2105`; the writer `src/stl.ts:115, 162-172`).
  - Mesh Master and the Hollower write through the same download (`src/mesh-master-panel.ts:168`, `src/hollower-panel.ts:323`, `src/main.ts:2452`).
  - Slicers read millimetres, so a centimetre scene prints 10 times too small and an inch scene 25.4.
  - The line ("Exported 1 mesh object(s) to esper.stl") names no unit.
- **Make blocks** makes its moulds as objects in the scene (`src/matrix-make.ts:57, 84`), sized for the mould in the scene's unit. They leave Esper only through Export STL, so the fix at the writer covers them.
- No other export writes shapes (Render writes pictures; a project file keeps its own unit).
- **Import** (`src/main.ts:1926-1938`) places STL and OBJ numbers as they are, at Scale 1, and frames them. 3MF arrives in millimetres. So a 100 mm part comes in:
  - as 100 mm in a millimetre scene, which is right;
  - as 100 cm in a centimetre scene, 10 times too large;
  - 50 grid squares wide in plain units.
- **The in-page clipboard** (`src/main.ts:1301`) survives opening another project, so shapes copied from a centimetre project paste into a millimetre one 10 times too small.

## The approach

**Recommended: one standard size per unit, applied to the absolute defaults above. No change to the mesher, the display's shaders, Matrix or the print check.**

A fully scale-free Esper, where every default is a share of the grid or the form, was looked at first and set aside:
- There is no form to measure when the first shape goes into an empty scene, or when the view starts.
- The grid is a browser setting, not the project's, so it cannot stand in for the project's scale.
- It would change plain-units scenes, which must stay exactly as they are.

Since nearly everything that measures is already relative, a single factor covers the rest: **20 in a millimetre scene, and 1 in every other unit** (plain units, cm, m, inches stay exactly as today). The table above, multiplied by 20 and rounded where a round number reads better (box 25 instead of 23.1; steps of 1 and 10 mm), is the whole list. It lives in one small file, `src/scene-scale.ts`, which says, for each unit, the grid, camera, starting view, new-shape sizes, Blend, steps and occlusion reach. Every place in the table asks it instead of holding its own number.

Also set aside:
- **Making new shapes at Scale 20×** (setting `spawnScale` to 20), which is a one-line change. A 40 mm ball would show "Radius 1" and "Scale 20.00×", and `+10 in` typed into its Radius would add 20 times 254 mm (the pitfall above). New shapes are made at Scale 1 with their true sizes written in instead (question 3).
- **Keeping plain-unit numbers and showing them 20 times larger**: nothing would read true when typed or exported.

### The proposal, with numbers

1. **New scenes start in millimetres.** The page starts in millimetres, whatever this browser last used; Restore and opening a file still bring the file's own unit. The first scene:
   - **Grid:** 400 mm in 10 mm squares. That is today's 40 squares across, so it looks the same.
   - **Camera:** near 0.2, far 40000. The view starts 141 mm from the middle.
   - **Suzanne:** within 40 mm, as the ball.
   - **New shapes:**
     - a ball 40 mm across (radius 20);
     - a 25 mm box;
     - a cone or cylinder of radius 15 and height 40;
     - a ring of 14 and 5;
     - drawn polygons 20 mm high.
   - **Blend:** 5 mm.
   - Everything else as in the table. Scale reads 1.00× and every size box reads millimetres.
2. **Every export writes millimetres.** The STL writer multiplies by the project's millimetre:
   - 10 for cm, 25.4 for inches, 1000 for metres;
   - 1 for mm and for plain units, where nothing is multiplied, so those files stay byte for byte as today.

   The line says so:
   - "Exported … to esper.stl in millimetres";
   - "… in millimetres (from centimetres, × 10)" for an old centimetre project;
   - "… one unit written as 1 mm" for plain units.

   The same goes for Mesh Master's and the Hollower's export lines.
3. **Old projects open exactly as saved.**
   - A file's unit is taken as it is.
   - A file with none opens in plain units, which is what a fresh browser did with it before (question 4).
   - Nothing in a file is rescaled: positions, sizes, blends, walls, Scale, `spawnScale` and every Matrix setting come back as written.
   - New shapes added to an old plain-units, centimetre or inch project come at today's sizes (factor 1).
   - Undo across an opening brings back the grid, camera and occlusion reach with the unit, since they follow it.
4. **Units in Settings stays.** Question 1 asks what it should do from now on. The pick: it becomes **Show sizes in** (mm, cm, inches) for what Esper writes to you: Stats, the Hollower's readouts, and the lines after Shell, Make blocks and export.
   - It never changes the form or the boxes you type in; those stay in millimetres, with maths for other units.
   - What a project's numbers mean stays with the project. It is shown in Settings as "This project is in millimetres".
   - For an old project in another unit, it can still be set as today (for a plain-units project that was really drawn in millimetres), with the warning that it does not resize anything.
5. **Grid and camera, one set per unit.**
   - Settings keeps a grid and camera for millimetre projects and another for the rest, so opening an old plain-units project brings back today's 20 and 0.5 around it.
   - What this browser already keeps is carried into the right set once.
   - A millimetre grid still at the old 20 and 0.5 is taken as never chosen, and becomes 400 and 10.
   - Grid size, Grid spacing and Camera near and far take lengths: "30 cm" gives 300 (27Nov-q18).

## Steps, in order

Each step leaves plain-units scenes exactly as they are. The default flips last, so every step before it can be tried and tested on its own.

1. **Exports in millimetres** (27Nov-later-q1 and its line).
   - The factor at the writer: `src/stl.ts`, the mesh worker's `stl`, and `trianglesSTL` for Mesh Master and the Hollower.
   - The words in `src/main.ts:2101` and the two panels.
   - An import line that, in an old project not in millimetres, says the file was read as millimetres and how many times too large or small it stands (question 8).
   - Small; its own pull request; can go now.
2. **The scale table**: `src/scene-scale.ts`, with factor 1 for every unit, and a Node test pinning that every value equals today's. No change anywhere.
3. **Old files and Settings' boxes.**
   - A file with no unit opens in plain units (`src/main.ts:3274`).
   - Grid size and spacing and Camera near and far marked as lengths (`src/settings.ts:37-42`).
   - The grid and camera kept per unit, carried over from this browser.
4. **The view and grid** ask the table: `src/view.ts:32-52, 90, 247`, `src/main.ts:234-242, 3222-3236`, `src/workplane.ts:21, 25`.
5. **New objects** ask the table:
   - `src/main.ts`: Suzanne, `newSDF`, `addSDF`, `addPolygon`, On surface (the drag gives the Scale over the true size), nulls, Panel cut, `addModifier`'s fallbacks, the circle path.
   - The Blend default and slider (`src/sdf.ts:38`, `src/options.ts:155-156, 615`).
   - `src/radial.ts`, `src/relief.ts`, `src/contour.ts`, the shell and panel fallbacks, `index.html.in:136`.
   - The null size limit becomes each drag's own step (27Nov-q5: `src/locator.ts:44`).
6. **Steps.**
   - Length boxes step 1 mm, or 10 with Shift, in millimetre projects (`src/number-input.ts:247-260`, which knows each box's quantity and the unit).
   - The channel box's drag and whole steps (`src/channel-math.ts:180, 186`).
   - The Hollower's readouts by size, no more "0 m" (`src/hollower.ts:260-266`).
   - Mesh Master's "Moved ≤" with its unit (`src/mesh-master-panel.ts:136`).
7. **Occlusion reach**: Spread times the table's factor (`src/ambient-occlusion.ts:251`, `src/occlusion-pass.ts:1413, 1452`). The slider keeps its numbers and loses "in scene units" from its hover text.
8. **The flip.** New scenes start in millimetres, and plain units are no longer offered for a new scene (question 5).
   - A test-only switch starts the page in plain units, so the existing browser tests keep measuring what they measure today.
   - New tests cover millimetres.
9. **Show sizes in** (question 1), if chosen: one length formatter used by Stats, the Hollower and the lines.

Size: about 25 places in `src/main.ts` and some 20 other files, nearly all one-line changes to where a default comes from.
- Steps 1 to 3 are one session; 4 to 7 one to two; 8 with its tests one; step 9 half a session.
- The whole browser suite (an hour) runs once per pull request.
- No GPU display comparison is needed: plain-units pictures are unchanged by construction, and step 8's test compares a millimetre picture with a plain-units one directly.

## Tests

- **The table** (Node): factor 1 gives today's value for every entry, read from the files as they stand. Factor 20 gives the millimetre column.
- **The first ball looks the same** (browser):
  - Start a plain-units scene and a millimetre scene. Add a ball to each.
  - Compare the two pictures, with occlusion and shadows on, at rest. They should match to within a few pixel levels: every distance is 20 times larger and every pixel-relative measure the same.
  - The same comparison runs with a ball, a box and a blend of the two.
  - This is the net for any absolute number the sweep missed.
- **The mesh scales exactly** (Node): a millimetre ball's mesh has the same triangle count as the plain-units ball, and its points are 20 times as far out, to float rounding.
- **Old files open as saved** (Node and Rust project tests):
  - A file in each unit, and one with none, opens with its unit, every object's numbers, `spawnScale` and its Matrix settings identical.
  - Saved again, it differs only by the unit written into a file that had none.
  - The bundled example opens in plain units, framed as before.
- **Export** (Node):
  - A plain-units scene and a millimetre scene give byte-identical files to today's (the hash pinned now).
  - A centimetre scene's file is the millimetre file of the same form, to float rounding.
  - The lines name the unit.
- **Field maths**:
  - `100 + 10 in` gives 354 and `+10 in` adds 254 in a millimetre scene (already true, pinned).
  - Grid size takes `30 cm` and gives 300.
  - Arrow keys step 1 mm and Shift 10 mm in millimetres, as today in plain units.
- **Undo** (browser): open a plain-units project from a new millimetre scene. Undo brings back millimetres with the 400 mm grid and the near and far of millimetres; redo brings back plain units with 20 and 0.5.
- **27Nov-q5**: a null and the mood board can be sized past 100 in millimetres. Each drag's own step is still held.

## Risks

- **The browser tests assume today's start.** Hundreds of measured positions, picks and pictures rest on a plain-units start. The test-only switch keeps them valid, but it also means they do not exercise millimetres. The new millimetre specs (the picture comparison above, Create, On surface, Export, Matrix's first run) must be real tests, not copies loosened to pass.
- **The `main.ts` split.** Its note asks for other work on `main.ts` to pause while it is under way, and about 25 of these changes are in `main.ts`. Doing this first means the split moves changed code; doing it second means waiting for the split's approval (question 11).
- **Your own millimetre projects change a little.**
  - New shapes come at 40 mm.
  - Creases darken as far as in plain units.
  - The grid is 400 mm unless you chose your own.
  - Nothing already made changes size (question 6).
- **Old centimetre and inch projects export at their true size**, so anyone who has been scaling those files by 10 in the slicer would now get them 10 times too large. That is the decision, and the line says it was converted.
- **Copy and paste between projects in different units** carries the numbers, not the size. The proposal leaves this as today and names it. Converting on paste is a small follow-up if wanted.
- **A missed absolute number.** The sweep was broad (every number field, every tool's default, the camera, the display's shaders, the workers), but a number fixed in plain units could hide somewhere. The picture comparison and the mesh test are there to catch one.
- **Shapes' sizes become explicit in new files.** A new ball writes `"radius":20`. An older Esper opens it fine (it reads sizes when present); only the default for a missing size stays the unit size, as it must for old files.

## Questions for you

1. **What Units in Settings does from now on.**
   - Today it changes what a project's numbers mean: a 40 mm ball set to cm becomes 40 cm.
   - **Recommended:** it becomes **Show sizes in** (mm, cm, inches) for Stats, the Hollower and the lines. It never changes the form or the boxes you type in, which stay in millimetres with maths for other units ("everything in Esper should be in millimetres").
   - The alternative is to keep it as today, so a new scene could still be set to centimetres, with its boxes in centimetres.
2. **The standard sizes.**
   - **Recommended:** everything exactly 20 times today's: a 400 mm grid in 10 mm squares, a 40 mm ball, a 25 mm box, Blend 5 mm. The first picture is then the same as today's, square for square.
   - Your guess (a 300 mm grid, the H2S's bed, in 10 mm squares, with 50 mm shapes) is just as easy. The ball would sit a little larger in the grid than it does today.
3. **Sizes that read true.**
   - **Recommended:** new shapes are made at Scale 1 with their true sizes (Radius 20, Width 25), so every box reads millimetres and `+10 in` adds exactly ten inches.
   - The alternative, Scale 20× with Radius 1, is quicker to build but reads wrong.
4. **A file with no unit recorded opens in plain units.**
   - **Recommended:** yes, as a fresh browser opened it before. The line can say "no units recorded: opened in plain units".
5. **Plain units for new scenes.**
   - **Recommended:** no longer offered for a new scene. It stays for old projects that use it, and Settings shows it only while one is open.
6. **Your own millimetre projects take the new standard**: 40 mm new shapes, creases shaded as in plain units, the new grid unless you set your own, 1 mm arrow steps.
   - **Recommended:** yes. Nothing already made changes size, and this is what a millimetre project was meant to feel like.
7. **Old centimetre and inch projects** keep today's sizes for new shapes, grid and steps (factor 1), and only their exports become millimetres.
   - **Recommended:** yes. Converting such a project to millimetres, keeping its real size, could come later as a command if one turns up.
8. **Imports into an old centimetre or inch project.** STL and OBJ numbers are read as millimetres (slicers write them so), and 3MF sizes stay in millimetres (your word of 12 December). In a centimetre project a part comes in 10 times too large.
   - **Recommended:** keep the numbers as they are and say so in the line ("read as millimetres; this project is in centimetres, so it stands 10 times too large"), rather than convert.
   - In millimetre projects, which every new one is, imports are simply right.
9. **Plain-units exports** keep writing one unit as 1 mm, as today, and the line says so.
   - **Recommended:** yes. Those files stay byte for byte the same.
10. **Arrow steps** in size boxes: 1 mm, and 10 mm with Shift, in millimetre projects.
    - **Recommended:** yes (today a press is 0.1 or 1 of whatever unit).
11. **Order.**
    - **Recommended:** the export in millimetres now, as its own small pull request. Then the rest after the `main.ts` split, if you approve the split this week; otherwise go ahead without waiting.
