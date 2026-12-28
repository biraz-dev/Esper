import test from 'node:test';
import assert from 'node:assert/strict';
import { displayKinds, displaySources, standInRenderer, withoutDefine } from './display-sources.mjs';
import { load } from './load-typescript.mjs';
import { hand } from './cage-hand.mjs';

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
// After the review (27 December) these too: the tint kept in a render, or under Matrix; the two kinds of variant
// sharing their tables, or their count of failures; the shader's loop reading a stretch past the count, its guard
// dropped, or its colours run backwards (the lines are recorded below); the display taking more stretches than
// it holds from a tint handed to it whole; hide() not telling; a stretch with a place that is no number kept.
const root = new URL('..', import.meta.url);
const { THREE, raymarch, kinds } = await displayKinds(root);
const { createRaymarchPreview, matrixLook } = raymarch;
const { softTint, softStretches, softPointsShown, SOFT_STRETCHES, SOFT_CURVE_INDEX } = await load('soft-tint');
const { softWeight, SOFT_CURVES } = await load('cage-soft');

const holds = material => 'SOFT_TINT' in material.defines;
/** A tint of `object`: one point chosen at (1, 2, 3), and an edge at half weight. */
const tintOf = (object, more = {}) => ({ object, stretches: softStretches([{ a: [1, 2, 3], b: [1, 2, 3], weight: 1 }, { a: [0, 0, 0], b: [4, 0, 0], weight: .5 }]), reach: 25, curve: SOFT_CURVE_INDEX.sharp, ...more });
/** A display over a renderer that compiles in the background. */
async function withDisplay(run) {
  const scene = new THREE.Scene(), renderer = standInRenderer(), preview = createRaymarchPreview(scene, renderer);
  const boxes = () => scene.children.filter(child => child.userData.gpuPreview && child.visible);
  const boxesOf = () => boxes().map(box => box.material);
  try { softTint.tint = null; await run({ renderer, preview, boxesOf, show: (groups, analysis = null) => { preview.show(groups, 1e-3, 1.5, undefined, analysis); return boxes().map(box => box.material); } }); }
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

const { softAlong } = await load('cage-soft'), { cageLinks } = await load('cage-parts');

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

test('only the group that holds the shape is tinted; a bent group has a variant of its own; Analysis and Matrix keep their colours', async () => {
  await withDisplay(({ renderer, preview, show, boxesOf }) => {
    const groups = [kinds['a ball'](), kinds['five shapes, cut and kept']()];
    softTint.tint = tintOf(groups[1].shapes[0]);
    show(groups); renderer.ready = () => true; show(groups);
    const materials = show(groups);
    assert.deepEqual(materials.map(holds), [false, true]); assert.equal(softTint.shown, 'ready');
    assert.deepEqual(materials.map(material => material.uniforms.softLook.value.x), [0, 2], 'the other group counts no stretch');
    // Under Analysis the surface's colours are its own: the plain programs, and nothing asked.
    const analysis = { mode: 1, direction: new THREE.Vector3(0, 1, 0), threshold: 0 };
    assert.deepEqual(show(groups, analysis).map(holds), [false, false]); assert.equal(softTint.shown, 'off');
    // Under Matrix too, and in a render, which shows no selection (drawn with no outline).
    const matrix = { mode: 3, direction: new THREE.Vector3(0, 1, 0), threshold: 0, pieces: { grid: new THREE.Data3DTexture(new Uint8Array(8), 2, 2, 2),
      origin: new THREE.Vector3(), cell: 1, dims: new THREE.Vector3(2, 4, 2), pulls: [new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, -1, 0)], comfortable: .05, stale: false, solo: -1, allowance: .3 } };
    assert.deepEqual(show(groups, matrix).map(holds), [false, false]); assert.equal(softTint.shown, 'off');
    assert.deepEqual(show(groups).map(holds), [false, true]);
    preview.show(groups, 1e-3, 0);
    assert.deepEqual(boxesOf(preview).map(holds), [false, false], 'a render'); assert.equal(softTint.shown, 'off');
    assert.deepEqual(show(groups).map(holds), [false, true]);
    // Hidden: told; with nothing asked, off.
    let told = 0; const was = softTint.told; softTint.told = () => told++;
    preview.hide(); assert.deepEqual([softTint.shown, told], ['unavailable', 1]);
    softTint.tint = null; preview.hide(); assert.deepEqual([softTint.shown, told], ['off', 2]);
    softTint.told = was;
    softTint.tint = tintOf(groups[1].shapes[0]);
    // A tint handed over whole with more stretches than the display holds: the first 32, and no more.
    softTint.tint = tintOf(groups[1].shapes[0], { stretches: new Float32Array(7 * 40).fill(1) });
    assert.deepEqual(show(groups).map(material => material.uniforms.softLook.value.x), [0, SOFT_STRETCHES]);
    // A shape in no group shown: nothing to tint.
    softTint.tint = tintOf(new THREE.Mesh());
    assert.deepEqual(show(groups).map(holds), [false, false]); assert.equal(softTint.shown, 'unavailable');
  });
  await withDisplay(({ renderer, show }) => {
    const bent = kinds['a ball bent by a lattice']();
    softTint.tint = tintOf(bent.shapes[0]);
    show([bent]); renderer.ready = () => true; show([bent]);
    const [material] = show([bent]);
    // (Since soft spots, 27 December: a Field is left under the shape, and the gradient goes on over it.)
    assert.ok(holds(material) && 'WARPED' in material.defines); assert.equal(softTint.shown, 'ready');
    softTint.tint = null;
    const [plain] = show([bent]);
    assert.ok(!holds(plain) && 'WARPED' in plain.defines, 'with nothing to tint, the bent program without it');
  });
});

test('the gradient\'s variant and Matrix\'s are two: each program has one of each, and one kind that does not compile here does not stop the other', async () => {
  const shading = solo => ({ mode: 3, direction: new THREE.Vector3(0, 1, 0), threshold: 0, pieces: { grid: new THREE.Data3DTexture(new Uint8Array(8), 2, 2, 2),
    origin: new THREE.Vector3(), cell: 1, dims: new THREE.Vector3(2, 4, 2), pulls: [new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, -1, 0)], comfortable: .05, stale: false, solo, allowance: .3 } });
  const held = material => 'MATRIX_HELD' in material.defines, look = { ...matrixLook };
  try {
    matrixLook.blocked = true; matrixLook.whole = true;
    await withDisplay(({ renderer, show }) => {
      const group = kinds['a ball']();
      softTint.tint = tintOf(group.shapes[0]);
      show([group]); renderer.ready = () => true; show([group]);
      const [soft] = show([group]);
      assert.ok(holds(soft) && !held(soft));
      // Matrix with a piece out, on the same program: its own variant, another material.
      show([group], shading(1)); show([group], shading(1));
      const [matrix] = show([group], shading(1));
      assert.ok(held(matrix) && !holds(matrix) && matrix !== soft, 'Matrix\'s own');
      assert.equal(show([group])[0], soft, 'and the gradient\'s again');
      assert.deepEqual(renderer.compiled.map(material => [holds(material), held(material)]), [[false, false], [true, false], [false, true]], 'the program, and one variant of each kind');
    });
    // Where the gradient does not compile (two tried, then none asked for), Matrix's look is still to be had.
    const warn = console.warn, warned = [];
    console.warn = message => warned.push(String(message));
    try {
      await withDisplay(({ renderer, show }) => {
        const makers = [kinds['a ball'], kinds['five shapes, cut and kept'], kinds['a converted mesh']];
        renderer.links = material => !holds(material); renderer.ready = () => true;
        for (const make of makers) { const group = make(); softTint.tint = tintOf(group.shapes[0]); show([group]); show([group]); assert.ok(!holds(show([group])[0])); }
        assert.equal(renderer.compiled.filter(holds).length, 2, 'two tried, the third not asked for'); assert.equal(warned.length, 1);
        softTint.tint = null;
        const group = kinds['a ball']();
        show([group], shading(1)); show([group], shading(1));
        assert.ok(held(show([group], shading(1))[0]), 'Matrix\'s variant, made and drawn');
      });
    } finally { console.warn = warn; }
  } finally { Object.assign(matrixLook, look); }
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
  const line = tintBlocks(fragment)[0].find(each => each.startsWith('float softFall('));
  assert.equal(line, 'float softFall(float t) { return softLook.z < 0.5 ? 1.0 - t * t * t * (10.0 - 15.0 * t + 6.0 * t * t) : softLook.z < 1.5 ? 1.0 - t : softLook.z < 2.5 ? (1.0 - t) * (1.0 - t) : sqrt(1.0 - t * t); }');
  // Its JavaScript twin, word for word.
  const twin = (z, t) => z < 0.5 ? 1.0 - t * t * t * (10.0 - 15.0 * t + 6.0 * t * t) : z < 1.5 ? 1.0 - t : z < 2.5 ? (1.0 - t) * (1.0 - t) : Math.sqrt(1.0 - t * t);
  assert.deepEqual(SOFT_CURVES.map(curve => SOFT_CURVE_INDEX[curve]), [0, 1, 2, 3], 'each falloff by its number');
  for (const curve of SOFT_CURVES) for (let i = 0; i <= 20; i++) {
    const t = i / 20;
    assert.ok(Math.abs(twin(SOFT_CURVE_INDEX[curve], t) - softWeight(t * 40, 40, curve)) < 1e-12, `${curve} at ${t}`);
  }
  // The distance is to the stretch from end to end, and a stretch's own weight scales it.
  assert.match(tintBlocks(fragment)[1].join('\n'), /float t = clamp\(length\(from - along \* clamp\(dot\(from, along\) \/ max\(dot\(along, along\), 1e-20\), 0\.0, 1\.0\)\) \/ softLook\.y, 0\.0, 1\.0\);/);
  assert.match(tintBlocks(fragment)[1].join('\n'), /most = max\(most, softA\[i\]\.w \* softFall\(t\)\);/);
  // The whole of the tint's lines, as recorded: the loop stops at the count, Analysis, Matrix and the outline keep
  // their own colours, and the colours run from a dim red through orange to yellow.
  assert.deepEqual(tintBlocks(fragment)[1], [
    'if (analysis == 0 && ring.a <= 0.0 && softLook.x > 0.5) {',
    'float most = softLook.y < 0.0 && softLook.y > -1.5 ? softOwn[int(value.y + 0.5)] : 0.0, all = 0.0;',
    `for (int i = 0; i < ${SOFT_STRETCHES}; i++) {`,
    'if (float(i) >= softLook.x || softLook.y < 0.0 && softLook.y > -1.5) break;',
    'if (softLook.y < 0.0) {',
    'vec3 one = point - softA[i].xyz, other = point - softB[i].xyz;',
    'vec2 pull = vec2(dot(one, one), dot(other, other));',
    'pull = 1.0 / max(pull * pull * pull * pull, vec2(1e-20));',
    `if (float(i) + ${SOFT_STRETCHES}.0 >= softLook.x) pull.y = 0.0;`,
    'most += dot(pull, vec2(softOut(softA[i].w, one), softOut(softB[i].w, other))); all += pull.x + pull.y;',
    'continue;',
    '}',
    'vec3 a = softA[i].xyz, along = softB[i].xyz - a, from = point - a;',
    'float t = clamp(length(from - along * clamp(dot(from, along) / max(dot(along, along), 1e-20), 0.0, 1.0)) / softLook.y, 0.0, 1.0);',
    'most = max(most, softA[i].w * softFall(t));',
    '}',
    'if (all > 0.0) most = softFall(clamp(most / all, 0.0, 1.0));',
    'vec3 hue = most > 0.5 ? mix(vec3(0.89, 0.17, 0.01), vec3(1.0, 0.69, 0.033), 2.0 * most - 1.0) : mix(vec3(0.32, 0.01, 0.005), vec3(0.89, 0.17, 0.01), 2.0 * most);',
    'float light = dot(gl_FragColor.rgb, vec3(0.2126, 0.7152, 0.0722));',
    'gl_FragColor.rgb = mix(gl_FragColor.rgb, hue * (0.3 + 1.1 * light), softLook.w * smoothstep(0.0, 0.12, most));',
    '}',
  ]);
  // Seven numbers a stretch; past 32, the heaviest are kept. One with a place that is no number is left out.
  assert.equal(softStretches([{ a: [1, 2, NaN], b: [4, 5, 6], weight: 1 }, { a: [1, 2, 3], b: [4, 5, 6], weight: 1 }]).length, 7);
  assert.deepEqual([...softStretches([{ a: [1, 2, 3], b: [4, 5, 6], weight: .25 }])], [1, 2, 3, 4, 5, 6, .25]);
  const many = Array.from({ length: 40 }, (_, i) => ({ a: [i, 0, 0], b: [i, 1, 0], weight: i < 10 ? .5 : 1 })), kept = softStretches(many);
  assert.equal(kept.length, 7 * SOFT_STRETCHES);
  assert.equal(Array.from({ length: SOFT_STRETCHES }, (_, i) => kept[7 * i + 6]).filter(weight => weight === 1).length, 30, 'all thirty of the heavier, and two of the lighter');
});

// The shader's own reading of a cage's points, line for line (the test above holds the shader's text).
function spotTint(points, reach, curve, at) {
  let most = 0, all = 0;
  for (let i = 0; i < points.length; i += 4) {
    const from = [0, 1, 2].map(k => at[k] - points[i + k]), code = points[i + 3], out = Math.floor(code / 16384) * 2 / 1023, size = Math.floor(code % 16384 / 4096) / 3;
    const side = [Math.floor(code % 4096 / 64) * 2 / 63 - 1, code % 64 * 2 / 63 - 1], way = [...side, 1 - Math.abs(side[0]) - Math.abs(side[1])];
    if (way[2] < 0) [way[0], way[1]] = [(1 - Math.abs(side[1])) * (side[0] >= 0 ? 1 : -1), (1 - Math.abs(side[0])) * (side[1] >= 0 ? 1 : -1)];
    const length = Math.hypot(...way), pull = 1 / Math.max(from.reduce((sum, v) => sum + v * v, 0) ** 4, 1e-20);
    most += pull * (out + (out + size > 0 ? size * way.reduce((sum, v, k) => sum + v / length * from[k], 0) : Math.hypot(...from)) / reach); all += pull;
  }
  return softWeight(Math.min(1, Math.max(0, most / all)), 1, curve);
}

test('a cage\'s points for the tint: a finger tinted evenly from its tip down, no flat spot about its points, the finger beside it not at all', () => {
  const { record, at } = hand(5), links = cageLinks(record), tip = at.left.at(-1), up = record.verts[tip[0]][1], reach = 4;
  for (const curve of SOFT_CURVES) {
    const weights = softAlong(record.verts, links, tip.map(id => ({ a: record.verts[id], b: record.verts[id], weight: 1 })), reach, curve), points = softPointsShown(record.verts.map((place, id) => ({ at: place, weight: weights[id] })), links, reach, curve);
    let last = 2, judged = 0;
    for (let y = up; y > up - 3.5; y -= .05) {
      const got = [0, .5, 1].map(x => spotTint(points, reach, curve, [x, y, 0])), true_ = softWeight(up - y, reach, curve);
      // (The other finger stands half a finger's width away, nearer than the next ring of points: along that side it
      // darkens the tint by up to a tenth.)
      for (const w of got) assert.ok(Math.abs(w - true_) < .13, `${curve}, ${(up - y).toFixed(2)} from the tip: ${w}, not ${true_}`);
      assert.ok(got[1] <= last + .004, `${curve}: it never brightens on the way down`); last = got[1]; judged++;
      for (const x of [1.5, 2, 2.5]) assert.ok(spotTint(points, reach, curve, [x, y, 0]) < .12, `${curve}: the other finger at ${x}, ${y.toFixed(2)}: ${spotTint(points, reach, curve, [x, y, 0])}`);
    }
    assert.ok(judged > 60);
  }
});

test('the middle of what is chosen is tinted whole, where every point about it is chosen too', () => {
  const { record, at } = hand(5), links = cageLinks(record), chosen = at.left.slice(3).flat();
  for (const curve of SOFT_CURVES) for (const reach of [.4, 1, 2]) {
    const weights = softAlong(record.verts, links, chosen.map(id => ({ a: record.verts[id], b: record.verts[id], weight: 1, ends: [id, id] })), reach, curve), points = softPointsShown(record.verts.map((place, id) => ({ at: place, weight: weights[id] })), links, reach, curve);
    // (From a fifth of a cell inside the edge: there the packed direction is a few hundredths of a cell out.)
    for (let y = record.verts[chosen[0]][1] + .2; y < record.verts[chosen.at(-1)][1]; y += .1) for (const x of [0, .5]) assert.ok(spotTint(points, reach, curve, [x, y, 0]) > .87, `${curve}, reach ${reach}, at ${x}, ${y.toFixed(1)}: ${spotTint(points, reach, curve, [x, y, 0])}`);
  }
});

test('more points than the display holds: the heaviest, and the nearest of those that stay; one that is no place is left out', () => {
  const many = Array.from({ length: 200 }, (_, i) => ({ at: [i, 0, 0], weight: i < 90 ? 1 - i / 100 : 0 })), kept = softPointsShown(many, many.map((_, i) => [i - 1, i + 1].filter(j => j >= 0 && j < 200)), 100, 'linear'); assert.equal(kept.length, 4 * 2 * SOFT_STRETCHES);
  const places = [...kept].filter((_, i) => i % 4 === 0); assert.deepEqual(places.slice(0, 48), Array.from({ length: 48 }, (_, i) => i)); assert.deepEqual(places.slice(48), Array.from({ length: 16 }, (_, i) => 90 + i));
  assert.equal(softPointsShown([{ at: [0, NaN, 0], weight: 1 }], [[]], 1, 'smooth').length, 0);
  for (const code of kept.filter((_, i) => i % 4 === 3)) assert.ok(Number.isInteger(code) && code >= 0 && code < 2 ** 24);
});
