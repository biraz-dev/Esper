import { createHash } from 'node:crypto';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { page, wasm, isSDF, sdfSeed, withDescendants, sdfJobObjects, keepingBends } from './slice-kit.mjs';

// Random scenes for the proof that sliced pieces stay apart (docs/slice-pieces-apart.md, "How it will be proved"):
// forms of one to four shapes, sliced through the cut tools' own code (slice-kit.mjs), and what was done to the
// pieces after. A scene is made from its number alone, the same every time: the ids three.js deals come from
// Math.random, which is seeded while a scene is made, so shapes fold in the same order in every run.
const { sdfFieldAt, sdfFormParts, sdfSolidBounds, meshSDF, sdfPreviewShapes } = await load('sdf');
const { previewGroup, previewProgram, specializedProgram, programKey } = await load('sdf-raymarch');
const { encodeProject } = await load('project');
const { captureSceneObjects } = await load('scene-state');
const { createLocatorGeometry } = await load('locator');
const { applyObjectVisibility } = await load('object-visibility');
const { defaultVolumeSettings } = await load('volume-types');

/** A generator of numbers from 0 up to 1, the same for the same `seed`. */
export function rng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** `make()` with Math.random giving `random`'s numbers. */
export function seeded(random, make) {
  const original = Math.random;
  Math.random = random;
  try { return make(); } finally { Math.random = original; }
}

const SHAPES = ['sphere', 'sphere', 'cube', 'cylinder', 'cone', 'torus'];
// The mesh every scene's converted shape is converted from: a ball, closed as an import's is. One for all the scenes, so
// that its grid is made once and found again by the mesh itself.
const POT = (() => {
  const ball = new THREE.SphereGeometry(1, 16, 10), source = new THREE.BufferGeometry().setAttribute('position', ball.getAttribute('position')).setIndex(ball.index);
  const welded = mergeVertices(source, 1e-6);
  welded.computeVertexNormals();
  return welded;
})();
/** What becomes of the pieces after the Slice. */
export const AFTER = ['in place', 'in place', 'in place', 'a hair', 'far', 'hidden', 'third shape', 'third shape', 'sliced again: one piece', 'sliced again: across both',
  'Shell round both', 'soft cutter across', 'grouped alone', 'in a Shell alone', 'copied', 'sliced again, the first piece hidden'];

/**
 * Scene number `seed`. `objects`: the scene. `slices`: each Slice made, in order ({ kind, first, piece, cutter, twin,
 * held }: the piece that was there, its other side, their cutters, and the ids of the shapes each of the two held
 * just after the Slice). `after`: what was done then; `moved`, where that moved a piece ({ root, offset }: the piece,
 * and what was added to the place of each shape in it). `made`: in words.
 * `plain`: no converted mesh and nothing bent, so the mesher's own field can be asked. `options.before`, done before
 * the Slice to a shape of the form's group (the review of 19 December): 'baked', the shape left as Bake SDF leaves it
 * (hidden in "… · originals" in its group, marked as a bake's, and a copy standing for it at the top of the Scene list:
 * the copy is the shape itself, not a converted mesh); 'hidden', the shape hidden by hand, and it and its copies shown
 * again after the Slice (where the Slice was let go ahead: the cutter misses it); 'hidden far', the same with the
 * shape moved off first, 8 to 20 across, where a Line's box may miss it (it reaches twice the form's diagonal);
 * 'nested', a shape of the form put beneath another (a knob beneath a ball), whatever groups they are in (scenes 239,
 * 326, 1259 and 1276 of these are the note's picks 5 and 6, which the judge saw only as a Shell group and a cutter
 * outside the pieces until the fourth round of mends, 19 December: a shape with a wall of its own round two pieces,
 * and a soft cutter in a group a later Slice took whole). `whole()`: the scene with the
 * first Slice undone as the note has it (the first piece's slice cutters moved far off, the other pieces taken out).
 */
export function makeScene(seed, options = {}) {
  const random = rng(seed);
  return seeded(random, () => {
    const pick = list => list[Math.floor(random() * list.length)], between = (low, high) => low + random() * (high - low), chance = odds => random() < odds;
    const objects = [], made = [];
    const material = () => new THREE.MeshBasicMaterial();
    const placed = (mesh, reach = .7) => {
      mesh.position.set(between(-reach, reach), between(-reach, reach), between(-reach, reach));
      mesh.rotation.set(between(0, 6), between(0, 6), between(0, 6));
      const size = between(.5, 1);
      if (chance(.35)) mesh.scale.set(size * between(.7, 1.3), size * between(.7, 1.3), size * between(.7, 1.3)); else mesh.scale.setScalar(size);
      mesh.updateMatrixWorld(); return mesh;
    };
    const shape = (name, sdf, parent = null, kind = pick(SHAPES)) => {
      const mesh = new THREE.Mesh(sdfSeed(), material());
      mesh.userData = { kind: `sdf-${kind}`, shading: 'white', parentId: parent?.uuid ?? null, sdf: { blend: pick([0, .05, .15, .3]), operation: 'union', ...sdf } };
      mesh.name = name; return placed(mesh);
    };
    const holder = (name, sdf) => {
      const set = new THREE.Mesh(createLocatorGeometry(), material());
      set.userData = { kind: 'null', shading: 'white', parentId: null, ...(sdf ? { sdf } : {}) }; set.name = name; return set;
    };
    // A converted mesh (To SDF) of the ball below.
    const pot = name => {
      const mesh = new THREE.Mesh(POT, material());
      mesh.userData = { kind: 'sdf-volume', shading: 'white', parentId: null, sdf: { blend: 0, operation: 'union' }, volume: defaultVolumeSettings(2) };
      mesh.name = name; return mesh;
    };
    const under = (mesh, parent) => { mesh.userData.parentId = parent?.uuid ?? null; return mesh; };
    const cutterSDF = () => chance(.5) ? { operation: 'subtract', blend: 0, hardCut: true } : { operation: pick(['subtract', 'subtract', 'intersect']), blend: pick([0, .08, .2]) };

    // The form: one to four shapes; bare, in a group, or in a Shell group.
    const holding = options.holding ?? pick(['none', 'none', 'group', 'group', 'shell']);
    const set = holding === 'none' ? null : holder(holding === 'shell' ? 'Shell' : 'Set', holding === 'shell' ? { blend: 0, operation: 'shell', wall: between(.06, .15) } : undefined);
    if (set) objects.push(set);
    const count = 1 + Math.floor(random() * 4), shapes = [];
    let plain = true;
    for (let i = 0; i < count; i++) {
      let mesh;
      if (i === 0 && (options.converted ?? chance(.1))) {
        mesh = placed(under(pot(`Pot ${i + 1}`), set), .3); mesh.userData.sdf = { blend: pick([0, .15, .3]), operation: 'union' }; plain = false;
      } else mesh = shape(`Shape ${i + 1}`, {}, set);
      shapes.push(mesh); objects.push(mesh);
    }
    made.push(`${count} shape${count > 1 ? 's' : ''}${holding === 'none' ? '' : ` in a ${holding === 'shell' ? 'Shell group' : 'group'}`}${plain ? '' : ', the first converted'}`);
    if (chance(.15)) { const walled = pick(shapes.filter(mesh => mesh.userData.kind !== 'sdf-volume')); if (walled) { walled.userData.sdf.wall = between(.06, .12); made.push('one with a wall of its own'); } }
    if (chance(.25)) {
      // A cutter: in the form's group, beneath one of its shapes, or over everything.
      const where = set && chance(.6) ? set : chance(.5) ? pick(shapes) : null, cutter = shape('Cutter', cutterSDF(), where, pick(['sphere', 'cube', 'cylinder']));
      cutter.scale.multiplyScalar(.6); cutter.updateMatrixWorld(); objects.push(cutter);
      made.push(`a cutter (${cutter.userData.sdf.hardCut ? 'hard' : `${cutter.userData.sdf.operation}, Blend ${cutter.userData.sdf.blend}`}) ${where === set && set ? 'in the group' : where ? 'beneath a shape' : 'over everything'}`);
    }
    if (chance(.12)) {
      const cutting = under(holder('Bite', { operation: 'subtract', blend: pick([0, .1]) }), set && chance(.6) ? set : null);
      objects.push(cutting);
      for (let i = 0; i < 1 + Math.floor(random() * 2); i++) { const bite = shape(`Bite shape ${i + 1}`, {}, cutting, pick(['sphere', 'cube'])); bite.scale.multiplyScalar(.5); bite.updateMatrixWorld(); objects.push(bite); }
      made.push('a cutting group');
    }
    if (options.bent ?? chance(.08)) {
      const bend = new THREE.Mesh(createLocatorGeometry(), material());
      bend.userData = { kind: 'field', shading: 'white', parentId: null, fieldTargets: [shapes[0].uuid],
        field: { radius: 10, strength: 1, translation: [between(-.2, .2), between(-.2, .2), 0], rotation: [0, 0, 0], scale: [1, 1, 1] } };
      bend.name = 'Field 1'; objects.push(bend); plain = false; made.push('a Field bending the first shape');
    }
    // (Only where asked: the scenes of the usual search take the same random numbers as ever.)
    let hiddenBefore = false;
    const adding = options.before === 'nested' ? shapes.filter(mesh => mesh.userData.sdf.operation === 'union') : [];
    if (adding.length > 1) {
      const child = pick(adding), parent = pick(adding.filter(mesh => mesh !== child));
      under(child, parent);
      made.push(`${child.name} beneath ${parent.name}`);
    }
    const grouped = options.before && options.before !== 'nested' && set ? shapes.filter(mesh => mesh.userData.parentId === set.uuid) : [];
    if (grouped.length) {
      const chosen = pick(grouped);
      if (options.before === 'baked') {
        const originals = under(holder(`${chosen.name} · originals`), set);
        Object.assign(originals.userData, { bakeOriginals: true, hidden: true });
        // (Its geometry shared: a converted shape's is its source.)
        const baked = new THREE.Mesh(chosen.geometry, material());
        baked.userData = { ...structuredClone(chosen.userData), parentId: null }; baked.name = `${chosen.name} · baked`;
        baked.position.copy(chosen.position); baked.quaternion.copy(chosen.quaternion); baked.scale.copy(chosen.scale); baked.updateMatrixWorld();
        under(chosen, originals); objects.push(originals, baked);
        made.push(`${chosen.name} baked first`);
      } else if (options.before === 'hidden' || options.before === 'hidden far') {
        if (options.before === 'hidden far') {
          chosen.position.add(new THREE.Vector3(between(-1, 1), between(-1, 1), between(-1, 1)).normalize().multiplyScalar(between(8, 20))); chosen.updateMatrixWorld();
        }
        Object.assign(chosen.userData, { hidden: true, hiddenBefore: true }); hiddenBefore = true;
        made.push(`${chosen.name} hidden first${options.before === 'hidden far' ? ', moved off' : ''}, shown again after`);
      }
      // (What it holds hidden with it, as the page shows it.)
      applyObjectVisibility(objects);
    }
    const scene = { seed, objects, shapes, slices: [], after: 'not sliced', made, plain, tools: null };
    if (options.slices === 0) return scene;

    // The Slice: a Line, a Circle or an outline, drawn from any side, with nothing selected or some of the shapes.
    const slice = (chosen, kind = options.kind ?? pick(['line', 'circle', 'polygon'])) => {
      for (let attempt = 0; attempt < 6; attempt++) {
        const eye = [between(-1, 1), between(-1, 1), between(-1, 1)];
        if (Math.hypot(...eye) < .3) continue;
        const tools = page(objects, { eye: eye.map(value => value * 12 / Math.hypot(...eye)) });
        tools.selection.select(chosen);
        const before = objects.length, aim = pick(chosen.length ? withDescendants(chosen, objects).filter(isSDF) : shapes);
        const centre = tools.screen(aim.position.clone().add(new THREE.Vector3(between(-.2, .2), between(-.2, .2), between(-.2, .2)))), angle = between(0, Math.PI * 2);
        try {
          if (kind === 'line') tools.cut([centre[0] - 250 * Math.cos(angle), centre[1] - 250 * Math.sin(angle)], [centre[0] + 250 * Math.cos(angle), centre[1] + 250 * Math.sin(angle)]);
          else if (kind === 'circle') tools.circle(centre, between(15, 45));
          else tools.polygon([0, 1, 2, 3].map(i => [centre[0] + between(25, 55) * Math.cos(angle + i * Math.PI / 2), centre[1] + between(25, 55) * Math.sin(angle + i * Math.PI / 2)]));
        } catch { /* An outline that crosses itself, or one that makes no cut: another try. */ }
        if (objects.length === before || !/is two pieces now/.test(tools.reports.at(-1) ?? '')) continue;
        // (The new cutter is the one new shape that is no copy; several shapes cut together are put in a new group first.)
        const cutter = objects.slice(before).find(object => isSDF(object) && !('sourceId' in object.userData)), piece = tools.selected()[0];
        const first = objects.find(object => object.uuid === cutter.userData.parentId), twin = objects.find(object => object.userData.sourceId === cutter.uuid);
        scene.tools = tools;
        const held = root => new Set(withDescendants([root], objects).filter(isSDF).map(object => object.uuid));
        return { kind, first, piece, cutter, twin, held: [held(first), held(piece)] };
      }
      return null;
    };
    const firstSlice = slice(chance(.6) ? [] : chance(.5) && set ? [set] : [pick(shapes)]);
    if (!firstSlice) return scene;
    scene.slices.push(firstSlice);
    if (hiddenBefore) {
      for (const object of objects) if (object.userData.hiddenBefore === true) { delete object.userData.hiddenBefore; delete object.userData.hidden; }
      applyObjectVisibility(objects);
    }
    made.push(`sliced by a ${firstSlice.kind === 'polygon' ? 'Poly' : firstSlice.kind === 'line' ? 'Line' : 'Circle'}`);
    scene.after = options.after ?? pick(AFTER);
    const { first, piece } = firstSlice, branch = root => withDescendants([root], objects);
    // (What was moved, kept as `moved`: the judge holds the other side's copy of the cutter to the cutter moved so.)
    const moved = (root, offset) => { scene.moved = { root, offset }; for (const mesh of branch(root)) { mesh.position.add(offset); mesh.updateMatrixWorld(); } };
    // (Into a new group as the page's own Group and Shell put them there: a Field that bends what goes in goes in with it.
    // Until 31 December the pieces alone went in here, and so sprang back unbent, which no command of the page does.)
    const into = (set, ...roots) => { const going = keepingBends(roots, objects, true).moving; objects.unshift(set); for (const object of going) under(object, set); };
    const direction = () => new THREE.Vector3(between(-1, 1), between(-1, 1), between(-1, 1)).normalize();
    const nearCut = reach => piece.position.clone().lerp(first.position, .5).add(new THREE.Vector3(between(-reach, reach), between(-reach, reach), between(-reach, reach)));
    switch (scene.after) {
      case 'a hair': moved(piece, direction().multiplyScalar(between(1e-4, 2e-3))); break;
      case 'far': moved(piece, direction().multiplyScalar(between(8, 12))); break;
      case 'hidden': { const gone = chance(.5) ? piece : first; gone.userData.hidden = true; gone.visible = false; scene.hidden = gone; break; }
      case 'third shape': {
        // Another shape, of another Blend, where the cut is: it blends into both pieces.
        const third = shape('Third', { blend: pick([.1, .2, .4]) }); third.position.copy(sdfSolidBounds(branch(first).filter(isSDF)).getCenter(new THREE.Vector3())).add(direction().multiplyScalar(between(0, .5)));
        third.updateMatrixWorld(); objects.push(third); break;
      }
      case 'sliced again: one piece': { const again = slice([chance(.5) ? piece : first]); if (again) scene.slices.push(again); else scene.after = 'in place'; break; }
      case 'sliced again, the first piece hidden': {
        // The other side sliced again, and then the piece that was there hidden: two pieces of one Slice in place, and none of them was there first.
        const again = slice([piece]);
        if (again) { scene.slices.push(again); first.userData.hidden = true; first.visible = false; scene.hidden = first; } else scene.after = 'in place';
        break;
      }
      case 'sliced again: across both': { const again = slice([first, piece]); if (again) scene.slices.push(again); else scene.after = 'in place'; break; }
      case 'Shell round both': {
        const shell = holder('Shell round both', { blend: 0, operation: 'shell', wall: between(.06, .15) }); under(shell, first.userData.parentId ? objects.find(object => object.uuid === first.userData.parentId) : null);
        into(shell, first, piece); break;
      }
      case 'soft cutter across': {
        const soft = shape('Soft cutter', { operation: 'subtract', blend: pick([.1, .2]) }, null, pick(['sphere', 'cube'])); soft.scale.multiplyScalar(.5);
        soft.position.copy(nearCut(.6)); soft.updateMatrixWorld(); objects.push(soft); break;
      }
      case 'grouped alone': { const alone = holder('Group of one'); under(alone, piece.userData.parentId ? objects.find(object => object.uuid === piece.userData.parentId) : null); into(alone, piece); break; }
      case 'in a Shell alone': {
        const shell = holder('Shell of one', { blend: 0, operation: 'shell', wall: between(.06, .15) }); under(shell, piece.userData.parentId ? objects.find(object => object.uuid === piece.userData.parentId) : null);
        into(shell, piece); break;
      }
      case 'copied': { scene.copies = scene.tools.copy([first, piece]); const offset = direction().multiplyScalar(chance(.5) ? between(0, .3) : 10); for (const copy of scene.copies) { copy.position.add(offset); copy.updateMatrixWorld(); } break; }
      default: break;
    }
    made.push(scene.after);
    return scene;
  });
}

/** The shapes of `scene` that take part: those shown, and the cutters whose eye is open. */
export const parts = scene => sdfFormParts(scene.objects);

/** `scene`'s first Slice undone, as the note has it: `run()` with the first piece's slice cutters moved far off (they keep
 * their places in the fold) and every other piece of that Slice out of the scene. Null where the scene has no Slice. */
export function whole(scene, run) {
  if (!scene.slices.length) return null;
  const { objects } = scene, [{ first }] = scene.slices;
  // The first piece's own slice cutters (a second Slice of it adds one), and what the Slices made besides: the other sides.
  const cutters = scene.slices.filter(slice => withDescendants([first], objects).includes(slice.cutter)).map(slice => slice.cutter);
  const others = new Set(scene.slices.flatMap(slice => withDescendants([slice.piece], objects)));
  // (A later Slice across both pieces holds them in a new group, the first piece inside it: its cutter is that group's.)
  for (const slice of scene.slices) if (withDescendants([slice.first], objects).includes(first) && !cutters.includes(slice.cutter)) cutters.push(slice.cutter);
  const kept = objects.filter(object => !others.has(object)), places = cutters.map(cutter => cutter.position.clone());
  for (const cutter of cutters) { cutter.position.x += 4096; cutter.updateMatrixWorld(); }
  try { return run(kept); } finally { cutters.forEach((cutter, i) => { cutter.position.copy(places[i]); cutter.updateMatrixWorld(); }); }
}

const sha = () => createHash('sha256');
const bytes = array => Buffer.from(array.buffer, array.byteOffset, array.byteLength);
/** A hash of the meshes the mesher makes of `objects` as they are shown (its triangles' corners and normals, shape by shape). */
export function meshHash(objects, resolution = 1) {
  const models = sdfFormParts(objects), surfaces = meshSDF(wasm, models, { resolution }, undefined, 1, false, objects), hash = sha();
  for (const [mesh, geometry] of [...surfaces].sort((a, b) => a[0].uuid < b[0].uuid ? -1 : 1)) {
    hash.update(mesh.uuid);
    for (const name of ['position', 'normal']) { const attribute = geometry.getAttribute(name); if (attribute) hash.update(bytes(attribute.array)); }
    geometry.dispose();
  }
  return hash.digest('hex');
}
/** A hash of the meshes the helper workers' mesher makes of `objects` as they are shown (`volume`: src/volume.ts's module, `nano`: its kernel). */
export function workerMeshHash(volume, nano, objects, resolution = 1) {
  // (A scene made again from its number has the same ids, so a converted mesh's grid is kept and found again by its key.)
  const models = sdfFormParts(objects), hash = sha();
  for (const { id, vertices, index } of volume.executeVolumeJob(wasm, nano, { objects: sdfJobObjects(models, objects), quality: 'export', settings: { resolution, decimation: 0 }, indexed: true })) {
    hash.update(id); hash.update(bytes(vertices)); if (index) hash.update(bytes(index));
  }
  return hash.digest('hex');
}
/** A hash of what the graphics card is given for `objects`: each group's program, its key and its own shader code.
 * While it is taken every shape has a material the display draws, as the page's shapes have (with any other the
 * display draws no group at all, and there is nothing to hash); each gets its own back after. `seen`, when given,
 * counts the groups hashed (`drawn`) and those the display would not draw (`not`). */
export function shaderHash(objects, seen = {}) {
  const hash = sha(), kept = objects.map(mesh => mesh.material), drawable = new THREE.MeshMatcapMaterial({ matcap: new THREE.Texture() });
  for (const mesh of objects) mesh.material = drawable;
  try {
    for (const source of sdfPreviewShapes(objects, new Set(objects))) {
      if (!source) { hash.update('drawn from its mesh'); seen.not = (seen.not ?? 0) + 1; continue; }
      const program = previewProgram(wasm, source), group = previewGroup(source, program, () => 0, true, true);
      if (!group) { hash.update(program ? 'no group' : 'no program'); seen.not = (seen.not ?? 0) + 1; continue; }
      hash.update(programKey(group)); hash.update(specializedProgram(group).code); hash.update(bytes(program));
      seen.drawn = (seen.drawn ?? 0) + 1;
    }
  } finally { objects.forEach((mesh, i) => { mesh.material = kept[i]; }); drawable.dispose(); }
  return hash.digest('hex');
}
/** The saved project's text for `objects`. */
export function projectText(objects) {
  for (const mesh of objects) if (!mesh.material.isMeshMatcapMaterial) mesh.material = new THREE.MeshMatcapMaterial();
  return encodeProject({ objects: captureSceneObjects(objects), selected: [], points: null, curvePoints: null, polygonPoints: null, editingPivot: null,
    defaults: { activeShading: 'white', defaultWireframe: false, spawnScale: 1 } });
}
export const textHash = text => sha().update(text).digest('hex');
export { sdfFieldAt, sdfSolidBounds, sdfFormParts };

/** A shape's own distance at `points`, alone and adding. */
export function own(mesh, points) {
  const lone = mesh.clone(false);
  lone.userData = { kind: mesh.userData.kind, parentId: null, sdf: { ...structuredClone(mesh.userData.sdf), operation: 'union' } };
  delete lone.userData.sdf.wall; delete lone.userData.sdf.hardCut; delete lone.userData.sdf.hardEdge;
  lone.updateMatrixWorld();
  return sdfFieldAt(wasm, [lone], [lone])(points);
}


/** Samples of `scene`: `count` at random through it, and pairs of neighbouring numbers on either side of each Slice's cut. */
export function samples(scene, count, pairs) {
  const random = rng(scene.seed * 7919 + 13), models = sdfFormParts(scene.objects);
  const box = sdfSolidBounds(models).expandByScalar(.2), size = box.getSize(new THREE.Vector3());
  const pick = (within = box, extent = size) => [within.min.x + random() * extent.x, within.min.y + random() * extent.y, within.min.z + random() * extent.z].map(Math.fround);
  const list = [];
  for (let i = 0; i < count; i++) list.push(...pick());
  for (const slice of scene.slices) {
    // Random segments through the sliced form, halved in single precision until their ends are neighbours across the cutter's zero.
    const solids = withDescendants([slice.first], scene.objects).filter(object => isSDF(object) && object.userData.sdf.operation === 'union' && sdfFormParts(scene.objects).includes(object));
    if (!solids.length) continue;
    const within = sdfSolidBounds(solids).expandByScalar(.05), extent = within.getSize(new THREE.Vector3());
    let ends = [];
    for (let i = 0; i < pairs * 3; i++) ends.push(...pick(within, extent), ...pick(within, extent));
    let values = own(slice.cutter, Float32Array.from(ends));
    // (Keep the segments that cross the cut.)
    const crossing = [];
    for (let i = 0; i < values.length && crossing.length < pairs; i += 2) if (values[i] < 0 !== values[i + 1] < 0) crossing.push({ p: ends.slice(i * 3, i * 3 + 3), q: ends.slice(i * 3 + 3, i * 3 + 6), inside: values[i] < 0 });
    for (let step = 0; step < 64 && crossing.some(segment => !segment.done); step++) {
      const open = crossing.filter(segment => !segment.done), middles = open.map(segment => segment.p.map((value, k) => Math.fround((value + segment.q[k]) / 2)));
      const at = own(slice.cutter, Float32Array.from(middles.flat()));
      open.forEach((segment, i) => {
        const middle = middles[i];
        if (middle.every((value, k) => value === segment.p[k]) || middle.every((value, k) => value === segment.q[k])) { segment.done = true; return; }
        if (at[i] < 0 === segment.inside) segment.p = middle; else segment.q = middle;
      });
    }
    for (const segment of crossing) list.push(...segment.p, ...segment.q);
  }
  return Float32Array.from(list);
}

// ---------------------------------------------------------------------------------------------------------------
// The meaning of a scene's field, written once more in plain arithmetic (docs/slice-pieces-apart.md, "How it will
// be proved", 1): from the Scene list alone (who is whose parent, what cuts, what is a Shell, which pieces a Slice
// marked) and each shape's own distance, with no masks, bits or rows. Every evaluator is compared with it, bit for bit.
// Single precision throughout, as the mesher works (rust/src/sdf.rs).
const { sdfGroups, normalizeSDF } = await load('sdf');
const collator = new Intl.Collator();
const f = Math.fround;
/** A shape with a wall of its own: it hollows itself and all beneath it in the Scene list, as a Shell group does (it is
 * the innermost Shell round them, src/sdf-scope.ts sdfShells). */
export const walled = object => isSDF(object) && !['subtract', 'intersect'].includes(object.userData.sdf?.operation) && normalizeSDF(object.userData.sdf).wall > 0;
/** The least a value can be below nothing: where two pieces of a Slice both read exactly 0, their join is just inside. */
export const JUST_INSIDE = -f(1.1754943508222875e-38);
/** A blend of `a` and `b` by `k` (rust/src/sdf.rs smooth_min). */
export function blended(a, b, k) {
  if (k <= 0 || Math.abs(f(a - b)) >= k) return a <= b ? a : b;
  const h = Math.min(1, Math.max(0, f(.5 + f(f(.5 * f(b - a)) / k))));
  return f(f(b + f(f(a - b) * h)) - f(f(k * h) * f(1 - h)));
}
/** A cut of `value` by `other` (negated already for a Subtract) with blend `k`; rounded where the group holds a Shell (`rim`). */
export function cutBy(value, other, k, rim) {
  if (rim !== null && k > 0) {
    const r = Math.min(k, rim);
    if (value <= -r || other <= -r) return Math.max(value, other);
    const x = f(value + r), y = f(other + r);
    return f(f(Math.sqrt(f(f(x * x) + f(y * y)))) - r);
  }
  return -blended(-value, -other, k);
}

/** The field of `models` (the shapes of `objects` that take part) at `points` (xyz each), in plain arithmetic.
 * `marks`: whether pieces a Slice marked stay apart (off: as before the rule). */
export function meaning(objects, models, points, { marks = true } = {}) {
  const count = points.length / 3, byId = new Map(objects.map(object => [object.uuid, object]));
  const parent = object => typeof object.userData.parentId === 'string' ? byId.get(object.userData.parentId) ?? null : null;
  const above = object => { const list = []; for (let node = parent(object); node && !list.includes(node) && node !== object; node = parent(node)) list.push(node); return list; };
  const operator = object => isSDF(object) && ['subtract', 'intersect'].includes(object.userData.sdf?.operation);
  const cuttingGroup = object => object.userData.kind === 'null' && ['subtract', 'intersect'].includes(object.userData.sdf?.operation);
  const shellGroup = object => object.userData.kind === 'null' && object.userData.sdf?.operation === 'shell';
  // What a cutter (or a cutting group) cuts: all beneath its nearest parent that is no cutter itself; with none, everything.
  const cutsIn = object => above(object).find(node => !operator(node)) ?? null;
  // A piece of a Slice: what carries its mark, unless it has since been made to cut.
  const piece = object => marks && typeof object.userData.sliceId === 'string' && !operator(object) && !cuttingGroup(object);
  // The groups that matter wherever they stand in the scene: one with a cutter of its own, a cutting group and what it
  // cuts, a Shell, a shape with a wall of its own, a piece of a Slice.
  const matters = new Set();
  for (const mesh of models) {
    if (operator(mesh)) { const group = cutsIn(mesh); if (group) matters.add(group); }
    for (const node of [mesh, ...above(mesh)]) {
      if (cuttingGroup(node)) { matters.add(node); const group = cutsIn(node); if (group) matters.add(group); }
      if (shellGroup(node) || node === mesh && walled(node) || piece(node)) matters.add(node);
    }
  }
  // A set: the pieces of one Slice that stand in the same group that matters (pieces in different ones are never one set).
  const setOf = node => `${node.userData.sliceId} in ${above(node).find(other => matters.has(other))?.uuid ?? 'the scene'}`;
  // Each shape's own distance, alone.
  const own = new Map(models.map(mesh => {
    const lone = mesh.clone(false);
    lone.userData = { kind: mesh.userData.kind, parentId: null, sdf: { ...structuredClone(mesh.userData.sdf), operation: 'union' } };
    delete lone.userData.sdf.wall; delete lone.userData.sdf.hardCut; delete lone.userData.sdf.hardEdge;
    lone.updateMatrixWorld();
    return [mesh, sdfFieldAt(wasm, [lone], [lone])(points)];
  }));
  const blendOf = mesh => f(normalizeSDF(mesh.userData.sdf).blend);
  const least = new Float32Array(count).fill(Infinity);
  // Each form on its own (shapes that touch), its shapes in the order of their ids, its cutting shapes after; the least of the forms.
  for (const form of sdfGroups(models, models, objects).map(group => group.map(entry => entry.mesh))) {
    const adding = form.filter(mesh => !operator(mesh)), order = new Map(form.map((mesh, i) => [mesh, i]));
    const chain = new Map(adding.map(mesh => [mesh, [mesh, ...above(mesh)]]));
    const holds = node => adding.filter(mesh => chain.get(mesh).includes(node));
    // The groups this form sees: those with one of their shapes here, and for a cutter's group its cutter, for a cutting
    // group something to cut. A set of two pieces or more here; a piece of such a set that holds two shapes or more.
    const cutters = new Map(), cuttingGroups = [], live = new Set(), sets = new Map();
    for (const mesh of form.filter(operator)) { const group = cutsIn(mesh); if (!group || holds(group).length) cutters.set(group, [...cutters.get(group) ?? [], mesh]); }
    for (const group of cutters.keys()) if (group) live.add(group);
    for (const node of matters) {
      if (!holds(node).length) continue;
      if (cuttingGroup(node)) { const group = cutsIn(node); if (!group || holds(group).length) { live.add(node); cuttingGroups.push(node); if (group) live.add(group); } }
      if (shellGroup(node) || walled(node)) live.add(node);
      if (piece(node)) sets.set(setOf(node), [...sets.get(setOf(node)) ?? [], node]);
    }
    const apart = new Map();
    for (const [key, pieces] of sets) if (pieces.length >= 2) for (const node of pieces) { apart.set(node, key); if (holds(node).length >= 2) live.add(node); }
    // Where each shape stands: the groups about it, the innermost first; a set stands just outside each of its pieces.
    const about = mesh => chain.get(mesh).flatMap(node => [...(live.has(node) ? [node] : []), ...(apart.has(node) ? [apart.get(node)] : [])]);
    const home = new Map(adding.map(mesh => [mesh, about(mesh)[0] ?? null]));
    const outer = new Map();
    for (const mesh of adding) { const groups = about(mesh); groups.forEach((group, i) => outer.set(group, groups[i + 1] ?? null)); }
    // Where things stand in the fold. A shape stands at its place among the form's shapes (the order of their ids), and a
    // group where the first thing in it stands. But a set stands where its piece that was there before the Slice stands
    // (`sliceFirst`; the first by id should there be two), so that the pieces together fold as the form did before it
    // was sliced, and the fresh ids of the other side do not count. With no such piece here a set stands like any group.
    const places = new Map();
    const first = group => {
      if (places.has(group)) return places.get(group);
      const there = typeof group === 'string' ? sets.get(group).filter(node => node.userData.sliceFirst === true).sort((a, b) => collator.compare(a.uuid, b.uuid))[0] : null;
      const place = there ? live.has(there) ? first(there) : Math.min(...holds(there).map(mesh => order.get(mesh)))
        : Math.min(...adding.filter(mesh => home.get(mesh) === group).map(mesh => order.get(mesh)), ...[...outer].filter(([, around]) => around === group).map(([inner]) => first(inner)));
      places.set(group, place);
      return place;
    };
    const members = group => [...adding.filter(mesh => home.get(mesh) === group).map(mesh => ({ mesh, at: order.get(mesh), rank: 0 })),
      ...[...outer].filter(([inner, around]) => around === group && !(typeof inner !== 'string' && cuttingGroup(inner))).map(([inner]) => ({ group: inner, at: first(inner), rank: 1 }))]
      .sort((a, b) => a.at - b.at || a.rank - b.rank);
    // The roundest a smooth cut of a group may be: half the thinnest wall in it (a cutting group's inside is not in it).
    const rim = group => {
      const own = group && typeof group !== 'string' && (shellGroup(group) || walled(group)) ? [f(f(normalizeSDF(group.userData.sdf).wall ?? group.userData.sdf.wall) * .5)] : [];
      const inner = members(group).flatMap(item => item.group ? [rim(item.group)] : []).filter(value => value !== null);
      return [...own, ...inner].reduce((thinnest, value) => thinnest === null ? value : Math.min(thinnest, value), null);
    };
    const code = mesh => { const sdf = normalizeSDF(mesh.userData.sdf); return sdf.operation === 'subtract' ? sdf.hardCut ? 3 : 1 : sdf.hardEdge ? 4 : 2; };
    const groupCode = node => node.userData.sdf.operation === 'intersect' ? 2 : node.userData.sdf.hardCut === true ? 3 : 1;
    // A group at one sample: its value and the largest Blend in it, or null where it holds nothing here.
    const valueOf = (group, i) => {
      let value = null, blend = 0;
      const set = typeof group === 'string';
      for (const item of members(group)) {
        const next = item.mesh ? { value: own.get(item.mesh)[i], blend: blendOf(item.mesh) } : valueOf(item.group, i);
        if (!next) continue;
        if (value === null) { value = next.value; blend = next.blend; continue; }
        blend = Math.max(blend, next.blend);
        // Pieces of a Slice join with no blend, and where both read exactly 0 the join is just inside. Everything else blends.
        value = set ? value === 0 && next.value === 0 ? JUST_INSIDE : value <= next.value ? value : next.value : blended(value, next.value, blend);
      }
      if (value === null) return null;
      if (!set && group && (shellGroup(group) || walled(group))) value = Math.max(value, f(f(-value) - f(normalizeSDF(group.userData.sdf).wall ?? group.userData.sdf.wall)));
      const round = rim(group);
      for (const operation of [1, 2, 3, 4]) {
        for (const mesh of cutters.get(group) ?? []) if (code(mesh) === operation) {
          const other = operation === 1 || operation === 3 ? -own.get(mesh)[i] : own.get(mesh)[i];
          value = cutBy(value, other, operation >= 3 ? 0 : Math.max(blend, blendOf(mesh)), round);
        }
        for (const node of cuttingGroups) if (cutsIn(node) === group && groupCode(node) === operation) {
          const bite = valueOf(node, i);
          if (bite) value = cutBy(value, operation === 1 || operation === 3 ? -bite.value : bite.value, operation >= 3 ? 0 : Math.max(blend, f(Math.min(1000, Math.max(0, node.userData.sdf.blend ?? 0)))), round);
        }
      }
      return { value, blend };
    };
    for (let i = 0; i < count; i++) { const value = valueOf(null, i)?.value ?? 1; if (value < least[i]) least[i] = value; }
  }
  return least;
}
