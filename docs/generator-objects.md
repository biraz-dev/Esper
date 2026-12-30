# Baker, Hollower and Mesher: tools as objects

A design note, 30 December 2026. **Waiting for your approval; nothing is built.**

Your words: "everything in Esper is an object", with settings in the Inspector and an **Apply** that leaves a group, "leaving it's pivot point intact". Your two answers of the same day are in it already: Apply removes the originals, with a **Keep originals** tick that starts off; and the order is Baker, Hollower, Mesher.

## The idea

Three new objects in the Create menu. Put shapes underneath one in the Scene list, select it, and its settings are in the Inspector. What is underneath stays live. **Apply** makes the result for good: the object becomes a plain Group with the same name, place and pivot, and one finished shape in it.

| Object | What it does to what is underneath | What Apply leaves | Replaces |
|---|---|---|---|
| **Baker** | makes meshes and SDF shapes one form | one SDF shape, held as voxels | Convert to SDF, Bake SDF |
| **Hollower** | gives the form a wall | one hollow shape, SDF or mesh | the Hollower button |
| **Mesher** | makes clean, printable triangles | one mesh | the Mesh Master button |

They stack, so the whole way from modelling to printing is one branch of the list, and any step can still be changed:

    Mesher
      Hollower
        Baker
          Suzanne
          SDF Sphere 1
          Cage 1

A plain **Group** stays what it is: the live sum of its shapes, which a soft pull or a Field can bend as one. So no Merge object is needed.

## How each one feels

**Baker: live all the time.** Esper can already blend and cut a converted mesh with live shapes on the graphics card. So a mesh put into a Baker is converted once, in the background, and from then on it joins, blends and is cut like any other shape while you drag. Only Apply does the slow part, turning the sum into one voxel shape.

- Inspector: **Detail**, **Smooth** and **Crisp edges**, as To SDF has them.
- **Show result** shows the voxel version at the Detail chosen, so you can judge it before you Apply.
- An open mesh is repaired on the way in, as To SDF does now.
- Up to three meshes or Cages that touch are drawn live, as today. With more, the form is drawn from its mesh and follows a drag more slowly.

**Hollower: the wall live, the simplified inside when you pause.**

- Inspector: **Wall**, **Simplicity**, **See through**, **Cut in half**, **Thickness colours**, and the thinnest wall measured.
- At Simplicity 0 the wall can be drawn live while you drag, as Shell's is today. Above 0 the inside is worked out by a helper, so it appears a moment after you pause.
- **Leaves**: *SDF*, whose wall you can still change after Apply, or *Mesh*, with the simplified inside.

**Mesher: when you pause.**

- Inspector: **Triangles**, **Edges**, how far the surface moved, and what the print check says.
- **Export STL** writes the file without applying anything.
- While you work underneath you see the smooth form. When you pause, the triangles take its place: 1 to 5 seconds for a form of 80,000 to 240,000 triangles, by today's figures.

**For all three**

- Any edit underneath goes straight back to the live form, so a drag never waits.
- While a result is being made, its row in the Scene list says so.
- If it cannot be made (a mesh that will not close, a wall that fills the form, too little memory), the live form stays, the row and the Inspector say why, and Apply is greyed.
- An export always waits for the finished result, applied or not.
- With nothing changing, nothing is worked out, which matters on a battery.

## Apply

1. It waits for the newest result, then swaps it in. One Undo takes it back.
2. The object becomes a Group: same name, same pivot, same place in the list. Anything applied inside it is part of the result.
3. It removes only what went into the result. A hidden shape took no part, so it stays, hidden. With **Keep originals** ticked, everything stays, hidden.
4. If something outside needs a shape underneath (a cutter that also cuts a shape elsewhere, a linked copy), Apply stops and names it. Bake SDF does so today for cutters.
5. Undo brings the originals back only while the page is open, so the button says so when you point at it.

## Colour: what cannot be taken apart again

You want colour to show what is destructive and what is not, throughout Esper. These three are the place to begin, with one rule: **the colour marks one-way steps, and nothing else.**

- **My pick: terracotta.** Raw clay can be reworked; fired clay cannot.
- **One-way today**: Collapse (a Field written into a Cage's points), Split into Two, Repair, and Apply when it comes. Make Panels and Bake SDF keep the originals hidden, so they are not.
- Everything else keeps its plain look, so the colour stays rare and is noticed.
- Never colour alone: an icon or the word says it as well.
- Terracotta is near the orange of a selection, so the two need trying side by side.

## The old buttons

Each stays until its object does everything it does and you have used it on real work. Then the button leaves the toolbar, and its name in Search puts the object round whatever is selected: Convert to SDF on Suzanne becomes a Baker with Suzanne in it.

## Order of work

1. **Baker**, with everything the three share: the object, its row, Apply, Keep originals, the colour.
2. **Hollower.** Its panel holds the whole page while it is open; an object does not.
3. **Mesher.**
4. **The toolbar tidied.**

Each step ships by itself, so you can try it before the next.

## Questions, each with my pick

1. **Shell.** At Simplicity 0 a Hollower does nearly what Shell does. *Pick: once you have used the Hollower as an object, let it take Shell's place. Until then keep both.*
2. **What shows at rest**, the result or the live form? *Pick: the live form for the Baker, the result for the Hollower and the Mesher, since those two change what you see most.*
3. **Made with shapes selected**, they go underneath it; with nothing selected, it waits empty, as Symmetry does. *Pick: yes.*
4. **Neighbours.** Can a shape beside a Baker or a Hollower blend with it? *Pick: yes, as with any SDF shape. A Mesher is a mesh, so nothing blends with it.*
5. **A Field** over a Baker bends the result; one inside bends what is baked. *Pick: yes. Where it stands in the list decides, as everywhere else.*
6. **Saving.** The shapes and settings are saved, and results are worked out again on opening. *Pick: yes. Files stay small, and opening a large one takes a little longer.*
7. **The name**: Mesher, or keep Mesh Master? *Pick: Mesher, to sit with Baker and Hollower.*
8. **Later**, if you like how these feel: Make Panels and Matrix would fit the same pattern. *Pick: decide after the Mesher.*

## Written down, not to be built yet: the Exporter

Your idea of 30 December: an object that holds everything ready to go out, sets how it is written, and writes it all at one press.

- Its Inspector lists every branch queued beneath it. Only meshes, or what stands under a Mesher, are taken. Anything else is marked in the list, with why.
- It holds the export settings and a naming rule, for example `{project}-{name}-{number}`, and shows the file names before anything is written.
- One press goes down the list and writes each as its own file.
- **A thought on its button**: *Export* rather than *Apply*, since it changes nothing in the scene. Apply then always means the one-way step.
- **To find out first**: browsers may ask before one press downloads many files. One zip, or a folder chosen once, may be smoother.

## For whoever builds it

- **A new kind of object** is told apart in many places: the `helpers` lists in `alignment.ts`, `floor.ts`, `instances.ts`, `snapping.ts`, and the kinds in `guides-view.ts`, `inspector.ts`, `object-extent.ts`, `object-kind.ts`, `modifier-objects.ts`, `scene-state.ts` and `project.ts`. `rust/src/project.rs` lists the kinds a file may hold; a setting it does not know is dropped in saving, without a word.
- **Putting shapes underneath** follows the grouping rule (`keepingBends`, `changedBendsLine` in `src/sdf-deformation.ts`), as Create's Symmetry does (`addModifier` in `src/main-create.ts`).
- **Apply for the Baker and the Hollower** is today's bake with another ending: `bakeSubject` and `cutsTaken` in `src/main-bake.ts` already say what a bake takes in and which cut it would lose. The host types in `hollower-panel.ts` and `mesh-master-panel.ts` name all that those two ask of the page.
- **Cages** come a moment after their edit: wait with `cagesBeforeCommand`, and hold one grid of each for the whole job with `holdCageGrids`.
- **A result shown at rest** must stop everything once it is made, and must not take the place of the live form while a drag is on. The drawing side already knows forms that wait for a helper (converted meshes, Cages).
