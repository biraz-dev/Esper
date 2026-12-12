# Esper · Graphite UI integration handoff

Prepared for Claude and the owner · 5 November 2026 · package 1.0.0

Implement the compact Graphite interface around Esper's existing capabilities. The goal is an inviting, spacious modeling instrument: the model dominates; controls are predictable; menus provide discoverability; marking menus and cursor palettes provide speed.

**First constraint: preserve the functioning application.** This handoff does not authorize removing, stubbing, simplifying away or rewriting working tools. Claude's implementation and further suggestions must integrate with the current app. When a design proposal conflicts with working functionality, preserve the functionality, adapt the proposal and explain the tradeoff. Establish a baseline, keep changes small and verify the affected workflows before merging. See `docs/07-preserve-functionality.md`.

**The refined multi-deformer is explicitly outside this handoff.** Keep existing Lattice, Field, curves, symmetry and repetition available. Do not add Bend/Twist/Taper modes, a line-driven lattice system, or change the modifier evaluator as part of this work.

## Start in this order

1. Read `docs/01-scope-and-decisions.md` and `docs/04-integration-plan.md`.
2. The icon/UI audit baseline is an earlier commit. **Main was rechecked after a pull request merged and is now an earlier commit.** Commands, hotkeys and the legacy icon module are unchanged; the small `main.ts`/`options.ts` changes preserve newer grid-engine/export diagnostics. Start from the current working branch, keep those changes, and reconcile anything newer before editing. See `validation/latest-main-check.json`.
3. Open `reference/graphite-reference.html` locally for the control scale, color/state rules, Studio/Focus arrangement and a palette editor specimen. This is an interface reference, not Esper's rendering or modeling code. The detailed written contracts take precedence over simplifications in the specimen.
4. Open `icons/catalog.html` for the complete icon inventory. Use `icons/integration/graphite-icons.ts` and `icons/integration/menu-icons.ts`; these are implementation assets, not just screenshots.
5. Run `node tools/validate-package.mjs` and `node icons/validation/validate.mjs` with Node 24+. These validate the package, not the application. Follow the application acceptance checklist after integration.

## What to deliver

| Increment | Concrete result |
|---|---|
| 1 · Assets and density | Install icons; canonical Graphite tokens; compact fields, rows and buttons; readable states; no behavior rewrite |
| 2 · Trust | Correct Cancel/Finish and Exit Isolate contracts; validate edge marking; preserve the camera on ordinary additions |
| 3 · Workspace | File/View/Tools/Palettes/Settings/Help; centered single-row shelf and dock; left Outliner; right Channels/Inspector; top-right gnomon; reversible Focus and chrome toggles |
| 4 · Cursor palettes | Shared live controls and commands; editor with draft/Apply/Cancel; persistent configuration; reliable dismissal and focus |
| 5 · Trial candidate | Named project flow where missing; contextual help entry points; relevant regressions pass; tag a stable studio-trial build |

Keep increments independently reviewable. Complete each working slice before expanding it. If the palette controller requires a substantial refactor, land increments 1–3 as a usable trial candidate, then integrate increment 4 separately; report that boundary explicitly. Never ship decorative controls presented as working tools.

## Essential constraints

- Keep the existing engine, rendering, workers, saved scene format and geometry evaluation intact. Small UI-to-command hooks in `src/main.ts` are expected; broad edits there are not.
- Preserve established Q/W/E/R = Select/Move/Scale/Rotate and user-customized keys, marking categories, aliases, pins and layouts. No automatic key reassignment.
- Reuse existing selection, command availability, numeric parsing, channel scrubbing and undo transactions. A menu click, icon click, search result and palette item must reach the same operation.
- Treat layout and palette configuration as editor preferences, separate from model undo and `.esper` document contents unless an existing app convention explicitly requires otherwise.
- Use `theme/graphite.css` plus `theme/compact-controls.css` as the canonical style source. Do not also import the older `icons/tokens.css`. Map existing selectors deliberately; no global padding-collapse patch.
- Do not import `icons/manifest.json` as a command registry. It includes documentation-only context keys and concept artwork. Future deformer artwork remains archived in the intact icon kit but is excluded from UI defaults and implementation.
- Existing panel preferences remain respected. New default placements apply to fresh installs or explicit Reset Workspace; do not silently move a user's saved panels.
- Keep new layouts recoverable without a visible menu bar. Verify a configured restore/search path before enabling Pure viewport.

## Package map

- `docs/`: scope, layout and interaction contracts, integration sequence, acceptance, repository map.
- `docs/07-preserve-functionality.md`: first-priority non-regression and integration requirements.
- `theme/`: machine-readable tokens and scoped CSS components.
- `contracts/`: all 113 audited command/keyboard mappings; 49 contextual-control mappings; proposed workspace and palette defaults; proposed UI actions; controller type sketch.
- `icons/`: the complete original 165-glyph set in two optical sizes, sprites, TypeScript renderer/compatibility adapter, catalog, guide, provenance and validation.
- `reference/`: self-contained HTML specimen, with no network or model dependencies.
- `tools/`: package validation; `validation/`: current package check results.
- `CLAUDE_PROMPT.txt`: short task prompt to accompany the archive.

## Completion report expected from Claude

State which increments are implemented; current base/head commits; files and shared integration points changed; actual validation commands/results; any contract adapted to current code; remaining work; and how to run the studio-trial version. Include Studio, Focus and cursor-palette screenshots from the application. Do not claim UI feel or engine performance from the reference HTML.

Once the agreed trial increment is stable, stop adding scope. The owner will use it for a few days and record moments of reach, hesitation, surprise and ease.
