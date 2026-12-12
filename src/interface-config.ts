import { DEFAULT_KEYMAP, normalizeKeymap, setKeymap, withNewCommands, type Keymap } from './hotkeys';
import { DEFAULT_MARKING_CONFIG, normalizeMarkingConfig, type MarkingConfig } from './marking-menu-items';

// How the interface is arranged, as one object: the marking menu, the keymap,
// and the layout (toolbar order and floating shortcut icons). It is kept in
// the browser, can be saved to and loaded from a file, and restored to the
// defaults.

/** The viewport corner a pin is measured from: top/bottom, left/right. */
export type PinAnchor = 'tl' | 'tr' | 'bl' | 'br';
/** A shortcut icon over the viewport, in grid cells from its nearest corner,
 * so pins line up and keep their place when the window resizes. */
export type FloatingIcon = { command: string; anchor: PinAnchor; col: number; row: number };
export type LayoutConfig = {
  /** Button order per toolbar, by button key (see layout-editor.ts). */
  order: Record<string, string[]>;
  /** Shortcut icons placed over the viewport. */
  floating: FloatingIcon[];
};
export type InterfaceConfig = {
  format: 'esper-interface';
  /** 2: pins on a grid and materials as pins (1 had a fixed material tray);
   * 3: with the Clay & glaze pin; 4: with the Light & environment pin. */
  version: 4;
  markingMenu: MarkingConfig & { rightClick: boolean };
  hotkeys: Keymap;
  layout: LayoutConfig;
};

/** The pin grid, in CSS pixels: pin size, cell pitch, and the margin to the viewport's edges. */
export const PIN_SIZE = 40, PIN_CELL = 46, PIN_PAD = 12;
const ANCHORS: PinAnchor[] = ['tl', 'tr', 'bl', 'br'];
export const MATERIALS = ['white', 'chrome', 'gold', 'redClay', 'greenClay', 'normals', 'silhouette'] as const;
/** The materials, along the bottom-left corner: where the fixed tray was. */
export const MATERIAL_PINS: FloatingIcon[] = MATERIALS.map((material, col) => ({ command: `material-${material}`, anchor: 'bl', col, row: 0 }));
/** Clay & glaze (ceramic surfaces), at the end of the materials' row. */
export const CERAMIC_PIN: FloatingIcon = { command: 'ceramic', anchor: 'bl', col: MATERIALS.length, row: 0 };
/** Light & environment, beside it. */
export const LIGHT_PIN: FloatingIcon = { command: 'light', anchor: 'bl', col: MATERIALS.length + 1, row: 0 };
export const DEFAULT_LAYOUT: LayoutConfig = { order: {}, floating: [...MATERIAL_PINS, CERAMIC_PIN, LIGHT_PIN] };

export function defaultInterfaceConfig(): InterfaceConfig {
  return {
    format: 'esper-interface', version: 4,
    markingMenu: { ...structuredClone(DEFAULT_MARKING_CONFIG), rightClick: true },
    hotkeys: structuredClone(DEFAULT_KEYMAP) as Keymap,
    layout: structuredClone(DEFAULT_LAYOUT),
  };
}

// A version 1 pin sat at fractions of the viewport: give it the cell it would
// have had in a typical window.
function legacyPin(command: string, x: number, y: number): FloatingIcon {
  const width = 1240, height = 860, cell = (from: number) => Math.max(0, Math.round((from - PIN_PAD - PIN_SIZE / 2) / PIN_CELL));
  x = Math.min(1, Math.max(0, x)); y = Math.min(1, Math.max(0, y));
  return { command, anchor: `${y < .5 ? 't' : 'b'}${x < .5 ? 'l' : 'r'}` as PinAnchor,
    col: Math.min(99, cell((x < .5 ? x : 1 - x) * width)), row: Math.min(99, cell((y < .5 ? y : 1 - y) * height)) };
}

function normalizeLayout(value: unknown, version: number): LayoutConfig {
  const source = value && typeof value === 'object' ? value as Partial<LayoutConfig> : {};
  const order: Record<string, string[]> = {};
  if (source.order && typeof source.order === 'object') {
    for (const [bar, keys] of Object.entries(source.order).slice(0, 32)) {
      if (bar === 'shading') continue; // Version 1's material tray; its buttons are pins now.
      if (Array.isArray(keys)) order[bar.slice(0, 64)] = keys.filter(key => typeof key === 'string').slice(0, 200).map(key => key.slice(0, 120));
    }
  }
  const floating: FloatingIcon[] = [];
  const taken = (icon: FloatingIcon) => floating.some(other => other.anchor === icon.anchor && other.col === icon.col && other.row === icon.row);
  const place = (icon: FloatingIcon) => {
    // Two pins in one cell: the later moves along its row to a free one.
    while (taken(icon) && icon.col < 99) icon = { ...icon, col: icon.col + 1 };
    if (!taken(icon) && floating.length < 64) floating.push(icon);
  };
  for (const icon of Array.isArray(source.floating) ? source.floating.slice(0, 64) as Partial<FloatingIcon & { x: number; y: number }>[] : []) {
    if (!icon || typeof icon.command !== 'string') continue;
    const command = icon.command.slice(0, 120);
    if (ANCHORS.includes(icon.anchor as PinAnchor) && Number.isInteger(icon.col) && Number.isInteger(icon.row)) {
      place({ command, anchor: icon.anchor as PinAnchor, col: Math.min(99, Math.max(0, icon.col!)), row: Math.min(99, Math.max(0, icon.row!)) });
    } else if (Number.isFinite(icon.x) && Number.isFinite(icon.y)) place(legacyPin(command, icon.x!, icon.y!));
  }
  // Version 1 had the materials in a fixed tray: they become pins where it was.
  if (version < 2) for (const pin of MATERIAL_PINS) if (!floating.some(icon => icon.command === pin.command)) place({ ...pin });
  // Clay & glaze came with version 3: an older layout gains its pin, once.
  if (version < 3 && !floating.some(icon => icon.command === CERAMIC_PIN.command)) place({ ...CERAMIC_PIN });
  // Light & environment came with version 4: likewise.
  if (version < 4 && !floating.some(icon => icon.command === LIGHT_PIN.command)) place({ ...LIGHT_PIN });
  return { order, floating };
}

/** Any value made into a valid config; missing parts take the defaults. */
export function normalizeInterfaceConfig(value: unknown): InterfaceConfig {
  const source = value && typeof value === 'object' ? value as Partial<InterfaceConfig> : {};
  const defaults = defaultInterfaceConfig();
  const menu = source.markingMenu && typeof source.markingMenu === 'object' ? source.markingMenu : defaults.markingMenu;
  const saved = (source as { version?: unknown }).version, version = saved === 4 || saved === 3 || saved === 2 ? saved : 1;
  return {
    format: 'esper-interface', version: 4,
    markingMenu: { ...normalizeMarkingConfig(menu), rightClick: (menu as { rightClick?: unknown }).rightClick !== false },
    // Commands added since it was saved get their default keys.
    hotkeys: source.hotkeys && typeof source.hotkeys === 'object' ? withNewCommands(normalizeKeymap(source.hotkeys)) : defaults.hotkeys,
    layout: source.layout ? normalizeLayout(source.layout, version) : defaults.layout,
  };
}

/** Whether a parsed file is an interface config at all. */
export function isInterfaceConfig(value: unknown): boolean {
  return !!value && typeof value === 'object' && (value as { format?: unknown }).format === 'esper-interface';
}

const STORAGE_KEY = 'esper-interface-v1';
let config: InterfaceConfig = defaultInterfaceConfig();
const listeners = new Set<(config: InterfaceConfig) => void>();

/** Read the saved config (once, at start). */
export function loadInterfaceConfig(): InterfaceConfig {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) config = normalizeInterfaceConfig(JSON.parse(saved));
  } catch { config = defaultInterfaceConfig(); }
  setKeymap(config.hotkeys);
  return config;
}

export function getInterfaceConfig(): InterfaceConfig { return config; }

/** Replace the config (or part of it), keep it, and tell everyone. */
export function setInterfaceConfig(next: Partial<InterfaceConfig>) {
  config = normalizeInterfaceConfig({ ...config, ...next });
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(config)); } catch { /* The config still applies for this visit. */ }
  setKeymap(config.hotkeys);
  for (const listener of listeners) listener(config);
}

export function onInterfaceConfigChange(listener: (config: InterfaceConfig) => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Back to the defaults: the lifeline. */
export function restoreDefaultInterface() { setInterfaceConfig(defaultInterfaceConfig()); }

/** The config as a file's text. */
export function interfaceConfigText(): string { return JSON.stringify(config, null, 2) + '\n'; }
