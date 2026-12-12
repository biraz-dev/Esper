import * as THREE from 'three';
import { DEFAULT_STUDIO, studioLight, type Studio, type StudioLight } from './ceramic';
import type { EnvironmentMap } from './environment-map';

// The scene's key light, the first that casts shadows: the matcap's own. A
// matcap is a picture of a lit ball, indexed by the normal seen from the eye,
// so its brightest spot is where the light comes from (in view space). The
// light ball (light-controls.ts) turns and scales the matcaps, and the shadow
// light turns with them: the shading and the shadows agree. (An environment's
// own lights cast shadows too: environment-map.ts findLights.)

/** A light of the studio besides the key (the fill, the rim). */
export type StudioLightSettings = {
  on: boolean;
  /** Its place on the ball (x right, y up): within the ball it is in front;
   * on the ring around it (out to BACK_LIMIT) it is behind, the farther out
   * the farther round (a rim light). */
  x: number; y: number;
  /** Its strength, 0 to 2 (1: as strong as the key at its start). */
  intensity: number;
  /** -1 cool to 1 warm. */
  warmth: number;
  /** Its diameter, in degrees: a larger light gives broader, softer highlights. */
  size: number;
};

/** Settings of the light and its shadows, as stored. */
export type LightSettings = {
  /** Whether the light is on at all: off, it casts no shadows and the matcaps show as they are drawn. */
  on: boolean;
  /** The matcaps' turn about the view axis, counterclockwise on screen, in radians. */
  rotation: number;
  /** The matcaps' scale on the ball: above 1 the light spreads (flatter), below it tightens (punchier). */
  scale: number;
  /** The shadow light's distance from the ball's centre (0, from the eye, to near 1, grazing);
   * null: where the matcap's key light shows. */
  elevation: number | null;
  shadow: boolean;
  /** The light's angular diameter, in degrees: 0 casts sharp shadows, more softer ones. */
  size: number;
  /** How much of the key's light a shadow takes away, 0 to 1 (1: all of it,
   * a true shadow, as dark as the rest of the studio leaves it). */
  strength: number;
  /** Whether the light stays fixed in the world (else it turns with the view, as the matcap does). */
  pinned: boolean;
  /** The pinned light's direction in the world (toward it). */
  world: [number, number, number] | null;
  /** The key light's strength (0 to 2) and warmth (-1 cool to 1 warm); its
   * place is the ball's and its size the shadows'. */
  keyIntensity: number;
  keyWarmth: number;
  fill: StudioLightSettings;
  rim: StudioLightSettings;
  /** The environment ceramic surfaces reflect and are lit by: 'simple' (a
   * sky and floor), a bundled one, or 'custom' (an image loaded). */
  environment: string;
  /** Its strength (0 to 2) and its turn about its vertical (degrees). */
  environmentStrength: number;
  environmentTurn: number;
  /** Whether it stays put in the world as the view turns (its vertical the
   * world's: its reflections and light move over the forms as the camera
   * does, its shadows keep their place), else follows the view, as a matcap
   * does (its vertical the view's up). */
  environmentFixed: boolean;
  /** Whether the environment's own lights (its windows, its sky) cast shadows too, each as soft as it is wide. */
  roomShadows: boolean;
  /** Whether an environment lights the matcaps too (White, Studio Silver,
   * Gold and the clays baked in it, as ceramics are): else they keep their
   * drawn pictures, turned by the key. */
  matcapsInRoom: boolean;
};

export const DEFAULT_FILL: StudioLightSettings = { on: true, x: 0.8, y: 0.05, intensity: 0.18, warmth: -0.35, size: 30 };
export const DEFAULT_RIM: StudioLightSettings = { on: true, x: 0.99, y: 0.85, intensity: 0.5, warmth: -0.1, size: 20 };
export const DEFAULT_LIGHT: LightSettings = {
  on: true, rotation: 0, scale: 1, elevation: null, shadow: true, size: 8, strength: 1, pinned: false, world: null,
  keyIntensity: 1, keyWarmth: 0.1, fill: { ...DEFAULT_FILL }, rim: { ...DEFAULT_RIM },
  environment: 'simple', environmentStrength: 1, environmentTurn: 0, environmentFixed: false, roomShadows: true, matcapsInRoom: true,
};
/** The matcap's scale, at least and at most. */
export const MATCAP_SCALE: [number, number] = [0.5, 2];
/** The ball's rim the light keeps inside (a light exactly on it would graze everything). */
export const BALL_LIMIT = 0.95;
/** Largest angular diameter of the light, in degrees. */
export const LIGHT_SIZE_MAX = 30;
/** Largest diameter of the fill and the rim, in degrees. */
export const STUDIO_SIZE_MAX = 90;
/** How far out the ring around the ball reaches (the ball's radius is 1):
 * its outer edge is straight behind. */
export const BACK_LIMIT = 1.45;
const ENVIRONMENT_ID = /^[a-z][a-z0-9-]{0,31}$/;

const finite = (value: unknown, fallback: number) => typeof value === 'number' && Number.isFinite(value) ? value : fallback;
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** A fill or rim light's settings read back, each checked and kept in range. */
function parseStudioLight(value: unknown, fallback: StudioLightSettings): StudioLightSettings {
  const raw = value && typeof value === 'object' ? value as Partial<Record<keyof StudioLightSettings, unknown>> : {};
  let x = finite(raw.x, fallback.x), y = finite(raw.y, fallback.y);
  const r = Math.hypot(x, y);
  if (r > BACK_LIMIT) { x *= BACK_LIMIT / r; y *= BACK_LIMIT / r; }
  return {
    on: typeof raw.on === 'boolean' ? raw.on : fallback.on, x, y,
    intensity: clamp(finite(raw.intensity, fallback.intensity), 0, 2), warmth: clamp(finite(raw.warmth, fallback.warmth), -1, 1),
    size: clamp(finite(raw.size, fallback.size), 0, STUDIO_SIZE_MAX),
  };
}

/** Settings read back from storage, each field checked and kept in range. */
export function parseLight(text: string | null): LightSettings {
  let raw: Partial<Record<keyof LightSettings, unknown>> = {};
  try { const value = text ? JSON.parse(text) : null; if (value && typeof value === 'object') raw = value; } catch { /* Defaults. */ }
  let world: [number, number, number] | null = null;
  if (Array.isArray(raw.world) && raw.world.length === 3 && raw.world.every(v => typeof v === 'number' && Number.isFinite(v)) && Math.hypot(...raw.world as number[]) > 1e-6) {
    // A direction: kept as a unit vector (scaled first, so that a very long one neither overflows nor comes to nothing).
    const most = Math.max(...(raw.world as number[]).map(Math.abs)), scaled = (raw.world as number[]).map(v => v / most), length = Math.hypot(...scaled);
    world = scaled.map(v => v / length) as [number, number, number];
  }
  return {
    on: typeof raw.on === 'boolean' ? raw.on : DEFAULT_LIGHT.on,
    rotation: finite(raw.rotation, DEFAULT_LIGHT.rotation),
    scale: clamp(finite(raw.scale, DEFAULT_LIGHT.scale), ...MATCAP_SCALE),
    elevation: raw.elevation === null || raw.elevation === undefined ? null : clamp(finite(raw.elevation, 0.5), 0, BALL_LIMIT),
    shadow: typeof raw.shadow === 'boolean' ? raw.shadow : DEFAULT_LIGHT.shadow,
    size: clamp(finite(raw.size, DEFAULT_LIGHT.size), 0, LIGHT_SIZE_MAX),
    strength: clamp(finite(raw.strength, DEFAULT_LIGHT.strength), 0, 1),
    pinned: typeof raw.pinned === 'boolean' ? raw.pinned && !!world : DEFAULT_LIGHT.pinned,
    world,
    // (Absent from settings kept before the studio's lights: the defaults.)
    keyIntensity: clamp(finite(raw.keyIntensity, DEFAULT_LIGHT.keyIntensity), 0, 2),
    keyWarmth: clamp(finite(raw.keyWarmth, DEFAULT_LIGHT.keyWarmth), -1, 1),
    fill: parseStudioLight(raw.fill, DEFAULT_FILL), rim: parseStudioLight(raw.rim, DEFAULT_RIM),
    environment: typeof raw.environment === 'string' && ENVIRONMENT_ID.test(raw.environment) ? raw.environment : DEFAULT_LIGHT.environment,
    environmentStrength: clamp(finite(raw.environmentStrength, DEFAULT_LIGHT.environmentStrength), 0, 2),
    environmentTurn: ((finite(raw.environmentTurn, DEFAULT_LIGHT.environmentTurn) % 360) + 360) % 360,
    environmentFixed: typeof raw.environmentFixed === 'boolean' ? raw.environmentFixed : DEFAULT_LIGHT.environmentFixed,
    roomShadows: typeof raw.roomShadows === 'boolean' ? raw.roomShadows : DEFAULT_LIGHT.roomShadows,
    matcapsInRoom: typeof raw.matcapsInRoom === 'boolean' ? raw.matcapsInRoom : DEFAULT_LIGHT.matcapsInRoom,
  };
}

/** The direction (view space) toward a light at `(x, y)` on the ball or the
 * ring around it: within the ball, the normal facing it there (in front);
 * on the ring, behind, from the ball's edge (beside the work) round to
 * straight behind at BACK_LIMIT. */
export function ballToDirection(x: number, y: number): [number, number, number] {
  const r = Math.hypot(x, y);
  if (r <= 1) return [x, y, Math.sqrt(Math.max(0, 1 - r * r))];
  const angle = Math.PI / 2 * (1 + Math.min(1, (r - 1) / (BACK_LIMIT - 1))), side = Math.sin(angle) / r;
  return [x * side, y * side, Math.cos(angle)];
}

/** Where a direction (view space, unit) shows on the ball or its ring (ballToDirection's inverse). */
export function directionToBall([x, y, z]: [number, number, number]): { x: number; y: number } {
  const side = Math.hypot(x, y);
  if (z >= 0) return { x, y };
  if (side < 1e-9) return { x: BACK_LIMIT, y: 0 };
  const angle = Math.atan2(side, z), r = 1 + (angle / (Math.PI / 2) - 1) * (BACK_LIMIT - 1);
  return { x: x / side * r, y: y / side * r };
}

/** Where a light is, in a few words to follow "from": its direction in the
 * view (x right, y up, z toward the eye). */
export function whereabouts([x, y, z]: [number, number, number]): string {
  if (y > 0.85) return 'above';
  if (y < -0.85) return 'below';
  const side = x < -0.4 ? 'left' : x > 0.4 ? 'right' : '', height = y > 0.4 ? 'up' : y < -0.4 ? 'down' : '';
  const where = side
    ? `${height === 'up' ? 'upper ' : height === 'down' ? 'lower ' : ''}${side}`
    : height === 'up' ? 'above' : height === 'down' ? 'below' : '';
  if (z < -0.3) return where ? `behind, ${where}` : 'behind';
  return side ? `the ${where}` : where || 'in front';
}

/**
 * An environment's own lights in words (the Light sheet says what it found):
 * each one's breadth, where it is in the view and its share of the
 * environment's light, those that read alike said together; `strength` the
 * environment's (at none it gives no light).
 */
export function describeRoomLights(lights: { direction: [number, number, number]; light: { radius: number; share: number } }[], strength = 1, clipped = false): string {
  if (!(strength > 0)) return 'At 0% it gives no light.';
  // (An ordinary picture's lamps and sun are no brighter than white: said, since its lights are then its pale surfaces.)
  const note = clipped ? ' This picture\'s brightest parts are clipped to white: a lamp or the sun in it may be missing (a Radiance .hdr keeps them).' : '';
  if (!lights.length) return `Its light comes from all round: nothing in it is bright enough to cast shadows of its own.${note}`;
  const percent = (share: number) => `${Math.round(share * 100)}%`, alike = new Map<string, { size: string; where: string; shares: number[] }>();
  for (const { direction, light } of lights) {
    const degrees = light.radius * 180 / Math.PI, size = degrees < 6 ? 'small ' : degrees < 28 ? '' : degrees < 60 ? 'broad ' : 'very broad ';
    // (A light most of a hemisphere wide has a side, not a place; wider still, not even that.)
    const where = degrees >= ALL_ROUND ? 'all round' : degrees >= 60 ? side(direction) : whereabouts(direction);
    const entry = alike.get(size + where) ?? { size, where, shares: [] };
    entry.shares.push(light.share); alike.set(size + where, entry);
  }
  const counts = ['', 'a', 'two', 'three'];
  // (What the numbers are of is said once, with the first.)
  const each = [...alike.values()].map(({ size, where, shares }, k) => {
    const of = `${shares.map(percent).join(' and ')}${k ? '' : ' of its light'}`;
    return shares.length > 1 ? `${counts[shares.length] ?? shares.length} ${size}lights from ${where} (${of})` : `a ${size}light from ${where} (${of})`;
  });
  const list = each.length > 1 ? `${each.slice(0, -1).join(', ')} and ${each.at(-1)!}` : each[0];
  return `Its own ${lights.length > 1 ? 'lights' : 'light'}: ${list}. The rest comes from all round.${note}`;
}
/** A light this wide (its angular radius, degrees) comes from all round: it has no one place (nor a mark on the ball). */
export const ALL_ROUND = 80;
/** The side of the view a direction is on, at its plainest (a very broad light's). */
function side([x, y, z]: [number, number, number]): string {
  const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z);
  if (ay >= ax && ay >= az) return y > 0 ? 'above' : 'below';
  return ax >= az ? (x > 0 ? 'the right' : 'the left') : z > 0 ? 'in front' : 'behind';
}

/**
 * What the ceramic surfaces are lit by (ceramic.ts): the key where the ball
 * shows it, the fill and the rim where they are, and the environment
 * (`environment`: its map, null for the simple studio's sky and floor).
 * The light off, the simple studio as it starts.
 */
/**
 * How long a view that has stopped turning is given before an environment that stays put settles in full
 * (pictures baked on the processor, one after another): a view turned in strokes stops for a moment
 * between them, and settling there would hold the next stroke up.
 */
export const VIEW_REST_MS = 300;
/** How long a view last turned at `turnedAt` has still to wait at `now` before it has rested (0: it has). */
export function viewRestLeft(now: number, turnedAt: number, rest = VIEW_REST_MS): number {
  return Math.max(0, rest - (now - turnedAt));
}

export function studioOf(settings: LightSettings, key: { x: number; y: number }, environment: EnvironmentMap | null, camera?: THREE.Camera | null): Studio {
  if (!settings.on) return DEFAULT_STUDIO;
  const point = ballPoint(settings, key);
  const lights: StudioLight[] = [studioLight(ballToDirection(point.x, point.y), settings.keyIntensity, settings.keyWarmth, settings.size)];
  for (const light of [settings.fill, settings.rim]) {
    if (light.on && light.intensity > 0) lights.push(studioLight(ballToDirection(light.x, light.y), light.intensity, light.warmth, light.size));
  }
  // (Without an environment there is nothing to turn: the simple studio's sky is the same all round.)
  const studio: Studio = { lights, environment, strength: settings.environmentStrength, turn: environment ? settings.environmentTurn * Math.PI / 180 : 0 };
  // Staying put in the world: where the view stands in it (the camera's right, up and back).
  if (settings.environmentFixed && camera) { const e = camera.matrixWorld.elements; studio.view = [e[0], e[1], e[2], e[4], e[5], e[6], e[8], e[9], e[10]]; }
  return studio;
}

/**
 * Where a matcap's key light is, on the ball (x right, y up, each -1 to 1):
 * its picture's brightest spot once blurred (a broad lobe, not a small
 * specular glint), inside the ball. `data`: the picture's RGBA, rows from
 * the top.
 */
export function keyLightFrom(data: ArrayLike<number>, width: number, height: number): { x: number; y: number } {
  const n = 64, lum = new Float32Array(n * n), count = new Float32Array(n * n);
  for (let py = 0; py < height; py++) for (let px = 0; px < width; px++) {
    const i = (py * width + px) * 4, cell = Math.min(n - 1, Math.floor(py * n / height)) * n + Math.min(n - 1, Math.floor(px * n / width));
    lum[cell] += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]; count[cell]++;
  }
  for (let i = 0; i < lum.length; i++) lum[i] = count[i] ? lum[i] / count[i] : 0;
  // Two passes of a five-wide box blur each way: about a tenth of the ball.
  const scratch = new Float32Array(n * n);
  for (let pass = 0; pass < 4; pass++) {
    const along = pass % 2 === 0, [from, to] = pass % 2 === 0 ? [lum, scratch] : [scratch, lum];
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      let sum = 0, weight = 0;
      for (let k = -2; k <= 2; k++) {
        const xx = along ? x + k : x, yy = along ? y : y + k;
        if (xx < 0 || yy < 0 || xx >= n || yy >= n) continue;
        sum += from[yy * n + xx]; weight++;
      }
      to[y * n + x] = sum / weight;
    }
  }
  const at = (i: number) => ({ x: 2 * ((i % n) + 0.5) / n - 1, y: 1 - 2 * (Math.floor(i / n) + 0.5) / n });
  let best = -1, peak = -Infinity;
  for (let i = 0; i < lum.length; i++) {
    const { x, y } = at(i);
    if (Math.hypot(x, y) < 0.9 && lum[i] > peak) { peak = lum[i]; best = i; }
  }
  if (best < 0) return { x: 0, y: 0 };
  // The peak's own place, between cells: the centroid of those near its height about it.
  const centre = at(best);
  let sx = 0, sy = 0, sw = 0;
  for (let i = 0; i < lum.length; i++) {
    const { x, y } = at(i), w = lum[i] - 0.99 * peak;
    if (w > 0 && Math.hypot(x - centre.x, y - centre.y) < 0.15) { sx += x * w; sy += y * w; sw += w; }
  }
  return sw > 0 ? { x: sx / sw, y: sy / sw } : centre;
}

/** The light's place on the ball: the key light turned by the matcaps'
 * rotation, as far from the centre as `elevation` says (or as the scaled
 * matcap shows it), within the rim. */
export function ballPoint(settings: LightSettings, key: { x: number; y: number }): { x: number; y: number } {
  const angle = Math.atan2(key.y, key.x) + settings.rotation;
  const radius = Math.min(settings.elevation ?? Math.hypot(key.x, key.y) * settings.scale, BALL_LIMIT);
  return { x: radius * Math.cos(angle), y: radius * Math.sin(angle) };
}

/** Settings with the light moved to (x, y) on the ball: the matcaps turn with it. */
export function moveOnBall(settings: LightSettings, key: { x: number; y: number }, x: number, y: number): LightSettings {
  const radius = Math.hypot(x, y);
  const rotation = radius > 1e-6 ? Math.atan2(y, x) - Math.atan2(key.y, key.x) : settings.rotation;
  // (Within one turn either way, so it stays readable.)
  const turned = Math.atan2(Math.sin(rotation), Math.cos(rotation));
  return { ...settings, rotation: turned, elevation: Math.min(radius, BALL_LIMIT) };
}

/** The view-space direction toward a light at (x, y) on the ball (the normal facing it there). */
export function ballDirection(point: { x: number; y: number }, out = new THREE.Vector3()): THREE.Vector3 {
  return out.set(point.x, point.y, Math.sqrt(Math.max(0, 1 - point.x * point.x - point.y * point.y))).normalize();
}

/**
 * Where the light is in the world (a unit vector toward it): turned with the
 * view, as the matcap is, or pinned.
 */
export function worldLight(settings: LightSettings, key: { x: number; y: number }, camera: THREE.Camera, out = new THREE.Vector3()): THREE.Vector3 {
  if (settings.pinned && settings.world) return out.fromArray(settings.world).normalize();
  return ballDirection(ballPoint(settings, key), out).transformDirection(camera.matrixWorld);
}

/** Where a pinned light shows on the ball from this view (its view-space x and y), and whether it faces the eye. */
export function pinnedOnBall(world: THREE.Vector3, camera: THREE.Camera): { x: number; y: number; front: boolean } {
  const view = world.clone().transformDirection(camera.matrixWorldInverse);
  const radius = Math.hypot(view.x, view.y), scale = radius > BALL_LIMIT ? BALL_LIMIT / radius : 1;
  return { x: view.x * scale, y: view.y * scale, front: view.z >= 0 };
}

/**
 * A matcap's picture turned by `rotation` and scaled by `scale` about its
 * centre, from its original `source` (RGBA, rows from the top) into `out`:
 * each pixel of the ball takes the colour its normal reads once turned back
 * and scaled down, bilinearly; past the original ball's rim, the rim's.
 */
export function transformMatcap(source: ArrayLike<number>, out: Uint8ClampedArray, width: number, height: number, rotation: number, scale: number) {
  transformMatcaps([source], [out], width, height, rotation, scale);
}

/**
 * Several matcaps of one size turned and scaled together (transformMatcap's
 * pictures, byte for byte): where each pixel reads from is worked out once
 * for them all.
 */
export function transformMatcaps(sources: ArrayLike<number>[], outs: Uint8ClampedArray[], width: number, height: number, rotation: number, scale: number) {
  const c = Math.cos(rotation), s = Math.sin(rotation), inverse = 1 / scale, count = sources.length;
  // (Within this the turned point is inside the rim for certain: its distance is not needed.)
  const limit = 1 - 1 / width, inside = limit * limit * (1 - 1e-9);
  for (let py = 0; py < height; py++) {
    const ny = 1 - 2 * (py + 0.5) / height;
    for (let px = 0; px < width; px++) {
      const nx = 2 * (px + 0.5) / width - 1, o = (py * width + px) * 4;
      // Past the ball (the picture's corners, never read): as it was.
      if (nx * nx + ny * ny > 1) {
        for (let n = 0; n < count; n++) { const source = sources[n], out = outs[n]; out[o] = source[o]; out[o + 1] = source[o + 1]; out[o + 2] = source[o + 2]; out[o + 3] = source[o + 3]; }
        continue;
      }
      // Turned back by the rotation: the picture turns forward.
      let lx = (c * nx + s * ny) * inverse, ly = (-s * nx + c * ny) * inverse;
      if (lx * lx + ly * ly > inside) {
        const r = Math.hypot(lx, ly);
        if (r > limit) { lx *= limit / r; ly *= limit / r; }
      }
      const fx = (lx + 1) / 2 * width - 0.5, fy = (1 - ly) / 2 * height - 0.5;
      const x0 = Math.max(0, Math.min(width - 1, Math.floor(fx))), y0 = Math.max(0, Math.min(height - 1, Math.floor(fy)));
      const x1 = Math.min(width - 1, x0 + 1), y1 = Math.min(height - 1, y0 + 1);
      const tx = Math.min(1, Math.max(0, fx - x0)), ty = Math.min(1, Math.max(0, fy - y0)), sy = 1 - ty;
      const ia = (y0 * width + x0) * 4, ib = (y0 * width + x1) * 4, id = (y1 * width + x0) * 4, ie = (y1 * width + x1) * 4;
      for (let n = 0; n < count; n++) {
        const source = sources[n], out = outs[n];
        let a = source[ia], b = source[ib], d = source[id], e = source[ie];
        out[o] = (a + (b - a) * tx) * sy + (d + (e - d) * tx) * ty;
        a = source[ia + 1]; b = source[ib + 1]; d = source[id + 1]; e = source[ie + 1];
        out[o + 1] = (a + (b - a) * tx) * sy + (d + (e - d) * tx) * ty;
        a = source[ia + 2]; b = source[ib + 2]; d = source[id + 2]; e = source[ie + 2];
        out[o + 2] = (a + (b - a) * tx) * sy + (d + (e - d) * tx) * ty;
        a = source[ia + 3]; b = source[ib + 3]; d = source[id + 3]; e = source[ie + 3];
        out[o + 3] = (a + (b - a) * tx) * sy + (d + (e - d) * tx) * ty;
      }
    }
  }
}

/**
 * The matcaps, turned and scaled in place: each texture's canvas is drawn
 * again from its original picture (kept the first time), and uploaded. The
 * textures are shared by every material that shows them (cloned materials
 * keep their texture), the GPU display's included. Matcaps made later (a
 * ceramic's) join with `add`, and leave with `remove`.
 */
export function createMatcapTransform(textures: THREE.CanvasTexture[] = []) {
  type Picture = { data: Uint8ClampedArray; width: number; height: number };
  const originals = new Map<THREE.CanvasTexture, Picture>();
  let rotation = 0, scale = 1;
  // A canvas's picture as it is drawn now.
  const read = (texture: THREE.CanvasTexture): Picture => {
    const canvas = texture.image as HTMLCanvasElement, context = canvas.getContext('2d')!;
    return { data: context.getImageData(0, 0, canvas.width, canvas.height).data.slice(), width: canvas.width, height: canvas.height };
  };
  const draw = (texture: THREE.CanvasTexture) => {
    const { data, width, height } = originals.get(texture)!, canvas = texture.image as HTMLCanvasElement, context = canvas.getContext('2d')!;
    const image = context.createImageData(width, height);
    if (rotation === 0 && scale === 1) image.data.set(data); else transformMatcap(data, image.data, width, height, rotation, scale);
    context.putImageData(image, 0, 0);
    texture.needsUpdate = true;
  };
  for (const texture of textures) if (!originals.has(texture)) originals.set(texture, read(texture));
  // Matcaps another hand draws for now (an environment's bake): left as they
  // are, their own pictures kept for when they are let go.
  const held = new Set<THREE.CanvasTexture>();
  // Matcaps not yet drawn at the turn and scale set last (nothing showed them while a light moved).
  const waiting = new Set<THREE.CanvasTexture>();
  return {
    /** The key light of a texture's original picture. */
    keyLight(texture: THREE.CanvasTexture) { const { data, width, height } = originals.get(texture) ?? read(texture); return keyLightFrom(data, width, height); },
    /**
     * Turns and scales the matcaps, if either changed: every one, or only
     * those in `only` (the ones something shows, while a light moves); the
     * rest wait for a call without it, or one that names them. True when any
     * was drawn.
     */
    set(nextRotation: number, nextScale: number, only?: Set<THREE.Texture>) {
      const changed = nextRotation !== rotation || nextScale !== scale;
      if (!changed && !waiting.size) return false;
      rotation = nextRotation; scale = nextScale;
      const now: THREE.CanvasTexture[] = [];
      for (const texture of originals.keys()) {
        // (One held is drawn as it then is when let go.)
        if (held.has(texture)) continue;
        if (changed) waiting.add(texture);
        if (waiting.has(texture) && (!only || only.has(texture))) { now.push(texture); waiting.delete(texture); }
      }
      if (rotation === 0 && scale === 1) { for (const texture of now) draw(texture); return now.length > 0; }
      // Those of one size are turned together (where each pixel reads from is worked out once).
      const sizes = new Map<string, { texture: THREE.CanvasTexture; picture: Picture; image: ImageData }[]>();
      for (const texture of now) {
        const picture = originals.get(texture)!, image = (texture.image as HTMLCanvasElement).getContext('2d')!.createImageData(picture.width, picture.height), size = `${picture.width} ${picture.height}`;
        sizes.set(size, [...(sizes.get(size) ?? []), { texture, picture, image }]);
      }
      for (const group of sizes.values()) {
        transformMatcaps(group.map(entry => entry.picture.data), group.map(entry => entry.image.data), group[0].picture.width, group[0].picture.height, rotation, scale);
        for (const { texture, image } of group) { (texture.image as HTMLCanvasElement).getContext('2d')!.putImageData(image, 0, 0); texture.needsUpdate = true; }
      }
      return now.length > 0;
    },
    /**
     * Leaves a matcap's canvas to another hand (ceramic-materials.ts bakes it
     * in an environment's light): it is not drawn here until released. Its
     * own picture is kept, so the key's place is still read from it.
     */
    hold(texture: THREE.CanvasTexture) { if (originals.has(texture)) held.add(texture); },
    /** Draws a held matcap's own picture again, turned and scaled as the others are. */
    release(texture: THREE.CanvasTexture) { if (held.delete(texture) && originals.has(texture)) { draw(texture); waiting.delete(texture); } },
    /**
     * Takes a matcap in, or gives one it has a new picture: `data` (RGBA, its
     * canvas's size, rows from the top), else its canvas as drawn now. It is
     * drawn turned and scaled as the others are.
     */
    add(texture: THREE.CanvasTexture, data?: Uint8ClampedArray) {
      const canvas = texture.image as HTMLCanvasElement;
      if (data && data.length !== canvas.width * canvas.height * 4) throw new RangeError('A matcap\'s picture must fill its canvas');
      originals.set(texture, data ? { data, width: canvas.width, height: canvas.height } : read(texture));
      if (data || rotation !== 0 || scale !== 1) draw(texture);
      waiting.delete(texture);
    },
    /** Lets a matcap go (it keeps its canvas as drawn). */
    remove(texture: THREE.CanvasTexture) { originals.delete(texture); held.delete(texture); waiting.delete(texture); },
    /** Whether a matcap is turned with the others. */
    has(texture: THREE.CanvasTexture) { return originals.has(texture); },
  };
}
export type MatcapTransform = ReturnType<typeof createMatcapTransform>;
