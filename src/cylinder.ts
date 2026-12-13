import * as THREE from 'three';

export interface CylinderParameters {
  topRadius: number;
  bottomRadius: number;
  height: number;
  facets: number;
  topBevel: number;
  bottomBevel: number;
  sweep: number;
}

/** In millimetres, as a new SDF cylinder (sdf-primitives.ts NEW_PRIMITIVE_SIZES): 40 mm across and 50 mm tall. */
export const DEFAULT_CYLINDER: CylinderParameters = {
  topRadius: 20, bottomRadius: 20, height: 50,
  facets: 48, topBevel: 0, bottomBevel: 0, sweep: 360,
};

export function normalizeCylinderParameters(value: Partial<CylinderParameters>): CylinderParameters {
  const clamp = (key: keyof CylinderParameters, min: number, max: number) => {
    const number = value[key] ?? DEFAULT_CYLINDER[key];
    return Math.min(max, Math.max(min, Number.isFinite(number) ? number : DEFAULT_CYLINDER[key]));
  };
  // Zero is a cone tip; tiny positive radii must remain representable in f32.
  const radius = (number: number) => number > 0 ? Math.max(0.0001, number) : 0;
  const topRadius = radius(clamp('topRadius', 0, 100));
  let bottomRadius = radius(clamp('bottomRadius', 0, 100));
  if (topRadius === 0 && bottomRadius === 0) bottomRadius = 0.01;
  const height = clamp('height', 0.01, 100);
  return {
    topRadius, bottomRadius, height,
    facets: Math.round(clamp('facets', 3, 128)),
    topBevel: clamp('topBevel', 0, Math.min(topRadius * 0.95, height * 0.45)),
    bottomBevel: clamp('bottomBevel', 0, Math.min(bottomRadius * 0.95, height * 0.45)),
    sweep: clamp('sweep', 1, 360),
  };
}

export function getCylinderParameters(object: THREE.Mesh): CylinderParameters | null {
  return object.userData.kind === 'cylinder'
    ? { ...DEFAULT_CYLINDER, ...object.userData.cylinder } : null;
}

type Arguments = [number, number, number, number, number, number, number];
export interface CylinderWasm {
  memory: WebAssembly.Memory;
  cylinder_create(...args: Arguments): number;
  cylinder_float_count(...args: Arguments): number;
  cylinder_free(pointer: number, length: number): void;
}

export function createCylinderGeometry(wasm: CylinderWasm, parameters: CylinderParameters): THREE.BufferGeometry {
  const p = normalizeCylinderParameters(parameters);
  const args: Arguments = [p.topRadius, p.bottomRadius, p.height, p.facets, p.topBevel, p.bottomBevel, p.sweep];
  const count = wasm.cylinder_float_count(...args);
  const pointer = wasm.cylinder_create(...args);
  if (!pointer || !count) throw new Error('Rust could not create the cylinder');
  let vertices: Float32Array;
  try {
    vertices = new Float32Array(wasm.memory.buffer, pointer, count).slice();
  } finally {
    wasm.cylinder_free(pointer, count);
  }
  const buffer = new THREE.InterleavedBuffer(vertices, 6);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.InterleavedBufferAttribute(buffer, 3, 0));
  geometry.setAttribute('normal', new THREE.InterleavedBufferAttribute(buffer, 3, 3));
  geometry.computeBoundingSphere();
  return geometry;
}
