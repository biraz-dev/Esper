/** Integration contracts only. Adapt to the existing Command/controller APIs; no engine dependencies. */
export type Availability = { enabled: boolean; reason?: string };
export interface CommandBinding {
  id: string;
  label: () => string;
  icon: string;
  shortcut: () => string | undefined;
  availability: () => Availability;
  active?: () => boolean;
  run: () => void | Promise<void>;
}
export type PaletteItem = { kind: 'command'; id: string } | { kind: 'control'; id: string };
export interface PaletteDefinition {
  id: string;
  name: string;
  columns: 1 | 2 | 3;
  dismissAfterCommand: boolean;
  shortcut: string | null;
  items: PaletteItem[];
}
/** A mount is a view of shared state, never a copied numeric model. */
export interface ControlMount {
  element: HTMLElement;
  hasActiveEdit: () => boolean;
  commitEdit: () => void;
  cancelEdit: () => void;
  dispose: () => void;
}
export interface ControlBinding {
  id: string;
  availability: () => Availability;
  mount: (host: HTMLElement) => ControlMount;
}
export type PalettePhase = 'closed' | 'open' | 'editing' | 'pinned';
export interface PaletteTransition {
  phase: PalettePhase;
  escape: 'cancel-edit' | 'dismiss' | 'none';
  outsidePointer: 'dismiss' | 'commit-valid-otherwise-retain' | 'ignore';
}
export const PALETTE_TRANSITIONS: readonly PaletteTransition[] = [
  { phase:'closed', escape:'none', outsidePointer:'ignore' },
  { phase:'open', escape:'dismiss', outsidePointer:'dismiss' },
  { phase:'editing', escape:'cancel-edit', outsidePointer:'commit-valid-otherwise-retain' },
  { phase:'pinned', escape:'none', outsidePointer:'ignore' },
];
// During a captured drag, outside pointer events do not end it. Pinned here means idle;
// a pinned active edit still consumes Escape, and keeps the palette after commit/cancel.
// This table describes UI behavior, not a complete reducer. See docs/03-palettes-and-input.md.
