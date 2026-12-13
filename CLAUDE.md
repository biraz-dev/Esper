# Working on Esper

Read this first. It holds what a new session cannot see in the code: who the work is for, how they like it done, what is waiting on their decision, and what has already been tried.

## The project and the person

- **Esper** is a browser 3D SDF modeller: TypeScript and three.js (WebGL2, ray-marched display) over Rust kernels compiled to WebAssembly (`rust/`). It is live at **https://biraz.dev/Esper/**.
- **The user is a ceramic artist.** They model forms to fire, mostly on a Chromebook with an integrated GPU (Adreno X1-85). The standing aim: **buttery-smooth, nimble interaction and very sharp detail**, judged on that machine. Their Stats readings (Stats panel → Performance) are the measure that counts, not a desktop's.
- **`docs/STATUS.md` is the project's memory.** Every change has an entry, newest first: what changed, why, measured numbers, known limits and the live time. Read the top few entries before starting, and search it before proposing something: it may already have been tried.

## How they like to work

- **Plain words, British spelling**, in replies, STATUS entries, PR descriptions and in-app text. Explain in terms of what they see and do, not internals.
- **Short updates.** One line when something is live. Do not narrate each step.
- **Design questions are theirs.** Propose, with a recommendation, then wait. They often say "let me think about it"; do not build ahead of the answer.
- **They review on the live site.** When something ships, say what to try and where to find it.
- Performance is a marathon, not a sprint: measure first, keep outputs identical where possible (compare hashes), and do not chase milliseconds nobody would feel.
- **When they report a problem**, ask for a screenshot with Stats open (Performance, and the Display line), and a hard refresh first: a cached old build has caused false alarms before.
- **When they hand over a night of work**, end it with a morning summary at the top of `docs/STATUS.md`: what changed, measured numbers, what is live, open questions.

## Integrated graphics first

The user works on small, powerful machines **without a dedicated graphics card**, and Esper is built for them. Never assume a discrete GPU.

- **The machines:** AMD Ryzen AI Max / Max+ systems (Radeon 8060S-class graphics, unified memory up to 128 GB; for example the GPD WIN Max 3 handheld, with a 165 Hz screen), and Arm machines such as the Snapdragon X Chromebook with Adreno X1-85. Code must run the same on x86 and Arm (and RISC-V one day): WebGL2 and WebAssembly, no vendor-only extensions, nothing that needs CUDA or a particular card.
- **Unified memory means shared bandwidth.** The processor and graphics read the same memory, so texture reads, uploads and overdraw cost more than on a desktop card. Prefer fewer reads per pixel and compact textures (half floats), upload only what changed, draw at reduced resolution while moving and refine at rest. Every extra read in the per-pixel loop has to earn its place on the Adreno.
- **Handhelds run on batteries and get hot.** When nothing changes, nothing should be drawn or computed; refinement at rest must stop once it has settled; avoid busy loops and polling.
- **Many cores, so use them.** A Ryzen AI Max+ has up to 16 cores. Heavy work runs on helper workers (the count is adjustable in Settings), never on the page's own thread.
- **Plenty of memory, but one WebAssembly heap stays under 4 GB** (wasm32, and native calls under 2 GiB). Large memory helps by spreading work across workers, not by growing one heap.
- **High-refresh screens.** Do not hard-code 60 frames a second; follow the display's own pace, and remember that delay between hand and picture is felt more than frame time.
- **Measure on integrated graphics.** The CI lower bound is software WebGL; the truth is the user's Stats on their machines. A change that helps a desktop card but costs the Adreno or the Radeon 8060S is not an improvement.

## Reference numbers (the user's Chromebook, Adreno X1-85)

What "good" looks like today, from their Stats: **60 fps while turning** (16.7 ms frames), **0.3 to 0.7 ms of page script** a frame, **about 5 to 8 ms of graphics work** a frame moving or still, **half resolution while moving**. Known heavy spot: soft shadows at rest (about 39 ms, refined over several frames). Compare any performance change against these.

## Esper's design principles

- **Forms stay live.** Shapes, cuts, groups and modifiers remain editable SDFs; baking to a fixed grid is the user's choice (Bake SDF, To SDF), never a hidden step.
- **New behaviours arrive as options** when they change how existing work looks or feels (Smooth, free tumble); the familiar way stays the default until the user says otherwise.
- **Hidden shapes take no part.** A hidden cutter cuts nothing; a hidden shape is not drawn, exported or counted.
- **A cutter cuts only its own branch**: one under a group cuts only inside that group (`rust/src/scope.rs`).
- **Esper is in development: there are no saved projects to protect yet** (the owner, 12 December), so old project files need not open; restore "old project files must always open" before the first real project is kept. A new setting on an object must still be read and written in `rust/src/project.rs`, which checks every project file; otherwise saving silently drops it.
- **Esper is millimetres** (12 December): every scene, size box, readout, export and import; other units only through maths in the boxes (`+10in`). See `docs/millimetres.md`, "Decided by the owner".
- **What leaves Esper must be printable and fireable**: exports pass the print check (watertight, manifold, no self-intersections), and sizes respect the clay body's shrinkage shown in Stats.

## The user's vocabulary

- **SDF shape**: a live shape defined by distance (sphere, box, cylinder and so on). **Blend** softens where shapes meet; **Add / Subtract / Intersect** combine them; a **hard cut** has no blend.
- **To SDF** (Convert to SDF): turns an imported mesh into a converted volume, a distance grid that behaves like a shape; **Detail** sets its fineness; **Smooth** rounds a faceted mesh first. **Bake SDF** makes the current form into a new To SDF object.
- **Group / null**: a parent in the Scene list. **Shell**: a group setting that hollows its shapes to a wall. **Panels**: cutting planes that split a shell into printable sections, with butt joints or registration keys.
- **Hollower**: hollows a closed mesh to a wall and simplicity, with an X-ray preview. **Mesh Master**: print check, decimation and STL export. **Relief**: embosses an image or text.
- **Field**, **Lattice**: deformers. **Scatter**, **Radial**: copies over a surface or around an axis.
- **Line / Circle / Poly cut**: cutters drawn on the screen (Ctrl+Shift held takes the tool out). **Slice**: a cut that separates into two pieces instead of removing. **Plane**: the workplane. **On surface** (Draw on surface): press on a surface to place a shape there and drag for its size.
- **View cube**: the turning cube in the corner. **Form only**: hides the grid and guides. **Stats**: the readout panel. **Matrix**: the planned piece-mould feature.

## Where things live

- `src/main.ts`: wires the page together: start-up, the shared state, undo and projects, the scene's helpers, Settings, the GPU display's plumbing, the motion quality and the frame loop. The rest is cut into pieces (`docs/main-ts-split.md`), each a factory main() calls where its code stood, given what it may reach (`src/main-context.ts`, types only): `main-make.ts` (Make Panels, Make blocks), `main-bake.ts` (Bake SDF, Mesh Master's and the Hollower's host), `main-files.ts` (Import, Repair, To SDF, Export STL), `main-create.ts` (Create, Slice, Contour, Emboss), `main-arrange.ts` (copy, group, Shell, delete, visibility, Drop to Floor, the object keys and the Escape that stops work), `main-tools.ts` (cut tools, On surface, the point editors, Options and the other tools), `main-commands.ts` (scene commands, Search, marking menu, Customise), `main-look.ts` (swatches and shading buttons; light, Clay & glaze, Render) and `main-stats.ts` (Stats, resize). `scripts/main-split.test.mjs` keeps the pieces from running anything on import.
- `src/sdf.ts`: the form logic (shapes, `connected()` components, cutters and scopes). `rust/src/sdf.rs`: distances and the mesher; `rust/src/sharp.rs`: crisp edges; `rust/src/scope.rs`: grouped cutters.
- `src/sdf-raymarch.ts`: the GPU display (ray-marched shapes and volumes, occlusion, shadows). `src/render-loop.ts`: the frame loop.
- `src/volume-*.ts` and `rust/src/volume.rs`: converted meshes (distance grids, display textures). `src/smooth-source.ts`: the Smooth option.
- Workers: `src/sdf-worker*.ts` (meshing), `src/mesh-worker*.ts`, `src/volume-texture-worker.ts`, `src/hollower-worker.ts`, `src/mesh-master-worker.ts`, `src/environment-worker.ts`.
- `src/project.ts`, `src/history.ts` and `rust/src/project.rs`: saving, opening and undo. `src/view.ts`: the camera and view cube; `src/tumble.ts`: turning. `src/hud.ts`: Stats.
- Panels and tools: `src/panels.ts` and `src/panel-cuts.ts`, `src/hollower-panel.ts`, `src/mesh-master-panel.ts`, `src/relief.ts`, `src/screen-cut.ts`, `src/surface-draw.ts`, `src/surface-analysis-*.ts` (draft Analysis).
- Tests: `scripts/*.test.mjs` (Node), `scripts/browser/*.spec.mjs` (browser), and Rust tests inside `rust/src`.

## The cage tool (`cage/`)

A separate cage modelling tool (an SDF counterpart of subdivision surfaces and T-Splines), to be integrated into Esper as a primitive object later, with a design note first. **Read [`cage/PHILOSOPHY.md`](cage/PHILOSOPHY.md) before touching it**: the cage expresses intent, the SDF resolves the form, the mesher resolves the deliverable; drag limits stay off by default; ordinary artistic manipulation stays permissive.

## Next: Matrix (piece moulds), design note first

**Matrix** is the agreed name for the planned piece-mould feature. Begin with a short design note in `docs/`, approved by the user before any code.

- **What it is:** for a sturdy closed form (figures, figurines, busts, characters; no thin parts), Matrix divides the surface into drafted pieces that pull straight off, makes rigid plaster piece moulds that key together like a puzzle, and a mother mould that holds them, closed with hardware-store spring clamps.
- **Moulds of moulds:** a two-part, single-pull, 3D-printable mould for each piece, so the plaster pieces are cast without silicone. Each piece and each of its moulds carries an embossed name.
- **First stage: the live preview.** The surface is coloured by which pull direction releases it, so each colour patch is a candidate piece. Areas nothing can release are hatched. A running count ("7 pieces, 1 trapped area under the nose") updates as the form changes, and a slider sets how many pieces are allowed. Nasal creases and deep eyes are the hard cases.
- **Builds on:** draft Analysis, Panels (cut planes and keys), Shell and the Hollower, the Relief tool (emboss), and the Mesh Master print check and export.
- **The printer:** a Bambu Lab H2S, 300 x 300 x 350 mm or more, enough for most moulds of moulds in one print.
- **Still to settle in the note:** the smallest plaster wall, the draft angle, the size and shape of the keys, and the clamp lugs.

## Waiting on their decision (do not build until they say)

- **Sliced pieces should not blend** with each other (Slice of a blended primitive). They rejected baking to voxels. The proposal on the table: a group whose shapes blend only within it. Engine work in TS `connected()` and the Rust partition.
- **Decided 12 December, built the same day** (the STATUS entry of 12 December): Slice refuses a hidden cutter and names hidden targets; Centre / Base on the On surface tool; a Hard edge tick on Intersect cutters; 3MF and OBJ import. Settled 12 December: 3MF imports stay in millimetres; new Circle and Poly slices tick Hard edge; a Blend set on a ticked cutter unticks it; the tick on Subtract cutters waits until asked; wording waits until the owner has played. **Millimetres** and the **`main.ts` split** (`docs/main-ts-split.md`, on its five picks) built 13 December (STATUS entries of 13 December); the owner's five-minute check of the split passed on 13 December. **They are playing on the live site** and report faults with a screenshot and the project file: fix what they report (the STATUS entries from 13 December on) and build nothing else unprompted ("I just want to get to a stable point"). Decided 13 December and in hand (the same entries): the mark on a blended converted mesh's brow by option A (the fine texture holds exact distances farther out where blends are wide); the display of a sliced hollowed mesh's other piece; the cut cure for plain shapes only if a test shows them failing the print check; the same care for converted shapes with no cut; one rule for a new wall (a twentieth of the form, to the nearest half millimetre, for Shell and the Hollower alike).
- **"My glazes", new materials, key/fill/rim lights.**
- **Live since 22 November, waiting only on their Stats:** Matrix while moving, option B (with Matrix or Analysis on the view was always drawn at full resolution whatever Stats said; B keeps that start and steps down only when frames come late, per scene, not remembered between days, under Auto and under Smoothest, which is the user's own setting; option C, climbing from 50%, was built and rejected as softer), and a tighter box for converted meshes (with a Troubleshooting tick for comparing Stats). See `docs/STATUS.md`, "Found, not changed".
- **A cheaper converted mesh, the rest** (same entry): dropping the pixel-sized detail where nothing cuts (visibly different, theirs to judge), and a coarse first pass; only after the tighter box has been measured on their Chromebook.
- **Stage 3's seven questions are answered** (21 November: all as proposed; recorded at the end of `docs/matrix-check-b.md`), so stage 3 is in hand: the Matrix line now says whether the solid pieces come off and in what order; the seam surfaces of `docs/matrix-seams.md` (approved 22 November with all six picks) are built and live in all three steps: the Seams tick, the check using the seams, the seams judged out along the wall, and the joggle and bearing land shown on the ribbons. **The blocks** were begun on 23 November at their word ("continue advancing everything", while they could not review): the note `docs/matrix-blocks.md` is written but NOT yet approved (15 questions, each with a pick), and its step 1 is built: an **Explode** slider on the Matrix bar that rests at nothing (each piece slides off along its pull in the order found; nine picks theirs to change, listed in its STATUS entry). On 24 November they said "build the blocks on your picks": the note is approved on its picks (each still theirs to change), and step 2 is built: a **Wall** tick beside Explode (starts off, not remembered) that shows each slid-off piece as a plaster shell, 25 mm out, thin places under 15 mm red. Measured honestly it flags most forms with a hole or crease as thin (the plaster thins to a feather edge measured straight out); question 23 of the note says step 3 (backs shaped by the seams' lean) should settle that. Where three pieces meet and seams that cross in the wall are judged since the same day. Step 3 is live (25 November): with two pieces, Wall shows chamfered blocks (pick 11: a box square to the pulls, 10 mm chamfers, 5 degree taper), the solid pieces are checked on the blocks' outsides, and the thin wedge of question 23 mostly clears on two-piece moulds; questions 24 to 31 of the note are new, each built with a pick. Step 4 is live (25 November): with three pieces or more, Wall shows form-following backs smoothed for a two-part mother mould with button hollows (questions 32 to 40). On 24 November they chose "Build it now" for step 5 (pick 13 changed: a **Make blocks** button beside Wall that makes each block a printable solid in the Scene list, questions 41 to 52) and "Note, then build on picks" for the mother mould (`docs/matrix-mother.md`, 19 questions); step 5 is live (25 November), and the mother mould (a **Mother** tick beside Wall, off to begin with: two printed halves over the backs, sized for the H2S) is live since 25 November. On 25 November they said to continue with its step 2 (keys between the halves, clamp lugs with pad dimples, the same lugs on two-block moulds; picks 20 to 28 of `docs/matrix-mother.md`) and step 3 (the pour opening, its spare carved into the pieces, the hole through the mother mould, a fill-and-drain check; picks 29 to 36, all only with Mother ticked) and to merge each when its tests pass: both are merged (25 November; the morning summary at the top of `docs/STATUS.md` lists the questions). Steps 4 (the open grid, the printing pose and check, sections for the printer; picks 37 to 46) and 5 (the halves kept in the Scene list by Make blocks; picks 47 to 55) are live since 25 November, so the note is built through. On 26 November, while they had no time to review, they asked for improvements that break nothing: `docs/matrix-review.md` gathers every open pick into one guide for their review. **Blocked surface per pixel** is ticked by default since 22 November (their Stats: 60 fps, 11.5 ms moving with a block out).
- **The Thermal look's gradient** (Heat: Thermal on the Matrix bar, built 22 November at their wish): the colours, and whether its yellow should follow their draft setting, are theirs to adjust once seen live.
- **Live since 22 November, theirs to judge on the site:** the border that follows the arrow while a pull is turned (no checks while an arrow is held over a fine answer; the fade for what still differs when the check lands was offered and not built: add it if they still see a pop); and the **Seams** tick (ribbons, red wherever draft is lacking or cannot be judged; doubt always goes red).
- **Live since 23 November, theirs to judge on the site:** seams judged out to the wall (cautious: a seam rounding a corner often shows some red even when sound; ask whether that gets in the way on real forms), and the **joggle and bearing land**, built with six picks that are theirs to change: a rounded wave; half to either side of the plain face; ridges straight out to the wall; pale blue land with light and dark stripes; at least one full wave, stretched to fit; any waved stretch counts as "with a joggle". Sizes (land 4, waves every 30, high 3, relief 0.2 mm) are guesses until the seam test kit is cast.
- **GitHub Actions**: the repository is public (12 December), so Actions minutes are free; still prefer fewer, larger pull requests, as the browser suite takes over an hour.
- **Held fixes are kept as patches in `docs/held`** (its README says what each is, why it is held and how to bring it in), so nothing held lives only in a session: five display fixes waiting for the GPU display comparison (question 1 of the 28 November STATUS entry: about 80 minutes of the metered budget, recommended yes, as one batch); the second round of the resolution while moving when the browser saves battery (question 7 of the 29 November entry; not to be merged as it stands); the floating Settings change (question 9 there: a choice, not a fault); and the strict Slice rule (not to be merged as it stands, see the lessons below).
- **The questions of 27, 28 and 29 November** (in their STATUS entries, none built unless it says so): the most important are Drop to Floor with nothing selected taking a blended form apart, Align and Drop to Floor under a Symmetry or Radial, a finger flick on the Scene list moving a shape into another group, a long sideways swipe making Chrome go Back, and the resolution while moving under Chrome's Energy Saver (today Auto steps to half and remembers it for good; Full, then Auto, makes it learn again).
- **The latency and sharpness round**, when they ask: a desynchronised canvas and predicted pointer events, then a sharper picture while moving (the GPU has headroom at 50% resolution), then shadows at rest.
- Older open items: soft selection that leaves a Field; multi-bounce occlusion; a Stats → Display reason line if a form is ever drawn from its mesh again.

## How work ships

1. Work on the session's assigned branch; restart it from `main` after each merge.
2. Before every push: `npm run ci:checks` (Rust fmt, clippy and tests, TypeScript, Node tests; about 15 minutes).
3. Before a PR that touches page code: `npm run build && npm run ci:browser` (the whole browser suite in three shards, about an hour on 4 cores). In a cloud container set `PLAYWRIGHT_CHROMIUM_EXECUTABLE=/opt/pw-browsers/chromium` and pass `--trace off`. Never rebuild `dist` while its tests run. Scratch specs (`scripts/browser/zz-*.spec.mjs`) are git-ignored but still run, so delete them.
4. Open a PR, merge with a merge commit when CI is green, follow `pages.yml` to the live site, and record the live time in the STATUS entry's heading. The marker rides the next PR.
5. GPU-preview comparisons (`test.yml` dispatched with `gpu_preview: true`, roughly 80 minutes) are for changes to the ray-marched display or converted volumes.
6. Never skip, disable or loosen a test to get green. Re-run a failed job at most once, and only to confirm a cause.
7. Cloud sessions have their own quirks (no access to the live site, test server paths, which runs skip tests): see [`docs/working-in-the-cloud.md`](docs/working-in-the-cloud.md).
8. Before each pull request, a reviewer agent started in the session reads the change for bugs and pitfalls (it runs on the owner's subscription, not on API credits); its findings are fixed and listed in the STATUS entry. Each pull request is also reviewed by Claude in GitHub, and a comment from the owner can start a Claude coder there; both run on the owner's Claude subscription (the `CLAUDE_CODE_OAUTH_TOKEN` secret). Read "Claude in GitHub" in that same file before commenting on a pull request or an issue.

## House rules

- **Everything reaches `main` through a PR from a branch**, never a push straight to `main`.
- **Only Esper's own work lives here.** One assistant per repository: Jig belongs to its own repository and its own assistant.
- **Licences**: Esper's code is Apache-2.0 (`LICENSE`), its docs, notes and images CC BY 4.0 (`LICENSE-docs`), both credited to Biraz Dev (`NOTICE`). Anything added must be compatible.
- **The project was called Sojourn while it was built** (the story is in `docs/history/THE-SOJOURN.md`; the dated reports beside it are the detail). Settings saved under `sojourn-` browser keys are carried over once at start (`src/index.html.in`).
- **No third-party assets without a licence**, and every licence goes in `src/public/licenses/`. The Uffizi light probe the user tried must never be committed.
- **The user's personal details** (email, name and so on) never go into commits, files or the site.

## The domain

- `biraz.dev` belongs to the front page in `biraz-dev/biraz-dev.github.io`: a plain page linking to Esper, Jig and The Arena. Each project with Pages on appears beneath it at its own repository name.
- **This repository must never set a custom domain or carry a `CNAME`.** Its build is path-relative (`base: './'`), so it runs at `/Esper/` unchanged. Saved work lives in the browser per domain, so moving folders keeps it.
- **Other apps deploy from their own repositories.** Jig is worked on with another assistant; nothing of Jig's belongs in Esper's workflow.

## Lessons already learned

- **Converted meshes (To SDF) show a low-poly source's facets on the GPU**, because the display reads distances only. The fix is the per-object **Smooth** option (PN-triangle rounding before conversion, `smooth-source.ts`), on by default for meshes shaded smooth. It must stay an option: decimated meshes made for flat faces must not be dulled.
- Tried and rejected: a wider normal sample to hide one-cell ridge steps (it smeared ridges and left ghost lines); one texture instead of near/far (slower on the Adreno: 9.8/10.8 ms against 8.2/7.8); free tumble as the default (kept as an option; the user prefers the turntable).
- **Test configs draw meshes.** To check the GPU display in a test, untick `#settings-draw-meshes`. A press on the view cube needs `.dispatchEvent('click')` in specs.
- **The Hollower needs a closed mesh**: Suzanne goes Convert to SDF, then Hollower, then Bake SDF.
- A held tool (Ctrl+Shift for the cut tools) must not interrupt another tool that is out (`gizmoSuspended()`, `placementActive()`).
- Merging: `merge_pull_request` needs the full 40-character head SHA.
- **A Slice must never lose material and never add any.** Doubling what lies beyond the cutters' reach, as the live site does, is the lesser fault. The rule that leaves a shared group's far shapes out of a Slice's copy (no second saucer below the cup) failed review seven times on 28 and 29 November, each time on a scene nobody had thought of; before another try, prove it by a broad random search with nothing allowed for noise (`docs/held` has the rule, its tests and the last failing scene).
- **Shapes fold in the order of their ids.** Copies made together are dealt their fresh ids in their originals' order (`placeCopies` in `src/main.ts`, since 29 November), so a copy is its original, sample for sample; a comparison of a copy with its original can ask for exact equality.
- **While a box that holds the page is open** (a dialog opened with `showModal`: the rename box, Hotkeys, the Marking menu editor, the cheatsheet, Contour, Emboss) **its keys are its own**: every key listener stands aside (`document.querySelector('dialog:modal')`), and `src/box-presses.ts`, the page's first key listener, spends the rest of a held key once a box opens or closes during its press. A new key listener must follow the rule; `scripts/page-keys.test.mjs` shows how to test it.
- **A mesher fix is proved by a random search, not by the files that were reported.** The cure for hard cuts through a converted shape (13 December) made the owner's three projects print ready, and a reviewer's search of 547 random cuts still found 153 failing (462 before it). Before calling such a fix done, cut the form at random and count.
- **With a display fault, compare the display's distances with the mesher's at the fault before naming a cause.** Three guesses about the seam on a blended converted mesh (Smooth, the textures' reach, the coarse far texture) were wrong; it was the step where its near texture hands over to its far one.
- **The owner's own computer has 30 GB of memory, and they work on it while a session runs.** Several helpers building, searching and running browsers at once used it up three times on 13 December; each time the system closed the session and every helper, and once the owner's Blender. Run one heavy job at a time (the browser suite, a random search, a helper that builds and tests), each in a scope of its own with a memory limit (`systemd-run --user --scope -p MemoryMax=12G -p MemorySwapMax=0 -- …`), and keep parallel jobs inside it few. After such a stop, the helpers' work is still in their worktrees (`.claude/worktrees`): look there first, resume a helper by message instead of starting another, and have helpers commit in small steps. Helpers started by a workflow cannot be resumed; what they measured can be read from their records. `npm run ci:browser` uses fixed ports, so only one may run at a time.
- **A cloud container stops a background command after two hours.** The whole browser suite takes longer than that while helpers are at work: run its three shards as three commands, or finish the tests it did not reach by file and line, and say so in the STATUS entry.
