// Ceramic materials: a clay body's colour and finish, a clear glaze over it,
// or a metal, baked into a lit-sphere picture (a matcap) that every display
// path already shades with: the GPU display, the meshes, the light ball
// (which turns the pictures with the light), shadows, occlusion and renders.
//
// The picture is a sphere seen from the eye (view space), lit as in a small
// studio: a large key light up and to the left (where the White matcap's is,
// so the cast shadows agree), a cool fill from the right, a rim light from
// behind and an environment of sky and floor that glossy surfaces reflect.
// Light is added up in linear colour, with a GGX highlight for the body, a
// sharper one for the glaze (a clear coat that lets less of what is below
// through at grazing angles) and Fresnel-weighted reflections, then tone
// mapped and encoded as sRGB. A lustre is a thin film over it all, its
// reflection coloured by interference (the colours of a soap film), which
// shift with the angle it is seen at.

import { diffuseLight, lightDiffuse, panoramaPlace, reflectedAt, reflectedLight, roughnessLevel, roughnessShare, type EnvironmentLight, type EnvironmentMap } from './environment-map';

/** A ceramic surface, as kept with an object (and in its project). */
export type CeramicSettings = {
  /** The body's colour (clay, underglaze, slip, oxide, or the metal's), `#rrggbb`. */
  color: string;
  /** 0: raw and matte (bisque, oxide), ½: satin (wax, burnish), 1: glossy. */
  finish: number;
  /** A clear glossy glaze over the body, 0 to 1. */
  glaze: number;
  /** 0: clay; 1: metal (gilding wax, plating, overglaze gold). */
  metal: number;
  /** A lustre's thin film fired over the surface, 0 to 1: iridescent alone
   * (mother-of-pearl), a metal's lustre with Metal (gold, platinum, copper). */
  lustre: number;
};

/** Where a starting point sits in the sheet. */
export type CeramicFamily = 'glaze' | 'clay' | 'metal';
export const CERAMIC_FAMILIES: readonly { id: CeramicFamily; name: string }[] = [
  { id: 'glaze', name: 'Glazes' }, { id: 'clay', name: 'Clay and its finishes' }, { id: 'metal', name: 'Metal, lustre and overglaze' },
];
export type CeramicPreset = CeramicSettings & { id: string; name: string; family: CeramicFamily; note: string };

/** Starting points, after the surfaces a studio potter reaches for. */
export const CERAMIC_PRESETS: readonly CeramicPreset[] = [
  { id: 'gloss', name: 'Glossy glaze', family: 'glaze', note: 'A saturated commercial glaze, glossy', color: '#2f5fd0', finish: 0.85, glaze: 1, metal: 0, lustre: 0 },
  { id: 'celadon', name: 'Celadon', family: 'glaze', note: 'Pale grey-green, glassy', color: '#9cc2ae', finish: 0.85, glaze: 1, metal: 0, lustre: 0 },
  { id: 'underglaze-clear', name: 'Underglaze, clear coat', family: 'glaze', note: 'A matte underglaze under a clear glossy glaze', color: '#d4512f', finish: 0.25, glaze: 1, metal: 0, lustre: 0 },
  { id: 'underglaze-wax', name: 'Underglaze, waxed', family: 'clay', note: 'Raw underglaze, a wax finish over it', color: '#d4512f', finish: 0.45, glaze: 0, metal: 0, lustre: 0 },
  { id: 'iron-oxide', name: 'Red iron oxide', family: 'clay', note: 'A dry oxide wash, fired in oxidation', color: '#8b3b24', finish: 0.08, glaze: 0, metal: 0, lustre: 0 },
  { id: 'terracotta', name: 'Burnished terracotta', family: 'clay', note: 'Red earthenware, burnished before firing', color: '#c2643d', finish: 0.6, glaze: 0, metal: 0, lustre: 0 },
  { id: 'raw', name: 'Raw clay', family: 'clay', note: 'Bisque: matte and dry', color: '#d9cfc0', finish: 0, glaze: 0, metal: 0, lustre: 0 },
  { id: 'encaustic', name: 'Encaustic', family: 'clay', note: 'Pigmented wax on fired clay', color: '#c8a46a', finish: 0.5, glaze: 0.3, metal: 0, lustre: 0 },
  { id: 'gilding', name: 'Gilding wax', family: 'metal', note: 'A satin metallic wax', color: '#d6aa45', finish: 0.5, glaze: 0, metal: 1, lustre: 0 },
  { id: 'copper', name: 'Copper plate', family: 'metal', note: 'Electroplated copper, polished', color: '#c8714a', finish: 0.75, glaze: 0, metal: 1, lustre: 0 },
  { id: 'gold-lustre', name: 'Gold lustre', family: 'metal', note: 'Gold lustre or overglaze bright gold: a mirror-thin film fired over the glaze', color: '#e3bb57', finish: 1, glaze: 0, metal: 1, lustre: 0.25 },
  { id: 'platinum-lustre', name: 'Platinum lustre', family: 'metal', note: 'Platinum or palladium lustre over the glaze', color: '#d2d6da', finish: 1, glaze: 0, metal: 1, lustre: 0.2 },
  { id: 'copper-lustre', name: 'Copper lustre', family: 'metal', note: 'A reduction lustre: coppery gold, purple and blue where it turns away', color: '#b0603a', finish: 0.95, glaze: 0.5, metal: 0.85, lustre: 0.45 },
  { id: 'pearl-lustre', name: 'Mother-of-pearl', family: 'metal', note: 'A pearl lustre over a white glaze: iridescent', color: '#efebe2', finish: 0.95, glaze: 1, metal: 0, lustre: 1 },
];

export const DEFAULT_CERAMIC: CeramicSettings = { color: '#d9cfc0', finish: 0, glaze: 0, metal: 0, lustre: 0 };
/**
 * The matcaps as surfaces an environment can light (ceramic-materials.ts
 * adopt): in an environment each of the five lit matcaps is baked from its
 * stand-in, so White is the grey ball beside a light probe and Studio Silver
 * its mirror ball. The matte three are matched to their drawn pictures: in
 * the simple studio each bakes to its drawn picture's mean brightness
 * (White 157, Red Clay 62, Green Clay 77 of 255), so choosing an environment
 * changes the light, not the material. The two metals show the environment
 * itself and have no such match.
 */
export const MATCAP_STAND_INS = {
  white: { color: '#a1a1a1', finish: 0.25, glaze: 0, metal: 0, lustre: 0 },
  chrome: { color: '#e6e6e6', finish: 1, glaze: 0, metal: 1, lustre: 0 },
  gold: { color: '#f2b043', finish: 0.6, glaze: 0, metal: 1, lustre: 0 },
  redClay: { color: '#7d2f21', finish: 0.3, glaze: 0, metal: 0, lustre: 0 },
  greenClay: { color: '#4d5439', finish: 0.3, glaze: 0, metal: 0, lustre: 0 },
} as const satisfies Record<string, CeramicSettings>;
/** A matcap an environment can light (MATCAP_STAND_INS). */
export type LitMatcap = keyof typeof MATCAP_STAND_INS;

// (To the slider's step, a hundredth: the settings a key names are the ones baked.)
const unit = (value: unknown, fallback: number) => typeof value === 'number' && Number.isFinite(value) ? Math.round(Math.min(1, Math.max(0, value)) * 100) / 100 : fallback;
const HEX = /^#[0-9a-f]{6}$/;

/** Settings read back (a project, the clipboard, storage), each field checked
 * and kept in range (to a hundredth); null when there are none. */
export function parseCeramic(value: unknown): CeramicSettings | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Partial<Record<keyof CeramicSettings, unknown>>;
  const color = typeof raw.color === 'string' && HEX.test(raw.color.toLowerCase()) ? raw.color.toLowerCase() : DEFAULT_CERAMIC.color;
  return {
    color, finish: unit(raw.finish, DEFAULT_CERAMIC.finish), glaze: unit(raw.glaze, DEFAULT_CERAMIC.glaze),
    metal: unit(raw.metal, DEFAULT_CERAMIC.metal), lustre: unit(raw.lustre, DEFAULT_CERAMIC.lustre),
  };
}

/** Two settings that bake the same picture have the same key (to the slider's step). */
export function ceramicKey(settings: CeramicSettings): string {
  const step = (value: number) => Math.round(value * 100);
  return `${settings.color}|${step(settings.finish)}|${step(settings.glaze)}|${step(settings.metal)}|${step(settings.lustre)}`;
}

type Vec = [number, number, number];
const normalize = (v: Vec): Vec => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const toLinear = (c: number) => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
const toSRGB = (c: number) => c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;

/** The colour `#rrggbb` as linear RGB. */
export function linearColor(hex: string): Vec {
  const n = parseInt(hex.slice(1), 16);
  return [toLinear(((n >> 16) & 255) / 255), toLinear(((n >> 8) & 255) / 255), toLinear((n & 255) / 255)];
}

/** A light of the studio: toward it (view space, unit), its colour times its
 * strength (linear), and its angular radius in radians: the size of the
 * softbox it stands for (a larger light's highlight is broader and softer). */
export type StudioLight = { direction: Vec; color: Vec; radius: number };
/**
 * What a ceramic is lit by: up to three lights and an environment, a
 * prefiltered panorama (environment-map.ts; null: the simple studio's sky
 * and floor), turned about its vertical by `turn` (radians) and scaled by
 * `strength`. The lights are in view space: they follow the camera. So does
 * the environment, unless `view` says where the camera stands in it: its
 * right, up and back in the world (nine numbers; light.ts studioOf), the
 * environment then staying put in the world as the view turns.
 */
export type Studio = { lights: StudioLight[]; environment: EnvironmentMap | null; strength: number; turn: number; view?: readonly number[] | null };

// A view direction in the environment's own frame: nine numbers, a row for
// each of its axes (studioFrame). Kept for the studio asked of last: a bake
// asks once a pixel.
let framed: Studio | null = null, frame = Float64Array.of(1, 0, 0, 0, 1, 0, 0, 0, 1);
/** What takes a view direction into the environment's frame (a row for each
 * of its x, y and z): the view's place in the world, where the environment
 * stays put in it, then the environment's turn about its vertical. A studio
 * is not changed once made (a new one is). */
export function studioFrame(studio: Studio): Float64Array {
  if (studio !== framed) {
    const c = Math.cos(studio.turn), s = Math.sin(studio.turn), v = studio.view;
    // (A direction's place in the world: x of the camera's right, y of its up, z of its back.)
    const wx = v ? [v[0], v[3], v[6]] : [1, 0, 0], wy = v ? [v[1], v[4], v[7]] : [0, 1, 0], wz = v ? [v[2], v[5], v[8]] : [0, 0, 1];
    frame = Float64Array.of(
      c * wx[0] - s * wz[0], c * wx[1] - s * wz[1], c * wx[2] - s * wz[2],
      wy[0], wy[1], wy[2],
      s * wx[0] + c * wz[0], s * wx[1] + c * wz[1], s * wx[2] + c * wz[2]);
    framed = studio;
  }
  return frame;
}

/** A light's colour for a warmth from -1 (cool, about 12 000 K) through 0
 * (daylight, 6500 K) to 1 (warm, about 3500 K), linear, of luminance 1. */
export function warmthColor(warmth: number): Vec {
  const t = 65 * 2 ** (-0.9 * Math.min(1, Math.max(-1, warmth)));
  // (Tanner Helland's fit of a black body's colour, in sRGB.)
  const r = t <= 66 ? 255 : 329.698727446 * (t - 60) ** -0.1332047592;
  const g = t <= 66 ? 99.4708025861 * Math.log(t) - 161.1195681661 : 288.1221695283 * (t - 60) ** -0.0755148492;
  const b = t >= 66 ? 255 : t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  const linear = [r, g, b].map(c => toLinear(Math.min(255, Math.max(0, c)) / 255)) as Vec;
  const luminance = 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
  return linear.map(c => c / luminance) as Vec;
}
/** A light of strength 1: the simple studio's key. */
export const LIGHT_UNIT = 2.32;
/** A studio light from its direction, strength, warmth and size (its diameter in degrees). */
export function studioLight(direction: Vec, strength: number, warmth: number, size: number): StudioLight {
  return { direction: normalize(direction), color: warmthColor(warmth).map(c => c * strength * LIGHT_UNIT) as Vec, radius: Math.max(0, size) * Math.PI / 360 };
}

/** Whether two studios light a surface alike: the same lights, environment, strength, turn and place of the view in it. */
export function sameStudio(a: Studio, b: Studio): boolean {
  if (a === b) return true;
  if (a.environment !== b.environment || a.strength !== b.strength || a.turn !== b.turn || a.lights.length !== b.lights.length) return false;
  if (!a.view !== !b.view || (a.view && b.view && !a.view.every((v, k) => v === b.view![k]))) return false;
  return a.lights.every((light, i) => {
    const other = b.lights[i];
    return light.radius === other.radius && light.direction.every((v, k) => v === other.direction[k]) && light.color.every((v, k) => v === other.color[k]);
  });
}

/** The simple studio's key light: where the White matcap's is (materials.ts), so shadows agree. */
const KEY: Vec = normalize([-0.4, 0.6, 0.69]);
/** The simple studio: a large key up and to the left, a broad cool fill from
 * the right, a rim light from behind, a soft sky above and a warm floor. */
export const DEFAULT_STUDIO: Studio = {
  lights: [studioLight(KEY, 1, 0.1, 8), studioLight([0.8, 0.05, 0.6], 0.18, -0.35, 30), studioLight([0.35, 0.3, -0.88], 0.5, -0.1, 20)],
  environment: null, strength: 1, turn: 0,
};
/** The simple studio's sky and floor a direction sees, into `out`. `blur` (0
 * to 1) widens it, as a rough surface sees it: a mirror sees the horizon
 * between sky and floor sharply, a rough surface their blend. */
function skyAndFloor(dy: number, blur: number, out: Float64Array) {
  const soft = blur * blur, sky = Math.min(1, Math.max(0, dy * (0.5 + 1.5 * (1 - soft)) + 0.5)), t = sky * sky * (3 - 2 * sky);
  // The sky's gradient flattens toward its mean as the surface roughens.
  const r = 0.18 + (0.62 - 0.18) * t, g = 0.15 + (0.66 - 0.15) * t, b = 0.13 + (0.74 - 0.13) * t;
  out[0] = r + (0.4 - r) * soft; out[1] = g + (0.4 - g) * soft; out[2] = b + (0.43 - b) * soft;
}
/** The light a surface of `roughness` reflects from direction `(dx, dy, dz)`, into `out`. */
function reflected(studio: Studio, dx: number, dy: number, dz: number, roughness: number, out: Float64Array) {
  const m = studioFrame(studio);
  if (studio.environment) reflectedLight(studio.environment, m[0] * dx + m[1] * dy + m[2] * dz, m[3] * dx + m[4] * dy + m[5] * dz, m[6] * dx + m[7] * dy + m[8] * dz, roughness, out);
  else skyAndFloor(m[3] * dx + m[4] * dy + m[5] * dz, roughness, out);
  for (let i = 0; i < 3; i++) out[i] *= studio.strength;
}
/** The light a matte surface facing `(nx, ny, nz)` takes from the environment, per unit albedo, into `out`. */
function ambient(studio: Studio, nx: number, ny: number, nz: number, out: Float64Array) {
  const m = studioFrame(studio);
  if (studio.environment) {
    diffuseLight(studio.environment, m[0] * nx + m[1] * ny + m[2] * nz, m[3] * nx + m[4] * ny + m[5] * nz, m[6] * nx + m[7] * ny + m[8] * nz, out);
    for (let i = 0; i < 3; i++) out[i] *= studio.strength;
  } else {
    // (The simple studio's sky is dim beside its key: a quarter of it.)
    skyAndFloor(m[3] * nx + m[4] * ny + m[5] * nz, 1, out);
    for (let i = 0; i < 3; i++) out[i] *= 0.28 * studio.strength;
  }
}

const schlick = (cos: number) => { const x = 1 - cos, x2 = x * x; return x2 * x2 * x; };
/** A light's diffuse share on a matte surface of albedo 1 facing it (the bake's, below). */
const DIFFUSE = 1.3 / Math.PI;
/** shadowShares' ratio where the key gives no light: its shadow takes nothing (within a half float). */
export const SHADOW_RATIO_MAX = 60000;
/** The room's lights that cast shadows, at most (with the key, four lights). */
export const ROOM_CASTERS = 3;

/**
 * The room's lights as the view sees them: each of the environment's lights
 * (environment-map.ts findLights) turned with it, the brightest first. None
 * in the simple studio, or with the environment at no strength.
 */
export function roomLights(studio: Studio): { direction: Vec; light: EnvironmentLight }[] {
  if (!studio.environment || !(studio.strength > 0)) return [];
  // (The bake takes a view direction into the environment's frame: back the other way.)
  const m = studioFrame(studio);
  return studio.environment.lights.map(light => {
    const [x, y, z] = light.direction;
    return { direction: [m[0] * x + m[3] * y + m[6] * z, m[1] * x + m[4] * y + m[7] * z, m[2] * x + m[5] * y + m[8] * z] as Vec, light };
  });
}

/** A disc of light a room's light casts shadows as, as the view sees it (roomCones). */
export type RoomCone = {
  direction: Vec; radius: number;
  /** Which of roomLights it is part of, and its part of that light. */
  light: number; part: number;
  /** Directions over its part of the light (unit vectors, three numbers each), for refining a still view's shadows. */
  samples: Float32Array;
};
/**
 * The discs of light the room's lights cast shadows as, as the view sees
 * them (each light's EnvironmentLight.cones, turned with the room). The
 * first ROOM_CASTERS lights'.
 */
export function roomCones(studio: Studio): RoomCone[] {
  if (!studio.environment || !(studio.strength > 0)) return [];
  const m = studioFrame(studio), out: RoomCone[] = [];
  studio.environment.lights.slice(0, ROOM_CASTERS).forEach((light, index) => {
    for (const cone of light.cones) {
      const [x, y, z] = cone.direction, samples = new Float32Array(cone.samples.length);
      for (let o = 0; o < samples.length; o += 3) {
        const sx = cone.samples[o], sy = cone.samples[o + 1], sz = cone.samples[o + 2];
        samples[o] = m[0] * sx + m[3] * sy + m[6] * sz; samples[o + 1] = m[1] * sx + m[4] * sy + m[7] * sz; samples[o + 2] = m[2] * sx + m[5] * sy + m[8] * sz;
      }
      out.push({ direction: [m[0] * x + m[3] * y + m[6] * z, m[1] * x + m[4] * y + m[7] * z, m[2] * x + m[5] * y + m[8] * z], radius: cone.radius, light: index, part: cone.part, samples });
    }
  });
  return out;
}

/** The view normal a point of shadowShares' map stands for (`u`, `v` each 0
 * to 1 across it): stereographic, the middle facing the eye, the inscribed
 * circle the ball's rim (so a normal near the rim, as a floor's seen from
 * the side, has as many texels as one facing the eye). Into `out`. */
export function sharesNormal(u: number, v: number, out: Float64Array | number[]) {
  let x = 2 * u - 1, y = 2 * v - 1;
  const r = Math.hypot(x, y);
  if (r > 1) { x /= r; y /= r; }
  const q = x * x + y * y;
  out[0] = 2 * x / (1 + q); out[1] = 2 * y / (1 + q); out[2] = (1 - q) / (1 + q);
}
/** Where a view normal (unit) lies in shadowShares' map, each way 0 to 1 (sharesNormal's inverse; traceShadow's). */
export function sharesPlace([x, y, z]: Vec | number[]): [number, number] {
  const d = 1 + Math.max(z, 0);
  return [Math.min(1, Math.max(0, x / d * 0.5 + 0.5)), Math.min(1, Math.max(0, y / d * 0.5 + 0.5))];
}

/**
 * How the studio's light divides among what casts shadows (sdf-raymarch.ts,
 * traceShadow): the key, and with `room` the room's lights (roomLights, the
 * first ROOM_CASTERS). `size` a side, by the view's normal (sharesNormal),
 * its rows from the bottom as a texture's data reads, four values a
 * normal:
 * - the fourth: the light a matte surface takes from all but the key (the
 *   environment, the fill and the rim) over the light the key gives a
 *   surface facing it (SHADOW_RATIO_MAX where the key gives none);
 * - the first three: each room light's share of that rest.
 * A shadow takes away its caster's light alone: where the rest is strong it
 * is light, and a key at nothing casts none.
 */
export function shadowShares(studio: Studio, room = true, size = 32): Float32Array {
  const out = new Float32Array(size * size * 4), lit = new Float64Array(3);
  const luminance = (c: ArrayLike<number>) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  const [key, ...others] = studio.lights;
  const keyLight = key ? luminance(key.color) * DIFFUSE : 0;
  const casters = room ? roomLights(studio).slice(0, ROOM_CASTERS) : [];
  const m = studioFrame(studio);
  const normal = new Float64Array(3);
  for (let py = 0; py < size; py++) for (let px = 0; px < size; px++) {
    sharesNormal((px + 0.5) / size, (py + 0.5) / size, normal);
    const nx = normal[0], ny = normal[1], nz = normal[2];
    ambient(studio, nx, ny, nz, lit);
    const around = luminance(lit);
    let rest = around;
    for (const light of others) {
      const [x, y, z] = light.direction;
      rest += luminance(light.color) * DIFFUSE * Math.max(0, nx * x + ny * y + nz * z);
    }
    const o = (py * size + px) * 4;
    // Each room light's part of the environment's light here (never more, together, than all of it).
    let parts = 0;
    for (let k = 0; k < casters.length; k++) {
      const part = lightDiffuse(casters[k].light, m[0] * nx + m[1] * ny + m[2] * nz, m[3] * nx + m[4] * ny + m[5] * nz, m[6] * nx + m[7] * ny + m[8] * nz) * studio.strength;
      out[o + k] = part; parts += part;
    }
    const fit = parts > around && parts > 0 ? around / parts : 1;
    for (let k = 0; k < casters.length; k++) out[o + k] = rest > 1e-9 ? out[o + k] * fit / rest : 0;
    out[o + 3] = keyLight > 1e-6 ? Math.min(SHADOW_RATIO_MAX, rest / keyLight) : SHADOW_RATIO_MAX;
  }
  return out;
}
/**
 * What is left of a surface's light where shadows fall on it, as the display
 * shows it (0 to 1; traceShadow's and the display's, together): `shares`
 * each caster's share of all the light there, `hidden` how much of each
 * caster is hidden (0 to 1). Each caster's light is taken away, the rest
 * left, and the display's encoding (about a power of 1 / 2.2) applied.
 */
export function shadowLeft(shares: ArrayLike<number>, hidden: ArrayLike<number>): number {
  let taken = 0;
  for (let i = 0; i < shares.length; i++) taken += shares[i] * Math.min(1, Math.max(0, hidden[i] ?? 0));
  return Math.max(0, 1 - taken) ** (1 / 2.2);
}
/**
 * How much darker, on the display (0 to 1), a surface is in the key's full
 * shadow: `facing` its normal's cosine to the key, `ratio` the rest of its
 * light over the key's (shadowShares' fourth value). So a shadow is as dark
 * as a surface turned from the key, never darker, and fades in as the key's
 * share of the light does.
 */
export function shadowDarkening(facing: number, ratio: number): number {
  return facing > 0 ? 1 - shadowLeft([facing / (facing + ratio)], [1]) : 0;
}

/**
 * The most of its light the key's shadow takes from a surface whose material
 * is known (sdf-raymarch.ts traceShadow, on a group's own surface): `lit`
 * its picture's light where it is, `turned` at the key's terminator (both
 * linear, from a blurred level of the picture). What is left is then no
 * darker than the picture at the terminator: a shadow meets the side turned
 * from the key without a lighter band between them.
 */
export function shadowFloor(lit: number, turned: number): number {
  return 1 - Math.min(1, Math.max(0, turned / Math.max(lit, 1e-4)));
}

/** sRGB's encoding of 0 to 1, at 4096 steps (read between them). */
const SRGB_STEPS = 4096;
const SRGB = Float64Array.from({ length: SRGB_STEPS + 2 }, (_, i) => toSRGB(Math.min(1, i / SRGB_STEPS)));
/** A linear value, tone mapped (a gentle filmic shoulder: highlights roll off
 * rather than clip), as an sRGB byte. */
function encode(c: number): number {
  const x = c * 0.85, mapped = Math.min(1, Math.max(0, x * (2.51 * x + 0.03) / (x * (2.43 * x + 0.59) + 0.14)));
  const f = mapped * SRGB_STEPS, i = Math.floor(f);
  return Math.round((SRGB[i] + (SRGB[i + 1] - SRGB[i]) * (f - i)) * 255);
}

/** A picture `size` pixels a side (RGBA) drawn up, bilinearly, to `to` a side. */
export function enlarge(data: Uint8ClampedArray, size: number, to: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(to * to * 4), ratio = size / to;
  // Where each output row and column reads from: the texel before, the one after, and how far between.
  const low = new Int32Array(to), high = new Int32Array(to), between = new Float64Array(to);
  for (let i = 0; i < to; i++) {
    const f = Math.min(size - 1, Math.max(0, (i + 0.5) * ratio - 0.5));
    low[i] = Math.floor(f); high[i] = Math.min(size - 1, low[i] + 1); between[i] = f - low[i];
  }
  for (let y = 0; y < to; y++) {
    const top = low[y] * size, bottom = high[y] * size, ty = between[y];
    for (let x = 0; x < to; x++) {
      const tx = between[x], o = (y * to + x) * 4;
      const a = (top + low[x]) * 4, b = (top + high[x]) * 4, c = (bottom + low[x]) * 4, d = (bottom + high[x]) * 4;
      for (let k = 0; k < 4; k++) out[o + k] = (data[a + k] + (data[b + k] - data[a + k]) * tx) * (1 - ty) + (data[c + k] + (data[d + k] - data[c + k]) * tx) * ty;
    }
  }
  return out;
}

/** The surface's roughness (GGX alpha's square root) for a finish. */
export const roughnessOf = (finish: number) => 0.95 + (0.12 - 0.95) * Math.min(1, Math.max(0, finish));
/** The glaze's own roughness: a glossy clear coat. */
export const COAT_ROUGHNESS = 0.07;

// A lustre's film: a metal oxide's refractive index and a thickness (nm)
// whose colours turn through a rainbow from the ball's middle to its rim
// (pastel over a white glaze, a pearl lustre; vivid over a dark one); the
// wavelengths (nm) red, green and blue are judged at; how much of the light
// the film reflects head on, and how strongly the interference colours it.
const FILM_INDEX = 2, FILM_THICKNESS = 1100, WAVELENGTHS: Vec = [640, 540, 460], FILM_F0 = 0.15, FILM_COLOUR = 0.8;
/** The film's numbers, for the bake's mirror on the graphics card (ceramic-gpu.ts). */
export const FILM = { index: FILM_INDEX, thickness: FILM_THICKNESS, wavelengths: WAVELENGTHS, f0: FILM_F0, colour: FILM_COLOUR } as const;
/** The film's reflection by colour, seen at an angle (its cosine), into
 * `out`: about 1 on average, more in some colours and less in others. The
 * light reflected off its top and its bottom meet a path apart that depends
 * on the angle, and add up or cancel by wavelength. */
function interference(cos: number, out: Float64Array) {
  const inside = Math.sqrt(1 - (1 - cos * cos) / (FILM_INDEX * FILM_INDEX)), path = 2 * FILM_INDEX * FILM_THICKNESS * inside;
  for (let i = 0; i < 3; i++) out[i] = 1 - FILM_COLOUR * Math.cos(2 * Math.PI * path / WAVELENGTHS[i]);
}

/**
 * What of the ball's picture its size alone decides, kept by size (the last
 * few): its pixels within the rim and two past it (what a bilinear read at
 * the rim touches), each with its normal, its Fresnel falloff toward the eye
 * (Schlick's) and the falloff of the environment's reflectance (Karis's fit:
 * 2 ** (-9.28 n·v)); and the corner pixels beyond, each with the rim pixel
 * whose colour it takes.
 */
type Ball = { count: number; at: Int32Array; nx: Float64Array; ny: Float64Array; nz: Float64Array; glance: Float64Array; falloff: Float64Array; corners: Int32Array };
const balls = new Map<number, Ball>(), BALLS = 6;
function ballOf(size: number): Ball {
  const kept = balls.get(size);
  if (kept) { balls.delete(size); balls.set(size, kept); return kept; }
  const limit = 1 - 1 / size, drawn = limit + 2 / size;
  const at: number[] = [], xs: number[] = [], ys: number[] = [], zs: number[] = [], corners: number[] = [];
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let nx = 2 * (px + 0.5) / size - 1, ny = 1 - 2 * (py + 0.5) / size;
      const radius = Math.hypot(nx, ny);
      if (radius > drawn) {
        // A corner pixel: the colour of the pixel at its rim point.
        const scale = limit / radius;
        const qx = Math.min(size - 1, Math.max(0, Math.round((nx * scale + 1) * size / 2 - 0.5)));
        const qy = Math.min(size - 1, Math.max(0, Math.round((1 - ny * scale) * size / 2 - 0.5)));
        corners.push(py * size + px, qy * size + qx);
        continue;
      }
      if (radius > limit) { nx *= limit / radius; ny *= limit / radius; }
      at.push((py * size + px) * 4); xs.push(nx); ys.push(ny); zs.push(Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny)));
    }
  }
  const count = at.length, glance = new Float64Array(count), falloff = new Float64Array(count);
  for (let j = 0; j < count; j++) { const nv = Math.max(1e-3, zs[j]); glance[j] = schlick(nv); falloff[j] = 2 ** (-9.28 * nv); }
  const ball: Ball = { count, at: Int32Array.from(at), nx: Float64Array.from(xs), ny: Float64Array.from(ys), nz: Float64Array.from(zs), glance, falloff, corners: Int32Array.from(corners) };
  balls.set(size, ball);
  if (balls.size > BALLS) balls.delete(balls.keys().next().value!);
  return ball;
}

/**
 * The part of a ceramic's picture that the studio's lights do not change
 * (the environment's light on it and its reflections, per drawn pixel,
 * linear): most of a bake's work. Kept from one bake to the next
 * (bakeCeramic's `store`), a light that moves costs only its own terms.
 */
export type CeramicBase = {
  /** What it was made for: the ceramic, the picture's size, the environment, its strength and turn. */
  key: string; environment: EnvironmentMap | null;
  /** Per drawn pixel, three each: the body's ambient light and reflection (through the glaze), the glaze's reflection, the lustre's. */
  body: Float64Array; glazed: Float64Array | null; lustred: Float64Array | null;
};
/** A holder for a ceramic's base, filled by the first bake it is given to. */
export const ceramicBase = (): CeramicBase => ({ key: '', environment: null, body: new Float64Array(0), glazed: null, lustred: null });

/**
 * The sphere's picture, `size` pixels a side, RGBA (sRGB, opaque; past the
 * ball, the rim's colour), lit by `studio`. Pure arithmetic: the same
 * settings and studio bake the same bytes. `store`: a holder (ceramicBase)
 * for what the lights do not change, filled by this bake when it holds
 * another ceramic's, size's or environment's, and read when it holds this
 * one's: the same bytes either way, sooner.
 */
export function bakeCeramic(settings: CeramicSettings, size = 256, studio: Studio = DEFAULT_STUDIO, store?: CeramicBase): Uint8ClampedArray {
  const out = new Uint8ClampedArray(size * size * 4);
  const base = linearColor(settings.color), metal = settings.metal, glaze = settings.glaze;
  const roughness = roughnessOf(settings.finish), alpha = Math.max(roughness * roughness, 0.002), coatAlpha = COAT_ROUGHNESS * COAT_ROUGHNESS;
  // Clay's light wraps a little past its terminator, the rawer the more (a
  // soft, dusty falloff rather than plastic's hard one).
  const wrap = 0.3 * (1 - settings.finish) * (1 - metal);
  const f0 = base.map(c => 0.04 + (c - 0.04) * metal), albedo = base.map(c => c * (1 - metal));
  const lustre = settings.lustre, sharpen = glaze > 0 || lustre > 0;
  // Each light, as the eye (0, 0, 1) sees it: its half vector and v·h, its
  // Fresnel (fixed per light: the eye is fixed), and its highlights' widths,
  // broadened by its size (a softbox's reflection; the energy is the same,
  // spread wider), and its terminator softened.
  const lights = studio.lights.map(({ direction: [x, y, z], color, radius }) => {
    const length = Math.hypot(x, y, z + 1) || 1, vh = Math.max(0, (z + 1) / length), fresnel = schlick(vh), tint = new Float64Array(3);
    interference(vh, tint);
    const body = Math.min(1, alpha + radius / 2), coat = Math.min(1, coatAlpha + radius / 2), lightWrap = Math.min(0.9, wrap + 0.3 * radius);
    const bodyFresnel = f0.map(f => f + (1 - f) * fresnel);
    // A lustre's film reflects each light in its colours at that light's angle.
    const film = Array.from(tint, t => t * lustre * (FILM_F0 + (1 - FILM_F0) * fresnel));
    return {
      lx: x, ly: y, lz: z, hx: x / length, hy: y / length, hz: (z + 1) / length, r: color[0], g: color[1], b: color[2],
      wrap: lightWrap, wrapped: 1 + lightWrap, coatFresnel: 0.04 + 0.96 * fresnel,
      // (GGX's terms a width fixes, worked out once a light.)
      body2: body * body, body2less: body * body - 1, bodyK: body / 2, bodyK1: 1 - body / 2,
      coat2: coat * coat, coat2less: coat * coat - 1, coatK: coat / 2, coatK1: 1 - coat / 2,
      fr: bodyFresnel[0], fg: bodyFresnel[1], fb: bodyFresnel[2], filmR: film[0], filmG: film[1], filmB: film[2],
    };
  });
  const lit = new Float64Array(3), seen = new Float64Array(3), mirrored = new Float64Array(3), tint = new Float64Array(3), place = new Float64Array(2);
  // The ball's pixels (and two past its rim: what a bilinear read at the rim
  // touches); the corners beyond take the rim's colour after.
  const ball = ballOf(size), count = ball.count, at = ball.at, normalX = ball.nx, normalY = ball.ny, normalZ = ball.nz, glances = ball.glance, falloffs = ball.falloff;
  // The environment, turned: its turn's cosine and sine, and the levels the body's roughness and the glaze's read between.
  const environment = studio.environment, strength = studio.strength, m = studioFrame(studio);
  const bodyLevel = environment ? roughnessLevel(environment, roughness) : 0, bodyShare = environment ? roughnessShare(environment, roughness, bodyLevel) : 0;
  const coatLevel = environment ? roughnessLevel(environment, COAT_ROUGHNESS) : 0, coatShare = environment ? roughnessShare(environment, COAT_ROUGHNESS, coatLevel) : 0;
  // The share of the environment a rough surface reflects is `f0 * scale +
  // bias` (Karis's fit, by the roughness and n·v): its terms the roughness fixes.
  const r0 = roughness * -1 + 1, r1 = roughness * -0.0275 + 0.0425, r2 = roughness * -0.572 + 1.04, r3 = roughness * 0.022 - 0.04, r00 = r0 * r0;
  const albedoR = albedo[0], albedoG = albedo[1], albedoB = albedo[2];
  // What the lights do not change, a pixel: read from the store when it is
  // this picture's, else worked out (and written to the store, when given one).
  // (Its key holds the numbers the bake itself uses, not the settings to the slider's step: two ceramics a few
  // thousandths apart are two pictures.)
  const storeKey = store ? `${settings.color}|${settings.finish}|${settings.glaze}|${settings.metal}|${settings.lustre}|${size}|${studio.strength}|${studio.turn}|${studio.view ? studio.view.join(',') : ''}` : '';
  const kept = !!store && store.key === storeKey && store.environment === studio.environment && store.body.length === count * 3;
  if (store && !kept) {
    store.key = storeKey; store.environment = studio.environment;
    store.body = new Float64Array(count * 3);
    store.glazed = glaze > 0 ? new Float64Array(count * 3) : null; store.lustred = lustre > 0 ? new Float64Array(count * 3) : null;
  }
  const keptBody = store ? store.body : null, keptGlazed = store ? store.glazed : null, keptLustred = store ? store.lustred : null;
  for (let j = 0; j < count; j++) {
    const nx = normalX[j], ny = normalY[j], nz = normalZ[j], nv = Math.max(1e-3, nz), glance = glances[j], p = j * 3;
    // The glaze reflects some of the light at its surface; what passes lights the body below.
    const coatFresnel = glaze * (0.04 + 0.96 * glance), through = 1 - coatFresnel;
    // A lustre's film reflects some of everything over the glaze, in its colours; the rest passes.
    const film = lustre > 0 ? lustre * (FILM_F0 + (1 - FILM_F0) * glance) : 0;
    let bodyR = 0, bodyG = 0, bodyB = 0, glazedR = 0, glazedG = 0, glazedB = 0, lustredR = 0, lustredG = 0, lustredB = 0;
    if (kept) {
      bodyR = keptBody![p]; bodyG = keptBody![p + 1]; bodyB = keptBody![p + 2];
      if (glaze > 0) { glazedR = keptGlazed![p]; glazedG = keptGlazed![p + 1]; glazedB = keptGlazed![p + 2]; }
      if (lustre > 0) { lustredR = keptLustred![p]; lustredG = keptLustred![p + 1]; lustredB = keptLustred![p + 2]; }
    } else {
      const rx = 2 * nz * nx, ry = 2 * nz * ny, rz = 2 * nz * nz - 1;
      if (lustre > 0) interference(nv, tint);
      if (environment) {
        diffuseLight(environment, m[0] * nx + m[1] * ny + m[2] * nz, m[3] * nx + m[4] * ny + m[5] * nz, m[6] * nx + m[7] * ny + m[8] * nz, lit);
        lit[0] *= strength; lit[1] *= strength; lit[2] *= strength;
        // (One place in the panorama for the body's reflection and the glaze's.)
        panoramaPlace(m[0] * rx + m[1] * ry + m[2] * rz, m[3] * rx + m[4] * ry + m[5] * rz, m[6] * rx + m[7] * ry + m[8] * rz, place);
        reflectedAt(environment, place[0], place[1], bodyLevel, bodyShare, seen);
        seen[0] *= strength; seen[1] *= strength; seen[2] *= strength;
        if (sharpen) { reflectedAt(environment, place[0], place[1], coatLevel, coatShare, mirrored); mirrored[0] *= strength; mirrored[1] *= strength; mirrored[2] *= strength; }
      } else {
        ambient(studio, nx, ny, nz, lit);
        reflected(studio, rx, ry, rz, roughness, seen);
        if (sharpen) reflected(studio, rx, ry, rz, COAT_ROUGHNESS, mirrored);
      }
      const a004 = Math.min(r00, falloffs[j]) * r0 + r1, reflectance0 = -1.04 * a004 + r2, reflectance1 = 1.04 * a004 + r3;
      // Ambient light (the environment, wide) on the diffuse body; its reflection by the body's roughness.
      bodyR = (albedoR * lit[0] + seen[0] * (f0[0] * reflectance0 + reflectance1)) * through;
      bodyG = (albedoG * lit[1] + seen[1] * (f0[1] * reflectance0 + reflectance1)) * through;
      bodyB = (albedoB * lit[2] + seen[2] * (f0[2] * reflectance0 + reflectance1)) * through;
      if (glaze > 0) { glazedR = mirrored[0] * coatFresnel; glazedG = mirrored[1] * coatFresnel; glazedB = mirrored[2] * coatFresnel; }
      if (lustre > 0) { lustredR = mirrored[0] * film * tint[0]; lustredG = mirrored[1] * film * tint[1]; lustredB = mirrored[2] * film * tint[2]; }
      if (keptBody) {
        keptBody[p] = bodyR; keptBody[p + 1] = bodyG; keptBody[p + 2] = bodyB;
        if (keptGlazed) { keptGlazed[p] = glazedR; keptGlazed[p + 1] = glazedG; keptGlazed[p + 2] = glazedB; }
        if (keptLustred) { keptLustred[p] = lustredR; keptLustred[p + 1] = lustredG; keptLustred[p + 2] = lustredB; }
      }
    }
    let colorR = 0, colorG = 0, colorB = 0, filmedR = 0, filmedG = 0, filmedB = 0;
    for (let n = 0; n < lights.length; n++) {
      const light = lights[n];
      const nl = nx * light.lx + ny * light.ly + nz * light.lz, nh = Math.max(0, nx * light.hx + ny * light.hy + nz * light.hz);
      const diffuse = Math.max(0, (nl + light.wrap) / light.wrapped) / Math.PI * 1.3;
      let highlight = 0, sharp = 0;
      if (!(nl <= 0)) {
        // GGX with Smith-Schlick visibility, times n·l: the highlight a light of
        // colour 1 makes, before Fresnel (the body's width, then the glaze's).
        const spread = nh * nh * light.body2less + 1, d = light.body2 / (Math.PI * spread ** 2);
        const g = (nl / (nl * light.bodyK1 + light.bodyK)) * (nv / (nv * light.bodyK1 + light.bodyK));
        highlight = d * g / (4 * nv);
        if (sharpen) {
          const coatSpread = nh * nh * light.coat2less + 1, coatD = light.coat2 / (Math.PI * coatSpread ** 2);
          const coatG = (nl / (nl * light.coatK1 + light.coatK)) * (nv / (nv * light.coatK1 + light.coatK));
          sharp = coatD * coatG / (4 * nv);
        }
      }
      const coat = sharp * light.coatFresnel * glaze;
      colorR += light.r * ((albedoR * diffuse + highlight * light.fr) * through + coat);
      colorG += light.g * ((albedoG * diffuse + highlight * light.fg) * through + coat);
      colorB += light.b * ((albedoB * diffuse + highlight * light.fb) * through + coat);
      if (lustre > 0) { filmedR += light.r * sharp * light.filmR; filmedG += light.g * sharp * light.filmG; filmedB += light.b * sharp * light.filmB; }
    }
    let cr = colorR + bodyR, cg = colorG + bodyG, cb = colorB + bodyB;
    if (glaze > 0) { cr += glazedR; cg += glazedG; cb += glazedB; }
    if (lustre > 0) { cr = cr * (1 - film) + filmedR + lustredR; cg = cg * (1 - film) + filmedG + lustredG; cb = cb * (1 - film) + filmedB + lustredB; }
    const o = at[j];
    out[o] = encode(cr); out[o + 1] = encode(cg); out[o + 2] = encode(cb); out[o + 3] = 255;
  }
  // Each corner pixel: the colour of the pixel at its rim point.
  const pixels = new Uint32Array(out.buffer), corners = ball.corners;
  for (let k = 0; k < corners.length; k += 2) pixels[corners[k]] = pixels[corners[k + 1]];
  return out;
}
