import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import vm from 'node:vm';

const result = spawnSync('cargo', [
  'build', '--manifest-path', 'rust/Cargo.toml',
  '--target', 'wasm32-unknown-unknown', '--release', '--locked',
], {
  stdio: 'inherit',
  // The distance kernel's budgets assume a two GiB linear-memory ceiling.
  env: { ...process.env, CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS: '-C link-arg=--max-memory=2147483648' },
});
if (result.error) console.error('Rust is required. See README.md for setup.', result.error.message);
if (result.status !== 0) process.exit(result.status ?? 1);
mkdirSync('src/generated', { recursive: true });
const source = 'rust/target/wasm32-unknown-unknown/release/esper_geometry.wasm';
const destination = 'src/generated/sphere.wasm';
// Re-running tests/builds should not reload Vite and erase an in-progress scene
// when the compiled Wasm has not changed.
if (!existsSync(destination) || !readFileSync(source).equals(readFileSync(destination))) copyFileSync(source, destination);

// The cage engine (cage/, the lab's crate) is a module of its own, built without
// its optional project parts: cage.wasm with WebAssembly SIMD, and cage-plain.wasm
// for where SIMD is missing. Each build keeps a target folder of its own, so that
// neither undoes the other's work, and its flags replace any from outside.
for (const [name, flags] of [['cage', '-C target-feature=+simd128'], ['cage-plain', '']]) {
  const target = `cage/target/esper-${name}`;
  const env = { ...process.env, RUSTFLAGS: flags };
  delete env.CARGO_ENCODED_RUSTFLAGS;
  const built = spawnSync('cargo', [
    'build', '--manifest-path', 'cage/Cargo.toml', '--lib',
    '--target', 'wasm32-unknown-unknown', '--release', '--locked', '--target-dir', target,
  ], { stdio: 'inherit', env });
  if (built.status !== 0) process.exit(built.status ?? 1);
  const wasm = `${target}/wasm32-unknown-unknown/release/esper_cage.wasm`, out = `src/generated/${name}.wasm`;
  if (!existsSync(out) || !readFileSync(wasm).equals(readFileSync(out))) copyFileSync(wasm, out);
}

// The cage lab's page-free scripts, for the cage helper (src/cage-worker.ts), and
// its four starting forms, for Add > Cage. The scripts (cage.js, subdivision.js,
// surface-cage.js, junction-blend.js, edge-slide.js for the Slide tool's rails, and
// project-file.js's project reader) are
// wrapped word for word in a function that makes a fresh set of them, as each
// set holds one engine at a time; src/cage-module.ts says what of them the
// helper calls. The rest of project-file.js, the lab's checkpoints, is left out:
// it keeps the lab's own page's work in the browser's storage, and opens that
// storage as it loads. The forms are made as the lab's page makes them
// (cage/editor.js, preset): the Curled tentacle and the Rounded box by its
// scripts, the Open handle and the Twin horns from its example files, read by
// its project reader.
const lab = name => readFileSync(`cage/${name}`, 'utf8');
const project = lab('project-file.js'), reader = project.indexOf('\n})();\n') + '\n})();'.length;
if (!project.startsWith('// The project stores') || !project.slice(reader).includes('const CageRecovery=')) {
  console.error('cage/project-file.js: where its project reader ends was not found.');
  process.exit(1);
}
const scripts = [...['cage.js', 'subdivision.js', 'surface-cage.js', 'junction-blend.js', 'edge-slide.js'].map(lab), project.slice(0, reader)].join('\n;\n');
const made = '// Made by scripts/build-wasm.mjs from the cage lab (cage/): change those files, not this one.\n';
const written = (path, text) => { if (!existsSync(path) || readFileSync(path, 'utf8') !== text) writeFileSync(path, text); };
written('src/generated/cage-scripts.js', `${made}export function cageLab() {\n${scripts}\n;\nreturn { Cage, Subdivision, SurfaceCage, JunctionBlend, CageProject, EdgeSlideTool };\n}\n`);
written('src/generated/cage-scripts.d.ts', `${made}import type { CageScripts } from '../cage-module';\n`
  + '/** A fresh set of the lab\'s scripts: each holds one engine at a time. */\nexport declare function cageLab(): CageScripts;\n');
const { Cage, CageProject } = vm.runInNewContext(`${scripts}\n;({ Cage, CageProject })`);
const forms = { curl: Cage.curl(), box: Cage.box(),
  handle: CageProject.read(lab('examples/open-handle.esper')).model, horns: CageProject.read(lab('examples/twin-horns.esper')).model };
written('src/generated/cage-forms.ts', `${made}import type { CageRecord } from '../cage-record';\n\n`
  + `export const CAGE_FORM_RECORDS: Readonly<Record<'curl' | 'box' | 'handle' | 'horns', CageRecord>> = ${JSON.stringify(forms)};\n`);
