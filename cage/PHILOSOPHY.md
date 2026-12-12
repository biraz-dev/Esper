# The cage tool: design philosophy and development history

The cage tool in this folder is the SDF counterpart of T-Splines and subdivision modelling: an editable control cage that an artist pushes and pulls, over a signed distance field that resolves the form. It was built as a standalone lab (then called the Esper cage, `sojourn-cage`) and is to be brought into Esper as a primitive object. Read this before changing it or integrating it: it records how the tool should *feel*, which decisions were deliberate, and why.

Two parts, both written during development and kept nearly as written (the project's earlier name is updated to Esper): the four principles, set out when the vision came into focus, and the handover that followed.

## Part 1. The four principles

**You're creating an implicit subdivision solid modeler.**

The T-Splines analogy is particularly apt. You're trying to give artists the intuitive control of subdivision modeling while letting an entirely different mathematical representation resolve the resulting surface.

You're borrowing some very specific qualities from each modeling paradigm.

| Inspiration | What Esper inherits |
|---|---|
| SketchUp | Immediate, direct manipulation |
| FormZ | Intelligent solid operations and topology |
| Cinema 4D | Fluid, approachable interaction |
| Modo | Component-level modeling precision |
| T-Splines | Editable, continuously smooth forms |
| ZBrush | Sculptural freedom |
| SDF modeling | Organic fusion and implicit solids |

What I find particularly interesting is the separation between **control topology and surface topology**.

Two tentacles can intersect and become a continuous solid while retaining their independent controls. An artist can subsequently pull them apart, reshape them, or explicitly weld their lattices together.

That's a tremendously powerful modeling relationship.

### The design philosophy I'd carry forward

- **The cage expresses artistic intent.**
- **The SDF resolves the physical form.**
- **The mesher resolves the deliverable geometry.**
- **Topology becomes an artistic concern only when the artist wants it to be.**

And this is exactly why removing the drag limits was such an important discovery. We were inadvertently importing some of the traditional polygon modeler's constraints into a system that has the opportunity to escape them.

I'd keep this concept remarkably focused. A small collection of exceptionally intelligent modeling operations, with very little technical housekeeping required from the artist.

Ultimately, if an artist creates a beautiful, complex, manufacturable shape using an absolutely atrocious-looking control cage, **Esper should consider that a success.**

## Part 2. The handover: development history and design philosophy

The cage tool was developed with ChatGPT Codex before it was handed over to Claude. This was the handover.

Please familiarize yourself with the existing implementation before making architectural decisions. There has been considerable experimentation, refinement, testing and artistic feedback throughout its development.

### 1. The original vision

Esper is an attempt to create the **SDF equivalent of T-Splines and subdivision surface modeling**.

The original idea was to take the intuitive manipulation of subdivision surfaces and replace the underlying polygonal representation with a signed distance field driven by an editable volumetric control lattice.

An artist should be able to push and pull vertices, edges and faces, extrude regions, insert loops, crease edges and explore complex organic forms while retaining the fluidity, blending and volumetric characteristics of an SDF.

The resulting object should remain editable throughout the creative process.

Think of it as a combination of the best qualities of these applications.

| Application | Philosophy to inherit |
|---|---|
| SketchUp | Immediacy, simplicity and direct manipulation |
| FormZ | Intelligent geometric operations and CAD-like interpretation of intent |
| Cinema 4D | Playfulness, accessibility and creative exploration |
| Modo | Elegant component modeling and contextual tools |
| XSI | Exceptional modeling workflow and interaction design |
| Blender | Mature subdivision modeling and selection conventions |
| T-Splines | Freedom to develop complex smooth forms through a manageable control structure |
| Modern SDF modelers | Fluid blending, volumetric continuity and freedom from traditional surface constraints |

The ultimate ambition is an exceptionally nimble, playful modeling environment for exploring form.

### 2. Core architecture

The application has been developed primarily in **Rust**, compiled to WebAssembly, with a JavaScript-based interactive editor.

The implementation includes:

- An editable hexahedral volumetric control cage.
- Quad-based exterior topology.
- Subdivision-inspired surface evaluation.
- Signed distance field generation.
- Smooth self-intersection and contact blending.
- Adaptive field resolution.
- Interactive viewport rendering.
- Mesh extraction and export.
- Editable project serialization.
- SIMD-accelerated and portable WebAssembly kernels.

The application runs locally and offline, with an installed desktop launcher.

The generated `index.html` contains the assembled application. Make changes to the actual source files and rebuild using `python3 build.py`.

Consult the existing `README.md`, source files and regression tests for implementation details.

### 3. Development history

#### Phase 1 — Establishing the modeling paradigm

We began with a simple box-like volumetric cage and explored the possibility of manipulating an SDF through conventional subdivision modeling operations.

The early surface had an undesirable boxiness. Considerable work went into achieving a smoother, more classical Catmull-Clark-inspired appearance.

We introduced an on-surface cage display mode so that the editable components could visually conform to the evaluated surface.

The relationship between the control structure and the visible form became a fundamental design concern.

#### Phase 2 — Topology and structural modeling

We developed increasingly sophisticated structural editing operations, including:

- Vertex, edge and face selection.
- Multiple-component selection.
- Loop and ring selection.
- Loop cutting and sliding.
- Face extrusion.
- Connected multi-face region extrusion.
- Surface inset.
- Weighted creasing.
- Stroke-based extrusion.
- Symmetry and pinned controls.

We deliberately limited certain conventional polygon operations to preserve the integrity of the volumetric representation.

Arbitrary face deletion and unrestricted face splitting were outside the original design.

#### Phase 3 — Intelligent geometric operations

This was a particularly important philosophical turning point.

I wanted Esper to understand geometric intent in the manner of older CAD-oriented modeling applications such as FormZ.

For example:

- Extruding toward another surface should allow a meaningful connection.
- Closing a physical gap should also close the underlying lattice wherever supported.
- Extruding inward through a model should permit a through-cut.
- Bridging opposite faces should permit the creation of a tunnel.
- Self-intersecting forms should blend naturally.
- Unnecessary internal surfaces should be eliminated when a structural connection is completed.

We implemented and refined Bridge, automatic bridging, contact detection, welding, pockets, tunnels and related topology operations.

Bridge supports two compatible selected face islands with matching face counts. Its restrictions are intentional and should produce understandable feedback when a selection is unsuitable.

Automatic bridging also supports proximity-based interaction and modifier-assisted activation.

These systems are complex and deserve continued attention, particularly around unusual contact configurations and internal geometry.

#### Phase 4 — Proportional deformation

We developed two distinct proportional modeling modes.

**Surface** propagates influence along the connected surface.

**Volume** propagates influence through three-dimensional space, potentially affecting nearby parts of the form across gaps.

A surface-wide heat map communicates influence through red, yellow and the underlying material.

We subsequently introduced Preserve Volume to reduce the collapsing and pinching associated with proportional transformations, particularly rotation.

Additional refinements included:

- Artist-defined bend pivots.
- More natural rotational deformation.
- Improved preservation of cross sections.
- Interactive falloff adjustment.
- Direct manipulation and gizmo-based transforms.
- W, E and R transform shortcuts.
- Better feedback during deformation.

The quality of the deformation is more important to me than mathematical purity. It should feel like manipulating a responsive, cohesive physical material.

#### Phase 5 — The deformation limit experiment

**This is an extremely important design decision.**

Early versions included elaborate deformation safeguards intended to prevent inverted cells, folded geometry and problematic configurations.

Although technically useful, these safeguards frequently interrupted the creative process. Small insets could behave like anchors. Artists could encounter unexpected resistance while attempting perfectly reasonable-looking edits.

We experimented with disabling the drag limits.

The result was dramatically better from an artistic perspective.

I actively want the freedom to bring control points extremely close together, create sharp pinches, cross control points and experiment with unconventional deformation.

The SDF, smoothing tools and eventual meshing process provide opportunities to resolve problematic areas.

**Drag limits should remain disabled by default.**

The implementation has been retained as an optional feature and marked as a candidate for eventual removal during a future cleanup.

Please do not casually reintroduce restrictive deformation safeguards. Structural operations still require appropriate validation, but ordinary artistic manipulation should remain permissive.

#### Phase 6 — Sculptural interaction

We introduced sculptural tools to complement structural cage modeling.

These include:

- Relax brush.
- Inflate brush.
- Adjustable brush radius and strength.
- Surface-aligned brush cursor.
- Interactive brush sizing.
- Global Relax and Inflate application.

An earlier selection-based Relax operation was deliberately removed. I preferred the immediacy and simplicity of brush-based interaction.

Brush performance, predictable application and visual correspondence between the cursor and the affected area are particularly important.

#### Phase 7 — Topology independence and direct surface manipulation

More recently, we began addressing the remaining friction between traditional cage modeling and SDF-based form exploration.

Three major development directions emerged.

##### Topology independence

Structural edits should preserve existing sculptural detail and unaffected portions of the model as faithfully as possible.

An existing fold or unusual deformation in one location should have minimal impact on unrelated operations elsewhere.

This remains an evolving area of development. The current implementation makes substantial progress toward this goal, although complete independence has yet to be achieved.

##### Direct Surface Grab

Artists can grab the visible shaded surface directly, including when the cage is hidden.

Holding **D** temporarily activates Grab.

This allows an artist to move seamlessly between structural editing, sculptural manipulation and direct surface deformation.

The implementation includes:

- Surface and Volume influence.
- Adjustable radius.
- Material-point tracking.
- Pin and symmetry awareness.
- Branch selection at blended intersections.
- Temporary tool switching.
- Restoration of the previous brush or component tool.
- Undo and cancellation support.

At fused intersections, the artist can identify and switch between underlying branches using Tab.

This is one of the most important features for the future identity of Esper.

##### Adaptive SDF resolution

Thin features and fine details previously risked disappearing during interactive edits.

Adaptive resolution was introduced to better retain these features throughout manipulation.

The implementation includes mesh inspection, thin-detail visualization, wireframe inspection and mesh export.

Maintaining visual continuity between an active edit, its settled surface and its exported result is a high priority.

### 4. Most recent optimization work

The final development pass concentrated on responsiveness, performance and stability.

Improvements included:

- Localized surface influence calculations.
- Reduced redundant path calculations.
- Faster field evaluation.
- More efficient lighting updates.
- SIMD contact-search optimization.
- Coalesced high-frequency pen hover events.
- Faster mesh preview rendering.
- Reuse of existing preview geometry during GLB serialization.
- More reliable tool transitions, radius handling and cancellation.

Measured results on the development workstation included the following.

| Operation | Before | After |
|---|---:|---:|
| Surface Grab preparation on 64 cells | 5.27 ms | 1.11 ms |
| Needle field preparation | 29.78 ms | 23.34 ms |
| Crossing field preparation | 52.64 ms | 46.28 ms |
| Fine mesh preview frame | 11.67 ms | 4.44 ms |
| GLB encoding from an open preview | 41.24 ms | 2.09 ms |

The last verified build passed 183 Rust tests and 128 regression runs across standard and portable configurations.

Additional comparisons confirmed 240 pixel-identical mesh preview frames and 12 byte-identical GLB exports against the preceding build.

These measurements are historical reference points. Re-establish the baseline against the current source before further optimization.

Complex blended intersections remain a significant performance opportunity.

### 5. My personal design preferences

I am approaching this project as an artist and designer.

I value:

- Immediacy.
- Playfulness.
- Fluidity.
- Predictability.
- Beautiful surface quality.
- Minimal interface friction.
- Intelligent interpretation of geometric intent.
- Freedom to experiment.
- Exceptionally responsive interaction.
- Non-destructive exploration wherever practical.

I dislike:

- Excessive technical controls.
- Unnecessary confirmation dialogs.
- Unexpected restrictions.
- Arbitrary deformation limits.
- Operations that disturb unrelated geometry.
- Tools that require excessive preparation.
- Inconsistent shortcuts and interaction conventions.
- Visible popping between interactive and settled surfaces.
- Software that makes the artist think about the underlying implementation constantly.

I want an artist to be able to sit down, start with a simple nugget of material and discover a beautiful, surprising and sophisticated shape through experimentation.

### 6. Engineering expectations

This project has undergone extensive iterative development and regression testing.

Please preserve the existing functionality while improving it.

Before making significant changes:

1. Review the architecture and existing implementation.
2. Understand the modeling intent behind the feature.
3. Establish a working baseline.
4. Identify the relevant regression tests.
5. Make targeted improvements.
6. Test the actual application interactively in a browser.
7. Check performance and visual quality.
8. Verify undo, redo, cancellation and project persistence.
9. Rebuild the installed application when the changes are verified.

Continue using Rust for computationally intensive geometry, deformation, field evaluation and meshing.

Maintain compatibility with existing `.esper` projects wherever possible.

Use visual inspection alongside numerical testing. A technically correct operation can still feel terrible to an artist.

Avoid wholesale architectural rewrites without a compelling, demonstrated reason.

### 7. The long-term ambition

Esper should eventually become a distinctive modeling environment that combines the structural precision of subdivision modeling, the geometric intelligence of CAD, the immediacy of sculpting and the fluidity of signed distance fields.

Its central innovation is the relationship between an editable structural representation and a continuously evaluated implicit surface.

The ultimate goal is to make sophisticated organic and hard-surface form exploration feel almost effortless.

**Every development decision should be evaluated against one fundamental question.**

> Does this make it easier, faster, more intuitive and more enjoyable for an artist to discover and refine a shape?

Please carry this philosophy forward throughout the development of Esper.
