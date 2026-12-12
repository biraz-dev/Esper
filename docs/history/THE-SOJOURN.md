# The sojourn: how Esper was built

Esper is a 3D modeller that runs in a web browser, made for a ceramic artist who models forms to be fired in clay. You build a form from live shapes (spheres, boxes, cylinders, drawn outlines, imported meshes) that blend into one another, cut each other and can be changed at any time. When the form is right, Esper exports it to print, or works out the piece moulds to cast it in plaster.

While it was being built, the project was called **Sojourn**, and project files ended in `.sojourn`. It is now Esper, with `.esper` files. This is the story of that sojourn: what was tried, what was learned, and why things are the way they are. Each chapter links to the detailed reports.

Three aims explain most of the decisions below:

- **Buttery-smooth on integrated graphics.** The artist works mostly on a Chromebook with an Adreno X1-85 and on small machines with Radeon graphics built into the processor. No dedicated graphics card is assumed, and the figures that count are the artist's own Stats readings on those machines.
- **Very sharp detail.** Rims, cut edges and the creases of a sculpt should come out crisp in the view and in the exported file.
- **Forms stay live.** Shapes, cuts, groups and deformers remain editable. Turning a form into a fixed grid ("baking") is the artist's choice, never a hidden step.

## 1. The first milestone: primitives and a borrowed volume kernel

Esper began as "Rust-generated primitives in a three.js viewport", as its [README](../../README.md) still says of version 0.1: a TypeScript and three.js interface over geometry written in Rust and compiled to WebAssembly, so it runs in any modern browser on x86 or Arm.

The shapes are SDFs, *signed distance fields*: each shape is a formula that says, for any point in space, how far it is from the surface, negative inside. Combining shapes is then a matter of combining numbers, and a soft blend where two shapes meet comes almost for free. To show and export a form, a mesher sampled those distances on a grid and built triangles from them (marching tetrahedra).

The early tools grew quickly: SDF primitives and drawn polygons that merge as they approach, lattices and Fields that bend space, symmetry, radial copies, instances, draft analysis. Imported meshes were the hard case: the monkey head Suzanne, the standard test model, had to become a distance field before it could blend with anything.

The first answer (measured on 24 October 2026) was a C++ kernel built on NanoVDB, a sparse volume library, compiled to WebAssembly beside the Rust. It worked: a closed mesh became a distance grid that could be bent, cut and exported, with an edit taking 274 ms on a box and 950 ms on a torus. But it meant two compiled languages, a downloaded C++ toolchain and a second WebAssembly file. See [the NanoVDB experiment](nanovdb-experiment.md) and [its interoperability fixes](nanovdb-interop-fixes.md).

## 2. Stabilising what was there (25 to 27 October)

When the artist tested it, moving a sphere through Suzanne tore the picture, and cylinder rims were rough. The next days went not into features but into dependability, under a direction called the **"Cast Iron Core"**, after the old Singer sewing machine: constantly useful, simple and dependable; no silent loss of quality; one step at a time. The work came in layers:

- An edit that replaced a running job no longer killed its worker. Before, one initial job plus 100 quick edits started 101 workers; afterwards, one ([stabilisation](stabilization-2026-10-25.md), [handoff](stabilization-handoff-2026-10-25.md)).
- The tearing came from mixing scene revisions. A first fix tried to compensate by moving old meshes under new positions; it drifted with linked instances and modifiers and was rejected. What stuck was a clean separation: the display shows only completed geometry, as a snapshot, while the model itself is never touched for display's sake ([display snapshots](display-snapshots-2026-10-25.md)).
- Coherent, but movement now froze and popped. Showing progressive revisions during long drags fixed that, once duplicated work was removed ([progressive revisions](progressive-revisions-2026-10-25.md), [shared evaluation](shared-evaluation-2026-10-25.md)).
- Then reliability: cancellation, bad results, save, open and undo, memory limits, start-up without WebGL ([reliability](reliability-hardening-2026-10-25.md), [core boundaries](core-boundaries-2026-10-25.md), [state boundaries](state-boundaries-2026-10-25.md), [serialisation and memory](serialization-memory-2026-10-26.md), [start-up failure](startup-failure-2026-10-26.md), [lifecycle](lifecycle-audit-2026-10-26.md)).

Nine private previews followed. Version 9, which also raised the Rust compiler's optimisation level ([compiler evidence](compiler-profile-2026-10-26.md)), was accepted: the artist found the primitives markedly better and the camera excellent, but Suzanne blending still slow. Many speed ideas were tried and set aside, each recorded in the [development history](DEVELOPMENT_HISTORY.md). One lesson outlasted them: two *identical* builds, timed under two names, still differed substantially, so medians alone could not prove a speed-up. The [review handoff](REVIEW_HANDOFF.md) gathered everything for a fresh reviewer.

## 3. Five times faster, and the move to pure Rust (27 October to early November)

An independent review found where Suzanne's time went: exact distances computed far from every surface, where only "inside or outside" mattered. Limiting those searches and skipping empty space made blending Suzanne with a sphere about five times faster, 1,358 ms to 316 ms of processor time per update, with output identical to version 9 in tests ([far-field caps](far-field-caps-2026-10-28.md)). It went live on 28 October.

The same day the artist set a longer direction: the browser was "the quick view", and the target was desktop and Android apps. That shaped the next move ([native path](../NATIVE_PATH.md)):

- **The NanoVDB kernel was rewritten in Rust.** On Suzanne, 1.6 million samples matched the C++ kernel bit for bit, and its grids were 15 to 42% smaller. The C++ code and its toolchain went; building needs only Node and Rust.
- **The volume field and its meshing moved to Rust**, with a small module reproducing JavaScript's own maths functions bit for bit, so every platform computes the same mesh.
- On 29 October a full rewrite in a game engine was considered and declined. Instead the core would move into Rust step by step, each step proven identical to what it replaced.
- Dragging became fluid in stages ([fluid dragging](fluid-dragging-2026-10-28.md)). A lone Suzanne drag fell from about 200 ms to a few milliseconds per update; with helper workers meshing on several cores and a coarser preview while dragging, Suzanne with a moving sphere reached about 10 to 25 ms per update (measured on a four-core server).

Alongside came hardening: a crash in the Rust code is contained to one edit, the browser keeps earlier versions of a scene, and 1,200 broken scenes, 4,000 damaged project files and long runs of random clicking found nothing that crashed it. A scene saved and reopened 50 times came back byte-identical every time.

## 4. Crisp edges (31 October to 2 November)

The mesher used to cut every sharp edge off inside each grid cell, a little differently each time, so rims and cut edges looked ratty. A crease-finding pass was added that places a vertex on the crease itself (`rust/src/sharp.rs`). On a turned cube, points on the true edges went from 0.295 of a grid cell off the mesh on average to 0.012. A stricter benchmark of 18,732 edge points then drove further rounds: points more than a tenth of a cell off fell from 278 to 32. The rounds are in [STATUS](../STATUS.md) ("Crisp edges and corners") and in the [review of smooth feedback and clean edges](review-smooth-gpu-edges-2026-11-01.md).

## 5. Drawing on the graphics card (3 to 13 November)

Until November, everything on screen was a mesh, re-made after every edit, with chunky previews while dragging. On 3 November an experimental display, marked with a skull in Settings, drew shapes straight from their formulas on the graphics card, ray-marching each pixel. At the artist's request it became the default the next day, and by 7 November meshes were made only at import, at export, and for the few things the card could not draw (the "pure SDF" steps in [the November 1 to 7 log](STATUS-2026-11-01-to-07.md)).

Work that had gone into faster meshing now went into faster rays and a better picture:

- Rays marched only where a surface can be, and a compiled shader for each group: on one scene, field evaluations per frame fell from 3.91 million to 2.11 million, with 97% of pixels unchanged.
- Converted meshes drawn from textures of their distance grids; two textures, near and far, proved faster on the Adreno than one (8.2/7.8 ms against 9.8/10.8 ms).
- Ray-traced occlusion and cast shadows, a Render mode, **Clay & glaze** with fourteen studio surfaces (celadon, burnished terracotta, gold lustre and more), and **Light & environment** with key, fill and rim lights (8 to 9 November).
- Stats learned to show the graphics card's time per frame and, when a form fell back to a mesh, why.

The artist's Chromebook readings became the yardstick: 60 frames a second while turning, under a millisecond of page script and about 5 to 8 ms of graphics work per frame.

The shift had a hidden cost. A converted low-poly mesh (Suzanne has 3,936 flat triangles) used to borrow the original's smooth shading; drawn from distances alone, it showed every facet. The artist decided the cure should be an option: **Smooth** (13 November) rounds a faceted mesh before conversion, because a mesh decimated for flat faces must not be dulled.

## 6. Converted meshes and the studio tools

Imported sculpts are where the artist's real work lives, so converted meshes ("To SDF") got sustained attention: a [grid engine audit](grid-engine-audit-2026-11-05.md) and nine rounds after it. On 11 November the artist named what mattered most, one large closed sculpt with its sharp details kept, which revealed that "Extra fine" had been drawn on screen at half its detail; it now draws every point ([volume quality](../volume-quality.md) has the detail levels).

Around the core grew the tools that take a form to a fired piece:

- **Emboss** for images and text; the **Hollower**, with an X-ray preview; **Shell** and **Panels**, which hollow a group and split it into printable sections with keys; **Mesh Master**, with a print check, decimation and STL export; Stats with the fired weight and shrinkage of a clay body.
- **Slice** (13 November): the artist drew the line between cutting, which removes, and slicing, which separates into two complete, still-live pieces.

## 7. The interface

The interface changed in many small steps, mostly at the artist's request: a configurable **marking menu** and **groups** that can subtract as one cutter (1 November); a **While moving** setting for integrated graphics; the **Graphite** look from a design handoff, with line icons, denser panels and finger-sized targets on touch screens (6 November); a **view cube**, Circle and Polygon cuts drawn on screen, **Draw on surface**, reference images and a mood board. **Free tumble** (13 November) stayed an option, because the artist prefers the turntable. The rule that grew out of this is one of Esper's principles: *new behaviours arrive as options when they change how existing work looks or feels; the familiar way stays the default until the artist says otherwise.* The list of interface ideas not yet built is kept in [UI ideas](../UI_IDEAS.md).

## 8. Matrix: piece moulds from a live form (16 to 26 November)

To slip-cast a figure, a ceramicist needs a plaster piece mould: the form divided into pieces that each pull straight off, keyed together and held in a mother mould. Matrix works this out for a live form, and makes a 3D-printable mould for each plaster piece, so no silicone is needed at any step.

It started, as the artist asked, with a [design note](../matrix-design.md) and no code (16 November). Revised after an outside review, its central idea is to keep four checks apart: does each patch of *surface* release; does each *whole piece* come off, in some order; does the *mother mould* go together and print; do the *printed moulds* release their plaster. Published research confirmed that local seam tests do not ensure whole pieces come off, so the first stage promises only the first check, and says so every time. Pieces register by the seam's own shape, a low rounded wave, never fragile half balls; and two blocks are offered first, because most figures cast in two.

Then stage by stage, each recorded in [STATUS](../STATUS.md) and [Matrix progress](../matrix-progress.md):

- **Stage 1, the live preview** (16 November): the surface coloured by which pull releases it, amber where draft is under 3 degrees, stripes where something is trapped, a pieces slider, and a line such as "Two blocks: 1 trapped area on Nose (2.1 mm) · Best found: 3 pieces, nothing trapped".
- **Stage 2, adjusting** (17 to 20 November): turn a pull by dragging its arrow, paint surface onto a piece, draw a seam, merge and lock pieces.
- **Stage 3, the solid pieces** (21 to 23 November): whether the pieces come off and in what order; **Seams** as ribbons out to the plaster wall, red wherever draft is lacking *or cannot be judged* (doubt is always red) ([check B](../matrix-check-b.md), [seams](../matrix-seams.md)).
- **The blocks** (23 to 25 November): **Explode** slides each piece off in the order found; **Wall** shows the plaster; **Make blocks** turns each block into a printable solid ([the blocks](../matrix-blocks.md)).
- **The mother mould** (24 to 25 November): two printed halves with keys, lugs for cheap spring clamps, a pour opening checked to fill and drain without trapping air, and an open grid that prints without support ([mother mould](../matrix-mother.md)).

Much of this was built while the artist could not review, at their word ("continue advancing everything"). Two promises made that safe: every new part rests behind a control that starts off, so until it is touched the site behaves as before; and every choice that was the artist's was built with a numbered pick for them to change, over a hundred in all, gathered in one [review guide](../matrix-review.md). Sizes such as the seam's waves stay guesses until a test kit is printed and cast.

## 9. The long rounds of found-and-fixed faults (26 November to 6 December)

With Matrix built through, the artist asked for "improvements that break nothing": systematic searches for faults in what was already live, several at once. The method mattered more than the count:

- every finding was challenged by a sceptic before anything was done;
- a fault was fixed only after a test had first failed on it;
- each fix was challenged again, and each batch reviewed whole before it went live;
- where nothing was wrong, the output stayed byte for byte the same.

Between 26 and 29 November, eight rounds found and fixed 185 faults. Undo after opening a project brought back the wrong units; a key pressed in the Hotkeys box deleted the selection beneath it; a pasted blended form came out up to 0.03 off its original; typing "1/2 in" set 0.02 mm.

Not everything passed. A rule to keep a sliced cup from carrying a second saucer failed review seven times, each on a scene nobody had thought of; since a Slice must never lose material, it was held back. Held work is kept as patches with notes, so nothing lives only on one machine ([held](../held/README.md)).

On 6 December the artist came back with two problems from real work. A hollowed form with a thin pad was refused export "for memory"; it was never memory, but the thin pad asking for the whole figure at its own fineness. And converted meshes looked blocky: the surface was in the right place, within 0.01 mm, but lit as flat facets. Three options answered it, each off until chosen: **Smooth shading**, **Crisp edges** and a finer level, **Finest**.

## 10. Finer where the detail is (6 December)

The artist's verdict was "I think adaptive is the way to go". A [design note](../adaptive-grid.md) first measured their own model (583,050 triangles): the plain surface was already right, within 0.012 mm at the 95th percentile at Extra fine. All the jaggedness was along creases, a sawtooth one grid cell long. A finer stored grid would not help, because the export already asks the original triangles for exact distances; what was needed was more mesher cells *where the creases are*.

Step 1 of the [plan](../adaptive-export-plan.md) is a tick, **Finer where detailed**, that makes Export STL mesh twice as finely wherever the even grid cuts off the true surface, joined to the rest without gaps. On the artist's model at Extra fine, the typical crease error fell from 0.136 to 0.063 of a cell and the worst from 0.713 to 0.345, for 543,804 to 714,656 triangles. If the refined mesh would have a single open edge more than before, the export falls back to the plain one.

## 11. The cage lab

A second modelling tool grew up separately and has now been brought in as its own folder: the [Esper Cage Lab](../../cage/README.md). It models with a control cage of box-like cells, as a subdivision modeller does: extrude, inset, loop cut, bridge and weld faces, bend a limb about a picked pivot while keeping its thickness. Its surface becomes a signed distance field in Rust, so cage forms live in the same SDF world as the rest of Esper. It is a single file that works offline. In a blind comparison with a level-four subdivision surface in Blender, the silhouettes overlapped by 99.47%, and the reviewer called it a visual tie. Its README already marks one of its own features, Drag Limits, as a candidate for removal: free dragging proved the preferred way to work. Its own design philosophy and development history, written during that work, are in [the cage's philosophy](../../cage/PHILOSOPHY.md).

## What we learned

**About measuring**

- *Measure on the machine that matters.* A change that helps a desktop card but costs the Adreno is not an improvement. Server numbers point the way; the artist's Stats decide.
- *Medians lie when the noise is large.* Identical builds timed twice differed substantially. Speed claims need paired runs, tails and, where possible, identical output.
- *Keep outputs identical and prove it.* Most speed work in Esper changed no output byte, checked by hashes, random scenes and pinned results. That is what made it safe to ship so often.
- *Ask for a hard refresh and a screenshot of Stats first.* A cached old build caused false alarms more than once.

**About the design**

- *Forms stay live.* The artist rejected baking to voxels as a fix for slices blending into each other; the proposal still on the table is a group whose shapes blend only within it.
- *Options, not new defaults.* Smooth, free tumble, Finer where detailed, Crisp edges and every Matrix control arrived as options that start off.
- *Hidden shapes take no part*; *a cutter cuts only its own branch*; *old project files must always open*; *what leaves Esper must be printable and fireable*. Simple rules keep a growing form predictable.
- *Design notes before code* for anything large, with every choice the artist's, offered with a recommendation.

**Ideas tried and set aside, and why**

- Compensating old meshes for new positions during a drag: drifted with instances and modifiers. Display snapshots replaced it.
- Coarse previews that erase thin features, and a wider distance band: both changed the shape.
- Precomputed triangle edges: 48 more bytes per triangle for no proven gain.
- A full rewrite in a game engine: declined in favour of moving the core into Rust step by step.
- A wider normal sample to hide grid steps on converted meshes: smeared ridges, left ghost lines.
- One texture instead of near and far: slower on the Adreno.
- Free tumble as the default: kept as an option; the artist prefers the turntable.
- Climbing back from half resolution while moving (option C): built and rejected as softer than option B, which starts full and steps down only when frames come late.
- Reading the stored grid for export: 40% worse than asking the original triangles.
- The sliced-cup rule: failed review seven times; before another try it must survive a broad random search with nothing allowed for noise.

**About working this way**

Over the weeks recorded here, AI assistants did the programming and the artist decided. What made that work was a log: [STATUS](../STATUS.md) has an entry for every change, newest first, with what changed, why, measured numbers, known limits and when it went live, and it is searched before anything is proposed. The habits that came from experience are written down in the project's [working notes](../../CLAUDE.md).

## Where it stands

As of mid-December 2026, Esper is live on the web for the artist to use and review. Matrix is built through the mother mould and waits on the artist's review of its picks and on a cast seam test kit. The adaptive export has its first step. Every open question has been sorted, 151 in all: 80 to build, 14 as options, 17 kept as they are, 13 done and 27 only the artist can settle; on 12 December five of those were decided, among them 3MF and OBJ import. All of it is in [the open picks](../open-picks-2026-12-06.md); the latest state is always at the top of [STATUS](../STATUS.md).
