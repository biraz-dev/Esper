import * as THREE from 'three';
import { instanceModels, isInstance } from './instances';
import { eyeClosed, formlessSaid, isObjectVisible } from './object-visibility';

const helpers = new Set(['null', 'lattice', 'symmetry', 'radial', 'field', 'curve', 'circle']);
type Workplane = { position: THREE.Vector3; orientation: THREE.Quaternion };
const upright = (workplane: Workplane) => new THREE.Vector3(0, 1, 0).applyQuaternion(workplane.orientation).normalize();

// How far a branch's lowest shown point stands above the workplane, along its
// upright `normal`; not finite where nothing in the branch can be measured.
function floorHeight(branch: THREE.Mesh[], workplane: Workplane, normal: THREE.Vector3, objects: THREE.Mesh[]): number {
  const point = new THREE.Vector3();
  for (const mesh of branch) mesh.updateWorldMatrix(true, false);
  // Hidden descendants travel with the branch, but cannot hold its visible
  // surfaces above the plane. The render flag also covers hidden ancestors
  // outside a selected child's branch; model flags cover pending visibility.
  const measured = branch.filter(mesh => mesh.visible && isObjectVisible(mesh, objects));
  let bottom = Infinity;
  for (const mesh of measured) {
    if (helpers.has(mesh.userData.kind)) continue;
    const positions = mesh.geometry.getAttribute('position');
    if (!positions) continue;
    const index = mesh.geometry.index;
    for (let i = 0; i < (index?.count ?? positions.count); i++) {
      point.fromBufferAttribute(positions, index ? index.getX(i) : i).applyMatrix4(mesh.matrixWorld);
      bottom = Math.min(bottom, point.sub(workplane.position).dot(normal));
    }
  }
  // Locators have no surface. Use visible origins only when the branch has
  // no visible model vertices; display size never affects plane contact.
  if (!Number.isFinite(bottom)) for (const mesh of measured) {
    if (mesh.userData.kind !== 'null') continue;
    point.setFromMatrixPosition(mesh.matrixWorld);
    bottom = Math.min(bottom, point.sub(workplane.position).dot(normal));
  }
  return bottom;
}

// The editor supplies disjoint hierarchy branches. All model transforms are in
// world space. Translate each branch along the workplane normal until its
// minimum signed vertex distance is zero, preserving its shape and tangent pose.
// `found`, where given, is told whether any branch could be measured at all:
// what notDropped needs for its words, so that a press that moves nothing
// does not measure a large sculpt a second time.
export function dropToFloor(
  branches: THREE.Mesh[][],
  workplane: Workplane,
  objects: THREE.Mesh[] = branches.flat(),
  found?: { measured?: boolean },
): number {
  const normal = upright(workplane);
  const offset = new THREE.Vector3();
  let moved = 0;
  if (found) found.measured = false;
  for (const branch of branches) {
    const bottom = floorHeight(branch, workplane, normal, objects);
    if (found && Number.isFinite(bottom)) found.measured = true;
    // Skip empty geometry and already grounded branches. This also keeps repeat
    // clicks from creating tiny floating-point movements in the undo history.
    if (!Number.isFinite(bottom) || Math.abs(bottom) < 1e-7) continue;
    offset.copy(normal).multiplyScalar(-bottom);
    for (const mesh of branch) {
      mesh.position.add(offset);
      if (!mesh.matrixAutoUpdate) mesh.matrix.setPosition(mesh.position);
      mesh.matrixWorldNeedsUpdate = true;
    }
    moved++;
  }
  return moved;
}

const paths = new Set(['curve', 'circle']);
const cuts = (mesh: THREE.Mesh) => String(mesh.userData.kind).startsWith('sdf-') && ['subtract', 'intersect'].includes(mesh.userData.sdf?.operation);

// The footer's words when dropToFloor moved none of `branches`: on the
// workplane already where anything in them could be measured, or else why
// there is nothing to put down (a Cage whose form could not be made, or a
// linked copy of one, on show, as Contour and Emboss say it first; or nothing
// shown, all hidden; or nothing shown with a surface: a cutter, a path, a
// Lattice standing alone). `selection`: whether they are
// the selection's branches, not the whole scene's (nothing selected).
// `measured`: what dropToFloor found on that press (whether any branch could
// be measured), where the caller has it; left out, they are measured here.
export function notDropped(branches: THREE.Mesh[][], workplane: Workplane, objects: THREE.Mesh[] = branches.flat(), selection = true,
  measured?: boolean): string {
  if (measured === undefined) {
    const normal = upright(workplane);
    measured = branches.some(branch => Number.isFinite(floorHeight(branch, workplane, normal, objects)));
  }
  if (measured) return 'Already on the workplane';
  const rows = branches.flat(), shown = rows.filter(mesh => mesh.visible && isObjectVisible(mesh, objects));
  const formless = formlessSaid(rows.flatMap(mesh => !isInstance(mesh) ? [mesh] : eyeClosed(mesh, objects) ? [] : instanceModels(mesh, objects)), objects);
  return `Nothing to put down: ${formless || (!shown.length ? selection ? 'the selection is hidden' : 'everything is hidden'
    : shown.every(cuts) ? 'a cutter has no surface of its own'
    : shown.every(mesh => paths.has(mesh.userData.kind)) ? 'a path has no surface of its own'
    : selection ? 'the selection shows no surface' : 'nothing shown has a surface')}`;
}
