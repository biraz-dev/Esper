import * as THREE from 'three';
import { primitiveBounds } from './sdf-primitives';
import { sourceGeometry } from './modifiers';
import { isLocator } from './locator';
import { withDescendants } from './hierarchy';
import { isModifier } from './modifier-objects';
import { isInstance } from './instances';
import { isObjectHidden } from './object-visibility';
import { isSDF, normalizeSDF } from './sdf';
import { sdfAssemblies } from './sdf-scope';
import { isCage, isGridShape, isGridShapeKind } from './grid-shape';
import { cageBounds } from './cage-volumes';

/**
 * An object's own extent along its local axes, before its scale: what the
 * Size channel measures (channel-math.ts), so turning the object never
 * changes it. SDF shapes measure their own bounds, a lattice its unit cage,
 * a Field its sphere of influence, meshes and converted meshes their source
 * geometry. Null for what has no extent of its own: a null (its scale is
 * only its display), a path, a mirror or array helper, an empty mesh.
 */
export function localExtent(object: THREE.Mesh): THREE.Vector3 | null {
  const kind = String(object.userData.kind ?? '');
  if (isLocator(object) || ['symmetry', 'radial', 'curve', 'circle', 'scatter'].includes(kind)) return null;
  if (kind === 'lattice') return new THREE.Vector3(1, 1, 1);
  if (kind === 'field') {
    const radius = Number(object.userData.field?.radius ?? 1.25);
    return Number.isFinite(radius) && radius > 0 ? new THREE.Vector3().setScalar(2 * radius) : null;
  }
  let size: THREE.Vector3;
  if (isCage(object)) {
    const bounds = cageBounds(object);
    if (bounds.isEmpty()) return null;
    size = bounds.getSize(new THREE.Vector3());
  } else if (kind.startsWith('sdf-') && !isGridShapeKind(kind)) {
    try { size = primitiveBounds(kind, object.userData.sdf).getSize(new THREE.Vector3()); } catch { return null; }
  } else {
    const geometry = sourceGeometry(object), position = geometry?.getAttribute('position');
    if (!position?.count) return null;
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    size = geometry.boundingBox!.getSize(new THREE.Vector3());
  }
  return size.toArray().every(Number.isFinite) ? size : null;
}

/**
 * What a new Lattice or Field is fitted to (addModifier in main.ts): the box,
 * in the frame `toFrame` takes world space to, about the models of `roots`'
 * branches, and the widest blend among their shapes. An SDF counts by its
 * own extent, not its displayed surface (empty for a buried shape, already
 * bent by an earlier lattice); a cutter not at all, as cutters only take
 * material away and the shapes they cut bound the result; a mesh by its
 * surface. Helpers and nulls have none, and a linked copy beneath a root
 * follows its source's deformation: its own placement must not pull the
 * cage away from the mesh that defines it. What is hidden (its own eye or
 * an ancestor's closed) takes no part: a hidden shape or mesh stretched the
 * cage, and a hidden cutter was taken for a solid. With nothing shown to
 * fit, it is fitted to what the branches hold, cutters left out, as a cage
 * for shapes still hidden was. One isolated out of view counts.
 */
export function modifierFit(roots: THREE.Mesh[], objects: THREE.Mesh[], toFrame: THREE.Matrix4): { bounds: THREE.Box3; blend: number } {
  const held = sdfAssemblies(objects.filter(isSDF), objects);
  const cuts = (mesh: THREE.Mesh) => normalizeSDF(mesh.userData.sdf).operation !== 'union' || held.has(mesh);
  const branch = withDescendants(roots, objects);
  const fit = (targets: THREE.Mesh[]) => {
    const bounds = new THREE.Box3(), point = new THREE.Vector3();
    let blend = 0;
    for (const target of targets) {
      if (isModifier(target) || isLocator(target)) continue;
      if (isInstance(target) && !roots.includes(target)) continue;
      target.updateWorldMatrix(true, false);
      if (isSDF(target)) {
        const sdf = normalizeSDF(target.userData.sdf);
        if (cuts(target)) continue;
        const local = isCage(target) ? cageBounds(target) : isGridShape(target)
          ? (sourceGeometry(target).boundingBox ?? (sourceGeometry(target).computeBoundingBox(), sourceGeometry(target).boundingBox!))
          : primitiveBounds(target.userData.kind, target.userData.sdf);
        if (local.isEmpty()) continue;
        for (let corner = 0; corner < 8; corner++) {
          bounds.expandByPoint(point.set(corner & 1 ? local.max.x : local.min.x, corner & 2 ? local.max.y : local.min.y, corner & 4 ? local.max.z : local.min.z)
            .applyMatrix4(target.matrixWorld).applyMatrix4(toFrame));
        }
        blend = Math.max(blend, sdf.blend);
        continue;
      }
      const positions = target.geometry.getAttribute('position');
      for (let i = 0; i < positions.count; i++) {
        bounds.expandByPoint(point.fromBufferAttribute(positions, i).applyMatrix4(target.matrixWorld).applyMatrix4(toFrame));
      }
    }
    return { bounds, blend };
  };
  const shown = fit(branch.filter(target => !isObjectHidden(target, objects)));
  return shown.bounds.isEmpty() ? fit(branch) : shown;
}
