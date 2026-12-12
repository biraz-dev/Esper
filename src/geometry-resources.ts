import type { BufferGeometry, Mesh } from 'three';
import { retireGeometry } from './geometry-leases';
import { sourceGeometry } from './modifiers';

// Release GPU buffers after their last live use. dispose() retains CPU arrays,
// so undo/project snapshots can lazily upload them again if restored later.
export function createGeometryResources() {
  let previous = new Set<BufferGeometry>();
  return {
    sync(objects: Mesh[]) {
      const current = new Set<BufferGeometry>();
      for (const object of objects) { current.add(object.geometry); current.add(sourceGeometry(object)); }
      for (const geometry of previous) if (!current.has(geometry)) retireGeometry(geometry);
      previous = current;
    },
    dispose() { previous.forEach(geometry => retireGeometry(geometry)); previous.clear(); },
  };
}
