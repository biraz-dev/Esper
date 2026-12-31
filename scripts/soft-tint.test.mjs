import test from 'node:test';
import assert from 'node:assert/strict';
import { displayKinds, displaySources, programName, standInRenderer, standInTimer, withoutDefine } from './display-sources.mjs';
import { load } from './load-typescript.mjs';

// A soft selection's gradient on the clay (src/soft-tint.ts; SOFT_TINT in src/sdf-raymarch.ts, variantMaterial
// beside it; docs/soft-selection.md).
// - Nobody without a soft selection pays for it: its lines lie between `#ifdef SOFT_TINT` and its `#endif`, which
//   only a variant program defines, built between frames for the group that holds the shape being edited; until a
//   group's own is, the general program's variant draws it, built ahead from when Soft is on.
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
const { softTint, softStretches, SOFT_STRETCHES, SOFT_CURVE_INDEX } = await load('soft-tint');
const { softWeight, SOFT_CURVES } = await load('cage-soft');

const holds = material => 'SOFT_TINT' in material.defines;
/** A tint of `object`: one point chosen at (1, 2, 3), and an edge at half weight. */
const tintOf = (object, more = {}) => ({ object, stretches: softStretches([{ a: [1, 2, 3], b: [1, 2, 3], weight: 1 }, { a: [0, 0, 0], b: [4, 0, 0], weight: .5 }]), reach: 25, curve: SOFT_CURVE_INDEX.sharp, ...more });
/** A display over a renderer that compiles in the background. `pass`: the time between frames, in which programs are asked for and looked at. */
async function withDisplay(run, options = {}) {
  const scene = new THREE.Scene(), renderer = standInRenderer(), { later, now, pass } = standInTimer(), preview = createRaymarchPreview(scene, renderer, { later, now, onCompiled: () => renderer.told?.(), ...options });
  const boxes = () => scene.children.filter(child => child.userData.gpuPreview && child.visible);
  const boxesOf = () => boxes().map(box => box.material);
  try { softTint.tint = null; await run({ renderer, preview, boxesOf, pass, show: (groups, analysis = null) => { preview.show(groups, 1e-3, 1.5, undefined, analysis); return boxes().map(box => box.material); } }); }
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
  assert.equal(sources.length, 12);
  for (const { name, fragment, defines } of sources) {
    assert.ok(!('SOFT_TINT' in defines), `${name}: not defined for a plain program`);
    const plain = withoutDefine(fragment, 'SOFT_TINT');
    assert.doesNotMatch(plain, /softA|softB|softLook|SOFT_TINT/, `${name}: nothing of the gradient outside its lines`);
    const blocks = tintBlocks(fragment);
    assert.equal(blocks.length, 2, `${name}: its uniforms, and the tint of a pixel`);
    // It reads no distances, and has no march of its own: one loop over the stretches. One read of a texture, along
    // a cage, in the grid that every program has for Matrix: no unit more.
    const lines = blocks.flat().join('\n');
    assert.doesNotMatch(lines, /\bfield\(|texture\(|texelFetch\(|volume/, `${name}: no reading`);
    assert.equal(lines.match(/\bfor \(/g).length, 1); assert.equal(lines.match(/textureLod\(matrixGrid,/g).length, 1); assert.doesNotMatch(lines, /sampler/);
    assert.match(lines, new RegExp(`uniform vec4 softA\\[${SOFT_STRETCHES}\\];`));
  }
  for (const [name, make] of Object.entries(kinds)) await withDisplay(({ renderer, show, pass }) => {
    renderer.ready = () => true; show([make()]); pass();
    const [material] = show([make()]); pass();
    assert.ok(!holds(material), `${name}: its own plain program draws`);
    assert.ok(renderer.compiled.includes(material) && !renderer.compiled.some(holds), `${name}: its own is compiled, and none with the gradient`);
    assert.equal(softTint.shown, 'off');
    assert.equal(material.uniforms.softLook.value.x, 0, 'no stretch counted');
  });
});

test('a tint asked for: the variant is compiled in the background for the group that holds the shape, the plain one draws until it is linked, and it is kept', async () => {
  await withDisplay(({ renderer, preview, show, pass }) => {
    const ball = kinds['a ball'], group = ball();
    renderer.ready = material => !holds(material); show([group]); pass();
    const [plain] = show([group]);
    assert.equal(programName(plain), 'own'); assert.ok(!renderer.compiled.some(holds));
    softTint.tint = tintOf(group.shapes[0]);
    assert.equal(show([group])[0], plain); assert.equal(softTint.shown, 'waiting'); assert.ok(!renderer.compiled.some(holds), 'not in the frame itself');
    // (The general one's first: a group's own waits a moment, to be sure that the group stays as it is.)
    pass({ ms: 1000 });
    assert.equal(show([group])[0], plain, 'the plain program until a variant is built'); assert.equal(softTint.shown, 'waiting');
    assert.deepEqual(renderer.compiled.filter(holds).map(programName), ['general SOFT_TINT'], 'and nothing more while one compiles');
    let asked = 0; renderer.told = () => asked++;
    renderer.ready = material => programName(material) !== 'own SOFT_TINT'; pass({ ms: 1000 });
    assert.equal(asked, 1, 'a frame is asked for');
    assert.equal(programName(show([group])[0]), 'general SOFT_TINT', 'which draws until the group\'s own is built'); assert.equal(softTint.shown, 'ready'); assert.ok(preview.slower > 1, 'and slower: said of the frame');
    const variant = renderer.compiled.find(material => programName(material) === 'own SOFT_TINT');
    assert.equal(variant.fragmentShader, plain.fragmentShader, 'the same source, with SOFT_TINT defined');
    assert.deepEqual(Object.keys(variant.defines).sort(), [...Object.keys(plain.defines), 'SOFT_TINT'].sort());
    assert.equal(variant.uniforms, plain.uniforms, 'on the same uniforms');
    renderer.ready = () => true; pass();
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
    for (let turn = 0; turn < 3; turn++) { softTint.tint = tintOf(group.shapes[0]); assert.equal(show([group])[0], variant); softTint.tint = null; show([group]); pass(); }
    assert.equal(renderer.compiled.filter(material => programName(material) === 'own SOFT_TINT').length, 1);
  });
});

// Without a graphics card each program is built in the frame that first draws with it (display-programs.test.mjs): the
// gradient's too, the group's own at once, and the general one's only where that does not link.
test('where nothing is built between frames, the gradient is there in its first frame', async () => {
  const said = [], { warn } = console; console.warn = (...what) => said.push(what.join(' ').split('\n')[0]);
  try {
    for (const [name, own, general] of [['a ball', 'own SOFT_TINT', 'general SOFT_TINT'], ['a ball bent by a lattice', 'own bent SOFT_TINT', 'general bent SOFT_TINT']]) for (const fails of [[], [own], [own, general]]) await withDisplay(({ renderer, preview, show, pass }) => {
      let asked = 0; renderer.told = () => asked++; renderer.links = material => !fails.includes(programName(material)); said.length = 0;
      const group = kinds[name](), [plain] = show([group]); assert.equal(programName(plain), own.replace(' SOFT_TINT', ''));
      softTint.tint = tintOf(group.shapes[0]);
      for (let frame = 0; frame < 3; frame++) {
        const [drawn] = show([group]); assert.equal(programName(drawn), [own, general, programName(plain)][fails.length], `${name}, ${fails.length} fail`);
        assert.equal(softTint.shown, fails.length < 2 ? 'ready' : 'unavailable'); assert.equal(preview.slower, 1);
      }
      assert.deepEqual(renderer.compiled.map(programName).filter(each => each.endsWith('SOFT_TINT')), [own, general].slice(0, Math.min(2, fails.length + 1)), 'each tried once');
      assert.deepEqual([pass(), asked, said.length], [0, 0, Math.min(1, fails.length)]);
      softTint.tint = null; assert.equal(show([group])[0], plain); assert.equal(softTint.shown, 'off');
    }, { between: false });
  } finally { console.warn = warn; }
});

// A soft pull leaves a Field, and a shape added or joined makes another group of it: each new to the display, whose own
// programs are built after the next frames. Wrong versions seen to fail here: the general program drawing the gradient
// only where a group may have no program of its own; its own plain colour, once built, drawn before its variant is; the
// general one's variant built in the frame that first wants it.
test('under a soft selection a new group shows the gradient in its first frame, and in every one after it', async () => {
  await withDisplay(({ renderer, show, pass }) => {
    const first = kinds['a ball'](), next = kinds['five shapes, cut and kept'](), drawnBy = group => programName(show([group])[0]);
    renderer.ready = () => true;
    softTint.tint = tintOf(first.shapes[0]);
    // The first tint of a session waits for a program, like the first of anything (its handles are tinted meanwhile).
    assert.equal(drawnBy(first), 'general'); assert.equal(softTint.shown, 'waiting');
    pass(); assert.equal(drawnBy(first), 'general SOFT_TINT'); pass(); assert.equal(drawnBy(first), 'own SOFT_TINT');
    // From then on the general one's stands in.
    softTint.tint = tintOf(next.shapes[0]);
    const seen = [];
    for (let frame = 0; frame < 60; frame++) { seen.push(drawnBy(next)); assert.equal(softTint.shown, 'ready'); pass({ ms: 25 }); }
    assert.deepEqual([...new Set(seen)], ['general SOFT_TINT', 'own SOFT_TINT']); assert.equal(seen.lastIndexOf('general SOFT_TINT') + 1, seen.indexOf('own SOFT_TINT'));
    assert.ok(renderer.compiled.map(programName).filter(name => name === 'own').length === 2, 'its own plain colour was built, and never drawn');
  });
});

test('only the group that holds the shape is tinted; a bent group has a variant of its own; Analysis and Matrix keep their colours', async () => {
  await withDisplay(({ renderer, preview, show, boxesOf, pass }) => {
    const groups = [kinds['a ball'](), kinds['five shapes, cut and kept']()];
    softTint.tint = tintOf(groups[1].shapes[0]);
    renderer.ready = () => true; show(groups); pass(); show(groups); pass();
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
  await withDisplay(({ renderer, show, pass }) => {
    const bent = kinds['a ball bent by a lattice']();
    softTint.tint = tintOf(bent.shapes[0]);
    renderer.ready = () => true; show([bent]); pass(); show([bent]); pass();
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
    await withDisplay(({ renderer, show, pass }) => {
      const group = kinds['a ball']();
      softTint.tint = tintOf(group.shapes[0]);
      renderer.ready = () => true; show([group]); pass(); show([group]); pass();
      const [soft] = show([group]);
      assert.ok(holds(soft) && !held(soft));
      // Matrix with a piece out, on the same program: its own variant, another material.
      show([group], shading(1)); pass();
      const [matrix] = show([group], shading(1));
      assert.ok(held(matrix) && !holds(matrix) && matrix !== soft, 'Matrix\'s own');
      assert.equal(show([group])[0], soft, 'and the gradient\'s again');
      assert.deepEqual(renderer.compiled.map(programName).filter(name => /^own (SOFT|MATRIX)/.test(name)), ['own SOFT_TINT', 'own MATRIX_HELD'], 'one variant of each kind');
    });
    // Where the gradient does not compile (two tried, then none asked for), Matrix's look is still to be had.
    const warn = console.warn, warned = [];
    console.warn = message => warned.push(String(message));
    try {
      await withDisplay(({ renderer, show, pass }) => {
        const makers = [kinds['a ball'], kinds['five shapes, cut and kept'], kinds['a converted mesh']];
        renderer.links = material => !holds(material); renderer.ready = () => true;
        for (const make of makers) { const group = make(); softTint.tint = tintOf(group.shapes[0]); for (let frame = 0; frame < 3; frame++) { show([group]); pass(); } assert.ok(!holds(show([group])[0])); }
        // (The bent groups' is a kind of its own, tried ahead.)
        assert.deepEqual(renderer.compiled.filter(holds).map(programName).sort(), ['general SOFT_TINT', 'general bent SOFT_TINT', 'own SOFT_TINT'], 'two tried, those of the two groups after not asked for');
        assert.equal(warned.length, 1, 'said once');
        softTint.tint = null;
        const group = kinds['a ball']();
        show([group], shading(1)); pass(); show([group], shading(1)); pass();
        assert.ok(held(show([group], shading(1))[0]), 'Matrix\'s variant, made and drawn');
      });
    } finally { console.warn = warn; }
  } finally { Object.assign(matrixLook, look); }
});

test('a variant that does not link is not drawn or tried again: the plain program, and a warning said once', async () => {
  const warn = console.warn, warned = [];
  console.warn = message => warned.push(String(message));
  try {
    await withDisplay(({ renderer, show, pass }) => {
      const group = kinds['a ball']();
      softTint.tint = tintOf(group.shapes[0]);
      renderer.links = material => !holds(material); renderer.ready = () => true;
      show([group]); pass(); show([group]); pass();
      assert.ok(!holds(show([group])[0]), 'the plain program draws'); assert.equal(softTint.shown, 'unavailable');
      assert.equal(warned.length, 1); assert.match(warned[0], /^The soft selection's gradient on the surface did not compile here; the points' own tint shows it instead\.\nno room$/);
      for (let turn = 0; turn < 3; turn++) { softTint.tint = null; show([group]); softTint.tint = tintOf(group.shapes[0]); assert.ok(!holds(show([group])[0])); pass(); }
      assert.equal(warned.length, 1, 'said once'); assert.deepEqual(renderer.compiled.filter(holds).map(programName).sort(), ['general SOFT_TINT', 'general bent SOFT_TINT', 'own SOFT_TINT'], 'and each compiled once');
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
    'float most = softLook.y < 0.0 && softLook.y > -1.5 ? softOwn[int(value.y + 0.5)] : 0.0;',
    'if (softLook.y < -1.5) {',
    'vec3 at = vec3(dot(softA[0], vec4(point, 1.0)), dot(softA[1], vec4(point, 1.0)), dot(softA[2], vec4(point, 1.0)));',
    'most = softFall(min(1.0, 2.0 * textureLod(matrixGrid, at, 0.0).r));',
    '}',
    `for (int i = 0; i < ${SOFT_STRETCHES}; i++) {`,
    'if (float(i) >= softLook.x || softLook.y < 0.0) break;',
    'vec3 a = softA[i].xyz, along = softB[i].xyz - a, from = point - a;',
    'float t = clamp(length(from - along * clamp(dot(from, along) / max(dot(along, along), 1e-20), 0.0, 1.0)) / softLook.y, 0.0, 1.0);',
    'most = max(most, softA[i].w * softFall(t));',
    '}',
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

test('along a cage the display reads how far out the clay lies from one small texture, written again only as it changes', async () => {
  await withDisplay(({ renderer, show, pass }) => {
    const groups = [kinds['a ball']()], object = groups[0].shapes[0], grid = (fill, dims = [2, 3, 4]) => ({ data: new Uint8Array(dims[0] * dims[1] * dims[2]).fill(fill), dims, rows: Array.from({ length: 12 }, (_, i) => i + 1) });
    const first = grid(7); softTint.tint = { object, stretches: new Float32Array(0), reach: 25, curve: 1, grid: first };
    renderer.ready = () => true; for (let i = 0; i < 4; i++) { show(groups); pass(); }
    const [drawn] = show(groups), u = drawn.uniforms, texture = u.matrixGrid.value;
    assert.ok(holds(drawn));
    assert.deepEqual([texture.image.width, texture.image.height, texture.image.depth, texture.image.data], [2, 3, 4, first.data]);
    assert.deepEqual(u.softA.value.slice(0, 3).map(row => row.toArray()), [[1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12]]);
    assert.deepEqual(u.softLook.value.toArray().slice(0, 3), [1, -2, 1]);
    const version = texture.version; show(groups); assert.equal(u.matrixGrid.value.version, version, 'the same grid is not sent again');
    const next = grid(9); softTint.tint = { ...softTint.tint, grid: next }; show(groups);
    assert.equal(u.matrixGrid.value, texture); assert.deepEqual([texture.version > version, texture.image.data === next.data], [true, true]);
    softTint.tint = { ...softTint.tint, grid: grid(3, [5, 5, 5]) }; show(groups); assert.notEqual(u.matrixGrid.value, texture, 'another size is another texture');
    softTint.tint = null; show(groups); assert.equal(u.matrixGrid.value, null);
  });
});
