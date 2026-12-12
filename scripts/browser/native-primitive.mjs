import { expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { binarySTL } from '../volume-experiment-fixtures.mjs';

let kernel;
// Legacy primitive projects remain supported. Exercise the same closed Rust
// sources through STL import now that their creation buttons have been removed.
export async function importNativePrimitive(page, kind, name = `${kind[0].toUpperCase()}${kind.slice(1)} 1`) {
  kernel ??= WebAssembly.instantiate(await readFile(new URL('../../src/generated/sphere.wasm', import.meta.url)));
  const wasm = (await kernel).instance.exports, index = ['sphere', 'cube', 'cylinder'].indexOf(kind);
  if (index < 0) throw new Error(`Unknown native test fixture: ${kind}`);
  const pointer = wasm.primitive_create(index);
  let vertices;
  try { vertices = new Float32Array(wasm.memory.buffer, pointer, wasm.primitive_float_count(index)).slice(); }
  finally { wasm.primitive_free(pointer, index); }
  const positions = Float32Array.from({ length: vertices.length / 2 }, (_, i) => vertices[Math.floor(i / 3) * 6 + i % 3]);
  await page.locator('#stl-file').setInputFiles({ name: `${name}.stl`, mimeType: 'model/stl', buffer: binarySTL(positions) });
  await expect(page.locator('#object-list button[data-object-id]').filter({ hasText: name })).toBeVisible();
  await expect(page.locator('#viewport')).toHaveAttribute('data-sdf-busy', 'false');
}
