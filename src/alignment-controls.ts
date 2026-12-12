import type { Mesh } from 'three';
import { alignObjects, alignmentRoots, type AlignmentAxis, type AlignmentMode } from './alignment';
import './alignment.css';

type Options = {
  withGeometry?: (action: () => void) => void;
  getSelected: () => Mesh[]; getObjects: () => Mesh[]; isBusy: () => boolean;
  onStart: () => void; onChange: () => void; onEnd: () => void;
  report: (message: string) => void;
};

export function createAlignmentControls(options: Options, parent = document.querySelector('header')!) {
  const container = document.createElement('div'); container.className = 'alignment-controls';
  container.innerHTML = `<button id="align-objects" type="button" aria-expanded="false" aria-controls="alignment-menu">Align</button>
    <div id="alignment-menu" role="group" aria-label="3D alignment" hidden>
      <small>Align selection bounds · Global axes</small>
      <div class="alignment-grid"></div>
      <small>Parents and selected children move together as one branch.</small>
    </div>`;
  parent.append(container);
  const toggle = container.querySelector<HTMLButtonElement>('#align-objects')!;
  const menu = container.querySelector<HTMLElement>('#alignment-menu')!;
  const grid = container.querySelector('.alignment-grid')!;
  let applicableBefore = false;
  const descriptions = { x: ['Left', 'Center', 'Right'], y: ['Bottom', 'Center', 'Top'], z: ['Minimum', 'Center', 'Maximum'] };
  for (const axis of ['x', 'y', 'z'] as const) {
    const label = document.createElement('span'); label.textContent = axis.toUpperCase(); grid.append(label);
    for (const [index, mode] of (['min', 'center', 'max'] as const).entries()) {
      const button = document.createElement('button'); button.type = 'button';
      button.textContent = descriptions[axis][index]; button.dataset.alignAxis = axis; button.dataset.alignMode = mode;
      button.setAttribute('aria-label', `Align ${mode === 'min' ? 'minimum' : mode === 'max' ? 'maximum' : 'center'} ${axis.toUpperCase()}`);
      button.onclick = () => {
        if (options.isBusy() || alignmentRoots(options.getSelected(), options.getObjects()).length < 2) { sync(); return; }
        const apply = () => {
          options.onStart();
          const moved = alignObjects(options.getSelected(), options.getObjects(), axis as AlignmentAxis, mode as AlignmentMode);
          if (moved) options.onChange();
          options.onEnd();
          options.report(moved ? `Aligned ${axis.toUpperCase()} ${mode === 'center' ? 'centers' : mode === 'min' ? 'minimum bounds' : 'maximum bounds'}.` : 'The selection is already aligned.');
          sync();
        };
        if (options.withGeometry) options.withGeometry(apply); else apply();
      };
      grid.append(button);
    }
  }
  toggle.onclick = () => { menu.hidden = !menu.hidden; toggle.setAttribute('aria-expanded', String(!menu.hidden)); };
  function sync() {
    const applicable = alignmentRoots(options.getSelected(), options.getObjects()).length >= 2;
    const valid = !options.isBusy() && applicable;
    container.hidden = !applicable;
    if (applicable && !applicableBefore) { menu.hidden = false; toggle.setAttribute('aria-expanded', 'true'); }
    applicableBefore = applicable;
    toggle.disabled = !valid;
    toggle.title = valid ? 'Align selected branches by their world-space bounds' : 'Select two or more independent objects or branches to align';
    for (const button of Array.from(grid.querySelectorAll('button'))) button.disabled = !valid;
  }
  sync();
  return { sync, dispose() { container.remove(); } };
}
