import { COMMAND_ICONS, renderIcon } from './graphite-icons';

// The Create sheet's tiles and the command each one runs. A tile shows that
// command's glyph (graphite-icons.ts) above its name; the name stays the
// tile's text, and so its accessible name, as before.
const TILES: [selector: string, command: string][] = [
  ...['sphere', 'cube', 'cone', 'cylinder', 'torus', 'polygon'].map(shape => [`[data-add-sdf="${shape}"]`, `add-sdf-${shape}`] as [string, string]),
  ['[data-add="suzanne"]', 'add-suzanne'], ['[data-add="null"]', 'add-null'], ['#add-panel-cut', 'add-panel-cut'],
  ['#add-lattice', 'add-lattice'], ['#add-field', 'add-field'], ['#add-symmetry', 'add-symmetry'], ['#add-radial', 'add-radial'],
  ['#add-scatter', 'add-scatter'], ['#add-contour', 'contour'], ['#add-relief', 'emboss'], ['#add-instance', 'add-instance'],
  ['#add-curve', 'add-curve'], ['#add-circle', 'add-circle'],
];

/** Puts each Create tile's glyph before its name, in place of the drawing it had. */
export function decorateCreationTiles(root: ParentNode = document) {
  for (const [selector, command] of TILES) {
    const tile = root.querySelector<HTMLButtonElement>(`.creation-tiles ${selector}`), name = COMMAND_ICONS[command];
    if (!tile || !name) continue;
    tile.querySelector(':scope > svg')?.remove();
    // A tile with its name alone (the deformers and repeats): the name into a span of its own.
    if (!tile.querySelector(':scope > span')) {
      const label = document.createElement('span');
      label.append(...Array.from(tile.childNodes));
      tile.append(label);
    }
    tile.insertAdjacentHTML('afterbegin', renderIcon(name, { size: 24 }));
  }
}
