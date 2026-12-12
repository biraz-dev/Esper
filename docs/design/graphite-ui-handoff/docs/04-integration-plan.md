# Implementation sequence

Work on the current branch deliberately; do not apply a stale whole-file replacement. Keep geometry and UI commits separate. a pull request merged during preparation; final main is an earlier commit. It touches `src/main.ts`, `src/options.ts` and the volume pipeline. Preserve the merged diagnostics and engine changes. Coordinate small UI hooks there; leave its kernel/worker code alone.

## 1. Install the visual foundation

Copy the icon renderer and compatibility adapter into the existing icon module locations. The adapter preserves current exports (`ICONS`, `iconNameFor`, `initialsIcon`, `iconMarkup`), 63 legacy glyph aliases and existing wrapper scaling. Keep custom category initials. Deduplicate the category icon picker by canonical icon name while preserving the saved alias option.

Import canonical theme tokens and opt-in compact controls after relevant existing styles. Apply the theme to overlay/dialog portals as well as the app root. Map existing channel, Inspector, Outliner and toolbar selectors to those tokens. Preserve functional boundaries; no blanket universal padding reset.

Use 16px optical glyphs in menus/rows, 20px in the shelf, 24px in the dock. Inline SVG or sprites inherit color; external `<img>` SVGs do not inherit `currentColor`. Button supplies accessible name; decorative SVG is hidden from accessibility tree.

**Done:** no missing current command mappings; existing key/menu config still works; readable focus/active/disabled states; no clipping at target scales. No UI command behavior changed in this increment.

## 2. Settle the small behavior contracts

| Finding at audited main | Change | Regression |
|---|---|---|
| Context Cancel calls Curve `finishDrawing()`, Polygon has true cancel | Define Finish versus Cancel for a drawing session. Cancel restores pre-tool state; or honestly label an intentionally committing exit End Drawing | Add anchors → Cancel removes draft, no unrelated object loss; Finish retains; Undo is coherent |
| Exit isolation proxies Show All, clearing deliberate hides | Separate Exit Isolate from Show All; preserve pre-isolation visibility | Hide B → isolate A → exit → B remains hidden; Show All deliberately reveals B |
| Marking pick origin follows a clamped visual center | Keep gesture origin at invocation; fit display separately; click targets match visible buttons | Same flick at center and all edges/corners invokes same sector; click/keyboard still work |
| Add SDF reframes all objects | Preserve ordinary working camera; keep deliberate startup/import framing and explicit Frame | Add visible primitive leaves camera target/orientation unchanged; offscreen creation has a find/frame path |

Curve cancellation and isolation changes need updated specifications/tests, not merely CSS. The edge issue is a source-level risk requiring live verification; do not report it as an already reproduced runtime failure. Do not broaden this pass into an evaluator rewrite.

## 3. Reorganize access and workspace

Build six top menus from the existing command set plus explicitly implemented UI actions. Labels remain in menus; nested grouping is for discovery. Keep ordinary paths at two levels where possible; no additional nesting to save a few pixels. `command-routing.json` is exhaustive for the audited registry/keyboard inventory; `context-actions.csv` covers controls attached to their existing surfaces.

The finished File menu contains New/Open/Save/Save As, recovery, Import and Export. In this increment, expose the existing functional commands. Complete missing New/Save As document behavior in increment 5 before exposing those actions. New resolves unsaved work; Save As names the editable project; save status distinguishes download started from a confirmed filesystem write. Do not promise unsupported formats.

View contains camera/display and workspace visibility. Tools contains Create, Transform, Selection, Edit, Combine/Cut, current Deform/Repeat, Snap/Align and Make. Palettes owns launch/edit. Settings owns preferences, keymaps/marking editor, interface import/export and workspace configuration. Help initially supplies Getting started, actual tool reference, Keyboard shortcuts, Marking menus & palettes, and About.

Retain old launcher command IDs as compatibility aliases for saved bindings; redirect them to their new surface. Preserve command run/availability/undo semantics. Add source/role feedback without implying arbitrary stack reordering.

Move to the default left/right arrangement only for new profiles/reset. Implement centered shelf/dock overflow and independent reveal buttons. Reuse actual orientation gnomon top-right. Add reversible Focus and guarded Pure settings. Do not change camera on palette appearance.

**Done:** a small scene can be created, selected, transformed, saved and reopened through menus/shelf/dock. Existing custom keys and layout load. Focus/Pure restoration succeeds. No fake menu item is clickable.

## 4. Integrate cursor palettes and the editor

Use shared commands and live control controllers. Avoid copying DOM IDs. Start with Channels, Tools, Inspector and selected Settings controls. Build the draft editor and migration rules from `03-palettes-and-input.md`. New shortcuts stay unassigned unless validated by the current keymap.

Keyboard-only commands need a proper reusable action binding if they are not in the searchable registry; do not synthesize keyboard events as a runtime adapter. Existing DOM button proxies can be a temporary bridge only while a unique functional target remains mounted. Avoid moving/removing the only underlying button before replacing its handler dependency.

Keep active edits bound to their initial target. Pointer capture, cancellation, outside-click consumption and keyboard focus are first-class behavior. Settings changes and layout changes must not become scene undo records.

**Done:** with docks hidden, create/select a primitive, change channels and a shape property, use a tool, save and reopen. Change a palette order/shortcut, reload and recover it. Cancel a draft and preserve the saved configuration.

## 5. Close the loop and pause

Finish a small contextual help surface with accurate current bindings and disabled-command explanations. Show target, coordinate space and relevant units. Add named document/dirty/recovery status if the current branch has not already done so. Do not add a timeline, node graph or full help-writing project to this pass.

Run the bounded acceptance checklist. Capture application screenshots and a few real interaction checks. Tag a studio-trial version following the repo's workflow. Stop feature growth for the trial; allow correctness fixes. The artist's subsequent observations decide the next pass.

## Validation commands

Package only: `node tools/validate-package.mjs` and `node icons/validation/validate.mjs` (Node 24+). Optionally `python3 icons/validation/validate-vectors.py` when its dependencies are available.

Application at baseline: `npm run check`, `npm run build:web`; relevant existing browser specs and behavioral tests for touched paths. `npm test` includes Rust and Node tests; use the repository's required suite and CI policy. Confirm current scripts because this is a pinned snapshot. Run browser tests in an environment with functioning WebGL 2. Package checks and a static HTML screenshot are not application tests.

Do not repeatedly run unrelated expensive suites after a clean result without a new change or concern. Report actual outcomes, environment limitations and remaining manual validation.
