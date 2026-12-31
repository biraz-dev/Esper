import test from 'node:test';
import assert from 'node:assert/strict';
import { displayKinds, displaySources, programName, standInRenderer, standInTimer, withoutDefine } from './display-sources.mjs';

// Matrix's look along a pull at each pixel (src/sdf-raymarch.ts: matrixHeld in the shader, variantMaterial beside
// it; the View panel's "Blocked surface per pixel", off until ticked).
// - Nobody with the tick off pays for it: the march lies between `#ifdef MATRIX_HELD` and its `#endif`, which only
//   a variant program defines, compiled in the background while the tick is on and a piece is out.
//   (`node scripts/display-sources.mjs <commit>` compares the sources with another commit's, to the byte.)
// - The march itself: its GLSL is read out of the shader here and must match the text recorded below, line for
//   line beside its JavaScript twin, which is then run on forms whose distances are known. A wrong "free" is the
//   error that matters (it wipes the check's stripes from a real undercut); "not told" is always safe.
// - What the promise rests on: no wrong free holds only while what the ray reads, divided by the group's
//   `lipschitz`, is never further than the surface truly is. The forms below are read that way: true distances
//   with a bound of 1, and blends, a converted mesh's band and distances too long by their bound with bounds of
//   1.25 and 1.41. Distances longer than their bound allows pass over surface unseen: no march can be sure of
//   those, which is why the page lets the ray decide only where it reads the check's own form (matrixRayWhole).
// - A ray's answer is judged along the ray and along the pixel's own path (the ray starts lifted off it), in
//   boxes with no margin, with one under the ray's lift (a close view), and with a few pixels' margin.
const root = new URL('..', import.meta.url);
const { THREE, raymarch, kinds, sdf, drawn } = await displayKinds(root);
const { createRaymarchPreview, matrixLook, matrixRayWhole } = raymarch;

/** Matrix's shading as the display is given it: piece `solo` out (-1: none). */
const shading = (solo, extra = {}) => ({ mode: 3, direction: new THREE.Vector3(0, 1, 0), threshold: 0, pieces: { grid: new THREE.Data3DTexture(new Uint8Array(8), 2, 2, 2),
  origin: new THREE.Vector3(), cell: 1, dims: new THREE.Vector3(2, 4, 2), pulls: [new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, -1, 0)], comfortable: .05, stale: false, solo, allowance: .3, ...extra } });
const holds = material => 'MATRIX_HELD' in material.defines;
/** A display over a renderer that compiles in the background, with the tick as `ticked` while `run` runs. `pass`: the time
 * between frames, in which programs are asked for and looked at (standInTimer). */
async function withDisplay(ticked, run) {
  const was = { ...matrixLook }, scene = new THREE.Scene(), renderer = standInRenderer(), { later, now, pass } = standInTimer(), preview = createRaymarchPreview(scene, renderer, { later, now });
  const boxes = () => scene.children.filter(child => child.userData.gpuPreview && child.visible);
  try { matrixLook.blocked = ticked; matrixLook.whole = true; await run({ scene, renderer, preview, boxes, pass, show: (groups, solo, extra) => { preview.show(groups, 1e-3, 1.5, undefined, shading(solo, extra)); return boxes().map(box => box.material); } }); }
  finally { Object.assign(matrixLook, was); preview.dispose(); }
}
/** The lines of each stretch of `source` between `#ifdef MATRIX_HELD` and its `#endif`, comments left out. */
function heldBlocks(source) {
  const blocks = [];
  let block = null;
  for (const line of source.split('\n').map(line => line.trim())) {
    if (line === '#ifdef MATRIX_HELD') block = [];
    else if (block && line === '#endif') { blocks.push(block); block = null; }
    else if (block && line && !line.startsWith('//')) block.push(line);
  }
  return blocks;
}

test('with the tick off, no program holds the look along a pull: the sources are the same without its lines, and nothing is compiled for it', async () => {
  const sources = await displaySources(root);
  assert.equal(sources.length, 12, 'the general program and its own, for a ball, five shapes, a converted mesh, twenty shapes, a bent ball and five converted meshes');
  for (const { name, fragment, defines } of sources) {
    assert.ok(!('MATRIX_HELD' in defines), `${name}: not defined for a plain program`);
    const plain = withoutDefine(fragment, 'MATRIX_HELD');
    assert.doesNotMatch(plain, /matrixHeld|matrixRay|matrixAbove|MATRIX_HELD/, `${name}: nothing of the march outside its lines`);
    assert.match(plain, /\n  uniform float matrixSolo;\n/, `${name}: the piece that is out, one number as before`);
    assert.match(plain, /\n  vec3 pieces\(vec3 point, vec3 normal\) \{\n/);
    // The march reads the distances in one place: one more copy of the field, in the variant alone.
    const reads = text => text.match(/\bfield\(/g).length;
    assert.equal(reads(fragment) - reads(plain), 1, `${name}: one reading of the field, behind the define`);
    assert.equal(heldBlocks(fragment).length, 3, 'the march, its use for a pixel, and how far over the surface the pixel stopped');
  }
  // Matrix on with a piece out, the tick off: the plain programs, and nothing asked of the compiler but them.
  for (const [name, make] of Object.entries(kinds)) await withDisplay(false, ({ renderer, preview, show, pass }) => {
    renderer.ready = () => true; show([make()], 1); pass();
    const [material] = show([make()], 1); pass();
    assert.ok(!holds(material) && 'ESPER_SDF_COMPILED' in material.defines, `${name}: its own plain program draws`);
    assert.ok(renderer.compiled.includes(material) && !renderer.compiled.some(holds), `${name}: its own is compiled, and none with the look`);
    assert.equal(preview.matrixRay, 'off');
    assert.equal(material.uniforms.matrixSolo.value, 1, 'the piece that is out, as a number');
  });
});

test('ticked, with a piece out: a variant program is compiled in the background, the plain one draws until it is linked, and it is kept with the program it was made from', async () => {
  await withDisplay(true, ({ renderer, preview, show, boxes, pass }) => {
    const ball = kinds['a ball'];
    // No piece out: nothing is asked for, though the tick is on.
    renderer.ready = material => !holds(material); show([ball()], -1); pass();
    let [material] = show([ball()], -1); pass();
    assert.equal(programName(material), 'own'); assert.equal(preview.matrixRay, 'off'); assert.ok(!renderer.compiled.some(holds));
    const plain = material;
    // A piece out. Nothing is asked for in the frame itself (a program is built between frames); after it the variant
    // is, and the plain program draws (the cells' answer) until it is built.
    [material] = show([ball()], 1);
    assert.equal(material, plain); assert.equal(preview.matrixRay, 'waiting'); assert.ok(!renderer.compiled.some(holds), 'not in the frame itself');
    assert.equal(pass({ ms: 1000 }), 1, 'it is looked at until it is done');
    [material] = show([ball()], 1);
    assert.equal(material, plain, 'the plain program meanwhile'); assert.equal(preview.matrixRay, 'waiting');
    assert.deepEqual(renderer.compiled.filter(holds).map(programName), ['own MATRIX_HELD'], 'the variant: compiled in the background');
    const variant = renderer.compiled.find(holds);
    assert.equal(variant.fragmentShader, plain.fragmentShader, 'the same source, with MATRIX_HELD defined');
    assert.deepEqual(Object.keys(variant.defines).sort(), [...Object.keys(plain.defines), 'MATRIX_HELD'].sort());
    assert.equal(variant.uniforms, plain.uniforms, 'on the display\'s own uniforms');
    assert.deepEqual([variant.side, variant.alphaToCoverage], [plain.side, plain.alphaToCoverage]);
    // Built: it draws.
    renderer.ready = () => true; pass();
    [material] = show([ball()], 1);
    assert.equal(material, variant); assert.equal(preview.matrixRay, 'ready'); assert.equal(preview.compiled, 1, 'still the group\'s own program, to Stats');
    // The ray decides for one group that is the whole form, and is told the check's allowance; it only adds stripes
    // where the rest of the form is drawn otherwise; an answer without an allowance has the figure used before.
    assert.deepEqual(material.uniforms.matrixRay.value.toArray(), [1, .3]);
    matrixLook.whole = false; show([ball()], 1);
    assert.deepEqual(material.uniforms.matrixRay.value.toArray(), [2, .3]);
    matrixLook.whole = true; show([ball()], 1, { allowance: undefined });
    assert.deepEqual(material.uniforms.matrixRay.value.toArray().map(v => +v.toFixed(6)), [1, .006], '0.15% of the labels\' grid (4 cells of 1)');
    // The other passes are made from the plain program, and the variant draws again after them.
    const camera = new THREE.PerspectiveCamera(); renderer.drawn.length = 0;
    preview.drawData(renderer, camera, 3);
    preview.drawShadow(renderer, camera, { cones: [{ direction: new THREE.Vector3(0, 1, 0), radius: .07, light: 0, part: 1 }], strength: 1, floor: true, floorY: 0, shares: null, sharesVersion: 0, depth: null, depthSize: new THREE.Vector2(4, 4), unproject: new THREE.Vector4(1, 1, 0, 0), perspective: 1 });
    assert.deepEqual(renderer.drawn.map(drawn => Object.keys(drawn.defines).filter(name => /PASS|HELD/.test(name))), [['DATA_PASS'], ['SHADOW_PASS']]);
    assert.equal(boxes()[0].material, variant);
    // The piece put back, taken out again, the tick off and on, five times over: the same two programs, none compiled anew.
    for (let turn = 0; turn < 5; turn++) {
      assert.equal(show([ball()], -1)[0], plain); assert.equal(preview.matrixRay, 'off');
      assert.equal(show([ball()], 1)[0], variant);
      matrixLook.blocked = false;
      assert.equal(show([ball()], 1)[0], plain); assert.equal(preview.matrixRay, 'off');
      matrixLook.blocked = true;
      assert.equal(show([ball()], 1)[0], variant); assert.equal(preview.matrixRay, 'ready');
    }
    assert.equal(renderer.compiled.filter(holds).length, 1, 'one variant, however often the tick is turned');
  });
  // Several groups: each its own variant; a bent group has none, and its cells stand.
  await withDisplay(true, ({ renderer, preview, show, pass }) => {
    const groups = () => [kinds['a ball'](), kinds['five shapes, cut and kept'](), kinds['a ball bent by a lattice']()];
    renderer.ready = () => true; show(groups(), 0); pass(); show(groups(), 0); pass();
    const materials = show(groups(), 0);
    assert.deepEqual(materials.map(holds), [true, true, false]); assert.ok('WARPED' in materials[2].defines);
    assert.ok(!renderer.compiled.some(material => holds(material) && 'WARPED' in material.defines), 'no bent program with the march in it is ever compiled');
    assert.equal(preview.matrixRay, 'ready');
    for (const material of materials) assert.deepEqual(material.uniforms.matrixRay.value.toArray(), [2, .3], 'several groups: a ray sees its own alone, and only adds stripes');
    const bent = () => [kinds['a ball bent by a lattice']()];
    show(bent(), 0);
    assert.equal(preview.matrixRay, 'unavailable', 'bent shapes alone: the cells\' answer');
  });
});

test('a variant that does not link is not drawn or tried again: the plain program, a warning, and Stats told', async () => {
  const warn = console.warn, warned = [];
  console.warn = message => warned.push(String(message));
  try {
    await withDisplay(true, ({ renderer, preview, show, pass }) => {
      const ball = kinds['a ball'];
      renderer.links = material => !holds(material); renderer.ready = () => true;
      show([ball()], 1); pass(); show([ball()], 1); pass();
      const [material] = show([ball()], 1);
      assert.ok(!holds(material), 'the plain program draws'); assert.equal(preview.matrixRay, 'unavailable');
      assert.equal(warned.length, 1); assert.match(warned[0], /^Matrix's look along a pull at each pixel did not compile here; the check's cells are drawn instead\.\nno room$/);
      for (let turn = 0; turn < 3; turn++) { matrixLook.blocked = false; show([ball()], 1); matrixLook.blocked = true; assert.ok(!holds(show([ball()], 1)[0])); pass(); }
      assert.equal(warned.length, 1, 'said once'); assert.equal(renderer.compiled.filter(holds).length, 1, 'and compiled once');
      assert.equal(preview.matrixRay, 'unavailable');
    });
  } finally { console.warn = warn; }
});

test('where the march does not compile, two variants are tried and no more this session: one warning, and Stats told', async () => {
  const warn = console.warn, warned = [];
  console.warn = message => warned.push(String(message));
  try {
    await withDisplay(true, ({ renderer, preview, show, pass }) => {
      renderer.ready = () => true; renderer.links = material => !holds(material);
      // Six forms in turn, each another program (one more shape each time), as shapes are added with a piece out.
      const said = [];
      for (let count = 1; count <= 6; count++) {
        const group = () => drawn(Array.from({ length: count }, (_, i) => sdf(i % 2 ? 'cube' : 'sphere', { position: [i * .4, 0, 0] })));
        // (The interpreter's frame, its own program's first, and those after it.)
        show([group()], 0); pass(); show([group()], 0); said.push(preview.matrixRay); pass();
        for (let frame = 0; frame < 3; frame++) { assert.ok(!holds(show([group()], 0)[0]), `${count} shapes: the plain program draws`); pass(); }
        assert.equal(preview.matrixRay, 'unavailable', `${count} shapes`);
        assert.equal(renderer.compiled.filter(holds).length, Math.min(count, 2), `${count} shapes: variants asked for so far`);
      }
      assert.equal(warned.length, 1, 'said once');
      // (The first two programs' variants wait their turn and are tried; from the third on, nothing waits and nothing is asked.)
      assert.deepEqual(said, ['waiting', 'waiting', 'unavailable', 'unavailable', 'unavailable', 'unavailable']);
      assert.equal(renderer.compiled.filter(material => programName(material) === 'own').length, 6, 'the groups\' own programs, compiled as ever');
    });
  } finally { console.warn = warn; }
});

test('a variant waits its turn: shapes added in quick succession ask for none, and it comes after its group\'s own colour and its shadow', async () => {
  const group = count => drawn(Array.from({ length: count }, (_, i) => sdf(i % 2 ? 'cube' : 'sphere', { position: [i * .4, 0, 0] })));
  const shadowed = { cones: [{ direction: new THREE.Vector3(0, 1, 0), radius: .07, light: 0, part: 1 }], strength: 1, floor: true, floorY: 0, shares: null, sharesVersion: 0, depth: null, depthSize: new THREE.Vector2(4, 4), unproject: new THREE.Vector4(1, 1, 0, 0), perspective: 1 };
  // (Of the groups' own programs those that are not `done` go on compiling; the general ones, which every group shares, never keep them waiting.)
  const slowly = ({ renderer }) => {
    const done = new Set(), own = material => programName(material).startsWith('own');
    renderer.ready = material => !own(material) || done.has(material);
    return { asked: () => renderer.compiled.filter(own).map(programName), finish: () => { for (const material of renderer.compiled) done.add(material); } };
  };
  await withDisplay(true, display => {
    const { renderer, preview, show, pass } = display, { asked, finish } = slowly(display);
    // Shapes added one after another, each before the last one's program has had its turn: none for any of them.
    for (let count = 1; count <= 4; count++) { show([group(count)], 0); assert.equal(preview.matrixRay, 'waiting'); pass({ ms: 100 }); }
    assert.deepEqual(asked(), []);
    // The form rests: the last one's own colour, and nothing more while it compiles.
    pass({ ms: 1000 }); assert.deepEqual(asked(), ['own']);
    show([group(4)], 0); pass({ ms: 1000 }); assert.deepEqual(asked(), ['own']); assert.equal(preview.matrixRay, 'waiting');
    // Built, it draws, and its variant is asked for: of the program now drawn.
    finish(); pass({ ms: 1000 });
    const [plain] = show([group(4)], 0);
    assert.equal(programName(plain), 'own'); assert.deepEqual(asked(), ['own'], 'not in the frame itself');
    pass({ ms: 1000 }); assert.deepEqual(asked(), ['own', 'own MATRIX_HELD']);
    assert.equal(renderer.compiled.find(holds).fragmentShader, plain.fragmentShader);
    // Another form meanwhile: that variant is waited for no more. The form's own colour, then its own variant.
    show([group(3)], 0); pass({ ms: 1000 }); assert.deepEqual(asked(), ['own', 'own MATRIX_HELD', 'own']);
    finish(); pass({ ms: 1000 }); show([group(3)], 0); pass({ ms: 1000 }); finish(); pass({ ms: 1000 });
    assert.deepEqual(asked(), ['own', 'own MATRIX_HELD', 'own', 'own MATRIX_HELD']);
    assert.ok(holds(show([group(3)], 0)[0])); assert.equal(preview.matrixRay, 'ready');
    // Back at the form before: its colour is kept, and its variant, let go of on its way, is asked for again.
    assert.equal(show([group(4)], 0)[0], plain); pass({ ms: 1000 });
    assert.ok(holds(show([group(4)], 0)[0])); assert.equal(preview.matrixRay, 'ready');
    assert.equal(renderer.compiled.filter(holds).length, 2);
  });
  // With shadows drawn, that picture's program comes before the variant.
  await withDisplay(true, display => {
    const { renderer, preview, show, pass } = display, { asked, finish } = slowly(display), camera = new THREE.PerspectiveCamera();
    const frame = () => { const [material] = show([group(2)], 0); preview.drawShadow(renderer, camera, shadowed); pass({ ms: 1000 }); return material; };
    frame(); finish(); frame(); frame();
    assert.deepEqual(asked(), ['own', 'own SHADOW_PASS'], 'no variant while the shadow\'s compiles'); assert.equal(preview.matrixRay, 'waiting');
    finish(); frame(); frame();
    assert.deepEqual(asked(), ['own', 'own SHADOW_PASS', 'own MATRIX_HELD']);
    finish(); frame();
    assert.ok(holds(frame())); assert.equal(preview.matrixRay, 'ready');
  });
});

test('the ray decides only where it reads the form the check read: one group, all of it drawn, every converted mesh from its own textures as fine as stored', () => {
  const own = { volume: { stride: 1 }, own: true }, coarse = { volume: { stride: 2 }, own: true }, standIn = { volume: { stride: 1 }, own: false };
  assert.equal(matrixRayWhole(1, true, []), true, 'one group of plain shapes');
  assert.equal(matrixRayWhole(1, true, [own, own]), true, 'converted meshes drawn as they are stored');
  assert.equal(matrixRayWhole(1, true, new Map([['a', own]]).values()), true, 'as the page hands them over');
  assert.equal(matrixRayWhole(1, true, [own, coarse]), false, 'one drawn coarser than stored (every second node)');
  assert.equal(matrixRayWhole(1, true, [{ volume: { stride: 4 }, own: true }]), false);
  assert.equal(matrixRayWhole(1, true, [standIn]), false, 'one drawn from another grid while its own is made');
  assert.equal(matrixRayWhole(1, true, [{ volume: { stride: 2 }, own: false }]), false);
  assert.equal(matrixRayWhole(2, true, []), false, 'several groups: a ray sees its own alone');
  assert.equal(matrixRayWhole(0, true, []), false);
  assert.equal(matrixRayWhole(1, false, [own]), false, 'part of the form left to a mesh, or waiting');
});

test('variants are let go with the programs they were made from: shapes that change leave none behind', async () => {
  await withDisplay(true, ({ renderer, preview, show, pass }) => {
    renderer.ready = () => true;
    const disposed = new Set(), watched = new Set();
    const watch = () => { for (const material of renderer.compiled) if (holds(material) && !watched.has(material)) { watched.add(material); material.addEventListener('dispose', () => disposed.add(material)); } };
    // Eight forms in turn, each another program (one more shape each time), each drawn with a piece out.
    for (let count = 1; count <= 8; count++) {
      const group = () => drawn(Array.from({ length: count }, (_, i) => sdf(i % 2 ? 'cube' : 'sphere', { position: [i * .4, 0, 0] })));
      show([group()], 0); pass(); show([group()], 0); pass();
      assert.ok(holds(show([group()], 0)[0]), `${count} shapes: drawn with its variant`);
      watch();
    }
    assert.equal(watched.size, 8, 'a variant for each program');
    assert.equal(watched.size - disposed.size, 4, 'kept only for the programs the box still keeps (its latest four)');
    preview.dispose();
    assert.equal(disposed.size, 8, 'and none once the display is let go');
  });
});

// ---------------------------------------------------------------------------------------------------------------
// The march. Left: the shader's lines, as generated (comments left out). Right: the same line in JavaScript, with
// vectors as arrays. The left must be what the shader holds; the right is what the tests below run. Change the
// two together, and the shader with them.
const MARCH = [
  ['uniform vec2 matrixRay;', ''],
  ['float matrixAbove = 0.0;', ''],
  ['float matrixHeld(vec3 point, vec3 normal, vec3 along, float facing) {', '{'],
  ['float deep = matrixRay.y, lift = 2.0 * deep, least = 1.5 * deep;', 'const deep = matrixRay.y, lift = 2.0 * deep, least = 1.5 * deep;'],
  ['vec3 origin = point + normal * (lift - matrixAbove);', 'const origin = point.map((v, k) => v + normal[k] * (lift - matrixAbove));'],
  ['vec3 still = vec3(equal(along, vec3(0.0))), a = (boxMin - lift - origin) / (along + still), b = (boxMax + lift - origin) / (along + still), hi = max(a, b) + still * 1e30;',
    'const still = along.map(v => v === 0.0 ? 1.0 : 0.0), a = along.map((v, k) => (boxMin[k] - lift - origin[k]) / (v + still[k])), b = along.map((v, k) => (boxMax[k] + lift - origin[k]) / (v + still[k])), hi = a.map((v, k) => max(v, b[k]) + still[k] * 1e30);'],
  ['float leave = min(min(hi.x, hi.y), hi.z), last = 0.0, stepped = 0.0, t = 0.0, through = 0.0, creep = least, slope = facing;',
    'let leave = min(min(hi[0], hi[1]), hi[2]), last = 0.0, stepped = 0.0, t = 0.0, through = 0.0, creep = least, slope = facing;'],
  ['float near = max(lift * sqrt(max(1.0 - facing * facing, 0.0)) - deep, 0.0);', 'const near = max(lift * sqrt(max(1.0 - facing * facing, 0.0)) - deep, 0.0);'],
  ['bool longer = false, again = true, doubt = false;', 'let longer = false, again = true, doubt = false;'],
  ['for (int i = 0; i < 20; i++) {', 'for (let i = 0; i < 20; i++) {'],
  ['float d = field(origin + along * t).x / lipschitz;', 'const d = field(origin.map((v, k) => v + along[k] * t)) / lipschitz;'],
  ['if (d < -deep) return i == 0 ? -1.0 : 1.0;', 'if (d < -deep) return i == 0 ? -1.0 : 1.0;'],
  ['if (d < near) doubt = true;', 'if (d < near) doubt = true;'],
  ['float r = abs(d);', 'const r = abs(d);'],
  ['if (longer && last + r < stepped) { t += last - stepped; stepped = last; longer = false; again = false; continue; }', 'if (longer && last + r < stepped) { t += last - stepped; stepped = last; longer = false; again = false; continue; }'],
  ['float rise = i == 0 ? facing : (r - last) / stepped, bend = max(rise - slope, 0.0);', 'const rise = i == 0 ? facing : (r - last) / stepped, bend = max(rise - slope, 0.0);'],
  ['slope = rise;', 'slope = rise;'],
  ['if (r > last) again = true;', 'if (r > last) again = true;'],
  ['longer = again && d > deep;', 'longer = again && d > deep;'],
  ['if (r < least) { stepped = creep; creep = min(1.5 * creep, 2.0 * deep); } else { stepped = longer ? 1.9 * r : r; creep = least; }', 'if (r < least) { stepped = creep; creep = min(1.5 * creep, 2.0 * deep); } else { stepped = longer ? 1.9 * r : r; creep = least; }'],
  ['last = r;', 'last = r;'],
  ['if (d < -0.25 * deep) { through += stepped; if (through > 3.0 * deep) return 1.0; }', 'if (d < -0.25 * deep) { through += stepped; if (through > 3.0 * deep) return 1.0; }'],
  ['t += stepped;', 't += stepped;'],
  ['if (t > leave) {', 'if (t > leave) {'],
  ['if (!longer || t - stepped + last > leave) return doubt ? -1.0 : 0.0;', 'if (!longer || t - stepped + last > leave) return doubt ? -1.0 : 0.0;'],
  ['t += last - stepped; stepped = last; longer = false;', 't += last - stepped; stepped = last; longer = false;'],
  ['}', '}'],
  ['if (facing < 0.15 && i > 0 && rise > -0.01) {', 'if (facing < 0.15 && i > 0 && rise > -0.01) {'],
  ['float left = float(19 - i), grows = max(rise, 0.001) + 2.0 * left * bend, q = 1.0 + 1.9 * grows;', 'const left = 19 - i, grows = max(rise, 0.001) + 2.0 * left * bend, q = 1.0 + 1.9 * grows;'],
  ['if (t + 0.9 * max(r, 1.1 * deep) * q * (pow(q, left) - 1.0) / grows < leave) return -1.0;', 'if (t + 0.9 * max(r, 1.1 * deep) * q * (pow(q, left) - 1.0) / grows < leave) return -1.0;'],
  ['}', '}'],
  ['}', '}'],
  ['return -1.0;', 'return -1.0;'],
  ['}', '}'],
];
// What a pixel of the piece that is out does with the answer (in pieces()).
const PIXEL = [
  ['float facing = dot(normal, matrixPull(piece));', 'const facing = normal[0] * pull[0] + normal[1] * pull[1] + normal[2] * pull[2];'],
  ['if (matrixSolo >= 0.0 && piece == int(matrixSolo + 0.5) && facing > 0.0 && state != 3 && !(matrixRay.x > 1.5 && (state == 4 || state == 6)) && !(live && matrixLivePiece < 0)) {',
    'if (matrixSolo >= 0.0 && piece == Math.trunc(matrixSolo + 0.5) && facing > 0.0 && state != 3 && !(matrixRay.x > 1.5 && (state == 4 || state == 6)) && !(live && matrixLivePiece < 0)) {'],
  ['float held = matrixHeld(point, normal, matrixPull(piece), facing);', 'const held = matrixHeld(facing);'],
  ['if (held > 0.5) state = state == 6 || live ? 6 : 4;', 'if (held > 0.5) state = state == 6 || live ? 6 : 4;'],
  ['else if (held > -0.5 && matrixRay.x < 1.5 && (state == 4 || state == 5 || state == 6)) state = 1;', 'else if (held > -0.5 && matrixRay.x < 1.5 && (state == 4 || state == 5 || state == 6)) state = 1;'],
  ['}', '}'],
];
const js = pairs => pairs.map(([, line]) => line).join('\n');
const marchTwin = new Function('field', 'boxMin', 'boxMax', 'lipschitz', 'matrixRay', 'matrixAbove', 'point', 'normal', 'along', 'facing', `const { min, max, abs, sqrt, pow } = Math;\n${js(MARCH)}`);
const pixelTwin = new Function('state', 'piece', 'normal', 'pull', 'matrixSolo', 'matrixRay', 'live', 'matrixLivePiece', 'matrixHeld', `${js(PIXEL)}\nreturn state;`);

const FREE = 0, HELD = 1, UNTOLD = -1, CLEAR = 1, TOLERATED = 3, TRAPPED = 4;
const add = (a, b, s = 1) => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = a => { const l = Math.hypot(...a); return a.map(v => v / l); };
/** The ray's answer for a pixel at `point` of a form (its `field`, box and `deep`), and the readings it took.
 * `above`: how far over the surface the pixel's own ray stopped. */
function look(form, point, normal, along, above = 0) {
  let reads = 0;
  const answer = marchTwin(p => { reads++; return form.field(p); }, form.boxMin, form.boxMax, form.lipschitz ?? 1, { x: 1, y: form.deep }, above, point, normal, along, dot(normal, along));
  return { answer, reads };
}
/** What a pixel of the piece that is out is drawn as: the cell's `state`, changed or not by the ray; and its readings. */
function pixel(form, state, point, normal, pull, mode = 1) {
  let reads = 0;
  const drawn = pixelTwin(state, 0, normal, pull, 0, { x: mode, y: form.deep }, false, -1, () => { const told = look(form, point, normal, pull); reads = told.reads; return told.answer; });
  return { state: drawn, reads };
}
/** The truth along the line from `origin` along `pull`, until it leaves the form's box: the longest stretch in the
 * form, and the deepest it goes; in `deep`s. By the form's true distances (`exact`, where its `field` reads
 * otherwise: a form's `field` is what the ray is given, and `exact` or else `field` is never further than the truth). */
function inside(form, origin, pull) {
  const { deep, boxMin, boxMax } = form, truly = form.exact ?? form.field, h = deep / 6;
  const leave = Math.min(...[0, 1, 2].map(k => pull[k] === 0 ? Infinity : Math.max((boxMin[k] - origin[k]) / pull[k], (boxMax[k] - origin[k]) / pull[k])));
  let run = 0, longest = 0, deepest = 0;
  // (In steps no longer than the distances allow, so no surface is stepped over; a sixth of `deep` at the least.)
  for (let t = h; t < leave;) {
    const d = truly(add(origin, pull, t)), step = Math.max(h, .9 * Math.abs(d));
    if (d < 0) { run += step; longest = Math.max(longest, run); deepest = Math.max(deepest, -d); } else run = 0;
    t += step;
  }
  return { longest: longest / deep, deepest: deepest / deep };
}
/** Whether a pixel's own path along `pull`, from a hair over its surface, runs into the form deeper than the check
 * lets pass (`deep`, and the hit's own slack) for further than a ray may pass over (twice `deep`): what a "free"
 * must never be said of. */
function trapped(form, point, normal, pull, above = 0) {
  const own = inside(form, add(point, normal, Math.max(0, -above) + form.deep / 6), pull);
  return own.deepest > 1.15 && own.longest > 2.2 ? own : null;
}
/** `form` with its box `margin` larger on every side, as the display's is by a few pixels. */
const within = (form, margin) => ({ ...form, boxMin: form.boxMin.map(v => v - margin), boxMax: form.boxMax.map(v => v + margin) });
// Forms by their distances.
const sphere = (c, r) => p => Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]) - r;
const box = (c, h) => p => { const q = [0, 1, 2].map(k => Math.abs(p[k] - c[k]) - h[k]); return Math.hypot(Math.max(q[0], 0), Math.max(q[1], 0), Math.max(q[2], 0)) + Math.min(Math.max(q[0], q[1], q[2]), 0); };
const cylinder = (axis, c, r, half) => p => { const [u, v] = [0, 1, 2].filter(k => k !== axis), a = Math.hypot(p[u] - c[u], p[v] - c[v]) - r, b = Math.abs(p[axis] - c[axis]) - half; return Math.hypot(Math.max(a, 0), Math.max(b, 0)) + Math.min(Math.max(a, b), 0); };
const union = (...fields) => p => Math.min(...fields.map(field => field(p)));
const cut = (a, b) => p => Math.max(a(p), -b(p));
const blend = (a, b, k) => p => { const x = a(p), y = b(p); if (Math.abs(x - y) >= k) return Math.min(x, y); const h = Math.min(Math.max(.5 + .5 * (y - x) / k, 0), 1); return y + (x - y) * h - k * h * (1 - h); };
const up = [0, 1, 0], degrees = Math.PI / 180;

test('the march in the shader is the one twinned here, line for line', async () => {
  const [{ fragment }] = await displaySources(root), [march, use, above] = heldBlocks(fragment);
  assert.deepEqual(march, MARCH.map(([glsl]) => glsl), 'matrixHeld: change the twin with it');
  assert.deepEqual(use, PIXEL.map(([glsl]) => glsl), 'the pixel\'s use of it: change the twin with it');
  assert.deepEqual(above, ['matrixAbove = value.x / lipschitz;']);
  // (The twin answers: the top of a ball is free, and nothing is read once the ray is out of the box.)
  const ball = { field: sphere([0, 0, 0], 1), boxMin: [-1, -1, -1], boxMax: [1, 1, 1], deep: .003 };
  assert.deepEqual(look(ball, [0, 1, 0], up, up), { answer: FREE, reads: 1 });
});

test('a floor beside a wall along the pull, a ledge overhead: never free, however far up the ledge; told held a little way out from the wall', () => {
  const deep = .003, floorPoint = x => [.9 - x * deep, -.9, .1];
  const corner = (H, T, wall = box([.95, 0, 0], [.05, 1, 1])) => ({ deep, boxMin: [-1, -1, -1], boxMax: [1, 1, 1],
    field: union(box([0, -.95, 0], [1, .05, 1]), wall, box([.5, -.9 + (H + T / 2) * deep, 0], [.4, T / 2 * deep, 1])) });
  const tally = { free: 0, held: 0, untold: 0 };
  for (const T of [6, 10, 20, 40, 80, 120]) for (let H = 8; H < 500; H += 1.7) for (const x of [.2, .5, 1, 1.4, 2, 3]) {
    const { answer } = look(corner(H, T), floorPoint(x), up, up);
    tally[answer === FREE ? 'free' : answer === HELD ? 'held' : 'untold']++;
  }
  assert.equal(tally.free, 0, `of ${tally.free + tally.held + tally.untold} pixels within 3 deep of the wall (held ${tally.held}, not told ${tally.untold})`);
  // The wall leaning a little either way.
  for (const lean of [0, .02, .05, .1, .2, .5, -.05, -.2]) for (const x of [.3, .7, .95, 1.2]) for (const T of [10, 20, 40]) for (let H = 8; H < 500; H += 3.1) {
    const c = Math.cos(lean * degrees), s = Math.sin(lean * degrees), wall = p => -((p[0] - .9) * c - (p[1] + .9) * s);
    assert.notEqual(look(corner(H, T, wall), floorPoint(x), up, up).answer, FREE, `wall leaning ${lean} degrees, ${x} deep from it, a ledge ${T} thick at ${H}`);
  }
  // Ten deep out from the wall the ledge is seen for what it is.
  for (const [H, T] of [[20, 6], [60, 10], [100, 30], [180, 60], [270, 100]]) assert.equal(look(corner(H, T), floorPoint(10), up, up).answer, HELD, `a ledge ${T} thick at ${H}`);
});

test('a ray that grazes a small round feature and then meets a slab is never free', () => {
  const deep = .003, tally = { free: 0, held: 0, untold: 0 };
  for (const R of [20, 30, 50]) for (const c of [0, .7, 1.3]) for (const T of [4, 6, 10]) for (const g of [2, 5, 8, 12, 16, 20, 25, 30]) for (let k = 0; k < 40; k++) {
    const form = { deep, boxMin: [-3, -3, -3], boxMax: [3, 3, 3], field: union(sphere([0, 0, 0], R * deep), box([(R + c) * deep + .3, (g + T / 2) * deep, 0], [.3 + 5 * deep, T / 2 * deep, 1])) };
    // (The ray's start itself, 150 deep and more before the ball: `above` takes the lift off again.)
    const { answer } = look(form, [(R + c) * deep, -(150 + k * 1.3) * deep, 0], up, up, 2 * deep);
    tally[answer === FREE ? 'free' : answer === HELD ? 'held' : 'untold']++;
  }
  assert.equal(tally.free, 0, `of ${tally.held + tally.untold} rays (held ${tally.held}, not told ${tally.untold})`);
  assert.ok(tally.held > tally.untold, `mostly told held: ${tally.held} of ${tally.held + tally.untold}`);
});

test('a stem with no draft under a cap: the check\'s stripes stay all the way round, whether its surface faces the pull by a hair or not', () => {
  const R = .3, field = union(cylinder(1, [0, -.3, 0], R, .7), box([0, .5, 0], [.9, .25, .9]));
  const form = { field, boxMin: [-.9, -1, -.9], boxMax: [.9, .75, .9], deep: .0015 * 1.8 }, h = .5 * 1.8 / 800;
  let facingPull = 0, turned = 0;
  for (let k = 0; k < 720; k++) {
    const a = k * Math.PI / 360 + .001, point = [R * Math.cos(a), -.6 + .6 * ((k * .618) % 1), R * Math.sin(a)];
    // (The pixel's normal as the display takes it: four readings about the point.)
    const normal = unit([[1, -1, -1], [-1, -1, 1], [-1, 1, -1], [1, 1, 1]].reduce((sum, e) => add(sum, e, field(add(point, e, h))), [0, 0, 0]));
    if (normal[1] > 0) facingPull++; else turned++;
    const told = pixel(form, TRAPPED, point, normal, up);
    assert.equal(told.state, TRAPPED, `at ${k / 2} degrees, facing the pull by ${normal[1].toExponential(1)}`);
    if (!(normal[1] > 0)) assert.equal(told.reads, 0, 'surface that does not face the pull sends no ray: the cell stands');
  }
  assert.ok(facingPull > 200 && turned > 200, `both kinds met: ${facingPull} facing, ${turned} not`);
});

test('grooves, in millimetres: what the check lets pass keeps its dots, and what it calls trapped is never cleared, on a form of any size', () => {
  // A cylinder with a groove round it, `depth` mm deep and 3 mm high; the pull up; the groove's lower face, which
  // faces the pull and runs into the groove's upper face. `deep` is the check's allowance: 0.3 mm.
  const grooved = (scale, depth) => {
    const R = 50 * scale, H = 100 * scale, field = cut(cylinder(1, [0, 0, 0], R, H), p => Math.max((R - depth) - Math.hypot(p[0], p[2]), Math.abs(p[1]) - 1.5));
    return { field, boxMin: [-R, -H, -R], boxMax: [R, H, R], deep: .3, face: Array.from({ length: 200 }, (_, k) => [R - depth + depth * (k + .5) / 200, -1.5, 0]) };
  };
  // 0.2 mm deep on a form 200 mm tall: the check tolerates it (dots). No ray is sent; the dots stay.
  const shallow = grooved(1, .2);
  for (const point of shallow.face) assert.deepEqual(pixel(shallow, TOLERATED, point, up, up), { state: TOLERATED, reads: 0 });
  // 0.5 mm deep on a form 600 mm tall: the check calls it trapped. Striped by the ray or left to the cells, never cleared.
  for (const [scale, depth] of [[3, .5], [3, 1], [3, 2], [1, .5], [2, 1]]) {
    const form = grooved(scale, depth);
    let striped = 0;
    for (const point of form.face) {
      assert.equal(pixel(form, TRAPPED, point, up, up).state, TRAPPED, `${depth} mm deep on ${200 * scale} mm`);
      if (pixel(form, CLEAR, point, up, up).state === TRAPPED) striped++;
    }
    // (Where the cell had it clear, the ray stripes all of it but the outer 0.075 mm, where it is under the skin by too little to say.)
    assert.ok(striped >= 200 * (1 - .08 / depth), `${depth} mm deep on ${200 * scale} mm: ${striped} of 200 striped by the ray alone`);
  }
});

test('fins across the pull: 2 deep and thicker are never passed over; thinner ones can be, as the tick\'s title says', () => {
  const deep = .003, tallies = {};
  for (const thick of [1, 2, 3, 4]) for (const angle of [0, 20, 45, 60]) {
    const pull = [Math.sin(angle * degrees), Math.cos(angle * degrees), 0], tally = tallies[`${thick} at ${angle}`] = { free: 0, held: 0, untold: 0 };
    for (let g = 0; g < 400; g++) {
      const gap = 5 + g * .37, form = { deep, boxMin: [-5, -1, -5], boxMax: [5, 1, 5], field: union(box([0, -.95, 0], [5, .05, 5]), box([0, -.9 + (gap + thick / 2) * deep, 0], [5, thick / 2 * deep, 5])) };
      const { answer } = look(form, [0, -.9, 0], up, pull);
      tally[answer === FREE ? 'free' : answer === HELD ? 'held' : 'untold']++;
    }
    if (thick >= 2) assert.equal(tally.free, 0, `a fin ${thick} deep thick, the pull ${angle} degrees off its normal: ${JSON.stringify(tally)}`);
    if (thick >= 3) assert.ok(tally.held >= 340, `a fin ${thick} deep thick at ${angle} degrees is told held: ${JSON.stringify(tally)}`);
  }
  // 2 deep: under the skin but never deep enough to be sure, so not told, and the cells' answer stays.
  assert.ok(tallies['2 at 0'].untold >= 390, JSON.stringify(tallies['2 at 0']));
  // Lying close over the surface, nearer than the ray's own start (a slit under 0.6 mm): the same.
  for (const thick of [2, 2.5, 3, 4, 6]) for (const gap of [.3, .5, 1, 1.5, 2, 3]) for (const angle of [0, 10, 25, 40]) for (let k = 0; k < 25; k++) {
    const pull = [Math.sin(angle * degrees), Math.cos(angle * degrees), 0], low = gap + k * .004;
    const form = { deep, boxMin: [-5, -1, -5], boxMax: [5, 1, 5], field: union(box([0, -.95, 0], [5, .05, 5]), box([0, -.9 + (low + thick / 2) * deep, 0], [5, thick / 2 * deep, 5])) };
    assert.notEqual(look(form, [0, -.9, 0], up, pull).answer, FREE, `a fin ${thick} deep thick, ${low.toFixed(2)} deep over the surface, the pull ${angle} degrees off its normal`);
  }
  // 1 deep (0.3 mm): often passed over. This is the limit the comment and the title state.
  assert.ok(tallies['1 at 0'].free > 100, JSON.stringify(tallies['1 at 0']));
});

test('a small shelf over a wall with little draft: never free where the pixel\'s own path runs deeper than the check lets pass', () => {
  const deep = .003;
  let free = 0, held = 0, untold = 0;
  for (const draft of [2, 5, 10, 20]) for (const out of [1.5, 2, 2.5, 3, 5]) for (let k = 0; k < 200; k++) {
    const c = Math.cos(draft * degrees), s = Math.sin(draft * degrees), y0 = -.5, top = y0 + 70 * deep, point = [.5, y0, 0], normal = [-c, s, 0];
    // The wall leans away from the pull by `draft` and ends 70 deep up; the shelf, 8 deep thick, sticks `out` deep from its face.
    const ys = y0 + (6 + k * .2) * deep, xs = .5 + (ys - y0) * s / c;
    const field = union(p => Math.max(-((p[0] - .5) * c - (p[1] - y0) * s), p[1] - top), box([xs + .2 - out * deep, ys + 4 * deep, 0], [.2, 4 * deep, 1]));
    const { answer } = look({ field, deep, boxMin: [-1, -1, -1], boxMax: [1, top + 5 * deep, 1] }, point, normal, up);
    if (answer === HELD) held++; else if (answer === UNTOLD) untold++;
    else {
      free++;
      let deepest = 0;
      for (let t = deep / 6; t < 80 * deep; t += deep / 6) deepest = Math.max(deepest, -field(add(point, up, t)));
      assert.ok(deepest <= deep, `draft ${draft} degrees, a shelf ${out} deep out: free, though the pixel's path runs ${(deepest / deep).toFixed(2)} deep into it`);
    }
  }
  assert.ok(free > 1000 && held > 300, `free ${free}, held ${held}, not told ${untold}: the shelf is passed where it is clear of the path, and held where it is well in it`);
});

test('surface at the box\'s very side under a flange: never free, however little margin the box has (a close view: under 0.3 mm)', () => {
  // In millimetres. A wall 70 mm tall leaning back by `draft`, its foot at the box's side; 40 mm up, a flange that
  // comes `out` mm past the foot: it overhangs the pixels near the foot by 0.2 to 0.8 mm. The box is the form's
  // bounds and `edge`, a few pixels, which is under the ray's lift (0.6 mm) once the view is close. A ray whose
  // start then lay outside the box left at once and said free with one reading.
  const deep = .3;
  let pixels = 0, deepIn = 0, untold = 0;
  for (const edge of [0, .05, .1, .15, .2, .25, .3, .45, 1.5]) for (const out of [.2, .31, .35, .4, .45, .5, .55, .6, .8]) for (const draft of [1, 3, 8, 15]) {
    const c = Math.cos(draft * degrees), s = Math.sin(draft * degrees), normal = [c, s, 0];
    const wall = p => Math.max(p[0] * c + p[1] * s, -p[1], p[1] - 70, -(p[0] + 40));
    const form = { deep, field: union(wall, box([out - 20, 55, 0], [20, 15, 50])), boxMin: [-40 - edge, -edge, -50 - edge], boxMax: [out + edge, 70 + edge, 50 + edge] };
    for (let k = 0; k < 40; k++) {
      const rise = .02 + k * .05, point = [-rise * s / c, rise, 0], { answer, reads } = look(form, point, normal, up), own = trapped(form, point, normal, up);
      pixels++; if (own) deepIn++; if (answer === UNTOLD) untold++;
      if (own) assert.notEqual(answer, FREE, `a box ${edge} mm past the form, a flange ${out} mm past the foot, the wall leaning ${draft} degrees, ${rise.toFixed(2)} mm up: free after ${reads} reading${reads === 1 ? '' : 's'}, though the pixel's path runs ${(own.deepest * deep).toFixed(2)} mm into the flange`);
    }
  }
  assert.ok(deepIn > 3000, `${deepIn} of ${pixels} pixels lie under the flange by more than the check lets pass`);
  assert.ok(untold > 3000, `${untold} not told: the cells' answer stands for them`);
});

test('a pull that does not move along an axis never leaves the box along it: a ray that starts on the box\'s very side runs its whole way before it says free', () => {
  // In millimetres. A block 9 mm tall whose sides are the box's sides, with no margin at all; a pixel on a side,
  // 7.5 mm under the top; the pull straight up. The ray's start, lifted off the side, lies exactly on the side of
  // the box as the ray takes it (grown by the lift). It is out only through the top, after readings all the way
  // up. (Dividing by a made-up small number for the axes the pull does not move on gave a way out of nought there.)
  const deep = .3, block = box([0, 0, 0], [5, 4.5, 5]);
  for (const margin of [0, 1e-9, 1e-6]) {
    const form = { deep, field: block, boxMin: [-5 - margin, -4.5, -5 - margin], boxMax: [5 + margin, 4.5, 5 + margin] };
    for (const [point, normal, pull] of [[[5, -3, 0], [1, 0, 0], up], [[-5, -3, 1], [-1, 0, 0], up], [[5, -3, 0], [1, 0, 0], [0, .8, .6]], [[0, -3, 5], [0, 0, 1], up], [[0, -3, -5], [0, 0, -1], [.6, .8, 0]]]) {
      const told = look(form, point, normal, pull), high = 7.5 / pull[1];
      assert.equal(told.answer, FREE, `from ${point} along ${pull}, the box ${margin} past the form`);
      // (Its steps are 3.8 deep at most beside the block: no fewer readings than that way takes.)
      assert.ok(told.reads >= Math.floor(high / (3.8 * deep)), `from ${point} along ${pull}: ${told.reads} readings for ${high.toFixed(1)} mm`);
    }
  }
  // The same with a ledge over the block's side, well within the box: the ray meets it.
  const ledged = { deep, field: union(block, box([6, 3, 0], [3, .9, 5])), boxMin: [-5, -4.5, -5], boxMax: [9, 4.5, 5] };
  assert.equal(look(ledged, [5, -3, 0], [1, 0, 0], up).answer, HELD);
});

// Views of a form from anywhere, without perspective, as the display would meet it: each pixel that faces the pull
// sends its ray, and a ray that says free or held is held against the truth, along the ray and along the pixel's
// own path. The form's `field` is read as the display reads it, divided by its `lipschitz`.
function survey(name, form, pull, rays, random) {
  const { field, boxMin, boxMax, deep } = form, slope = form.lipschitz ?? 1, tally = { pixels: 0, free: 0, held: 0, untold: 0, reads: 0, byAnswer: { free: 0, held: 0, untold: 0 } };
  const extent = Math.max(...boxMax.map((v, k) => v - boxMin[k])), centre = boxMin.map((v, k) => (v + boxMax[k]) / 2), radius = Math.hypot(...boxMax.map((v, k) => v - boxMin[k])) / 2, footprint = extent / 800;
  const at = pull.map(v => v.toFixed(2));
  for (let n = 0; n < rays; n++) {
    // The pixel's own march to its surface, and its normal there.
    const view = unit([random() - .5, random() - .5, random() - .5]), a = unit([view[1], -view[0], .001]), b = [view[1] * a[2] - view[2] * a[1], view[2] * a[0] - view[0] * a[2], view[0] * a[1] - view[1] * a[0]];
    const eye = add(add(add(centre, view, -3 * radius), a, (random() * 2 - 1) * radius), b, (random() * 2 - 1) * radius);
    let t = 0, point = null, above = 0;
    for (let i = 0; i < 600 && t < 8 * radius; i++) { const p = add(eye, view, t), d = field(p) / slope; if (d < .5 * footprint) { point = p; above = d; break; } t += d; }
    if (!point) continue;
    const normal = unit([[1, -1, -1], [-1, -1, 1], [-1, 1, -1], [1, 1, 1]].reduce((sum, e) => add(sum, e, field(add(point, e, .5 * footprint))), [0, 0, 0]));
    if (!(dot(normal, pull) > 0)) continue;
    const { answer, reads } = look(form, point, normal, pull, above), said = answer === FREE ? 'free' : answer === HELD ? 'held' : 'untold';
    tally.pixels++; tally.reads += reads; tally[said]++; tally.byAnswer[said] += reads;
    if (answer === UNTOLD) continue;
    const truth = inside(form, add(point, normal, 2 * deep - above), pull), where = `${name}, pull ${at}, from ${point.map(v => v.toFixed(4))}`;
    if (answer === HELD) { assert.ok(truth.longest > 0, `${where}: held, yet nothing lies along the ray`); continue; }
    // (Twice `deep` is the most a ray passes over unseen; a little more for the truth's own steps.)
    assert.ok(truth.longest <= 2.2, `${where}: free, yet ${truth.longest.toFixed(1)} deep of the form lie along the ray`);
    const own = trapped(form, point, normal, pull, above);
    assert.ok(!own, `${where}: free, yet the pixel's own path runs ${own?.deepest.toFixed(2)} deep into the form for ${own?.longest.toFixed(1)} deep`);
  }
  return tally;
}
const generator = (seed = 12345) => () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;

test('walls nearly along the pull: a ray along its own wall gives up in a few readings, so an upright pot costs little; walls with more draft are told as before', t => {
  // In millimetres. Upright pots pulled along their axis: the commonest case, and the dearest before a ray gave up
  // (14 and 16 readings a pixel, 20 for each of the 6 in 10 not told).
  const taper = (r0, r1, h) => p => { const r = Math.hypot(p[0], p[2]), a = Math.atan2(r1 - r0, 2 * h); return Math.max((r - (r0 + r1) / 2) * Math.cos(a) - p[1] * Math.sin(a), Math.abs(p[1]) - h); };
  const pots = [
    ['a straight cylinder 80 x 200 mm', cylinder(1, [0, 0, 0], 40, 100), [-40, -100, -40], [40, 100, 40], 3.2, .8],
    ['a bottle: body, shoulder, neck', blend(cylinder(1, [0, -40, 0], 45, 70), cylinder(1, [0, 70, 0], 15, 50), 30), [-45, -110, -45], [45, 120, 45], 4.6, .8],
    ['a cup tapering 3 degrees, 90 mm tall', taper(35, 35 + 90 * Math.tan(3 * degrees), 45), [-41, -45, -41], [41, 45, 41], 2.5, .01],
  ];
  for (const [name, field, boxMin, boxMax, mostReadings, mostUntold] of pots) {
    const tally = survey(name, within({ field, boxMin, boxMax, deep: .3 }, 1), up, 3000, generator(777)), readings = tally.reads / tally.pixels;
    const summary = `${name}: ${tally.pixels} pixels, ${readings.toFixed(2)} readings a pixel (not told ${(tally.byAnswer.untold / Math.max(tally.untold, 1)).toFixed(1)}), ${(100 * tally.untold / tally.pixels).toFixed(0)} in a hundred not told`;
    t.diagnostic(summary);
    assert.ok(tally.pixels > 150 && readings < mostReadings && tally.untold / tally.pixels < mostUntold, summary);
    // (Across its axis the same pot is told nearly everywhere, at the usual cost.)
    const across = survey(name, within({ field, boxMin, boxMax, deep: .3 }, 1), [1, 0, 0], 3000, generator(777));
    assert.ok(across.untold / across.pixels < .04 && across.reads / across.pixels < 5.5, `${name}, pulled across: ${(across.reads / across.pixels).toFixed(2)} readings a pixel, ${(100 * across.untold / across.pixels).toFixed(1)} in a hundred not told`);
  }
  // A bare wall leaning away from the pull, `tall` deep high (0.3 mm a deep), nothing over it: 200 pixels up it.
  const wall = (draft, tall) => {
    const deep = .001, c = Math.cos(draft * degrees), s = Math.sin(draft * degrees), y0 = -.9, top = y0 + tall * deep, tally = { free: 0, untold: 0, reads: 0, most: 0, lowestFree: 1 };
    const form = { deep, field: p => Math.max(-((p[0] - .5) * c - (p[1] - y0) * s), p[1] - top), boxMin: [-1, -1, -1], boxMax: [1, top + deep, 1] };
    for (let k = 0; k < 200; k++) {
      const share = (k + .5) / 200, rise = share * tall * deep, { answer, reads } = look(form, [.5 + rise * s / c, y0 + rise, 0], [-c, s, 0], up);
      assert.notEqual(answer, HELD); tally.reads += reads;
      if (answer === FREE) { tally.free++; tally.lowestFree = Math.min(tally.lowestFree, share); } else { tally.untold++; tally.most = Math.max(tally.most, reads); }
    }
    return { readings: tally.reads / 200, untold: tally.untold / 200, most: tally.most, lowestFree: tally.lowestFree };
  };
  // (Before: 16.5 readings with 52 in a hundred not told, and 17.8 with 56.)
  for (const [draft, tall, mostReadings, mostUntold] of [[2, 300, 7, .58], [5, 1000, 7.8, .6], [.1, 300, 4.5, .8], [1, 1000, 3.5, .93]]) {
    const told = wall(draft, tall), summary = `a wall ${tall * .3} mm tall leaning ${draft} degrees: ${told.readings.toFixed(2)} readings a pixel, ${Math.round(100 * told.untold)} in a hundred not told (${told.most} readings at most)`;
    t.diagnostic(summary);
    assert.ok(told.readings < mostReadings && told.untold < mostUntold, summary);
    // (Its top stretch still goes free: what a clear run could reach is reached.)
    assert.ok(told.lowestFree < 1 - .9 * (1 - mostUntold), `${summary}; free from ${told.lowestFree.toFixed(2)} of the way up`);
  }
  // With more draft, or short, every pixel is told as it was: the ray is given up only where it could not get out.
  for (const [draft, tall] of [[5, 300], [8, 1000], [12, 1000], [2, 100], [20, 1000], [45, 1000]]) assert.equal(wall(draft, tall).untold, 0, `a wall ${tall * .3} mm tall leaning ${draft} degrees: all told`);
  // A shelf over such a wall, further up than the ray gets: never free. (Not told, where it used to be told held
  // for shelves within 20 readings of the pixel: the check's cells mark them.)
  let free = 0, held = 0, untold = 0, reads = 0;
  for (const deep of [.003, .001]) for (const draft of [.1, .5, 1, 2, 5]) for (const T of [2.5, 4, 8, 40]) for (const out of [.5, 1, 1.5, 2, 3, 5, 10]) for (const h of [3, 5, 8, 12, 20, 30, 45, 60, 90, 120, 200, 400]) for (let k = 0; k < 3; k++) {
    const c = Math.cos(draft * degrees), s = Math.sin(draft * degrees), y0 = -.9, normal = [-c, s, 0], point = [.5, y0, 0], rise = (h + k * .37) * deep;
    const form = { deep, boxMin: [-1, -1, -1], boxMax: [1, 1, 1], field: union(p => -((p[0] - .5) * c - (p[1] - y0) * s), box([.5 + rise * s / c + .2 - out * deep, y0 + rise + T / 2 * deep, 0], [.2, T / 2 * deep, 1])) };
    const told = look(form, point, normal, up); reads += told.reads;
    if (told.answer === HELD) held++; else if (told.answer === UNTOLD) untold++;
    else { free++; assert.ok(!trapped(form, point, normal, up), `a wall leaning ${draft} degrees, a shelf ${T} deep thick ${out} deep out, ${h} deep up: free, though the pixel's path runs into it`); }
  }
  t.diagnostic(`shelves over walls with little draft: free ${free}, held ${held}, not told ${untold}, ${(reads / (free + held + untold)).toFixed(1)} readings a pixel`);
  assert.ok(held > 0 && untold > 5 * held, `free ${free}, held ${held}, not told ${untold}`);
  assert.ok(reads / (free + held + untold) < 4, `${(reads / (free + held + untold)).toFixed(1)} readings a pixel`);
});

// Random views of whole forms: no ray's answer is wrong, few are without one, and they cost few readings.
// `share`: the check's allowance as a share of the form (0.15%: 0.3 mm on 200 mm; 0.05%: on 600 mm). Each form is
// read with its `lipschitz` (the display divides what it reads by it); where that is over 1 its field is one the
// display has such a bound for, never further than the truth once divided:
// - a smooth blend (never further than the nearer shape's own distance), read with a rounded cut's bound;
// - a band, as a converted mesh's: true to `band` from the surface, and beyond it no nearer than four fifths of
//   the truth (the far grid, coarse), with a converted mesh's bound;
// - distances as much too long as the bound allows: the same form after the division.
const banded = (exact, band) => p => { const d = exact(p), a = Math.abs(d); return a < band ? d : Math.sign(d) * Math.max(band, .8 * a); };
const mushroom = union(cylinder(1, [0, -.3, 0], .3, .7), sphere([0, .6, 0], .8), box([0, -1.05, 0], [1, .1, 1]));
const ledged = union(box([0, -.95, 0], [1, .05, 1]), box([.9, 0, 0], [.1, 1, 1]), box([.5, -.4, 0], [.4, .06, 1]));
const forms = [
  ['a ball under a slab overhang', union(sphere([0, 0, 0], 1), box([1.2, 1.65, 0], [.9, .15, 1]), box([2, .3, 0], [.1, 1.5, 1])), [-1, -1.2, -1], [2.1, 1.8, 1], [up]],
  ['a ball with a blind hole across', cut(sphere([0, 0, 0], 1), cylinder(0, [.6, 0, 0], .3, .6)), [-1, -1, -1], [1, 1, 1], [up, [1, 0, 0], [.9578, .2873, 0]]],
  ['a ball with two holes', cut(cut(sphere([0, 0, 0], 1), cylinder(0, [.6, 0, 0], .25, .6)), cylinder(1, [0, .6, 0], .25, .6)), [-1, -1, -1], [1, 1, 1], [up, [.6, .8, 0], [.9578, .2873, 0]]],
  ['two balls blended', blend(sphere([-.6, 0, 0], .7), sphere([.6, .2, 0], .6), .4), [-1.3, -.7, -.7], [1.2, .8, .7], [up, [.7071, .7071, 0], [1, 0, 0]]],
  ['a mushroom', mushroom, [-1, -1.15, -1], [1, 1.4, 1], [up, [0, -1, 0]]],
  ['a floor and a wall with a ledge', ledged, [-1, -1, -1], [1, 1, 1], [up]],
  ['a floor under a fin 4 deep thick', null, [-1, -1, -1], [1, 1, 1], [up, [.1736, .9848, 0], [.5, .866, 0]], { fin: 4 }],
  ['a floor under a fin 10 deep thick', null, [-1, -1, -1], [1, 1, 1], [up, [.1736, .9848, 0], [.5, .866, 0]], { fin: 10 }],
  ['two balls blended into a slab overhead, read with a rounded cut\'s bound', blend(blend(sphere([-.5, 0, 0], .6), sphere([.5, 0, 0], .6), .5), box([0, .9, 0], [1.2, .08, .5]), .25), [-1.3, -.7, -.7], [1.3, 1.1, .7], [up, [.7071, .7071, 0]], { lipschitz: 1.41 }],
  ['a mushroom as a converted mesh\'s band', banded(mushroom, .05), [-1, -1.15, -1], [1, 1.4, 1], [up, [0, -1, 0]], { lipschitz: 1.25, exact: mushroom }],
  ['a floor and a wall with a ledge, as a band', banded(ledged, .05), [-1, -1, -1], [1, 1, 1], [up], { lipschitz: 1.25, exact: ledged }],
  ['a floor and a wall with a ledge, its distances 1.41 times too long', p => 1.41 * ledged(p), [-1, -1, -1], [1, 1, 1], [up], { lipschitz: 1.41, exact: ledged }],
];
function views(share, rays, margin) {
  const random = generator(), tally = () => ({ pixels: 0, free: 0, held: 0, untold: 0, reads: 0, byAnswer: { free: 0, held: 0, untold: 0 } }), shares = [];
  // (exact: the forms whose distances are true; bounded: those read with a bound over 1.)
  const totals = { exact: tally(), bounded: tally() };
  for (const [name, given, boxMin, boxMax, pulls, how = {}] of forms) {
    const extent = Math.max(...boxMax.map((v, k) => v - boxMin[k])), deep = share * extent, total = totals[how.lipschitz ? 'bounded' : 'exact'];
    const field = given ?? union(box([0, -.9, 0], [1, .1, 1]), box([.2, .3, 0], [.8, how.fin * deep / 2, 1]), box([.95, -.2, 0], [.05, .7, 1]));
    // (The box: the form's bounds and `margin` deep, as the display's is its shapes' bounds and a few pixels.)
    const form = within({ field, boxMin, boxMax, deep, lipschitz: how.lipschitz, exact: how.exact }, margin * deep);
    for (const pull of pulls.map(unit)) {
      const seen = survey(name, form, pull, rays, random);
      for (const key of ['pixels', 'free', 'held', 'untold', 'reads']) total[key] += seen[key];
      for (const key of ['free', 'held', 'untold']) total.byAnswer[key] += seen.byAnswer[key];
      shares.push([`${name}, pull ${pull.map(v => v.toFixed(2))}`, seen.untold / Math.max(seen.pixels, 1), seen.pixels, !!how.lipschitz]);
    }
  }
  return { totals, shares };
}
// On a larger form the allowance is a smaller share of it, the ray starts nearer its surface, and more of the rays
// along surfaces with little draft cannot get out in the readings they have: more pixels not told (the cells'
// answer), never a wrong one. So it is where the distances are read with a bound: every step is that much shorter.
// `margin`: the box past the form, in `deep`s (about four pixels of a whole view; half a `deep`, 0.15 mm, a close
// view; and none). The limits, for the forms with true distances and for those read with a bound: pixels not told
// in a hundred, the most on any one form, and readings a pixel.
const percent = value => `${(100 * value).toFixed(1)}%`;
for (const [share, size, margin, exact, bounded] of [[.0015, 200, 3.5, [.04, .13, 7.2], [.15, .24, 8.8]], [.0005, 600, 10, [.07, .35, 8.6], [.2, .28, 9.8]], [.0015, 200, .5, [.04, .13, 7.2], [.15, .24, 8.8]], [.0015, 200, 0, [.04, .13, 7.2], [.15, .24, 8.8]]]) {
  test(`random views of whole forms ${size} mm across, their boxes ${margin} deep past them: no wrong free, no wrong held, under ${Math.round(exact[0] * 100)} pixels in a hundred not told, under ${exact[2]} readings a pixel`, t => {
    const { totals, shares } = views(share, 2400, margin);
    for (const [which, [mostUntold, mostOfAForm, mostReadings]] of [['exact', exact], ['bounded', bounded]]) {
      const total = totals[which], mine = shares.filter(entry => entry[3] === (which === 'bounded')), worst = mine.reduce((a, b) => b[1] > a[1] ? b : a);
      const summary = `${which === 'exact' ? 'true distances' : 'read with a bound'}: ${total.pixels} pixels: free ${percent(total.free / total.pixels)}, held ${percent(total.held / total.pixels)}, not told ${percent(total.untold / total.pixels)}`
        + ` (most on ${worst[0]}: ${percent(worst[1])}); readings ${(total.reads / total.pixels).toFixed(2)} a pixel`
        + ` (free ${(total.byAnswer.free / total.free).toFixed(1)}, held ${(total.byAnswer.held / total.held).toFixed(1)}, not told ${(total.byAnswer.untold / total.untold).toFixed(1)})`;
      t.diagnostic(summary);
      assert.ok(total.pixels > (which === 'exact' ? 4000 : 1200), summary);
      assert.ok(total.untold / total.pixels < mostUntold, summary);
      for (const [name, untold, pixels] of mine) assert.ok(untold < mostOfAForm, `${name}: ${percent(untold)} of ${pixels} pixels not told`);
      assert.ok(total.reads / total.pixels < mostReadings, summary);
      assert.ok(total.held / total.pixels > .1, summary);
    }
  });
}
