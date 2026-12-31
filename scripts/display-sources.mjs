// The GPU display's programs as the page would hand them to the graphics card (src/sdf-raymarch.ts): the general ones and
// each group's own, for unbent, bent, large and converted groups. For proving that a change leaves the plain programs
// alone, to the byte:
//
//   node scripts/display-sources.mjs <commit> [define]
//
// builds them from <commit>'s src (taken from git into a temporary folder) and from the src here, and says whether each is
// the same once the lines between `#ifdef MATRIX_HELD` and its `#endif` are taken out of the ones here (Matrix's look along
// a pull, which only its own variant program defines), or those of another define named (SOFT_TINT: a soft selection's
// gradient, against a commit from before it). (Against a commit from before each picture had a program of its own, every
// text is another.) It needs the Wasm built (npm run wasm). Many tests use the same sources, and the stand-in renderer and
// clock below.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** `source` as the graphics card's compiler reads it with `name` not defined: without the lines from each
 * `#ifdef name` to its `#endif` (with an `#else`, its other half kept). */
export function withoutDefine(source, name) {
  const kept = [];
  // (depth: how many conditionals deep inside the one being taken out; 0 outside it. half: which half of it.)
  let depth = 0, half = 'if';
  for (const line of source.split('\n')) {
    const word = line.trim();
    if (!depth) { if (word === `#ifdef ${name}`) { depth = 1; half = 'if'; } else kept.push(line); continue; }
    if (/^#\s*if/.test(word)) depth++;
    else if (/^#\s*endif/.test(word)) depth--;
    else if (depth === 1 && /^#\s*else/.test(word)) half = 'else';
    else if (half === 'else') kept.push(line);
  }
  return kept.join('\n');
}

/** `source` as the graphics card's compiler reads it with `defines` (an object of names) set: without the lines of every
 * `#ifdef`, `#ifndef` or `#if` (over `defined(NAME)`, all the display's text has) that does not hold, nor those directives. */
export function asCompiled(source, defines) {
  const set = new Set(Object.keys(defines)), kept = [], on = [];
  for (const line of source.split('\n')) {
    const [, word, rest = ''] = /^\s*#\s*(\w+)\s*(.*?)\s*$/.exec(line) ?? [], name = rest.split(/\s/)[0];
    if (word === 'ifdef' || word === 'ifndef') on.push(set.has(name) === (word === 'ifdef'));
    else if (word === 'if') on.push(!!new Function('defined', `return ${rest.replace(/defined\s*\(\s*(\w+)\s*\)/g, 'defined("$1")')}`)(asked => set.has(asked)));
    else if (word === 'else') on.push(!on.pop());
    else if (word === 'endif') on.pop();
    else if (on.every(Boolean)) { if (word === 'define') set.add(name); kept.push(line); }
  }
  return kept.join('\n');
}

/** The textures a program reads, as the graphics card counts them: those its main reaches, in the text its compiler reads. */
export function texturesRead(text) {
  const bare = text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, ''), bodies = new Map(), read = new Set();
  const samplers = new Set([...bare.matchAll(/^\s*uniform\s+(?:highp\s+)?sampler[23]D\s+(\w+)\s*;/gm)].map(([, name]) => name));
  if (samplers.size !== [...bare.matchAll(/\buniform\b[^;]*\bsampler/g)].length) throw new Error('A texture is not declared by itself, or twice');
  const macros = new Map([...bare.matchAll(/^\s*#\s*define\s+(\w+)(?:\([^)]*\))?\s+(.*)$/gm)].map(([, name, value]) => [name, value]));
  // (Its functions: a name, its parameters, and what stands between its braces. One name may stand for several.)
  let depth = 0, head = '', from = 0;
  for (let i = 0; i < bare.length; i++) {
    if (bare[i] === '{' && depth++ === 0) { head = bare.slice(from, i); from = i; }
    else if (bare[i] === '}' && --depth === 0) { const name = /(\w+)\s*\([^()]*\)\s*$/.exec(head)?.[1]; if (name) bodies.set(name, `${bodies.get(name) ?? ''}\n${bare.slice(from, i)}`); from = i + 1; }
  }
  const reached = new Set(['main']);
  for (const name of reached) for (const [, word, called] of (bodies.get(name) ?? macros.get(name)).matchAll(/([A-Za-z_]\w*)\s*(\()?/g)) {
    if (samplers.has(word)) read.add(word); else if (macros.has(word) || called && bodies.has(word)) reached.add(word);
  }
  return [...read];
}

/** The code of `source` alone, without its comments and its layout: for a digest that only a change to what is drawn alters. */
export const codeOf = source => source.replace(/\/\/[^\n]*/g, '').split('\n').map(line => line.trim().replace(/\s+/g, ' ')).filter(Boolean).join('\n');

/** What one of the display's programs is, by its defines (src/sdf-raymarch.ts materialFor): whose ('general', or a group's
 * 'own'), for which groups ('bent', 'large'), and the picture it draws where that is not the colour. */
export function programName({ defines }) {
  const picture = Object.keys(defines).filter(name => /_PASS$|^MATRIX_HELD$|^SOFT_TINT$/.test(name));
  return ['ESPER_SDF_COMPILED' in defines ? 'own' : 'general', ...('WARPED' in defines ? ['bent'] : []), ...('ESPER_LARGE' in defines ? ['large'] : []), ...picture].join(' ');
}

/** The page's timer and clock for a display here (createRaymarchPreview's `later` and `now`): what it is asked to run is run by
 * `pass`, one after another as they come due, the clock going on to each, until nothing waits, `most` have been run (a program that is
 * never done is looked at for ever) or, where `ms` is given, so much time has passed. */
export function standInTimer() {
  const due = [];
  let clock = 0;
  return {
    now: () => clock,
    later(run, ms = 0) { const entry = { run, at: clock + ms }; due.push(entry); return () => { const at = due.indexOf(entry); if (at >= 0) due.splice(at, 1); }; },
    pass({ most = 2000, ms = Infinity } = {}) {
      const until = clock + ms;
      for (let n = 0; due.length && n < most; n++) {
        const next = due.reduce((first, entry) => entry.at < first.at ? entry : first);
        if (next.at > until) break;
        due.splice(due.indexOf(next), 1); clock = Math.max(clock, next.at); next.run();
      }
      if (ms !== Infinity) clock = Math.max(clock, until);
      return due.length;
    },
  };
}

/** A renderer as far as the display asks of one here: warps solved, and programs compiled in the background.
 * `ready(material)` says whether a material's program has finished compiling (none has, to begin with) and
 * `links(material)` whether it linked (all do): a test puts its own in their place. `compiled` lists the materials
 * it was asked to compile, once each; `drawn`, the materials of what it was asked to draw. */
export function standInRenderer() {
  const renderer = {
    ready: () => false, links: () => true, compiled: [], drawn: [],
    capabilities: {}, extensions: { has: () => true }, autoClear: true, getRenderTarget: () => null, getActiveCubeFace: () => 0, setRenderTarget() {},
    render(mesh) { if (mesh.material) renderer.drawn.push(mesh.material); },
    compile(holder) { if (!renderer.compiled.includes(holder.material)) renderer.compiled.push(holder.material); },
    properties: { get: material => ({ currentProgram: { isReady: () => renderer.ready(material), program: material } }) },
    getContext: () => ({ LINK_STATUS: 1, getProgramParameter: material => renderer.links(material), getProgramInfoLog: () => 'no room' }),
  };
  return renderer;
}

/** What the tree at `root` (a folder URL holding src, scripts/load-typescript.mjs and node_modules) draws with:
 * its modules, a maker of each kind of group (a new group each call, of shapes named alike each time), and what
 * they are made with (`sdf`: a shape; `drawn`: the group of some objects as the display takes it; `converted`: that of so many converted meshes;
 * `bending`: what bends a group). */
export async function displayKinds(root) {
  const { load } = await import(new URL('scripts/load-typescript.mjs', root).href);
  const THREE = await import(new URL('node_modules/three/build/three.module.js', root).href);
  const wasm = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(new URL('src/generated/sphere.wasm', root)))).exports;
  const raymarch = await load('sdf-raymarch'), { previewGroup, previewProgram } = raymarch;
  const { sdfPreviewShapes, sdfSeed } = await load('sdf');
  const white = new THREE.MeshMatcapMaterial({ matcap: new THREE.Texture() });
  // (Each object named in the order made: a group's shapes are ordered by their ids, which are otherwise random.)
  let made = 0;
  const named = mesh => { mesh.uuid = `object-${String(made++).padStart(3, '0')}`; return mesh; };
  const sdf = (kind, { position = [0, 0, 0], scale = [1, 1, 1], operation = 'union', blend = .25, parent = null } = {}) => {
    const mesh = named(new THREE.Mesh(sdfSeed(), white));
    mesh.userData = { kind: `sdf-${kind}`, sdf: { operation, blend }, parentId: parent?.uuid ?? null };
    mesh.position.fromArray(position); mesh.scale.fromArray(scale); mesh.updateMatrixWorld();
    return mesh;
  };
  const plain = () => named(new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial()));
  const drawn = (objects, { moving = objects, lookup, roomy = false } = {}) => {
    const [source] = sdfPreviewShapes(objects, new Set(moving), undefined, lookup);
    const group = previewGroup(source, previewProgram(wasm, source), undefined, true, roomy);
    if (!group) throw new Error('a group the display declines');
    return group;
  };
  // (A converted mesh's distance textures, as far as the display reads of them here: where they lie, not what they hold.)
  const grid = () => new THREE.Data3DTexture(new Uint8Array(8), 2, 2, 2);
  const held = () => ({ near: grid(), far: grid(), nearOrigin: new THREE.Vector3(-.6, -.6, -.6), nearSpacing: .05, nearCounts: new THREE.Vector3(25, 25, 25),
    farOrigin: new THREE.Vector3(-1, -1, -1), farSpacing: .2, farCounts: new THREE.Vector3(11, 11, 11), band: .2, threshold: .15, cap: 1, stride: 1 });
  /** A group and a lattice in it, which bends whatever else is put there. */
  const bending = () => {
    const group = plain(), lattice = plain(), offsets = Array(81).fill(0); offsets[13 * 3 + 1] = .2;
    group.userData = { kind: 'null', parentId: null };
    lattice.userData = { kind: 'lattice', parentId: group.uuid, lattice: { targets: null, offsets } }; lattice.scale.set(2, 2, 2); lattice.updateMatrixWorld();
    return [group, lattice];
  };
  /** A group of so many converted meshes, each with textures of its own, and of what else is given; in `parent`, where they have one. */
  const converted = (count, others = [], parent = null) => {
    const grids = Array.from({ length: count }, (_, i) => {
      const volume = named(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1).toNonIndexed(), white));
      volume.userData = { kind: 'sdf-volume', sdf: { operation: 'union', blend: i ? .2 : 0 }, volume: { voxelSize: .05, bandVoxels: 4 }, parentId: parent?.uuid ?? null }; volume.position.x = i * .3; volume.updateMatrixWorld();
      return volume;
    }), textures = new Map(grids.map(mesh => [mesh, held()]));
    return drawn([...grids, ...others], { moving: parent ? grids : undefined, lookup: mesh => textures.get(mesh) ?? null, roomy: true });
  };
  const kinds = {
    'a ball': () => drawn([sdf('sphere')]),
    'five shapes, cut and kept': () => drawn([sdf('cylinder', { operation: 'subtract', blend: .1, scale: [.3, 2, .3] }), sdf('sphere', { blend: .2 }), sdf('cube', { position: [.8, 0, 0], blend: .4 }),
      sdf('torus', { operation: 'intersect', blend: .05, scale: [3, 3, 3] }), sdf('cone', { position: [-.7, 0, 0], blend: .1 })]),
    'a converted mesh': () => converted(1),
    'twenty shapes (the larger programs)': () => drawn(Array.from({ length: 20 }, (_, i) => sdf(i % 3 ? 'sphere' : 'cone', { position: [i * .3, 0, 0], operation: i > 12 ? 'subtract' : 'union' })), { roomy: true }),
    'a ball bent by a lattice': () => {
      const [group, lattice] = bending(), shape = sdf('sphere', { parent: group });
      return drawn([group, shape, lattice], { moving: [shape] });
    },
    'five converted meshes (the larger programs)': () => converted(5),
  };
  return { THREE, raymarch, sdf, drawn, converted, bending, kinds: Object.fromEntries(Object.entries(kinds).map(([name, make]) => [name, () => { made = 0; return make(); }])) };
}

/** The sources of the tree at `root`, as they draw the colour: a list of { name, vertex, fragment, defines }, the general
 * program's then the group's own for each kind of group it draws (an older tree may decline one: `declined` lists those). */
export async function displaySources(root, declined = null) {
  const { THREE, raymarch, kinds } = await displayKinds(root), out = [];
  for (const [name, make] of Object.entries(kinds)) {
    if (declined) try { make(); } catch { declined.push(name); continue; }
    const scene = new THREE.Scene(), renderer = standInRenderer(), timer = standInTimer(), preview = raymarch.createRaymarchPreview(scene, renderer, { later: timer.later, now: timer.now });
    try {
      // The first frame draws with the general program (the group's own is asked for after it); the next, with its own.
      for (const which of ['the general program', 'its own program']) {
        preview.show([make()], 1e-3);
        const material = scene.children.find(child => child.userData.gpuPreview).material;
        out.push({ name: `${name}, ${which}`, vertex: material.vertexShader, fragment: material.fragmentShader, defines: { ...material.defines } });
        renderer.ready = () => true; timer.pass();
      }
    } finally { preview.dispose(); }
  }
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const commit = process.argv[2], define = process.argv[3] ?? 'MATRIX_HELD';
  if (!commit) { console.error('Which commit to compare with? node scripts/display-sources.mjs <commit>'); process.exit(2); }
  const here = new URL('..', import.meta.url), folder = mkdtempSync(join(tmpdir(), 'esper-display-sources-'));
  try {
    execFileSync('tar', ['-x', '-C', folder], { input: execFileSync('git', ['archive', '--format=tar', commit, 'src', 'scripts/load-typescript.mjs'], { cwd: fileURLToPath(here), maxBuffer: 1 << 30 }) });
    symlinkSync(fileURLToPath(new URL('node_modules', here)), join(folder, 'node_modules'));
    mkdirSync(join(folder, 'src/generated'), { recursive: true });
    copyFileSync(new URL('src/generated/sphere.wasm', here), join(folder, 'src/generated/sphere.wasm'));
    const declined = [], then = await displaySources(pathToFileURL(folder + '/'), declined), now = await displaySources(here);
    let differ = 0;
    for (const was of then) {
      // (Taken out on both sides, for a define the commit has too, as WARPED; and on neither for a program that sets it.)
      const is = now.find(({ name }) => name === was.name), bare = source => define in source.defines ? source.fragment : withoutDefine(source.fragment, define), plain = bare(is);
      const same = was.vertex === is.vertex && bare(was) === plain && JSON.stringify(was.defines) === JSON.stringify(is.defines);
      if (!same) differ++;
      const lines = is.fragment.split('\n').length - plain.split('\n').length;
      console.log(`${same ? 'the same' : 'DIFFERENT'}  ${was.name}: ${bare(was).length} bytes at ${commit}, ${plain.length} here${lines ? ` (without ${define}'s ${lines} lines)` : ''}; defined: ${Object.keys(is.defines).join(' ') || 'nothing'}`);
    }
    for (const name of declined) console.log(`new here   ${name}: ${commit} leaves it to its mesh`);
    console.log(differ ? `${differ} of ${then.length} sources differ from ${commit}.` : `All ${then.length} sources are byte for byte what ${commit} generates.`);
    process.exitCode = differ ? 1 : 0;
  } finally { rmSync(folder, { recursive: true, force: true }); }
}
