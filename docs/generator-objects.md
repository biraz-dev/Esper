# Baker, Hollower and Mesher: tools as objects

A design note, 30 December 2026. **Not approved yet, nothing built.** Your words: "everything in Esper is an object", and "This will be one of a few Destructive features of Esper." Two answers of yours are already in it: Apply removes the originals, with a **Keep originals** tick that starts off; and the order is Baker, Hollower, Mesher.

## In one paragraph

Three new objects in the Create menu. Put shapes underneath one in the Scene list, select it, and its settings are in the Inspector. Everything underneath stays live and editable. **Apply** makes the result for good: the object becomes a plain Group with the same name, place and pivot, holding one finished shape. Three buttons leave the toolbar.

| Object | What goes underneath | What Apply leaves | Replaces |
|---|---|---|---|
| **Baker** | meshes and SDF shapes, mixed | one converted SDF shape | Convert to SDF, Bake SDF |
| **Hollower** | anything the Baker takes, or a Baker | one hollow shape, as SDF or mesh | the Hollower button |
| **Mesher** | anything, or a Hollower or Baker | one mesh, checked for printing | the Mesh Master button |

They stack, so a whole path from modelling to printing is one branch of the list:

    Mesher
      Hollower
        Baker
          Suzanne
          SDF Sphere 1
          Cage 1

## What each Inspector holds

- **Baker**: Detail, Smooth, Crisp edges (To SDF's settings today). Meshes underneath are converted, SDF shapes are merged with them, and Add, Subtract, Intersect and Blend work across both.
- **Hollower**: Wall, Simplicity, Cut in half, Thickness colours, the thinnest wall found, and **Leaves**: SDF or mesh.
- **Mesher**: Triangles, Edges, how far the surface moved, the print check's verdict, and **Export STL**, which writes the file without applying.
- **All three**: Apply, Keep originals, and **Show result**.

## Live, but not on every drag

These jobs take from a fraction of a second to many seconds, so they cannot run on every frame.

- **While you work underneath**, you see the plain form, as smooth to handle as today.
- **When you pause**, the result is made in a helper and takes the form's place. A small mark on the row says when it is being made. Any new edit goes back to the plain form at once.
- **Show result** off: nothing is made until Apply or an export asks. That saves the battery too.
- **An export always waits for the result**: what leaves Esper is what the object stands for, applied or not.
- **When it cannot be made** (an open mesh, a wall too thick, too little memory), the plain form stays, and the row and the Inspector say why. Apply is then greyed.

## Apply

1. It waits for the newest result, then swaps it in as one step of Undo.
2. The object becomes a Group with the same name, pivot, parent and place in the list.
3. The originals go. With **Keep originals** ticked they stay in the group, hidden.
4. Undo brings everything back, but only while the page is open. After that the originals are gone. The Apply button says so under the pointer.
5. A shape outside that depended on one underneath (a cutter's other target, an instance of it) is never changed without a word: Apply stops and names it, as Bake SDF does today.

## Colour for destructive and non-destructive

You want this throughout Esper later. These three are a good place to begin, with one rule: **colour marks what cannot be taken apart again**, and nothing else.

- **My pick**: terracotta, the fired colour, for Apply and any button like it (Collapse, Split into Two, Make Panels). Raw clay can be reworked; fired clay cannot.
- Everything live keeps today's plain look, so the colour stays rare and means something.
- Never colour alone: the word or an icon says it too, for anyone who does not see the difference.
- Terracotta is close to the orange of the selection. The two would need trying side by side on screen.

## The old buttons

Each stays until its object has done everything it does and you have used it on real work. Then the button goes, and its key and its name in Search make the object around whatever is selected. So Convert to SDF on Suzanne becomes: a Baker appears with Suzanne inside.

## Order of work

1. **The shared part, with the Baker**: the object, its row, the result made at a pause, Apply. The largest step, and the other two rest on it.
2. **The Hollower.** Its panel holds the whole page while open; as an object it no longer does, which also answers the open question about letting go of the page.
3. **The Mesher.**
4. **The toolbar tidied**, and the colour.

Each step ships by itself.

## Questions, each with my pick

1. **Shell and the Hollower**: Shell is instant, live and drawn while you drag; the Hollower is slower and makes a simpler inside. *Pick: keep both, and look again once the Hollower is an object.*
2. **What shows at rest**: the result or the plain form? *Pick: the result, since it is what you will print.*
3. **An empty Baker**: made with nothing selected, it waits empty, as Symmetry does. With shapes selected, they go underneath it. *Pick: yes.*
4. **A Baker inside a Baker**: allowed? *Pick: yes. The inner one is made first.*
5. **Can shapes beside a Baker blend with it?** *Pick: yes. To its neighbours a Baker is one SDF shape. A Mesher is a mesh, so nothing blends with it.*
6. **A Field over a Baker** bends the result; a Field inside bends what is baked. *Pick: yes, by where it stands in the list, as everywhere else.*
7. **Saving a project**: the settings and originals are saved, and the result is made again on opening. *Pick: yes, so files stay small.*
8. **The name Mesher**: or keep "Mesh Master"? *Pick: Mesher, to match Baker and Hollower.*

## Noted, not to be built yet: the Exporter

Your idea, for later: an object that holds everything ready to go out.

- It lists each branch queued beneath it. Only meshes, or what stands under a Mesher, are taken; anything else is marked in the list with the reason.
- Its Inspector holds the export settings and a naming rule, for example `{project}-{name}-{number}`.
- One press goes down the list and writes each as its own file.
- **A thought on its button**: "Export" rather than "Apply", since it writes files and changes nothing in the scene. Apply would then always mean the one thing.
- **To find out first**: how browsers treat many downloads from one press. Chrome asks permission for the second, so one zip file, or a folder chosen once, may be smoother.
