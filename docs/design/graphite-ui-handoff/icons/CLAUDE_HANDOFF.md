# Claude handoff — Esper Graphite icon system

## Intent and boundaries

Integrate the supplied original glyphs into the existing Esper UI without changing tool behavior. Preserve the approved palette designer layout, compact sizing and viewport priority. Use graphite neutrals with warm red-orange amber (`#F0783E`) for active state; remove lavender UI accents when applying this theme. Keep the gnomon top-right.

The desired workspace has File, View, Tools, Palettes, Settings, Help above one compact centered shelf; an icon dock centered below; Outliner left; Channels and Inspector right; and tiny reveal arrows on hidden docks. Frame and Isolate belong in the shelf. Cursor palettes and marking menus provide optional pure-viewport operation. These are design requirements, not claims about the audited app's implemented UI. This package changes icons only.

## Start with the compatible replacement

1. Compare your branch to audited an earlier commit. Reconcile any newer command IDs before claiming complete coverage.
2. Add `integration/graphite-icons.ts` as `src/graphite-icons.ts` and use the supplied `integration/menu-icons.ts` for `src/menu-icons.ts`.
3. The adapter preserves `ICONS`, `iconNameFor`, `initialsIcon`, `iconMarkup`, all 63 previous glyph names, intentional custom category initials, and existing 36-unit wrappers. It scales the 24-unit masters by 1.5. No command handler changes are required.
4. Import `tokens.css` after existing icon/menu rules and place `sj-graphite` on the application root if adopting its theme. It does not resize existing marking-menu hit targets. The theme bridge deliberately scopes existing `.mm-item` styles.
5. For new shelf/dock/palette controls, use `renderIcon(name, {size:20})` inside a labelled button. At 16px the renderer chooses the optical variant. The compatibility adapter uses masters because the existing callers provide no display-size argument.

```ts
import { renderIcon, COMMAND_ICONS } from './graphite-icons';
const button = document.createElement('button');
button.className = 'sj-icon-button';
button.type = 'button';
button.setAttribute('aria-label', 'Frame selection');
button.title = 'Frame selection'; // Append the actual configured shortcut if present.
button.innerHTML = renderIcon(COMMAND_ICONS['frame-selection'], { size: 20 });
// Bind the existing command's run/available/active handlers; do not duplicate them.
```

6. The current category picker iterates `Object.keys(ICONS)`. Compatibility aliases will otherwise duplicate options. Prefer a canonical list from the current command/context maps, then append the saved selected name if it is an alias. Keep the empty “Initials” option. Do not rewrite saved aliases during load.
7. The `context.*` IDs in the manifest are documentation keys, not new registered commands. Attach icons at the listed control/selector. A few controls are select options; native `<option>` elements should retain text rather than receive SVG markup.
8. Keep `concept.*` entries out of command registration, availability checks and “implemented” help until the features exist. Their artwork is ready when needed.

## Recognition rules

- Frame = four corner brackets around an object. Isolate = two side brackets. Visibility = eye. Do not substitute one for another.
- Shell = a wall around a hollow block; Hollower = a hollow vessel; Panel Cut = a plane crossing an object; Line Cut = a diagonal knife line.
- Existing Bézier and Circle tools place repeated objects along paths. They are not the proposed deform-along-curve behavior. Use `along-curve` only for that future deformation.
- Copy has offset sheets. Instance adds a connector. Group uses enclosure; Parent uses a hierarchy.
- Material presets retain labels or actual material swatches. Their neutral ball glyphs are supporting cues, not sufficient identification on their own.
- New Project, Save As, palette editing, Focus mode and the future deformer behaviors are concepts in this audit. Do not enable a dead button just because an icon exists.

## State, density and accessibility

Use amber only for active/toggled/selected controls. Hover is a lighter graphite surface. A small state underline or pressed border reinforces color. Disabled controls remain neutral and programmatically disabled; `aria-disabled` alone does not suppress a handler. Focus remains visible with a 2px amber outline. Keep icon-only button labels and tooltips; use `aria-pressed` only for actual toggles. Non-actionable thin separators may be low contrast; meaningful marks must remain readable.

Target sizes: compact rows ≥24px, shelf 28px, dock 32px, touch ≥44px. Glyphs are smaller than targets. Preserve existing marking-menu targets and radial spacing until tested with real pen/mouse gestures. Do not change user hotkeys or tool names to fit an icon. Leave channel labels and numeric fields as text.

## Acceptance checks after integration

- Run `node validation/validate.mjs` in this kit (Node 24+). It checks explicit 113-entry mapping coverage, legacy aliases, renderer safety and adapter behavior.
- Compare the live registry against `missingCommandIcons(commands.map(c => c.id))`; include keyboard-only entries where appropriate. Audit aliases intentionally before treating a missing entry as an error.
- Run the application's typecheck, production build and existing tests on the integration branch. Package tests are not a substitute for these.
- Exercise active/disabled selection-dependent commands, keyboard focus, marking menu, custom category initials, saved interface import, and both DPI scales. Check 16/20/24px in the actual UI.
- Verify all icon-only controls have names and accurate configured shortcut hints. Make a quick no-tooltip recognition pass with Frame/Isolate, Shell/Hollower, Copy/Instance and all boolean operations.
- Confirm catalog concepts have not become runnable menu entries. Keep a label on destructive menu actions and use the app's existing undo/confirmation behavior.

The package was not installed into the running Esper app. Browser-level interaction and user recognition testing remain integration work.
