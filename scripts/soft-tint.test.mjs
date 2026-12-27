import test from 'node:test';
import assert from 'node:assert/strict';
import { displayKinds, displaySources, standInRenderer, withoutDefine } from './display-sources.mjs';
import { load } from './load-typescript.mjs';

// A soft selection's gradient on the clay (src/soft-tint.ts; SOFT_TINT in src/sdf-raymarch.ts, variantMaterial
// beside it; docs/soft-selection.md).
// - Nobody without a soft selection pays for it: its lines lie between `#ifdef SOFT_TINT` and its `#endif`, which
//   only a variant program defines, compiled in the background for the group that holds the shape being edited.
//   (`node scripts/display-sources.mjs <commit> SOFT_TINT` compares the sources with another commit's, to the byte.)
// - It reads no distances and no texture: a pixel's place against at most 32 stretches, once, after the march.
// - The falloff in the shader is the one the points are weighed by (cage-soft.ts softWeight): its GLSL is read out
//   of the shader here and must match the text recorded below, beside its JavaScript twin, which is then held
//   against softWeight.
// Wrong versions each seen to fail a test here: the lines outside the define; the variant asked for with no tint,
// for a group that does not hold the shape, for a bent group, or under Analysis; drawn before it is linked; made
// again each time the tint comes back; the passes' programs made from the variant; one that does not link tried
// again; the reach, the falloff's number or a stretch's weight not handed over; a stretch of an earlier tint left
// counted; more than 32 stretches handed over, or the lightest kept; Smooth and Sharp exchanged in the shader.
const root = new URL('..', import.meta.url);
const { THREE, raymarch, kinds } = await displayKinds(root);
const { createRaymarchPreview } = raymarch;
const { softTint, softStretches, SOFT_STRETCHES, SOFT_CURVE_INDEX } = await load('soft-tint');
const { softWeight, SOFT_CURVES } = await load('cage-soft');

const holds = material => 'SOFT_TINT' in material.defines;
/** A tint of `object`: one point chosen at (1, 2, 3), and an edge at half weight. */
const tintOf = (object, more = {}) => ({ object, stretches: softStretches([{ a: [1, 2, 3], b: [1, 2, 3], weight: 1 }, { a: [0, 0, 0], b: [4, 0, 0], weight: .5 }]), reach: 25, curve: SOFT_CURVE_INDEX.sharp, ...more });
/** A display over a renderer that compiles in the background. */
async function withDisplay(run) {
  const scene = new THREE.Scene(), renderer = standInRenderer(), preview = createRaymarchPreview(scene, renderer);
  const boxes = () => scene.children.filter(child => child.userData.gpuPreview && child.visible);
  try { softTint.tint = null; await run({ renderer, preview, show: (groups, analysis = null) => { preview.show(groups, 1e-3, 1.5, undefined, analysis); return boxes().map(box => box.material); } }); }
  finally { softTint.tint = null; softTint.shown = 'off'; preview.dispose(); }
}
/** The lines of each stretch of `source` between `#ifdef SOFT_TINT` and its `#endif`, comments left out. */
function tintBlocks(source) {
  const blocks = [];
  let block = null;
  for (const line of source.split('\n').map(line => line.trim())) {
    if (line === '#ifdef SOFT_TINT') block = [];
    else if (block && line === '#endif') { blocks.push(block); block = null; }
    else if (block && line && !line.startsWith('//')) block.push(line);
  }
  return blocks;
}

test('with no soft selection, no program holds the gradient: the sources are the same without its lines, and nothing is compiled for it', async () => {
  const sources = await displaySources(root);
  assert.equal(sources.length, 10);
  for (const { name, fragment, defines } of sources) {
    assert.ok(!('SOFT_TINT' in defines), `${name}: not defined for a plain program`);
    const plain = withoutDefine(fragment, 'SOFT_TINT');
    assert.doesNotMatch(plain, /softA|softB|softLook|SOFT_TINT/, `${name}: nothing of the gradient outside its lines`);
    const blocks = tintBlocks(fragment);
    assert.equal(blocks.length, 2, `${name}: its uniforms, and the tint of a pixel`);
    // It reads no distances and no texture, and has no march of its own: one loop over the stretches.
    const lines = blocks.flat().join('\n');
    assert.doesNotMatch(lines, /\bfield\(|texture\(|texelFetch\(|volume/, `${name}: no reading`);
    assert.equal(lines.match(/\bfor \(/g).length, 1);
    assert.match(lines, new RegExp(`uniform vec4 softA\\[${SOFT_STRETCHES}\\];`));
  }
  for (const [name, make] of Object.entries(kinds)) await withDisplay(({ renderer, show }) => {
    show([make()]); renderer.ready = () => true;
    const [material] = show([make()]);
    assert.ok(!holds(material), `${name}: its own plain program draws`);
    assert.deepEqual(renderer.compiled.map(holds), [false], `${name}: one program compiled, the group's own`);
    assert.equal(softTint.shown, 'off');
    assert.equal(material.uniforms.softLook.value.x, 0, 'no stretch counted');
  });
});

test('a tint asked for: the variant is compiled in the background for the group that holds the shape, the plain one draws until it is linked, and it is kept', async () => {
  await withDisplay(({ renderer, preview, show }) => {
    const ball = kinds['a ball'], group = ball();
    softTint.tint = tintOf(group.shapes[0]);
    show([group]); renderer.ready = material => !holds(material);
    const [plain] = show([group]);
    assert.ok(!holds(plain)); assert.equal(softTint.shown, 'waiting'); assert.deepEqual(renderer.compiled.map(holds), [false], 'not in its first frame');
    const [still] = show([group]);
    assert.equal(still, plain, 'the plain program until the variant is linked'); assert.equal(softTint.shown, 'waiting');
    assert.deepEqual(renderer.compiled.map(holds), [false, true], 'the variant: compiled in the background');
    const variant = renderer.compiled[1];
    assert.equal(variant.fragmentShader, plain.fragmentShader, 'the same source, with SOFT_TINT defined');
    assert.deepEqual(Object.keys(variant.defines).sort(), [...Object.keys(plain.defines), 'SOFT_TINT'].sort());
    assert.equal(variant.uniforms, plain.uniforms, 'on the same uniforms');
    renderer.ready = () => true;
    assert.equal(show([group])[0], variant); assert.equal(softTint.shown, 'ready');
    // The tint's own numbers: how many stretches, the reach, the falloff, the strength; each stretch's ends and weight.
    const look = variant.uniforms.softLook.value, a = variant.uniforms.softA.value, b = variant.uniforms.softB.value;
    assert.deepEqual([look.x, look.y, look.z], [2, 25, SOFT_CURVE_INDEX.sharp]); assert.ok(look.w > .5 && look.w <= 1);
    assert.deepEqual([a[0].toArray(), b[0].toArray().slice(0, 3), a[1].toArray(), b[1].toArray().slice(0, 3)], [[1, 2, 3, 1], [1, 2, 3], [0, 0, 0, .5], [4, 0, 0]]);
    // The passes' programs are made from the plain one.
    const camera = new THREE.PerspectiveCamera(); renderer.drawn.length = 0;
    preview.drawData(renderer, camera, 3);
    assert.deepEqual(renderer.drawn.map(drawn => Object.keys(drawn.defines).filter(name => /PASS|SOFT/.test(name))), [['DATA_PASS']]);
    // A shorter tint: no stretch of the earlier one is counted. None: the plain program again, and nothing counted.
    softTint.tint = tintOf(group.shapes[0], { stretches: softStretches([{ a: [9, 9, 9], b: [9, 9, 9], weight: 1 }]), reach: 7, curve: SOFT_CURVE_INDEX.dome });
    assert.equal(show([group])[0], variant);
    assert.deepEqual([look.x, look.y, look.z, a[0].toArray()], [1, 7, SOFT_CURVE_INDEX.dome, [9, 9, 9, 1]]);
    softTint.tint = null;
    assert.equal(show([group])[0], plain); assert.equal(softTint.shown, 'off'); assert.equal(look.x, 0);
    // Asked for again: the same variant, compiled once however often soft selection is switched.
    for (let turn = 0; turn < 3; turn++) { softTint.tint = tintOf(group.shapes[0]); assert.equal(show([group])[0], variant); softTint.tint = null; show([group]); }
    assert.equal(renderer.compiled.filter(holds).length, 1);
  });
});

test('only the group that holds the shape is tinted; a bent group has no variant; Analysis and Matrix keep their colours', async () => {
  await withDisplay(({ renderer, show }) => {
    const groups = [kinds['a ball'](), kinds['five shapes, cut and kept']()];
    softTint.tint = tintOf(groups[1].shapes[0]);
    show(groups); renderer.ready = () => true; show(groups);
    const materials = show(groups);
    assert.deepEqual(materials.map(holds), [false, true]); assert.equal(softTint.shown, 'ready');
    assert.deepEqual(materials.map(material => material.uniforms.softLook.value.x), [0, 2], 'the other group counts no stretch');
    // Under Analysis the surface's colours are its own: the plain programs, and nothing asked.
    const analysis = { mode: 1, direction: new THREE.Vector3(0, 1, 0), threshold: 0 };
    assert.deepEqual(show(groups, analysis).map(holds), [false, false]); assert.equal(softTint.shown, 'off');
    // A shape in no group shown: nothing to tint.
    softTint.tint = tintOf(new THREE.Mesh());
    assert.deepEqual(show(groups).map(holds), [false, false]); assert.equal(softTint.shown, 'unavailable');
  });
  await withDisplay(({ renderer, show }) => {
    const bent = kinds['a ball bent by a lattice']();
    softTint.tint = tintOf(bent.shapes[0]);
    show([bent]); renderer.ready = () => true; show([bent]);
    const [material] = show([bent]);
    assert.ok(!holds(material) && 'WARPED' in material.defines); assert.equal(softTint.shown, 'unavailable');
    assert.ok(!renderer.compiled.some(holds), 'no bent program with the gradient in it is ever compiled');
  });
});

test('a variant that does not link is not drawn or tried again: the plain program, and a warning said once', async () => {
  const warn = console.warn, warned = [];
  console.warn = message => warned.push(String(message));
  try {
    await withDisplay(({ renderer, show }) => {
      const group = kinds['a ball']();
      softTint.tint = tintOf(group.shapes[0]);
      renderer.links = material => !holds(material);
      show([group]); renderer.ready = () => true; show([group]);
      assert.ok(!holds(show([group])[0]), 'the plain program draws'); assert.equal(softTint.shown, 'unavailable');
      assert.equal(warned.length, 1); assert.match(warned[0], /^The soft selection's gradient on the surface did not compile here; the points' own tint shows it instead\.\nno room$/);
      for (let turn = 0; turn < 3; turn++) { softTint.tint = null; show([group]); softTint.tint = tintOf(group.shapes[0]); assert.ok(!holds(show([group])[0])); }
      assert.equal(warned.length, 1, 'said once'); assert.equal(renderer.compiled.filter(holds).length, 1, 'and compiled once');
    });
  } finally { console.warn = warn; }
});

test('the falloff in the shader is the one the points are weighed by, and a tint holds at most 32 stretches, the heaviest', async () => {
  const [{ fragment }] = await displaySources(root);
  const line = tintBlocks(fragment)[1].find(each => each.startsWith('float w ='));
  assert.equal(line, 'float w = softLook.z < 0.5 ? 1.0 - t * t * t * (10.0 - 15.0 * t + 6.0 * t * t) : softLook.z < 1.5 ? 1.0 - t : softLook.z < 2.5 ? (1.0 - t) * (1.0 - t) : sqrt(1.0 - t * t);');
  // Its JavaScript twin, word for word.
  const twin = (z, t) => z < 0.5 ? 1.0 - t * t * t * (10.0 - 15.0 * t + 6.0 * t * t) : z < 1.5 ? 1.0 - t : z < 2.5 ? (1.0 - t) * (1.0 - t) : Math.sqrt(1.0 - t * t);
  assert.deepEqual(SOFT_CURVES.map(curve => SOFT_CURVE_INDEX[curve]), [0, 1, 2, 3], 'each falloff by its number');
  for (const curve of SOFT_CURVES) for (let i = 0; i <= 20; i++) {
    const t = i / 20;
    assert.ok(Math.abs(twin(SOFT_CURVE_INDEX[curve], t) - softWeight(t * 40, 40, curve)) < 1e-12, `${curve} at ${t}`);
  }
  // The distance is to the stretch from end to end, and a stretch's own weight scales it.
  assert.match(tintBlocks(fragment)[1].join('\n'), /float t = clamp\(length\(from - along \* clamp\(dot\(from, along\) \/ max\(dot\(along, along\), 1e-20\), 0\.0, 1\.0\)\) \/ softLook\.y, 0\.0, 1\.0\);/);
  assert.match(tintBlocks(fragment)[1].join('\n'), /most = max\(most, softA\[i\]\.w \* w\);/);
  // Seven numbers a stretch; past 32, the heaviest are kept.
  assert.deepEqual([...softStretches([{ a: [1, 2, 3], b: [4, 5, 6], weight: .25 }])], [1, 2, 3, 4, 5, 6, .25]);
  const many = Array.from({ length: 40 }, (_, i) => ({ a: [i, 0, 0], b: [i, 1, 0], weight: i < 10 ? .5 : 1 })), kept = softStretches(many);
  assert.equal(kept.length, 7 * SOFT_STRETCHES);
  assert.equal(Array.from({ length: SOFT_STRETCHES }, (_, i) => kept[7 * i + 6]).filter(weight => weight === 1).length, 30, 'all thirty of the heavier, and two of the lighter');
});
