import type { BufferGeometry } from 'three';
import type { MeshRepairReport } from './mesh-repair';

export type MeshRepairSource = { original: BufferGeometry; report: MeshRepairReport };
const repairs = new WeakMap<BufferGeometry, MeshRepairSource>();

// Source buffers are immutable, like the rest of the editor's geometry. Keep
// provenance outside Object3D.userData so clipboard clones never JSON-encode it.
export function markRepairedGeometry(repaired: BufferGeometry, original: BufferGeometry, report: MeshRepairReport): void {
  const first = repairs.get(repaired) ?? repairs.get(original);
  repairs.set(repaired, { original: first?.original ?? original, report: structuredClone(report) });
}

export function repairSource(geometry: BufferGeometry): MeshRepairSource | undefined {
  const source = repairs.get(geometry);
  return source ? { original: source.original, report: structuredClone(source.report) } : undefined;
}
