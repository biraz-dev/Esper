# Workspace, controls and visual states

## Layout contract

Desktop default: 28px menu bar; 34px shelf lane; Outliner initially 208px left; Channels/Inspector initially 248px right; 40px dock lane; optional 20px status line. These are proposed CSS pixels at 100%, not fixed minimum viewport constraints. Panels resize, scroll internally and can hide independently.

Center the shelf and dock over the usable viewport, not the whole browser window when side docks are unequal. Icons grow symmetrically from that center. Use small separators without permanent Primitive/Deform group headings. No hover magnification. Do not auto-sort by recency.

Use default groups in `contracts/workspace.defaults.json`. They reference current commands only. Existing Lattice and Field are the deformer defaults; additional existing tools remain in Tools and the dock's More menu.

At limited widths, retain one row and move trailing whole groups into More; preserve their order. If one group alone is too wide, move trailing commands. Do not shrink targets, wrap to another row or clip inaccessible buttons. Allow the user to edit order using existing layout customization; add keyboard move controls if dragging is offered.

At widths where two docks would leave less than roughly 560px of working viewport, use a clearly indicated compact arrangement with the right dock retracted for new profiles. Preserve saved choices when usable. Do not change layout mid-gesture or silently overwrite preferences. Explicitly handle 125–150% UI scale and 1280×800 windows.

Opening a cursor palette never changes canvas dimensions or camera. Showing/hiding permanent docks changes usable viewport dimensions; preserve camera target, orientation and apparent model scale as the app's projection permits. Do not call frame-all as a layout side effect.

## Studio, Focus and Pure

Studio is the ordinary arranged workspace. Focus temporarily retracts both side docks, shelf, dock and floating shortcut pins by default, retaining menu bar, top-right gnomon and reveal arrows. Preferences may alter which chrome remains. Pure additionally hides menu, gnomon, arrows and status. These states use the same commands and selection, not separate tools.

Capture the Studio layout once on entry. Repeated Focus invocations must not overwrite that return snapshot. Preserve dock widths, positions, scroll, floating panels, pin placement and manual visibility choices. Return restores them. Do not put layout switches in scene undo. Explicit Reset Workspace remains separate and may return to the new defaults.

Settings → Workspace offers independent menu/shelf/dock/outliner/inspector/gnomon/status/reveal-arrow/floating-pin visibility and cursor-palette enablement. Entering Pure requires a working configured command-search/restore route. Display its real shortcut before entering; do not reserve an arbitrary new hotkey or rely on a browser-intercepted F-key. The current marking menu can also expose Restore Workspace. Escape resolves the active tool/edit first; it is not a destructive global reset.

## Typography and density

Canonical values are in `theme/graphite.tokens.json`. Use 24px rows/fields, 26px panel headers, 28px shelf targets with 20px glyphs, 32px dock targets with 24px glyphs and 16px optical icons in menus/rows. Touch/coarse input receives 44px targets. Keep 1px separators and 3px radii. Do not reduce the marking menu's gesture geometry.

Fields need enough height for ascenders, minus signs, decimal points and units at the supported scale. Keep expression entry, relative values and Mixed values. Numeric fields should remain text inputs if their parser accepts expressions; HTML number inputs must not accidentally disable that feature.

Use `--sj-line` for quiet separators. Use `--sj-control-line` or another adequately contrasting boundary for meaningful fields and checkboxes. Neutral secondary text remains readable. Disabled colors are for genuinely unavailable content, not ordinary labels.

## State vocabulary

| State | Visual + behavioral cue |
|---|---|
| Hover | Slightly lighter graphite; no movement |
| Active tool / toggle | Amber glyph, restrained amber-tinted well, border/underline; `aria-pressed` only for toggles |
| Selected object | Amber edge and low-intensity fill; preserve a distinct active-object marker |
| Keyboard focus | Visible 2px warm focus outline with separation from the selected state |
| Disabled | Neutral dim glyph, programmatic disabled state, availability explanation on an accessible route |
| Editing | Target and coordinate context remain visible; current edited field clearly focused |
| Updating | Preserve last good display, label it Updating when stale; never invent percentage progress |
| Failure | Concise reason and remedy by the relevant control; preserve recoverable state |

Remove lavender and blue *UI state* accents. Distinguish pivot/component modes by shape, label and border. Preserve orientation clarity with labelled axes and handle geometry. Do not remove useful scene diagnostics merely to enforce monochrome chrome.

## Outliner and Inspector

Outliner rows show type/role, name, hierarchy and visibility. Visibility is not evaluation bypass: a hidden cutter may still affect the result. Never use the eye to imply bypass. Only add a bypass action where the model supports it.

Selecting a cutter/modifier should expose its target with a compact label and optional temporary affected-object highlight. Keep active-object and multi-selection cues distinct. Preserve current Up/Down navigation; add Left/Right expansion/parent-child movement and reveal-selected where practical. Any global Alt+Arrow behavior must be configurable because browsers may reserve it.

The Inspector keeps a stable target header and Transform before selection-specific properties. Channels and Inspector may remain sections of the existing panel while offering separate popup views. Do not duplicate state or imply editable universal modifier ordering.

The gnomon reflects actual camera orientation and existing view commands. It is not a static logo or a frame-all shortcut. Move/reuse the application's existing orientation widget.
