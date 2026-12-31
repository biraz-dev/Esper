import * as THREE from 'three';

// The far textures of a group's grids in one texture (sdf-raymarch.ts).
//
// A graphics card need offer a program no more than sixteen textures (WebGL
// 2), and a grid has two, a near one and a far one: beside what else a group
// is drawn with, three grids fill them. The far ones are small
// (volume-texture.ts FAR_TEXELS) and all of a kind, so a group of more packs
// them into one, each in a room of its own. A place in a grid is read at
// most in the middle of its outermost texels (sdf-raymarch.ts
// volumeDistances), so that a reading takes in none of what lies beyond,
// but for a card's rounding: up to 1/256 of the next texel. Those outermost
// ones are all at the grid's cap, too far from the form to matter by so much.
//
// A Cage's far texture is a new one with every pose of its drag. So a grid
// keeps its room while what comes fits it, and then that room alone is sent
// to the card. What the card holds is kept here too: once its context has
// been lost, three.js sends all of it again.

/** Rooms are made in steps of so many texels, so that a Cage that grows or shrinks a little as it is dragged stays in its own. */
const ROOM_STEP = 8;
/** The room for so many texels along one axis. */
export const roomFor = (count: number) => Math.ceil((count + 1) / ROOM_STEP) * ROOM_STEP;
/** The most texels along a side of the atlas, which a card must take. (Eight far textures as grids have them found room within
 * 480 in each of 1.2 million sets, most of them sought to need more. A card need take no more than 256, but all that are known
 * take twice that.) */
export const ATLAS_SIDE = 512;

type Triple = [number, number, number];
type Far = { far: THREE.Data3DTexture };
export type FarAtlas = {
  readonly texture: THREE.Data3DTexture; readonly size: Readonly<Triple>;
  /** Each grid's first texel in it. */
  readonly places: readonly Readonly<Triple>[];
};

const AXES = [0, 1, 2] as const;
const texels = (size: Readonly<Triple>) => size[0] * size[1] * size[2];
const sizeOf = ({ far }: Far): Triple => [far.image.width, far.image.height, far.image.depth];

type Packed = { places: Triple[]; size: Triple };
/** Where rooms of these sizes stand, none in another, in as small a box as is found, no longer than `side`; and its size.
 * (They are laid out within several sides. In a row they leave the least empty until the row is full, and the next then
 * leaves most of a second one: eight alike took nearly twice their room so.) */
export function packRooms(sizes: readonly Readonly<Triple>[], side = ATLAS_SIDE): Packed {
  const longest = Math.max(...sizes.flat());
  const found = [1, 1.5, 2, 3, 4, Infinity].flatMap(times => packWithin(sizes, Math.min(side, times * longest)) ?? []);
  // (Should a set ever need more: past the side. Most cards take four times that; one that does not is asked, and draws the
  // form from its mesh: main.ts, askTextures.)
  if (!found.length) found.push(packWithin(sizes, Infinity)!);
  return found.reduce((least, each) => texels(each.size) < texels(least.size) ? each : least);
}
/** As small a box as is found by setting each, the longest first, at a corner of those that stand already (null: no room). */
function packWithin(sizes: readonly Readonly<Triple>[], side: number): Packed | null {
  const places: Triple[] = sizes.map(() => [0, 0, 0]), standing: number[] = [];
  let size: Triple = [0, 0, 0];
  const longest = (i: number) => Math.max(...sizes[i]);
  for (const i of sizes.map((_, i) => i).sort((a, b) => longest(b) - longest(a) || texels(sizes[b]) - texels(sizes[a]) || a - b)) {
    let best: { place: Triple; size: Triple } | null = null;
    // (Against a side of each, and past them all.)
    const corners: Triple[] = [[0, 0, 0], ...standing.flatMap(j => AXES.map(a => places[j].map((at, b) => a === b ? at + sizes[j][b] : at) as Triple)),
      ...AXES.map(a => size.map((far, b) => a === b ? far : 0) as Triple)];
    for (const place of corners) {
      if (standing.some(j => AXES.every(a => place[a] < places[j][a] + sizes[j][a] && places[j][a] < place[a] + sizes[i][a]))) continue;
      const grown = size.map((far, a) => Math.max(far, place[a] + sizes[i][a])) as Triple;
      if (Math.max(...grown) > side) continue;
      if (!best || texels(grown) < texels(best.size) || texels(grown) === texels(best.size) && Math.max(...grown) < Math.max(...best.size)) best = { place, size: grown };
    }
    if (!best) return null;
    places[i] = best.place; size = best.size; standing.push(i);
  }
  return { places, size };
}

/** One group's atlas, kept from frame to frame. `send` puts texels into the card's copy of the atlas, at a place in it
 * (WebGLRenderer copyTextureToTexture); without it the whole is sent for every change. `went` hears of each atlas that has
 * gone to the card whole: the card may not have had the memory for it. */
export function createFarAtlas(send?: (from: THREE.Data3DTexture, into: THREE.Data3DTexture, place: THREE.Vector3) => void, went?: (atlas: THREE.Data3DTexture) => void) {
  type Kept = FarAtlas & { rooms: Triple[]; held: (THREE.Data3DTexture | null)[]; onCard: boolean };
  let kept: Kept | null = null;
  // Texels as the far textures hold them (volume-textures.ts texture).
  function textured(data: Uint16Array<ArrayBuffer>, [width, height, depth]: Readonly<Triple>) {
    const texture = new THREE.Data3DTexture(data, width, height, depth);
    texture.format = THREE.RedFormat; texture.type = THREE.HalfFloatType;
    texture.minFilter = texture.magFilter = THREE.LinearFilter;
    texture.wrapS = texture.wrapT = texture.wrapR = THREE.ClampToEdgeWrapping;
    texture.unpackAlignment = 1; texture.generateMipmaps = false;
    return texture;
  }
  function make(volumes: readonly Far[]): Kept {
    kept?.texture.dispose();
    const rooms = volumes.map(volume => sizeOf(volume).map(roomFor) as Triple), { places, size } = packRooms(rooms);
    const texture = textured(new Uint16Array(texels(size)), size), made: Kept = { texture, size, places, rooms, held: volumes.map(() => null), onCard: false };
    texture.needsUpdate = true; texture.onUpdate = () => { made.onCard = true; went?.(texture); };
    return kept = made;
  }
  function write(into: Kept, slot: number, far: THREE.Data3DTexture) {
    const [width, height, depth] = sizeOf({ far }), data = far.image.data as Uint16Array<ArrayBuffer>, all = into.texture.image.data as Uint16Array, [x, y, z] = into.places[slot];
    for (let k = 0; k < depth; k++) for (let j = 0; j < height; j++) {
      const from = (k * height + j) * width;
      all.set(data.subarray(from, from + width), ((z + k) * into.size[1] + y + j) * into.size[0] + x);
    }
    into.held[slot] = far;
    // (As a texture that the card has never seen, whose texels three.js then sends from here. Not on the card yet, the atlas goes there whole.)
    if (into.onCard && send) send(textured(data, [width, height, depth]), into.texture, new THREE.Vector3(x, y, z)); else into.texture.needsUpdate = true;
  }
  return {
    /** The atlas of these grids, in their order, with the far textures that are new written into it. */
    of(volumes: readonly Far[]): FarAtlas {
      const fits = kept && kept.held.length === volumes.length && volumes.every((volume, slot) => sizeOf(volume).every((count, axis) => count <= kept!.rooms[slot][axis]));
      const atlas = fits ? kept! : make(volumes);
      volumes.forEach(({ far }, slot) => { if (atlas.held[slot] !== far) write(atlas, slot, far); });
      return atlas;
    },
    /** The bytes of its texels, which lie on the card and here. */
    get bytes() { return kept ? 2 * texels(kept.size) : 0; },
    dispose() { kept?.texture.dispose(); kept = null; },
  };
}
