// What a render (render-mode.ts) is made of, apart from the graphics card:
// its passes, the order they are reviewed in, where each sample of a pixel
// falls, and the ranges data passes are shown over.

/** How a pass is drawn: `look`, by the display's own frame (its colour as
 * light, or the occlusion or the shadows alone as they darken it); `data`,
 * from each pixel's surface (where its ray meets it, its normal, whose it
 * is), the background black and the edges as covered. */
export type RenderPass = {
  id: PassId; label: string; title: string;
  kind: 'look' | 'data';
  /** Shown over the range the picture holds (lowest to highest), else as drawn. */
  ranged?: boolean;
};
export type PassId = 'beauty' | 'greyball' | 'occlusion' | 'shadow' | 'lines' | 'depth' | 'height' | 'position' | 'normals' | 'fresnel' | 'thickness' | 'objects' | 'materials' | 'alpha';

export const RENDER_PASSES: readonly RenderPass[] = [
  { id: 'beauty', label: 'Beauty', title: 'The render as the viewport shows it: materials, occlusion and shadows', kind: 'look' },
  { id: 'greyball', label: 'Greyball', title: 'Every surface in the greyball (White) matcap: its light alone, no occlusion or shadow', kind: 'look' },
  { id: 'occlusion', label: 'AO', title: 'Ambient occlusion at full strength (white: open). As a Multiply layer at the AO strength\'s opacity it darkens as the viewport does', kind: 'look' },
  { id: 'shadow', label: 'Shadow', title: 'Cast shadows at full strength, the floor\'s too (white: lit). As a Multiply layer at the shadow strength\'s opacity it darkens as the viewport does', kind: 'look' },
  { id: 'lines', label: 'Lines', title: 'Outlines, where one form passes another and at creases: black on white', kind: 'data' },
  { id: 'depth', label: 'Depth', title: 'Distance from the camera: white nearest, black farthest and the background', kind: 'data', ranged: true },
  { id: 'height', label: 'Height', title: 'Height in the world (Y): white highest, black lowest and the background', kind: 'data', ranged: true },
  { id: 'position', label: 'Position', title: 'Where each point is in the world: X, Y and Z as red, green and blue over the forms\' extent', kind: 'data', ranged: true },
  { id: 'normals', label: 'Normals', title: 'Which way each surface faces the camera: right red, up green, toward you blue', kind: 'data' },
  { id: 'fresnel', label: 'Fresnel', title: 'Incidence: white where a surface turns edge on, black where it faces you', kind: 'data' },
  { id: 'thickness', label: 'Thickness', title: 'How far the view passes through each solid: white thickest (shapes drawn on the GPU)', kind: 'data', ranged: true },
  { id: 'objects', label: 'Objects', title: 'A flat colour for each object, for selecting it in a paint program', kind: 'data' },
  { id: 'materials', label: 'Materials', title: 'A flat colour for each material, for selecting it in a paint program', kind: 'data' },
  { id: 'alpha', label: 'Alpha', title: 'Coverage: white where a form is, black the background', kind: 'data' },
];

/** The pass `step` places along from `id`, around the list. */
export function stepPass(id: PassId, step: number): PassId {
  const index = RENDER_PASSES.findIndex(pass => pass.id === id);
  const n = RENDER_PASSES.length;
  return RENDER_PASSES[(((index < 0 ? 0 : index) + step) % n + n) % n].id;
}
export function passOf(id: string): RenderPass | undefined { return RENDER_PASSES.find(pass => pass.id === id); }

/** Samples a pixel adds up when antialiased. */
export const AA_SAMPLES = 16;
/** The spread of the samples about a pixel's centre, in pixels: a Gaussian
 * a little wider than the pixel's own box (a box's is 0.29), so edges are
 * smooth without softening the picture. */
export const AA_SIGMA = 0.35;

// The plastic constant's sequence (Roberts' R2): evenly spread, for any count.
const R2 = [0.7548776662466927, 0.5698402909980532] as const;

/** Where sample `index` of a pixel lies, from its centre, in pixels: the
 * first at the centre, the rest spread as a Gaussian of AA_SIGMA (Box-Muller
 * over the R2 sequence), none farther than 1.25 pixels. */
export function jitterOffset(index: number, sigma = AA_SIGMA): [number, number] {
  if (index <= 0) return [0, 0];
  const u = (0.5 + R2[0] * index) % 1, v = (0.5 + R2[1] * index) % 1;
  const radius = Math.min(1.25, sigma * Math.sqrt(-2 * Math.log(Math.max(u, 1e-6)))), angle = 2 * Math.PI * v;
  return [radius * Math.cos(angle), radius * Math.sin(angle)];
}

/** A data pass's range: per channel, the lowest and highest values covered. */
export type PassRange = { min: [number, number, number]; max: [number, number, number] };

/** The range from a reduction's last level (render-mode.ts): RGBA texels of
 * the lowest values covered (alpha 1 where any is) and of the highest. */
export function finishRange(lowest: Float32Array, highest: Float32Array): PassRange | null {
  const min: [number, number, number] = [Infinity, Infinity, Infinity], max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  let any = false;
  for (let i = 0; i + 3 < lowest.length; i += 4) {
    if (!(lowest[i + 3] > 0.5)) continue;
    any = true;
    for (let c = 0; c < 3; c++) { min[c] = Math.min(min[c], lowest[i + c]); max[c] = Math.max(max[c], highest[i + c]); }
  }
  if (!any || ![...min, ...max].every(Number.isFinite)) return null;
  return { min, max };
}

/** A data pass's range as it is shown: depth from the camera's nearest to
 * its farthest; heights and positions as they span; thickness from none.
 * A range with no extent opens to a unit's breadth, so it shows: about
 * its middle, or for thickness up from none (no thickness measured, as a
 * mesh's, is drawn as none). */
export function shownRange(pass: PassId, range: PassRange): PassRange {
  const min = [...range.min] as [number, number, number], max = [...range.max] as [number, number, number];
  if (pass === 'thickness') for (let c = 0; c < 3; c++) min[c] = 0;
  for (let c = 0; c < 3; c++) if (!(max[c] - min[c] > 1e-6)) {
    if (pass === 'thickness') { max[c] = 1; continue; }
    const middle = (min[c] + max[c]) / 2; min[c] = middle - 0.5; max[c] = middle + 0.5;
  }
  return { min, max };
}

/** A flat colour for object `index` (the scene's order): hues a golden
 * angle apart, bright and distinct. */
export function objectColor(index: number): [number, number, number] {
  const hue = (index * 0.618033988749895 + 0.07) % 1;
  return hsv(hue, index % 2 ? 0.65 : 0.85, index % 3 === 2 ? 0.8 : 0.97);
}
/** A flat colour for each material (the shading menu's order). */
export const MATERIAL_COLORS: Record<string, [number, number, number]> = {
  white: [0.95, 0.95, 0.95], chrome: [0.2, 0.55, 1], gold: [1, 0.78, 0.1], redClay: [0.95, 0.2, 0.15],
  greenClay: [0.2, 0.85, 0.3], normals: [0.7, 0.3, 1], silhouette: [0.1, 0.9, 0.9],
};
/** `look`: a ceramic's key (ceramic.ts), each ceramic its own colour. */
export function materialColor(shading: string | undefined, look?: string): [number, number, number] {
  if (shading === 'ceramic' && look) {
    let hash = 2166136261;
    for (let i = 0; i < look.length; i++) hash = Math.imul(hash ^ look.charCodeAt(i), 16777619) >>> 0;
    return hsv(hash / 2 ** 32, 0.55 + 0.3 * (hash & 1), 0.95);
  }
  return MATERIAL_COLORS[shading ?? ''] ?? [1, 0.45, 0.75];
}
function hsv(h: number, s: number, v: number): [number, number, number] {
  const i = Math.floor(h * 6), f = h * 6 - i, p = v * (1 - s), q = v * (1 - f * s), t = v * (1 - (1 - f) * s);
  switch (i % 6) {
    case 0: return [v, t, p]; case 1: return [q, v, p]; case 2: return [p, v, t];
    case 3: return [p, q, v]; case 4: return [t, p, v]; default: return [v, p, q];
  }
}
