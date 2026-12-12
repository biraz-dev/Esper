# Cursor palettes and editor behavior

The palette is a temporary working surface, immediately available beside the hand. It uses the same commands and live controls as the docks. A palette opening, closing or moving creates no scene undo entry.

## Invocation and positioning

- Invoke by the configured shortcut, Palettes menu, command search or a marking-menu item. Preserve current bindings; new defaults remain unassigned until conflicts are checked.
- Remember the last pointer position within the viewport. For keyboard invocation without a valid pointer history, place the palette near viewport center and focus its first appropriate control.
- Position the palette close to the invocation point with a small offset so it does not accidentally execute beneath the triggering pointer release. Consume that release. Primary controls stay near the invocation point.
- Fit within the viewport with an 8px margin. If it cannot fit, clamp its height and scroll internally. Position once; do not jump while a number is being scrubbed. Handle window resize without moving an active edit out from under the pointer.
- Click invocation opens a persistent editing surface. Optional hold-to-peek is a later enhancement; releasing an invocation key must never cancel an active drag or text edit.

## Input priority and transactions

| Event | Required result |
|---|---|
| Command click | Validate runtime availability, run the existing handler once; close after execution only if palette is transient and configured to dismiss |
| Toggle/control edit | Palette stays open; same selected target and command semantics as docked controls |
| Numeric text edit | Use existing expression/unit parser; Enter commits one transaction; invalid input remains with explanation |
| Numeric scrub | Capture pointer; one undo transaction for the gesture; preserve fine/step modifiers; Escape restores start value |
| Escape during an edit | Cancel that edit; consume event; leave palette open |
| Escape with idle transient palette | Dismiss and restore viewport focus without scrolling the page |
| Escape with pinned palette | Cancel its active edit if any; otherwise allow normal viewport/tool Escape semantics; do not unpin implicitly |
| Outside click | If a captured drag is active, continue the drag. Otherwise commit valid pending text once and dismiss transient; retain invalid input and show its error. Do not also orbit/select with the same dismissal click |
| Open another transient palette | Finish or cancel any pending edit explicitly; replace the idle palette. Never silently throw away invalid text |
| Selection change while editing | Bind the edit to its start target; finish/cancel before changing the displayed target. Never apply stale fields to the newly selected object |
| Deletion of target | Cancel the edit safely, release capture, show an empty selection state |
| Pin / dock | Preserve control state and location; do not duplicate controllers or put layout in model history |

Tool hotkeys and camera gestures must not fire while a text field or palette editor owns input. Palette UI events must not leak to the viewport. Native text undo should remain text undo during an uncommitted field edit; committed edits participate in scene undo.

## Shared controls, not cloned DOM

Today's Channels, Inspector and many command proxies address unique DOM IDs. Copying `innerHTML` creates duplicate IDs and competing event handlers. Do not do it.

Prefer a shared controller/state with a mountable view. As a bounded first implementation, exclusively rehost an intact existing control block into the popup, retain a placeholder in its dock, and restore it on close. Complete/cancel any edit before rehosting. Use one ownership model consistently; do not show two supposedly synchronized copies with independent state.

If simultaneous pinned and docked views are supported later, they subscribe to the same controller, have unique DOM IDs and only one active transaction owner. Releasing a view removes listeners and observers. Polling every field every animation frame is unnecessary.

`contracts/ui-contracts.ts` is a type sketch, not a new architecture mandate. Adapt it to existing APIs. Control IDs in `palette.defaults.json` are proposed binding keys and require deliberate implementation.

## Editor

Retain the approved compact arrangement: palette picker and name/shortcut/columns at the top; a composition list beside a searchable command/control library; a live-size preview/Try action; Apply and Cancel at the bottom. At narrow widths, stack the sections with ordinary scrolling. Keep all actions reachable at enlarged UI scale.

Required editing actions: New, Duplicate, Rename, Delete custom palette; add/remove item; drag reorder plus Up/Down alternatives; 1–3 command columns; full-width control groups; dismiss-after-command option; shortcut recording with conflict explanation; Try; Apply; Cancel. Built-in palettes can be customized and reset individually.

Edit a draft copy. Try renders the draft temporarily and offers Return to editor without losing the draft or saved layout. Apply validates and persists atomically; Cancel discards all draft changes. Name collisions must be explained. Invalid/duplicate/reserved shortcut assignments must not silently replace an existing binding.

Nine items is a useful starting arrangement, not a hard data limit. Use normal scrolling for larger palettes. Never silently truncate a user's palette to the prototype's nine-item demonstration cap.

## Persistence and migration

Extend existing interface preferences with a versioned palette/workspace schema. `*.defaults.json` files here are design contracts, not directly importable current configs. Preserve keymaps, custom category initials, icon aliases, existing pins and valid panel positions. Do not rewrite saved aliases just because canonical names changed.

Unknown command/control IDs from a newer config remain preserved as unavailable rows with a label and removal option; do not execute arbitrary IDs or delete them on load. Malformed imports are validated before replacing current preferences. Storage failure retains session edits and reports that persistence failed. Offer export through the existing interface configuration route.
