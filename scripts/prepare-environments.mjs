// The bundled environments (src/public/environments), made from Poly Haven's
// 1k HDRIs (CC0): each brought down to 512 by 256, as Radiance .hdr.
//
//   node scripts/prepare-environments.mjs <folder holding the downloads>
//
// The downloads: https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/1k/<id>_1k.hdr
// for the ids below (or <folder>/<id>/<id>.hdr, as fetched one to a folder).
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { load } from './load-typescript.mjs';

const { decodeRGBE, encodeRGBE, resize } = await load('environment-map');
export const SOURCES = [
  { name: 'studio', id: 'studio_small_09' },
  { name: 'gallery', id: 'ballroom' },
  { name: 'overcast', id: 'cannon' },
];
const folder = process.argv[2];
if (!folder) { console.error('Usage: node scripts/prepare-environments.mjs <folder>'); process.exit(1); }
const out = new URL('../src/public/environments/', import.meta.url);
mkdirSync(out, { recursive: true });
for (const { name, id } of SOURCES) {
  const path = [`${folder}/${id}/${id}.hdr`, `${folder}/${id}_1k.hdr`, `${folder}/${id}.hdr`].find(existsSync);
  if (!path) throw new Error(`${id}: no download in ${folder}`);
  const bytes = encodeRGBE(resize(decodeRGBE(new Uint8Array(readFileSync(path))), 512));
  writeFileSync(new URL(`${name}.hdr`, out), bytes);
  console.log(`${name}.hdr from ${id}: ${(bytes.length / 1024).toFixed(0)} KB`);
}
