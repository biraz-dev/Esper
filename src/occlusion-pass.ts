import * as THREE from 'three';
import { Pass } from 'three/addons/postprocessing/Pass.js';
import { depthTarget, occlusionBuffer, shadowTarget } from './display-targets';

// Ambient occlusion drawn after the scene, in four steps:
//
// 1. depth: the model surfaces' view depth, at the frame's resolution, in a
//    32-bit float target (the depth buffer itself is too coarse with the view's
//    near and far planes for small creases).
// 2. occlusion: for each pixel, the horizons in a few screen directions
//    (slices) are searched outward from it, and the visible arc between them,
//    cosine-weighted, is its visibility (GTAO). Steps crowd toward the pixel,
//    so small creases count most; samples fade out over the radius. Normals
//    come from the depths around the pixel, so they follow the geometry.
// 3. denoise: an edge-aware filter that never blurs across a depth step.
// 4. composite: the display conversion (what three's OutputPass does), then
//    the occlusion's darkening, upsampled along depth edges where it has fewer
//    pixels than the frame, all in one pass.
//
// While the view is still, each frame adds new slice directions to a running
// average until REFINE_FRAMES are in; the result is then reused until the view
// or a surface changes. Frames while moving use fewer pixels and samples.
//
// After XeGTAO (Intel, MIT licence, github.com/GameTechDev/XeGTAO) and Jimenez
// et al. 2016, "Practical Realtime Strategies for Accurate Indirect Occlusion";
// the still-view accumulation and depth-aware upsampling as in N8AO.

/** Frames a still view adds up before its occlusion is final... */
export const REFINE_FRAMES = 12;
/** ...or this long after its first, so a slow graphics card is not kept busy. */
export const REFINE_MS = 400;
/** The same for ray-traced occlusion (rayTraced), a ray a pixel a frame:
 * it converges on the true occlusion as it adds them, while the view rests. */
export const TRACED_FRAMES = 256;
export const TRACED_MS = 12_000;
/** How much farther traced rays reach than the screen-space search: they
 * are not bounded by the screen, and fall off gently (a surface at half
 * the reach closes three quarters of a ray). */
export const TRACED_REACH = 4;
/** What the traced occlusion starts from: the occlusion read from the
 * distance field (what a moving view shows), joined to the filtered rays
 * (TRACED_EDGE) by how sure each is, the rays as far as the noise the
 * filter leaves them, the field as off by this much (a standard error, in
 * how closed): the traced occlusion grows out of it as the rays add up.
 * The field reads wide hollows lighter than the rays find them; joined
 * before the filter, worth even a ray, it held that for a rest's first
 * rays, where the filter, over a hundred neighbours and more, evens out
 * the rays' noise. */
export const TRACED_PRIOR_ERROR = 0.15;
/** The traced occlusion's filter keeps a neighbour as far as the two are as
 * open within this many standard errors of the pixel's average (as SVGF does
 * by a pixel's variance): noise is blurred, and as rays add up, ever finer
 * differences are kept. */
export const TRACED_EDGE = 4;
/** A pixel stops tracing once, after this many rays, the 95% interval of
 * their mean is narrower than TRACED_CONVERGED either way (open surfaces,
 * and the bottoms of creases, settle so in a few dozen rays). */
export const TRACED_MIN_RAYS = 16;
export const TRACED_CONVERGED = 0.02;
/** A pixel's rays' spread is judged as if, beside them, this many rays had
 * found as much as a ray can (a quarter: as many closed as open). Rays
 * that all happened to leave open say little of how rarely one meets
 * something: judged by their spread alone (none), such a pixel was
 * converged after TRACED_MIN_RAYS, and the filter took it as exact, where
 * a hollow's occlusion fades out: pale blotches beside pixels whose rays
 * had met something. */
export const TRACED_DOUBT = 0.5;
/** While the view moves, a pixel traces one frame in this many (one pixel
 * of each two by two), the others carrying what they have, as do converged
 * ones; a point coming into view traces at once. */
export const TRACED_MOVING_SHARE = 4;
/** Each carry into a moved view blends neighbouring pixels a little: at
 * rest, a pixel carried this many times keeps no more than TRACED_REFRESH
 * of its rays, and traces again, sharpening. */
export const TRACED_CARRIES = 8;
export const TRACED_REFRESH = 16;
/** On Auto, a rest's traced frames coming slower than this (under 25 a
 * second) halve the traced occlusion's resolution (createTracedResolution). */
export const TRACED_FRAME_BUDGET_MS = 40;
/** A still view's traced pixels add at most this many rays a frame
 * (createTracedRays). */
export const TRACED_MAX_RAYS = 8;
/** ...and only while its frames come at least this often (50 a second). */
export const TRACED_KEEPING_UP_MS = 20;

/**
 * How many rays each traced pixel adds in a still view's frame (OcclusionPass
 * tracedRays). One; while a rest's frames keep up with the display (the
 * median interval of four within a quarter of the smallest such median so
 * far, the display's own, and under TRACED_KEEPING_UP_MS), twice as many,
 * up to TRACED_MAX_RAYS; once they fall behind (by more than half), half as
 * many, and no more for the rest of that rest. A graphics card with time to
 * spare adds up a rest's rays in a fraction of the frames; a slow one adds
 * one a frame, as before. What it learns carries to the next rest, which
 * can grow from there. (Frames are timed at their ends, not at the
 * display's own beat: two that end close together, a heavy one and then a
 * light one, say nothing of the display's interval; a median of four does.)
 */
export function createTracedRays() {
  let rays = 1, ceiling = TRACED_MAX_RAYS, last = -1, shortest = Infinity, resting = false;
  let intervals: number[] = [];
  return {
    /** After each frame: its time, and whether it traced a still view's
     * occlusion; the rays for the next such frame. */
    frame(time: number, traced: boolean): number {
      if (!traced) {
        // (A rest over, the next may grow again.)
        if (resting) ceiling = TRACED_MAX_RAYS;
        resting = false; last = -1; intervals = [];
        return rays;
      }
      resting = true;
      if (last >= 0) intervals.push(time - last);
      last = time;
      if (intervals.length >= 4) {
        const typical = [...intervals].sort((a, b) => a - b)[2];
        // (Never under 4 ms: two frames drawn for one of the display's.)
        shortest = Math.max(4, Math.min(shortest, typical));
        if (typical > 1.5 * shortest) { rays = Math.max(1, rays >> 1); ceiling = rays; }
        else if (typical <= Math.min(1.25 * shortest, TRACED_KEEPING_UP_MS)) rays = Math.min(rays * 2, ceiling);
        intervals = [];
      }
      return rays;
    },
  };
}

/**
 * The ray-traced occlusion's resolution (OcclusionPass tracedScale), as the
 * setting for resolution while moving says: Full keeps it, Smooth halves it
 * (a quarter of the rays: frames four times lighter, and as much sooner
 * settled), and Auto halves it once a rest's traced frames come slower than
 * TRACED_FRAME_BUDGET_MS (the median interval, judged from a rest's seventh
 * traced frame on), for the rest of the session.
 * Like Auto's resolution while moving, it never goes back up by itself, and
 * choosing Full forgets what it learned.
 */
export function createTracedResolution() {
  let learned = 1, last = -1;
  const intervals: number[] = [];
  return {
    /** After each frame: its time, whether it traced occlusion, how many
     * frames that occlusion now adds up; the scale for the next frame. */
    frame(mode: 'auto' | 'full' | 'smooth', time: number, traced: boolean, frames: number): number {
      if (mode === 'full') learned = 1;
      if (!traced || frames <= 1) { intervals.length = 0; last = traced ? time : -1; }
      else { if (last >= 0) intervals.push(time - last); last = time; }
      if (mode === 'auto' && learned === 1 && intervals.length >= 6) {
        const sorted = [...intervals].sort((a, b) => a - b);
        if (sorted[sorted.length >> 1] > TRACED_FRAME_BUDGET_MS) learned = 0.5;
      }
      return mode === 'full' ? 1 : mode === 'smooth' ? 0.5 : learned;
    },
  };
}
/** Ray-traced while the view moves only where it keeps up. At each
 * resolution while moving, the first traced moving frames are on probation:
 * if TRACED_PROBATION of them come slower than this (the median; the budget
 * Auto's resolution while moving uses), or four far slower, moving views at
 * that resolution or above read the field's occlusion for the rest of the
 * session, as they did before; if not, they trace on. Probation frames do not
 * count toward Auto's resolution while moving (motion-quality.ts), so tracing
 * found too slow leaves it as it was; should the field's frames be slow too,
 * the lower resolution Auto then picks has a probation of its own
 * (createMovingTrace). */
export const TRACED_MOVING_BUDGET_MS = 22;
export const TRACED_PROBATION = 8;
export function createMovingTrace() {
  // The resolutions while moving at which tracing came too slowly (it is
  // allowed below the lowest of them) and kept up (no probation there or below).
  let slowAt = Infinity, keptUpAt = 0, measuring = 0, counted = 1, last = -1;
  let intervals: number[] = [];
  const probing = (scale: number) => scale < slowAt && scale > keptUpAt;
  return {
    /** Whether a moving view at this resolution may trace its occlusion. */
    allowed: (scale: number) => scale < slowAt,
    /** Whether a moving view's traced frames at this resolution are on probation. */
    probing,
    /**
     * After each frame: its time, whether the view moved with its occlusion
     * traced (moving as Auto measures it: a camera change or a gesture, not a
     * frame settling after one), and the resolution while moving. The time
     * between consecutive such frames is measured; a change of resolution
     * starts the probation over. `slower`: how many times as long as they
     * should these frames can have taken, at most (DepthExtra slower): too
     * slow even so, tracing is too slow; but that it keeps up is told only
     * by frames that took as long as they should.
     */
    frame(time: number, tracedMoving: boolean, scale: number, slower = 1) {
      if (!tracedMoving || !probing(scale)) { last = -1; return; }
      if (scale !== measuring || slower !== counted) { measuring = scale; counted = slower; intervals = []; last = -1; }
      if (last >= 0) intervals.push((time - last) / slower);
      last = time;
      if (intervals.length > TRACED_PROBATION) intervals.shift();
      if (intervals.length < 4) return;
      const typical = [...intervals].sort((a, b) => a - b)[intervals.length >> 1];
      if (intervals.length >= TRACED_PROBATION && typical > TRACED_MOVING_BUDGET_MS || typical > 3 * TRACED_MOVING_BUDGET_MS) slowAt = scale;
      else if (intervals.length >= TRACED_PROBATION && slower === 1) keptUpAt = scale;
      else return;
      intervals = []; last = -1;
    },
  };
}
/** Cast shadows' resolution while the view moves, each way, against the
 * view's (unless the occlusion traces while moving: its own lighter depth).
 * A third: a ninth of the pixels. Each pixel marches every group's shapes
 * toward the light, which costs more than drawing it (in software WebGL,
 * at half each way they added 63% to a moving frame); and soft shadows
 * hold up coarse while the view moves, sharp again at rest. */
export const MOVING_SHADOW = 1 / 3;
/** Occlusion pixels at most: about a 1080p frame while still, a quarter while moving. */
export const STILL_PIXELS = 2_100_000;
export const MOVING_PIXELS = 540_000;

export type OcclusionQuality = 'still' | 'moving';
/** The stages of a frame's occlusion one can time on the graphics card
 * (OcclusionPass.timing), and the scene's own image before them ('scene',
 * ambient-occlusion.ts). */
export type OcclusionStage = 'scene' | 'depth' | 'carry' | 'rays' | 'resolve' | 'filter' | 'shadow' | 'composite';
/** Times a stretch of drawing on the graphics card (gpu-timer.ts). */
export type StageTimer = { begin(label: string): void; end(): void };
/** Runs `draw`, timed under `timing`'s label if `stage` is the one it times. */
export function timedStage<T>(timing: { stage: OcclusionStage; label: string; timer: StageTimer } | null, stage: OcclusionStage, draw: () => T): T {
  if (timing?.stage !== stage) return draw();
  timing.timer.begin(timing.label);
  try { return draw(); } finally { timing.timer.end(); }
}
/** More surfaces for the depth than the meshes (the GPU display's shapes,
 * sdf-raymarch.ts): `draw` draws their view depth into the bound depth
 * target after the meshes, depth tested against them; `key` adds what they
 * are to the scene key, so a change to them starts the occlusion over. */
export type DepthExtra = {
  draw(renderer: THREE.WebGLRenderer, camera: THREE.Camera): void;
  key(out: number[]): void;
  /** What the cast shadows read besides the surfaces `key` names (their
   * materials' pictures, which the depth and the occlusion do not): shadows
   * are cast again when it changes. */
  shadowKey?(out: number[]): void;
  /** Ray-traced occlusion (rayTraced), into the bound buffer. 'setup': each
   * pixel of their surfaces in `depth` sets up this frame's ray there
   * (TracedRays), or marks itself done once `input` (the running average)
   * has converged. 'trace': every surface marches each ray (`input`) that
   * passes near it through its own shapes, the nearest hit kept (MIN). */
  occlude?(renderer: THREE.WebGLRenderer, camera: THREE.Camera, stage: 'setup' | 'trace', o: TracedInputs): void;
  /** Cast shadows (ShadowSettings), into the bound buffer (one to one with
   * `depth`): every surface marches each pixel's ray toward the light that
   * crosses it through its own shapes, the darkest kept (MIN). */
  shadow?(renderer: THREE.WebGLRenderer, camera: THREE.Camera, o: ShadowInputs): void;
  /** Whether what a frame wants of them can be drawn at once: their depth, the ray-traced occlusion or the cast shadows
   * (each with the depth it starts from). Not so while a program for it has yet to be built, which would hold the frame
   * up: it is then asked for, and another frame with it, and this frame goes without. */
  ready?(what: 'depth' | 'occlusion' | 'shadow'): boolean;
  /** Whether how long the frames of a view at rest take tells of these surfaces: not while programs are built between
   * them. What is learned from a rest's frames, for the session or for as long as it lasts, waits for it. */
  timed?(): boolean;
  /** How many times as long as it should the last frame can have taken, at most: more than once where a program that
   * stands in for the surfaces' own, on its way, drew some of it. What is learned for good from the frames of a moving
   * view counts their times for that much less, and learns from none of them that it keeps up. */
  slower?(): number;
};
/** A disc of light that casts shadows: toward it in the world (a unit
 * vector), its angular radius (radians; 0 casts sharp shadows), which light
 * it is part of (0: the key; 1 to 3: the room's lights) and its part of
 * that light (a broad light casts as several discs side by side). */
export type ShadowCone = {
  direction: THREE.Vector3; radius: number; light: number; part: number;
  /** Directions over its part of the light, in the VIEW's frame (unit
   * vectors, three numbers each): a still view's shadows are refined by
   * casting toward each in turn (SHADOW_REFINE). None: its middle only. */
  samples?: Float32Array | null;
};
/** Still frames a room's lights' shadows are refined over, after the first.
 * The first casts toward each disc's middle (what a moving frame shows);
 * each one after toward another direction of each disc's part of the light,
 * with a narrower disc, and the frames are averaged: the shadow of a sky or
 * a wide window comes out as smooth as its light is, and nearer the truth
 * (one disc counts as all hidden once its middle is). */
export const SHADOW_REFINE = 16;
/** A refining frame's discs are this much of their radius: each stands for a
 * small part of the disc's part of the light. */
export const SHADOW_REFINE_NARROW = 0.4;
/** Refining frames this far apart (ms) or more are too dear: after two in a row the view keeps the shadows it has. */
export const SHADOW_REFINE_SLOW_MS = 80;
/** How long a view rests before a room's lights are cast in full and refined
 * (ms). A view turned in strokes stops for a moment between them: the full
 * cast (every disc at the view's own size) and the refining frames, begun
 * at each such pause, would hold the next stroke up. Until then the view
 * keeps the shadows it moved with. The key alone is cast in full at once. */
export const SHADOW_REST_MS = 200;
/** A refining frame's resolution each way against the view's: half, a
 * quarter of the pixels (1: the view's own, as the first frame's is). A
 * room's lights are broad and their shadows soft, so the mean of the frames
 * holds up at half; each is brought up to the view's size along its edges
 * (shadowUpsampleFragment). The key's shadow, cast with the first frame, and
 * a render's samples keep the view's own resolution. */
export const SHADOW_REFINE_SCALE = 0.5;
/** Discs of a room's lights traced while the view moves, at most (with the
 * key): each light's largest first, then the largest left. The shadows of a
 * broad light are then of fewer, larger parts of it (each light's share is
 * divided among the discs traced); all its discs once the view rests. */
export const MOVING_ROOM_CONES = 3;
/** The discs to trace while the view moves (MOVING_ROOM_CONES): `cones` the
 * key first, then each light's discs, its largest first. Into `out`. */
export function movingCones(cones: ShadowCone[], out: ShadowCone[] = []): ShadowCone[] {
  out.length = 0;
  if (!cones.length) return out;
  out.push(cones[0]);
  const room = cones.slice(1), first = room.filter((cone, i) => i === 0 || room[i - 1].light !== cone.light);
  const rest = room.filter(cone => !first.includes(cone)).sort((a, b) => b.part - a.part);
  for (const cone of [...first, ...rest].slice(0, MOVING_ROOM_CONES)) out.push(cone);
  return out;
}
/** Cast shadows, as the frame draws them (light-controls.ts): from the key
 * and, in a room, from the room's own lights. */
export type ShadowSettings = {
  /** What casts them (sdf-raymarch.ts SHADOW_CONES at most): the key first, then the room's lights' discs. */
  cones: ShadowCone[];
  /** How much of a caster's light a shadow takes away, 0 to 1 (1: all, as a true shadow). */
  strength: number;
  /** How the studio's light divides among the casters (ceramic.ts
   * shadowShares), as a texture, and a count that changes with it. */
  shares: THREE.Texture | null;
  sharesVersion: number;
  /** Whether the floor (y = floorY) catches shadows where no surface shows. */
  floor: boolean;
  floorY: number;
  /** A light or a slider is being moved: shadows are drawn as while the
   * view moves (lighter, each frame), and in full once it is let go. */
  quick?: boolean;
};
export type ShadowInputs = ShadowSettings & {
  depth: THREE.Texture; depthSize: THREE.Vector2; unproject: THREE.Vector4; perspective: number;
  /** The key is left out (a refining frame: its shadow is drawn already). */
  skipKey?: boolean;
};
export type TracedInputs = {
  depth: THREE.Texture; depthSize: THREE.Vector2; bufferSize: THREE.Vector2; unproject: THREE.Vector4; perspective: number;
  input: THREE.Texture; frame: number; radius: number;
  /** One pixel in `share` traces this frame (TRACED_MOVING_SHARE while moving, else 1). */
  share: number;
};

/**
 * The last ray-traced occlusion drawn, which the next traced frame carries
 * into its own view: occlusion belongs to the shapes' points, not to the
 * view, so a point seen before keeps the rays it has, and only a point
 * coming into view starts afresh. Its running averages (`average`: the
 * field's occlusion it started from, its depth, the rays' mean and mean
 * square; `counts`: how many rays), their size, the view and projection
 * they were drawn with, and the scene they were traced in (`key`, the view
 * left out). One is shared by the passes of every resolution, so a view
 * that starts or stops moving keeps what it traced.
 */
export class TracedHistory {
  average: THREE.Texture | null = null;
  counts: THREE.Texture | null = null;
  readonly size = new THREE.Vector2(1, 1);
  readonly view = new THREE.Matrix4();
  readonly projection = new THREE.Matrix4();
  key: number[] | null = null;
  /** Traced frames drawn (modulo 4096): each frame's place in the low-discrepancy sequence. */
  frame = 0;
}
// Samples fade out over the outer part of the radius; XeGTAO widens it by
// this much (fitted against ray-traced occlusion) so the reach matches it.
export const RADIUS_MULTIPLIER = 1.457;
// Slices, and steps along each side of a slice, per frame.
const SAMPLING: Record<OcclusionQuality, { slices: number; steps: number }> = {
  still: { slices: 3, steps: 4 },
  moving: { slices: 2, steps: 3 },
};

/**
 * The occlusion buffer's scale against a frame of `width` x `height` device
 * pixels drawn at `pixelRatio` device pixels per CSS pixel. While still, about
 * one occlusion pixel per CSS pixel: sharp, and a high-density display does
 * not pay four times over; while moving, half that along each side.
 */
export function occlusionScale(width: number, height: number, pixelRatio: number, quality: OcclusionQuality): number {
  const pixels = Math.max(1, width * height);
  const still = Math.min(1, 1 / Math.max(1, pixelRatio), Math.sqrt(STILL_PIXELS / pixels));
  return quality === 'still' ? still : Math.min(still / 2, Math.sqrt(MOVING_PIXELS / pixels));
}

/** The index of (x, y) along a Hilbert curve filling a `size` x `size` square. */
export function hilbertIndex(x: number, y: number, size = 64): number {
  let index = 0;
  for (let level = size >> 1; level > 0; level >>= 1) {
    const rx = (x & level) > 0 ? 1 : 0, ry = (y & level) > 0 ? 1 : 0;
    index += level * level * ((3 * rx) ^ ry);
    if (ry === 0) {
      if (rx === 1) { x = size - 1 - x; y = size - 1 - y; }
      [x, y] = [y, x];
    }
  }
  return index;
}

/** The ray-traced occlusion's sequences (sdf-raymarch.ts occlusionTurn), in
 * 32-bit fixed point (a turn to 2^32): a pixel starts at its place along the
 * Hilbert curve stepped through R5_START (R5's first four, 1/φ5^k, φ5 the
 * root of x^6 = x + 1), and each frame steps on by R4_STEP (R4's, φ4 the root
 * of x^5 = x + 1). */
export const R5_START = [3785032107, 3335640777, 2939605023, 2590590015] as const;
export const R4_STEP = [3679390609, 3152041523, 2700274806, 2313257605] as const;

// Per-pixel noise: the R2 low-discrepancy sequence along a Hilbert curve, so
// neighbouring pixels sample far-apart directions and a small filter evens
// them out (XeGTAO's spatio-temporal noise); each refining frame moves along it.
const R2 = [0.75487766624669276005, 0.5698402909980532659114] as const;
const fraction = (value: number) => value - Math.floor(value);
/** The noise's shift for the `frame`th frame of a still view. */
export function noiseOffset(frame: number): [number, number] {
  const step = 288 * (frame % 64);
  return [fraction(step * R2[0]), fraction(step * R2[1])];
}
function noiseTexture() {
  const data = new Float32Array(64 * 64 * 2);
  for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
    const index = hilbertIndex(x, y), at = (y * 64 + x) * 2;
    data[at] = fraction(0.5 + index * R2[0]); data[at + 1] = fraction(0.5 + index * R2[1]);
  }
  const texture = new THREE.DataTexture(data, 64, 64, THREE.RGFormat, THREE.FloatType);
  texture.needsUpdate = true;
  return texture;
}

/**
 * What the occlusion depends on, as numbers: the view, and each model surface
 * drawn into the depth (geometry, its edits, its placement), then `extra`.
 * Equal keys mean the depth and occlusion drawn before are still right.
 */
export function sceneKey(camera: THREE.Camera, objects: readonly THREE.Object3D[], extra: readonly number[] = [], out: number[] = [], withView = true): number[] {
  out.length = 0;
  // (Without the view: what the scene is, as ray-traced occlusion carried
  // from view to view depends on.)
  if (withView) out.push(...camera.matrixWorldInverse.elements, ...camera.projectionMatrix.elements);
  out.push(...extra, objects.length);
  for (const object of objects) {
    const mesh = object as THREE.Mesh;
    // A hidden material draws nothing, in the depth either (wire-display.ts: edges alone).
    const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
    const drawn = object.visible && object.layers.test(camera.layers) && mesh.isMesh === true &&
      (Array.isArray(material) ? material.some(entry => entry.visible) : material?.visible !== false);
    out.push(drawn ? 1 : 0);
    if (!drawn) continue;
    const geometry = mesh.geometry, position = geometry.attributes.position as THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined;
    const version = !position ? -1 : 'isInterleavedBufferAttribute' in position ? position.data.version : position.version;
    out.push(geometry.id, version, geometry.index?.version ?? -1,
      geometry.drawRange.start, geometry.drawRange.count, ...object.matrixWorld.elements);
    const instanced = mesh as THREE.InstancedMesh;
    if (instanced.isInstancedMesh) out.push(instanced.count, instanced.instanceMatrix.version);
  }
  return out;
}
export function sameKey(a: readonly number[] | null, b: readonly number[]): boolean {
  if (!a || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

const quadVertex = /* glsl */`
precision highp float;
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
in vec3 position;
in vec2 uv;
out vec2 vUv;
void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

// Shared by the passes: depths are view-space distances along the view axis,
// 0 where nothing was drawn.
const depthCommon = /* glsl */`
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D tDepth;
uniform vec2 depthSize;
uniform vec4 unproject;   // view xy = (ndc * xy + zw), times the depth in perspective
uniform float perspective;
uniform float pixelScale; // view units per depth pixel, at depth 1 in perspective
float depthAt(ivec2 p) {
  float z = texelFetch(tDepth, clamp(p, ivec2(0), ivec2(depthSize) - 1), 0).r;
  return z > 0.0 ? z : 1e6; // nothing drawn: far away
}
vec3 viewAt(vec2 pixel, float z) {
  vec2 xy = (pixel / depthSize * 2.0 - 1.0) * unproject.xy + unproject.zw;
  return vec3(xy * mix(1.0, z, perspective), -z);
}
float footprintAt(float z) { return pixelScale * mix(1.0, z, perspective); }`;

const occlusionFragment = /* glsl */`
${depthCommon}
#define PI 3.14159265358979
#define HALF_PI 1.57079632679490
uniform sampler2D tHistory;
uniform sampler2D tNoise;
uniform vec2 aoSize;
uniform float radius;
uniform float maxRadius;  // in depth pixels
uniform vec2 noiseOffset;
uniform float blend;      // this frame's share of the running average
in vec2 vUv;
out vec4 fragColor;
// Polynomial arc cosine (Lagarde), as XeGTAO uses.
float fastAcos(float x) {
  float a = abs(x), r = (-0.156583 * a + HALF_PI) * sqrt(1.0 - a);
  return x >= 0.0 ? r : PI - r;
}
void main() {
  ivec2 pixel = ivec2(gl_FragCoord.xy);
  // The depth pixel this occlusion pixel stands for.
  ivec2 p = min(ivec2((vec2(pixel) + 0.5) * depthSize / aoSize), ivec2(depthSize) - 1);
  float z = texelFetch(tDepth, p, 0).r;
  if (z <= 0.0) { fragColor = vec4(1.0, 0.0, 0.0, 1.0); return; }
  vec2 center = vec2(p) + 0.5;
  vec3 position = viewAt(center, z);
  float footprint = footprintAt(z);
  // Depth steps to each side (1 where the surface continues), from the depth
  // change and its curvature, and the normal from the sides that continue.
  vec4 sides = vec4(depthAt(p - ivec2(1, 0)), depthAt(p + ivec2(1, 0)), depthAt(p + ivec2(0, 1)), depthAt(p - ivec2(0, 1)));
  vec4 change = sides - z;
  vec4 curved = change + vec4(change.y - change.x, change.x - change.y, change.w - change.z, change.z - change.w) * 0.5;
  vec4 edges = clamp(1.25 - min(abs(change), abs(curved)) / (6.0 * footprint), 0.0, 1.0);
  vec3 left = normalize(viewAt(center - vec2(1.0, 0.0), sides.x) - position);
  vec3 right = normalize(viewAt(center + vec2(1.0, 0.0), sides.y) - position);
  vec3 top = normalize(viewAt(center + vec2(0.0, 1.0), sides.z) - position);
  vec3 bottom = normalize(viewAt(center - vec2(0.0, 1.0), sides.w) - position);
  vec4 accepted = clamp(vec4(edges.y * edges.z, edges.z * edges.x, edges.x * edges.w, edges.w * edges.y) + 0.01, 0.0, 1.0);
  vec3 normal = normalize(accepted.x * cross(right, top) + accepted.y * cross(top, left)
    + accepted.z * cross(left, bottom) + accepted.w * cross(bottom, right));
  vec3 view = perspective > 0.5 ? normalize(-position) : vec3(0.0, 0.0, 1.0);

  float screenRadius = min(radius / footprint, maxRadius);
  float reach = screenRadius * footprint;
  // Samples fade out over the outer part of the radius (XeGTAO's falloff).
  float falloffRange = 0.615 * reach, falloffMul = -1.0 / falloffRange, falloffAdd = (reach - falloffRange) / falloffRange + 1.0;
  // The first step is at least a pixel and a bit away: the pixel itself tells nothing.
  float nearest = 1.3 / screenRadius;
  vec2 noise = fract(texelFetch(tNoise, pixel % 64, 0).rg + noiseOffset);
  float visibility = 0.0;
  for (int slice = 0; slice < SLICES; slice++) {
    float phi = (float(slice) + noise.x) / float(SLICES) * PI;
    vec2 omega = vec2(cos(phi), sin(phi));
    vec3 direction = vec3(omega, 0.0);
    vec3 across = direction - dot(direction, view) * view;
    vec3 axis = normalize(cross(across, view));
    vec3 projected = normal - axis * dot(normal, axis);
    float projectedLength = length(projected);
    float cosNormal = clamp(dot(projected, view) / projectedLength, 0.0, 1.0);
    float n = sign(dot(across, projected)) * fastAcos(cosNormal);
    // Horizons start at the tangent plane: below it is never visible.
    float lowest0 = cos(n + HALF_PI), lowest1 = cos(n - HALF_PI);
    float horizon0 = lowest0, horizon1 = lowest1;
    for (int step = 0; step < STEPS; step++) {
      float jitter = fract(noise.y + float(slice + step * STEPS) * 0.6180339887498949);
      float s = (float(step) + jitter) / float(STEPS);
      vec2 offset = round((s * s + nearest) * screenRadius * omega);
      vec2 at0 = center + offset, at1 = center - offset;
      vec3 delta0 = viewAt(at0, depthAt(ivec2(at0))) - position;
      vec3 delta1 = viewAt(at1, depthAt(ivec2(at1))) - position;
      float distance0 = length(delta0), distance1 = length(delta1);
      float weight0 = clamp(distance0 * falloffMul + falloffAdd, 0.0, 1.0);
      float weight1 = clamp(distance1 * falloffMul + falloffAdd, 0.0, 1.0);
      horizon0 = max(horizon0, mix(lowest0, dot(delta0, view) / distance0, weight0));
      horizon1 = max(horizon1, mix(lowest1, dot(delta1, view) / distance1, weight1));
    }
    // The visible arc between the two horizons, cosine-weighted.
    float h0 = -fastAcos(horizon1), h1 = fastAcos(horizon0);
    float sinN = sin(n);
    float arc0 = (cosNormal + 2.0 * h0 * sinN - cos(2.0 * h0 - n)) / 4.0;
    float arc1 = (cosNormal + 2.0 * h1 * sinN - cos(2.0 * h1 - n)) / 4.0;
    visibility += mix(projectedLength, 1.0, 0.05) * (arc0 + arc1);
  }
  visibility = clamp(visibility / float(SLICES), 0.0, 1.0);
  if (blend < 1.0) visibility = mix(texelFetch(tHistory, pixel, 0).r, visibility, blend);
  fragColor = vec4(visibility, z, 0.0, 1.0);
}`;

// A 3 x 3 edge-aware filter on (occlusion, depth), `stride` pixels apart: a
// neighbour counts as far as its depth lies on the plane through this pixel.
// Ray-traced (`mode` 1, then 2), the rays' means, as far, too, as a
// neighbour is as open as this pixel within this pixel's noise (TRACED_EDGE
// standard errors of its mean): a noisy mean is blurred, and as its rays add
// up, ever finer differences are kept, the detail its noise no longer hides.
// Its noise is the standard error of its mean, from its rays' spread (pooled
// with the neighbours' on its surface, or, for its first few rays, read from
// how far the neighbours' means differ); each pass passes on what is left of
// it, and the last joins the field's occlusion to what the rays found, each
// as far as the other is unsure (TRACED_PRIOR_ERROR).
const denoiseFragment = /* glsl */`
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D tOcclusion;
uniform sampler2D tCounts;  // ray-traced, the first pass: each pixel's rays
uniform vec2 aoSize;
uniform int stride;
uniform float centerWeight;
// 0: screen space. Ray-traced: 1, the averages (how closed the field's
// occlusion has it; the rays' mean and mean square, and in tCounts how
// many); 2, a pass's before (how open, the noise left in it, and how open
// the field's occlusion has it).
uniform int mode;
uniform int last;           // ray-traced, the last pass: the field's occlusion joins
uniform float aoPixelScale; // view units per occlusion pixel, at depth 1 in perspective
uniform float perspective;
in vec2 vUv;
out vec4 fragColor;
ivec2 inside(ivec2 p) { return clamp(p, ivec2(0), ivec2(aoSize) - 1); }
// A tap: how open (ray-traced, the first pass: its rays' mean), and its depth.
vec2 at(ivec2 p) {
  vec4 tap = texelFetch(tOcclusion, inside(p), 0);
  return vec2(mode == 1 ? 1.0 - tap.b : tap.x, tap.y);
}
float depthOf(vec2 tap) { return tap.y > 0.0 ? tap.y : 1e6; }
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 own = texelFetch(tOcclusion, p, 0);
  vec2 center = at(p);
  if (center.y <= 0.0) { fragColor = vec4(center, 0.0, 1.0); return; }
  float z = center.y, tolerance = 6.0 * float(stride) * aoPixelScale * mix(1.0, z, perspective);
  float left = depthOf(at(p - ivec2(stride, 0))) - z, right = depthOf(at(p + ivec2(stride, 0))) - z;
  float down = depthOf(at(p - ivec2(0, stride))) - z, up = depthOf(at(p + ivec2(0, stride))) - z;
  // The slope from the side that continues the surface.
  float dx = abs(right) < abs(left) ? right : -left;
  float dy = abs(up) < abs(down) ? up : -down;
  if (min(abs(left), abs(right)) > tolerance) dx = 0.0;
  if (min(abs(up), abs(down)) > tolerance) dy = 0.0;
  // Ray-traced: this pixel's noise, and how open the field's occlusion has it.
  float noise = 0.0, field = 1.0, rays = 1.0;
  if (mode == 1) {
    rays = texelFetch(tCounts, p, 0).r;
    float spread = 0.0, spreads = 0.0, means = 0.0, squares = 0.0, total = 0.0;
    for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
      vec4 tap = texelFetch(tOcclusion, inside(p + ivec2(x, y) * stride), 0);
      float expected = z + dx * float(x) + dy * float(y);
      float weight = (x == 0 || y == 0 ? 1.0 : 0.5) * clamp(1.25 - abs(depthOf(tap.rg) - expected) / tolerance, 0.0, 1.0);
      float square = tap.a < 0.0 ? -1.0 - tap.a : tap.a;
      spreads += weight * max(square - tap.b * tap.b, 0.0);
      means += weight * tap.b; squares += weight * tap.b * tap.b; total += weight;
    }
    spread = spreads / total;
    // Its first few rays' spread says little (one ray: none): read it from the neighbours' means.
    if (rays < 4.0) spread = max(spread, max(rays, 1.0) * max(squares / total - (means / total) * (means / total), 0.0));
    // (With TRACED_DOUBT: rays that all left open are not taken as exact.)
    spread = (rays * spread + ${(TRACED_DOUBT * 0.25).toFixed(4)}) / (rays + ${TRACED_DOUBT.toFixed(4)});
    noise = rays > 0.5 ? sqrt(spread / rays) : 1.0;
    field = 1.0 - own.r;
  } else if (mode == 2) { noise = own.b; field = own.a; }
  float edge = ${TRACED_EDGE.toFixed(1)} * noise + 1e-4;
  // (Ray-traced, the first pass: a pixel without rays has none to add.)
  float weight = mode == 0 ? centerWeight : mode == 1 ? min(rays, 1.0) : 1.0;
  float sum = center.x * weight, total = weight, squared = weight * weight;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    if (x == 0 && y == 0) continue;
    ivec2 q = p + ivec2(x, y) * stride;
    vec2 tap = at(q);
    float expected = z + dx * float(x) + dy * float(y);
    float weight = (x == 0 || y == 0 ? 1.0 : 0.5) * clamp(1.25 - abs(depthOf(tap) - expected) / tolerance, 0.0, 1.0);
    if (mode > 0) weight *= exp(-abs(tap.x - center.x) / edge);
    if (mode == 1) weight *= min(texelFetch(tCounts, inside(q), 0).r, 1.0);
    sum += tap.x * weight; total += weight; squared += weight * weight;
  }
  float value = total > 0.0 ? sum / total : field;
  // The noise left. A pass after the first averages pixels that share the
  // taps of the one before, whose noise is not independent: it is lessened
  // less than if it were (by these weights, all alike, 1.32 times as little
  // two apart, 1.41 four apart).
  float rest = total > 0.0 ? min(noise, noise * sqrt(squared) / total * (mode == 2 ? (stride > 2 ? 1.41 : 1.32) : 1.0)) : noise;
  // The last pass: the field's occlusion joins the rays, each as far as the other is unsure.
  if (last == 1 && mode > 0) value = mix(field, value, ${(TRACED_PRIOR_ERROR ** 2).toFixed(6)} / (${(TRACED_PRIOR_ERROR ** 2).toFixed(6)} + rest * rest));
  fragColor = vec4(value, z, rest, field);
}`;

// Ray-traced occlusion, before the rays: the last traced frame's running
// averages (TracedHistory), carried to this frame's pixels. Each pixel's
// surface point is found in the view they were drawn in: among the four
// pixels nearest it there, those on the same surface (their depth within a
// tolerance of the point's), bilinearly, with their rays' count, at most
// maxRays, and how often it has been carried into a moved view since it
// last traced afresh (each carry blends neighbouring pixels a little): at
// rest (`refresh`), one carried TRACED_CARRIES times keeps no more than
// TRACED_REFRESH rays. A point not in view there, or no history
// (hasHistory 0), starts afresh: depth 0. A pixel whose rays have converged
// (the 95% interval of their mean within TRACED_CONVERGED either way, after
// TRACED_MIN_RAYS), or that has maxRays, is marked done: its mean square
// negated, less one. The spread its interval is judged by is the widest of
// its own rays' and those of the pixels it is carried from: a pixel whose
// first rays all happened to leave open, beside pixels whose rays met
// something, has not converged (stopped there, it would show lighter than
// its neighbours: a light speck). The averages are of how closed the rays
// leave a pixel, not how open: half floats hold small numbers finely, and
// the many nearly open pixels' last rays would be lost to rounding beside 1
// (their averages, only darkened by the rare rays that meet something,
// would come out darker than they are: a grey film).
// (Exported for its test, which runs it by itself: ambient-occlusion.spec.mjs.)
export const reprojectFragment = /* glsl */`
${depthCommon}
uniform sampler2D tAverage;
uniform sampler2D tCounts;
uniform vec2 aoSize;
uniform vec2 historySize;
uniform mat4 toPrevious;          // this view to the history's
uniform mat4 previousProjection;
uniform float previousPixelScale; // the history's view units per pixel, at depth 1 in perspective
uniform float previousPerspective;
uniform float hasHistory;
uniform float moved;     // carries this counts as: 1 into a moved view, TRACED_CARRIES from a coarser history
uniform float refresh;   // 1: a still view, which refreshes much-carried pixels
uniform float maxRays;
in vec2 vUv;
layout(location = 0) out vec4 outAverage;
layout(location = 1) out vec4 outCounts;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 at = min(ivec2((vec2(p) + 0.5) * depthSize / aoSize), ivec2(depthSize) - 1);
  float z = texelFetch(tDepth, at, 0).r;
  outAverage = vec4(0.0); outCounts = vec4(0.0);
  if (z <= 0.0 || hasHistory < 0.5) return;
  vec4 previous = toPrevious * vec4(viewAt(vec2(at) + 0.5, z), 1.0);
  float expected = -previous.z;
  if (expected <= 0.0) return;
  vec4 clip = previousProjection * previous;
  vec2 a = (clip.xy / clip.w * 0.5 + 0.5) * historySize - 0.5, f = fract(a);
  ivec2 base = ivec2(floor(a));
  // A pixel of the history shows this surface where its depth is this
  // point's, to a half float's rounding (under a thousandth) and three of its
  // pixels: as far as a surface seen aslant runs from one to the next. (To a
  // fiftieth of the depth, a point just come into sight took the averages of
  // whatever had stood that close before it, and where those had converged it
  // kept them: pale patches with toothed edges, once the view had turned.)
  float footprint = previousPixelScale * mix(1.0, expected, previousPerspective);
  float tolerance = 0.001 * expected + 3.0 * footprint;
  vec4 sum = vec4(0.0);
  vec2 counts = vec2(0.0);
  float total = 0.0, spread = 0.0;
  for (int i = 0; i < 4; i++) {
    ivec2 o = ivec2(i & 1, i >> 1), q = base + o;
    if (q.x < 0 || q.y < 0 || q.x >= int(historySize.x) || q.y >= int(historySize.y)) continue;
    vec4 h = texelFetch(tAverage, q, 0);
    if (h.g <= 0.0 || abs(h.g - expected) > tolerance) continue;
    vec2 t = mix(1.0 - f, f, vec2(o));
    // (In the same view its own pixel's, with nothing of its neighbours'. A
    // rest writes a done pixel 256 times over, and the card may cut off what a
    // half float cannot hold: with a trace of a lighter neighbour in it, it
    // grew a little lighter each time, and creases paled with every pause.)
    float w = moved < 0.5 ? float(q == p) : t.x * t.y + 1e-6;
    // (A converged pixel keeps its rays' mean square as -1 - it.)
    float square = h.a < 0.0 ? -1.0 - h.a : h.a;
    sum += vec4(h.rgb, square) * w;
    vec2 c = texelFetch(tCounts, q, 0).rg;
    counts += c * w; total += w;
    if (c.x > 0.5) spread = max(spread, square - h.b * h.b);
  }
  if (total <= 0.0 || counts.x < 0.5 * total) return;
  vec4 h = sum / total;
  float n = min(counts.x / total, maxRays), carries = counts.y / total + moved;
  // At rest, in a view come nearer: a pixel of the history covers several of
  // this one's, so each holds its share of the rays and traces the rest. Up
  // to half as many again they keep them all, which is not seen, and a small
  // turn traces nothing anew; but it counts as up to three carries more, or a
  // zoom in small steps would never trace again. (A coarser history counts as
  // many carries.)
  if (refresh > 0.5 && moved > 0.5 && moved < 1.5) {
    float finer = footprint / footprintAt(z), covered = max(finer * finer, 1.0);
    if (covered > 1.5) n *= 1.5 / covered; else carries += 5.0 * log2(covered);
  }
  if (refresh > 0.5 && carries >= ${TRACED_CARRIES.toFixed(1)}) { n = min(n, ${TRACED_REFRESH.toFixed(1)}); carries = 0.0; }
  spread = max(spread, h.a - h.b * h.b);
  // (With TRACED_DOUBT: rays that all left open are not taken as exact.)
  spread = (n * max(spread, 0.0) + ${(TRACED_DOUBT * 0.25).toFixed(4)}) / (n + ${TRACED_DOUBT.toFixed(4)});
  bool done = n >= maxRays - 0.5 || n >= ${TRACED_MIN_RAYS.toFixed(1)} && 1.96 * sqrt(spread / n) < ${TRACED_CONVERGED.toFixed(4)};
  outAverage = vec4(h.r, z, h.b, done ? -1.0 - h.a : h.a);
  outCounts = vec4(n, carries, 0.0, 0.0);
}`;

// Ray-traced occlusion's last step: how closed this frame's ray leaves each
// pixel (one less its openness: its nearest hit's over every surface,
// (t/R)^2 within the reach R, else 1) joins the mean of its rays carried from
// the last traced frame, beside their mean square and count (at most
// maxRays), by which a pixel is judged converged (then it traces no more),
// how often it has been carried, and the field's occlusion it started from
// where its point was new (the filter joins it to the rays:
// TRACED_PRIOR_ERROR). A pixel that traces another frame (-2), or has
// converged (-1), keeps what it carried.
const resolveFragment = /* glsl */`
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D tRays;
uniform sampler2D tHits;
uniform sampler2D tAverage;
uniform sampler2D tCounts;
uniform sampler2D tDepth;
uniform vec2 aoSize;
uniform vec2 depthSize;
uniform float maxRays;
in vec2 vUv;
layout(location = 0) out vec4 outAverage;
layout(location = 1) out vec4 outCounts;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  float z = texelFetch(tDepth, min(ivec2((vec2(p) + 0.5) * depthSize / aoSize), ivec2(depthSize) - 1), 0).r;
  outCounts = vec4(0.0);
  if (z <= 0.0) { outAverage = vec4(0.0); return; }
  vec4 ray = texelFetch(tRays, p, 0), h = texelFetch(tAverage, p, 0);
  vec2 counts = texelFetch(tCounts, p, 0).rg;
  float meanSquare = h.a < 0.0 ? -1.0 - h.a : h.a;
  // Tracing another frame, or converged: as carried.
  if (ray.z < 0.0) { outAverage = vec4(h.r, z, h.b, meanSquare); outCounts = vec4(counts, 0.0, 0.0); return; }
  // No surface traced here (beside an edge): open, and new next time.
  if (ray.z == 0.0) { outAverage = vec4(0.0, z, 0.0, 0.0); return; }
  float closed = 1.0 - texelFetch(tHits, p, 0).r;
  // New: the field's occlusion there (ray.w), and the first ray.
  if (h.g <= 0.0) { outAverage = vec4(ray.w, z, closed, closed * closed); outCounts = vec4(1.0, 0.0, 0.0, 0.0); return; }
  float m = min(counts.x + 1.0, maxRays);
  outAverage = vec4(h.r, z, mix(h.b, closed, 1.0 / m), mix(h.a, closed * closed, 1.0 / m));
  outCounts = vec4(m, counts.y, 0.0, 0.0);
}`;

// Tone mapping and the output colour space as three's OutputShader applies
// them, then the occlusion's darkening.
const compositeFragment = /* glsl */`
${depthCommon}
uniform sampler2D tColor;
uniform sampler2D tOcclusion;
uniform vec2 aoSize;
uniform float aoPixelScale;
uniform float occlusion;     // 0: none this frame
uniform float coarse;        // 1: the depth is the occlusion's own, no finer (traced while the view moves)
uniform float strength;
uniform float power;
uniform float bounce;        // light bounced in the surfaces' colour (0: none)
uniform float showOcclusion; // 1: the occlusion alone
uniform float showShadow;    // 1: the cast shadows alone
uniform float linearOut;     // 1: light, the display's colour decoded (a render's samples)
uniform sampler2D tShadow;   // cast shadows: the light kept at each depth pixel by the room's lights (r) and by the key (a)
uniform float shadowOn;
uniform float shadowStrength;
#include <tonemapping_pars_fragment>
#include <colorspace_pars_fragment>
in vec2 vUv;
out vec4 fragColor;
// The occlusion here: of the four nearest occlusion pixels, those on this
// pixel's surface, bilinearly; the nearest in depth when none is.
float occlusionHere() {
  vec2 a = vUv * aoSize - 0.5, f = fract(a);
  ivec2 base = ivec2(floor(a)), top = ivec2(aoSize) - 1;
  vec2 s00 = texelFetch(tOcclusion, clamp(base, ivec2(0), top), 0).rg;
  vec2 s10 = texelFetch(tOcclusion, clamp(base + ivec2(1, 0), ivec2(0), top), 0).rg;
  vec2 s01 = texelFetch(tOcclusion, clamp(base + ivec2(0, 1), ivec2(0), top), 0).rg;
  vec2 s11 = texelFetch(tOcclusion, clamp(base + ivec2(1, 1), ivec2(0), top), 0).rg;
  vec4 values = vec4(s00.x, s10.x, s01.x, s11.x), depths = vec4(s00.y, s10.y, s01.y, s11.y);
  // (Traced while the view moves, the depth is the occlusion's own, as coarse
  // as it is: it cannot tell which side of an edge this pixel lies on, and
  // choosing by it drew the edge's shade in the coarse pixels' steps, a
  // sawtooth along a rim. The four as they lie, then, open where nothing is:
  // an edge's shade a soft one for these frames, sharp again at rest.)
  if (coarse > 0.5) return dot(vec4((1.0 - f.x) * (1.0 - f.y), f.x * (1.0 - f.y), (1.0 - f.x) * f.y, f.x * f.y), mix(vec4(1.0), values, step(1e-9, depths)));
  float z = texelFetch(tDepth, min(ivec2(vUv * depthSize), ivec2(depthSize) - 1), 0).r;
  if (z <= 0.0) return 1.0;
  vec4 gap = abs(depths - z);
  float tolerance = 3.0 * aoPixelScale * mix(1.0, z, perspective) + 0.01 * z * perspective;
  vec4 near = clamp(1.0 - gap / tolerance, 0.0, 1.0);
  vec4 weights = vec4((1.0 - f.x) * (1.0 - f.y), f.x * (1.0 - f.y), (1.0 - f.x) * f.y, f.x * f.y) * near * near;
  float total = dot(weights, vec4(1.0));
  if (total > 1e-4) return dot(weights, values) / total;
  float best = values.x, closest = gap.x;
  if (gap.y < closest) { best = values.y; closest = gap.y; }
  if (gap.z < closest) { best = values.z; closest = gap.z; }
  if (gap.w < closest) { best = values.w; }
  return best;
}
void main() {
  vec4 color = texture(tColor, vUv);
  float visibility = occlusion > 0.5 ? occlusionHere() : 1.0;
  float shade = mix(1.0, pow(visibility, power), strength);
  // Light bounced once off the surfaces about a crease, in their colour
  // (this pixel's stands for its neighbours'), as Jimenez et al. fit it
  // (2016) for each channel's albedo: a crease in a light surface is lit by
  // its walls, and tinted by them. With none, as it was (the fit's cubic
  // lies below the visibility, which is kept).
  vec3 albedo = bounce * clamp(color.rgb, 0.0, 1.0);
  vec3 bounced = max(vec3(visibility), ((visibility * (2.0404 * albedo - 0.3324) + (-4.7951 * albedo + 0.6417)) * visibility + (2.7552 * albedo + 0.6903)) * visibility);
  vec3 tinted = mix(vec3(1.0), pow(bounced, vec3(power)), strength);
  // Cast shadows darken what a light does not reach, the floor's too (where
  // nothing else shows): the light kept, as the display shows it (about a
  // power of 1 / 2.2), by the key alone and by the key and the room's lights.
  vec4 kept = shadowOn > 0.5 ? clamp(texture(tShadow, vUv), 0.0, 1.0) : vec4(1.0);
  float keyLit = 1.0 - shadowStrength * (1.0 - pow(kept.a, 1.0 / 2.2));
  float sunlit = 1.0 - shadowStrength * (1.0 - pow(max(kept.a + kept.r - 1.0, 0.0), 1.0 / 2.2));
  #ifdef LINEAR_TONE_MAPPING
    color.rgb = LinearToneMapping(color.rgb);
  #elif defined( REINHARD_TONE_MAPPING )
    color.rgb = ReinhardToneMapping(color.rgb);
  #elif defined( CINEON_TONE_MAPPING )
    color.rgb = CineonToneMapping(color.rgb);
  #elif defined( ACES_FILMIC_TONE_MAPPING )
    color.rgb = ACESFilmicToneMapping(color.rgb);
  #elif defined( AGX_TONE_MAPPING )
    color.rgb = AgXToneMapping(color.rgb);
  #elif defined( NEUTRAL_TONE_MAPPING )
    color.rgb = NeutralToneMapping(color.rgb);
  #elif defined( CUSTOM_TONE_MAPPING )
    color.rgb = CustomToneMapping(color.rgb);
  #endif
  #ifdef SRGB_TRANSFER
    color = sRGBTransferOETF(color);
  #endif
  // Occlusion darkens what the display shows, so its strength reads evenly to the eye.
  // (The occlusion alone stays grey: a render's occlusion pass, for compositing.)
  // (The occlusion and the shadows of the room's own lights tell of the same
  // light, kept from a surface by what is about it: the darker of the two,
  // not both. The key's shadow is its own.)
  fragColor = showOcclusion > 0.5 ? vec4(vec3(shade), 1.0) : showShadow > 0.5 ? vec4(vec3(sunlit), 1.0) : vec4(color.rgb * min(tinted * keyLit, vec3(sunlit)), color.a);
  if (linearOut > 0.5) fragColor = vec4(sRGBTransferEOTF(vec4(clamp(fragColor.rgb, 0.0, 1.0), 1.0)).rgb, fragColor.a);
}`;

// Cast shadows as traced (a value a disc of light, in two textures) into what
// the display reads: the light the room's lights' discs keep, together
// (rgb), and the key's (a). A refining frame is averaged into the room's
// (blending by a constant) and leaves the key's as it is.
const shadowResolveFragment = /* glsl */`
precision highp float;
precision highp sampler2D;
uniform sampler2D tDiscs;
uniform sampler2D tDiscsMore;
out vec4 fragColor;
void main() {
  ivec2 at = ivec2(gl_FragCoord.xy);
  vec4 first = texelFetch(tDiscs, at, 0), more = texelFetch(tDiscsMore, at, 0);
  float room = clamp(first.g + first.b + first.a + more.r + more.g + more.b + more.a - 6.0, 0.0, 1.0);
  fragColor = vec4(vec3(room), clamp(first.r, 0.0, 1.0));
}`;

// A refining frame cast smaller than the view (SHADOW_REFINE_SCALE), averaged
// into the room's lights' part at the view's size: each pixel from the four
// smaller ones about it, by how near they lie and how near their depth is to
// its own, so that a shadow on the floor does not creep onto a form's edge
// before it, nor a form's shade onto the floor. The key's part is left as it is.
const shadowUpsampleFragment = /* glsl */`
precision highp float;
precision highp sampler2D;
uniform sampler2D tDiscs;
uniform sampler2D tDiscsMore;
uniform sampler2D tDepth;     // the view's depth, one to one with what is written
uniform sampler2D tDepthLow;  // the smaller depth the frame was cast from, one to one with the discs
out vec4 fragColor;
float roomAt(ivec2 at) {
  vec4 first = texelFetch(tDiscs, at, 0), more = texelFetch(tDiscsMore, at, 0);
  return clamp(first.g + first.b + first.a + more.r + more.g + more.b + more.a - 6.0, 0.0, 1.0);
}
void main() {
  ivec2 lowSize = textureSize(tDepthLow, 0);
  float z = texelFetch(tDepth, ivec2(gl_FragCoord.xy), 0).r;
  vec2 p = gl_FragCoord.xy / vec2(textureSize(tDepth, 0)) * vec2(lowSize) - 0.5;
  vec2 base = floor(p), f = p - base;
  float sum = 0.0, weight = 0.0, nearest = 1.0;
  for (int j = 0; j < 2; j++) for (int i = 0; i < 2; i++) {
    ivec2 at = clamp(ivec2(base) + ivec2(i, j), ivec2(0), lowSize - 1);
    float low = texelFetch(tDepthLow, at, 0).r, apart = abs(z - low) / max(max(z, low), 1e-6);
    float w = ((i == 0 ? 1.0 - f.x : f.x) * (j == 0 ? 1.0 - f.y : f.y) + 0.001) / (0.002 + apart);
    sum += w * roomAt(at); weight += w; nearest = min(nearest, apart);
  }
  if (nearest > 0.05) {
    // None of the four lies on this pixel's surface (a form's rim a pixel
    // wide, the floor in a narrow gap): the ring about them is asked too.
    sum = 0.0; weight = 0.0;
    for (int j = -1; j < 3; j++) for (int i = -1; i < 3; i++) {
      ivec2 at = clamp(ivec2(base) + ivec2(i, j), ivec2(0), lowSize - 1);
      float low = texelFetch(tDepthLow, at, 0).r, apart = abs(z - low) / max(max(z, low), 1e-6);
      vec2 away = vec2(i, j) - f;
      float w = 1.0 / ((1.0 + dot(away, away)) * (0.002 + apart));
      sum += w * roomAt(at); weight += w;
    }
  }
  fragColor = vec4(vec3(sum / weight), 1.0);
}`;

const TONE_MAPPINGS: [THREE.ToneMapping, string][] = [
  [THREE.LinearToneMapping, 'LINEAR_TONE_MAPPING'], [THREE.ReinhardToneMapping, 'REINHARD_TONE_MAPPING'],
  [THREE.CineonToneMapping, 'CINEON_TONE_MAPPING'], [THREE.ACESFilmicToneMapping, 'ACES_FILMIC_TONE_MAPPING'],
  [THREE.AgXToneMapping, 'AGX_TONE_MAPPING'], [THREE.NeutralToneMapping, 'NEUTRAL_TONE_MAPPING'],
  [THREE.CustomToneMapping, 'CUSTOM_TONE_MAPPING'],
];

function viewUniforms() {
  return {
    tDepth: { value: null as THREE.Texture | null }, depthSize: { value: new THREE.Vector2(1, 1) },
    unproject: { value: new THREE.Vector4() }, perspective: { value: 1 }, pixelScale: { value: 1 },
  };
}
// Ray-traced running averages, drawn at once: the averages (RGBA), and the
// counts (RG: rays, carries).
function averagesBuffer(width: number, height: number) {
  const target = new THREE.WebGLRenderTarget(width, height, {
    type: THREE.HalfFloatType, format: THREE.RGBAFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
    depthBuffer: false, stencilBuffer: false, generateMipmaps: false, count: 2,
  });
  target.textures[1].format = THREE.RGFormat;
  return target;
}

function fullScreen(name: string, fragmentShader: string, uniforms: Record<string, THREE.IUniform>, defines: Record<string, number> = {}) {
  return new THREE.RawShaderMaterial({
    name, glslVersion: THREE.GLSL3, vertexShader: quadVertex, fragmentShader, uniforms, defines,
    depthTest: false, depthWrite: false, blending: THREE.NoBlending,
  });
}
// Linear view depth of the model surfaces.
function depthMaterial() {
  return new THREE.ShaderMaterial({
    name: 'OcclusionDepth',
    vertexShader: /* glsl */`
      #include <common>
      #include <batching_pars_vertex>
      varying float vDepth;
      void main() {
        #include <batching_vertex>
        #include <begin_vertex>
        #include <project_vertex>
        vDepth = -mvPosition.z;
      }`,
    fragmentShader: /* glsl */`
      varying float vDepth;
      void main() { gl_FragColor = vec4(vDepth, 0.0, 0.0, 1.0); }`,
    blending: THREE.NoBlending,
  });
}

type Buffers = {
  width: number; height: number;
  // Screen space: two running averages (the latest, and the one before: the
  // next frame's history, used meanwhile by the filter), made on first use.
  averages?: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];
  // The filtered result shown.
  shown: THREE.WebGLRenderTarget;
  // Ray-traced: each pixel's ray this frame (the normal, octahedral; how far
  // off its spot it starts, 0 for none and -1 once converged; the field's
  // occlusion, where its point is new; once resolved, the filter's
  // scratch), and its nearest hit; the running averages carried into this
  // frame (TracedHistory), and those it leaves (averagesBuffer).
  rays?: THREE.WebGLRenderTarget; hits?: THREE.WebGLRenderTarget;
  carried?: THREE.WebGLRenderTarget; traced?: THREE.WebGLRenderTarget;
  // Ray-traced: the filter's second scratch (its passes four apart come third).
  filtered?: THREE.WebGLRenderTarget;
  latest: 0 | 1;
  frames: number;
  // When the first frame of this key was drawn; whether it is final.
  started: number;
  done: boolean;
  key: number[] | null;
};

/** Ambient occlusion and the display conversion, as the last pass of an EffectComposer. */
export class OcclusionPass extends Pass {
  /** Occlusion in this frame (false: only the display conversion). */
  occlusion = true;
  quality: OcclusionQuality = 'still';
  strength = 0.5;
  /** A share of `strength`, while occlusion eases in. */
  fade = 1;
  /** In millimetres (Esper is millimetres). */
  radius = 7.5;
  /** Darkening curve on the visibility (XeGTAO's final power). */
  power = 2.2;
  /** Light bounced once off the surfaces about a crease, in their own colour
   * (0: none; 1: as much as their colour reflects). */
  bounce = 0;
  /** The occlusion traced through the surfaces themselves (DepthExtra
   * occlude), for a still view whose every surface can be: in place of the
   * screen-space search, refining over TRACED_FRAMES. */
  rayTraced = false;
  /** Device pixels per CSS pixel of this pass's frames. */
  pixelRatio = 1;
  /** The ray-traced occlusion's resolution against a still view's: 1, or
   * 0.5 on a graphics card too slow for it (a quarter of the rays), or
   * less while the view moves. */
  tracedScale = 1;
  /** Rays each ray-traced pixel adds in a still frame (createTracedRays):
   * so many frames' rays in one. */
  tracedRays = 1;
  /** Rays each traced pixel added in the last frame (none: it traced none). */
  lastRays = 0;
  /** One stage of this frame's to time on the graphics card (Stats → GPU
   * work by pass), under `label`: the depth, the carry, the rays (traced, or
   * screen space's samples), their resolve, the filter, the shadows or the
   * composite. The card times one stretch at a time, so each frame times
   * one stage (or the whole frame), the next frame another. */
  timing: { stage: OcclusionStage; label: string; timer: StageTimer } | null = null;
  /** The last ray-traced occlusion, carried into the next traced frame's
   * view; passes that share one carry it between them. */
  tracedHistory = new TracedHistory();
  /** 'occlusion' shows the occlusion alone; 'shadow' the cast shadows alone. */
  output: 'combined' | 'occlusion' | 'shadow' = 'combined';
  /** Writes light (the display's colour decoded) rather than the display's
   * colour: a render's samples (render-mode.ts), whose average is then the
   * antialiased pixel as light adds up. */
  linear = false;
  /** Keeps the still occlusion as it is once it is done (render-mode.ts):
   * frames composite it for their own view (the render's samples, each a
   * fraction of a pixel aside), its depth and shadows drawn for that view. */
  hold = false;
  /** Which of a render's samples a held frame is, and of how many: a room's
   * shadows are cast toward the sample's own part of each disc when the
   * render averages several, and as the view shows their first frame (each
   * disc whole, from its middle) when the sample stands alone. */
  holdSample = 0;
  holdSamples = 1;
  /** Whether the last frame cast shadows (one of a still view's, refining ones among them). */
  lastShadowCast = false;
  /** Asks for another frame while a still view's occlusion refines. */
  onRefine?: () => void;
  /** Surfaces drawn into the depth besides the meshes. */
  depthExtra?: DepthExtra;
  /** Cast shadows this frame (drawn by depthExtra.shadow), or none. */
  shadow: ShadowSettings | null = null;
  /** The clock refinement is timed with. */
  now = () => performance.now();

  private width = 1;
  private height = 1;
  private readonly depth: THREE.WebGLRenderTarget;
  private depthKey: number[] | null = null;
  // Ray-traced: the depth at the occlusion's own resolution, a depth pixel
  // to each occlusion pixel, still or moving (its rays leave from their
  // pixels' centres, where the averages are carried from); while the view
  // moves, the composite's too, a lighter pass (it brings the occlusion up by it).
  private coarseDepth: THREE.WebGLRenderTarget | null = null;
  private coarseKey: number[] | null = null;
  // The depth this frame's composite (and screen-space occlusion) reads.
  private viewDepth: THREE.WebGLRenderTarget;
  private readonly buffers: Partial<Record<OcclusionQuality, Buffers>> = {};
  private readonly key: number[] = [];
  private readonly tracedKey: number[] = [];
  // Traced averages of a size left behind, kept until a traced frame has
  // carried them into the new one (resizing a target loses what it holds).
  private retired: THREE.WebGLRenderTarget | null = null;
  private readonly noise = noiseTexture();
  private readonly depthMaterial = depthMaterial();
  private readonly occlusionMaterials: Record<OcclusionQuality, THREE.RawShaderMaterial>;
  private readonly denoiseMaterial: THREE.RawShaderMaterial;
  private readonly resolveMaterial: THREE.RawShaderMaterial;
  private readonly reprojectMaterial: THREE.RawShaderMaterial;
  private readonly compositeMaterial: THREE.RawShaderMaterial;
  private readonly quad = new THREE.Mesh(new THREE.BufferGeometry(), undefined);
  private readonly quadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly clearColor = new THREE.Color();
  // The ray-traced occlusion's view, set each frame.
  private readonly traced = { unproject: new THREE.Vector4(), depthSize: new THREE.Vector2(), bufferSize: new THREE.Vector2() };
  // Cast shadows: how much of the light each depth pixel sees (one to one
  // with the depth the composite reads), and the view, scene and light it
  // was drawn for (a still view's frames reuse it).
  private shadowTarget: THREE.WebGLRenderTarget | null = null;
  private shadowKey: number[] | null = null;
  private readonly shadowKeyNow: number[] = [];
  private readonly shadowCones: ShadowCone[] = [];
  // What the display reads of them (shadowResolveFragment), and how many
  // frames of this view are in it: the first, then SHADOW_REFINE more while a
  // room's lights cast.
  private shadowKept: THREE.WebGLRenderTarget | null = null;
  private shadowFrames = 0;
  // When the last still frame of shadows was drawn, how many refining frames
  // in a row have come slowly since, and whether this rest has had enough.
  private shadowDrawn = 0;
  private shadowSlow = 0;
  private shadowEnough = false;
  // When the view last moved (or a light was being moved), and whether the last frame's shadows were ones to refine.
  private shadowMoved = -Infinity;
  private shadowRefines = false;
  private readonly shadowRefined: ShadowCone[] = [];
  private readonly shadowResolve: THREE.RawShaderMaterial;
  private readonly shadowAverage: THREE.RawShaderMaterial;
  private readonly shadowUpsample: THREE.RawShaderMaterial;
  // While the view moves (and the occlusion has no lighter depth of its
  // own), shadows start from a depth at half the resolution each way.
  private shadowDepth: THREE.WebGLRenderTarget | null = null;
  private shadowDepthKey: number[] | null = null;
  /** A refining frame's resolution each way against the view's (SHADOW_REFINE_SCALE; 1: the view's own). */
  shadowRefineScale = SHADOW_REFINE_SCALE;
  // The smaller depth the refining frames are cast from, what they are cast into, and the scene and view it shows.
  private refineDepth: THREE.WebGLRenderTarget | null = null;
  private refineTarget: THREE.WebGLRenderTarget | null = null;
  private refineDepthKey: number[] | null = null;
  private toneMapping: THREE.ToneMapping | null = null;
  private outputColorSpace: string | null = null;

  constructor(readonly scene: THREE.Scene, public camera: THREE.Camera, readonly objects: readonly THREE.Object3D[]) {
    super();
    this.depth = this.viewDepth = depthTarget();
    const occlusion = (quality: OcclusionQuality) => fullScreen(`Occlusion (${quality})`, occlusionFragment, {
      ...viewUniforms(), tHistory: { value: null }, tNoise: { value: this.noise }, aoSize: { value: new THREE.Vector2(1, 1) },
      radius: { value: 0.3 }, maxRadius: { value: 64 }, noiseOffset: { value: new THREE.Vector2() }, blend: { value: 1 },
    }, { SLICES: SAMPLING[quality].slices, STEPS: SAMPLING[quality].steps });
    this.occlusionMaterials = { still: occlusion('still'), moving: occlusion('moving') };
    this.denoiseMaterial = fullScreen('OcclusionDenoise', denoiseFragment, {
      tOcclusion: { value: null }, tCounts: { value: null }, aoSize: { value: new THREE.Vector2(1, 1) }, stride: { value: 1 },
      centerWeight: { value: 1 }, mode: { value: 0 }, last: { value: 0 }, aoPixelScale: { value: 1 }, perspective: { value: 1 },
    });
    this.shadowResolve = fullScreen('ShadowResolve', shadowResolveFragment, { tDiscs: { value: null }, tDiscsMore: { value: null } });
    // (A refining frame: averaged into the room's lights' part by a constant, the key's part left.)
    this.shadowAverage = fullScreen('ShadowAverage', shadowResolveFragment, this.shadowResolve.uniforms);
    this.shadowAverage.blending = THREE.CustomBlending; this.shadowAverage.blendEquation = THREE.AddEquation;
    this.shadowAverage.blendSrc = THREE.ConstantAlphaFactor; this.shadowAverage.blendDst = THREE.OneMinusConstantAlphaFactor;
    this.shadowAverage.blendSrcAlpha = THREE.ZeroFactor; this.shadowAverage.blendDstAlpha = THREE.OneFactor;
    this.shadowUpsample = fullScreen('ShadowUpsample', shadowUpsampleFragment, { tDiscs: { value: null }, tDiscsMore: { value: null }, tDepth: { value: null }, tDepthLow: { value: null } });
    this.shadowUpsample.blending = THREE.CustomBlending; this.shadowUpsample.blendEquation = THREE.AddEquation;
    this.shadowUpsample.blendSrc = THREE.ConstantAlphaFactor; this.shadowUpsample.blendDst = THREE.OneMinusConstantAlphaFactor;
    this.shadowUpsample.blendSrcAlpha = THREE.ZeroFactor; this.shadowUpsample.blendDstAlpha = THREE.OneFactor;
    this.resolveMaterial = fullScreen('OcclusionResolve', resolveFragment, {
      tRays: { value: null }, tHits: { value: null }, tAverage: { value: null }, tCounts: { value: null }, tDepth: { value: this.depth.texture },
      aoSize: { value: new THREE.Vector2(1, 1) }, depthSize: { value: new THREE.Vector2(1, 1) },
      maxRays: { value: TRACED_FRAMES },
    });
    this.reprojectMaterial = fullScreen('OcclusionReproject', reprojectFragment, {
      ...viewUniforms(), tAverage: { value: null }, tCounts: { value: null }, aoSize: { value: new THREE.Vector2(1, 1) },
      historySize: { value: new THREE.Vector2(1, 1) }, toPrevious: { value: new THREE.Matrix4() }, previousProjection: { value: new THREE.Matrix4() },
      previousPixelScale: { value: 1 }, previousPerspective: { value: 1 }, hasHistory: { value: 0 },
      moved: { value: 0 }, refresh: { value: 1 }, maxRays: { value: TRACED_FRAMES },
    });
    this.compositeMaterial = fullScreen('OcclusionComposite', compositeFragment, {
      ...viewUniforms(), tColor: { value: null }, tOcclusion: { value: null }, aoSize: { value: new THREE.Vector2(1, 1) },
      aoPixelScale: { value: 1 }, occlusion: { value: 1 }, coarse: { value: 0 }, strength: { value: 0.5 }, power: { value: 2.2 }, bounce: { value: 0 },
      showOcclusion: { value: 0 }, showShadow: { value: 0 }, linearOut: { value: 0 }, toneMappingExposure: { value: 1 },
      tShadow: { value: null }, shadowOn: { value: 0 }, shadowStrength: { value: 0 },
    });
    // One triangle covering the view, as three's FullScreenQuad draws.
    this.quad.geometry.setAttribute('position', new THREE.Float32BufferAttribute([-1, 3, 0, -1, -1, 0, 3, -1, 0], 3));
    this.quad.geometry.setAttribute('uv', new THREE.Float32BufferAttribute([0, 2, 0, 0, 2, 0], 2));
    this.quad.frustumCulled = false;
  }

  /** How many frames the shown still occlusion adds up (at most REFINE_FRAMES, or TRACED_FRAMES ray-traced). */
  get refined(): number { return this.buffers.still?.frames ?? 0; }
  /** Whether the still occlusion is done refining (by its frames or its time). */
  get settled(): boolean { return this.buffers.still?.done ?? false; }

  /**
   * Forgets everything drawn so far (the graphics card's context was lost:
   * each buffer comes back empty): the next frame draws its depth, its
   * occlusion and its shadows anew, whatever the view.
   */
  reset() {
    this.depthKey = this.coarseKey = this.shadowKey = this.shadowDepthKey = this.refineDepthKey = null;
    this.shadowFrames = 0; this.shadowSlow = 0; this.shadowEnough = false;
    for (const quality of ['still', 'moving'] as const) {
      const buffers = this.buffers[quality];
      if (buffers) { buffers.key = null; buffers.frames = 0; buffers.done = false; }
    }
    this.tracedHistory.average = this.tracedHistory.counts = this.tracedHistory.key = null;
  }

  setSize(width: number, height: number) {
    this.width = Math.max(1, Math.floor(width)); this.height = Math.max(1, Math.floor(height));
    this.depth.setSize(this.width, this.height);
    this.depthKey = this.coarseKey = this.shadowKey = this.shadowDepthKey = this.refineDepthKey = null;
    for (const quality of ['still', 'moving'] as const) if (this.buffers[quality]) this.buffersFor(quality);
  }

  /** Compile every program this pass draws with, so its first frames do not stall. */
  warm(renderer: THREE.WebGLRenderer) {
    this.updateOutput(renderer);
    for (const material of [this.occlusionMaterials.still, this.occlusionMaterials.moving, this.denoiseMaterial, this.resolveMaterial, this.reprojectMaterial, this.shadowResolve, this.compositeMaterial]) {
      this.quad.material = material; renderer.compile(this.quad, this.quadCamera);
    }
  }

  render(renderer: THREE.WebGLRenderer, writeBuffer: THREE.WebGLRenderTarget, readBuffer: THREE.WebGLRenderTarget) {
    const autoClear = renderer.autoClear;
    renderer.autoClear = false;
    try {
      let shown: Buffers | null = null;
      this.lastRays = 0; this.lastShadowCast = false;
      // Float targets are drawable on nearly every WebGL 2 device; without
      // them, frames go without occlusion rather than wrong.
      const floats = renderer.extensions?.has('EXT_color_buffer_float') !== false;
      const shadowing = !!this.shadow && this.shadow.strength > 0 && !!this.depthExtra?.shadow && floats;
      const held = this.hold && this.quality === 'still' ? this.buffers.still : undefined;
      if (this.occlusion && floats && held?.done) {
        // Held: this view's depth (none other's: never reused), the occlusion as it is.
        shown = held; this.viewDepth = this.depth;
        timedStage(this.timing, 'depth', () => this.renderDepth(renderer)); this.depthKey = null;
      } else if (this.occlusion && floats) {
        const buffers = shown = this.buffersFor(this.quality);
        const traced = this.rayTraced && !!this.depthExtra?.occlude;
        const extra = [this.width, this.height, this.radius, traced ? 1 : 0];
        this.depthExtra?.key(extra);
        const key = sceneKey(this.camera, this.objects, extra, this.key);
        // Ray-traced, the last traced frame's averages carry into this view
        // while what they depend on besides the view is the same.
        let continues = false;
        if (traced) {
          const surfaces = [this.radius];
          this.depthExtra?.key(surfaces);
          sceneKey(this.camera, this.objects, surfaces, this.tracedKey, false);
          continues = !!this.tracedHistory.average && sameKey(this.tracedHistory.key, this.tracedKey);
        }
        const still = this.quality === 'still', now = this.now();
        const [refineFrames, refineMs] = traced ? [TRACED_FRAMES, TRACED_MS] : [REFINE_FRAMES, REFINE_MS];
        if (!sameKey(buffers.key, key)) {
          buffers.key = key.slice(); buffers.frames = 0; buffers.started = now; buffers.done = false;
        } else if (!buffers.done && now - buffers.started >= refineMs) buffers.done = true;
        // Ray-traced, its own depth, at its own resolution, still or moving:
        // each pixel's point lies at the pixel's centre, where the next frame
        // carries its averages from. (Points read from the view's finer depth
        // lay off their pixels' centres, and each still frame carried the
        // averages that fraction of a pixel aside: over a rest's frames they
        // slid across the surface, or gathered into blocks.)
        if (traced) {
          const coarse = this.coarseDepth ??= depthTarget();
          if (coarse.width !== buffers.width || coarse.height !== buffers.height) { coarse.setSize(buffers.width, buffers.height); this.coarseKey = null; }
          if (!sameKey(this.coarseKey, key)) { timedStage(this.timing, 'depth', () => this.renderDepth(renderer, coarse)); this.coarseKey = key.slice(); }
        }
        // The composite reads the depth too: it must be this key's, even when
        // the occlusion is reused (frames of the other quality may have drawn
        // another). Ray-traced while moving, the occlusion's own (a lighter pass).
        if (traced && !still) this.viewDepth = this.coarseDepth!;
        else {
          this.viewDepth = this.depth;
          if (!sameKey(this.depthKey, key)) { timedStage(this.timing, 'depth', () => this.renderDepth(renderer)); this.depthKey = key.slice(); }
        }
        if (!buffers.done) {
          // Ray-traced at rest, tracedRays frames' rays in one; the filter after the last.
          const rays = traced && still ? Math.max(1, Math.min(this.tracedRays, refineFrames - buffers.frames)) : 1;
          for (let ray = 0; ray < rays; ray++) {
            this.renderOcclusion(renderer, buffers, buffers.frames, continues || ray > 0, ray === rays - 1);
            buffers.frames++;
          }
          if (traced) this.lastRays = rays;
          buffers.done = !still || buffers.frames >= refineFrames;
        }
        if (!buffers.done) this.onRefine?.();
      }
      // (Timed inside, around the cast alone: a frame that reuses its shadows times nothing.)
      if (shadowing) this.renderShadow(renderer, !!shown);
      timedStage(this.timing, 'composite', () => this.composite(renderer, writeBuffer, readBuffer, shown, shadowing));
    } finally { renderer.autoClear = autoClear; }
  }

  dispose() {
    this.depth.dispose(); this.coarseDepth?.dispose(); this.retired?.dispose(); this.shadowTarget?.dispose(); this.shadowKept?.dispose(); this.shadowDepth?.dispose(); this.refineDepth?.dispose(); this.refineTarget?.dispose(); this.noise.dispose(); this.quad.geometry.dispose(); this.depthMaterial.dispose();
    for (const material of [this.occlusionMaterials.still, this.occlusionMaterials.moving, this.denoiseMaterial, this.resolveMaterial, this.reprojectMaterial, this.shadowResolve, this.shadowAverage, this.shadowUpsample, this.compositeMaterial]) material.dispose();
    for (const buffers of Object.values(this.buffers)) for (const target of this.targetsOf(buffers)) target.dispose();
  }

  // A quality's buffers at their size now (ray-traced, still or moving, at
  // tracedScale of a still view's); a change of size starts its occlusion
  // over (a ray-traced one carries it, TracedHistory).
  private buffersFor(quality: OcclusionQuality): Buffers {
    const scale = this.rayTraced ? occlusionScale(this.width, this.height, this.pixelRatio, 'still') * this.tracedScale
      : occlusionScale(this.width, this.height, this.pixelRatio, quality);
    const width = Math.max(1, Math.round(this.width * scale)), height = Math.max(1, Math.round(this.height * scale));
    let buffers = this.buffers[quality];
    if (!buffers) {
      buffers = this.buffers[quality] = { width, height, shown: occlusionBuffer(width, height, THREE.RGFormat), latest: 0, frames: 0, started: 0, done: false, key: null };
    } else if (buffers.width !== width || buffers.height !== height) {
      buffers.width = width; buffers.height = height;
      if (buffers.traced && this.tracedHistory.average === buffers.traced.textures[0]) {
        this.retired?.dispose(); this.retired = buffers.traced; buffers.traced = undefined;
      }
      for (const target of this.targetsOf(buffers)) target.setSize(width, height);
      buffers.key = null; buffers.frames = 0; buffers.done = false;
    }
    return buffers;
  }
  private targetsOf(buffers: Buffers): THREE.WebGLRenderTarget[] {
    return [...buffers.averages ?? [], buffers.shown, buffers.rays, buffers.hits, buffers.carried, buffers.traced, buffers.filtered].filter((target): target is THREE.WebGLRenderTarget => !!target);
  }

  // The view's projection as the shaders read it, with a depth (the view's, by default).
  private setView(uniforms: Record<string, THREE.IUniform>, depth = this.viewDepth) {
    const p = this.camera.projectionMatrix.elements, perspective = p[11] === -1;
    uniforms.tDepth.value = depth.texture;
    (uniforms.depthSize.value as THREE.Vector2).set(depth.width, depth.height);
    (uniforms.unproject.value as THREE.Vector4).set(1 / p[0], 1 / p[5], perspective ? p[8] / p[0] : -p[12] / p[0], perspective ? p[9] / p[5] : -p[13] / p[5]);
    uniforms.perspective.value = perspective ? 1 : 0;
    uniforms.pixelScale.value = 2 / (p[5] * depth.height);
  }

  private renderDepth(renderer: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget = this.viewDepth) {
    const scene = this.scene, background = scene.background, override = scene.overrideMaterial;
    const clearAlpha = renderer.getClearAlpha();
    renderer.getClearColor(this.clearColor);
    // Only surfaces occlude: lines and points are left out.
    const hidden: THREE.Object3D[] = [];
    for (const object of this.objects) {
      const thin = object as THREE.Object3D & { isLine?: boolean; isPoints?: boolean };
      if ((thin.isLine || thin.isPoints) && object.visible) { hidden.push(object); object.visible = false; }
    }
    try {
      scene.background = null; scene.overrideMaterial = this.depthMaterial;
      renderer.setRenderTarget(target);
      renderer.setClearColor(0x000000, 0); renderer.clear(true, true, false);
      renderer.render(scene, this.camera);
      this.depthExtra?.draw(renderer, this.camera);
    } finally {
      scene.background = background; scene.overrideMaterial = override;
      renderer.setClearColor(this.clearColor, clearAlpha);
      for (const object of hidden) object.visible = true;
    }
  }

  private renderOcclusion(renderer: THREE.WebGLRenderer, buffers: Buffers, frames: number, continues = false, filter = true) {
    const quality = this.quality, still = quality === 'still';
    if (this.rayTraced && this.depthExtra?.occlude) {
      const { width, height } = buffers, camera = this.camera, last = this.tracedHistory, depth = this.coarseDepth!;
      const rays = buffers.rays ??= occlusionBuffer(width, height, THREE.RGBAFormat);
      const hits = buffers.hits ??= occlusionBuffer(width, height, THREE.RedFormat);
      const carried = buffers.carried ??= averagesBuffer(width, height);
      const traced = buffers.traced ??= averagesBuffer(width, height);
      // The last traced frame's averages, carried into this view.
      const reproject = this.reprojectMaterial.uniforms;
      this.setView(reproject, depth);
      reproject.tAverage.value = continues ? last.average : null; reproject.tCounts.value = continues ? last.counts : null;
      (reproject.aoSize.value as THREE.Vector2).set(width, height);
      (reproject.historySize.value as THREE.Vector2).copy(last.size);
      (reproject.toPrevious.value as THREE.Matrix4).multiplyMatrices(last.view, camera.matrixWorld);
      (reproject.previousProjection.value as THREE.Matrix4).copy(last.projection);
      const q = last.projection.elements;
      reproject.previousPixelScale.value = 2 / (q[5] * last.size.y);
      reproject.previousPerspective.value = q[11] === -1 ? 1 : 0;
      reproject.hasHistory.value = continues ? 1 : 0;
      // Into another view, or another size, a carry, which blends a little;
      // from a coarser history (a moving view's), as many as refresh it at
      // rest: it lacks the detail a still view's pixels can show.
      reproject.moved.value = !continues ? 0 : last.size.x < width * .75 ? TRACED_CARRIES
        : last.view.equals(camera.matrixWorldInverse) && last.projection.equals(camera.projectionMatrix) && last.size.x === width && last.size.y === height ? 0 : 1;
      reproject.refresh.value = still ? 1 : 0; reproject.maxRays.value = TRACED_FRAMES;
      timedStage(this.timing, 'carry', () => this.draw(renderer, this.reprojectMaterial, carried));
      const p = camera.projectionMatrix.elements, perspective = p[11] === -1;
      this.traced.unproject.set(1 / p[0], 1 / p[5], perspective ? p[8] / p[0] : -p[12] / p[0], perspective ? p[9] / p[5] : -p[13] / p[5]);
      this.traced.depthSize.set(depth.width, depth.height); this.traced.bufferSize.set(width, height);
      const inputs: TracedInputs = {
        depth: depth.texture, depthSize: this.traced.depthSize, bufferSize: this.traced.bufferSize, unproject: this.traced.unproject,
        perspective: perspective ? 1 : 0, input: carried.texture, frame: last.frame, radius: this.radius * RADIUS_MULTIPLIER * TRACED_REACH,
        share: still ? 1 : TRACED_MOVING_SHARE,
      };
      renderer.getClearColor(this.clearColor);
      const clearAlpha = renderer.getClearAlpha(), occlude = this.depthExtra.occlude.bind(this.depthExtra);
      timedStage(this.timing, 'rays', () => {
        try {
          // Each pixel's ray, set up by the surface it lies on (none: 0).
          renderer.setRenderTarget(rays); renderer.setClearColor(0x000000, 1); renderer.clear(true, false, false);
          occlude(renderer, camera, 'setup', inputs);
          // Its nearest hit over every surface it passes, as openness (none: 1).
          renderer.setRenderTarget(hits); renderer.setClearColor(0xffffff, 1); renderer.clear(true, false, false);
          inputs.input = rays.texture;
          occlude(renderer, camera, 'trace', inputs);
        } finally { renderer.setClearColor(this.clearColor, clearAlpha); }
      });
      const resolve = this.resolveMaterial.uniforms;
      resolve.tRays.value = rays.texture; resolve.tHits.value = hits.texture; resolve.tDepth.value = depth.texture;
      resolve.tAverage.value = carried.textures[0]; resolve.tCounts.value = carried.textures[1];
      (resolve.aoSize.value as THREE.Vector2).set(width, height);
      (resolve.depthSize.value as THREE.Vector2).set(depth.width, depth.height);
      resolve.maxRays.value = TRACED_FRAMES;
      timedStage(this.timing, 'resolve', () => this.draw(renderer, this.resolveMaterial, traced));
      // What the next traced frame carries into its view.
      last.average = traced.textures[0]; last.counts = traced.textures[1];
      last.size.set(width, height); last.view.copy(camera.matrixWorldInverse); last.projection.copy(camera.projectionMatrix);
      last.key = this.tracedKey.slice(); last.frame = (last.frame + 1) % 4096;
      // (Carried now: what a resize left behind can go.)
      this.retired?.dispose(); this.retired = null;
      // (The rays, resolved, are the filter's scratch.)
      if (filter) timedStage(this.timing, 'filter', () => this.denoise(renderer, buffers, frames, traced, rays, traced.textures[1]));
      return;
    }
    const averages = buffers.averages ??= [occlusionBuffer(buffers.width, buffers.height, THREE.RGFormat), occlusionBuffer(buffers.width, buffers.height, THREE.RGFormat)];
    const history = averages[buffers.latest], next = averages[1 - buffers.latest];
    const material = this.occlusionMaterials[quality], uniforms = material.uniforms;
    this.setView(uniforms);
    uniforms.tHistory.value = history.texture;
    (uniforms.aoSize.value as THREE.Vector2).set(buffers.width, buffers.height);
    uniforms.radius.value = this.radius * RADIUS_MULTIPLIER;
    // A radius wider than a fifth of the view costs cache misses, not detail.
    uniforms.maxRadius.value = 0.2 * Math.min(this.width, this.height);
    const [x, y] = still ? noiseOffset(frames) : [0, 0];
    (uniforms.noiseOffset.value as THREE.Vector2).set(x, y);
    uniforms.blend.value = 1 / (frames + 1);
    timedStage(this.timing, 'rays', () => this.draw(renderer, material, next));
    buffers.latest = buffers.latest === 0 ? 1 : 0;
    timedStage(this.timing, 'filter', () => this.denoise(renderer, buffers, frames, next, history));
  }

  // Two filter passes (neighbours, then neighbours two apart), from the
  // running average just drawn (`next`) into the shown result, through the
  // last frame's (`history`, free again). The more frames a still view holds,
  // the less noise is left and the less they blur: a screen-space frame
  // already sums many directions, so its blur fades with the square of the
  // frames; a ray-traced pixel's blur follows its own noise (its rays,
  // `counts`, and their spread), and keeps what differs by more than it.
  private denoise(renderer: THREE.WebGLRenderer, buffers: Buffers, frames: number, next: THREE.WebGLRenderTarget, history: THREE.WebGLRenderTarget, counts?: THREE.Texture) {
    const p = this.camera.projectionMatrix.elements, denoise = this.denoiseMaterial.uniforms;
    (denoise.aoSize.value as THREE.Vector2).set(buffers.width, buffers.height);
    denoise.aoPixelScale.value = 2 / (p[5] * buffers.height);
    denoise.perspective.value = p[11] === -1 ? 1 : 0;
    // Ray-traced, by each pixel's own noise (its rays, their spread), and a
    // third pass, four apart: the noise of a pixel's first rays is wider than
    // a pass two apart reaches (where it is gone, the pass leaves it be).
    denoise.tCounts.value = counts ?? null;
    const settled = frames + 1;
    const passes: [number, number, THREE.WebGLRenderTarget, THREE.WebGLRenderTarget][] = counts
      ? [[1, 1, next, history], [2, 1, history, buffers.filtered ??= occlusionBuffer(buffers.width, buffers.height, THREE.RGBAFormat)], [4, 1, buffers.filtered, buffers.shown]]
      : [[1, 0.35, next, history], [2, 0.8, history, buffers.shown]];
    for (const [stride, weight, source, target] of passes) {
      denoise.tOcclusion.value = source.texture; denoise.stride.value = stride;
      denoise.mode.value = !counts ? 0 : source === next ? 1 : 2;
      denoise.last.value = counts && target === buffers.shown ? 1 : 0;
      denoise.centerWeight.value = weight * settled * settled;
      this.draw(renderer, this.denoiseMaterial, target);
    }
  }

  // Cast shadows (ShadowSettings) into their buffer, one to one with the
  // depth they start from: at rest the view's own (the occlusion's, when it
  // drew it this frame); while moving a lighter one, the occlusion's when it
  // traces while moving, else half the resolution each way (the composite
  // brings them up). Unless the view, the scene and the light are as they
  // were for the last, when it is reused as it is.
  private renderShadow(renderer: THREE.WebGLRenderer, occluded: boolean) {
    // (A light being moved is drawn as a moving view is: lighter, each frame.)
    // (A render's samples too, so a drag stays light in a render: the render starts over when the light is let go.)
    // A view only just at rest keeps its moving shadows of a room's lights a moment longer (SHADOW_REST_MS),
    // asking for frames until the full cast is due; a render's sample never waits.
    const s = this.shadow!, time = this.now(), resting = this.quality === 'still' && !s.quick;
    if (!resting) this.shadowMoved = time;
    const waiting = resting && !this.hold && time - this.shadowMoved < SHADOW_REST_MS && s.cones.some(cone => cone.light > 0);
    const still = resting && !waiting;
    if (waiting) this.onRefine?.();
    let depth: THREE.WebGLRenderTarget, drawnFor: number[] | null;
    if (occluded && (still ? this.viewDepth === this.depth : this.viewDepth === this.coarseDepth)) {
      depth = this.viewDepth; drawnFor = depth === this.depth ? this.depthKey : this.coarseKey;
    } else {
      const extra = [-2, 0];
      this.depthExtra?.key(extra);
      if (still) {
        depth = this.depth;
        extra.push(this.width, this.height);
        const key = sceneKey(this.camera, this.objects, extra, this.key);
        if (!sameKey(this.depthKey, key)) { this.renderDepth(renderer, depth); this.depthKey = key.slice(); }
        drawnFor = this.depthKey;
      } else {
        depth = this.shadowDepth ??= depthTarget();
        const width = Math.max(1, Math.round(this.width * MOVING_SHADOW)), height = Math.max(1, Math.round(this.height * MOVING_SHADOW));
        if (depth.width !== width || depth.height !== height) { depth.setSize(width, height); this.shadowDepthKey = null; }
        extra.push(width, height);
        const key = sceneKey(this.camera, this.objects, extra, this.key);
        if (!sameKey(this.shadowDepthKey, key)) { this.renderDepth(renderer, depth); this.shadowDepthKey = key.slice(); }
        drawnFor = this.shadowDepthKey;
      }
    }
    const target = this.shadowTarget ??= shadowTarget(true);
    const kept = this.shadowKept ??= new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType, format: THREE.RGBAFormat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
      depthBuffer: false, stencilBuffer: false, generateMipmaps: false,
    });
    if (target.width !== depth.width || target.height !== depth.height) { target.setSize(depth.width, depth.height); kept.setSize(depth.width, depth.height); this.shadowKey = null; }
    // (Fewer of a room's discs while the view moves: they are traced every frame then.)
    const cones = still ? s.cones : movingCones(s.cones, this.shadowCones);
    const key = this.shadowKeyNow;
    key.length = 0;
    key.push(...(drawnFor ?? [NaN]), s.floor ? 1 : 0, s.floorY, s.sharesVersion, depth.width, depth.height);
    this.depthExtra?.shadowKey?.(key);
    for (const cone of cones) key.push(cone.direction.x, cone.direction.y, cone.direction.z, cone.radius, cone.light, cone.part);
    if (!sameKey(this.shadowKey, key)) { this.shadowKey = key.slice(); this.shadowFrames = 0; this.shadowSlow = 0; this.shadowEnough = false; }
    // A still view's shadows of a room's lights are refined over the frames
    // after its first (SHADOW_REFINE). A render's sample (held: each a
    // fraction of a pixel aside, averaged by the render) is one such frame,
    // the key's shadow with it: the samples refine the shadows between them.
    const refines = still && cones.some(cone => cone.light > 0 && !!cone.samples);
    this.shadowRefines = refines && !this.hold;
    // Refining is for a graphics card with time to spare: each frame of it
    // costs about what the first did. Where two in a row come slowly
    // (SHADOW_REFINE_SLOW_MS apart or more), the rest keeps the mean it has.
    // (One that waited for a program to be built is none of them.)
    if (refines && !this.hold && this.shadowFrames > 0 && !this.shadowEnough) {
      if (time - this.shadowDrawn > SHADOW_REFINE_SLOW_MS && this.depthExtra?.timed?.() !== false) { if (++this.shadowSlow >= 2) this.shadowEnough = true; }
      else this.shadowSlow = 0;
    }
    const frames = refines && !this.hold && !this.shadowEnough ? 1 + SHADOW_REFINE : refines && !this.hold ? Math.max(1, this.shadowFrames) : 1;
    if (this.shadowFrames >= frames) return;
    this.shadowDrawn = time;
    const frame = this.shadowFrames, sampled = refines && (this.hold ? this.holdSamples > 1 : frame > 0);
    const traced = sampled ? this.refinedCones(cones, this.hold ? this.holdSample : frame - 1) : cones;
    this.lastShadowCast = true;
    // A refining frame of the view's own (not a render's sample) is cast
    // smaller (shadowRefineScale), from a depth of that size drawn once for
    // this view, and brought up to the view's size as it is averaged in.
    const lighter = sampled && !this.hold && this.shadowRefineScale < 1;
    let from = depth, into = target;
    const p = this.camera.projectionMatrix.elements, perspective = p[11] === -1;
    this.traced.unproject.set(1 / p[0], 1 / p[5], perspective ? p[8] / p[0] : -p[12] / p[0], perspective ? p[9] / p[5] : -p[13] / p[5]);
    renderer.getClearColor(this.clearColor);
    const clearAlpha = renderer.getClearAlpha();
    // Timed where the shadow stage is the one this frame times (Stats): the
    // cast and its resolve, a refining frame under a label of its own (with
    // the smaller depth drawn for it, which is the shadows' alone).
    const timing = this.timing?.stage === 'shadow' ? this.timing : null;
    timing?.timer.begin(still && frame > 0 ? `${timing.label} refining` : timing.label);
    try {
      if (lighter) {
        from = this.refineDepth ??= depthTarget();
        into = this.refineTarget ??= shadowTarget(false);
        const width = Math.max(1, Math.round(depth.width * this.shadowRefineScale)), height = Math.max(1, Math.round(depth.height * this.shadowRefineScale));
        if (from.width !== width || from.height !== height) { from.setSize(width, height); into.setSize(width, height); this.refineDepthKey = null; }
        const extra = [-2, 0];
        this.depthExtra?.key(extra);
        extra.push(width, height);
        const sized = sceneKey(this.camera, this.objects, extra, this.key);
        if (!sameKey(this.refineDepthKey, sized)) { this.renderDepth(renderer, from); this.refineDepthKey = sized.slice(); }
      }
      this.traced.depthSize.set(from.width, from.height);
      try {
        // Lit everywhere by every disc of light (a value each, in two textures), but where a surface's shapes shade it (MIN).
        renderer.setRenderTarget(into); renderer.setClearColor(0xffffff, 1); renderer.clear(true, false, false);
        this.depthExtra!.shadow!(renderer, this.camera, {
          ...s, cones: traced, skipKey: frame > 0, depth: from.texture, depthSize: this.traced.depthSize, unproject: this.traced.unproject, perspective: perspective ? 1 : 0,
        });
      } finally { renderer.setClearColor(this.clearColor, clearAlpha); }
      // Into what the display reads: the first frame as it is; each one after
      // averaged into the room's lights' part (the mean of all so far), a
      // smaller one brought up to the view's size along its edges.
      const resolve = lighter ? this.shadowUpsample : frame > 0 ? this.shadowAverage : this.shadowResolve;
      resolve.uniforms.tDiscs.value = into.textures[0]; resolve.uniforms.tDiscsMore.value = into.textures[1];
      if (lighter) { resolve.uniforms.tDepth.value = depth.texture; resolve.uniforms.tDepthLow.value = from.texture; }
      if (frame > 0) resolve.blendAlpha = 1 / (frame + 1);
      this.draw(renderer, resolve, kept);
    } finally { timing?.timer.end(); }
    this.shadowFrames = frame + 1;
    if (this.shadowFrames < frames) this.onRefine?.();
  }

  /** How far a resting view's shadows of a room's lights have been refined:
   * `frames` of `of` refining frames drawn (none to draw: 0 of 0), and
   * whether they were stopped for coming slowly (SHADOW_REFINE_SLOW_MS). */
  get shadowRefinement(): { frames: number; of: number; stopped: boolean } {
    return this.shadowRefines ? { frames: Math.max(0, this.shadowFrames - 1), of: SHADOW_REFINE, stopped: this.shadowEnough } : { frames: 0, of: 0, stopped: false };
  }

  /** A refining frame's discs: each of a room's lights' toward the `index`th
   * direction of its part of the light (the view's frame, into the world),
   * narrower; the key as it is. */
  private refinedCones(cones: ShadowCone[], index: number): ShadowCone[] {
    const out = this.shadowRefined;
    for (let i = 0; i < cones.length; i++) {
      const cone = cones[i], refined = out[i] ??= { direction: new THREE.Vector3(), radius: 0, light: 0, part: 0 };
      refined.light = cone.light; refined.part = cone.part;
      const samples = cone.light > 0 ? cone.samples : null, count = samples ? Math.floor(samples.length / 3) : 0;
      if (!count) { refined.direction.copy(cone.direction); refined.radius = cone.radius; continue; }
      const o = (index % count) * 3;
      refined.direction.set(samples![o], samples![o + 1], samples![o + 2]).transformDirection(this.camera.matrixWorld);
      refined.radius = cone.radius * SHADOW_REFINE_NARROW;
    }
    out.length = cones.length;
    return out;
  }

  private composite(renderer: THREE.WebGLRenderer, writeBuffer: THREE.WebGLRenderTarget, readBuffer: THREE.WebGLRenderTarget, shown: Buffers | null, shadowing = false) {
    this.updateOutput(renderer);
    const uniforms = this.compositeMaterial.uniforms;
    this.setView(uniforms);
    uniforms.tColor.value = readBuffer.texture;
    uniforms.occlusion.value = shown ? 1 : 0;
    uniforms.coarse.value = shown && this.viewDepth !== this.depth ? 1 : 0;
    uniforms.shadowOn.value = shadowing ? 1 : 0;
    uniforms.tShadow.value = shadowing ? this.shadowKept!.texture : null;
    uniforms.shadowStrength.value = shadowing ? this.shadow!.strength : 0;
    if (shown) {
      uniforms.tOcclusion.value = shown.shown.texture;
      (uniforms.aoSize.value as THREE.Vector2).set(shown.width, shown.height);
      uniforms.aoPixelScale.value = 2 / (this.camera.projectionMatrix.elements[5] * shown.height);
    }
    uniforms.strength.value = this.strength * this.fade; uniforms.power.value = this.power; uniforms.bounce.value = this.bounce;
    uniforms.showOcclusion.value = this.output === 'occlusion' ? 1 : 0;
    uniforms.showShadow.value = this.output === 'shadow' ? 1 : 0;
    // (Encoded for the display or not, the decoding is exact: light only where asked.)
    uniforms.linearOut.value = this.linear && THREE.ColorManagement.getTransfer(renderer.outputColorSpace) === THREE.SRGBTransfer ? 1 : 0;
    uniforms.toneMappingExposure.value = renderer.toneMappingExposure;
    if (this.renderToScreen) this.draw(renderer, this.compositeMaterial, null);
    else {
      renderer.setRenderTarget(writeBuffer);
      if (this.clear) renderer.clear(renderer.autoClearColor, renderer.autoClearDepth, renderer.autoClearStencil);
      this.quad.material = this.compositeMaterial; renderer.render(this.quad, this.quadCamera);
    }
  }

  // Tone mapping and colour space as the renderer outputs them (as OutputPass).
  private updateOutput(renderer: THREE.WebGLRenderer) {
    if (this.toneMapping === renderer.toneMapping && this.outputColorSpace === renderer.outputColorSpace) return;
    this.toneMapping = renderer.toneMapping; this.outputColorSpace = renderer.outputColorSpace;
    const defines: Record<string, string> = {};
    if (THREE.ColorManagement.getTransfer(this.outputColorSpace) === THREE.SRGBTransfer) defines.SRGB_TRANSFER = '';
    const toneMapping = TONE_MAPPINGS.find(([value]) => value === this.toneMapping);
    if (toneMapping) defines[toneMapping[1]] = '';
    this.compositeMaterial.defines = defines;
    this.compositeMaterial.needsUpdate = true;
  }

  private draw(renderer: THREE.WebGLRenderer, material: THREE.Material, target: THREE.WebGLRenderTarget | null) {
    renderer.setRenderTarget(target);
    this.quad.material = material;
    renderer.render(this.quad, this.quadCamera);
  }
}
