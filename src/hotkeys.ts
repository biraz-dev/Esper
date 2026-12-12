// The keymap: which key combination runs which command. Combinations read
// like "Ctrl+Shift+Z", "Space", "Delete", "F", "Shift+?": Ctrl stands for
// Cmd on a Mac; letters are upper case; the key is the character the layout
// produces. Handlers ask `matches(event, id)`; anything else bound runs
// through the dispatcher (see main.ts).

export type Keymap = Record<string, string[]>;

// Today's shortcuts, unchanged by default.
export const DEFAULT_KEYMAP: Readonly<Keymap> = {
  'tool-select': ['Q'], 'tool-move': ['W'], 'tool-scale': ['E'], 'tool-rotate': ['R'],
  undo: ['Ctrl+Z'], redo: ['Ctrl+Shift+Z'], 'select-all': ['Ctrl+A'], 'frame-selection': ['F'],
  'copy-selection': ['Ctrl+C'], paste: ['Ctrl+V'], 'delete-selection': ['Delete', 'Backspace'],
  'parent-selection': ['P'], 'unparent-selection': ['Shift+P'], 'rename-selection': ['Enter'],
  // G and Alt+G: Ctrl+G is the browser's Find next.
  'group-selection': ['G'], 'ungroup-selection': ['Alt+G'],
  'command-search': ['Space'], 'marking-menu': ['X'], cheatsheet: ['Shift+?'],
  // The mood board (image-boards.ts) shown or hidden.
  'toggle-board': ['B'],
  // Form only: the grid and every guide hidden, or shown again (guides-view.ts).
  'form-only': ['H'],
};

/** Commands whose keys their own handlers read (with their own context rules). */
export const HANDLED_COMMANDS = new Set(Object.keys(DEFAULT_KEYMAP));

/** Bindings that are held rather than pressed: one key, no modifiers. */
export const HELD_COMMANDS = new Set(['marking-menu']);

/** The most keys a command keeps. */
export const MAX_KEYS = 4;

const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'CapsLock', 'OS', 'Fn', 'Hyper', 'Super']);
const NAMES: Record<string, string> = { ' ': 'Space', Esc: 'Escape', Del: 'Delete', Spacebar: 'Space' };

/** The combination of a key event, or null for a bare modifier. */
export function comboOf(event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'> & { code?: string }): string | null {
  if (!event.key || MODIFIER_KEYS.has(event.key)) return null;
  let key = NAMES[event.key] ?? event.key;
  // Option on a Mac (and AltGr elsewhere) changes the character a key types
  // (Option+G is ©): with Alt held, a letter or digit key reads as itself.
  const physical = event.altKey ? /^(?:Key([A-Z])|Digit([0-9]))$/.exec(event.code ?? '') : null;
  if (physical) key = physical[1] ?? physical[2];
  if (key.length === 1) key = key.toUpperCase();
  const parts: string[] = [];
  if (event.ctrlKey || event.metaKey) parts.push('Ctrl');
  if (event.altKey) parts.push('Alt');
  if (event.shiftKey) parts.push('Shift');
  parts.push(key);
  return parts.join('+');
}

/** A combination written by hand, in the canonical order and case. */
export function normalizeCombo(value: string): string | null {
  // The + key itself ("+", "Shift++", "Ctrl++"): its own + is not a separator.
  const plusKey = /(?:^|\+)\s*\+$/.test(value.trim());
  const parts = (plusKey ? value.trim().slice(0, -1) : value).split('+').map(part => part.trim()).filter(Boolean);
  if (plusKey) parts.push('+');
  if (!parts.length || parts.length > 4) return null;
  let key = parts.pop()!;
  const lower = parts.map(part => part.toLowerCase());
  if (lower.some(part => !['ctrl', 'cmd', 'meta', 'alt', 'option', 'shift'].includes(part))) return null;
  key = NAMES[key] ?? key;
  if (key.length === 1) key = key.toUpperCase();
  // Browsers' key names run long ("MediaTrackPrevious", "TVAudioDescriptionMixDown"): 32 letters holds every one.
  if (MODIFIER_KEYS.has(key) || key.length > 32) return null;
  return comboOf({ key, ctrlKey: lower.some(p => p === 'ctrl' || p === 'cmd' || p === 'meta'), metaKey: false,
    altKey: lower.some(p => p === 'alt' || p === 'option'), shiftKey: lower.includes('shift') });
}

/**
 * A saved keymap with the commands added since it was saved: each takes its
 * default keys, except any another command already has. A command the user
 * unbound is in the keymap with no keys, and stays unbound.
 */
export function withNewCommands(saved: Keymap): Keymap {
  const result: Keymap = { ...saved }, taken = new Set(Object.values(saved).flat());
  for (const [id, combos] of Object.entries(DEFAULT_KEYMAP)) if (!(id in result)) result[id] = combos.filter(combo => !taken.has(combo));
  return result;
}

/** A saved keymap made safe: known shape, canonical combinations, no combination twice. */
export function normalizeKeymap(value: unknown): Keymap {
  const result: Keymap = {};
  const taken = new Set<string>();
  const source = value && typeof value === 'object' ? value as Record<string, unknown> : DEFAULT_KEYMAP;
  for (const [id, combos] of Object.entries(source)) {
    // A file can name "__proto__", which is no command: set here it would
    // become the keymap's prototype, and the keys it names would be lost to
    // the commands after it.
    if (typeof id !== 'string' || !id || id === '__proto__' || id.length > 80 || !Array.isArray(combos)) continue;
    const list: string[] = [];
    for (const combo of combos.slice(0, MAX_KEYS)) {
      const normal = typeof combo === 'string' ? normalizeCombo(combo) : null;
      if (!normal || taken.has(normal)) continue;
      if (HELD_COMMANDS.has(id) && normal.includes('+')) continue;
      taken.add(normal); list.push(normal);
    }
    result[id] = list;
  }
  return result;
}

let keymap: Keymap = normalizeKeymap(DEFAULT_KEYMAP);
const listeners = new Set<() => void>();

export function getKeymap(): Keymap { return keymap; }
export function setKeymap(next: Keymap) {
  keymap = normalizeKeymap(next);
  for (const listener of listeners) listener();
}
export function onKeymapChange(listener: () => void) { listeners.add(listener); return () => listeners.delete(listener); }

/** The keys bound to a command, for labels and tooltips: the keymap's own
 * entries only, as what every object has ("constructor", "toString") is no
 * command, though a shared config may name one. */
export function keysFor(id: string): string[] { return Object.hasOwn(keymap, id) ? keymap[id] : []; }

/** Whether a key event is one of the command's combinations. */
export function matches(event: KeyboardEvent, id: string): boolean {
  const combo = comboOf(event);
  return !!combo && keysFor(id).includes(combo);
}

/** The command bound to a key event's combination, if any. */
export function commandFor(event: KeyboardEvent): string | undefined {
  const combo = comboOf(event);
  if (!combo) return undefined;
  for (const [id, combos] of Object.entries(keymap)) if (combos.includes(combo)) return id;
  return undefined;
}

/** Bind a combination to a command, taking it from any other command. */
export function bind(map: Keymap, id: string, combo: string): Keymap {
  const next: Keymap = {};
  for (const [other, combos] of Object.entries(map)) next[other] = combos.filter(c => c !== combo);
  next[id] = HELD_COMMANDS.has(id) ? [combo] : [...(next[id] ?? []), combo];
  return next;
}

/** The name a key takes in a combination ("X", "Space", "Tab"). */
export function keyName(key: string): string {
  const name = NAMES[key] ?? key;
  return name.length === 1 ? name.toUpperCase() : name;
}

/** The single key held for a held command ("X"), or '' when unbound. */
export function heldKey(id: string): string {
  const combo = keysFor(id)[0];
  return combo && !combo.includes('+') ? combo : '';
}
