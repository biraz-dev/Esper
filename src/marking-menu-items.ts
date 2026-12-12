import type { MenuNode } from './marking-menu-math';
import { iconMarkup, iconNameFor } from './menu-icons';

// The marking menu's contents as saved: categories clockwise from straight up,
// each with an icon name and its items (command ids, with an optional short
// label). Up to eight categories, up to seven items each.
export type MarkingItem = { command: string; label?: string };
export type MarkingCategory = { label: string; icon?: string; items: MarkingItem[] };
export type MarkingConfig = { categories: MarkingCategory[] };

export const MAX_CATEGORIES = 8;
export const MAX_ITEMS = 7;

const item = (command: string, label: string): MarkingItem => ({ command, label });
export const DEFAULT_MARKING_CONFIG: MarkingConfig = {
  categories: [
    { label: 'Shapes', icon: 'sphere', items: [
      item('add-sdf-sphere', 'Sphere'), item('add-sdf-cube', 'Cube'), item('add-sdf-cylinder', 'Cylinder'),
      item('add-sdf-cone', 'Cone'), item('add-sdf-torus', 'Torus'), item('add-sdf-polygon', 'Polygon')] },
    { label: 'Combine', icon: 'union', items: [
      item('sdf-union', 'Add'), item('sdf-subtract', 'Subtract'), item('sdf-intersect', 'Intersect'),
      item('sdf-slice', 'Split'), item('screen-cut', 'Line Cut')] },
    { label: 'Tools', icon: 'move', items: [
      item('tool-select', 'Select'), item('tool-move', 'Move'), item('tool-scale', 'Scale'),
      item('tool-rotate', 'Rotate'), item('edit-pivot', 'Pivot'), item('center-pivot', 'Center Pivot')] },
    { label: 'Deform', icon: 'lattice', items: [
      item('add-lattice', 'Lattice'), item('add-field', 'Field'), item('add-curve', 'Bézier'), item('add-circle', 'Circle'),
      item('add-symmetry', 'Symmetry'), item('add-radial', 'Radial'), item('add-scatter', 'Scatter')] },
    { label: 'Edit', icon: 'edit', items: [
      item('copy-selection', 'Copy'), item('paste', 'Paste'), item('add-instance', 'Instance'), item('delete-selection', 'Delete'),
      item('parent-selection', 'Parent'), item('unparent-selection', 'Unparent'), item('drop-to-floor', 'Drop')] },
    { label: 'View', icon: 'view', items: [
      item('frame-selection', 'Frame'), item('frame-all', 'Frame All'), item('view-front', 'Front'), item('view-top', 'Top'),
      item('view-right', 'Right'), item('lens', 'Persp / Iso'), item('wireframe', 'Wireframe')] },
    { label: 'Select', icon: 'selectAll', items: [
      item('select-all', 'All'), item('deselect-all', 'None'), item('hide-selection', 'Hide'),
      item('isolate-selection', 'Isolate'), item('show-all', 'Show All')] },
    { label: 'Make', icon: 'make', items: [
      item('contour', 'Contour'), item('emboss', 'Emboss'), item('convert-volume', 'To SDF'), item('repair-mesh', 'Repair'),
      item('mesh-master', 'Mesh Master'), item('add-suzanne', 'Suzanne'), item('add-null', 'Null')] },
  ],
};

/** A short label for a command: its own words without "Add", "Toggle", "SDF". */
export function shortLabel(label: string): string {
  return label.replace(/^(Add|Toggle|Draw)\s+/i, '').replace(/^SDF\s+/i, '').replace(/^Material:\s*/i, '').trim() || label;
}

/** A saved config made safe: known shape, limits kept, unknown fields dropped. */
export function normalizeMarkingConfig(value: unknown): MarkingConfig {
  const source = value && typeof value === 'object' && Array.isArray((value as MarkingConfig).categories)
    ? (value as MarkingConfig).categories : DEFAULT_MARKING_CONFIG.categories;
  const categories = source.slice(0, MAX_CATEGORIES).flatMap(category => {
    if (!category || typeof category !== 'object') return [];
    const label = typeof category.label === 'string' && category.label.trim() ? category.label.trim().slice(0, 24) : 'Menu';
    const icon = typeof category.icon === 'string' ? category.icon.slice(0, 40) : undefined;
    const items = (Array.isArray(category.items) ? category.items : []).slice(0, MAX_ITEMS).flatMap(entry =>
      entry && typeof entry === 'object' && typeof entry.command === 'string' && entry.command
        ? [{ command: entry.command.slice(0, 80), ...(typeof entry.label === 'string' && entry.label.trim() ? { label: entry.label.trim().slice(0, 24) } : {}) }]
        : []);
    return [{ label, ...(icon ? { icon } : {}), items }];
  });
  return { categories: categories.length ? categories : structuredClone(DEFAULT_MARKING_CONFIG.categories) };
}

/** The menu to show: labels from the commands where none is saved. */
export function buildMarkingMenu(config: MarkingConfig, labelOf: (command: string) => string | undefined): MenuNode[] {
  return config.categories.map((category, index) => ({
    id: `category-${index}`, label: category.label,
    icon: iconMarkup(category.icon, category.label),
    children: category.items.map(entry => {
      const label = entry.label ?? shortLabel(labelOf(entry.command) ?? entry.command);
      return { id: entry.command, command: entry.command, label, icon: iconMarkup(iconNameFor(entry.command), label) };
    }),
  }));
}

/** The default menu, for tests and as the first config. */
export const MARKING_MENU: MenuNode[] = buildMarkingMenu(DEFAULT_MARKING_CONFIG, () => undefined);
