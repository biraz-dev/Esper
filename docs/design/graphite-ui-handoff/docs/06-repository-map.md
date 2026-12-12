# Repository integration map

Audited main: an earlier commit · 5 November 2026. Final main check: an earlier commit, after a pull request merged. Recheck paths and behavior on the integration branch. Source links in the icon manifest and prior findings remain pinned to the audit snapshot; final comparison found no command, hotkey or icon-module changes.

| Current file(s) | Responsibility | Integration caution |
|---|---|---|
| `src/menu-icons.ts` | Existing glyph exports/aliases | Use compatibility adapter; preserve custom category initials and saved names |
| `src/commands.ts`, `src/command-search.ts` | Searchable button command proxies, availability/reason | Moving/removing proxy target breaks commands; gradually bind shared actions |
| `src/hotkeys.ts`, keyboard wiring in `src/main.ts` | Keyboard-only and configured actions | 113 inventory includes these, not just `buttonCommands()`; no synthetic key dispatch |
| `src/index.html.in` | App chrome and unique control IDs | Move/rehost deliberately; no duplicate IDs; update HTML generation source |
| `src/style.css`, `src/workspace.css` | Global chrome, large rail/sheet controls | Tokenize selectors; don't indiscriminately shrink all click targets |
| `src/inspector.css`, `src/panels.css` | Inspector states, panel layout | Remove lavender/blue UI states; preserve meaningful scene colors |
| `src/panels.ts` | Dock/floating layout and recovery | Existing default is right Scene+Inspector; saved layouts must survive; has v1→v2 migration |
| `src/inspector.ts`, `src/channels.ts`, `src/options.ts` | Selection-specific UI and numeric behavior | Shared controllers or exclusive rehosting; no duplicate parsers/transactions; options touched by a pull request |
| `src/interface-config.ts`, `src/layout-editor.ts`, `src/customize.ts` | Saved keymap/marking/pins/interface files | Extend versioned schema and migrations; preserve unknown future IDs safely |
| `src/marking-menu.ts`, `src/marking-menu-items.ts` | Gestures and category organization | Preserve invocation origin separately from fitted display; geometry unchanged by CSS |
| `src/outliner.ts`, `src/hierarchy.ts`, `src/sdf-scope.ts` | Selection/navigation, parent-child and scope | Visual clarification only; no redefinition of scope or reorder semantics |
| `src/object-visibility.ts` | Hidden/isolation state | Distinct Exit Isolate; update visibility tests that encode current behavior |
| `src/curve-editor.ts`, `src/polygon-editor.ts`, `src/main.ts` tool context | Drawing session completion/cancel | Explicit session boundary and undo; minimal orchestration hooks |
| `src/project-session.ts`, `src/history.ts` | File/recovery lifecycle and undo | Add named/status UI without losing existing earlier recovery versions |
| `src/settings.ts` | View/editor preferences | UI defaults versus scene data; preserve configured units and render settings |
| `scripts/browser/visibility.spec.mjs` | Current visibility specification | Existing assertions expect Show All semantics; redesign deliberately |
| `scripts/browser/number-instance.spec.mjs`, `scripts/browser/modeling-tools.spec.mjs` | Editing/instance/tool checks | Extend relevant regressions; don't replace with screenshot-only checks |

## Recently merged a pull request

URL: 


Final check fetched the current `commands.ts`, `menu-icons.ts`, `hotkeys.ts`, `main.ts` and `options.ts`. The first three are unchanged from the audit, ignoring a transfer-added trailing newline. `main.ts` adds a VolumeMetrics type, updates the texture cache call and differentiates RAM versus mesher-cell export coarsening. `options.ts` updates the corresponding metrics explanation. No new button or command entry was introduced in those diffs. Preserve that more precise output feedback during the visual pass.

This package contains no source overwrite patch. Rebase or otherwise reconcile according to the repository's workflow. Minimize overlapping `main.ts` edits and keep UI selection/commands separate from evaluator work.

## Evidence handling

The previous broad review included feature additions now out of scope. Only selected UI findings are carried into `contracts/prior-ui-findings.csv`; the current handoff's scope and sequence override their original priorities. The intact icon archive retains future concept artwork for provenance, but its concepts are not current commands and do not expand this task.
