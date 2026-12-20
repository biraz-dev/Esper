import * as THREE from 'three';
import { parentOf, withDescendants } from './hierarchy';
import { sourceGeometry } from './modifiers';
import { isCage, isGridShape } from './grid-shape';
import { cageBounds } from './cage-volumes';
import { primitiveBounds } from './sdf-primitives';

export type AlignmentAxis = 'x' | 'y' | 'z';
export type AlignmentMode = 'min' | 'center' | 'max';
const helpers = new Set(['null', 'lattice', 'symmetry', 'radial', 'field', 'curve', 'circle']);

// Selecting a parent and its child still denotes one movable hierarchy branch.
// The scene keeps model transforms in world space, so descendants travel once.
export function alignmentRoots(selected: THREE.Mesh[], objects: THREE.Mesh[]): THREE.Mesh[] {
  const unique = new Set(selected.filter(object => objects.includes(object)));
  return [...unique].filter(object => {
    const visited = new Set<THREE.Mesh>([object]);
    for (let parent = parentOf(object, objects); parent; parent = parentOf(parent, objects)) {
      if (visited.has(parent) || unique.has(parent)) return false;
      visited.add(parent);
    }
    return true;
  });
}

function branchInterval(branch: THREE.Mesh[], axis: AlignmentAxis): [number, number] | null {
  // Hidden children still travel with their parent, but do not enlarge its
  // displayed bounds. An explicitly selected hidden root remains editable.
  const measured = branch.filter((object, index) => index === 0 || object.visible);
  const row = { x: 0, y: 1, z: 2 }[axis];
  let min = Infinity, max = -Infinity;
  const include = (coordinate: number) => {
    if (Number.isFinite(coordinate)) { min = Math.min(min, coordinate); max = Math.max(max, coordinate); }
  };
  // A buried SDF operand or a negative cutter can have no visible triangles.
  const unshown: THREE.Mesh[] = [];
  for (const object of measured) {
    object.updateWorldMatrix(true, false);
    if (helpers.has(object.userData.kind)) continue;
    const e = object.matrixWorld.elements, positions = object.geometry.getAttribute('position');
    const index = object.geometry.index, count = index?.count ?? positions?.count ?? 0;
    for (let i = 0; i < count; i++) {
      const vertex = index ? index.getX(i) : i;
      include(e[row] * positions.getX(vertex) + e[row + 4] * positions.getY(vertex) + e[row + 8] * positions.getZ(vertex) + e[row + 12]);
    }
    if (!count && String(object.userData.kind).startsWith('sdf-')) unshown.push(object);
  }
  // The root's explicit editable shape stays usable for alignment (a cutter or a
  // buried shape picked on its own). Below it, a shown cutter has no surface of
  // its own and its box is not the form it cuts (a Line cut's reaches far past
  // it), so other members' boxes count only where nothing in the branch shows a
  // surface: a group whose shown shapes all cut.
  const surface = Number.isFinite(min);
  for (const object of unshown) {
    if (surface && object !== branch[0]) continue;
    const geometry = sourceGeometry(object);
    if (isGridShape(object) && !geometry.boundingBox) geometry.computeBoundingBox();
    const bounds = isCage(object) ? cageBounds(object) : isGridShape(object) ? geometry.boundingBox?.clone()
      : primitiveBounds(object.userData.kind, object.userData.sdf);
    if (bounds && !bounds.isEmpty()) {
      bounds.applyMatrix4(object.matrixWorld); include(bounds.min[axis]); include(bounds.max[axis]);
    }
  }
  // A helper without model descendants aligns by its origin, never by display
  // size. Guides, outlines and transform gizmos are not model bounds.
  if (!Number.isFinite(min)) for (const object of measured) include(object.matrixWorld.elements[row + 12]);
  return Number.isFinite(min) ? [min, max] : null;
}

// Min/max use the outermost selection bound; Center uses its bounding midpoint.
// Only translation on the chosen global axis changes. Geometry, pivots, shear,
// rotation, scale, and hierarchy remain intact.
export function alignObjects(
  selected: THREE.Mesh[], objects: THREE.Mesh[], axis: AlignmentAxis, mode: AlignmentMode,
): number {
  if (!['x', 'y', 'z'].includes(axis) || !['min', 'center', 'max'].includes(mode)) return 0;
  const branches = alignmentRoots(selected, objects).map(root => withDescendants([root], objects))
    .map(branch => ({ branch, interval: branchInterval(branch, axis) }))
    .filter((entry): entry is { branch: THREE.Mesh[]; interval: [number, number] } => entry.interval !== null);
  if (branches.length < 2) return 0;
  const low = Math.min(...branches.map(entry => entry.interval[0]));
  const high = Math.max(...branches.map(entry => entry.interval[1]));
  const destination = mode === 'min' ? low : mode === 'max' ? high : low + (high - low) / 2;
  let moved = 0;
  for (const { branch, interval } of branches) {
    const anchor = mode === 'min' ? interval[0] : mode === 'max' ? interval[1] : interval[0] + (interval[1] - interval[0]) / 2;
    const delta = destination - anchor;
    const tolerance = Math.max(1e-9, Number.EPSILON * Math.max(Math.abs(destination), Math.abs(anchor)) * 8);
    if (!Number.isFinite(delta) || Math.abs(delta) <= tolerance) continue;
    for (const object of branch) {
      object.position[axis] += delta;
      if (object.matrixAutoUpdate) object.updateMatrix(); else object.matrix.setPosition(object.position);
      object.matrixWorldNeedsUpdate = true;
    }
    moved++;
  }
  return moved;
}
