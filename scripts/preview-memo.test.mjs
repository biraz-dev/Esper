import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// The GPU display's groups kept from frame to frame (src/preview-memo.ts, as
// main.ts's frame uses it): whatever is edited, the groups it hands back are
// the groups made afresh, value for value; and a frame that changes nothing
// makes none.
const wasm = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)))).exports;
const { previewGroup, previewProgram } = await load('sdf-raymarch');
const { sdfPreviewShapes, sdfSeed, isSDF } = await load('sdf');
const { createPreviewMemo } = await load('preview-memo');
const { setWireDisplay } = await load('wire-display');

// As the frame regroups (every SDF drawn).
const regrouper = (objects, selected, render) => () => {
  const drawn = new Set(objects.filter(isSDF)), active = selected[selected.length - 1], marked = new Set(selected);
  const selection = mesh => render.active ? 0 : mesh === active ? 2 : marked.has(mesh) ? 1 : 0;
  const undrawable = new Set();
  const sources = drawn.size ? sdfPreviewShapes(objects, drawn, undrawable, () => null) : [];
  const groups = sources.map(source => source && previewGroup(source, previewProgram(wasm, source), selection, true));
  return { undrawable, sources, groups, shortcuts: groups.map(group => group && group.shortcuts.slice()) };
};
// Everything a frame reads of them, as plain values (objects by their ids; materials by what the shader is given too).
const plain = value => {
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof THREE.Mesh || value instanceof THREE.Texture) return `#${value.uuid}`;
  if (value instanceof THREE.Material) return [`#${value.uuid}`, value.matcap?.uuid, value.color?.r, value.color?.g, value.color?.b];
  if (ArrayBuffer.isView(value)) return Array.from(value);
  if (value instanceof Set) return [...value].map(plain);
  if (value instanceof THREE.Box3) return [...value.min.toArray(), ...value.max.toArray()];
  if (Array.isArray(value)) return value.map(plain);
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, plain(entry)]));
};

test('the kept groups are the groups made afresh, whatever is edited', () => {
  let seed = 2026;
  const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
  const pick = list => list[Math.floor(random() * list.length)];
  const KINDS = ['sphere', 'cube', 'cone', 'cylinder', 'torus'], matcaps = [new THREE.Texture(), new THREE.Texture(), new THREE.Texture()];
  const helper = (kind, extra = {}) => { const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial()); mesh.userData = { kind, parentId: null, ...extra }; mesh.position.set(random() * 6, random() * 6, 0); return mesh; };
  const shape = () => {
    const mesh = new THREE.Mesh(sdfSeed(), new THREE.MeshMatcapMaterial({ matcap: pick(matcaps) }));
    mesh.userData = { kind: `sdf-${pick(KINDS)}`, sdf: { operation: random() < .2 ? 'subtract' : 'union', blend: .25 }, parentId: null, shading: 'white' };
    mesh.position.set(random() * 6, random() * 6, random() * 2);
    return mesh;
  };
  const objects = Array.from({ length: 10 }, shape), render = { active: false };
  let selected = [objects[0]];
  const sdfs = () => objects.filter(isSDF), some = kind => objects.filter(object => object.userData.kind === kind);
  const drop = index => { const [gone] = objects.splice(index, 1); selected = selected.filter(mesh => mesh !== gone); };
  const edits = {
    move: () => { pick(objects).position.x += random() - .5; },
    turn: () => { pick(objects).rotation.y += random(); },
    scale: () => { pick(sdfs()).scale.set(.5 + random(), .5 + random(), .5 + random()); },
    blendInPlace: () => { pick(sdfs()).userData.sdf.blend = Math.round(random() * 4) / 8; },
    settingsReplaced: () => { const m = pick(sdfs()); m.userData.sdf = { ...m.userData.sdf, operation: pick(['union', 'subtract', 'intersect']) }; },
    parameter: () => { const m = pick(sdfs()); m.userData.sdf.radius = .3 + random(); m.userData.sdf.size = [.5 + random(), 1, 1]; },
    hardCut: () => { const m = pick(sdfs()); if (random() < .5) m.userData.sdf.hardCut = true; else delete m.userData.sdf.hardCut; },
    kind: () => { pick(sdfs()).userData.kind = `sdf-${pick(KINDS)}`; },
    add: () => { if (objects.length < 24) objects.push(shape()); },
    remove: () => { if (objects.length > 5) drop(Math.floor(random() * objects.length)); },
    reorder: () => { const [moved] = objects.splice(Math.floor(random() * objects.length), 1); objects.splice(Math.floor(random() * (objects.length + 1)), 0, moved); },
    colour: () => { pick(sdfs()).material.color.setHex(Math.floor(random() * 0xffffff)); },
    colourChannel: () => { pick(sdfs()).material.color.g = random(); },
    matcap: () => { pick(sdfs()).material.matcap = random() < .2 ? null : pick(matcaps); },
    material: () => { const m = pick(sdfs()); m.material = m.material.clone(); },
    otherMaterial: () => { pick(sdfs()).material = random() < .5 ? new THREE.MeshBasicMaterial() : new THREE.MeshMatcapMaterial({ matcap: pick(matcaps) }); },
    edges: () => { const m = pick(sdfs()); if (m.material.isMeshMatcapMaterial) setWireDisplay(m.material, pick(['off', 'shaded', 'flat', 'wire'])); },
    wireframe: () => { pick(sdfs()).material.wireframe = random() < .5; },
    select: () => { selected = Array.from({ length: Math.floor(random() * 3) }, () => pick(objects)).filter((mesh, i, list) => list.indexOf(mesh) === i); },
    activeOther: () => { selected = [...selected].reverse(); },
    render: () => { render.active = !render.active; },
    hide: () => { const m = pick(objects); m.userData.hidden = !m.userData.hidden; },
    isolate: () => { const m = pick(objects); m.userData.isolatedOut = !m.userData.isolatedOut; },
    group: () => { const g = helper('null'); objects.push(g); for (const m of sdfs().filter(() => random() < .3)) m.userData.parentId = g.uuid; },
    ungroup: () => { pick(sdfs()).userData.parentId = null; },
    cuttingNull: () => { const g = pick(some('null')); if (g) g.userData.sdf = random() < .5 ? { operation: pick(['subtract', 'intersect']), blend: .1 } : undefined; },
    shellNull: () => { const g = pick(some('null')); if (g) g.userData.sdf = random() < .5 ? { shell: true, wall: .05 + random() * .1 } : undefined; },
    lattice: () => { if (some('lattice').length < 2) { const offsets = new Array(81).fill(0); offsets[4] = .3; objects.push(helper('lattice', { parentId: pick(sdfs()).uuid, lattice: { divisions: [3, 3, 3], offsets, targets: null } })); } },
    latticePoint: () => { const l = pick(some('lattice')); if (l) l.userData.lattice.offsets[Math.floor(random() * 81)] = random() - .5; },
    field: () => { if (some('field').length < 2) objects.push(helper('field', { parentId: pick(sdfs()).uuid, field: { radius: 1, strength: 1, falloff: 'smooth', translation: [.2, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } })); },
    fieldStrength: () => { const f = pick(some('field')); if (f) f.userData.field.strength = random(); },
    fieldTargets: () => { const f = pick(some('field')); if (f) f.userData.fieldTargets = random() < .5 ? null : [pick(sdfs()).uuid]; },
    mirror: () => { if (some('symmetry').length < 2) { const g = helper('symmetry'); objects.push(g); for (const m of sdfs().filter(() => random() < .3)) m.userData.parentId = g.uuid; } },
    curveChild: () => { if (!some('curve').length) objects.push(helper('curve', { parentId: pick(sdfs()).uuid, curve: { points: [] } })); },
    dropHelper: () => { const i = objects.findIndex(o => !isSDF(o) && random() < .3); if (i >= 0) drop(i); },
    nothing: () => {},
    // Back to a scene the display draws: matcaps, no edges, nothing hidden, no array or mirror above.
    heal: () => {
      for (const m of sdfs()) {
        if (!m.material.isMeshMatcapMaterial || !m.material.matcap) m.material = new THREE.MeshMatcapMaterial({ matcap: pick(matcaps) });
        setWireDisplay(m.material, 'off'); m.userData.hidden = false; m.userData.isolatedOut = false;
      }
      for (let i = objects.length - 1; i >= 0; i--) if (['curve', 'symmetry'].includes(objects[i].userData.kind)) drop(i);
      for (const g of some('null')) g.userData.hidden = false;
    },
  };
  const names = [...Object.keys(edits), 'nothing', 'nothing', 'nothing', 'heal', 'heal', 'heal'], memo = createPreviewMemo();
  let reused = 0, drawn = 0;
  for (let frame = 0; frame < 1500; frame++) {
    const name = pick(names);
    edits[name]();
    if (!sdfs().length) objects.push(shape());
    const regroup = regrouper(objects, selected, render);
    let made = false;
    const kept = memo.get(objects, [render.active, ...selected], () => { made = true; return regroup(); });
    // (As the frame does before it draws them.)
    kept.groups.forEach((group, i) => { if (group) group.shortcuts.set(kept.shortcuts[i]); });
    const fresh = regroup();
    assert.deepEqual(plain(kept), plain(fresh), `frame ${frame}, after ${name}`);
    if (name === 'nothing') assert(!made, `frame ${frame}: nothing changed, nothing made again`);
    // Drawing can turn a group's planes back into boxes (a close view): the next frame has them back.
    for (const group of kept.groups) if (group && random() < .3) group.shortcuts.fill(0);
    if (!made) reused++;
    drawn += fresh.groups.filter(Boolean).length;
  }
  assert(reused > 150, `frames reused their groups (${reused})`);
  assert(drawn > 1500, `and most frames drew some (${drawn})`);
});

test('a memo that is cleared, or whose making failed, makes its value again', () => {
  const memo = createPreviewMemo(), objects = [new THREE.Mesh(sdfSeed(), new THREE.MeshMatcapMaterial({ matcap: new THREE.Texture() }))];
  objects[0].userData = { kind: 'sdf-sphere', sdf: { operation: 'union', blend: 0 }, parentId: null };
  let made = 0;
  const make = () => ++made;
  assert.equal(memo.get(objects, [], make), 1); assert.equal(memo.get(objects, [], make), 1, 'kept');
  memo.clear(); assert.equal(memo.get(objects, [], make), 2, 'cleared: made again');
  objects[0].position.x = 1;
  assert.throws(() => memo.get(objects, [], () => { throw new Error('no'); }));
  assert.equal(memo.get(objects, [], make), 3, 'a failed making is not kept');
  assert.equal(memo.get(objects, [1], make), 4, 'what the caller adds counts'); assert.equal(memo.get(objects, [1], make), 4);
});

test("the memo's key reads every setting the mesher's own key reads", async () => {
  // (The grouping is the mesher's: a setting it comes to read must be in the memo's key too.)
  const { SCENE_FIELDS } = await load('preview-memo');
  const source = readFileSync(new URL('../src/progressive-sdf.ts', import.meta.url), 'utf8');
  const list = /^const fields = \[([^\]]+)\];/m.exec(source);
  assert.ok(list, "progressive-sdf.ts's list of settings was not found where it was");
  const fields = list[1].split(',').map(name => name.trim().replace(/'/g, ''));
  assert.ok(fields.length >= 14);
  for (const field of fields) assert.ok(SCENE_FIELDS.includes(field), `the memo's key does not read '${field}'`);
});
