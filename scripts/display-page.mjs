// The display as the page runs it, without a browser or a graphics card: the real three.js renderer on a stand-in for a
// WebGL 2 context, the page's own modules (sdf-raymarch.ts, ambient-occlusion.ts, motion-quality.ts), and a frame loop that
// does with them what main.ts's does (display-frames.test.mjs holds the two together), all on one clock that building a
// program moves on. For what no stand-in renderer can tell: which programs three.js makes for which target and what it lets
// go of, what a frame has to build, a card that is reset, and what the page learns from how long its frames take.
import { readFileSync } from 'node:fs';
import { asCompiled, displayKinds, texturesRead } from './display-sources.mjs';
import { load } from './load-typescript.mjs';

// WebGL's constants, as TypeScript lists them.
const GL = {};
for (const [, name, value] of readFileSync(new URL('../node_modules/typescript/lib/lib.dom.d.ts', import.meta.url), 'utf8').matchAll(/^ {4}readonly ([A-Z][A-Z0-9_]+): (0x[0-9A-Fa-f]+|\d+);/gm)) GL[name] ??= Number(value);
const COMPLETION_STATUS = 0x91B1, PICTURES = ['DEPTH_PASS', 'SETUP_PASS', 'TRACE_PASS', 'SHADOW_PASS', 'PICK_PASS', 'DATA_PASS', 'MATRIX_HELD', 'SOFT_TINT'];

/** One of the display's programs by its text, named as display-sources.mjs programName does; what solves a bend, 'bend'; any other, 'other'. */
function nameOf(text) {
  const has = name => new RegExp(`^#define ${name}\\b`, 'm').test(text);
  if (!has('ESPER_SDF_DISPLAY')) return 'other';
  if (!/\bvWorld\b/.test(text)) return 'bend';
  return [has('ESPER_SDF_COMPILED') ? 'own' : 'general', ...(has('WARPED') ? ['bent'] : []), ...(has('ESPER_LARGE') ? ['large'] : []), ...PICTURES.filter(has)].join(' ');
}

/** The textures a program of the display's reads, as WebGL lists its uniforms (each text looked through once: a page's display makes the same few again and again). */
function samplersOf(text) {
  if (!SAMPLERS.has(text)) SAMPLERS.set(text, texturesRead(asCompiled(text, {})).map(name => ({ name, size: 1, type: new RegExp(`\\bsampler3D\\s+${name}\\s*;`).test(text) ? GL.SAMPLER_3D : GL.SAMPLER_2D })));
  return SAMPLERS.get(text);
}
const SAMPLERS = new Map();

/**
 * A WebGL 2 context that draws nothing. `log` holds what the graphics driver was made to do, in order: each program
 * linked ('link', `linkMs` until it is done), each one's first draw into a kind of target ('first draw', `drawMs`), and
 * whoever asked after a program before the driver was done with it ('waited', which holds the page up until it is); each
 * with the `stage` it was done in. (The other passes' small programs, 'other', cost nothing.) The card works on behind the page, and is `free` again only then: until it is no frame
 * comes, and no mark set meanwhile is reached. `parallel`: it links beside all that, and says when it is done
 * (KHR_parallel_shader_compile; ANGLE has it over OpenGL, and not over Vulkan here, which links in line).
 * `links(name)`: whether a program links. `named`: what the browser says it draws with. `lose` and `restore`: the card is reset.
 * `samplers`: it says which textures each of the display's programs reads, so that three.js sends them as they are first drawn
 * from; else it says that none has a uniform, and nothing is sent. `error()`: what it answers when asked for an error. `limits`: those of its own, by name.
 */
export function standInCard({ clock, linkMs = 10, drawMs = 100, links = () => true, parallel = true, named = 'ANGLE (AMD, Radeon)', width = 640, height = 400, samplers = false, error = () => 0, limits: its = {} }) {
  const log = [], programs = new Set(), sources = new WeakMap(), listeners = {};
  let current = null, lost = false, era = 0, id = 0, free = 0;
  const work = ms => { free = Math.max(free, clock.now) + ms; };
  const made = (kind, more = {}) => ({ id: ++id, kind, era, ...more }), note = (what, program, more) => log.push({ what, name: program.name, stage: card.stage, at: clock.now, ...more });
  const limits = { VERSION: 'WebGL 2.0', SHADING_LANGUAGE_VERSION: 'WebGL GLSL ES 3.00', SCISSOR_BOX: new Int32Array([0, 0, width, height]), VIEWPORT: new Int32Array([0, 0, width, height]), MAX_TEXTURE_IMAGE_UNITS: 16, MAX_VERTEX_TEXTURE_IMAGE_UNITS: 16,
    MAX_COMBINED_TEXTURE_IMAGE_UNITS: 32, MAX_TEXTURE_SIZE: 8192, MAX_3D_TEXTURE_SIZE: 2048, MAX_CUBE_MAP_TEXTURE_SIZE: 8192, MAX_VERTEX_ATTRIBS: 16, MAX_VERTEX_UNIFORM_VECTORS: 1024, MAX_FRAGMENT_UNIFORM_VECTORS: 1024, MAX_VARYING_VECTORS: 30,
    MAX_SAMPLES: 4, SAMPLES: 4, MAX_UNIFORM_BUFFER_BINDINGS: 72, MAX_DRAW_BUFFERS: 8, MAX_COLOR_ATTACHMENTS: 8, IMPLEMENTATION_COLOR_READ_FORMAT: GL.RGBA, IMPLEMENTATION_COLOR_READ_TYPE: GL.UNSIGNED_BYTE, ...its };
  const NAMED = 0x9246, parameters = new Map([...Object.entries(limits).map(([name, value]) => [GL[name], value]), [GL.RENDERER, 'WebKit WebGL'], [NAMED, named]]);
  const draw = () => {
    if (lost || !current) return;
    const into = card.into();
    card.drew.add(current.name);
    if (current.drawnInto.has(into)) return;
    current.drawnInto.add(into); note('first draw', current, { into }); work(current.name === 'other' ? 0 : drawMs);
  };
  const calls = {
    drawingBufferWidth: width, drawingBufferHeight: height, drawingBufferColorSpace: 'srgb', unpackColorSpace: 'srgb', isContextLost: () => lost, getError: error,
    getContextAttributes: () => ({ alpha: true, antialias: true, depth: true, stencil: true, premultipliedAlpha: true, preserveDrawingBuffer: false, powerPreference: 'default', failIfMajorPerformanceCaveat: false }),
    getExtension: name => name === 'WEBGL_debug_renderer_info' ? { UNMASKED_RENDERER_WEBGL: NAMED } : !lost && /^(EXT_color_buffer_float|EXT_color_buffer_half_float|OES_texture_float_linear|EXT_float_blend)$/.test(name) ? {} : !lost && parallel && name === 'KHR_parallel_shader_compile' ? { COMPLETION_STATUS_KHR: COMPLETION_STATUS } : null,
    getSupportedExtensions: () => ['EXT_color_buffer_float', 'OES_texture_float_linear', ...parallel ? ['KHR_parallel_shader_compile'] : []], getParameter: name => parameters.get(name) ?? 0, getShaderPrecisionFormat: () => ({ precision: 23, rangeMin: 127, rangeMax: 127 }),
    createShader: type => made('shader', { type }), shaderSource: (shader, text) => { sources.set(shader, text); }, getShaderParameter: () => lost ? null : true, getShaderInfoLog: () => '',
    createProgram() { const program = made('program', { shaders: [], drawnInto: new Set(), name: '?', done: 0, links: true }); programs.add(program); return program; },
    attachShader(program, shader) { program.shaders.push(shader); }, useProgram(program) { current = program; }, deleteProgram(program) { programs.delete(program); }, getProgramInfoLog: program => program.links ? '' : 'no room',
    linkProgram(program) {
      if (lost) return;
      const text = sources.get(program.shaders[1]) ?? '';
      program.name = nameOf(text); program.links = links(program.name); note('link', program);
      program.reads = samplers && program.name !== 'other' ? samplersOf(text) : [];
      if (!parallel) work(program.name === 'other' ? 0 : linkMs);
      program.done = parallel ? clock.now + linkMs : free;
    },
    getProgramParameter(program, name) {
      if (lost || program.era !== era) return null;
      if (name === COMPLETION_STATUS) return clock.now >= program.done;
      if (name === GL.ACTIVE_UNIFORMS) return program.reads.length;
      if (name !== GL.LINK_STATUS) return 0;
      if (clock.now < program.done) { clock.now = program.done; note('waited', program); }
      return program.links;
    },
    getActiveUniform: (program, i) => program.reads[i], getUniformLocation: () => null, getAttribLocation: () => -1, getUniformBlockIndex: () => GL.INVALID_INDEX, checkFramebufferStatus: () => GL.FRAMEBUFFER_COMPLETE, clientWaitSync: () => GL.ALREADY_SIGNALED,
    ...Object.fromEntries(['Texture', 'Framebuffer', 'Renderbuffer', 'Buffer', 'VertexArray', 'Sampler', 'Query', 'TransformFeedback'].map(kind => [`create${kind}`, () => made(kind)])),
    fenceSync: () => lost ? null : made('sync', { at: Math.max(free, clock.now) }), getSyncParameter: sync => lost || sync.era !== era ? null : clock.now >= sync.at ? GL.SIGNALED : GL.UNSIGNALED, readPixels(x, y, w, h, format, type, out) { out?.fill?.(0); },
    ...Object.fromEntries(['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced', 'drawRangeElements'].map(name => [name, draw])),
  };
  // (Whatever else three.js calls does nothing.)
  const gl = new Proxy(calls, { get: (own, name) => name in own ? own[name] : typeof name !== 'string' ? undefined : GL[name] ?? (/^[A-Z0-9_]+$/.test(name) ? undefined : () => null), has: (own, name) => name in own || name in GL });
  const canvas = calls.canvas = { width, height, style: {}, clientWidth: width, clientHeight: height, getContext: () => gl, setAttribute() {}, getRootNode: () => ({}), ownerDocument: {},
    addEventListener(type, run) { (listeners[type] ??= new Set()).add(run); }, removeEventListener(type, run) { listeners[type]?.delete(run); } };
  const tell = type => { for (const run of [...listeners[type] ?? []]) run({ type, preventDefault() {}, statusMessage: '' }); };
  const card = { gl, canvas, log, programs, listeners, work, stage: '', into: () => 'canvas', drew: new Set(), get lost() { return lost; }, get free() { return free; },
    lose() { if (!lost) { lost = true; free = 0; programs.clear(); tell('webglcontextlost'); } }, restore() { if (lost) { lost = false; era++; tell('webglcontextrestored'); } } };
  return card;
}

/**
 * A page with nothing in its scene. What it shows and does is set on what comes back (`groups`, `moving`, `flat`: Matrix's
 * or Analysis's colours, `occlusion`, `shadows`, `hidden`: Mesh Master over the view, `held`: a hand or a tool on it) and
 * `change()` then asks for a frame; `run(ms)` lets time pass: its timers as they come due, and frames at the screen's
 * beat while one is asked for. `frameMs`: how long the graphics card takes over a frame (its state is handed to it).
 */
export async function openPage({ level = 0, occlusionMoving = false, frameMs = () => 0, bends = () => false, grids = () => 0, compiled = () => true, ...of } = {}) {
  const clock = { now: 1000 }, card = standInCard({ clock, ...of });
  globalThis.performance.now = () => clock.now;
  const kit = await displayKinds(new URL('..', import.meta.url)), { THREE, raymarch } = kit;
  const { createAmbientOcclusion } = await load('ambient-occlusion'), { createMotionQuality } = await load('motion-quality'), { QUIET_MS } = await load('program-queue');
  const renderer = new THREE.WebGLRenderer({ canvas: card.canvas, context: card.gl, antialias: true, stencil: true });
  renderer.setPixelRatio(1); renderer.setSize(640, 400, false);
  card.into = () => { const target = renderer.getRenderTarget(); return !target || target.isXRRenderTarget ? 'canvas' : [target.textures.length, target.texture.type, target.texture.format, target.samples].join(' '); };
  const due = [], later = (run, ms) => { const entry = { run, at: clock.now + ms }; due.push(entry); return () => { const at = due.indexOf(entry); if (at >= 0) due.splice(at, 1); }; };
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(40, 1.6, .1, 100); camera.position.set(0, 0, 6); camera.updateMatrixWorld();
  let dirty = false, changed = false, occluded = false, lastMoved = -Infinity, slower = 1, settle = null, beat = 0;
  const ask = () => { if (!dirty) beat = Math.max(beat, clock.now); dirty = true; }, invalidate = () => { ask(); changed = true; };
  const preview = raymarch.createRaymarchPreview(scene, renderer, { compiled, bends, grids, later, now: () => clock.now, onCompiled: invalidate, held: () => page.held, quiet: () => !page.held && !page.moving && clock.now - lastMoved > QUIET_MS });
  const cones = [{ direction: new THREE.Vector3(0, 1, .2).normalize(), radius: .07, light: 0, part: 1, samples: null }], light = () => page.shadows ? { cones, strength: .5, floor: true, floorY: -1, shares: null, sharesVersion: 0 } : null;
  const ambientOcclusion = createAmbientOcclusion(renderer, scene, camera, [], { refine: ask, motionMode: () => 'auto', worldSpace: (...how) => preview.setOcclusion(...how), shadow: () => preview.shown ? light() : null,
    depthExtra: { draw: (r, c) => preview.drawDepth(r, c), key: out => preview.depthKey(out), shadowKey: out => preview.shadowKey(out), occlude: (r, c, stage, o) => preview.drawOcclusion(r, c, stage, o), shadow: (r, c, o) => preview.drawShadow(r, c, o),
      ready: what => preview.ready(what), timed: () => preview.timed, slower: () => preview.slower } });
  ambientOcclusion.resize(640, 400);
  const motion = createMotionQuality({ mode: () => 'auto', level, aoWhileMoving: () => occlusionMoving });
  const analysis = { mode: 1, direction: new THREE.Vector3(0, 0, 1), threshold: .1 }, turn = new THREE.Vector3(0, 1, 0);
  function frame() {
    const { moving, flat } = page, unchanged = !changed, began = clock.now;
    page.late = Math.max(page.late, began - beat);
    dirty = changed = false; settle?.(); settle = null;
    if (moving) { lastMoved = clock.now; camera.position.applyAxisAngle(turn, .02); camera.lookAt(0, 0, 0); camera.updateMatrixWorld(); }
    const { scale, ao, settleIn } = motion.frame(clock.now, moving, 0, !ambientOcclusion.probation() && !flat, slower), still = !moving && settleIn === undefined;
    if (settleIn !== undefined) settle = later(invalidate, settleIn);
    ambientOcclusion.setEnabled(page.occlusion);
    card.stage = 'frame'; card.drew.clear();
    if (page.hidden) preview.hide();
    else preview.show(page.groups, 1e-3, 1.5, camera.position, flat ? analysis : null, ambientOcclusion.straight(scale, flat, () => !!light()));
    if (flat) ambientOcclusion.renderFlat(camera, scale); else ambientOcclusion.render(camera, scale, ao, still, unchanged && occluded && !moving, true, moving);
    card.stage = ''; occluded = !flat;
    slower = preview.slower; page.frames++;
    page.last = { scale, moving, own: preview.boxes.length ? preview.compiled : 0, of: preview.boxes.length, mode: ambientOcclusion.mode, done: ambientOcclusion.refined.done && preview.settled, drew: [...card.drew].filter(name => name !== 'other'), slower };
    // (The card's own time for it: the next comes no sooner, while the page's timers run, and no mark is reached before.)
    card.work(frameMs(page.last)); beat = Math.max(began + 1000 / 60, clock.now, card.free);
    if (moving) ask();
  }
  const page = { THREE, kinds: kit.kinds, drawn: kit.drawn, converted: kit.converted, sdf: kit.sdf, renderer, scene, camera, preview, ambientOcclusion, motion, card, clock,
    groups: [], moving: false, flat: false, occlusion: true, shadows: true, hidden: false, held: false, frames: 0, last: null,
    /** How long a frame that was asked for has waited at most for the card to be done with something else (ms). */
    late: 0,
    change(what = {}) { Object.assign(page, what); invalidate(); return page; },
    run(ms) {
      const until = clock.now + ms;
      for (;;) {
        const next = due.reduce((first, entry) => !first || entry.at < first.at ? entry : first, null), at = dirty ? Math.max(beat, clock.now, card.free) : Infinity;
        if (Math.min(at, next?.at ?? Infinity) > until) break;
        if (at <= (next?.at ?? Infinity)) { clock.now = at; frame(); continue; }
        due.splice(due.indexOf(next), 1); clock.now = Math.max(clock.now, next.at);
        card.stage = 'between frames'; next.run(); card.stage = '';
      }
      clock.now = Math.max(clock.now, until);
      return page;
    },
    /** How many timers run, and whether a frame is asked for. */
    get waiting() { return due.length; }, get dirty() { return dirty; },
    /** What frames have had to build of the display's programs since this was last asked: 'link own', 'first draw general'… */
    get builtInFrames() { return card.log.splice(0).filter(({ stage, name }) => stage === 'frame' && name !== 'other').map(({ what, name }) => `${what} ${name}`); },
    dispose() { settle?.(); preview.dispose(); ambientOcclusion.setEnabled(false); } };
  card.canvas.addEventListener('webglcontextrestored', invalidate);
  return page;
}
