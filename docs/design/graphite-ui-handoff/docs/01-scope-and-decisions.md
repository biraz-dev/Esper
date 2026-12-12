# Scope and approved decisions

This document consolidates the latest instructions. It supersedes old mockup details and the broader review backlog where they conflict.

## Product intent

Esper should feel like a tool an artist can learn through their hands. Give the viewport room; keep ordinary controls close when needed; make the target and consequence of each operation legible. Borrow XSI's clear organization, Modo's restrained tool surfaces and ZBrush's immediacy without reproducing their entire interfaces.

## Decisions to preserve

| Area | Decision |
|---|---|
| Color | Graphite neutrals; one warm red-orange amber accent `#F0783E`; no lavender or blue UI-state theme |
| Scene color | Materials, images and explicitly enabled diagnostic visualizations keep their meaningful colors; monochrome UI does not imply monochrome artwork |
| Gnomon | Actual orientation gnomon at the **top-right of the viewport**; latest instruction overrides earlier top-left references |
| Top menu | File · View · Tools · Palettes · Settings · Help |
| Shelf | One compact centered row; Select/Move/Scale/Rotate, Boolean roles, Frame and Isolate defaults |
| Bottom dock | Centered icon collection for primitives, current deformers and common tools; stable positions and symmetric growth |
| Default side panels | Outliner left; Channels then Inspector on right; no duplicate simultaneous channel controllers required |
| Hidden docks | Small chevron on the corresponding edge inside a comfortable hit target |
| Focus | Same commands and scene; temporary chrome arrangement with exact restoration |
| Pure viewport | All optional chrome may hide; keyboard/marking access and tested recovery remain functional |
| Cursor palettes | Commands and live controls beside the cursor; customizable; stable order; optional pin/dock |
| Palette editor | Keep the approved compact composition/library/preview approach; do not invent a new full-screen dashboard |
| Typography | System sans, 12px body, 11px secondary at default scale, tabular numbers; reduce padding rather than legibility |
| Input | Preserve current hotkeys, marking-menu geometry, numeric expressions, units and scrubbing conventions |

## Included UI work

Icon integration, tokenized styling, consistent density and states, menu organization, shelf/dock placement, panel visibility and migration, Focus/Pure recovery, cursor palettes and their editor, existing-tool feedback, small interaction-contract fixes, document naming/New/Save As where absent, and an initial useful Help entry point.

`contracts/ui-actions.json` distinguishes new UI work from existing commands. `contracts/command-routing.json` covers all audited command/keyboard entries. Context mappings are not command IDs. Reconcile any new command added after the baseline.

## Explicitly excluded

- Refined multi-deformer, behavior-specific line gizmo, hidden lattice automation, Bend/Twist/Taper pilot, inflate, curve deformation or related new geometry.
- SDF-native repeats, changed modifier ordering, mesh/volume architecture, renderer or engine optimization.
- A comprehensive Prepare workspace, new export formats or a general fabrication redesign.
- A node editor, animation system, UV tools, sculpting brushes or asset marketplace.
- A new component framework or dependency migration merely to restyle the application.

Existing Lattice, Field, curves, arrays and fabrication tools stay available through their current handlers. Existing Bézier/Circle path repetition must not be relabelled as deform-along-curve.

## Keep exploration safe

Use a bounded UI pass, then a stable studio trial. Display correctness and predictable input take priority over extra surface decoration. Preserve user-created configuration and model files. Avoid simultaneous engine rewrites and broad UI changes in the same patch.
