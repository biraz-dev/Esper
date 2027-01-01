import { readFile } from 'node:fs/promises';
import ts from 'typescript';

// Load the small TypeScript helpers, including their local dependencies, using
// Node's built-in test runner without adding a test-framework dependency.
const modules = new Map();
export async function moduleURL(name) {
  if (modules.has(name)) return modules.get(name);
  const source = await readFile(new URL(`../src/${name}.ts`, import.meta.url), 'utf8');
  let code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
    .replace(/from ['"]three['"]/g, `from '${new URL('../node_modules/three/build/three.module.js', import.meta.url).href}'`)
    .replace(/from ['"]three\/addons\/([^'"]+)['"]/g, (_, path) => `from '${new URL('../node_modules/three/examples/jsm/' + path, import.meta.url).href}'`)
    // A panel's stylesheet is the page's (Vite bundles it); a test has no page to style.
    .replace(/^import ['"]\.\/[^'"]+\.css['"];?$/gm, '');
  for (const match of [...code.matchAll(/from ['"]\.\/([^'"]+)['"]/g)]) {
    code = code.replace(match[0], `from '${await moduleURL(match[1])}'`);
  }
  // (Its address is its whole text, and those of all it imports. Without a name of its own an error thrown in it lists that
  // at every step of where it was: 125 MB, and more than 3 GB of memory before a failing test had said so, 31 December.)
  const url = `data:text/javascript;base64,${Buffer.from(`${code}\n//# sourceURL=${name}.ts`).toString('base64')}`;
  modules.set(name, url);
  return url;
}

// Modules that compute meshes call the Rust geometry module; register one
// instance of the built module before any test module runs.
let core;
async function registerCore() {
  core ??= (async () => {
    const { setGeometryCore } = await import(await moduleURL('geometry-core'));
    const bytes = await readFile(new URL('../src/generated/sphere.wasm', import.meta.url)).catch(() => undefined);
    if (bytes) setGeometryCore((await WebAssembly.instantiate(bytes)).instance.exports);
  })();
  return core;
}
export async function load(name) { await registerCore(); return import(await moduleURL(name)); }
