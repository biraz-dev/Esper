// The Rust module out of memory, for tests, without gigabytes. As built, its memory may grow to 2 GiB (the memory
// section's maximum, scripts/build-wasm.mjs). No mesh was found that fills that in Mesh Master or in the Hollower,
// which take two million triangles at the most. Measured on 23 December, the real workers on the module as built: six
// meshes of 1,989,160 to 1,997,120 triangles left Mesh Master's module at 1,091 to 1,441 MiB (a ball plain, rough,
// folded, and folded hard; two balls crossing; 1,232 small balls), and the ball, plain and folded, left the Hollower's
// at 701 and 1,029 MiB. No allocation was refused in any of the eight. So a module runs out where the browser will not
// let its memory grow that far, as on a computer short of memory, or where a fault in its own code uses the memory up.
// Here a copy of the module is given a lower ceiling, the same code with less room: a mesh of tens of thousands of
// triangles then fills it, and what it asks for past the ceiling is refused as it is in the page. Or a module that is
// working is filled: every block its own allocator can still give taken, up to its ceiling.
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { moduleURL } from './load-typescript.mjs';

const built = readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url));
const PAGE = 65536;

/** The module with its memory's ceiling set to `mebibytes` (written in the bytes the 2 GiB took, so nothing else in
 * the module moves). */
export function moduleWithCeiling(mebibytes) {
  const bytes = Uint8Array.from(built), pages = mebibytes * 1048576 / PAGE;
  const leb = at => { let value = 0, shift = 0, byte; do { byte = bytes[at++]; value += (byte & 0x7f) * 2 ** shift; shift += 7; } while (byte & 0x80); return [value, at]; };
  for (let at = 8; at < bytes.length;) {
    const [size, start] = leb(at + 1);
    if (bytes[at] === 5) {
      let [count, p] = leb(start);
      if (count !== 1 || !(bytes[p] & 1)) throw new Error('The module has no single memory with a ceiling to lower.');
      [, p] = leb(p + 1);
      const [ceiling, end] = leb(p), length = end - p;
      if (!(pages < ceiling) || pages >= 2 ** (7 * length)) throw new Error(`A ceiling of ${pages} pages cannot stand for ${ceiling} in ${length} bytes.`);
      for (let k = 0; k < length; k++) bytes[p + k] = (pages >> 7 * k & 0x7f) | (k < length - 1 ? 0x80 : 0);
      return new WebAssembly.Module(bytes);
    }
    at = start + size;
  }
  throw new Error('The module has no memory section.');
}

/** `wasm`'s memory used up, by its own allocator (which grows it to its ceiling as it goes): every block it can give
 * taken, the largest first. Returns how to give them back, room and all. (Only for a module with a low ceiling.) */
export function fillMemory(wasm) {
  const taken = [];
  for (let bytes = 1 << 20; bytes >= 8; bytes >>= 1) for (let pointer; (pointer = wasm.nv_alloc(bytes));) taken.push([pointer, bytes]);
  return () => { for (const [pointer, bytes] of taken) wasm.nv_free(pointer, bytes); };
}

/** A ball of `radius` as export writes triangles (nine numbers each): 20 × (detail + 1)² of them. */
export function ball(detail, radius = 1) {
  return Float32Array.from(new THREE.IcosahedronGeometry(radius, detail).getAttribute('position').array);
}

/** A fresh copy of the worker in src/<name>.ts on this thread, as the page starts a fresh worker for each opening of a
 * panel. It shares the modules it imports with the test (the registered geometry module among them); `self` is faked
 * as it loads, and what it posts goes to `post`. Its scope, whose `onmessage` takes requests. */
let copies = 0;
export async function workerOnThisThread(name, post) {
  const url = await moduleURL(name), code = Buffer.from(url.slice(url.indexOf(',') + 1), 'base64').toString();
  const scope = { onmessage: null, postMessage: message => post(message) }, previous = globalThis.self;
  globalThis.self = scope;
  try { await import(`data:text/javascript;base64,${Buffer.from(`${code}\n// copy ${++copies}`).toString('base64')}`); }
  finally { globalThis.self = previous; }
  return scope;
}
