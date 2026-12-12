import type { BufferGeometry } from 'three';

// Display snapshots borrow immutable buffers. A modeling owner may retire them
// before the last completed display revision is replaced.
const leases = new WeakMap<BufferGeometry, { count: number; retired: boolean }>();
export function pinGeometry(geometry: BufferGeometry) {
  const state = leases.get(geometry) ?? { count: 0, retired: false };
  state.count++; leases.set(geometry, state);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--state.count === 0) {
      leases.delete(geometry);
      if (state.retired) geometry.dispose();
    }
  };
}
export function retireGeometry(geometry: BufferGeometry) {
  const state = leases.get(geometry);
  if (state) state.retired = true; else geometry.dispose();
}
export const isRetiredGeometry = (geometry: BufferGeometry) => leases.get(geometry)?.retired ?? false;
export function geometryBytes(geometries: Iterable<BufferGeometry>) {
  const arrays = new Set<ArrayBufferLike>();
  for (const geometry of geometries) {
    for (const attribute of Object.values(geometry.attributes)) {
      const data = 'data' in attribute ? attribute.data.array : attribute.array;
      arrays.add(data.buffer);
    }
    if (geometry.index) arrays.add(geometry.index.array.buffer);
  }
  return [...arrays].reduce((sum, array) => sum + array.byteLength, 0);
}
