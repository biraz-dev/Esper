import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { OcclusionPass, RADIUS_MULTIPLIER, TracedHistory, createMovingTrace, createTracedRays, createTracedResolution, sameKey, sceneKey, timedStage, type DepthExtra, type ShadowSettings } from './occlusion-pass';
import { SCENE_SAMPLES, sceneTarget } from './display-targets';

type Camera = THREE.PerspectiveCamera | THREE.OrthographicCamera;
type Chain = { composer: EffectComposer; beauty: RenderPass; ao: OcclusionPass; scale: number };

/** How long occlusion takes to ease in after frames without it (the view settling, AO switched on). */
const FADE_MS = 100;
// Ray-traced while the view moves: a quarter of a still view's resolution
// each way (a sixteenth of its rays and of the depth they need), whatever
// the moving frame's own; the composite brings it up along depth edges.
const MOVING_TRACED = 0.25;

// Rendering only: objects, selection, and transform tools keep their existing ownership.
export function createAmbientOcclusion(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: Camera,
  objects: THREE.Mesh[],
  options: {
    /** Asks for another frame while a still view's occlusion refines. */
    refine?: () => void;
    /** Surfaces drawn into the occlusion's depth besides the meshes (the GPU display's shapes). */
    depthExtra?: DepthExtra;
    /** For frames whose every surface is the GPU display's: the occlusion it
     * reads from its distance field as it draws the colour (`strength` 0 is
     * none), in place of the screen-space passes; `radius` in world units. */
    worldSpace?: (strength: number, radius: number, power: number) => void;
    /** The setting for resolution while moving, which also sets the traced occlusion's (createTracedResolution). */
    motionMode?: () => 'auto' | 'full' | 'smooth';
    /** Cast shadows for this frame (drawn by depthExtra.shadow), or none: read each frame, as the light may turn with the view.
     * `always`: whether or not shadows are on (a render's shadow pass). */
    shadow?: (always?: boolean) => ShadowSettings | null;
  } = {},
) {
  // (Spread: how far the shading in creases reaches, in millimetres.)
  let enabled = true, strength = 0.5, spread = 7.5, bounce = 0, width = 1, height = 1, output: OcclusionPass['output'] = 'combined';
  // (A refining shadow frame's resolution, where asked for: otherwise the pass's own.)
  let shadowRefineScale: number | null = null;
  // The ray-traced occlusion last drawn, by either chain: the next traced
  // frame, still or moving, carries it into its view (occlusion-pass.ts).
  const tracedHistory = new TracedHistory();

  // A scene pass, then ambient occlusion with the display conversion (see
  // occlusion-pass.ts). `samples` is the multisampling of the scene target.
  function chain(samples: number): Chain {
    // Selection outlines use stencil, including when rendering into the composer.
    const target = sceneTarget(samples);
    const composer = new EffectComposer(renderer, target);
    const beauty = new RenderPass(scene, camera);
    const ao = new OcclusionPass(scene, camera, objects);
    ao.strength = strength; ao.radius = spread; ao.bounce = bounce; ao.output = output;
    if (shadowRefineScale !== null) ao.shadowRefineScale = shadowRefineScale;
    ao.onRefine = options.refine; ao.depthExtra = options.depthExtra; ao.tracedHistory = tracedHistory;
    composer.addPass(beauty);
    composer.addPass(ao);
    // (Stats → GPU work by pass: the scene's own image, when it is the stage timed.)
    const renderBeauty = beauty.render.bind(beauty);
    beauty.render = (...args) => timedStage(timing, 'scene', () => renderBeauty(...args));
    // The occlusion is the last pass and draws to the screen: no swap, so the
    // scene's image stays in the read buffer for a frame that reuses it.
    ao.needsSwap = false;
    // Only model surfaces contribute depth. Hide grid, manipulators, and
    // selection decorations during the occlusion pass, after the beauty pass.
    const renderAO = ao.render.bind(ao);
    ao.render = (...args) => {
      const hidden: THREE.Object3D[] = [];
      const hide = (object: THREE.Object3D) => {
        if (object.visible) { hidden.push(object); object.visible = false; }
      };
      for (const child of scene.children) {
        if (!objects.includes(child as THREE.Mesh) || child.userData.kind === 'null') hide(child);
      }
      for (const object of objects) for (const child of object.children) hide(child);
      try { renderAO(...args); }
      finally { for (const object of hidden) object.visible = true; }
    };
    return { composer, beauty, ao, scale: 1 };
  }
  function size(target: Chain) {
    const ratio = renderer.getPixelRatio() * target.scale;
    // The occlusion's resolution follows the frame's pixel density (occlusion-pass.ts).
    target.ao.pixelRatio = ratio;
    target.composer.setPixelRatio(ratio);
    target.composer.setSize(width, height);
  }
  function aim(target: Chain, currentCamera: Camera) {
    target.beauty.camera = target.ao.camera = currentCamera;
  }

  // The stage this frame times on the graphics card (OcclusionPass.timing), if any.
  let timing: OcclusionPass['timing'] = null;
  // Of the last still frames that refined a traced occlusion, which drew the
  // scene's image again rather than reuse it (Stats).
  const redrawn: boolean[] = [];
  const full = chain(SCENE_SAMPLES[0]);
  // Whether the full chain's read buffer holds the last frame's scene image:
  // only then can a frame that changed nothing but the occlusion reuse it.
  let fullScene = false, reusedLast = false;
  // The occlusion read from the distance field as that image's colour was
  // drawn (the GPU display's, while moving): another frame reuses the image
  // only if it would read the same. (The first frame at rest after moving
  // draws it again, without: its occlusion is ray-traced over it.)
  let sceneStrength = 0, sceneRadius = 0, scenePower = 0;
  // The traced occlusion's resolution, for the next frame.
  const resolution = createTracedResolution();
  let tracedScale = 1;
  // Rays a traced pixel adds in a still frame, for the next (createTracedRays).
  const raysAFrame = createTracedRays();
  let tracedRays = 1;
  // The scene (not the view) at the last frame: while it stays the same, a
  // moving view's occlusion is ray-traced too, carried from frame to frame;
  // while it changes (a shape dragged), it is read from the distance field.
  let lastScene: number[] | null = null;
  const sceneNow: number[] = [];
  // Moving views trace where they keep up (createMovingTrace): `probing`,
  // whether the last frame traced while moving on probation; the resolution
  // while moving, as the last moving frame had it.
  const movingTrace = createMovingTrace();
  let probing = false, movingScale = 1;
  // How the last frame's occlusion was made, and whether it was still.
  let mode: 'traced' | 'field' | 'screen' | 'none' = 'none', stillLast = true;
  // What the last frame drew the scene into: a chain's target, or the canvas itself (null).
  let drawnInto: Chain | null = null;
  // Whether the last frame went without an occlusion or shadows that the surfaces drawn besides the meshes could not
  // draw yet (DepthExtra ready): it is not done, and another comes.
  let lacking = false;
  const ready = (what: 'depth' | 'occlusion' | 'shadow') => {
    if (options.depthExtra?.ready?.(what) !== false) return true;
    lacking = true;
    return false;
  };
  // How many times as long as it should the last frame can have taken (DepthExtra slower).
  let slower = 1;
  const canvasSize = new THREE.Vector2();
  const measure = (traced: boolean) => {
    slower = options.depthExtra?.slower?.() ?? 1;
    // (Nothing is learned from frames that programs were built between: they came late for that.)
    if (options.depthExtra?.timed?.() === false) traced = false;
    const now = performance.now(), rays = traced ? full.ao.lastRays : 0;
    // (Frames of several rays a pixel are not judged for the resolution:
    // they come as fast as the display's, or the rays are halved.)
    // (Nor frames that also cast a still view's shadows, its refining ones
    // among them: their time is not the occlusion's.)
    const shadowed = traced && full.ao.lastShadowCast;
    tracedScale = resolution.frame(options.motionMode?.() ?? 'full', now, traced && rays <= 1 && !shadowed, traced ? full.ao.refined : 0);
    tracedRays = raysAFrame.frame(now, rays > 0 && full.ao.quality === 'still' && !shadowed);
  };
  // (The graphics card's context lost: every buffer comes back empty, so nothing drawn into one is reused.)
  // (And again once it is restored: a frame asked for while it was lost drew nothing, yet marked them drawn.)
  const emptied = () => { fullScene = false; for (const target of chains()) target.ao.reset(); };
  renderer.domElement?.addEventListener?.('webglcontextlost', emptied);
  renderer.domElement?.addEventListener?.('webglcontextrestored', emptied);
  // Frames drawn while the view moves at a lower resolution (see
  // motion-quality.ts): made on first use and kept, so starting or ending a
  // gesture never reallocates targets. Lighter multisampling.
  let reduced: Chain | null = null;
  function reducedChain(scale: number) {
    if (!reduced) { reduced = chain(SCENE_SAMPLES[1]); reduced.scale = scale; size(reduced); }
    else if (reduced.scale !== scale) { reduced.scale = scale; size(reduced); }
    return reduced;
  }
  const chains = () => [full, reduced].filter((target): target is Chain => !!target);
  /** Whether a frame at this resolution goes straight to the canvas, with nothing after it: one of `flat` colours
   * (renderFlat), or of a view with neither an occlusion nor cast shadows (render). Any other is drawn into a target
   * first, and three.js makes other programs for the one than for the other. */
  const straight = (scale: number, flat: boolean, casting: () => boolean) => scale >= 1 && (flat || !enabled && !casting());
  // Occlusion eases in after frames without it rather than appearing at
  // once, asking for the frames that takes (one or two on a slow card).
  let hidden = false, since = 0;
  function easeIn(occluded: boolean) {
    if (!occluded) { hidden = true; return 0; }
    const now = performance.now();
    // The first frame already shows a frame's worth.
    if (hidden) { hidden = false; since = now - 16; }
    const t = Math.min(1, (now - since) / FADE_MS);
    if (t < 1) options.refine?.();
    return t * t * (3 - 2 * t);
  }

  return {
    /** Compile `object`'s shaders ahead of its first draw, for the way frames
     * are drawn now (into the AO composer's target, or straight to the
     * screen), so showing it later does not stall on compilation. */
    async precompile(object: THREE.Object3D, currentCamera: Camera) {
      const previous = renderer.getRenderTarget();
      // Program variants depend on the target: any offscreen one stands for the composer's.
      renderer.setRenderTarget(enabled ? full.composer.readBuffer : null);
      let materials: Set<THREE.Material>, ready: Promise<unknown>;
      try { materials = renderer.compile(object, currentCamera, scene); ready = renderer.compileAsync(object, currentCamera, scene); }
      finally { renderer.setRenderTarget(previous); }
      // Wait while the GPU compiles in the background, where it can, then
      // read each program's uniforms now: that waits for the link, which
      // otherwise happens at the first draw, in the middle of a gesture.
      await ready;
      for (const material of materials) {
        const program = (renderer.properties.get(material) as { currentProgram?: { getUniforms(): unknown } }).currentProgram;
        program?.getUniforms();
      }
    },
    setEnabled(value: boolean) { enabled = value; },
    setStrength(value: number) {
      strength = value;
      for (const target of chains()) target.ao.strength = value;
    },
    setSpread(value: number) {
      spread = value;
      for (const target of chains()) target.ao.radius = value;
    },
    /** How much light bounces once off the surfaces about a crease, in their colour (0 to 1). */
    setBounce(value: number) {
      bounce = value;
      for (const target of chains()) target.ao.bounce = value;
    },
    /** 'occlusion' shows the occlusion alone (a look at what it adds). */
    setOutput(value: OcclusionPass['output']) {
      output = value;
      for (const target of chains()) target.ao.output = value;
    },
    resize(nextWidth: number, nextHeight: number) {
      width = nextWidth; height = nextHeight; fullScene = false;
      for (const target of chains()) size(target);
    },
    /** Make the reduced chain for `scale` and draw one hidden frame with it,
     * so its shaders are ready before the view first moves. */
    warmReduced(currentCamera: Camera, scale: number) {
      // Every occlusion program (still and moving) compiles here too.
      full.ao.warm(renderer);
      if (!(scale < 1)) return;
      const target = reducedChain(scale);
      aim(target, currentCamera);
      // Draw the occlusion too, for anyone who keeps it while moving.
      target.ao.occlusion = enabled; target.ao.quality = 'moving';
      target.composer.renderToScreen = false;
      try { target.composer.render(); } finally { target.composer.renderToScreen = true; }
    },
    /** Draw a frame; `scale` below 1 draws it at that fraction of the resolution, stretched to the canvas.
     * `ao` false leaves ambient occlusion out of this frame (while moving), in
     * the same pipeline, so colors match the frames with it. `still` frames
     * refine their occlusion over the next frames; moving ones draw a lighter one.
     * `unchanged`: nothing but this occlusion's refinement changed since the
     * last frame, so a full frame reuses the scene image it drew then (on an
     * integrated GPU, the 💀 display's shapes cost a frame each to draw, and
     * a still view refines over REFINE_FRAMES of them). `moving`: the view
     * moves (a camera change or a gesture, as motion-quality.ts measures
     * frames), rather than settling after it. */
    render(currentCamera: Camera, scale = 1, ao = true, still = true, unchanged = false, worldSpace = false, moving = !still) {
      reusedLast = false; lacking = false;
      // (Screen space's occlusion starts from every surface's depth: without it, none.)
      if (enabled && ao && !worldSpace && !ready('depth')) ao = false;
      const fade = easeIn(enabled && ao);
      // With every surface the GPU display's, the occlusion is ray-traced
      // through the shapes themselves (OcclusionPass rayTraced): a still
      // view's refining while it rests, and a moving one's carried from
      // frame to frame while only the view changes (as the shapes' points
      // keep their occlusion). While the shapes change, or their rays have no
      // program yet, it is read from their distance field as the colour is
      // drawn, with no screen-space passes.
      const surfaces = [spread];
      options.depthExtra?.key(surfaces);
      sceneKey(currentCamera, objects, surfaces, sceneNow, false);
      const steady = sameKey(lastScene, sceneNow);
      lastScene = sceneNow.slice();
      const traced = worldSpace && (still ? scale >= 1 : ao && steady && movingTrace.allowed(scale)) && (!enabled || !ao || ready('occlusion'));
      const tracedMoving = traced && !still && enabled;
      if (!still) movingScale = scale;
      probing = tracedMoving && movingTrace.probing(scale);
      movingTrace.frame(performance.now(), tracedMoving && moving, scale, slower);
      mode = !enabled || !ao ? 'none' : traced ? 'traced' : worldSpace ? 'field' : 'screen'; stillLast = still;
      const fieldStrength = worldSpace && !traced && enabled && ao ? strength * fade : 0, fieldRadius = spread * RADIUS_MULTIPLIER, fieldPower = full.ao.power;
      options.worldSpace?.(fieldStrength, fieldRadius, fieldPower);
      // Cast shadows are drawn whether or not the occlusion is (the same chain composites them, also while their program
      // has yet to be built: a frame that went straight to the canvas for that alone would need other programs again).
      let shadow = options.shadow?.() ?? null;
      const casting = !!shadow;
      if (shadow && shadow.strength > 0 && !ready('shadow')) shadow = null;
      if (scale < 1) {
        fullScene = false;
        const target = reducedChain(scale);
        aim(target, currentCamera);
        target.ao.occlusion = enabled && ao && (!worldSpace || traced); target.ao.quality = 'moving';
        target.ao.rayTraced = traced; target.ao.tracedScale = tracedScale * Math.min(1, MOVING_TRACED / scale);
        target.ao.fade = fade; target.ao.shadow = shadow; target.ao.timing = timing;
        try { target.composer.render(); } finally { target.ao.timing = null; }
        drawnInto = target;
        measure(false);
        return;
      }
      // (To the screen, whatever was drawn into last.)
      if (straight(scale, false, () => casting)) { fullScene = false; renderer.setRenderTarget(null); renderer.render(scene, currentCamera); drawnInto = null; measure(false); return; }
      aim(full, currentCamera);
      full.ao.occlusion = enabled && ao && (!worldSpace || traced); full.ao.quality = still ? 'still' : 'moving';
      full.ao.rayTraced = traced; full.ao.tracedScale = still ? tracedScale : tracedScale * MOVING_TRACED;
      full.ao.tracedRays = tracedRays;
      full.ao.fade = fade; full.ao.shadow = shadow;
      reusedLast = unchanged && fullScene && fieldStrength === sceneStrength && fieldRadius === sceneRadius && fieldPower === scenePower;
      // (A still view whose traced occlusion is refining could have reused it.)
      if (still && traced && full.ao.occlusion && full.ao.refined > 0 && !full.ao.settled) {
        redrawn.push(!reusedLast);
        if (redrawn.length > 60) redrawn.shift();
      }
      full.beauty.enabled = !reusedLast; full.ao.timing = timing;
      try { full.composer.render(); } finally { full.beauty.enabled = true; full.ao.timing = null; }
      fullScene = true; sceneStrength = fieldStrength; sceneRadius = fieldRadius; scenePower = fieldPower;
      drawnInto = full;
      measure(traced && full.ao.occlusion);
    },
    /** A frame of flat colours (Matrix's pieces, Analysis's zones): no occlusion and no shadows over them, and
     * neither paid for; at the frame's own resolution all the same. `scale` below 1 (while moving) draws it as
     * any moving frame without occlusion is drawn: the scene into the reduced chain's target at that fraction
     * of the resolution (two samples), then the display conversion alone, stretched to the canvas. At full
     * resolution it goes straight to the canvas, smoothed by the canvas's own samples: one draw of the scene
     * and no pass after it, so a still frame costs what the scene costs, and there is nothing to refine. */
    renderFlat(currentCamera: Camera, scale = 1) {
      reusedLast = false; fullScene = false; mode = 'none'; probing = false; lacking = false;
      if (!straight(scale, true, () => false)) {
        const target = reducedChain(scale);
        aim(target, currentCamera);
        target.ao.occlusion = false; target.ao.quality = 'moving'; target.ao.rayTraced = false; target.ao.shadow = null; target.ao.timing = timing;
        try { target.composer.render(); } finally { target.ao.timing = null; }
        drawnInto = target;
      } else { renderer.setRenderTarget(null); renderer.render(scene, currentCamera); drawnInto = null; }
      measure(false);
    },
    /** A still frame of a render (render-mode.ts), to the screen (`target`
     * null), refining its occlusion, or as one of its samples into `target`:
     * its colour as light, the still occlusion held as it is once done, its
     * depth and shadows drawn for this view (a fraction of a pixel aside).
     * `look`: the display's frame ('combined'), its occlusion or its shadows
     * alone at full strength, or neither ('plain', a greyball's). The
     * occlusion is drawn for its own look even while switched off. */
    renderStill(currentCamera: Camera, look: 'combined' | 'occlusion' | 'shadow' | 'plain', worldSpace: boolean, target: THREE.WebGLRenderTarget | null, sample = 0, samples = 1) {
      reusedLast = false; fullScene = false; lacking = false;
      aim(full, currentCamera);
      const ao = full.ao, kept = { strength: ao.strength, output: ao.output };
      const occluding = (enabled || look === 'occlusion') && (look === 'combined' || look === 'occlusion');
      const shadow = look === 'combined' || look === 'shadow' ? options.shadow?.(look === 'shadow') ?? null : null;
      // (Traced at rest: no occlusion read from the distance field as the colour is drawn.)
      options.worldSpace?.(0, spread * RADIUS_MULTIPLIER, ao.power);
      ao.occlusion = occluding; ao.quality = 'still'; ao.rayTraced = worldSpace; ao.tracedScale = tracedScale; ao.fade = 1;
      ao.shadow = shadow && look === 'shadow' ? { ...shadow, strength: 1 } : shadow;
      ao.output = look === 'occlusion' ? 'occlusion' : look === 'shadow' ? 'shadow' : 'combined';
      if (look === 'occlusion') ao.strength = 1;
      ao.hold = !!target; ao.holdSample = sample; ao.holdSamples = samples; ao.linear = !!target && (look === 'combined' || look === 'plain');
      try {
        if (target) {
          const read = full.composer.readBuffer;
          full.beauty.render(renderer, full.composer.writeBuffer, read, 0, false);
          ao.renderToScreen = false;
          ao.render(renderer, target, read);
        } else full.composer.render();
      } finally { ao.strength = kept.strength; ao.output = kept.output; ao.hold = false; ao.linear = false; ao.renderToScreen = true; }
      drawnInto = full;
      mode = !occluding ? 'none' : worldSpace ? 'traced' : 'screen'; stillLast = true;
    },
    straight,
    /** What the occlusion is set to (a render starts over when it changes). */
    get settings(): [boolean, number, number, number] { return [enabled, strength, spread, bounce]; },
    /** The size in pixels of what the last frame drew the scene into: the canvas, or a chain's target (smaller
     * than the canvas while moving at a lower resolution). For tests. */
    get drawn() {
      if (drawnInto) return { width: Math.floor(drawnInto.composer.readBuffer.width), height: Math.floor(drawnInto.composer.readBuffer.height) };
      renderer.getDrawingBufferSize(canvasSize);
      return { width: canvasSize.x, height: canvasSize.y };
    },
    /** Whether the last frame reused the scene image (for tests). */
    get reused() { return reusedLast; },
    /** Times `stage` of the frames drawn next on the graphics card, under
     * `label`, by `timer` (Stats → GPU work by pass); null, none. */
    time(next: OcclusionPass['timing']) { timing = next; },
    /** Of the last still frames that refined a traced occlusion (up to 60),
     * how many drew the scene's image again rather than reuse it. */
    get sceneRedrawn() { return { redrawn: redrawn.filter(Boolean).length, of: redrawn.length }; },
    /** How far the resting view's shadows of a room's lights have been refined (OcclusionPass.shadowRefinement). */
    get shadowRefinement() { return full.ao.shadowRefinement; },
    /** A refining shadow frame's resolution each way against the view's (OcclusionPass.shadowRefineScale; 1: the view's own). */
    setShadowRefineScale(value: number) { shadowRefineScale = value; for (const target of chains()) target.ao.shadowRefineScale = value; },
    /** How the last frame's occlusion was made: ray-traced, read from the
     * distance field, screen space, or none. */
    get mode() { return mode; },
    /** Whether the last frame was a still view's. */
    get still() { return stillLast; },
    /** Whether moving views at the resolution while moving trace their
     * occlusion (unless their traced frames came too slowly there). */
    get tracesMoving() { return movingTrace.allowed(movingScale); },
    /** Whether the frame drawn since the last call traced its occlusion while
     * moving on probation (createMovingTrace), and so is not one for Auto's
     * resolution while moving to judge by. */
    probation() { const was = probing; probing = false; return was; },
    /** The traced occlusion's resolution against a still view's (1, or 0.5 where it is slow). */
    get tracedScale() { return tracedScale; },
    /** Rays a traced pixel adds in a still frame. */
    get tracedRays() { return tracedRays; },
    /** How many frames a still view's occlusion adds up so far, and whether it is done (for tests): not while the last
     * frame went without what is on its way. */
    get refined() { return { frames: full.ao.refined, done: full.ao.settled && !lacking }; },
    /** Whether the last frame went without its soft shade or its shadows, their program being on its way. */
    get lacking() { return lacking; },
  };
}
