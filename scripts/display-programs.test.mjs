import test from 'node:test';
import assert from 'node:assert/strict';
import { asCompiled, displayKinds, programName, standInRenderer, standInTimer } from './display-sources.mjs';
import { load } from './load-typescript.mjs';

// Which of the display's programs are built when (src/sdf-raymarch.ts; the queue itself: program-queue.test.mjs). A
// graphics driver takes a tenth of a second or more over each, and the screen stands still for as long. So:
//
// - the general programs, which draw whatever is new, are built before there is anything to draw, and those for bent
//   groups and for many shapes when a pull or a shape or two more would ask for them;
// - a frame draws nothing that waits for one: it goes without its soft shade or its shadows until theirs is there;
// - a group's own programs come after all that, its colour first, and only for groups still drawn.
//
// The stand-in renderer here says by `ready` which programs the driver is done with (all, unless a test says otherwise).
const root = new URL('..', import.meta.url);
const { THREE, raymarch, sdf, drawn, converted, bending, kinds } = await displayKinds(root), { PREVIEW_SHAPES, PREVIEW_VOLUMES } = raymarch;
const { ALL_LARGER } = await load('grid-slots');
const ball = kinds['a ball'], bent = kinds['a ball bent by a lattice'];
const row = count => drawn(Array.from({ length: count }, (_, i) => sdf(i % 2 ? 'sphere' : 'cube', { position: [i * .3, 0, 0] })), { roomy: true });
// (The colour twice: three.js makes the one for the canvas another than the one for a render target.)
const PLAIN = ['general', 'general', 'general DEPTH_PASS', 'general PICK_PASS', 'general SETUP_PASS', 'general SHADOW_PASS', 'general TRACE_PASS'], as = (names, kind) => names.map(name => name.replace('general', `general ${kind}`)).sort();

/** A display whose renderer keeps the programs it has built as three.js does (`info.programs`), and notes what is drawn unseen,
 * into what: 'depth', 'samples 4', 'the canvas\'s'… `card`: what the browser says it draws with. */
function display({ roomy = true, card = 'ANGLE (Qualcomm, Adreno (TM) X1-85, OpenGL ES 3.2)', ...options } = {}) {
  const scene = new THREE.Scene(), renderer = standInRenderer(), { later, now, pass } = standInTimer(), living = new Map(), into = [];
  let target = null, frames = 0, compiles = [];
  const compiled = [];
  const programOf = material => { let program = living.get(material); if (!program) living.set(material, program = { isReady: () => renderer.ready(material), program: material }); return program; };
  // (As three.js does: a material's program is made where it is compiled, or else where it is first drawn; and one that is
  // gone from its list is made anew.)
  const made = material => { if (programOf(material).listed && !renderer.info.programs.includes(programOf(material))) living.delete(material);
    const program = programOf(material); if (!program.listed) { program.listed = true; renderer.info.programs.push(program); } };
  Object.assign(renderer, { ready: () => true, info: { programs: [] }, outputColorSpace: THREE.SRGBColorSpace, readRenderTargetPixels() {}, getClearColor: color => color, getClearAlpha: () => 0, setClearColor() {}, clear() {}, getRenderTarget: () => target, setRenderTarget: next => { target = next; },
    compile({ material }) { compiles.push(programName(material)); compiled.push(material); made(material); }, properties: { get: material => ({ currentProgram: programOf(material) }) },
    render(mesh, camera) { if (!mesh.material) return; into.push([programName(mesh.material), target]); made(mesh.material); mesh.onBeforeRender(renderer, mesh, camera, mesh.geometry, mesh.material); mesh.onAfterRender(renderer, mesh, camera, mesh.geometry, mesh.material); } });
  renderer.capabilities.maxFragmentUniforms = roomy ? 1024 : 224;
  const gl = { ...renderer.getContext(), RENDERER: 2, getExtension: () => null, getParameter: name => name === 2 ? card : null, isContextLost: () => renderer.lost, getProgramParameter: material => renderer.lost ? null : renderer.links(material) };
  Object.assign(renderer, { lost: false, getContext: () => gl });
  const preview = raymarch.createRaymarchPreview(scene, renderer, { later, now, onCompiled: () => frames++, ...options }), camera = new THREE.PerspectiveCamera();
  const size = new THREE.Vector2(4, 4), seen = { depth: null, depthSize: size, unproject: new THREE.Vector4(1, 1, 0, 0), perspective: 1 }, plain = new THREE.WebGLRenderTarget(1, 1);
  const traced = { ...seen, bufferSize: size, input: null, frame: 0, radius: 1, share: 1 }, light = { ...seen, cones: [{ direction: new THREE.Vector3(0, 1, 0), radius: .07, light: 0, part: 1 }], strength: 1, floor: true, floorY: 0, shares: null, sharesVersion: 0 };
  let analysis = null;
  // (`straight` on it: where the frame to come goes, as the page says; not told: where the last one went.)
  const show = (...groups) => { const was = target; preview.show(groups, 1e-3, 1.5, undefined, analysis, show.straight); assert.equal(target, was, 'the page\'s own target is as it was'); return scene.children.filter(child => child.userData.gpuPreview && child.visible).map(box => programName(box.material)); };
  return { preview, renderer, scene, pass, now, into, compiled, show, analyse(shading) { analysis = shading; },
    /** A whole frame, as ambient-occlusion.ts draws it: the groups' depth, soft shade and shadows, as far as they can be drawn, and
     * their colour into `where` (a render target; null: the canvas). What it drew them with, unseen draws left out. */
    frame(groups, where = plain) {
      const colours = show(...groups), from = into.length, can = { occlusion: preview.ready('occlusion'), shadow: preview.ready('shadow') };
      target = plain;
      if (can.occlusion || can.shadow) preview.drawDepth(renderer, camera);
      if (can.occlusion) for (const stage of ['setup', 'trace']) preview.drawOcclusion(renderer, camera, stage, traced);
      if (can.shadow) preview.drawShadow(renderer, camera, light);
      target = where; for (const box of preview.boxes) { box.onBeforeRender(renderer, scene); made(box.material); box.onAfterRender(renderer, scene, camera, null, box.material); } target = null;
      const drew = into.splice(from); assert.ok(drew.every(([, to]) => to === plain), 'each into the target that the page has set');
      return [...colours, ...drew.map(([name]) => name)];
    },
    /** A click, and what is read of the surface beside the picture (Matrix): what they drew with. */
    asked(groups) { show(...groups); const from = into.length; preview.pick(camera, 1, 1, 4, 4); target = plain; for (const pass of [1, 3]) preview.drawData(renderer, camera, pass); target = null; return into.splice(from).map(([name]) => name); },
    /** What has been handed to the driver since this was last asked, in order. */
    get built() { const all = compiles; compiles = []; return all; },
    get frames() { const all = frames; frames = 0; return all; } };
}
const ofOwn = names => names.filter(name => name.startsWith('own'));

// (Wrong versions seen to fail here: nothing built until there is a shape; the pictures of the occlusion and the shadows
// left to the first frame that wants them; every program asked for again by each frame of an empty scene.)
test('over an empty scene the general programs are built, once: the first shape then shows at once, with its soft shade and its shadows', () => {
  const s = display();
  assert.deepEqual(s.show(), []); assert.deepEqual(s.built, [], 'nothing in the frame itself');
  s.pass(); assert.deepEqual(s.built.sort(), PLAIN); assert.equal(s.frames, 0, 'no frame is asked for: nothing waits for them');
  s.show(); assert.equal(s.pass(), 0, 'and then nothing more runs'); assert.deepEqual(s.built, []);
  assert.deepEqual(s.frame([ball()]), ['general', 'general DEPTH_PASS', 'general SETUP_PASS', 'general TRACE_PASS', 'general SHADOW_PASS']);
  assert.equal(s.preview.settled, false, 'its own is on its way');
  s.pass(); assert.deepEqual(ofOwn(s.built), ['own', 'own DEPTH_PASS', 'own SETUP_PASS', 'own TRACE_PASS', 'own SHADOW_PASS'], 'its colour first');
  assert.equal(s.frames, 1); assert.equal(s.preview.settled, true);
  assert.deepEqual(s.frame([ball()]), ['own', 'own DEPTH_PASS', 'own SETUP_PASS', 'own TRACE_PASS', 'own SHADOW_PASS']); s.pass(); assert.deepEqual(s.built, ['own'], 'last its copy for the canvas'); assert.equal(s.frames, 0, 'which no frame waits for');
  s.frame([ball()]); assert.equal(s.pass(), 0); assert.deepEqual(s.built, []);
  s.preview.dispose();
});

// (Wrong versions seen to fail here: `ready` that asks for nothing; one that asks behind a group's own colour; one that
// knows the general programs alone, so that a group with its own waits for the general one's; one that says yes to an
// occlusion whose depth is missing; a frame drawn again for every piece of a picture, or for none.)
test('what a frame lacks is built before all else, and a frame asked for; each of its pictures is then drawn by whichever program is built', () => {
  const s = display();
  s.renderer.ready = () => false;
  assert.deepEqual(s.frame([ball()]), ['general'], 'without its soft shade and its shadows'); assert.equal(s.preview.ready('depth'), false); assert.equal(s.preview.settled, false);
  s.renderer.ready = material => programName(material) !== 'general TRACE_PASS'; s.pass({ ms: 5000 });
  assert.deepEqual(s.built, ['general DEPTH_PASS', 'general SETUP_PASS', 'general TRACE_PASS'], 'before a group\'s own, and before what is only foreseen'); assert.equal(s.frames, 1, 'for the depth, asked for by itself; its rays alone show nothing');
  assert.equal(s.preview.ready('depth'), true); assert.equal(s.preview.ready('occlusion'), false, 'its rays not yet');
  // (A frame once the soft shade can be drawn, one for the shadows, one for the group's own colour.)
  s.frame([ball()]); s.renderer.ready = () => true; s.pass(); assert.equal(s.built[0], 'general SHADOW_PASS'); assert.equal(s.frames, 3);
  assert.deepEqual(s.frame([ball()]), ['own', 'general DEPTH_PASS', 'general SETUP_PASS', 'general TRACE_PASS', 'general SHADOW_PASS'], 'its own colour, and the general one\'s others until its own are built');
  s.pass(); s.built;
  // The general ones gone from the card, the group's own there: nothing is lacking.
  const { programs } = s.renderer.info; for (let i = programs.length; i--;) if (programName(programs[i].program).startsWith('general')) programs.splice(i, 1);
  assert.deepEqual(s.frame([ball()]), ['own', 'own DEPTH_PASS', 'own SETUP_PASS', 'own TRACE_PASS', 'own SHADOW_PASS']); assert.equal(s.preview.settled, true);
  // And the general ones gone while a group has no own.
  assert.deepEqual(s.frame([kinds['a converted mesh']()]), ['general']); s.pass({ ms: 200 }); assert.deepEqual(s.built.slice(0, 4), ['general DEPTH_PASS', 'general SETUP_PASS', 'general TRACE_PASS', 'general SHADOW_PASS']);
  // The soft shade and the shadows start from the depth: without its program neither can be drawn.
  s.show(ball()); for (let i = programs.length; i--;) if (programName(programs[i].program).endsWith('DEPTH_PASS')) programs.splice(i, 1);
  for (const what of ['depth', 'occlusion', 'shadow']) assert.equal(s.preview.ready(what), false, what);
  s.preview.dispose();
  // (A frame since then that asked for neither, as one of Matrix's: none is drawn again for them.)
  const flat = display(); flat.frame([ball()]); flat.show(ball()); flat.pass(); assert.ok(flat.built.includes('general SHADOW_PASS')); assert.equal(flat.frames, 1, 'for its own colour'); flat.preview.dispose();
  // (Nor is it said to wait for them: no frame would come to say that it does no more.)
  const waits = display({ compiled: () => false }); waits.frame([ball()]); assert.equal(waits.preview.settled, false); waits.show(ball()); assert.equal(waits.preview.settled, true); waits.preview.dispose();
  const away = display(); away.frame([ball()]); away.preview.hide(); away.pass(); assert.equal(away.frames, 0, 'none for groups that are drawn no more'); away.preview.dispose();
});

// (Wrong versions seen to fail here: the bent ones asked for by every page; asked for over an empty scene; the bend's own
// solver left out, which the first pull then waits for; the larger ones asked for by the number of shapes alone.)
test('the programs for bent groups are built once a pull may come, and the larger ones once a group nears what the usual ones hold; neither before', () => {
  let bends = false;
  const s = display({ bends: () => bends });
  s.show(ball()); s.pass(); assert.ok(!s.built.some(name => /bent|large/.test(name)));
  bends = true; s.show(); s.pass(); assert.ok(!s.built.some(name => /bent/.test(name)), 'nothing there to pull');
  const before = s.into.length;
  s.show(ball()); s.pass(); const built = s.built;
  assert.deepEqual(built.filter(name => name.includes('bent')).sort(), [...as(PLAIN, 'bent'), 'general bent SOFT_TINT'].sort()); assert.ok(built.includes('general SOFT_TINT'));
  assert.ok(s.into.slice(before).some(([, target]) => target?.isWebGL3DRenderTarget), 'and what solves a bend');
  s.show(ball()); assert.equal(s.pass(), 0); assert.deepEqual(s.built, [], 'once');
  assert.deepEqual(s.frame([bent()]).filter(name => name !== 'general'), ['general bent', 'general bent DEPTH_PASS', 'general bent SETUP_PASS', 'general bent TRACE_PASS', 'general bent SHADOW_PASS'], 'the pull\'s group is then drawn at once');
  s.preview.dispose();
  // Of many shapes.
  const large = names => names.filter(name => name.includes('large')).sort(), many = display(), small = display({ roomy: false });
  many.show(row(PREVIEW_SHAPES - 5)); many.pass(); assert.deepEqual(large(many.built), []);
  many.show(row(PREVIEW_SHAPES - 4)); many.pass(); assert.deepEqual(large(many.built), as(PLAIN, 'large'));
  small.show(row(PREVIEW_SHAPES - 4)); small.pass(); assert.deepEqual(large(small.built), [], 'a card without the room has none');
  many.preview.dispose(); small.preview.dispose();
  // Of converted meshes: with as many as the usual ones hold, for the one more that would ask for them. That one is then drawn at once.
  const grids = display(), PICTURES = ['general large', 'general large DEPTH_PASS', 'general large SETUP_PASS', 'general large TRACE_PASS', 'general large SHADOW_PASS'];
  grids.show(converted(PREVIEW_VOLUMES - 1)); grids.pass(); assert.deepEqual(large(grids.built), []);
  grids.frame([converted(PREVIEW_VOLUMES)]); grids.pass(); assert.deepEqual(large(grids.built), as(PLAIN, 'large'));
  for (const count of [PREVIEW_VOLUMES + 1, PREVIEW_VOLUMES + 2]) assert.deepEqual(grids.frame([converted(count)]), PICTURES, `${count}`);
  assert.deepEqual(grids.built, [], 'nothing was built for them in their frames'); grids.pass(); assert.deepEqual(ofOwn(grids.built).slice(0, 2), ['own large', 'own large DEPTH_PASS']);
  grids.preview.dispose();
});

// One form can come to hold every Cage and converted mesh of the scene from one frame to the next: two forms drawn into each
// other, a ball set between them, a project opened, one of nine taken away. (Wrong versions seen to fail here: the larger ones
// asked for by each form alone, as until the review of 31 December, so that a drag that joined two forms built them in its
// frames; asked for by as many as the usual ones hold; not over a scene whose forms are not drawn yet; the bent ones left to
// the pull; asked for on a card without the room.)
test('the larger programs are built ahead once the scene holds more Cages and converted meshes than the usual ones can, in however many forms', () => {
  let grids = PREVIEW_VOLUMES, bends = false;
  const of = (more = {}) => display({ grids: () => grids, bends: () => bends, ...more }), large = names => names.filter(name => name.includes('large')).sort(), two = () => [converted(2), converted(2)];
  const PICTURES = ['general large', 'general large DEPTH_PASS', 'general large SETUP_PASS', 'general large TRACE_PASS', 'general large SHADOW_PASS'];
  const s = of(); s.frame(two()); s.pass(); assert.deepEqual(large(s.built), [], 'no more than the usual ones hold');
  grids++; s.frame(two()); s.pass(); assert.deepEqual(large(s.built), as(PLAIN, 'large'));
  assert.deepEqual(s.frame([converted(4)]), PICTURES, 'the two are one form'); assert.deepEqual(s.built, [], 'and nothing is built in its frame');
  bends = true; s.frame(two()); s.pass(); const bent = s.built; assert.deepEqual(bent.slice(0, 3), ['general', 'general bent', 'general bent large'], 'what solves a bend, and what a pull\'s first frame draws with, before all the rest'); assert.deepEqual(large(bent).filter(name => name.includes('bent')), [...as(PLAIN, 'bent large'), 'general bent large SOFT_TINT'].sort(), 'for a pull that bends them all'); bends = false;
  s.preview.dispose();
  // None drawn yet: their textures are being made, or they are too many for one form.
  const opened = of(); opened.show(); opened.pass(); assert.deepEqual(large(opened.built), as(PLAIN, 'large')); opened.preview.dispose();
  const small = of({ roomy: false }); small.show(); small.pass(); small.frame(two()); small.pass(); assert.deepEqual(large(small.built), []); small.preview.dispose();
  // Given up, whole or for its texture, a kind is built ahead no more. (Wrong version seen to fail here: asked for by the room alone.)
  const { warn } = console; console.warn = () => {};
  try {
    const poor = of(); poor.renderer.links = material => programName(material) !== 'general large'; poor.show(); poor.pass(); assert.deepEqual(large(poor.built), ['general large']);
    for (let frame = 0; frame < 2; frame++) { poor.show(); poor.pass(); poor.frame(two()); poor.pass(); } assert.deepEqual(large(poor.built), []); poor.preview.dispose();
    const bare = of({ bends: () => true }); bare.preview.giveUpAtlas(); for (let frame = 0; frame < 2; frame++) { bare.show(); bare.pass(); bare.frame(two()); bare.pass(); } assert.deepEqual(large(bare.built), []); bare.preview.dispose();
  } finally { console.warn = warn; }
});

// (Wrong versions seen to fail here: the fourth Cage drawn with programs that did not link, which costs the page its display
// for the session (main.ts standDown); given up for a look's program alone, or for a form's own, or for one of the usual ones;
// asked for again; the programs that bend through many Fields given up with them, which an ordinary form is drawn by; no frame asked for, so that a
// form drawn by them stays as it is.)
test('the larger programs are given up where one of them does not link, before anything is drawn with them; the usual ones go on', () => {
  const said = [], warn = console.warn; console.warn = line => said.push(line.split('\n')[0]);
  try {
    for (const failing of ['general large', 'general large TRACE_PASS', 'general large PICK_PASS']) {
      const s = display(), three = () => [converted(PREVIEW_VOLUMES)]; s.renderer.links = material => programName(material) !== failing;
      s.frame(three()); assert.deepEqual([s.preview.larger, s.preview.roomy], [ALL_LARGER, true]); s.frames; s.pass();
      assert.deepEqual([s.preview.larger, s.preview.roomy], [{ ...ALL_LARGER, unbent: false }, true], failing); s.built;
      for (let frame = 0; frame < 3; frame++) { s.frame(three()); s.pass(); }
      assert.deepEqual(s.built.filter(name => name.includes('large')), [], 'none of them is asked for again'); assert.deepEqual([s.frame(three())[0], s.preview.settled], ['own', true]);
      s.preview.dispose();
    }
    assert.deepEqual(said, ['The display\'s general program did not link here.', 'The display\'s general program for its occlusion did not link here.', 'The display\'s general program for a pick did not link here.']);
    // With such a form on show a frame is asked for, in which the page finds another way to draw it (here one more than where the
    // program that no frame waits for links).
    const frames = failing => { const s = display({ compiled: () => false }); s.renderer.links = material => programName(material) !== failing;
      s.frame([converted(PREVIEW_VOLUMES + 1)]); s.frames; s.pass(); assert.equal(s.preview.larger.unbent, failing === 'none'); const { frames } = s; s.preview.dispose(); return frames; };
    assert.equal(frames('general large PICK_PASS'), frames('none') + 1);
    // A look that does not link is left out, and a form's own is stood in for: the others draw.
    for (const failing of ['general large SOFT_TINT', 'own large', 'general DEPTH_PASS']) {
      const other = display({ bends: () => true }); other.renderer.links = material => programName(material) !== failing;
      other.show(); other.pass(); for (let frame = 0; frame < 3; frame++) { other.frame([converted(PREVIEW_VOLUMES + 1)]); other.pass(); }
      assert.ok(other.compiled.some(material => programName(material) === failing), `${failing} was built`); assert.deepEqual(other.preview.larger, ALL_LARGER, failing); other.preview.dispose();
    }
  } finally { console.warn = warn; }
});

// One can be needed before it was built ahead: a pull at the first moment, a click, a render, and every picture where frames
// build what they draw with. So it is asked in the frame that first draws with it. (Wrong versions seen to fail here: drawn
// with unasked, for the colour, for another picture, for a click or for a render's data; the box it was to fill left on show
// with what it drew before, or a form after it left out with it; said to be drawn; the other kind given up too.)
test('a larger program that a frame needs before it was built ahead is asked whether it links: what it was to draw is left out, and all the rest is drawn', () => {
  const { warn } = console, bentMany = () => { const [group, lattice] = bending(); return converted(PREVIEW_VOLUMES + 1, [group, lattice], group); }; let said = []; console.warn = line => said.push(line);
  const PICTURES = ['', ' DEPTH_PASS', ' SETUP_PASS', ' TRACE_PASS', ' SHADOW_PASS'], ASKED = [' PICK_PASS', ' PICK_PASS', ' PICK_PASS', ' DATA_PASS'];
  try {
    for (const [many, kind, part] of [[() => converted(PREVIEW_VOLUMES + 1), 'general large', 'unbent'], [bentMany, 'general bent large', 'bent']]) for (const between of [true, false]) {
      // (With the queue a frame draws none of the other pictures before their programs are built, a larger one's or another's.)
      for (const fails of ['none', '', ' PICK_PASS', ' DATA_PASS', ...between ? [] : PICTURES.slice(1)]) {
        const s = display({ between, compiled: () => false }), scene = [ball(), many(), ball()], of = pictures => pictures.flatMap(picture => ['general', kind, 'general'].filter(name => !(name === kind && (picture === fails || gone))).map(name => `${name}${picture}`)); let gone = false;
        s.renderer.links = material => programName(material) !== `${kind}${fails}`; said = []; s.frame(scene.slice(0, 1)); s.built; s.frames;
        // (A box that drew a form in the frame before stands where the failing one comes.)
        if (fails === '') s.frame([ball(), ball(), ball()]);
        const shown = s.preview.show(scene, 1e-3); gone = fails === '';
        assert.deepEqual(shown.map(group => scene.indexOf(group)), gone ? [0, 2] : [0, 1, 2], `${kind}${fails}`); assert.equal(s.preview.boxes.length, shown.length);
        assert.deepEqual(s.frame(scene), of(between ? [''] : PICTURES), `${kind}${fails}`); assert.deepEqual(s.asked(scene), of(ASKED), `${kind}${fails}, asked`);
        assert.deepEqual(s.preview.larger, fails === 'none' ? ALL_LARGER : { ...ALL_LARGER, [part]: false }); assert.equal(said.length, fails === 'none' ? 0 : 1, said.join()); assert.ok(fails === 'none' || s.frames > 0, 'a frame is asked for, in which it is a mesh');
        assert.ok(!s.into.some(([name]) => name === `${kind}${fails}`), 'nothing is drawn with it, seen or unseen'); s.preview.dispose();
      }
    }
  } finally { console.warn = warn; }
});

// What a frame goes without, and a group's own colour, are built after two seconds of a movement all the same; and then an
// unbent group's other pictures, which cost two or three frames each and save up to four fifths of every frame after. A bent
// group's wait for the end of it. (Wrong versions seen to fail here: one that lets a moving page wait for ever; one that
// builds a bent group's other pictures, or what is foreseen, while it moves; one that has an unbent group's wait as well.)
test('while something moves nothing is built but what a frame has gone without for two seconds, and what an unbent form is drawn by', () => {
  for (const [name, bent] of [['a ball', false], ['a ball bent by a lattice', true]]) {
    let quiet = false;
    const s = display({ quiet: () => quiet }), form = kinds[name], [general, own] = bent ? ['general bent', 'own bent'] : ['general', 'own'], shaded = by => ['DEPTH_PASS', 'SETUP_PASS', 'TRACE_PASS', 'SHADOW_PASS'].map(pass => `${by} ${pass}`);
    s.frame([form()]); s.pass({ ms: 1900 }); assert.deepEqual(s.built, []);
    s.pass({ ms: 20000 }); assert.deepEqual(s.built, [...shaded(general), own], `${name}: the soft shade, the shadows, and the group's own colour`);
    s.frame([form()]); assert.equal(s.preview.settled, true, 'what still waits changes nothing that is drawn'); s.pass({ ms: 400 }); assert.deepEqual(s.built, []);
    s.pass({ ms: 20000 }); assert.deepEqual(s.built, bent ? [] : shaded(own), name);
    quiet = true; s.pass(); const rest = s.built; for (const later of [`${general} PICK_PASS`, ...bent ? shaded(own) : []]) assert.ok(rest.includes(later), `${later}: ${rest}`);
    s.preview.dispose();
  }
});

// Some of what is learned from how long frames take is kept (Auto's resolution while moving in the browser, the traced
// occlusion's for the session). A frame of a rest that a program was built before comes late: none counts while any waits
// (`timed`). One that a general program drew some picture of took longer than the form's own will, but one too heavy even
// so is too heavy: it counts, for that much less (`slower`). (Wrong versions seen to fail here: `slower` told by the
// colours alone; by what the frame before drew; by a general program that stands in for none, its own having failed or
// not being made at all.)
test('what a frame took is counted for less while a general program draws any picture of it in the place of a form\'s own, and a rest\'s frames not at all while programs are built', () => {
  let quiet = true;
  const s = display({ quiet: () => quiet }), told = () => [s.preview.slower > 1, s.preview.timed];
  assert.deepEqual(told(), [false, true], 'nothing asked for'); assert.equal(s.preview.slower, 1);
  s.show(); assert.deepEqual(told(), [false, false], 'what is foreseen is built between the frames of a rest'); s.pass(); assert.deepEqual(told(), [false, true]);
  s.frame([ball()]); assert.deepEqual(told(), [true, false], 'drawn by the general programs');
  // On the move its own colour is built after two seconds, its other pictures a while later: they count for less until then,
  // if not for as much less.
  const all = s.preview.slower; quiet = false; s.pass({ ms: 2300 }); assert.deepEqual(s.frame([ball()]), ['own', 'general DEPTH_PASS', 'general SETUP_PASS', 'general TRACE_PASS', 'general SHADOW_PASS']);
  assert.deepEqual(told(), [true, false]); assert.ok(s.preview.slower < all, `${s.preview.slower} of ${all}`);
  quiet = true; s.pass(); assert.deepEqual(told(), [true, true], 'the frame it was told of, until another is drawn');
  assert.equal(ofOwn(s.frame([ball()])).length, 5); assert.equal(s.preview.slower, 1); s.pass(); s.frame([ball()]); assert.deepEqual(told(), [false, true]);
  // Of several forms the one that can have taken the most longer counts, whichever is drawn last.
  const one = name => { const other = display(); other.show(); other.pass(); other.frame([kinds[name]()]); const { slower } = other.preview; other.preview.dispose(); return slower; };
  const bent = 'a ball bent by a lattice', [least, most] = [one(bent), one('a ball')]; assert.ok(1 < least && least < most, `${least} and ${most}`);
  for (const both of [['a ball', bent], [bent, 'a ball']]) { const other = display(); other.show(); other.pass(); other.frame(both.map(name => kinds[name]())); assert.equal(other.preview.slower, most); other.preview.dispose(); }
  // Nothing stands in for what is drawn no more.
  s.frame([kinds['a converted mesh']()]); assert.equal(s.preview.slower > 1, true); s.show(ball()); assert.equal(s.preview.slower, 1);
  s.frame([kinds['a converted mesh']()]); s.preview.hide(); assert.equal(s.preview.slower, 1);
  s.preview.dispose();
  // Nor for one that is not to have programs of its own, or whose own do not link: the general ones are what it is drawn with.
  const general = display({ compiled: () => false }); general.show(); general.pass(); general.frame([ball()]); assert.equal(general.preview.slower, 1); general.preview.dispose();
  const failing = display(); failing.renderer.links = material => !programName(material).startsWith('own'); const said = console.warn; console.warn = () => {};
  failing.show(); failing.pass(); for (let frame = 0; frame < 4; frame++) { failing.frame([ball()]); failing.pass(); }
  console.warn = said; assert.ok(ofOwn(failing.built).length, 'tried'); assert.deepEqual([failing.frame([ball()])[0], failing.preview.slower, failing.preview.settled], ['general', 1, true]); failing.preview.dispose();
});

// (Wrong versions seen to fail here: a group's own asked for at once, so that each shape added brings one; those of groups
// no longer drawn built all the same; `hide` that lets them run on.)
test('a group\'s own programs are built once it has stayed as it is for a moment, and none for a group that is drawn no more', () => {
  const s = display();
  s.show(); s.pass(); s.built;
  for (let count = 1; count <= 6; count++) { s.show(row(count)); s.pass({ ms: 100 }); }
  assert.deepEqual(ofOwn(s.built), [], 'shapes added in quick succession');
  s.pass(); assert.deepEqual(ofOwn(s.built), ['own'], 'of the last of them alone');
  s.show(row(6)); s.pass(); assert.deepEqual(s.built, ['own'], 'then for the other place it can be drawn into');
  s.show(row(7)); s.pass({ ms: 100 }); s.preview.hide(); s.pass(); assert.deepEqual(ofOwn(s.built), [], 'nothing drawn: nothing built');
  s.show(row(7)); s.pass({ ms: 200 }); assert.deepEqual(ofOwn(s.built), [], 'the moment begins anew'); s.pass(); assert.equal(ofOwn(s.built).length, 1);
  s.preview.dispose();
});

// (Wrong versions seen to fail here: what is foreseen asked for once and never again; a program held to be built because it
// was once.)
test('a card that was reset has every program built again; and one that three.js has let go of is built again before a frame draws with it', () => {
  const s = display();
  const drawnOut = () => { let frames = 0; for (; frames < 6; frames++) { s.frame([ball()]); s.pass(); if (!s.built.length) break; } assert.ok(frames < 6, 'and then no more'); };
  drawnOut(); assert.equal(s.frame([ball()])[0], 'own');
  const { programs } = s.renderer.info; for (let i = programs.length; i--;) if (programName(programs[i].program) === 'own') programs.splice(i, 1);
  assert.equal(s.frame([ball()])[0], 'general', 'meanwhile'); s.pass(); assert.deepEqual(s.built, ['own']); assert.equal(s.frame([ball()])[0], 'own'); s.pass(); assert.deepEqual(s.built, ['own']); drawnOut();
  s.renderer.info.programs = [];
  assert.deepEqual(s.frame([ball()]), ['general']); s.pass(); const again = s.built;
  assert.deepEqual(again.slice(0, 4), ['general DEPTH_PASS', 'general SETUP_PASS', 'general TRACE_PASS', 'general SHADOW_PASS']); for (const name of ['general', 'general PICK_PASS', 'own']) assert.ok(again.includes(name), `${name}: ${again}`);
  assert.equal(s.frame([ball()])[0], 'own');
  s.preview.dispose();
});

// A driver can build a program anew for each kind of target it is drawn into (Vulkan's here does), and three.js makes the
// one for the canvas another than the one for a render target. (Wrong versions seen to fail here: one first draw for all;
// into the canvas itself, which would show an empty view; the canvas's copy built first, or never; Matrix's look built for
// the one place alone.)
test('each program is first drawn, unseen, into every kind of target its picture is drawn into; the canvas\'s copy of a colour comes last, or first where frames go straight to the screen', () => {
  const s = display(), kind = target => target === null ? 'the canvas itself' : target.isXRRenderTarget ? 'as the canvas' : target.isWebGL3DRenderTarget ? 'a bend' : target.samples ? `${target.samples} samples` : 'plain';
  const places = () => { const found = {}; for (const [name, target] of s.into.splice(0)) (found[name] ??= []).push(kind(target)); return found; };
  for (let frame = 0; frame < 3; frame++) { s.frame([ball()]); s.pass(); }
  const first = places(), order = Object.keys(first);
  assert.deepEqual(first.own, ['4 samples', '2 samples', 'as the canvas'], 'a still view\'s, a moving one\'s, and Matrix\'s, straight to the screen'); assert.deepEqual(first.general, ['4 samples', '2 samples', 'as the canvas']);
  for (const picture of ['DEPTH_PASS', 'SETUP_PASS', 'TRACE_PASS', 'SHADOW_PASS']) assert.deepEqual(first[`own ${picture}`], ['plain'], `once: ${picture}`);
  assert.ok(order.indexOf('own') < order.indexOf('own DEPTH_PASS')); assert.ok(!Object.values(first).flat().includes('the canvas itself'));
  // Frames that go straight to the screen (no soft shade, no shadows): the copy for there first. So it is from the first
  // that is to go there, as the page tells it ahead (`straight`), not from the one after it.
  s.show.straight = true; s.show(kinds['a converted mesh']()); s.pass(); assert.deepEqual(places().own, ['as the canvas']);
  s.show(kinds['a converted mesh']()); s.pass(); assert.deepEqual(places().own, ['4 samples', '2 samples']); s.show.straight = undefined;
  // Matrix's look along a pull goes from the one to the other while its view moves (its resolution adapts): both at once.
  const { matrixLook } = raymarch, was = matrixLook.blocked, up = new THREE.Vector3(0, 1, 0);
  matrixLook.blocked = true; s.analyse({ mode: 3, direction: up, threshold: 0, pieces: { grid: new THREE.Data3DTexture(new Uint8Array(8), 2, 2, 2), origin: new THREE.Vector3(), cell: 1, dims: new THREE.Vector3(2, 4, 2),
    pulls: [up, up.clone().negate()], comfortable: .05, stale: false, solo: 0, allowance: .3 } });
  try { s.show(kinds['a converted mesh']()); s.pass(); assert.deepEqual(places()['own MATRIX_HELD'], ['as the canvas']); assert.deepEqual(s.show(kinds['a converted mesh']()), ['own MATRIX_HELD']); s.pass(); assert.deepEqual(places()['own MATRIX_HELD'], ['4 samples', '2 samples']); }
  finally { matrixLook.blocked = was; }
  s.preview.dispose();
});

// Where the browser draws on the processor, a general program takes ten times as long over a frame as a form's own takes to be
// built and drawn with: a cube turned under the hand for a second took 66 s to come to rest where it had taken 16, seventeen
// frames of the general one's piled up behind the hand and its own colour behind them all (31 December). So each program is
// built in the frame that first draws with it there. (Wrong versions seen to fail here: every browser taken to have a card, or
// none; a form's own from its second frame; what will be needed built ahead all the same; one that does not link tried again by
// every frame, or said to be on its way; one that was asked for as the card was reset written down as one that does not link;
// the page's own target not put back after a program was built.)
test('where the browser has no graphics card a frame builds what it draws with, a form\'s own from its first, and nothing else is built', () => {
  const said = [], { warn } = console; console.warn = (...what) => said.push(what.join(' ').split('\n')[0]);
  const software = 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (LLVM 10.0.0) (0x0000C0DE)), SwiftShader driver)', shaded = by => ['', ' DEPTH_PASS', ' SETUP_PASS', ' TRACE_PASS', ' SHADOW_PASS'].map(picture => `${by}${picture}`);
  const rests = (s, what) => assert.deepEqual([s.pass(), s.built, s.frames, s.preview.settled, s.preview.timed, s.preview.slower], [0, [], 0, true, true, 1], what);
  try {
    for (const card of [software, 'llvmpipe (LLVM 21.1.0, 256 bits)', 'ANGLE (Microsoft, Microsoft Basic Render Driver (0x0000008C) Direct3D11 vs_5_0 ps_5_0, D3D11)']) for (const [form, own] of [[ball, 'own'], [kinds['a converted mesh'], 'own'], [bent, 'own bent'], [() => row(PREVIEW_SHAPES + 4), 'own large']]) {
      const s = display({ card, bends: () => true });
      s.show(); rests(s, 'an empty scene');
      const pictures = shaded(own); assert.deepEqual(s.frame([form()]), pictures); assert.deepEqual(s.built, pictures, 'each once'); rests(s, own);
      assert.deepEqual(s.frame([form()]), pictures); rests(s, 'and once for all');
      // (Its copy for the canvas as a frame goes there, as with Matrix: nothing waits for it either.)
      s.show.straight = true; assert.deepEqual(s.show(form()), [own]); assert.deepEqual(s.built, [own]); rests(s); s.show(form()); s.show.straight = undefined; assert.deepEqual(s.frame([form()]), pictures); rests(s, 'back again');
      s.preview.dispose();
    }
    // One that does not link: the general one draws that picture from the same frame on, which is said once.
    for (const [fails, pictures] of [['own', shaded('general')], ['own SHADOW_PASS', [...shaded('own').slice(0, 4), 'general SHADOW_PASS']], ['own DEPTH_PASS', ['own', 'general DEPTH_PASS', ...shaded('own').slice(2)]]]) {
      const s = display({ card: software }); s.renderer.links = material => programName(material) !== fails;
      assert.deepEqual(s.frame([ball()]), pictures); assert.deepEqual(s.built.filter(name => name === fails), [fails]); rests(s, fails);
      assert.deepEqual(s.frame([ball()]), pictures); rests(s, `${fails}, not tried again`); assert.equal(said.splice(0).length, 1, fails); s.preview.dispose();
    }
    // The card reset in the middle of a frame says nothing of the program that was asked for.
    const s = display({ card: software }); s.renderer.lost = true; s.show(ball()); s.renderer.lost = false; s.renderer.info.programs = []; s.built;
    assert.deepEqual(s.frame([ball()]), shaded('own')); assert.deepEqual(said, []); s.preview.dispose();
    // Its own programs not wanted (Settings): the general one, built as it is first drawn with.
    const general = display({ card: software, compiled: () => false }); assert.deepEqual(general.frame([ball()]), shaded('general')); rests(general, 'the general one'); general.preview.dispose();
    // And told to go as with a card, for tests: nothing in the frame, all of it after.
    const as = display({ card: software, between: true }); assert.deepEqual(as.show(ball()), ['general']); assert.deepEqual(as.built, []); as.pass(); assert.deepEqual(ofOwn(as.built), ['own']); assert.deepEqual(as.show(ball()), ['own']); as.preview.dispose();
    const other = display({ card: 'ANGLE (AMD, AMD Radeon Graphics (radeonsi, strix_halo, ACO), OpenGL 4.6)', between: false }); assert.deepEqual(other.frame([ball()]), shaded('own')); assert.deepEqual(other.built, shaded('own')); rests(other); other.preview.dispose();
  } finally { console.warn = warn; }
});

// A form's picture stays as it is when its own programs take over from the general ones: so each of them sends its rays as far
// and as finely as the general one does. (Wrong versions seen to fail here: the longer march only where a Field flows, which
// every bent form's general program has lines for: the far edge of a slab bent by a Lattice, seen along its top, went soft;
// four times the steps toward a light only there: the slab's far shadows changed; and the occlusion's rays held to the
// form's longest step only there.)
test('a group\'s own programs send their rays as far, and as finely, as the general ones', () => {
  // What says so in each picture's text. (room: where a Field flows, no more than that Field allows; elsewhere, and in the own
  // program of a form without one, the form's longest step.)
  const march = [/const int MARCH_MOST = \d+, THROUGH_MOST = \d+/], says = { '': march, DEPTH_PASS: march, SETUP_PASS: march, TRACE_PASS: [/d = min\(d, max\(\w+, epsilon\)\)/],
    SHADOW_PASS: [/(?<=void traceShadow\(\)[^]*)for \(int i = 0; i < \d+; i\+\+\)/, /if \(\+\+steps >= most[^)]*\)/] };
  // (An unbent form's own colour, depth and picks march in a loop of another kind, and its occlusion's rays take any step.)
  for (const [name, pictures] of Object.entries({ 'a ball': ['SETUP_PASS', 'SHADOW_PASS'], 'a ball bent by a lattice': Object.keys(says) })) {
    const s = display(), form = kinds[name], bends = name === 'a ball' ? '' : ' bent'; s.frame([form()]); s.pass(); s.frame([form()]); s.pass();
    for (const picture of pictures) {
      const [own, general] = ['own', 'general'].map(whose => {
        const material = s.compiled.find(each => programName(each) === `${whose}${bends} ${picture}`.trim()), text = asCompiled(material.fragmentShader, material.defines);
        return says[picture].map(line => { const [found] = line.exec(text) ?? []; assert.ok(found, `${name}, ${whose} ${picture}: no ${line}`); return found.replace('stepCap', 'room'); }).join('; ');
      });
      assert.equal(own, general, `${name}, ${picture || 'its colour'}`);
    }
    s.preview.dispose();
  }
});

// (Wrong version seen to fail here: only what is built between frames counts as built, so that what a render or a click had
// to build in its frame is built again.)
test('a program that a frame has drawn with counts as built', () => {
  const s = display();
  s.show(ball()); assert.equal(s.preview.ready('depth'), false);
  s.renderer.setRenderTarget(new THREE.WebGLRenderTarget(1, 1)); s.preview.drawDepth(s.renderer, new THREE.PerspectiveCamera());
  assert.equal(s.preview.ready('depth'), true); assert.equal(s.preview.ready('occlusion'), false, 'that one alone');
  s.preview.dispose();
});

// A render's data (where each pixel's ray meets the form, and how far it runs inside) come of a program that nothing else
// asks for: the render waits for it. One that does not link there cost the page its display for the session, as three.js
// says so the first time it is drawn with (main.ts, standDown). (Wrong versions seen to fail here: a form's own drawn with
// unasked; the render left to the general one where the form's own has not been built.)
test('a render has a form\'s own data program built as it asks for it, and draws by the general one where that does not link', () => {
  const warn = console.warn, said = []; console.warn = line => said.push(line.split('\n')[0]);
  try {
    for (const links of [true, false]) {
      const s = display(), into = new THREE.WebGLRenderTarget(1, 1); s.renderer.links = material => links || programName(material) !== 'own DATA_PASS';
      s.show(); s.pass(); s.frame([ball()]); s.pass(); s.frame([ball()]); s.pass(); s.built; s.into.length = 0;
      const data = () => { s.renderer.setRenderTarget(into); s.preview.drawData(s.renderer, new THREE.PerspectiveCamera(), 3); assert.equal(s.renderer.getRenderTarget(), into); s.renderer.setRenderTarget(null);
        return s.into.splice(0).map(([name, target]) => { assert.equal(target, into); return name; }); };
      assert.deepEqual([data(), data()], [[links ? 'own DATA_PASS' : 'general DATA_PASS'], [links ? 'own DATA_PASS' : 'general DATA_PASS']]); assert.deepEqual(s.built, ['own DATA_PASS'], 'asked for once');
      assert.deepEqual(said.splice(0), links ? [] : ['A group\'s own program for a render\'s data did not link here; the general one draws it.']);
      assert.deepEqual(s.frame([ball()]), ['own', 'own DEPTH_PASS', 'own SETUP_PASS', 'own TRACE_PASS', 'own SHADOW_PASS'], 'and its other pictures are its own as before'); s.preview.dispose();
    }
  } finally { console.warn = warn; }
});
