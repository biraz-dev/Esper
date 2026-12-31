// How many grids one group's programs hold (sdf-raymarch.ts), and the text
// they hold for each: a slot, with its own textures and uniforms by name.
//
// A grid has two textures, a near one and a far one, and a graphics card need
// offer a program no more than sixteen (WebGL 2): beside what else a group is
// drawn with, three grids fill them. The larger programs read all their far
// textures from one (far-atlas.ts). Eight grids then fit, or five in a bent
// group, whose bends take three textures more.
//
// (Slots chosen as a program runs, by an index into arrays, drew speckles on
// an Adreno: sdf-raymarch.ts volumeDistances. So each has its own text.)

/** The define of the larger programs, for a group of more shapes, steps or grids than the usual ones hold, on a card with the room. */
export const LARGE = 'ESPER_LARGE';
/** Grids a group's usual programs hold. */
export const PREVIEW_VOLUMES = 3;
/** Grids the larger ones hold, and those of a bent group. */
export const PREVIEW_VOLUMES_MORE = 8, PREVIEW_VOLUMES_BENT = 5;

/** What a page can have of the larger programs: those for unbent groups, those for bent ones, and the one texture in which
 * both read a group's far textures together (far-atlas.ts). Each is given up by itself, once it is found not to be had here:
 * a card may build the one kind and not the other, and a group without grids reads no such texture. (Another object then,
 * and the same one until then: what was grouped by it is grouped anew when it changes, preview-memo.ts.) */
export type Larger = { readonly unbent: boolean; readonly bent: boolean; readonly atlas: boolean };
export const ALL_LARGER: Larger = { unbent: true, bent: true, atlas: true }, NO_LARGER: Larger = { unbent: false, bent: false, atlas: false };
/** Whether they can draw a group that holds so many grids, bent or not. */
export const largerDraws = (larger: Larger, bent: boolean, grids: number) => (bent ? larger.bent : larger.unbent) && (larger.atlas || !grids);
/** The most grids that a group is drawn with, bent or not. */
export const mostGrids = (bent: boolean, larger: Larger) => !largerDraws(larger, bent, 1) ? PREVIEW_VOLUMES : bent ? PREVIEW_VOLUMES_BENT : PREVIEW_VOLUMES_MORE;

/** A text for each kind of program, by how many slots it holds. */
export const byRoomGLSL = (text: (slots: number) => string): string => `#ifdef ${LARGE}
#ifdef WARPED
${text(PREVIEW_VOLUMES_BENT)}
#else
${text(PREVIEW_VOLUMES_MORE)}
#endif
#else
${text(PREVIEW_VOLUMES)}
#endif`;

/** What a program holds for each of its slots (`text`: one slot's, in whole lines), those of the larger ones held apart from the rest. */
export function slotsGLSL(text: (slot: number) => string): string {
  const lines = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => text(from + i)).join('\n');
  return `${lines(0, PREVIEW_VOLUMES)}
#ifdef ${LARGE}
${lines(PREVIEW_VOLUMES, PREVIEW_VOLUMES_BENT)}
#ifndef WARPED
${lines(PREVIEW_VOLUMES_BENT, PREVIEW_VOLUMES_MORE)}
#endif
#endif`;
}
