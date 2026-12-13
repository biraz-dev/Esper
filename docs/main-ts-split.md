# Splitting `main.ts`: a design note

*12 December 2026. For the owner's approval; nothing here is built. It follows the decision of 12 December ("Yes, design note first", `docs/open-picks-2026-12-06.md`, row `claude-main-ts-split`) and the first cut of 11 November (`docs/STATUS.md`, "`main.ts`: a first cut along its seams"), which moved the three pieces that came away cleanly and said the rest "needs a design, not a move". This is that design.*

## In short

**What it is.** `src/main.ts` is the file that connects every part of Esper to every other part: the view, the tools, the panels, Matrix, saving, undo, the keys. It has grown to 4,350 lines. This note proposes cutting it into nine files, each with one job (opening and exporting files, Bake SDF, Make Panels and Make blocks, the cut tools, Create, copying and grouping, the command list, the looks, Stats). `main.ts` would keep the heart of the page and the list of what connects to what: about 1,650 lines.

**Why it helps.** Today every fix, however small, is made inside one very long file where every part can reach every other part's state. Most of the fixes waiting in the open questions touch it, and a change in one corner can quietly affect another. Smaller files, each with a written list of what it may touch, make fixes quicker, safer and easier to check. The tests can then check each part directly, instead of cutting pieces out of the file's text as 27 of them do now.

**What you will notice: nothing.** No button, word, setting, shortcut, saved file or export changes. The picture and your Stats stay the same, and projects open as before. There is nothing new to look at on the site; a five-minute run-through is enough (question 5).

**Cost.** About two working sessions and one pull request: the browser tests take an hour on GitHub, which is now free. Other work on `main.ts` should pause while the split is under way (a day or two), because a fix made at the same time would have to be made again over the moved code.

**Risks.** The danger is not a visible change but a quiet one: a key heard in a different order, or a part switched on a moment too early, so that something that worked now does nothing. Each step is checked against today's build doing the same things with the same results: the same saved file, the same exported STL to the byte, the same words in the status line, and the keys heard in the same order. The full test suite runs on top of that. The part that draws each frame, which is what your Stats measure, stays where it is this time (question 2).

---

## The technical plan (for the next session)

### What `main.ts` is now

- One `async function main()` from line 162 to 4333, with 133 imports above it. Inside are 391 top-level names: 91 `let`s (114 names, all reassigned somewhere), 173 `const`s and 95 functions. There are 26 `addEventListener` calls, 8 of them on `window` for keys. There is one `await` that matters, the geometry module's download (L302–311); everything before it runs before the download.
- About 20 parts are made later than they are first mentioned. They are declared as `let x = null` or `let f = () => {}` near the top and filled in further down (`inspector`, `toolContext`, the point editors, `screenCut`, `syncActions`, `rowsEdited`, `meshlessModels`, `matrixPinsChanged`, `hudShown` and others). Code above them reaches them through `?.` or a closure. Several closures also name `const`s declared further down (`matrixPreview` in the Escape handler, `tools` in `setSceneBusy`, `raymarch` in the selection's pick). This works because they run later.
- **27 Node tests read `main.ts` as text**, cut passages out of it between two marker strings, and run them with stand-ins for the names they use (for example `tool-undo-steps`, `page-keys`, `screen-slice`, `command-readiness`, `copy-order`, `make-panels`, `moving-resolution` and `box-presses`; `grep -l "src/main.ts" scripts/*.mjs` lists them all). Moving code breaks them on purpose: each step has to point them at the new file.

**Regions and how much they share.** Measured with the TypeScript parser: "uses" counts names declared elsewhere in `main()`, and "used by" counts its own names used elsewhere.

| Lines | Region | Uses | Used by |
|---|---|---|---|
| 162–369 | start-up: renderer, GPU timer, grids and Form only, view, Wasm, materials, ceramics | 0 | 63 |
| 370–627 | the display's plumbing: SDF worker, converted volumes, opening readout, modifiers, display snapshots | 28 | 47 |
| 628–849 | the look's state, and `syncPalette` (enables and refreshes the panels) | 23 | 53 |
| 850–1135 | history, projects, `commitEdit`, busy state, tools, workplane, selection, Scene list, visibility, parenting, scene capture and restore, `registerObject` | 62 | 28 |
| 1136–1531 | Create and object commands: shapes, polygon, Slice (`cutSDF`), modifiers, curves, instances, clipboard, group, Shell, Panel cut | 35 | 23 |
| 1532–1745 | Make Panels, Make blocks | 30 | 4 |
| 1746–1859 | ungroup, delete, the page's object keys and the Escape that stops work | 49 | 2 |
| 1860–2133 | Drop to Floor, Import, Repair, To SDF, Export STL | 43 | 3 |
| 2134–2438 | Bake SDF and its helpers | 34 | 12 |
| 2439–2652 | the hosts for Mesh Master and the Hollower, Create buttons, Contour, Emboss | 50 | 4 |
| 2653–2818 | swatches, shading buttons, wireframe, scale slider, cylinder, lattice, curve and polygon editors | 52 | 3 |
| 2819–2980 | the cut tools and their Slice switch | 35 | 0 |
| 2981–3185 | On surface, alignment, Matrix bar, selection modes, channels, Options, pivot, snapping | 64 | 1 |
| 3186–3288 | Settings and the project session | 65 | 1 |
| 3289–3471 | GPU display, occlusion, Analysis, Matrix preview, `standDown` | 34 | 19 |
| 3472–3643 | light, environments, Clay & glaze, Render, mood board, motion quality | 47 | 13 |
| 3644–3849 | scene commands, greyed reasons, Search, marking menu, layout, customise, keys bound to commands | 52 | 1 |
| 3850–3988 | resize, Stats readouts | 42 | 10 |
| 3989–4333 | the frame loop and what asks for frames | 89 | 0 |

Fifteen names carry most of the sharing. Each is used by 12 to 20 regions besides its own: `objects`, `report`, `selected`, `renderer`, `invalidate`, `selection`, `isInteracting`, `history`, `commitEdit`, `modifiers`, `view`, `workplane`, `sdf`, `tools` and `syncPalette`. That is why the first cut stopped: moving a region without first naming what it may reach only moves the tangle.

### The shape after the split

**No god-object.** `main.ts` keeps owning the shared state, as it does now. Each new module exports one factory, `createX(deps)`, as `createInspector({ getSelected, isBusy, … })` and the rest of `src/` already do. Its `deps` type is built from a few small interfaces, using only the parts it needs. A new `src/main-context.ts` holds those interfaces and nothing that runs:

```ts
/** Made once at start and never replaced. */
interface Stage { scene; renderer; canvas; view; objects: ModelMesh[]; sdf; display; modifiers; workplane; tools; selection; outliner; letGo }
/** One edit: its undo step, its words, its frame. */
interface Edits { beginEdit(): void; commitEdit(): void; report(text: string): void; invalidate(): void; syncPalette(): void; syncPaletteSoon(): void }
/** What is chosen. */
interface Chosen { getSelected(): ModelMesh[]; visibleSelected(): ModelMesh[]; componentTargets(): THREE.Object3D[] }
/** What is under way. */
interface Busy { isInteracting(): boolean; placementActive(): boolean; isSceneBusy(): boolean; setSceneBusy(on: boolean): void; finishDrawing(): void }
/** The scene's own helpers, kept in main.ts because nearly every command calls them. */
interface Registry { registerObject; removeObjects; worldBounds; groupUnder; placeCopies; clipboardEntries; cuttingSDFs; rootCutters; cuttersNear; outOfView; newSDF }
```

A module states its needs in its signature, for example `createMakeCommands(deps: Pick<Stage, 'objects' | 'scene' | 'sdf'> & Edits & Busy & Pick<Registry, 'registerObject' | 'worldBounds'> & { matrixPreview(): MatrixPreview })`. TypeScript then refuses any name it was not given.

**Reassigned state is reached through getters with new names.** For example, `selected` becomes `getSelected()`, `history?.begin()` becomes `beginEdit()`, and `sceneBusy` becomes `isSceneBusy()`. The old name must not survive as a function. `selected.length` on a function still compiles (it is the function's arity), whereas a name that no longer exists fails to compile, so every missed spot is caught.

**Late-made parts stay late-bound in `main.ts`.** A module receives `() => curveEditor` or `() => syncActions()`, never the value itself. Passing `syncActions` by value at line 1900 would keep today's empty stand-in forever, and the commands would never be greyed again, silently.

**What moves where** (approximate line counts):

| New file | What it holds | Lines |
|---|---|---|
| `main-make.ts` | Make Panels, Make blocks | ~215 |
| `main-bake.ts` | Bake SDF, `collectExport`, the stowed form, the host given to Mesh Master and the Hollower | ~360 |
| `main-files.ts` | Import, Repair, To SDF, Export STL, and the "work under way" record (below) | ~250 |
| `main-create.ts` | Create: shapes, polygon, modifiers, curves, instances, Contour, Emboss, Slice (`cutSDF`), the Create buttons | ~450 |
| `main-arrange.ts` | copy, paste, duplicate, group, ungroup, Shell, Panel cut, delete, parent, visibility, Drop to Floor, the page's object keys | ~370 |
| `main-tools.ts` | the cut tools and Slice switch, On surface, the point editors and cylinder handles, alignment, selection modes, channels, Options, pivot, snapping | ~450 |
| `main-commands.ts` | the scene commands, greyed reasons, Search, marking menu, layout editor, customise, keys bound to commands | ~210 |
| `main-look.ts` | shading and matcaps, swatches, Clay & glaze, light, environments, Render | ~340 |
| `main-stats.ts` | Stats readouts, resize, motion quality | ~185 |
| `main-context.ts` | the interfaces above (types only) | ~60 |

**What stays in `main.ts`** (about 1,650 lines): start-up (renderer, Wasm, scene, grids, view); the shared state; history, projects and `commitEdit`; tools, workplane, selection and the Scene list; scene capture and restore with the Registry helpers; `syncPalette`; Settings and the project session; the display's plumbing (the GPU display, volumes, occlusion, Matrix preview); the frame loop; and each module's factory call, made **exactly where its code stood**.

**One small new object.** The flags of work under way (`meshOperation`, `ioVersion`, `exporting`, `slicing`, `volumeConversionKey`, `conversionRepairing`, `baking`, `cancelFileRead`) are written by Files and Bake and read by the Escape handler. They become one record, `work`, owned by `main.ts` and handed to all three. The Escape handler's logic stays word for word: only `exporting` becomes `work.exporting`.

### Order of steps

Every step is a commit that passes `npm run ci:checks` (TypeScript, the Node tests and the rest) and the comparison in step 0. Any step can be the last one shipped.

0. **Guards and baseline.**
   - Add `main-context.ts`.
   - Add `scripts/main-split.test.mjs`, which checks with the TypeScript parser that every `src/main-*.ts` has nothing at its top level that runs: only imports, types, functions and constant values. No listener, no storage read, no CSS import.
   - Build today's `dist` into a folder outside the repository as the baseline.
   - Write a scratch spec, `scripts/browser/zz-main-split.spec.mjs`. It is git-ignored and deleted at the end; whether to keep it is question 5. It runs the same script against both builds and asks for the same results:
     - the order of every `addEventListener` during start-up (target, type, capture, recorded by `page.addInitScript` before `main.ts` loads);
     - a fixed session: open a fixture project, Create, a Line cut, Slice, group, Shell, undo and redo several times, Bake SDF, Export STL, Make Panels, Make blocks, save. Compared: the status line after each action, the Scene list's rows, the undo count, the saved project's text, and the SHA-256 of each STL;
     - every command's label, enabled state and greyed reason, with nothing, one shape and two shapes selected;
     - the Stats rows' names, and the `data-*` marks the frame loop writes on `#viewport`.

     Bytes of the bundle are not compared, because minified names change. Behaviour is compared.
1. **`main-make.ts`.** Guarded by: `make-panels`, `matrix-make`, `tool-undo-steps` (makeBlocks), `panel-cuts`, and the browser specs `panels` and `matrix`.
2. **`main-bake.ts`.** Guarded by: `command-readiness` (Shell and Bake), `mesh-master`, `undo-programs`, and the browser specs `bake-sdf`, `hollower` and `mesh-master`.
3. **`main-files.ts`**, with the `work` record. Guarded by: `export-sources`, `scatter-modifiers`, `scene-list-rows` (To SDF), `page-keys` and `make-panels` (Escape), and the browser specs `mesh-repair`, `volume*` and `repair-boundaries`.
4. **`main-create.ts`.** Guarded by: `tool-undo-steps`, `instances`, `relief`, `copy-deformer-order` (Emboss), `hidden-takes-no-part`, and the browser specs `modeling-tools` and `number-instance`.
5. **`main-arrange.ts`.** Guarded by: `copy-order`, `ceramic` (paste), `parenting-words`, `shell-wall`, `floor-visibility`, `alignment`, `page-keys`, and the browser specs `visibility` and `workspace`.
6. **`main-tools.ts`.** Guarded by: `screen-slice`, `screen-cut-tool`, `point-editors`, `view-status`, `scene-list-busy`, `cylinder-controls`, `marking-menu-boxes`, and the browser spec `modeling-tools`.
7. **`main-commands.ts`.** Guarded by: `command-readiness`, `command-keys`, `interface-pins`, `page-keys`, `customize`, `marking-menu-boxes`, and the browser specs `command-search`, `marking-menu` and `customize`.
8. **`main-look.ts`.** Guarded by: `interface-pins` (the pins' faces), `ceramic`, `undo-programs`, `render-mode`, and the browser specs `ceramic`, `light` and `wireframe`.
9. **`main-stats.ts`.** Guarded by: `hud`, `opening-readout`, `moving-resolution` (the controller), and the browser specs `smoke` and `refinement`.

After step 9: `npm run build && npm run ci:browser` (the whole suite, about an hour), the reviewer agent, and the pull request. The STATUS entry lists each function's new home, because the open questions cite `main.ts` by line number and those numbers will no longer match. CLAUDE.md's "Where things live" gains the new files.

**How the tests change, and only this.** A test that cut a passage from `main.ts` now cuts it from the new file. Where the passage now says `getSelected()` instead of `selected`, its stand-ins are renamed to match. Its assertions do not change. The reviewer checks that rule on the test diff line by line, as the house rule says: never loosen a test. Turning these tests into plain imports of the new modules is worth doing later, one test at a time, but not in this round.

### Risks, and how each is contained

| Risk | Containment |
|---|---|
| `import './box-presses'` must stay `main.ts`'s first statement, so its key listeners are the first any key meets. | Unchanged. `box-presses.test.mjs` already fails if it moves. New imports go below it, and the new modules add no listener when imported (`main-split.test.mjs`). |
| **Start-up order.** Each part is made, and starts listening, at a point in `main()`, some before the geometry download's `await`. | Every factory is called exactly where its code stood, so nothing is made earlier or later. No module does anything when imported. The listener-order record in step 0 must match before and after. |
| **Key order.** Six `keydown` listeners on `window` (L1276, 1768, 2960, 3087, 3817 and 4317) hear a key in the order they were added, and the Pick's Escape stops the rest. | Each listener moves inside the factory that is called at its old spot. The listener-order record shows any change, and so do `page-keys.test.mjs` and `box-presses.test.mjs`. |
| **Late-bound stand-ins passed by value** (`syncActions`, `rowsEdited`, `meshlessModels`, `matrixPinsChanged`, `hudShown` and others) would freeze today's empty stand-in. | The rule above: closures only. Code review checks every `deps` object for a bare late-bound name. The comparison catches the effects, such as greyed commands, Scene list icons and Matrix after undo. |
| **A function called before its factory runs.** Hoisting allows this inside one closure today. | Shared helpers stay in `main.ts` (the Registry), so modules depend on `main.ts` and not on each other. A missed case throws at start-up and fails the first browser spec at once. |
| **A missed rename** (`selected` left in moved code). | New getter names mean that `tsc` fails on any leftover (see above). |
| **The start-up script in `src/index.html.in`** (it carries `sojourn-` settings over, then starts a 20-second timer that watches for "Loading Rust geometry…") and its single `import('/main.ts')`. | Not touched. The entry stays `main.ts`, as `box-presses.test.mjs` checks. Storage is read only inside factories, which run after that script, as today. Errors still reach `main().catch` ("Unable to start…"), because the factories are called inside `main()`. |
| **The production bundle.** Rollup joins the modules into one file. | Modules with nothing at their top level run nothing on their own, so the order of what runs is `main()`'s order, as now. The comparison runs on the production build (and the single-file preview is built too), not only under the development server. |
| **Speed.** | No step touches the frame loop. Calls through a `deps` object cost nanoseconds, and only for commands, not for each frame. |
| **Other work on `main.ts` at the same time.** Every open-question group touches it. | Do the split when nothing else touching `main.ts` is in flight (question 4), and in one go. |

### What is not done

- No change to behaviour, words, buttons, command ids, keys, settings, storage keys, project files or exports.
- No fixes folded in, not even the small ones from the open questions: they come after, in their own groups.
- No change to `src/index.html.in`, the workers, Rust, or any existing module besides `main.ts`.
- No change to any test's assertions.
- The frame loop and the display's plumbing stay in `main.ts` (question 2), and so do Settings and the project session (65 names shared, the most tangled after the frame loop).
- No typed model for the objects' data (`userData`), which the 9 November review also suggested. That is a separate piece of work.

### Estimate

- **Two sessions.** The first covers step 0 and steps 1–4; the second covers steps 5–9, the full browser suite, the review, and the STATUS entry.
- **One pull request**, as decided: one hour of CI's browser suite, plus one local run of the suite before it. If the first session ends with steps 1–4 done and checked, they can go as a pull request of their own (question 3).
- **With the frame loop as well** (question 2, `main-frame.ts`, about 345 lines and 89 shared names): one more session and one more pull request. That also needs the GPU display comparison (about 80 minutes) and your Stats on the Chromebook and the GPD, before and after.

### Questions for you

1. **Go ahead with the split as described**: nine files out of `main.ts`, nothing you can see changes? *Recommended: yes.*
2. **Leave the frame loop (the part that draws each picture, which your Stats measure) for later?** It is the most tangled part, and the one place a slip could be felt rather than seen. *Recommended: yes, leave it for a later round, done with your Stats on both machines.*
3. **One pull request or two?** *Recommended: one, as you decided, unless the work runs past one session. Then the finished half ships first, as each half is complete on its own.*
4. **When?** *Recommended: as soon as the batch already under way (group 0 of the open questions) is merged, and before the other groups. Hold other work on `main.ts` for those one or two days, so that no fix has to be made twice.*
5. **How would you like to check it?** *Recommended: a five-minute run-through on the Chromebook after it goes live. Open a saved project, undo and redo, make a Line cut and a Slice, Bake SDF, Export STL, turn Matrix on and off, use a few keys and the marking menu, and glance at Stats. On my side, I would keep the comparison spec of step 0 as a permanent test only if it stays cheap; otherwise it is deleted with the split.*
