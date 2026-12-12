import type * as THREE from 'three';

// The view's Guides switch: whether what only guides the work (and is no
// part of the form) is drawn and picked: nulls' crosses, cutters' frames
// (sdf-guide.ts), lattice cages, symmetry planes, Fields and paths. With
// the grid off too, the view shows the form alone ("Form only", main.ts).
let shown = true;

export const guidesShown = () => shown;
export function setGuidesShown(value: boolean) { shown = value; }

/** An object that only guides: drawn for the work's sake, no part of the form. */
export function isGuideObject(object: THREE.Object3D): boolean {
  const kind = object.userData.kind;
  return kind === 'null' || kind === 'lattice' || kind === 'symmetry' || kind === 'field' || kind === 'curve' || kind === 'circle';
}

/** Hides the guides among `objects` for the draws that follow; the caller
 * shows what is returned again once they are done (visibility itself is the
 * scene's state, read by picking and by tools, and stays as it is). A null
 * hides its cross and a mood board's frame, not the board's pictures. */
export function hideGuideObjects(objects: readonly THREE.Object3D[]): THREE.Object3D[] {
  const hidden: THREE.Object3D[] = [];
  if (shown) return hidden;
  for (const object of objects) {
    if (!object.visible || !isGuideObject(object)) continue;
    if (object.userData.kind === 'null') {
      for (const child of object.children) if (child.visible && (child.userData.locatorDisplay || child.name === 'Board frame')) { child.visible = false; hidden.push(child); }
    } else { object.visible = false; hidden.push(object); }
  }
  return hidden;
}
