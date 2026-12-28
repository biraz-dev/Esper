// The GPU display's shader sources as the page would hand them to the graphics card (src/sdf-raymarch.ts): the
// interpreter's and each group's own program's, for unbent, bent, large and converted groups. For proving that a
// change leaves the plain programs alone, to the byte:
//
//   node scripts/display-sources.mjs <commit> [define]
//
// builds them from <commit>'s src (taken from git into a temporary folder) and from the src here, and says
// whether each is the same once the lines between `#ifdef MATRIX_HELD` and its `#endif` are taken out of the ones
// here (Matrix's look along a pull, which only its own variant program defines), or those of another define named
// (SOFT_TINT: a soft selection's gradient, against a commit from before it). It needs the Wasm built
// (npm run wasm). scripts/matrix-held.test.mjs and scripts/soft-tint.test.mjs use the same sources.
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
 * they are made with (`sdf`: a shape; `drawn`: the group of some objects as the display takes it). */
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
  const textures = { near: grid(), far: grid(), nearOrigin: new THREE.Vector3(-.6, -.6, -.6), nearSpacing: .05, nearCounts: new THREE.Vector3(25, 25, 25),
    farOrigin: new THREE.Vector3(-1, -1, -1), farSpacing: .2, farCounts: new THREE.Vector3(11, 11, 11), band: .2, threshold: .15, cap: 1, stride: 1 };
  const kinds = {
    'a ball': () => drawn([sdf('sphere')]),
    'five shapes, cut and kept': () => drawn([sdf('cylinder', { operation: 'subtract', blend: .1, scale: [.3, 2, .3] }), sdf('sphere', { blend: .2 }), sdf('cube', { position: [.8, 0, 0], blend: .4 }),
      sdf('torus', { operation: 'intersect', blend: .05, scale: [3, 3, 3] }), sdf('cone', { position: [-.7, 0, 0], blend: .1 })]),
    'a converted mesh': () => {
      const volume = named(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1).toNonIndexed(), white));
      volume.userData = { kind: 'sdf-volume', sdf: { operation: 'union', blend: 0 }, volume: { voxelSize: .05, bandVoxels: 4 }, parentId: null }; volume.updateMatrixWorld();
      return drawn([volume], { lookup: () => textures });
    },
    'twenty shapes (the larger programs)': () => drawn(Array.from({ length: 20 }, (_, i) => sdf(i % 3 ? 'sphere' : 'cone', { position: [i * .3, 0, 0], operation: i > 12 ? 'subtract' : 'union' })), { roomy: true }),
    'a ball bent by a lattice': () => {
      const group = plain(), lattice = plain(), offsets = Array(81).fill(0); offsets[13 * 3 + 1] = .2;
      group.userData = { kind: 'null', parentId: null };
      lattice.userData = { kind: 'lattice', parentId: group.uuid, lattice: { targets: null, offsets } }; lattice.scale.set(2, 2, 2); lattice.updateMatrixWorld();
      const shape = sdf('sphere', { parent: group });
      return drawn([group, shape, lattice], { moving: [shape] });
    },
  };
  return { THREE, raymarch, sdf, drawn, kinds: Object.fromEntries(Object.entries(kinds).map(([name, make]) => [name, () => { made = 0; return make(); }])) };
}

/** The sources of the tree at `root`: a list of { name, vertex, fragment, defines }, the interpreter's then the
 * group's own program's for each kind of group. */
export async function displaySources(root) {
  const { THREE, raymarch, kinds } = await displayKinds(root), out = [];
  for (const [name, make] of Object.entries(kinds)) {
    const scene = new THREE.Scene(), renderer = standInRenderer(), preview = raymarch.createRaymarchPreview(scene, renderer);
    try {
      // The first frame draws with the interpreter (the group's own program is asked for); the next, with its own.
      for (const which of ['the interpreter', 'its own program']) {
        preview.show([make()], 1e-3);
        const material = scene.children.find(child => child.userData.gpuPreview).material;
        out.push({ name: `${name}, ${which}`, vertex: material.vertexShader, fragment: material.fragmentShader, defines: { ...material.defines } });
        renderer.ready = () => true;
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
    const then = await displaySources(pathToFileURL(folder + '/')), now = await displaySources(here);
    let differ = 0;
    for (const [i, was] of then.entries()) {
      // (Taken out on both sides, for a define the commit has too, as WARPED; and on neither for a program that sets it.)
      const is = now[i], bare = source => define in source.defines ? source.fragment : withoutDefine(source.fragment, define), plain = bare(is);
      const same = was.vertex === is.vertex && bare(was) === plain && JSON.stringify(was.defines) === JSON.stringify(is.defines);
      if (!same) differ++;
      const lines = is.fragment.split('\n').length - plain.split('\n').length;
      console.log(`${same ? 'the same' : 'DIFFERENT'}  ${was.name}: ${bare(was).length} bytes at ${commit}, ${plain.length} here${lines ? ` (without ${define}'s ${lines} lines)` : ''}; defined: ${Object.keys(is.defines).join(' ') || 'nothing'}`);
    }
    console.log(differ ? `${differ} of ${then.length} sources differ from ${commit}.` : `All ${then.length} sources are byte for byte what ${commit} generates.`);
    process.exitCode = differ ? 1 : 0;
  } finally { rmSync(folder, { recursive: true, force: true }); }
}
