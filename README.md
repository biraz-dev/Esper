# Esper 0.1

A small, experimental browser modeling prototype: Rust-generated primitives in a
Three.js viewport. This is the first milestone, not the complete Esper application.

## Setup

Install Node.js 22.12+ (or 20.19+) and [rustup](https://rustup.rs/). The
Rust version, its lint and format components and the WebAssembly target are
named in `rust-toolchain.toml`, the same for CI, the deployment and every
checkout; rustup installs them. Then, from this repository:

```sh
rustup toolchain install   # what rust-toolchain.toml names
npm ci
npm run dev
```

All geometry, including the signed-distance volume kernel, is Rust in `rust/`
with no external crates. No C++ compiler, CUDA, dedicated GPU, OpenVDB
installation, or native Node addon is required. (Until 2026-10-28 the volume
kernel was C++ on NanoVDB; see [NATIVE_PATH.md](docs/NATIVE_PATH.md).)

Open the address printed by Vite in your local browser. A WebGL2-capable browser
is required. The development server listens on all interfaces for cloud use.
The readable development template is `src/index.html.in` and needs Vite. `npm run build`
also creates a self-contained root `index.html` for the chat HTML preview.

In the prepared cloud environment, Rust lives outside the checkout. In each new
shell, activate it before running the commands above:

```sh
export CARGO_HOME=/workspace/.cargo
export RUSTUP_HOME=/workspace/.rustup
export PATH="$CARGO_HOME/bin:$PATH"
```

## Build, test, and preview

```sh
npm run wasm         # Prepare both CPU Wasm kernels for the numerical tests, and the cage engine
npm test             # Rust, actual Wasm kernels, and editor/history regression tests
npm run test:cage    # The cage engine's Rust tests, the cage lab's own Node tests, and Esper's cage builds against the lab's (needs Python 3)
npm run check        # TypeScript type checking
npm run build        # Compile the Rust Wasm module, type-check, build into dist/
npm run build:web    # Cacheable website build only
npm run preview      # Serve the production build
npm run build:preview # Create a self-contained dist/esper-preview.html
npx playwright install chromium
npm run test:browser # Real browser, WebGL, worker, project and deployment checks
```

The normal website keeps Vite's hashed assets for browser caching. The separate
single-file preview embeds the compiled JavaScript, CSS, inline worker, and the Rust Wasm module. It
can be opened without Vite, including in HTML viewers that allow JavaScript,
WebAssembly, and WebGL. Viewers that block those browser features cannot run it.

Before pushing, what CI will run:

```sh
npm run ci:checks    # Formatting, lints, types, the Rust and the Node tests: CI's checks job runs this very command
npm run build && npm run ci:browser   # Every browser test, in CI's three shards side by side (logs in test-results/)
```

`ci:checks` is `cargo fmt -- --check`, `cargo clippy --all-targets -- -D
warnings`, `tsc` and `npm test`, with the pinned Rust, and the same for the
cage engine in `cage/` (`lint:cage`, with and without its project parts, and
`test:cage`). `ci:browser -- 2` runs two shards on a machine with fewer cores.

`npm run dev` compiles Rust and the CPU NanoVDB kernel before starting Vite. After changing either, run
`npm run wasm` in another terminal and refresh the browser. TypeScript and CSS
changes reload automatically. No wasm-pack, wasm-bindgen, API keys, or backend
services are needed.

## Deploy to GitHub Pages

The workflow in [`.github/workflows/pages.yml`](.github/workflows/pages.yml) builds
and deploys this application at **https://biraz.dev/Esper/**. The domain
belongs to the `biraz-dev/biraz-dev.github.io` front page, so this repository
must not set a custom domain of its own: GitHub serves it beneath the domain at
its repository name. It runs
on pushes to `main` and can also be started from **Actions → Deploy to GitHub
Pages → Run workflow**, selecting `main`.

The build uses Node.js 24, `npm ci`, stable Rust and the
`wasm32-unknown-unknown` target. The workflow builds the Wasm module before
running tests:

1. `scripts/build-wasm.mjs` compiles `rust/` to a release Wasm library and copies
   it to `src/generated/sphere.wasm`. This library generates all Rust primitives,
   including editable cylinders and SDF meshing, despite its historical filename.
   The same library holds the volume kernel (`rust/src/volume.rs`): its CPU
   triangle distance/BVH stage creates a signed narrow-band grid, and the Rust
   isosurface mesher converts evaluated fields back to triangles. The script
   also compiles the cage engine (`cage/`, the cage lab's crate, without its
   project parts) to `src/generated/cage.wasm`, with WebAssembly SIMD, and
   `src/generated/cage-plain.wasm`, without.
2. TypeScript checks and Vite build the frontend from `src/index.html.in`.
3. Vite's `dist/index.html` remains the website entry and references hashed assets.
   `scripts/build-preview.mjs` separately embeds the application into
   `dist/esper-preview.html` and the ignored root chat previews.
4. The workflow uploads **only `dist/`** as the Pages artifact and deploys it with
   the official GitHub Pages actions. Source files, dependencies, credentials,
   compiler downloads, and Rust build caches are not published. The compiled
   site includes Three.js's MIT license at `licenses/three.txt`, that of fflate
   (the unpacker Three.js bundles, used for 3MF import) at `licenses/fflate.txt`,
   and the Rust standard library notice at `licenses/rust-std.html`. The minified bundle
   drops Three.js's own license comment, so these files carry the notices; the
   single-file preview embeds the same texts as an inert `text/plain` block.

Vite's `base: './'` resolves compiled assets relative to the site's directory,
including `/esper/`. Neither production entry requests development TypeScript
modules or relies on root-relative Wasm paths. CI runs Rust tests, formatting and
Clippy, TypeScript/build checks, and actual Chromium browser smoke tests before
uploading a deployment. Failed browser checks retain screenshots and traces.

Other branches run the **Test** workflow
([`.github/workflows/test.yml`](.github/workflows/test.yml)), which never
deploys. A push runs formatting, Clippy, the Rust and Node tests and the site
build, about 11 runner-minutes; a push that changes only documentation (`docs/`,
Markdown) runs nothing. The browser tests, about an hour of runner time over
three shards, run for pull requests, on demand from **Actions → Test → Run
workflow**, and before a deployment whose files they have not already passed (a
pull request merged while its branch held `main` publishes the files its own run
tested, so they are not run twice). The experimental GPU drag preview's long
comparisons (about 25 minutes) run only when that form's **gpu_preview** box is
ticked (the deploy workflow's form has the same box); that spec's quick checks
always run with the browser tests. Locally, `npm run test:browser` runs
everything; `ESPER_GPU_PREVIEW_TESTS=skip` leaves the comparisons out.

One-time repository settings (an owner/admin may need to apply them):

1. Keep **biraz-dev/esper private**. GitHub Pages from a private repository
   requires an eligible plan: GitHub Pro for a personal account, or Team/
   Enterprise for an organization. If unavailable, upgrade the plan rather than
   changing repository visibility.
2. Under **Settings → Pages → Build and deployment**, choose **GitHub Actions**
   as the source. The workflow does not enable Pages automatically.
3. Under **Settings → Actions → General**, allow GitHub Actions and the official
   actions used by the workflow. Organization policies must permit the workflow's
   requested `GITHUB_TOKEN` permissions. Source checkout needs `contents: read`;
   deployment needs `pages: write` and `id-token: write`.
4. If the `github-pages` environment has deployment rules or required reviewers,
   allow `main` and approve deployments as required. No custom secrets, PATs, or
   API keys are needed by the workflow.

The workflow never changes repository visibility. **A private repository does
not make the published Pages site private**: the compiled application is normally
public at the URL above. Restricted Pages access requires an eligible Enterprise
configuration. Do not put secrets in frontend files or `VITE_*` variables; static
browser assets can be inspected by site visitors. Local environment files and
private keys are ignored by Git, as are generated HTML, Wasm, `dist/`, installed
dependencies, and Rust build output. Both dependency lockfiles are committed.

After a push or manual run, check the workflow's build/deploy jobs and its
`github-pages` environment URL. A first deployment may need a short time to
become available. If deployment fails with a Pages-not-found or permission error,
check the plan, Pages source, Actions policy, and environment rules above.

To verify locally, run the build/test commands above, then `npm run preview`.
For a project-path check, serve a directory whose `esper/` subdirectory contains
the contents of `dist/`, and visit `/esper/`. Confirm the viewport starts,
cylinder parameter handles work, and there are no failed module/Wasm requests.

## Project files and browser recovery

**Save project** downloads a versioned `.esper` file. **Open project** restores
editable primitives, SDF parameters, hierarchy, instances, deformers and control
points, object names, pivots, exact affine transforms, materials and wireframe.
Workplane, SDF mesh quality, and scene units are included. Opaque imported/baked
mesh buffers are preserved and deduplicated; SDF display meshes are regenerated
from their definitions. STL remains a geometry exchange format.

Files are fully validated before replacing the scene, including finite values,
hierarchy cycles, parameters, geometry counts, and the file version. Unknown
versions and invalid files leave the current scene intact. Files are limited to
256 MB. Save a project before a major experiment or updating the application.

Completed edits are debounced into an IndexedDB recovery snapshot in this
browser. Reload and click **Restore recovery** to reopen the latest completed
snapshot. The initial empty/default scene never overwrites an existing recovery.
Recovery is local to this browser profile and origin; clearing site data or
changing browsers does not carry it with you. If browser storage is unavailable
or full, the status asks you to use **Save project**. Downloaded project files are
the durable way to keep or transfer your work.

## Performance and reliability

SDF sampling, simplification, and display indexing run in an inline Web Worker.
On machines with more than two cores, helper workers (cores minus two, up to six)
mesh slices of a primitive group's sampling grid beside it; the slices join into
exactly the mesh one worker makes, and crease sharpening then runs once, reading
the exact surface points each worker found for its own slice's creases. Each
worker then welds a run of the triangles into shared vertices and returns them to
each object's space, and the runs join into exactly what welding them at once
gives. Small grids, and machines where spreading measures slower, build in one
worker. An experimental option (View → Motion, off by default) draws dragged
primitive groups on the GPU straight from their distance fields, in a shader
that mirrors the mesher's shapes and blends, until the finished mesh arrives.
Shapes a lattice or Field bends are drawn too (`src/sdf-warp.ts`): the shader
needs, for each point it samples, the rest point the bend moves there, and a
GPU pass works that out over a 48³ texture whenever the deformers change
(Newton's method, per texel); the shader starts from the texture and takes
exact Newton steps from it near a surface, so shading is as smooth as the bend.
A lattice bending a whole group bends its finished surface, as the mesher does;
a lattice on some shapes, or a Field, bends each shape before it blends. A
group with more than two different sets of deformers (or twelve deformers, three
on some graphics cards) keeps
its meshes. Where a bend folds space over itself, which the mesher cannot
represent either, the drawing there is approximate.
**SDF shapes are drawn on the GPU**: the same shader draws every SDF group it
can, still and moving, and those it draws are not meshed: meshes exist only at
import and export. A shape is meshed only when a command reads its surface
(Drop to Floor, Align, Center pivot, Contour, Emboss, Line cut, Add modifier:
that shape and those it meets, first), while Stats or point or surface snapping
is on, when an instance copies it or a Scatter covers it, or when the card
cannot draw its group. Without a mesh, a shape frames and is box-selected by
its own extent, is picked where the GPU draws it, and a converted mesh whose
textures need a grid the page does not hold (a new detail, a wall given or
widened, a project just opened) has it made for them, nothing meshed; until they
are ready it is drawn on from the textures it had, or shows its import where it
had none. A detail that cannot be made says why, and its mesh shows. Each detail
is drawn from every node of its grid (Extra fine in a texture of about 16.5 MB);
Stats → **To SDF display** says what is drawn and, where that is coarser than
stored, why; Detail says so there too. `?near=4194304` in the
address keeps those textures to 4 million texels, as they were (Extra fine then
drawn from every second node), for comparing frames on a graphics card. Groups
it cannot draw keep their meshes: more than 48
shapes or 8 converted meshes and Cages in one form (5 where a Field or a lattice
bends any part of it; 16 and 3 on a card without the room), more deformers than
above, or a shape under a
radial array or Scatter, or with a path array (those copy the finished mesh,
which the shader does not see). Mirrors it draws: a mirror keeps its local +X
side and reflects it, as its mesh does, so the shader folds space onto that side
before the group's field (up to two nested mirrors, the same above every shape
of the group). While a gesture changes a group it draws (a handle or gizmo
drag, a channel scrub, the Scale or Blend slider held down), the mesher waits
for the release. If the graphics card cannot compile its shader, or resets while
drawing it, the meshes show until the page is reloaded, and Stats → Display says
why. For a card that draws the shapes wrong, Settings → **Troubleshooting** has
**Draw SDF shapes as meshes** (kept in this browser; it opens with Settings while
it is on). Mesh Master shows the mesh an export writes.
Each group is drawn by its own compiled program: the group's program (Rust's
`preview_program`) becomes straight-line shader code, its stack of partial
groups named variables and each shape's kind fixed, while transforms, sizes and
blends stay uniforms, so a drag changes no code (`specializedProgram` in
`src/sdf-raymarch.ts`). In software WebGL, frames took a tenth of the time (one
sphere 876 → 68 ms, eight shapes in one group 2,946 → 346 ms). But a graphics
driver takes a tenth of a second or more to build a program, and nothing else is
drawn meanwhile. So a new structure (a shape added, a kind or operation changed)
is drawn at once by the display's general program, which draws any group, and the
group's own takes over when it has been built: one program at a time, between
frames, while nothing on the page moves (`src/program-queue.ts`). There are two
general programs, one for groups that a lattice or Field bends, and of each a
larger one for a group of many shapes; each is built ahead, as soon as the scene
shows that it may be needed. Every picture of a group has a program of its own
(its colour, its depth, the rays of its occlusion, its shadow), in the general
kind and in the group's, and a frame goes without an occlusion or a shadow whose
program is still to come; a pick is always read by the general one. Each drawn
box keeps its group's latest four sets. Settings → Troubleshooting → **Draw SDF
shapes with the general shader (slower)** keeps the general programs for every
group, should a graphics card draw the compiled ones wrong (Stats → Display then
says "by the general shader"); `?sdf-compiled=off` does the same for one visit,
for comparing. Where the browser draws without a graphics card, as in the tests,
a program is built in the frame that first draws with it, a group's own from the
group's first frame: there that takes less time than one frame of a general one
(`?sdf-build=between` asks for the other way).
The groups themselves (which shapes meet which, and each group's records) are
kept from frame to frame while the scene is as it was: its objects, their places
and settings, their looks and the selection (`src/preview-memo.ts`). A view that
only turns, or rests and refines, groups nothing again. Not with a converted
mesh in the scene, whose textures arrive later. `?groups=check` in the address
has every such frame compare its kept groups with fresh ones and say any
difference in the console (the browser tests run with it on).
Clicks pick the shapes it draws where they are drawn, not by their meshes, which
follow an edit only once remade: the pixel under the pointer is drawn again by
the same shaders into a one-pixel float target, once for the shape and the point
where the ray meets its surface, once for the normal there (`pick` in
`src/sdf-raymarch.ts`). Meshes, and shapes it cannot draw, are raycast as before;
the nearer hit wins. Placing the workplane takes the normal found. Picks need
float render targets (WebGL 2's `EXT_color_buffer_float`); without them, clicks
raycast the meshes.
Outdated interactive jobs are cancelled, unchanged SDF groups retain their full
mesh during unrelated edits, and preview/full meshes are cached separately.
A group whose finished mesh the worker makes in under 40 ms is dragged at that
finished quality: every drag update is the final result, so letting go changes
nothing. Slower groups drag with a coarser preview (it falls back the same way if
finished-quality updates turn slow mid-drag, over 45 ms) and refine on release.
Failures keep the last successful surface with a status message; valid empty
Boolean results still display empty. Slice and selected-SDF exports also mesh in
the worker. The viewport keeps navigation available while geometry is generated.
If an HTML viewer blocks worker startup, a compatibility path keeps modeling
available using the main thread; that restricted path can pause during rebuilds.

Indexed SDF display buffers share coincident position/normal vertices. Selection
outlines reuse SDF gradient normals and use numeric welding for other meshes.
The renderer stops scheduling frames when input, camera damping, geometry, and
viewport size are unchanged. GPU buffers are released after their last live use;
immutable CPU sources remain available for undo. Undo has both the configured
step limit and a 192 MB additional-memory budget, accounting for shared buffers.
Large older edits can be pruned to stay within that budget.


## Try it

- The fixed project bar contains **Project**, **Undo / Redo**, **Create**,
  **Search**, **View**, **Panels**, **Settings**, **Mesh Master**, **Hollower** and **Export STL**. Project,
  Create, and View open flat palettes; they do not resize the viewport or lead
  through cascading menus. Settings starts closed in a floating panel.
- The left tool rail keeps **Q/W/E/R**, **Line cut**, and **Set Workplane** in
  stable positions. The context row beside the viewport shows the active tool,
  edited target, and relevant settings. The material spheres (pins along the
  viewport's bottom left) and camera controls stay directly available at its edges.
- The right sidebar contains **Scene / Outliner** and one **Inspector**. Select
  an object or control points to reveal their transforms and applicable modeling
  parameters. **Panels** shows or hides panels and offers **Reset Workspace**;
  panel headings can still be dragged to float, dock, stack, or split them.
- **Mesh Master** (the project bar, command search, or Make in the marking
  menu) makes fewer triangles that a printer can take. It meshes the
  selection (or the scene) as **Export STL** would, cleans it (slivers and
  folded specks), and decimates it, keeping every step, so the **Triangles**
  slider and field reach any count at once; the viewport shows that mesh,
  flat, with its edges. Letting go runs the 3D print check: closed, manifold,
  wound outward, no slivers under 1°, no self-intersections. **Bake mesh**
  adds it as a new mesh object (what it came from stays); **Export STL**
  downloads it; both only once it passes. The scene waits while Mesh Master
  is open; **Escape** or ✕ closes it. Below about a tenth of the triangles,
  no triangle has an angle under 10°; thin parts keep the triangles that
  needs. Preparing takes 1 to 5 seconds for 80k to 240k triangles.
- **Hollower** (the project bar or command search) hollows a form: its wall
  is nowhere thinner than the thickness you set, and its inner surface as
  true to the outer one, or as much simpler, as you ask. It takes the
  selection (or the scene) as **Export STL** would and shows its size in the
  scene's units, so check the units (Settings) and the size first. **Wall**
  (a field that takes units and arithmetic, and a slider) sets the thickness.
  **Simplicity** makes the inner surface average away the outer one's
  smaller details: under a ridge the wall thickens instead of the cavity
  following it; a thin part (a handle, a fin) stays solid. The wall never
  gets thinner than asked; the hint says how large the details averaged away
  are. The viewport shows the form see-through, the cavity solid inside it,
  coloured by how thick the wall is around it (pale as thin as asked,
  terracotta at 1.6 times that); **Cut in half** cuts it through the middle,
  facing you, so you see the wall's section, as a wire cuts a pot. While a
  slider moves it shows a quicker, coarser surface; letting go shows full
  detail. **Bake mesh** and **Export STL** make the hollow form (the outer
  surface and the inner one) and run the 3D print check first; the report
  gives the thinnest wall measured on the result. **Bake SDF** makes the form
  as it is here (cutters cut, blends blended) one new **SDF object**, as To
  SDF makes of a mesh, hollowed by a **Wall** of its own: the wall follows
  its whole surface, across a face a cutter left and around a hole cut
  through it, and stays exact and live (the Inspector's **Wall** sets it;
  empty makes it solid). A shape set to **Subtract** added afterwards opens
  the wall where it passes, with a rounded rim: a cylinder through the top
  makes a vessel of a closed form, small ones make drain holes. Its detail is
  To SDF's Fine, or as fine as a To SDF object in the form holds (the
  Inspector changes it). A wall thinner than two of its voxels would be lost
  in its grid, so it is raised to two, and the status line says so first; a
  form too thin to keep a cavity inside that is refused, with the reason. The
  Hollower's bakes make what it shows: a cutter at the scene's top level that
  cuts the form without being part of it has its cut baked in, walled, and is
  hidden with what the form was made of (left cutting, it would cut the baked
  wall again; the Hollower says so beside the form's name). One that cuts
  other shapes too stays, for them, and still reaches what is baked. To open
  a wall on purpose, cut the baked form.
  **Bake mesh** and **Bake SDF** put what the
  form was made of into one group and hide it (one Undo brings it back); hidden,
  it takes no part in the scene. (Bake SDF's wall follows the outer surface
  exactly: Simplicity shapes Bake mesh and Export STL only.) **Escape** or ✕
  while Bake SDF converts cancels it: nothing is added. For a hollow that
  stays made of its SDF shapes, see Shells below: **Shell Selection** in
  command search groups them in a Shell, where their own cutters open the
  wall rather than being walled over. An opened form
  exports as one shell; as with any SDF export, run Mesh Master on it before
  printing (it cleans the slivers SDF meshing leaves).
- **Bake SDF (shapes into one SDF object)** in command search (Settings →
  Interface gives it a key) is the same bake without the Hollower
  and without a wall: the selection, or with nothing selected everything
  shown, becomes one new solid SDF object named `… · baked`, and what it was
  made of is hidden in a group named `… · originals`; one Undo brings it
  back. **Wall** and **Detail** are in its Inspector from then on (the
  first wall takes a moment to settle: its grid is made once more, wider).
  The form is baked as it shows: a Shell's or a shape's own wall becomes part
  of it. What is selected is baked and hidden. A cutter at the scene's top
  level that is not selected is left out of the bake and goes on cutting the
  new object, live, so it cuts once (the status line names it); one grouped
  with the form's shapes is baked in. The new object takes the largest
  **Blend** of its shapes, so what is left around it joins it and cuts it as
  it did the form. (A form with a wall is the exception: a smooth cutter left
  cutting would eat into the baked wall, so Bake SDF asks for it to be
  selected too, and its cut is baked in.) Its detail is To SDF's Fine, or as
  fine as a To SDF object in the form holds, so a sculpt keeps its voxels
  through a bake with its cutters (a form much larger than that object takes
  the finest the mesher takes whole, and the status line says so first). A
  To SDF object in the form is sampled again through its export mesh: its
  sharpest creases soften by a fraction of a voxel more. To SDF objects also
  bring the most triangles (a ball at Fine about 460,000), and a form whose
  mesh has more than To SDF's converter takes is refused, with both numbers:
  bake fewer objects at once, or lower their Detail first. The bake meshes the
  form at the default mesh detail whatever View is set to (the Hollower,
  which shows the mesh it collects, follows View); a form the mesher takes
  only at Low detail, such as a plate 25 times as wide as it is thick, is
  meshed at Low, and the status line says so first. It says why it will not
  take a form:
  a mesh in it (To SDF makes an SDF of one first), only cutters, nothing
  shown, or one To SDF object alone (its Wall and Detail are live already).
  **Escape** cancels while it runs, and nothing has changed.
- Press **Space** over the viewport to open command search at the pointer.
  Type a command such as `torus`, `red clay`, or `frame`, use **↑ / ↓** to choose,
  and press **Enter** to run it. Clicking a result also works. **Escape** or a
  click outside closes search. Unavailable commands are dimmed. Space keeps its
  normal behavior in text fields and focused buttons; finish or cancel an active
  drawing, placement, or drag before opening search.
  Search also recognizes former UI terms such as `Channels`, `Options`,
  `Negative`, `Slice`, and `NanoVDB` as aliases for the current actions.
- **Marking menu:** right-click the viewport without dragging (right-drag still
  pans) to open a radial menu at the pointer, then click an item. Or hold **X**
  (or Shift + right-drag), flick toward an item and let go. Eight categories sit
  on a ring: Shapes (up), Combine, Tools (right), Deform, Edit (down), View,
  Select (left) and Make. Moving out through a category grows its items in an
  arc beyond it, so a practised flick picks by direction without looking. The
  centre names what will run; unavailable items are dimmed and say why. Letting
  go in the centre, or **Escape**, cancels.
- **Settings → Interface** customizes the marking menu (categories, items,
  icons, hold key, right-click), the hotkeys (record a new key per command;
  **Shift+?** shows a cheatsheet) and the layout (**Edit layout**: drag buttons
  to rearrange them or onto the viewport to pin shortcuts). Pins snap to an
  invisible grid measured from the viewport's nearest corner, so they line up and
  keep their place when the window resizes; a pin dropped on another pin or on
  the view cube or tool bar takes the nearest free cell, and dragging one off the
  viewport removes it. The materials are pins too (bottom left by default): move
  or remove them like any other, or pin one again with **Pin a command…**. A pin
  shows its command's state, such as the active material. Names show on hover.
  **Save config…** and **Load config…** move all of it as one JSON file;
  **Restore default interface** puts everything back. A config saved before
  pins had a grid keeps its pins near where they were and gains the materials.
- Open **Create** and click a named square **SDF** shape tile, **Suzanne**, or **Null**
  on the same palette. Each adds a separate object and selects it. Objects
  appear at the active workplane origin (initially **(0, 0, 0)**), aligned with
  its axes, and the camera frames the scene after an addition.
  Overlap is allowed; move objects apart with W when needed.
  The scene starts with Suzanne. **Keep open** leaves the
  creation palette available while adding objects; drawing tools close it so
  their gestures can use the viewport.
- Drag with the left mouse button to orbit.
- Drag with the right mouse button to pan; scroll to zoom.
- Click or tap the model to select it and show a faint contour outline. Click
  empty viewport space to deselect. Orbit/pan drags and multitouch gestures do
  not change selection. Picking chooses the nearest object under the pointer.
  Each object keeps its own transform, material, and wireframe state.
- **Add Null** creates a three-axis plus at the workplane origin. W moves it and
  R rotates it; E or the **Null size** slider changes only its display arms.
  Resizing a null never scales or moves its children. Its strokes are clickable
  and use the same active/selected colors as the outliner.
- Legacy mesh **Cylinder** objects in saved projects retain their primitive parameters in **Inspector** and draggable dots.
  Set top/bottom radii independently (zero makes a cone), height, side facets,
  top/bottom bevels, and sweep. The dots follow the object's transforms.
- **Shift-click** toggles an object into or out of the selection. A normal click
  replaces the selection; Shift-clicking empty space keeps it. Every selected
  object gets an outline. Multiple objects share one manipulator at the arithmetic
  average of their origins (the exact midpoint for two objects). Move translates
  the set, Rotate orbits the set around that pivot, and group Scale independently
  scales the chosen axes and corresponding spacing. The center handle scales
  uniformly (drag up or right to grow). A scale handle changes size by how far
  you pull it outward, the same wherever you grabbed it: 200 pixels doubles it,
  200 back halves it, and pulling through the centre keeps shrinking rather than
  mirroring (Channels still sets negative scales). Workplane-axis scaling of rotated objects preserves the exact resulting
  shape, including shear, without modifying other objects' shared geometry.
  Materials, wireframe,
  the Scale slider, Delete, and copy/paste operate on the whole selection.
- **Ctrl/Cmd+Z** undoes the last scene edit; **Ctrl/Cmd+Shift+Z** redoes it.
  Add, delete, paste, transforms, the Scale slider, materials, and wireframe are
  recorded. One handle drag or slider drag is one step; a new edit clears the
  redo branch. The history keeps 100 steps by default, configurable in Settings. Camera navigation,
  selection, grid visibility, and copying alone do not create history steps.
- **F** frames selected objects, or all objects if nothing is selected. It keeps
  the current view direction and projection. Text inputs retain native shortcuts.
- **Delete** or **Backspace** removes the selected object. **Ctrl/Cmd+C** copies
  it; **Ctrl/Cmd+V** pastes a new, selected object in place, preserving the copied
  position, rotation, scale, material, and wireframe state. Repeated pastes use
  the original copy snapshot, even after its source is edited or deleted.
  This clipboard is local to this running app, not the system clipboard or other
  tabs. Shortcuts leave typing/form controls alone and pause during handle drags.
- Use **Q Select**, **W Move**, **E Scale**, or **R Rotate** (keys or left rail).
  Select a model, then drag the colored axes, plane handles, scale boxes, or
  rotation rings. The camera pauses while a handle is dragged. **Shift**+drag on
  a handle drags a copy (**Alt+Shift** an instance). **Ctrl** (or Cmd) on a move
  or scale arrow works along the other two axes instead, as the plane handle
  between them does: Ctrl on the X arrow moves in Y and Z, or scales Y and Z
  together. The gizmo lights those two axes while Ctrl is held, and Shift still
  adds a copy. Q hides the manipulator but keeps selection. The footer shows position, scale, or rotation
  in degrees. Shortcuts do not intercept typing or form controls.
  Click another object to retarget the manipulator; existing objects keep their
  identity and transforms. Reset view frames all objects in perspective.
  Axis scaling can change proportions; the Scale slider then scales those
  proportions uniformly. Scale stays positive to avoid inverted/degenerate meshes.
- **Slice** (under the cut buttons) is a switch: while it is on, a Line, Circle
  or Poly cut separates instead of removing. Both sides stay, as two pieces of
  live SDFs, each with its own cutter; the new piece is selected to be moved
  away. The cutter reaches right through the form, so a slice is always complete.
- **On surface** (under Plane) draws shapes straight onto a surface: press where
  one goes and drag for its size. It lands with its middle on the surface and
  its upright along the surface's normal, beside the object it was drawn on in
  the Scene list. The tool stays on for the next shape; a press on empty space
  turns the view; Escape puts it away. Picking a shape in Create while it is on
  chooses the shape drawn.
- The view cube at the top right turns as the view does. Click a face (Front,
  Back, Left, Right, Top, Bottom) for that orthographic view; click the face
  the view already has for the opposite one. Head-on, the arrows beside the
  cube turn to the faces round the corner. Drag the cube to turn the view
  (Shift snaps, as on the canvas). Both camera modes support orbit,
  pan, and zoom. Orbiting away clears the snapped-view indicator while keeping
  orthographic projection. **Reset view** returns to the default perspective.
- Click **Perspective · 35 mm** to snap to a true isometric view (equal X/Y/Z
  angles, parallel projection). Click **Isometric** to return to a 35 mm
  perspective lens while preserving your current viewing direction. The 35 mm focal length uses
  Three.js's 35 mm film gauge; f/2.8 is aperture and does not set perspective.
- Snapping to isometric or an axis view automatically shows the grid. **View → Grid**
  hides/shows it independently. The ground grid follows the active workplane,
  initially world XZ with Y up. XY reference grids appear only in front/back
  orthographic views; ZY reference grids appear only in left/right orthographic
  views. Orbiting away or returning to perspective hides those reference grids
  without changing the workplane.
- With **E Scale** active, the Inspector's **Scale** slider uniformly resizes the
  selection. Its value follows the selected object or points. With nothing
  selected, the same control appears in Create's **New objects** section and sets the
  scale of newly added objects.
- Only meshes have wireframes. A mesh arrives **on shaded** (the start Suzanne,
  mesh primitives, imported STL, Contour, Emboss and Slice's pieces); SDFs are
  drawn from their shapes and never show edges, and a mesh converted to an SDF
  loses its edges. Press **View → Wireframe** to step the selected meshes through
  four displays: **on shaded**, the triangle edges as thin dark lines over the
  surface; **on flat**, the same over flat shading, each triangle lit as one
  facet; **only**, the edges alone, lit by the material, with the surface itself
  not drawn (ambient occlusion leaves it out too); and **off**. The next press
  returns to on shaded; the status line names the display and the one after it.
  SDFs in the selection are left as they are, and the button is disabled while
  no mesh is selected. Edges come from each mesh's own triangles, so meshes
  stored without an index (Suzanne, imported STL) show their real edges. Edges
  eight pixels long or more are drawn in full; shorter ones fade in proportion,
  so a dense mesh seen from afar keeps a tint of its edges instead of turning
  dark. Each mesh saves its display; files from before open as they were, except
  that an SDF saved in a wireframe display opens plain.
- Click a material pin (a shaded sphere along the viewport's bottom left) to
  choose its matcap; hover for the material name.
  This changes only the selected object. With no selection, it sets the material
  for newly added objects. (Wireframe acts on the selected meshes only.)
  **White** is a soft diffuse matcap, **Studio Silver** has smooth reflection
  bands for reading curvature, and **Normals** is
  a normal-colored matcap (a visual aid, not an exact normal diagnostic).
  Every material uses `MeshMatcapMaterial`, and wireframe works with all seven.
  **Silhouette** is a constant off-white contour matte without surface shading;
  selecting it turns wireframe off for a solid silhouette. You can turn wireframe
  back on explicitly.
  **Satin Gold**, **Red Clay**, and **Green Clay** add a soft metallic gold,
  classic terracotta sculpting clay, and muted olive modeling clay look.
  All matcaps are generated locally; no external images are downloaded. The
  green is a Chavant/Roma-inspired approximation, not an official branded matcap.
- **Clay & glaze** (the pin after the matcaps, or search *Clay*) gives the selected
  models a ceramic surface, and new models with them. Its sheet shows the surface
  on a ball, lit by the studio (**Light & environment**, below).
  - Fourteen starting points, by family:
    - **Glazes:** Glossy glaze, Celadon, Underglaze with a clear coat.
    - **Clay and its finishes:** Underglaze waxed, Red iron oxide, Burnished
      terracotta, Raw clay, Encaustic.
    - **Metal, lustre and overglaze:** Gilding wax, Copper plate, Gold lustre
      (overglaze bright gold), Platinum lustre, Copper lustre, Mother-of-pearl.
  - Five controls, from there:
    - **Colour**: the body's colour (clay, slip, underglaze, oxide, or the metal's).
    - **Finish**: from raw and dry, through satin (wax, burnish), to glossy.
    - **Glaze**: a clear glossy coat over the body, with its sharp highlight and
      its reflection at grazing angles.
    - **Metal**: gilding, plating, overglaze gold; the colour tints the reflections.
    - **Lustre**: a lustre's thin film fired over the surface. Its reflections turn
      through a rainbow with the angle, as a soap film's do: pastel over a white
      glaze (mother-of-pearl), vivid over a dark one, and with Metal, a gold,
      platinum or copper lustre.
  - How it is drawn:
    - Each surface is baked into a matcap of its own (`src/ceramic.ts`), so the
      GPU display, meshes, occlusion, shadows and renders all show it.
    - The bake is lit by the studio of **Light & environment**: three lights,
      each glinting on a glaze, a body and a lustre's film where it reflects to
      the eye, and an environment the surface reflects and is lit by.
    - Moving a slider shows quick pictures (128 px, about 6 ms each); letting go
      settles to 256 px and one step of undo.
    - While a light or the environment changes, every surface shown is lit
      again on the graphics card in each frame, at full size
      (`src/ceramic-gpu.ts`: the bake as a shader). The card's picture is
      checked against the processor's once in each environment and used only
      where they agree; Stats says which lights the surfaces, and `?paint=cpu`
      in the address keeps to the processor.
  - Projects save each model's surface; files from before open as they were.
- Press **Reset view** to frame the scene; objects and their transforms stay as set.
- Enable **Draft Analysis** for Mold Draft or Print Overhang colors. Choose a
  world-axis/custom direction, Reverse, and an angle reference; the small legend
  explains the colors. See the angle conventions and limitations below.

For a manual smoke test, check that Suzanne renders with its matcap, Create adds
editable SDF shapes, and the Inspector changes their dimensions. With E active,
verify uniform scale. Try orbit, pan, zoom, and View's Reset view. Resize the
browser and confirm the canvas stays inside its viewport. Check the browser
console for errors.

## Where things live

- `rust/src/lib.rs`: sphere, cube, and cylinder geometry, plus four geometry tests.
- `rust/src/cylinder.rs`: editable capped cylinders, cones, bevels, and closed sweeps.
- `rust/src/sdf.rs`: implicit primitive distances, smooth union, sampling, and meshing.
- `src/sdf.ts`: SDF parameters, Boolean inputs, sampling settings, and surface caching.
- `src/sdf-worker-client.ts`, `sdf-worker-queue.ts`, and `sdf-worker.ts`: background
  generation, job cancellation, and transferable result buffers;
  `src/chunk-helpers.ts` and `chunk-worker.ts`: helper workers on more cores;
  `src/sdf-layers.ts`: a primitive group's grid meshed, and its triangles welded,
  in slices and joined exactly;
  `src/sdf-raymarch.ts`: the GPU display of SDF shapes, and the experimental GPU drag preview for when meshes are drawn;
  `src/sdf-warp.ts`: lattices and Fields bending its shapes, solved on the GPU;
  `src/shader-errors.ts`: tells its shaders' compile failures from others', so it can stand down;
  `src/volume-texture.ts`, `volume-texture-worker.ts` and `volume-textures.ts`:
  converted meshes' distance grids as GPU textures for them, built in a worker.
- `src/sdf-decimate.ts`: topology-aware edge-collapse simplification;
  `src/sdf-slice.ts`: complementary cuts and mesh baking;
  `src/sdf-guide.ts`: operator display and picking.
- `src/main.ts`: Wasm loading, Three.js scene, camera controls, and model scaling.
- `src/workspace.ts`: flat project/create/view/action palettes;
  `src/inspector.ts`: one selection Inspector reusing transform/modeling controls;
  `src/tool-context.ts`: current target and contextual tool settings;
  `src/panels.ts`: persistent docking, floating panels, and workspace reset.
- `src/command-search.ts`: cursor command search; `src/commands.ts`: existing button
  actions; `src/command-match.ts`: command name and alias matching.
- `src/scene-state.ts`: typed model snapshots and restoration;
  `src/project.ts` and `project-session.ts`: editable files, validation, and recovery.
- `src/render-loop.ts` and `selection-outline.ts`: demand rendering and cached
  contour geometry; `geometry-resources.ts`: GPU buffer ownership.
- `src/light.ts` and `light-controls.ts`: the Light & environment settings and sheet;
  `src/ceramic.ts` and `ceramic-materials.ts`: ceramic surfaces, baked into matcaps
  with the studio's lights; `src/ceramic-gpu.ts`: the same bake on the graphics
  card, for while a light moves; `src/environment-map.ts`: environments read (Radiance
  `.hdr`, light probes) and prefiltered; `src/environments.ts`: the bundled ones
  (`src/public/environments/`, made by `scripts/prepare-environments.mjs`) and yours.
- `src/ambient-occlusion.ts`: the post-processing chains (full, and reduced while
  moving); `src/occlusion-pass.ts`: the occlusion itself (depth, horizon search,
  edge-aware filter, refinement while still) and the display conversion.
- `src/wire-display.ts`: the Wireframe button's displays, how files keep them, and
  the edge lines drawn over (or instead of) each surface.
- `src/dom-sync.ts`: page writes that happen only when a value changes, for
  panels that sync on every frame of a gesture.
- `src/history.ts`: completed-edit undo/redo; `src/group-transform.ts`: exact group transforms.
- `src/hierarchy.ts`: parent links, cycle validation, and descendant traversal.
- `src/outliner.ts`: nested object rows, selection, drag-and-drop, and renaming.
- `src/stl.ts`: local STL parsing, model-only export, and browser download.
- `src/floor.ts`: precise contact with the active workplane.
- `src/workplane.ts` and `src/workplane-frame.ts`: temporary surface frame and display.
- `src/affine-bounds.ts`: conservative pick/render bounds for matrix shear.
- `src/locator.ts`: null display, display sizing, and stroke picking.
- `src/cylinder.ts`, `cylinder-controls.ts`, and `cylinder-handles.ts`: primitive
  parameters, Wasm buffer copying, numeric editing, and projected drag handles.
- `src/surface-analysis.ts`: shared GPU surface-orientation visualization;
  `surface-analysis-math.ts`: angle conventions and numerical checks;
  `surface-analysis-controls.ts`: temporary viewport settings and legend.
- `src/style.css` and `src/index.html.in`: the small interface.
- `scripts/build-wasm.mjs`: compiles and copies Wasm into `src/generated/`;
  Vite includes it as a versioned asset in the production build.

Rust returns interleaved buffers of positions and normals through a small C-style
interface. TypeScript copies those buffers, releases the Rust allocations, and passes
the copy to Three.js `BufferGeometry`. The sphere uses 32 latitude bands and 48
longitude segments, with smooth normals; Three.js does not generate its geometry.
The Rust crate has no dependencies. The only browser runtime dependency is Three.js.

All three primitives come from Rust; object transforms are applied in Three.js.
Suzanne is an openly licensed organic example from Khronos's glTF samples, used
instead of a large Nefertiti scan. Its geometry is bundled locally, so previews
need no model downloads. See [model credits](src/assets/README.md) for source,
license, and conversion details. SDF primitives keep implicit definitions and
generate meshes for display; other model objects use ordinary meshes. The old
identity dropdown and teapot example have been replaced by the add-object palette.
Reloading starts a fresh scene and offers **Restore recovery** when a saved
browser recovery exists. Use **Save project** for an editable file you control.

Generated Wasm, build output, and installed dependencies are ignored by Git.
Commit both lockfiles so subsequent installs use the same dependency versions.

Ambient occlusion: **View → AO** toggles screen-space ambient occlusion (enabled by
default): crisp in creases, soft across wider gaps, and refined over a few frames once
the view is still (`src/occlusion-pass.ts`). Add `?ao=only` to the address to see the
occlusion alone.

Motion: **View → While moving** keeps orbiting and dragging smooth on integrated
graphics. While the view moves, frames leave out ambient occlusion (unless **Keep
ambient occlusion while moving** is ticked) and can be drawn at a lower resolution
with lighter multisampling, stretched to the canvas; once the view has been still
for 120 ms, one frame is drawn at full quality, with occlusion. **Auto** (default)
starts at full resolution and steps down to 75%, then 50%, when frames come slower
than about 45 per second for reasons other than the page's own script, and
remembers the level on this computer. **Full resolution** never lowers it (and
forgets what Auto learned); **Smoothest** always uses 50% while moving.
Occlusion uses a 0.3-unit radius (**Spread**) and 50% **Strength**, sampled at about
one pixel per CSS pixel (at most a 1080p frame's worth) while still and half that
along each side while moving. Grid lines, selection outlines, and transform handles
do not contribute to occlusion. Turning AO off bypasses post-processing. No other
visual effects are applied.

Stats: the **Stats** switch in the view shows the visible scene's size, volume,
surface and fired clay weight, and under **Performance** what this computer does:
the graphics adapter's name; frame time, rate and the page's own script time while
the view or an object moves; the resolution used while moving; how long the
geometry worker took for the latest finished update and the latest drag update
(and at how many times coarser cells a drag preview ran, or at finished quality);
the triangle count; and, where the GPU draws a converted mesh, the texture it is
drawn from. These are the numbers to share when something feels slow.

The sliders beside **AO** in View adjust **Strength** (0–100% darkness) and **Spread**
(0.05–2 scene units of occlusion radius) live. Defaults remain 35% and 0.30.
**Bounce** (0–100%, 0 by default) lights creases with light bounced once off their
walls, in the surfaces' own colour: a crease in white clay is lighter, one in red clay
warmer. At 0 the occlusion is as before; the occlusion alone (and a render's occlusion
pass) stays grey.
Disabling AO disables its sliders and retains their values for re-enabling.
Shapes the GPU display draws get ray-traced occlusion instead: at rest each pixel adds
rays through the shapes themselves (up to 256), filtered by how noisy its own rays
still are, so it settles from the distance field's estimate into a clean picture
within a few dozen rays. A graphics card with time to spare traces several rays a
pixel each frame (up to 8, as many as keep pace with the display). **Stats** shows how
many rays a pixel has, and how many a frame while it refines.

Light & environment: the pin after Clay & glaze (or **View → Light & environment…**, or
search *Light*) opens the studio the work is lit by (`src/light.ts`, `src/light-controls.ts`).
Its lights and environment follow the camera, as the matcaps do (the environment can
stay put in the world instead: below). Like Clay & glaze's, its
sheet opens at the view's side, so the work in the middle can be watched as the light moves.

- **Light: on / off** (on by default; also **Light On/Off** in command search). Off,
  the light casts no shadows, the matcaps show as they are drawn, unturned and
  unscaled, and the ceramics are lit by the standard studio; the ball and the other
  controls wait, as they were, for it to be on again.
- **The light ball** shows the selected model's ceramic (or a glazed white) lit by the
  studio, with its three lights on it: the **key** (gold), the **fill** (blue) and the
  **rim** (white). The disc is in front of the work; the ring around it is behind it.
  - Drag a light to move it, or choose one (its chip, or pressing near it) and press
    anywhere on the ball to bring it there. The key stays in front; the fill and the
    rim go anywhere, a rim light round the back.
  - The key is the matcaps' own light: it turns the matcaps and casts the shadows. It
    starts where the greyball is brightest once blurred, which works for any matcap.
  - Scroll to scale the matcaps: larger spreads the light (flatter), smaller tightens it
    (not while an environment lights them, below: they are baked then, as ceramics are).
  - Double-click puts the chosen light back. The arrow keys turn and raise it, and + and
    − scale the matcaps.
  - The matcaps' pictures are redrawn turned and scaled, so meshes and the GPU display
    show them alike.
  - Small open diamonds mark the environment's own lights (below), each in its colour,
    where it is in the view (dashed when behind the work). They are marks, not handles;
    pressing one brings the chosen light there, which puts the key on a window.
- **The chosen light**: **On** (the fill and the rim; the key is on while the light is),
  **Brightness**, **Warmth** (from about 12 000 K, cool, through 6500 K to about
  3500 K, warm) and **Size** (its angle across: larger gives broader, softer highlights;
  the key's, 0–30°, also softens its shadows; the fill's and the rim's go to 90°).
- **Environment**: what the ceramics reflect, and are lit by.
  - **Simple studio**: a soft sky above, a warm floor below; the lights do the rest.
  - **Photo studio**, **Gallery hall** and **Overcast coast**: photographed panoramas
    bundled with the app (CC0, Poly Haven; `licenses/environments.txt`).
  - **Load…** reads one of your own: a panorama twice as wide as high, or a square
    light probe in the angular map format (as in Paul Debevec's light probe gallery,
    the Uffizi probe among them), as Radiance `.hdr`, JPEG or PNG. It is kept on this
    computer (512 pixels wide) as **Your image**.
  - **Strength** scales it; **Turn** turns it about its vertical.
  - **It stays put as the view turns** (unticked by default): ticked, the environment
    keeps its place in the world, its vertical the world's, and the view is where the
    camera stands in it. Turning the view then shows each form another side of the
    room: its reflections and its light move over the surfaces, a pot seen from above
    has the sky on its rim, and the room's shadows keep their place on the floor. The
    surfaces are lit anew on the graphics card in every frame of the turn (the same
    picture as once the view rests; where the card's picture is not trusted, they are
    lit once the view rests). Unticked, the environment follows the view, as a
    matcap does: every view is lit alike. The three lights follow the camera either
    way (the key unless pinned). The Simple studio's sky and floor stay put the same
    way.
  - Each is read the first time it is chosen (about a tenth of a second, on a worker,
    so the page is not held meanwhile: `src/environment-read.ts`) and brought to
    the same exposure, so the lights still model the form.
  - **Its own lights.** An environment is searched for the parts of it that light the
    work most: a window, a softbox, a strip of sky. The sheet says what it found, in
    words (*Its own light: a broad light from above (81% of its light). The rest comes
    from all round.*), and the ball marks each with a diamond.
    - A light is a region brighter than one and a half times the environment's mean
      holding a twentieth or more of its light; the three strongest are kept. Regions
      that all but touch are one light (a window's glazing bar does not make two).
    - A small bright light inside a paler one (a sun in a bright sky, two lamps on one
      pale wall) is found as itself: each piece of a region's core is its own light.
    - **Its lights cast shadows** (ticked by default; not shown in the Simple studio,
      which has none): each casts shadows as soft as it is wide, as the key does.
      While the view rests they are refined over sixteen frames: the first frame
      shows a broad light's shadow as its discs cast it from their middles, each
      frame after casts toward another part of each disc, and the frames are averaged,
      so a sky's penumbra comes smooth. The frames after the first are cast at half
      the view's size each way and brought up along the forms' edges, a quarter of
      the work for shadows this soft (the key's shadow and a render's samples keep
      the view's own size; `?shadows=full` in the address refines at it too, to
      compare). While the view or a light moves, the key and the largest three discs
      are cast, lightly.
    - **It lights the matcaps too** (ticked by default; not shown in the Simple
      studio): White is then the grey ball beside the probe, Studio Silver its mirror
      ball, Gilding Gold a gold one, and the two clays matte clay of their colours, all
      baked in the environment's light as ceramics are. Unticked, the matcaps keep
      their own drawn pictures, turned by the key.
    - An ordinary 8-bit picture's lamps and sun are clipped to white, no brighter than a
      pale wall. Its lights are then its pale surfaces, as they are for the surfaces it
      lights; the sheet says so. A Radiance `.hdr` keeps their strength.
- **How it is drawn.** Every ceramic shown is baked again as the studio changes: quick
  pictures while a light or a slider moves (the wheel and the arrow keys too), in full
  when it settles; the others when next shown. A control that changes none of the
  studio's light (the shadows' strength, a switch) bakes nothing. While a light moves,
  each picture keeps the part no light changes (the environment's light on it and its
  reflections), so a frame costs the lights' own terms; and only the matcaps a model
  shows are turned, the rest when it settles. In the Simple studio the matcaps (White,
  Chrome and the rest) keep their own pictures, turned by the key. An environment is prefiltered once: a sharp copy and blurred ones for
  rougher surfaces, each blurred as widely as a highlight of that roughness, so the
  lights and the room agree on how glossy a surface is.
- **Shadows** (on by default) are cast by the shapes the GPU display draws, on each
  other and on the floor (y = 0), which shows only their shadows: from the key and, in
  an environment, from its own lights.
  - Each pixel's point is marched toward a light through every group's shapes. The
    nearest pass by them sets how much of the light's disc shows, so the key's **Size**
    (its angle, 0–30°) gives sharp shadows at 0 and, larger, shadows sharp where they
    meet their caster and softer away from it, as an area light's.
  - A shadow takes away its own light and leaves the rest of the studio's. The key's is
    light where the environment, the fill or the rim is bright, fades in as a surface
    turns toward the key (in a hollow, from its rim in, without a band), and a key at
    no brightness casts none. On a shape's own surface it is never darker than its
    material at the key's terminator, so it meets the side turned away, and a soft
    clay's softened terminator, without a seam.
  - **An environment's own lights** cast theirs the same way, each taking its share of
    the light where it shines. With the key at nothing, a sky still grounds the work on
    the floor and darkens a hollow turned from it.
    - A broad light (a sky, a wide window) is cast as up to six discs side by side, each
      a part of it, and its shadow is the sum of theirs: one disc tells only what its
      middle clears, and would darken everything a sky half reaches. A broad light's
      first frame is an estimate, a little too dark and too wide; at rest it is
      refined by casting toward sixteen parts of each disc in turn (narrower discs,
      averaged), which takes the estimate's steps and rings away.
    - A broad light barely brighter than the rest (an overcast sky) casts faintly: the
      nearer it is to the rest, the less its shadows take.
    - Shadows of the environment's lights and ambient occlusion tell of the same light,
      kept from a surface by what is about it: where both fall, the darker of the two
      shows, not both.
    - While the view moves, or a light is being moved, the key and three of those
      discs are traced, lightly; all of them when it rests, then refined.
    - A shadow is cast again when a surface's material changes: on its own surface a
      shadow is kept no darker than its picture at the key's terminator.
    - The shares are a matte surface's. On polished metal and mirror glazes, which show
      a light only where they reflect it, these shadows are approximate.
  - **Strength** is how much of a light's share a shadow takes away: at 100% (the
    default) a true shadow, as dark as the rest of the studio leaves it.
  - The key turns with the view, as the matcaps do; **Pin the key to the world**
    keeps it where it is.
  - At rest they are drawn at the view's resolution and kept until the view, the
    shapes or the light change; while moving, at a third of the resolution each way.
- The settings are remembered on this computer.

Render: the **Render** button in the top bar (or **Render** in command search) turns
the viewport into a render, as ZBrush's was (`src/render-mode.ts`, `src/render-passes.ts`).

- **Antialiased at rest.** Each pixel is the average of 16 samples a fraction of a pixel
  apart, spread as a Gaussian a little wider than the pixel (`AA` turns it off for one
  sample at the centre). The occlusion is first refined to the end, then held while the
  samples add up. Every edge is smoothed, whatever drew it.
- While the view moves, the viewport shows the display as ever. At rest the render starts
  again.
- Decorations are left out: the grid, handles, outlines, helpers and the selection.
- **Passes**, stepped through with the bar or with `[` and `]`:
  - Beauty: what the viewport shows.
  - Greyball: every surface in the White matcap, with no occlusion or shadow.
  - AO and Shadow: each alone at full strength. As a Multiply layer at the strength's
    opacity, each darkens as the viewport does. Each is drawn even while switched off.
  - Lines: black on white, where a form meets the background or another form (drawn
    on the nearer side), where a form passes over itself, and at creases. **Detail**
    (shown with the pass, remembered) sets how much:
    - Outlines: those meetings and overlaps alone.
    - Creases: sharp edges too, 50° or more.
    - Rounded (the default): soft creases a few pixels wide too, as a converted mesh's
      grid rounds its edges and valleys.
    - All: broad soft creases as well (sketchier on faceted forms).
  - Depth (white nearest), Height and Position: each over the range the picture holds,
    measured on the graphics card.
  - Normals: in camera space.
  - Fresnel: incidence, white where a surface turns edge on.
  - Thickness: how far the view passes through the solid. Only for shapes the GPU draws.
  - Objects and Materials: a flat colour each.
  - Alpha: coverage.
- Data passes come from a geometry buffer. The GPU display's shapes write where each ray
  meets them, whose surface it is, its normal, and the thickness, marched through the
  solid. Meshes write the same, with no thickness.
- Data passes show the background black, and their edges as covered.
- **Backdrop** is what the beauty and the grey ball stand before: the view's own
  background (**View**), **White**, **Paper**, **Grey**, **Black**, or a colour of your
  own (**Custom…**). The floor's shadow falls on it, as on seamless paper; the
  occlusion, the shadows and the data passes keep their own backgrounds. It is kept on
  this computer, and written into `render.json`.
- **Export…** renders every pass to the end and writes them into a new folder of the
  one you choose ("Esper render <date time>"). Files are named in the review's order
  ("01 beauty.png", "03 ao.png", "06 depth.png", …).
  - Pictures and flat colours are 8-bit PNG. Depth, height, position, normals, fresnel,
    thickness, AO and shadow are 16-bit.
  - `render.json` says what each pass's values stand for: the world values of a ranged
    pass's 0 and 1, the camera, the light and the occlusion.
  - Browsers that cannot write folders download the same folder as one ZIP.
  - Export uses the AA chosen, at the viewport's resolution.
  - The passes of an export are of one picture. If the view, the scene, the light or a
    setting changes while it runs, or another pass is chosen, the export stops and
    says so (*Export stopped: …*): press **Export…** again.

Images: pictures in the viewport, kept with the project (`src/image-boards.ts`). Their
controls are in **View → Images**.

- **The mood board.** Pictures dropped into the viewport in a free (perspective) view,
  or added with **Add to board…**, go onto a board behind the scene, facing the view.
  - The first picture is centred in the view, half its height tall. Each next one is
    as tall as the first, beside the last, five to a row, with rows going down.
  - The board is a null, **Mood Board** in the Outliner. Move, turn and scale it like
    any object; its pictures cannot be edited.
  - A click on a picture selects the board. A shape in front of it is picked first.
  - Framing all (F with nothing selected, Reset view) leaves the board out. With the
    board selected, F frames it.
  - **B** (or **Board: shown**) hides and shows it; this computer remembers which.
    Adding pictures shows it.
  - Each drop is one edit, so **Ctrl+Z** takes it back. **Remove last** takes the last
    picture away.
  - The board is not part of the model: it is never exported, and has no occlusion,
    shadow or render pass.
- **Reference images**, one for each view (Front, Back, Left, Right, Top, Bottom), for
  modelling over. Each shows only while the view is snapped to its view, as a backdrop
  behind everything else, the board too.
  - Drop a picture into a snapped view, or choose the view under **Reference** and
    **Load…**.
  - **Opacity**.
  - **Height**, in scene units. It starts at most of the view's height.
  - **Offset**: its centre's distance from the origin, along the view's right and up.
- Pictures are kept at most 2048 pixels a side (WebP where the browser writes it, else
  PNG). They are saved in the project and its recovery copy.

The right-side **Outliner** lists every object and shares selection with the
viewport. Click a row to select it, Shift-click another to select every row between, or
Ctrl-click to add or take out one. Select one object and press **Enter** to rename it (also available by
double-clicking its row). Enter confirms; Escape or Cancel keeps the old name.
Renaming supports undo/redo. **Hide** collapses the panel to expand the viewport;
**Panels → Scene / Outliner** restores it. Branch disclosure arrows collapse or
expand children without changing visibility or hierarchy. Parenting into a
collapsed branch reveals the new parent's children.

The **eye** beside each Outliner row hides or shows that object. Hiding a parent
hides its branch; showing the parent preserves children that were hidden
individually. Hidden rows stay in the Outliner so they can be selected, renamed,
reorganized, or shown again. Hidden objects cannot be picked, snapped to,
marquee/lasso/paint-selected, or framed in the viewport, and their editing handles
are hidden too.

**Hide Selection** hides the selected branches. **Show Selection** reveals the
objects selected in the Outliner, preserving individually hidden children.
**Isolate Selection** shows only
the selected objects and their descendants, including when the selected child has
a mesh parent. **Show All** clears hiding and isolation for the whole scene.
These commands and eye toggles support undo/redo and project save/open; older
projects start with everything shown. A viewport isolation indicator provides
direct access to **Show All** while isolation is active.

Hidden is out of the scene. A hidden SDF neither adds to a form nor cuts one:
closing a cutter's eye (or its group's) turns its cut off, and showing it turns
it on again. (A project saved before this rule, when a hidden cutter still cut,
opens with its hidden cutters shown, so that it looks as it did.) Isolation is
only a way of looking: a cutter isolated out of view still cuts what is shown.
Hidden deformers keep their effect, and visible instances keep updating from a
hidden source. Visible SDF operands rebuild as complete surfaces when their union
partners are hidden. STL export writes the selected objects (a selected group or
modifier with everything beneath it, as the Group command leaves the new group
selected), or the scene when nothing is selected; hidden objects are left out. An
instance of a picked group exports every model in that group at export detail,
hidden ones too.

**Guides** (the chip under the lens chip, or View → Guides) shows or hides what
only guides the work: the frames of nulls, cutters, lattices, symmetry planes,
Fields and paths; hidden, they are not picked either. **Grid** beside it does the
same for the grid. **H** (**Form Only** in command search) hides both at once,
leaving the form alone, and brings back what it hid.

Each Scene list row starts with an icon for what the object is: a mesh, an SDF
primitive (its shape), an SDF object made from a mesh (To SDF, or the Hollower's
Bake SDF), a group or null (by what it does to the SDFs in it), a deformer, a
path, an instance; what cuts is in the cut colour.

Parenting: Shift-select objects in the viewport or Outliner, selecting the intended
parent **last**, then press **P**. The active object has a gold outline and gold
Outliner row; other selected objects are blue. **Ctrl+A** (Cmd+A on Mac) selects
visible objects from the viewport; from the Outliner it includes hidden rows too.
Removing the active object from selection makes the previous
selected object active.

Drag an Outliner row onto another object to parent it. Each drag moves the grabbed
object and its subtree, regardless of other selections. You can drop a child onto
its sibling to build chains such as A → B → C, or move an entire branch to another
parent. Dropping a child onto its **current parent** moves it up one level to
become that parent's sibling (or a scene root when the parent is a root).
The grabbed object becomes the active selection. Use P to parent multiple
selected objects together.
Children appear nested under their parent. **Shift+P**, or dropping onto
**Scene root**, unparents selected objects. Parenting preserves their current
world positions, rotations, and scale. Cyclic relationships are rejected.
Moving, rotating, or scaling a parent affects its entire subtree; selecting both
an ancestor and descendant transforms each object once. Copy/paste includes the
subtree, deletion removes it, and undo/redo restores hierarchy and selection order.

**Groups.** **G** puts the selection in a new **Group** null,
at the centre of what it holds and at the selection's own level (the scene root
when the selected objects have different parents); the group is then selected,
so moving it moves everything inside. **Alt+G** (Option+G on a Mac) ungroups:
the selected nulls go away and what they held moves up a level, unchanged.
Deleting a group, by contrast, deletes its contents too. A group is also where
cutters keep their cuts (see Grouped cutters), and a group set to Subtract cuts
with everything inside it (see Subtracting groups).


**Import STL, OBJ or 3MF** opens a local ASCII or binary `.stl`, an `.obj` or a
`.3mf` file as one new object, its shape only: colours, textures, materials and
texture coordinates are left behind. An OBJ's polygons are cut into triangles and
all its objects and groups become one mesh; a 3MF's parts are placed as its build
list places them (print supports left out) and its sizes are converted to
millimetres from its own unit, the line saying so. The filename becomes its name.
Its coordinates and size are preserved, and the camera frames it automatically. Imported objects support selection, materials, transforms,
parenting, copy/paste, renaming, deletion, and undo/redo like primitives.

**Export STL** downloads one binary `esper.stl`: exactly the selected objects,
or every scene object when nothing is selected. Select children explicitly to
include them when exporting a parent. World-space transforms are baked into the
triangles; grid, outlines, and manipulators are excluded. Multiple objects are
combined into one triangle file; overlapping objects are not boolean-unioned.
STL stores geometry only, without names, materials, hierarchy, or unit metadata.
Esper preserves numeric coordinates without unit conversion. File handling is
local to the browser; nothing is uploaded.

Outliner drags show **↓ Make child** for parenting and **← Move up a level**
when dropping onto the current parent or Scene root. The target and pointer
indicator preview the action before release; invalid drops show a blocked symbol.

With the Outliner visible, **Up/Down arrows** select the previous/next row in
displayed hierarchy order from the viewport or an Outliner row. Navigation stops
at the ends, scrolls the selected row into view, and stays synced with the viewport.
With no selection, Down starts at the first row and Up at the last. Arrow keys
keep their usual behavior in text fields and sliders.


To organize vertical order, drag onto a row's **top or bottom edge**. A **→ Insert
before/after** preview and insertion line show where the branch will go, at the
target's hierarchy level. The middle of a row keeps its parenting/lift behavior.
Drop into the empty space below the rows to move the branch to the **scene root**,
at the bottom of the root list. The subtree and world transforms stay intact;
undo/redo restores both hierarchy and vertical order. Arrow-key navigation follows
the new displayed order.


Outliner rows have full-width 44-pixel hit areas, including indentation gutters.
Grab a row anywhere and move 5 pixels to start dragging. The center targets
parenting and the top/bottom bands target insertion; a small boundary buffer
keeps the preview stable while aiming. Hold near the list's top or bottom to
scroll while dragging. Release outside the list, press Escape, or cancel the
pointer gesture to leave the hierarchy unchanged.


**Drop to floor** rests each selected object on the active workplane. If nothing
is selected, it drops branches with visible geometry. The command moves along workplane Y until the
lowest signed vertex distance is zero, from either side of the plane. Tangential
position, rotation, and scale stay unchanged. The ground grid follows the same
frame. The default/reset workplane is world **XZ (Y = 0)**;
a placed workplane can be tilted and translated anywhere. Rotated, scaled, sheared,
and imported meshes use their actual transformed vertices for contact.

Parented branches move together as rigid assemblies, using the lowest point on
their visible model surfaces. Hidden children move with the branch without
changing where visible geometry lands; helper display shapes do not affect contact.
Selecting both a parent and child drops that branch only once;
separate selected branches land independently. Hierarchy and selection are kept.
The whole action is one undo step, and clicking again when grounded is a no-op.


**Set Workplane** enters surface placement: click a model surface to put the
workplane origin at the hit point and align its positive Y axis with the outward
surface normal. A projected world-X tangent (with a world-Z fallback near its
poles) provides a stable roll. A subtle XZ grid and XYZ axes show the frame.
An amber arrow follows the hovered point and outward normal before committing.
It keeps a consistent screen size while zooming, and hides over empty space or
when leaving/canceling placement. Hovering never moves the committed workplane.
Empty clicks keep placement active; **Escape** cancels. Orbit, pan, and zoom still
work while placing, and a placement click preserves the current selection.

The workplane starts at the origin in world XZ, with Y up. Newly added primitives and STL
imports use its position and orientation; paste remains in place. W/E/R gizmos
use its axes at each object's existing pivot or the average selected pivot.
Parented branches still move together. **Reset Workplane** restores origin/XYZ
without changing scene objects. Workplane state is temporary, independent of
objects and undo/redo, and is never included in STL exports. Drop to floor uses
the same workplane origin and Y direction as creation and transforms.

Oriented axis scaling can require shear. Exact affine matrices preserve that
result without modifying shared vertex or normal buffers; ordinary transforms
continue to use position/rotation/scale. Those matrices are preserved through
undo/redo, copy/paste, floor placement, surface picking, and STL export.

## Mesh repair and reliability

**Convert to SDF** repairs an open, inconsistently wound or degenerate mesh
first (a copy; one Undo restores the original), so the default Suzanne converts
in one click. **Repair Mesh** does the same repair on its own, with a report.
Repair runs on the CPU in a background worker. It welds very small seams,
removes duplicate/invalid/zero-area faces, fixes face winding, and caps simple
planar or nearly planar boundary loops of up to 1,024 edges within a bounded
triangulation work budget. Nearly planar caps
produce an inspection warning; they approximate the opening rather than recover
the original sculpted surface. The default Suzanne can be repaired and converted.
Existing smooth normals are kept on unchanged faces; new caps use face normals.

Before filling holes, repair also matches opposite open edges separated only by
Float32 precision. This boundary-only stitch keeps every triangle and refuses
ambiguous matches, collapsed features, or conflicting edges. A tiny facet
elsewhere no longer prevents repairing an otherwise matching seam. Real
nonplanar openings still require reconstruction rather than an invented cap.
SDF split bakes close these seams before storing their source geometry, and
derived SDF modifiers retain the existing export precision cleanup.
See [the precision-seam report](docs/history/precision-seam-repair.md) for the reproduced
failure and validation.

Only a closed result replaces the selected source. Its transform, name, material,
hierarchy and deformers stay in place. The status line reports what changed.
**Undo** restores the previous mesh, and saved projects retain the first original
mesh alongside the repaired source and report. Repeated repair of a clean mesh is
a no-op and does not consume an undo step. Repair operates on the immutable source
before deformers, so it does not bake their current effect into the mesh.

If boundaries, nonmanifold edges or orientation conflicts remain, repair reports
them and preserves the source. The failure message includes why an opening was
skipped: an oversized loop, branching, nonplanarity, a crossing boundary, or the
triangulation work limit. Boundary-edge counts are not hole counts: 430 open edges
might describe one opening or several, and cannot identify the cause by themselves.
Repair does not reconstruct arbitrary missing regions,
resolve general self-intersections, remesh large scans, or guarantee printability.
Complex damage may still require a dedicated repair application. Repair is bounded
by a 200,000-triangle ceiling and a conservative 128 MiB topology estimate; complex
meshes can reach the estimate earlier. STL import has separate limits of 128 MiB
and 2,000,000 triangles, checked before parsing allocates geometry; OBJ and 3MF
files may be 256 MiB (a 3MF's model parts may unpack to 512 MiB), with the same
triangle limit. A damaged file is refused, saying what is wrong and where.

**Escape** cancels repair, import, volume conversion, a bake or a pending export rebuild.
Cancelled or outdated worker results cannot modify the scene. Import and repair
keep their last completed display while processing; blocked-worker viewers use a
visible CPU compatibility warning. File controls and modeling handles are disabled
during committed operations; camera navigation remains available.

This milestone also keeps project-generation warnings visible, avoids automatic
name collisions after opening a project, and allows a selected valid object to
export when an unrelated volume has failed. See
[the reliability report](docs/history/reliability-pass.md) for validation and remaining limits.
The [follow-up refinement report](docs/history/refinement-pass.md) covers project recovery,
Slice cancellation, aggregate volume memory checks, and leaner mirrored exports.

## CPU NanoVDB experiment

Import an STL, select it, and click **Convert to SDF** (an open one is repaired
first). The same object stays
in the Outliner with its original mesh, transform, material, hierarchy and conversion
settings. The CPU worker builds a genuine NanoVDB float level set; Three.js displays
a cached CPU-generated mesh. There is no CUDA or GPU geometry processing.

In **Inspector**, choose **Detail: Fast / Balanced / Fine / Extra fine**, **Viewport quality**,
**Export quality**, and **RAM allowance**. Balanced is the new default; Fine keeps
smaller features and takes more time. Presets rebuild from the retained original
mesh, so an existing coarse volume can gain detail without importing it again.
Balanced allows 1,024 MB; Fine allows 2,048 MB and Extra fine allows 4,096 MB. This is a
processing ceiling, not memory reserved up front. Increasing RAM alone does not
increase detail. Presets keep an already larger allowance.

**Advanced** retains exact cell sizes and surface-band width. Smaller cells keep
finer features; sizes use original local mesh units. World sampling follows the
minimum object scale, including reflections and affine parent transforms. Viewport
and export cells cannot be finer than stored source detail. New Balanced volumes
store about 96 cells across their longest side and display and export all of them
(Full detail); drag previews sample at least twice as coarsely and refine on release.
A scene too large for the RAM allowance at that detail (a small converted model
beside large primitives) is sampled 1.5 to 4 times coarser instead of refused, and
the Inspector or the export message says so. **Smooth the mesh first** (Inspector,
under Detail) rounds a coarse mesh before conversion: each triangle becomes a
curved patch through its own vertices, following smooth normals (edges over 60
degrees stay hard; large flat faces stay flat), so the surface is smooth in the
GPU display, in bakes and in exports alike. Off, the mesh is converted exactly as
modelled. Convert to SDF turns it on for a mesh that was shaded smooth (Suzanne)
and leaves it off for one that was not (an STL, a mesh decimated for flat faces).
Its meshes also shade with the source's smooth normals, and triangles of one
shell partly buried in another (Suzanne's eyeballs) are clipped before conversion.
Existing saved custom steps are preserved. **Export STL** evaluates at the export
setting, including when only a linked instance is selected. Decimation still applies.
The selected volume uses its Inspector quality settings. **View → Primitive mesh
detail** remains available for separate analytic SDF components, including in a
mixed volume/primitive scene.

Add an existing **Field** as a child, or use its existing sibling bindings. Its
transform is evaluated on a surface extracted from the source, then revoxelized
into NanoVDB. SDF **Add / Subtract / Intersect** and **Split into Two** operate afterward
in world space. Set both operands' Blend to zero for a sharp cut. For blends wider
than the stored distance band, CPU closest-surface queries recover unsaturated
signed distances from the source or deformed surface; the stored NanoVDB band and
requested Blend remain unchanged. Moving objects, Fields or Boolean operands
triggers an updated preview; superseded jobs are cancelled and the last completed
mesh stays visible.

For a reproducible example, download
[the editable Field + cut project](src/public/examples/nanovdb-field-cut.esper)
and open it with **Open project**. Its 10 × 8 × 6 source becomes a closed
**4 × 4 × 3** result after a half-scale Field and a cut at world X = 1.5.
[The closed torus STL](src/public/examples/closed-torus.stl) is a second import
specimen. On the deployed site these files are under `examples/`.

This deliberately small path supports **Field deformers only** before volume
Booleans. Other volume deformer stacks report an explanation and retain the last
completed result. Closed, consistently wound, non-self-intersecting sources are
expected; open/nonmanifold or degenerate meshes are rejected. Self-intersection
repair, adaptive meshing, robust folded deformations and full sparse Boolean
operations are not implemented. Disconnected components mesh independently.
Connected models combined with tiny SDF operands can still exceed the experiment
budget: sampling accounts for operand
size instead of silently skipping it. The last completed surface and operand
frames remain visible with an explanation.

The Rust Wasm module has a hard 2 GiB linear-memory maximum. Conversion, distance
queries, meshing and STL cleanup use the configured allowance, with remaining-memory
preflights and separate absolute work limits. These are **not a cap on the
whole browser process**, renderer, undo history or all retained scene meshes.
Workers need no shared memory or cross-origin isolation. If workers are unavailable,
a visible compatibility warning explains that CPU fallback can pause the interface.
The main-thread source-grid cache keeps the grids of each source's last two settings
and is capped at 128 MiB; worker surface/grid caches
are each capped at 16 MiB. Project files save original meshes and settings, then
regenerate NanoVDB on opening; transient volume grids and display meshes are not baked into the document.
The geometry worker keeps each converted grid in this browser (IndexedDB, at most
512 MiB and a fifth of the browser's allowance, the least recently used making
way), under the digest of its triangles, its voxel and band, and the digest of the
geometry module itself: a project opened again, or a recovery restored, reads its
grids back where they are kept and converts only the rest. A grid read back is
checked against the mesh before it is used, and anything that fails there is
converted as before. Settings → Troubleshooting → **Convert meshes again each
time** turns this off and forgets what is kept; Stats → **Converted meshes** says
how many were read back and how many converted. The display's textures for a
converted mesh are kept the same way, in the same store and room, by the worker
that builds them (under the digests of the grid and the triangles, the reach and
the limits they were built for, and the module's): read back, nothing is built,
and a record that is not whole or not what the build asking would lay out is
built afresh. Stats → **Last project opened** says what the last opening took,
step by step: the file read, checked, the scene rebuilt, the grids and the
textures (and how many of each were read back), and the first frame that drew
all of it, timed to when the GPU had finished it.

The total processing allowance can reach 4 GiB across JavaScript and WASM heaps;
each native WASM call stays capped at 2 GiB. Positive overlapping closed shells
remain solid, including repaired Suzanne's eyeballs inside its head. Oppositely
wound nested shells retain cavities. This is a sign-classification improvement,
not general self-intersection repair or reconstruction of missing surfaces.

See [the experiment report](docs/history/nanovdb-experiment.md) for the explicit CPU stages,
measured browser timings, memory definitions, validation and remaining limits, and
[the interoperability fixes](docs/history/nanovdb-interop-fixes.md) for default-blend handling
and the OpenVDB assessment.
See [volume quality and RAM](docs/volume-quality.md) for presets, measurements,
browser limits, and the remaining import/repair ceilings.

## SDF primitives

The icons labeled **SDF** add a sphere, cube, cone, cylinder, torus, or drawn polygon. They start at
the workplane, use the normal transform tools, and automatically merge with other
SDF primitives as they approach or overlap. Ordinary meshes, including Suzanne,
remain separate. The cone points along local +Y, the workplane's upward axis.
The generic mesh sphere/cube/cylinder creation buttons have been removed;
existing project objects keep working. Suzanne and the Null helper remain available.

Select one SDF to edit its local dimensions in **Inspector**. Spheres have a radius;
cubes have X/Y/Z dimensions and bevel; cones and cylinders have independent top
and bottom radii, height, bevel and sweep; tori have ring/tube radii and sweep.
The cylinder/cone sweep is centered around local +X and produces closed radial
walls; a partial torus has rounded tube ends. Bevel rounds edges within the
original outer bounds. The torus tube stays smaller than its ring radius.
All shape parameters survive undo, copy/paste, and project save/open, and work
with the existing NanoVDB Boolean pipeline. Geometry stays CPU-generated.

**Draw SDF Polygon** starts an extruded contour. Click straight-edged points on
the workplane, then click the first point or press Enter to close it. Escape
cancels an unfinished contour. In an edge-on camera view, a camera-facing drawing
plane through the workplane origin keeps placement usable. Select the resulting
object to see its points. Right-click a point to toggle Bézier handles; click or
Shift-click points/handles and drag them or use W/E/R. These edits stay in the
local contour plane. **Extrusion height** and **Bevel** are in Inspector. One simple
contour of 3–64 points is supported; holes are not added. Curved edges use eight
segments per cubic span before SDF sampling. Invalid crossings or touching edges
retain the last valid contour with a status message.

Select an SDF primitive and adjust **Blend** in Inspector (default **0.25 scene
units**). Larger values widen and soften the join, and can bridge a small gap.
The larger participating blend controls a pair; set both primitives to **0** for
a sharp union. Multi-select SDF primitives to adjust their blend together. A
slider drag is one undo step. Move two SDF spheres about 1.8 units apart and try
Blend values between 0 and 1 to see the change.

The **Add / Subtract / Intersect** buttons change a primitive's live operation:

- **Add** contributes solid volume.
- **Subtract** removes its volume from the additive SDF scene.
- **Intersect** keeps only the additive volume shared with it. Several
  intersection objects impose all their constraints; a disjoint intersection
  legitimately leaves an empty result.

Additive shapes blend first, then negatives subtract, then intersections clip.

**Grouped cutters.** A Subtract or Intersect shape with an Outliner parent cuts
only inside that parent's branch: the parent itself and everything beneath it.
Put a terrain and the box that flattens it under one locator (or parent the box
to the terrain), and a new shape added on the flattened area stays whole, because
the cutter no longer reaches outside its group. Cutters parented under another
cutter share that cutter's group, so a set of cutters can still move together.
Groups nest: an inner group's members blend and are cut first, then join the
outer group as one member. A cutter with no parent cuts every additive SDF it
meets, as before. Up to 24 groups with their own cutters can meet in one
connected shape.

**Subtracting groups (assemblies).** A null can be set to **Subtract** or
**Intersect** too: select it and use Combine in the Inspector. Everything SDF
beneath it then becomes one cutting shape, an assembly: its shapes blend into
one as they would anywhere (Blend, cutters inside it, nested groups), and the
result cuts like a grouped cutter, inside the null's own parent's branch, or
every SDF it meets when the null has no parent. The null's Blend softens that
cut. An assembly's shapes have no surface of their own; they show as guides in
its cut color, and so does the null, with a − or ∩ after its name in the
Outliner. The null itself has no volume: one with no SDFs beneath it cuts
nothing. Set it back to **Add** and it is an ordinary group again. Assemblies
nest (one inside another cuts that one's shape), save with the project, undo,
and work on converted-mesh volumes as on primitives. Only SDFs take part:
ordinary meshes inside an assembly stay as they are.

**Shells.** A null set to **Shell** (Combine in the Inspector, or **Shell
Selection** in command search, which puts the selected SDFs, or the scene's,
into a new one) hollows the SDFs beneath it: they blend into one as in any
group, and what stays is a wall of the **Wall** thickness the Inspector shows,
inside their surface, exact (the solid within that distance of it, not a
mesh). The shapes stay live: move, blend or reshape them and the wall follows.
A cutter in the group, or one at the root, opens the wall where it passes. A
smooth cut rounds the rim, the larger of its Blend and the shell shapes' the
radius, at most half the wall: a full half-round, as a thrown pot's rim. A cut
without blend (Blend 0 on the cutter and the shapes, or Line Cut's hard cut)
leaves the wall's square end, for joining pieces. A shell stays a solid of the groups
around it, saves with the project, undoes, and works on converted-mesh volumes
as on primitives (their distances are taken that deep). Its wall is a thin
feature for the mesher: meshes get finer toward it, as Detail allows, and
**Thin features may be under-resolved** says when the wall spans fewer than
four cells. Set the null back to **Add** and the shapes are solid again.
An additive SDF can also be hollowed by itself: **Wall** in its Inspector (empty:
solid) makes it a shell of itself alone, opened by a cutter parented to it or one
that reaches it. The Hollower's **Bake SDF** makes such an object of a whole form;
**Bake SDF** in command search makes the same object solid, its Wall left to you.

**Panels.** To print a large form in sections and assemble it, give it Panel
cuts: **Panel cut** in Create (or **Add Panel Cut** in command search) adds a
plane through the middle of the selected SDFs, drawn as a square with a short
tick toward its upper side; move and rotate it like any object, and add more
for more pieces (a null set to **Panel** in Combine is one too). In the
Inspector each cut has a joint: **Keys** (registration keys, half balls along
the middle of the wall, standing out of the piece below the plane into
sockets in the piece above, **Fit clearance** larger) or **Butt** (the pieces
meet flat); **Key size** and **Key spacing** set the keys, which start from
the shell's wall (0.6 of it across, 5 of it apart, 4% clearance). Keys go
where the form is deep enough for them and their sockets, and stay clear of
the other cuts. **Make Panels** cuts the selected form (or the scene's) along
every cut into its pieces, each a mesh of its own named **Panel 1**, **Panel
2** and so on, spread a little apart to show the joints; the form and its cuts
are hidden, and one Undo brings them back, still live, to change and cut
again. Run Mesh Master on each panel before printing, as for any SDF export.
Panels are cut from SDF shapes, converted meshes among them (To SDF makes an
imported mesh an SDF, and a Shell hollows it), though a form holding a
converted mesh takes Butt joints only for now: it is meshed on one lattice
across the whole form, and keys would make that lattice finer than any RAM
allowance holds. A form whose lattice bends its finished surface cannot be cut
into panels (Split into Two cuts one in two).

Operators work in world space and stay visible/selectable as faint wire guides;
the new walls retain their target's material. The larger participating Blend
also softens Boolean transitions. Use zero Blend on the participating shapes for
sharp operations. These operations affect SDF objects; ordinary meshes remain
independent. Operations, guide display, and transforms survive undo/copy/paste. Buried additive
operands also keep a faint, selectable frame when they own no exterior triangles.

**Line cut** draws a screen-space stroke across the additive SDF/NanoVDB scene.
The red preview marks the side to remove; reverse the drag to remove the other
side. While drawing, hold **Shift** to snap the line to 45-degree steps, and hold
**Space** to move the whole line (held as the drag starts, it places the start).
Release to create an editable **Line cut** negative box in the Outliner,
beneath the cut object; the target stays selected. It follows that parent's
transforms. Its frame, far larger than what it cuts, draws only while the box is
selected (select it in the Scene list to move it); its eye turns the cut off and
on. Being grouped, it cuts only that
object's branch. With solids selected, the stroke cuts only those (a selected
group stands for what it holds); with nothing selected, every visible solid it
reaches. When it reaches several, they go into a new **Group** together with the
box, as a lattice does, so the cut stays among them; a group they already share
is reused when nothing else in it is in reach.
Its face follows the stroke in perspective or orthographic views, and makes a
hard cut even when the solid has a nonzero union blend. Moving, deleting, or
undoing that box updates the cut without baking the source. Its manipulator
pivot sits on the cutting face. Editing its Blend
returns it to the ordinary soft-negative behavior. Escape cancels placement.
Ordinary Suzanne/STL meshes need **Convert to SDF** (which repairs an open mesh
first) before this tool can cut them. Like other grouped cutters, the box affects
every additive SDF it overlaps within its group. This command removes one side;
the existing **Split into Two** command below keeps both pieces as baked meshes.

**Align** opens a compact set of global X/Y/Z commands for two or more selected
objects or independent hierarchy branches. Choose Minimum, Center, or Maximum
to match the selection's outer bounds or midpoint along that axis. For Y these
are Bottom, Center, and Top. Alignment uses the displayed geometry, changes only
translation along that axis, and keeps pivots, rotation, scale, and hierarchy.
A parent and its selected children move together once. Each command is one undo
step; helper-only branches align their origins.

**Split into Two** is an explicit, undoable bake. Select the target SDFs first and
the cutter last (gold active selection), then click **Split into Two**. With only a
cutter selected, the remaining SDF scene is the target. The cutter's actual
surface divides the target into its **outside** and **inside**, rather than
using an arbitrary infinite plane. Both sides are capped surfaces. A cutter
that does not cross the target produces a message and leaves the scene alone.
The command replaces its participating sources with two ordinary mesh objects,
which can be selected and transformed independently. Undo restores the original
editable SDF definitions; redo restores the pieces. Remaining model children
follow the outside piece; baked child modifier helpers remain at scene root so
they do not apply twice. Existing mesh modifiers are included when baking; both
pieces inherit the first additive target's material.

The **Primitive mesh detail** section in **View** has **− / +** resolution
controls (Low, Medium, High, Very high), **Decimation** (0–90%), and an actual
triangle count. These are global browser preferences, independent of undo.
New sessions start at **Medium**, with twice the previous default's linear
sampling density. The four levels target 40, 56, 80, and 112 samples across the
smallest primitive dimension; large connected groups can be coarsened to stay
within each level's cell budget. Saved projects and browser preferences retain
their chosen level. Finer sampling makes curved silhouettes smoother and reduces
rounding at corners and cut rims in both the viewport and STL. For intentionally
hard operations, set **Blend** to 0 on both operands and **Bevel** to 0 on the
primitive. Sampling still approximates sharp edges; it does not create exact
CAD edges. Very high uses more CPU memory and produces more triangles.
Resolution controls distance-field sampling density. Decimation separately
collapses safe edges in the sampled triangle mesh; it does not lower the sampling
resolution. Borders, material seams, sharp creases, winding, and manifold
connectivity are protected, so the requested reduction is approximate and may
stop early. The simplifier leaves meshes above 250,000 triangles unchanged to
bound its working memory; lower resolution first if those need decimation.
A limit message reports restricted sampling or simplification.
Decimation runs on slider release. During gizmo manipulation a low-resolution
preview is used; requested quality and decimation return when the edit finishes.
These controls affect live SDFs and their exports/cuts; already baked or imported
mesh objects retain their triangles.

These are signed-distance shapes evaluated and meshed in Rust/Wasm, using a
polynomial smooth min/max operations and marching tetrahedra. Each grid cell is
split into six tetrahedra. Rust interpolates vertices at inside/outside zero
crossings, calculates distance-gradient normals, and returns actual triangles.
This is not a ray-marched image or a dual-contouring mesher. Three.js displays the sampled
surface with the existing matcaps, selection, AO, and analysis. Primitives retain
their own transforms, pivots, parameters, names, and Outliner entries. Undo,
redo, copy/paste, deletion, parenting, and workplane creation preserve those
definitions. An entirely buried primitive can still be selected in the Outliner.
No source triangles are baked into history. Surface portions use their owning
primitive's material; materials are not interpolated at a join.

STL exports mesh the selected additive SDF primitives as a complete solid,
excluding unselected additive neighbors while retaining active negative and
intersection constraints. Exporting the scene includes the full SDF result alongside
ordinary meshes. STL does not retain editable SDF parameters. Mirrored objects
export with outward winding.

This mesher bounds work at each resolution level to keep edits practical;
small details and sharp rims can show sampling artifacts. Disconnected additive shapes
use separate grids, unchanged inputs reuse cached surfaces, and sampling uses
component-relative coordinates to retain precision away from the world origin.
A shape scaled unevenly along its own axes keeps a true distance where its kind
holds the scaled shape: a sphere (an ellipsoid), a cube, a polygon, and a cone or
cylinder stretched along its axis, the last four with no bevel. Its wall (its
own, or a Shell's) is then the wall asked all over, and its blends the width
asked. Other unevenly scaled shapes (a torus, any shape with a bevel, a cone or
cylinder squashed across) and sheared ones (a turned child of a parent scaled
unevenly) preserve the implicit shape using a conservative distance estimate:
their walls and blends stretch along the longer axes, by that axis's scale over
the least.
For more than two shapes, smooth unions fold in a stable object order and are
not mathematically associative. Limits are 256 primitives per connected group
and 1,800,000 analytic sampling cells; the frontend budgets work before calling Rust.
High resolution and large simplification requests take longer to complete.
Degenerate transforms produce empty surfaces safely.

Field and lattice deformation of analytic SDF primitives evaluates **before**
Booleans. The CPU worker meshes the complete local operand, applies its existing
deformation, stores a temporary NanoVDB field, and combines it with the other
operands. A Field on one blended primitive therefore keeps a continuous join.
A lattice whose shapes stand alone (every shape blended or cut with them is
bent by the same lattices, no Field among them, and nothing else is in reach
once bent) bends the **finished** surface instead: the same surface, since a
lattice maps space one to one, bent as a mesh as fast as you drag, identical
while dragging and settled, and never torn. A neighbour coming within reach of
the bent shape switches back to bending each shape first, so the two blend.
Primitive parameters and helper bindings remain editable; deleting or detaching
the helper restores the source. View's primitive detail controls the temporary
sampling, with bounded processing memory. Sampling can lose very thin features;
folded or collapsed surfaces may still be rejected.

Curve/radial arrays and symmetry remain mesh operations after Boolean meshing;
they operate on each object's surface portion rather than adding new SDF operands.
Instances link to the source's evaluated surface portion and do not themselves
join the SDF field. Split into Two uses the same operand deformation/Boolean
order before applying the remaining mesh modifiers. Imported volumes retain
their existing Field-only deformation support. General self-intersection repair,
automatic mold splitting, and manufacturing validation remain outside this implementation.

`npm test` checks distance signs and known shape boundaries, hard and smooth
unions, closed/outward Rust meshes, finite normals, affine transforms, spatial
grouping, caching, immutable seeds, real Wasm allocation/build/free cycles,
Boolean cavity normals and empties, complementary cuts, resolution changes,
interactive preview restoration, and topology-preserving decimation.
The Wasm tests build the existing `wasm32-unknown-unknown` target from Setup.

## Editable cylinders

Select exactly one native **Cylinder** to show its numeric parameters and seven
colored dots. Blue/cyan dots change the top/bottom radii, green changes height,
orange dots change the cap bevels, gold changes sweep, and purple changes side
facets. Drag the purple dot left/right to change the discrete facet count. Hover a dot for its
name. Drag a radius outward, a bevel inward, height upward, or sweep around the
cylinder. **Escape** cancels a handle drag. Numeric fields also support keyboard
editing; Enter finishes an edit. Each field edit or completed drag is one undo
step, and copy/paste preserves the settings independently for each object.

- **Top radius / Bottom radius** are the nominal outer rims. Either may be
  zero to create a cone; both cannot be zero. Positive radii are limited to
  0.0001–100 scene units for reliable floating-point geometry.
- **Height** is 0.01–100 units along the cylinder's local Y axis, centered on its
  existing pivot. Changing a primitive parameter preserves the object's position,
  rotation, scale, material, and hierarchy. Object Scale remains a separate
  transform, and the parameter values are in local unscaled units.
- **Side facets** is an integer from 3–128, counting faces around the swept
  curved side, rather than subdivisions along the height. Use Wireframe to see
  the topology. The side uses smooth vertex normals; surface analysis reads the
  actual triangular faces.
- **Top bevel / Bottom bevel** independently trim each flat cap inward and meet
  the tapered side with a straight chamfer. Bevel widths automatically fit within
  95% of the respective radius and 45% of the height; shoulder depth also adapts
  to taper to prevent folded or overlapping faces. A zero-radius cone tip has no
  bevel. These are straight bevels, not multi-segment rounded fillets.
- **Sweep** is 1°–360°, starting at local +X and continuing toward local +Z. 180°
  makes a half cylinder; 270° leaves a Pac-Man-shaped section. Partial sweeps
  include closed radial faces, while 360° has an exact shared seam.

Rust regenerates only the edited cylinder's geometry. Existing objects and copied
primitives keep their own parameters and immutable geometry snapshots. Handles
project local parameter positions through the full world matrix, so they follow
translation, rotation, nonuniform scaling, affine shear, and parent transforms.
Navigation pauses only while dragging a dot. Handles disappear during surface
workplane placement and for mixed selections; imported STL meshes do not have
editable primitive parameters. AO, analysis, selection, floor placement, and STL
export use the regenerated surfaces; parameter dots are interface elements and
are never exported.

Rust tests check outward winding, finite unit normals, bounds, nondegenerate
faces, exact closed edges, independent bevels, cone tips, tiny sweeps, extreme
tapers, and Wasm allocation/release. Focused TypeScript tests cover parameter
limits and copied Wasm buffers; browser checks cover live edits, parameter
handles, transforms, hierarchy, copies, undo/redo, and cancellation.

## Lattice and symmetry objects

- Select a model and click **Lattice**. A fitted **3×3×3** cage appears as its
  child (its points per side can be changed in the Inspector, below). It fits the shapes themselves (SDF primitives by their own extent,
  cutters left out since they only remove material). Click a dot to select a
  control point; **Shift-click** adds or removes points. Where several points
  line up behind one another (looking along an axis), one handle with their
  count stands for all of them: it selects and moves them together. Selected
  points are blue, with the last selected point in gold.
  **W/E/R** moves, scales, or rotates the selected points with the existing gizmo
  about their averaged world-space position. Single-axis scaling remains
  independent. The scale slider also operates on the selected points. A single
  point has no size or orientation, so scaling or rotating it about itself does
  not move it. **Ctrl/Cmd+A** selects all its points while a point selection is active.
- **Points** in the Inspector set a lattice's points along X, Y and Z, 1 to 6
  each (typed values round to whole points; 0 counts as 1, more than 6 as 6).
  One point leaves that axis straight: **6 × 1 × 1** is a row of six points
  through the cage's middle that bends whatever it holds like a curve, and
  **6 × 6 × 1** a sheet. A lattice of 4 or more points along an axis uses
  quadratic B-splines (3 points are the quadratic Bézier lattice it always was,
  bending exactly as before); each point pulls hardest at its rest position, so
  the end pairs sit half a step apart, and moving every point by one transform
  moves the shape by exactly that transform. A new size keeps the bend you made:
  exactly when its points can hold it (from 1, 2 or 3 points to any number, from
  4 to 6), and as closely as they can otherwise. Every size is fitted from the
  bend last made by hand, so trying sizes (5, then 3, then 5 again) loses
  nothing until you move a point. A new size clears the point
  selection, and each change is one undo step. Projects save the size (a 3×3×3
  lattice is saved as before, so older versions open it).
- You can still drag a selected dot to move the selected points in the camera's
  view plane. **Escape** cancels an active point gesture; otherwise it clears
  point selection and returns the transform tools to the whole lattice. Reselecting
  the lattice in the outliner also returns to lattice transforms. **Q/W/E/R** and
  the scale slider then transform its influence frame independently of the model,
  about the lattice's own pivot. Fixed lattice points cannot be deleted or parented;
  exit point selection for those object operations. Point selection is retained
  through undo/redo, but creates no document edit by itself.
- With multiple models selected (additive shapes, cutters, anything),
  **Lattice** puts them in a new **Lattice group** locator together with the
  lattice, fitted to all of them. A lattice bends its siblings: everything in its
  group, including shapes added to the group later, and nothing outside it.
  A single-object lattice follows its current parent branch. Older projects'
  lattices bound to several objects keep working. Detaching a child lattice disables its deformation;
  reparenting it restores the effect. Explicit multi-object bindings are active
  only while the lattice is a child or sibling of those bound objects. A detached
  cage does not globally deform root objects or its own model children.
  Moving the cage changes its influence. A point outside the cage moves with
  the nearest point on the cage (as in Blender), so a shape crossing a moved
  cage face bends instead of tearing. Overlapping lattices evaluate in scene list order.
- Click **Symmetry** to place the selection beneath a new symmetry parent, or
  create an empty symmetry object when nothing is selected. Only its descendants
  are affected. The object's **local YZ plane** is the mirror plane: the **+X**
  half is retained and reflected onto **−X**, with crossing triangles clipped at
  the plane. Moving, rotating, or scaling the symmetry parent carries its children
  using the normal hierarchy tools. Reparenting a child out removes its symmetry.
- **Delete/Backspace on a modifier removes the effect and keeps its children**,
  promoting them to the modifier's former parent without changing transforms.
  The original source meshes and materials remain intact. Undo/redo, copying a
  model with its lattice, primitive parameters, selection, analysis, and STL
  export use the evaluated result without baking it into the source. Exporting
  a selected symmetry parent includes its model descendants, excluding helpers.

Symmetry has a fixed axis.
Lattices evaluate before symmetry; nested symmetry evaluates from inner to outer.
Symmetry does not weld vertices, fill holes, or validate manifold geometry. Lattice
point edits can fold or self-intersect a surface. These are modeling previews,
not mesh repair tools. Large imported meshes cost more to reevaluate during a
drag; unchanged frames and camera navigation reuse cached geometry.

Implementation: `src/modifier-math.ts` contains the geometry operations;
`src/modifiers.ts` caches derived buffers separately from sources;
`src/modifier-objects.ts` draws and picks helpers; `src/lattice-handles.ts` handles
point selection and dragging; `src/lattice-points.ts` maps temporary gizmo targets
to cage-local offsets; `rust/src/deform.rs` bends meshes by a lattice of any
size and refits a bend to a new size. Focused numerical and hierarchy tests are in
`scripts/modifiers.test.mjs`, `scripts/lattice-points.test.mjs` and
`scripts/lattice-size.test.mjs`. Rust remains the source of primitive geometry;
modifiers operate on those meshes and imported meshes without new dependencies.

## Selection regions and brush

Press **Q** to return to Select, then press **Q** again to cycle **Click →
Box → Lasso → Paint**. Clicking the Q button also cycles while Select is
active. The tool context row offers the same four modes directly. Drag a box
rectangle, draw a lasso, or brush across the viewport.
**Shift** adds and **Ctrl/Cmd** subtracts. **Escape** cancels an unfinished region.
Right-drag, wheel zoom, and Alt-drag remain available for navigation.

With a lattice or curve selected, regions select its control points/handles;
otherwise they select scene objects by projected bounds. Region selection sees
through surfaces; it is not an occlusion test. Paint exposes brush radius and
falloff in the tool context row. Falloff produces weighted lattice/curve point movement, rotation, and
scaling, blended from the original point positions. Object selection remains
whole-object selection. Selected lattice point intensity shows its weight.

## Bézier and circle path deformers

- **Bézier** activates a pen on the current workplane. Click to create an anchor
  with tucked linear handles; click-drag to pull out symmetric tangent handles.
  Press **Enter** or **Escape** to finish. Right-drag and zoom can navigate while
  drawing. Each added anchor/handle gesture is undoable. If the workplane is
  edge-on, the pen uses a camera-facing plane through its origin. The chosen
  drawing plane stays fixed until the pen finishes, even if you orbit.
- Select a curve in the outliner to edit its anchor squares and round tangent
  handles. Tucked handles are displayed beside the anchor with a leader so they
  remain reachable. Click/Shift-click selects components; drag or use W/E/R and
  numeric position channels. Moving an anchor carries its unselected handles.
  Escape returns to transforming the entire curve object.
- **Circle** creates an exact closed circle on the workplane. It remains
  analytic until a knot or handle is edited, then becomes an editable closed
  cubic Bézier path. Scaling the circle changes its path radius.
- When a curve/circle is a **direct child of a model**, it replaces that model's
  display with **eight copies** along the path. Copies follow the tangent with
  stable up vectors and arc-length spacing. A root/detached curve is just an
  editable path; reparenting it beneath a model reapplies duplication. Removing
  it restores the source. No source triangles or materials are baked, and STL
  export includes the evaluated copies. Copy/paste and undo preserve path data.

Copy count is editable from 1–64 in Inspector. This version does not sweep/bend the source mesh,
weld copies, or offer spacing controls. Singular/degenerate paths leave the source
unchanged. Copies retain indexed vertices and hard-normal seams. Each model's
array is bounded by 2,000,000 allocated vertices and 48,000,000 output-buffer bytes;
source indexing and other scene memory are additional working memory. Inspector
shows the output cost and safe copy count at the current detail. An excessive
array keeps the source and reports how to reduce its cost. The default eight-copy
array works at Medium primitive detail. Lattices
evaluate first, child curves next, then ancestor symmetry from inner to outer.

## Transform channels and panel layout

The Inspector's **Transform** section displays world pivot position, XYZ rotation
in degrees, and scale. Type into individual fields, or click Position/Rotation/Scale to select
all three channels. Shift/Ctrl-click channel labels to select any combination,
then enter one value under **Set selected channels** and click **Apply**. This
batch-entry form appears after channel labels are selected. The
value replaces every chosen channel on every selected object. For example,
select Position, enter 0, and Apply to zero all three position channels in one
undo step. Mixed values are shown as Mixed. Null scale still changes display size.
Component position fields edit selected lattice/curve/contour points in world space.

**Scrubbing:** hold the middle mouse button on a channel's field (or its X/Y/Z
button) and drag left or right; the cursor turns into a left-right arrow and the
value follows, 0.01 units of position, half a degree of rotation or 0.005 of scale
per pixel. Hold **Alt** for twenty times finer control, **Ctrl** to keep to whole
steps (1 unit, 15°, 0.1 of scale), and **Shift** as you press to scrub a copy of
the selection, as Shift+drag on a handle does. Each scrub is one undo step;
**Escape** before letting go puts the values back, and a press that never moves
leaves nothing behind (no copy, no undo step).

**Size** is an object's own size along its own axes, in scene units: its extent
(an SDF shape's own bounds, a mesh's or converted mesh's source geometry, a
lattice's cage, a Field's sphere of influence) times its scale. Turning the
object never changes it. Typing a size sets the scale that gives it (a mirrored
axis stays mirrored); it takes units and arithmetic like any length, and scrubs
in units (whole units with Ctrl). **Proportional**, in the Size row's heading,
makes one Scale or Size axis change all three in proportion; it is remembered in
this browser. A null, a path and the mirror and array helpers have no size of
their own (a null's Scale is its display size), so their Size fields stay empty.

Drag the **Scene / Outliner**, **Inspector**, or **Settings** heading to arrange
the workspace. Drop over another panel's upper/lower middle to stack, or over
its left/right edge for side-by-side columns; dropping into the open workspace
floats the panel. A preview shows the destination. **Panels** reopens hidden
panels and offers **Reset Workspace**. Layout and visibility are saved in this
browser, independently of scene undo. Older Channels/Options layouts migrate to
the combined Inspector; floating Settings starts closed when the app opens.

The context row's transform-space selector offers **World**, **Object** (active object's
axes), and the existing **Workplane** axes. Group transforms retain their shared
pivot. Two-axis scale handles apply one factor equally across both chosen axes,
leaving the third unchanged.

During X/Y/Z ring rotation, a projected tick dial provides **1°** increments
inside the ring, **15°** increments in the outer band, and fractional movement
farther away. Its label shows the active increment; the measured bands follow
the actual rotation plane, including oblique camera views.

## Inspector, radial objects, snapping, and pivots

The scene starts with **Suzanne**. Select an object to see its applicable modeling
parameters in **Inspector**. Cylinder viewport handles remain available. Radial
count/radius and curve copy count share this same Inspector. Paint brush radius
and falloff instead appear beside the active Select tool. The Inspector combines
the former Channels and Options windows and can be hidden, floated, or docked
beside the Outliner.

**Radial** creates a parent for the current selection, like Symmetry, or an empty
parent with no selection. Its descendants repeat around its **local Y axis** in
the XZ plane. Defaults are **8 copies** and **radius 2**. Radius adds an offset
along local +X before each rotation; radius zero rotates the child's existing
offset around the parent pivot. Children keep their relative arrangement. The
result is derived geometry: detaching or deleting the radial parent restores the
source. Nested symmetry/radial effects evaluate from inner to outer. Arrays use
the same indexed-vertex and output-memory limits as curve arrays. Circle deformers
remain available as a separate workflow.

The snap toggles in the Move tool's context row affect **Move gizmo drags**
(including its free/plane handles):

- **Grid:** round the pivot in the active workplane's XYZ frame to the configured
  grid spacing (half-unit cells by default).
- **Point:** snap to the nearest projected model vertex within 12 CSS pixels;
  the frontmost candidate wins equal-distance ties.
- **Surface:** follow the nearest model surface under the pointer. The moving
  object's branch is excluded. Snapping places the pivot on the hit point, not
  the object's lowest bound, and does not perform collision/contact simulation.
- **Align normal:** with Surface enabled, align the object's pivot +Y to the
  world-space surface normal, retaining a stable tangent direction while dragging.
  Placement keeps its final orientation after release. Point components have no
  orientation, so they only snap position. Point takes priority over Surface,
  followed by Grid when no closer target applies.

Select one object and click **Edit pivot**. W moves its pivot, R rotates its axes,
and numeric position/rotation fields edit the same frame. Its mesh, stored
transform, children, and deformer shapes stay still. Scaling is disabled because
a pivot frame has no size. Click **Finish pivot** or press **Escape** to return to
object transforms; Escape during a pivot gesture cancels that gesture first.
Object-space axes then follow the edited pivot orientation. **Center pivot**
places it at the center of the object's displayed geometry bounds and restores
the object's axis orientation, without moving geometry. Undo/redo and copy/paste
preserve pivot data. Grid/point/surface snapping works while editing a pivot;
the owner's own vertices and surfaces are included as targets in this mode.

Pivot data is a local offset and quaternion stored independently from immutable
geometry. Singular zero-scale transforms have no inverse for pivot editing;
restore a nonzero scale before editing that frame.

## Environment settings

The **Settings** button opens global modeling preferences in a floating panel,
independent of scene undo. It starts closed, opens without resizing the viewport,
and can optionally be docked by dragging its heading. Values and window placement
persist in this browser. **Reset settings** restores the defaults; it does not
replace scene objects.

- **Grid size and spacing** update the active workplane grid, optional reference
  grids, and grid snapping together. Intersections remain exact spacing multiples
  even when the requested extent is not a multiple of a cell. Grid density is
  limited to 2,000 cells across to avoid excessive helper geometry.
- **Scene units** label existing coordinates as unitless, mm, cm, m, or inches.
  Changing the label does not resize meshes. STL remains a unitless format.
- **Camera near/far** apply to both perspective and orthographic cameras. Far
  must exceed near; increase far for large imports. Raising near when practical
  improves depth precision. Settings persist when changing projection or resetting
  the view, and navigation distance limits follow the clipping range.
- **Undo steps** defaults to 100, with a range of 0–1,000. Lowering the limit
  discards older history; zero disables undo. Increasing it cannot recover
  discarded edits. Settings changes themselves do not consume modeling history.

The settings state is isolated in `settings.ts`/`settings-math.ts`, ready for
future theme/color preferences without coupling them to mesh evaluation.

## Linked instances

**Instance** creates a linked model beneath the selected model (including an
existing instance), initially overlapping it. Select the original again before
adding more sibling copies beneath it. Move each instance independently with the
normal tools. Without a model parent, an instance links to the **first eligible
model sibling in outliner order**. Modifier helpers and nulls are not sources.
Parenting or reordering changes the link; Inspector displays the current source.

Instances follow the source's **evaluated local geometry, matcap, and wireframe**:
primitive edits, lattice/field deformation, and arrays propagate without baking.
Their own position, rotation, scale, and pivot are independent. Normal hierarchy
transforms still carry descendants. Material/wireframe edits made while an
instance is selected forward to the linked source. Edit the source for primitive
parameters; instance-specific modifiers can be added through its own hierarchy.

Chains of instances are allowed. Cycles or missing sources produce an empty
instance with an explanatory Inspector message, and recover when the hierarchy is
fixed. Shared modifiers are inherited once rather than evaluated twice. Instances
share immutable geometry buffers; derived buffers belong only to the object that
created them. Undo, copy/paste, selection, analysis, and STL export use the linked
result. Deleting an original with child instances follows normal branch deletion;
sibling instances remain and resolve their first available sibling again.

## Transform fields

Select a model and click **Field**. A spherical influence helper is created as its
child. Multiple selected branches receive a sibling field bound to those branches,
as with the lattice. A detached field has no effect until placed in a valid child
or sibling relationship. New cages fit the source definition rather than being
pulled toward the independent placements of its linked copies.

In **Inspector**, set **Radius**, **Strength (0–1)**, and deformation **Translate,
Rotate (XYZ degrees), and Scale**. The initial transform is identity. For example,
set Translate Y to 0.5 for a soft upward displacement. **W/E/R** moves, rotates,
or scales the influence sphere independently; it does not change those deformation
values. Nonuniform sphere scaling creates an ellipsoidal influence region.

Influence is 100% at the center, 50% at half-radius, and zero at the boundary.
A quintic falloff has zero slope/curvature at the center and outer edge. The
field blends each source vertex toward its transformed position about the field
origin. Outside vertices are unchanged; analytic Jacobian normals preserve smooth
shading and existing hard edges. Moving the region or adjusting its options
reevaluates from immutable sources. Detaching/deleting the field or restoring an
identity transform removes the effect. Undo/redo and copies preserve its values.

This is a mesh deformer, so smoothness depends on available vertices; no automatic
subdivision, collision checks, or topology repair is performed. Large transforms
can fold or collapse a surface. Fields and lattices evaluate in scene order before
curve arrays and ancestor symmetry/radial effects; instances inherit the source
result and apply only modifiers unique to their own hierarchy.

## Null locators

The **Add Null** icon creates a non-surface transform with a three-axis plus.
It uses the existing workplane pose, outliner, rename, Shift-selection, parenting,
copy/paste, Delete, undo/redo, and F framing. Translation and rotation carry its
hierarchy normally. Scaling a selected null changes only its local display arm lengths;
its transform scale remains `(1, 1, 1)`. Descendants keep their world transforms
unless also selected for scaling, or included through a separately selected
model ancestor. Display size is preserved through history and copy/paste. Set
to Subtract or Intersect in Combine, a null makes the SDFs beneath it cut as
one shape (see Subtracting groups); its plus then takes its cut color. Set to
Shell, it hollows them to its wall (see Shells).

Null strokes render above models and take pick priority where visible. The
seven-pixel pick tolerance stays usable while zooming. With only nulls selected,
material and wireframe controls are disabled; the Scale slider is labeled
**Null size**. Nulls have no exportable triangles, do not contribute to AO or
surface analysis, and are ignored by workplane surface placement. A null-only
STL export reports that there are no mesh surfaces. Drop to floor snaps a lone
null's origin; a branch with model descendants uses the models' contact points
and moves the whole branch together.

## Draft and overhang analysis

**Draft Analysis** analyzes all model surfaces in the viewport. It starts disabled
and defaults to world **+Z**, independently of the Y-up ground workplane. Choose
world +X/+Y/+Z or enter a custom XYZ vector; **Reverse** negates that direction.
The vector is normalized and remains fixed in world space while orbiting,
transforming objects, or changing workplanes. Zero/invalid custom input retains
the last valid direction with a visible message. Each mode remembers its own
angle reference, adjustable from 0° to 90°.

For a unit outward geometric normal **n** and unit analysis direction **d**:

- **Mold Draft:** signed angle `asin(n · d)`, from −90° to +90°. A wall parallel
  to pull is 0°; a face toward pull is +90°; an opposing face is −90°. Teal marks
  angles above the minimum reference, coral below its negative, and amber the
  inclusive near-zero band between them. The initial **3°** is an adjustable
  starting reference, not a release guarantee. A small dot-product tolerance
  prevents float noise at exact boundaries from creating warnings.
- **Print Overhang:** for downward faces (`n · d < 0`), the surface angle from
  vertical is `asin(−n · d)`: **0° at a vertical wall, 90° at a horizontal
  underside**. This is a surface angle, rather than the angle of its normal
  from vertical. Upward faces and vertical walls stay neutral. Downward faces
  through the critical reference are amber; larger angles are coral, darkening
  toward a horizontal underside. The initial **45°** is a visual reference,
  not a universal ceramic printing limit.

One shared `ShaderMaterial` derives each triangle's world normal from world
position derivatives. Three.js's front-face convention corrects reflected
transforms; rotations, nonuniform scales, shear, and parent transforms are
included by the world matrix. Bump maps, normal maps, and interpolated smoothing
normals do not affect results. Zero-area triangles normally rasterize nothing;
invalid derivative normals use the neutral color. Threshold, mode, and direction
changes update uniforms without recreating materials or recompiling shaders.

SDF shapes drawn on the GPU (unless Settings → Troubleshooting draws them as
meshes) are colored per pixel instead: the same rules and colors, from
each pixel's surface normal as the shapes' fields give it (a converted mesh's
from its distance grid). Zone borders
then follow the true surface as smooth curves at any resolution, antialiased
over a pixel, still and while dragging, instead of following the mesh's
triangles; the hint reads **SDF shapes per pixel**. Meshes, and shapes the display
cannot draw (groups of more than 16 shapes, or more deformers than it takes), keep the
triangle analysis. The exported STL is the mesh, which follows the true surface
closely but not exactly: to check what will be printed or cast, open Mesh Master,
which shows that mesh and runs the 3D print check on it.

The analysis material is assigned only for the synchronous render call, then
original material references are restored in `finally`. Geometry, stored
materials, and history remain unchanged. Models display solid during analysis;
saved wireframe returns when it is disabled. Selection contours, gizmos, and
workplane helpers retain their usual materials. AO is paused during analysis to
keep the legend colors readable; its settings resume afterward. Material edits
made while analyzing still apply to the object's saved shading.

This is **surface-orientation visualization**, not manufacturing validation.
Colors cannot guarantee mold release or successful printing. Analysis depends
on mesh resolution and consistent triangle winding; open or incorrectly wound
imports can give misleading outward directions. It does not inspect occlusion,
trapped forms, global undercuts, mold splits, collisions, supports, slicing,
material rheology, shrinkage, or tool paths. No geometry is modified. The renderer
accepts ordinary meshes independently of the modeling engine, including
SDF-generated meshes.

`npm test` includes numerical checks for horizontal/vertical faces, known slopes,
boundaries and reversal, sphere normals and tapered-cylinder facets, real
parent transforms, nonuniform scale, reflection, affine shear, camera
independence, degenerate input, shared shader reuse, and material restoration
even if rendering fails.

## Licence

Esper's source code is licensed under the [Apache License 2.0](LICENSE). Its
documentation, notes and images are licensed under
[Creative Commons Attribution 4.0](LICENSE-docs). Both are © 2026 Biraz Dev;
see [NOTICE](NOTICE). Bundled third-party components keep their own licences,
listed in `src/public/licenses/` and `src/assets/README.md`.

The story of how Esper was built, including what was tried and set aside, is in
[docs/history/THE-SOJOURN.md](docs/history/THE-SOJOURN.md).
