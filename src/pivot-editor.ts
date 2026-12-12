import * as THREE from 'three';
import { centerPivot, pivotData, setWorldPivot, worldPivotPosition, worldPivotQuaternion, type PivotData } from './pivot';
import { boxHoldsPage } from './box-presses';

export function createPivotEditor(options: {
  withGeometry?: (action: () => void) => void;
  getSelected: () => THREE.Mesh[]; canEdit: () => boolean;
  onSelectionChange: () => void; onStart: () => void; onEnd: () => void;
}) {
  const button = document.querySelector<HTMLButtonElement>('#edit-pivot')!;
  const reset = document.querySelector<HTMLButtonElement>('#center-pivot')!;
  const target = new THREE.Mesh(new THREE.BufferGeometry());
  target.name = 'Object pivot';
  let owner: THREE.Mesh | null = null;
  let before: PivotData | null = null;
  function syncTarget() {
    if (!owner) return;
    target.position.copy(worldPivotPosition(owner));
    target.quaternion.copy(worldPivotQuaternion(owner));
    target.scale.setScalar(1);
    target.userData = { pivotOwner: owner.uuid, componentOrientation: target.quaternion.toArray() };
    target.updateMatrix();
  }
  function activate(object: THREE.Mesh | null, notify = true) {
    owner = object; before = null; syncTarget();
    button.setAttribute('aria-pressed', String(!!owner));
    button.textContent = owner ? 'Finish pivot' : 'Edit pivot';
    if (notify) options.onSelectionChange();
  }
  button.onclick = () => {
    if (!options.canEdit()) return;
    const selected = options.getSelected();
    if (owner) activate(null);
    else if (selected.length === 1) activate(selected[0]);
  };
  reset.onclick = () => {
    if (!options.canEdit() || options.getSelected().length !== 1) return;
    const apply = () => { options.onStart(); centerPivot(options.getSelected()[0]); syncTarget(); options.onSelectionChange(); options.onEnd(); };
    if (options.withGeometry) options.withGeometry(apply); else apply();
  };
  // (Not an Escape typed in a field or a box, nor one while a box that holds the page is open, Hotkeys or the rename
  // box: that one is the box's, which closes it, though the focus has fallen from it to the page, as it does when
  // Hotkeys redraws its rows.)
  window.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !owner || !options.canEdit() ||
      (event.target as HTMLElement).closest('input, select, textarea, dialog, [contenteditable="true"]') || boxHoldsPage()) return;
    event.preventDefault(); event.stopImmediatePropagation(); activate(null);
  }, true);
  return {
    get editing() { return !!owner; },
    get selection() { return owner?.uuid ?? null; },
    get targets() { return owner ? [target] : []; },
    restore(object: THREE.Mesh) { activate(object); },
    /** Puts the pivot's handle back on the pivot once its shape has been moved by other means (Drop to Floor). */
    reseat() { syncTarget(); },
    clearSelection(notify = true) { activate(null, notify); },
    beginTransform() { if (owner) before = structuredClone(pivotData(owner)); },
    endTransform() { before = null; },
    cancelTransform() { if (owner && before) { owner.userData.pivot = structuredClone(before); syncTarget(); } },
    applyTransforms() {
      if (!owner) return;
      if (worldPivotPosition(owner).distanceToSquared(target.position) < 1e-20 && worldPivotQuaternion(owner).angleTo(target.quaternion) < 1e-10) return;
      setWorldPivot(owner, target.position, target.quaternion);
      target.userData.componentOrientation = target.quaternion.toArray();
    },
    sync() {
      const selected = options.getSelected(), single = selected.length === 1;
      if (single) selected[0].updateWorldMatrix(true, false);
      const invertible = single && Math.abs(selected[0].matrixWorld.determinant()) >= 1e-12;
      reset.disabled = !single || !options.canEdit();
      button.disabled = reset.disabled || !invertible;
      button.title = single && !invertible ? 'Restore nonzero scale before editing the pivot'
        : 'Edit pivot position and orientation without moving geometry';
    },
  };
}
