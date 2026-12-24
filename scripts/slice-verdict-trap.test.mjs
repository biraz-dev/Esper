import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { load } from './load-typescript.mjs';
import { boxTriangles } from './volume-experiment-fixtures.mjs';

// A memory stop (a WebAssembly trap) inside the verdict Export STL asks of a sliced solid it writes (master-verdict.ts
// meshMasterPasses, run in the mesh worker by the writer) was taken as "fails" and the export went on, while the mesh
// worker starts a fresh copy of the Rust module only when a trap reaches it (mesh-worker.ts): so the rest of that
// export, and every later export in the session, ran on the module the trap had left (a heap that never shrinks, and
// whatever the stop left half done). Mesh Master's own worker is replaced when its panel closes, a fresh module with it.
// Now a trap in the verdict counts as "fails", as before, and the module is replaced at once by a fresh copy, which the
// rest of the export runs on: the worker hands the geometry module the way to make one (setGeometryCore's `renew`).
// (Wrong cures this fails: a renewal the worker does not hand over; a verdict that renews only on an error that is not a
// trap, or that lets the trap through, which loses the whole export.)
const { setGeometryCore, getGeometryCore, allocationsRefused } = await load('geometry-core');
// (What the mesh worker asks, to tell whether memory ran out: src/worker-stop.ts.)
const { ranOutOfMemory } = await load('worker-stop');
const { meshMasterPasses } = await load('master-verdict');
const module = new WebAssembly.Module(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)));
const fresh = () => new WebAssembly.Instance(module).exports;

test('a memory stop inside the verdict of a sliced solid leaves a fresh module for the rest of the export', () => {
  const box = boxTriangles(), kept = getGeometryCore();
  try {
    setGeometryCore(fresh(), fresh);
    assert.equal(meshMasterPasses(box), true, 'the box passes on a sound module');
    const made = [], renew = () => { const exports = fresh(); made.push(exports); return exports; };
    const trapping = { ...fresh(), nv_mm_clean() { throw new WebAssembly.RuntimeError('unreachable'); } };
    setGeometryCore(trapping, renew);
    assert.equal(meshMasterPasses(box), false, 'a trap in the verdict counts as failing');
    assert.equal(made.length, 1, 'a fresh module was made');
    assert.ok(getGeometryCore() === made[0], 'and the rest of the export runs on it');
    assert.equal(meshMasterPasses(box), true, 'which judges the box as before');
  } finally { setGeometryCore(kept); }
});

let serial = 0;
async function injected(name, imports) {
  const key = `esper-verdict-trap-test-${++serial}`; globalThis[key] = imports;
  const source = readFileSync(new URL(`../src/${name}.ts`, import.meta.url), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText.replace(/^import .*?;\n/gm, '');
  try { return await import(`data:text/javascript;base64,${Buffer.from(`const {${Object.keys(imports).join(',')}} = globalThis[${JSON.stringify(key)}];\n${code}`).toString('base64')}`); }
  finally { delete globalThis[key]; }
}

test('the mesh worker hands the geometry module the way to start afresh', async () => {
  const set = [], posted = [], scope = { postMessage: message => posted.push(message) };
  globalThis.self = scope;
  try {
    await injected('mesh-worker', { executeMeshTask: () => { throw new Error('not asked'); }, setGeometryCore: (exports, renew) => set.push({ exports, renew }), allocationsRefused, ranOutOfMemory });
    scope.onmessage({ data: { type: 'init', module } });
    assert.equal(set.length, 1, 'the module is set on init');
    assert.equal(typeof set[0].renew, 'function', 'with the way to make a fresh one');
    const again = set[0].renew();
    assert.ok(again && again !== set[0].exports && typeof again.nv_mm_clean === 'function', 'a fresh copy of the same module');
  } finally { delete globalThis.self; }
});
