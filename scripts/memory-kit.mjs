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
import ts from 'typescript';
import { load, moduleURL } from './load-typescript.mjs';

const built = readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url));
const PAGE = 65536;

/** The module with its memory's ceiling set to `mebibytes` (written in the bytes the 2 GiB took, so nothing else in
 * the module moves). */
export const moduleWithCeiling = mebibytes => new WebAssembly.Module(bytesWithCeiling(mebibytes));
/** The same as bytes, for a worker that makes its modules from them (the mesher's, src/sdf-worker.ts); none given: the
 * module as built. */
export function bytesWithCeiling(mebibytes) {
  const bytes = Uint8Array.from(built), pages = mebibytes * 1048576 / PAGE;
  if (mebibytes === undefined) return bytes;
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
      return bytes;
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

/** A Worker, as a client starts one, whose scope `scopeOf(post)` makes on this thread: what the client posts reaches the
 * scope's `onmessage` a moment later, and what the scope posts reaches the client's. A failure that comes out of the
 * scope uncaught reaches the client as the browser sends it: an error on the worker, its message the failure's kind
 * and words after "Uncaught ". `posted`: told every message the scope posts, for a test that reads the answers. */
export const workerClass = (scopeOf, posted = () => {}) => class {
  constructor() {
    this.terminated = false;
    this.scope = scopeOf(data => { posted(data); setTimeout(() => { if (!this.terminated) this.onmessage({ data }); }); });
  }
  postMessage(data) {
    const failed = error => this.onerror?.({ message: `Uncaught ${error.name}: ${error.message}`, preventDefault() {} });
    void this.scope.then(scope => setTimeout(() => {
      if (this.terminated) return;
      // (The mesher's worker answers in its own time: a failure out of it then is not the browser's "error" on the
      // worker, and is left as the browser leaves it, unanswered.)
      try { void Promise.resolve(scope.onmessage({ data })).catch(() => {}); } catch (error) { failed(error); }
    }));
  }
  terminate() { this.terminated = true; }
};
/** The page's mesh helper (src/mesh-worker.ts), the real one, on this thread. */
export const meshHelperOnThisThread = posted => workerClass(post => workerOnThisThread('mesh-worker', post), posted);

/** The mesher's worker (src/sdf-worker.ts), the real one, on this thread: its own code with the modules it imports
 * given as they are, except that it has no helper workers of its own (Node starts none), so it meshes alone. Vite's
 * ?worker import inside its helpers' file needs the bundler, so its imports are handed to it rather than loaded. */
let meshers = 0;
export function mesherOnThisThread(posted) {
  const imports = (async () => ({
    ...await load('sdf-job'), ...await load('sdf-job-executor'), ...await load('volume-wasi'), ...await load('volume-kernel'), ...await load('volume'),
    ...await load('kept-sources'), ...await load('grid-store'), ...await load('matrix-job'), ...await load('geometry-core'), ...await load('worker-stop'),
    createChunkHelpers: () => null,
  }))();
  return workerClass(async post => {
    const given = await imports, key = `esper-mesher-on-this-thread-${++meshers}`;
    const source = readFileSync(new URL('../src/sdf-worker.ts', import.meta.url), 'utf8');
    const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText.replace(/^import .*?;\n/gm, '');
    // (Only the names it imports, so that nothing else of those modules can stand in its way.)
    const names = [...source.matchAll(/^import \{([^}]*)\} from /gm)].flatMap(([, list]) => list.split(',').map(name => name.trim()).filter(name => name && !name.startsWith('type ')));
    const scope = { onmessage: null, onmessageerror: null, postMessage: message => post(message) }, previous = globalThis.self;
    globalThis[key] = given; globalThis.self = scope;
    try { await import(`data:text/javascript;base64,${Buffer.from(`const {${names.join(',')}} = globalThis[${JSON.stringify(key)}];\n${code}\n// ${key}`).toString('base64')}`); }
    finally { globalThis.self = previous; delete globalThis[key]; }
    return scope;
  }, posted);
}
