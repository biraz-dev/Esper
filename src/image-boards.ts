import * as THREE from 'three';
import { estimateHistoryMemory, type HistoryMemory } from './history';
import { getLocatorDisplayScale } from './locator';

// Images in the viewport, kept with the project (its extras): reference
// images for modeling, one for each orthographic view, shown only while the
// view is snapped to it; and a mood board, a null showing pictures in rows
// (each as tall as the first), which moves, turns and scales like any object
// but is never part of the model (no export, occlusion, shadow or render).

/** A picture as a project keeps it: downscaled, a PNG, JPEG or WebP data URL. */
export type StoredImage = { src: string; width: number; height: number };
export type ReferenceView = 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom';
export const REFERENCE_VIEWS: readonly ReferenceView[] = ['front', 'back', 'left', 'right', 'top', 'bottom'];
export const VIEW_LABELS: Record<ReferenceView, string> = { front: 'Front', back: 'Back', left: 'Left', right: 'Right', top: 'Top', bottom: 'Bottom' };
/** A reference image: its height in scene units, its centre's offset from the origin (right, up), its opacity. */
export type ReferenceImage = StoredImage & { size: number; offset: [number, number]; opacity: number };
/** A document's reference images, by view. */
export type References = Partial<Record<ReferenceView, ReferenceImage>>;
export type ImagesExtras = { board?: { id: string; images: StoredImage[] }; references?: References };
/** The board as the undo history keeps it: its null and its pictures. */
export type BoardHistory = { id: string; images: readonly StoredImage[] };

/** A picture's longest side at most, in pixels, as it is kept. */
export const IMAGE_MAX = 2048;
/** Pictures a board row holds, and the gap between them (of the first's height). */
export const BOARD_COLUMNS = 5;
export const BOARD_GAP = 0.04;

/** A picture's size once fitted within `max` pixels a side (never enlarged). */
export function fitWithin(width: number, height: number, max = IMAGE_MAX): [number, number] {
  const scale = Math.min(1, max / Math.max(width, height, 1));
  return [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))];
}

/** Where each picture lies on a board, in its own units: each one unit tall
 * (the first picture's height) and as wide as its proportions, `columns` to a
 * row from the board's origin (the first picture's top left) rightward, each
 * row below the last. Rectangles from their left and top edges (y downward). */
export function boardLayout(sizes: readonly { width: number; height: number }[], columns = BOARD_COLUMNS, gap = BOARD_GAP) {
  let x = 0;
  return sizes.map((size, i) => {
    if (i % columns === 0) x = 0;
    const width = size.width / Math.max(size.height, 1e-9);
    const rect = { x, y: 0 - Math.floor(i / columns) * (1 + gap), width, height: 1 };
    x += width + gap;
    return rect;
  });
}

/** The orthographic view a snapped camera looks from (the direction from its target to it). */
export function viewOfDirection(direction: THREE.Vector3 | null): ReferenceView | null {
  if (!direction) return null;
  const { x, y, z } = direction, ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z);
  if (Math.max(ax, ay, az) < 0.999) return null;
  if (ax >= ay && ax >= az) return x > 0 ? 'right' : 'left';
  if (ay >= az) return y > 0 ? 'top' : 'bottom';
  return z > 0 ? 'front' : 'back';
}

// Each picture's key, for the history's fingerprints (its data would be long).
const pictureKeys = new WeakMap<StoredImage, number>();
let nextPicture = 1;
const pictureKey = (image: StoredImage) => {
  let key = pictureKeys.get(image);
  if (key === undefined) { key = nextPicture++; pictureKeys.set(image, key); }
  return key;
};
// Each document's set of references, likewise: which set a state holds, not
// what is in it (setting a reference is no undo step).
const referenceSets = new WeakMap<object, number>();
let nextReferenceSet = 1;
/** A board's part of an undo state's fingerprint, and that of the document's
 * set of references: an opening, which brings another set, is a step even
 * where the scene it opens is the same. */
export function boardHistoryKey(board: BoardHistory | null, references?: Readonly<References> | null) {
  let set = references ? referenceSets.get(references) : undefined;
  if (references && set === undefined) { set = nextReferenceSet++; referenceSets.set(references, set); }
  return (board ? `|board ${board.id}:${board.images.map(pictureKey).join(',')}` : '') + (set === undefined ? '' : `|references ${set}`);
}
/** An undo state's memory with its board's pictures, and its references',
 * counted as shared resources: once, however many states keep them (history.ts). */
export function boardHistoryMemory<T extends { board: BoardHistory | null; references?: Readonly<References> | null }>(state: T): HistoryMemory {
  const { board, references, ...rest } = state;
  const memory = estimateHistoryMemory(rest), resources = new Map(memory.resources ?? []);
  for (const image of [...board?.images ?? [], ...Object.values(references ?? {})]) resources.set(image, image.src.length * 2);
  return { bytes: memory.bytes + (board ? 32 + board.id.length * 2 + board.images.length * 8 : 0), resources };
}

/** Reads a picture, downscaled to IMAGE_MAX a side, as a project keeps it
 * (WebP where the browser writes it, else PNG). */
export async function readImage(blob: Blob, max = IMAGE_MAX): Promise<StoredImage> {
  const bitmap = await createImageBitmap(blob);
  try {
    const [width, height] = fitWithin(bitmap.width, bitmap.height, max);
    const canvas = document.createElement('canvas');
    canvas.width = width; canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('This browser cannot draw the picture.');
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, 0, 0, width, height);
    let src = canvas.toDataURL('image/webp', 0.9);
    if (!src.startsWith('data:image/webp;base64,')) src = canvas.toDataURL('image/png');
    return { src, width, height };
  } finally { bitmap.close(); }
}

/** A decoded picture drawn into a canvas fitted within `max` pixels a side,
 * as readImage keeps one (null where the browser cannot draw it). */
function fittedCopy(picture: HTMLImageElement, max = IMAGE_MAX): HTMLCanvasElement | null {
  const [width, height] = fitWithin(picture.naturalWidth, picture.naturalHeight, max);
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) return null;
  context.imageSmoothingQuality = 'high';
  context.drawImage(picture, 0, 0, width, height);
  return canvas;
}

export type ImageBoardsHost = {
  scene: THREE.Scene;
  /** The scene's objects (a board is a null among them). */
  objects: () => readonly THREE.Mesh[];
  camera: () => THREE.Camera;
  /** The view's snapped direction (from its target to the camera), or null in a free view. */
  snapped: () => THREE.Vector3 | null;
  /** Where the view looks (its orbit target). */
  target: () => THREE.Vector3;
  /** The scene's extent (for placing a new board behind it). */
  bounds: () => THREE.Box3;
  /** A new null for the board, registered in the scene, `size` scene units
   * to the board's unit (its display scale). (Within an edit.) */
  createBoard: (position: THREE.Vector3, quaternion: THREE.Quaternion, size: number) => THREE.Mesh;
  /** Makes `change` one edit, a step the undo history takes back. */
  edit: (change: () => void) => void;
  invalidate: () => void;
  /** The board or the references changed (for the panel). */
  onChange?: () => void;
};

const BOARD_STORAGE = 'esper-board-shown-v1';

export function createImageBoards(host: ImageBoardsHost) {
  // Pictures' textures, by their data URL (shared by boards and references).
  const textures = new Map<string, THREE.Texture>();
  const texture = (image: StoredImage) => {
    let t = textures.get(image.src);
    if (!t) {
      const element = new Image();
      t = new THREE.Texture(element);
      t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
      const made = t;
      // A picture larger than Esper keeps one (only a project made
      // elsewhere holds such) is drawn fitted within IMAGE_MAX by its own
      // pixels, as one dropped onto the view is kept; the project keeps it as
      // it came. One within IMAGE_MAX is drawn as it is, with no copy.
      element.onload = () => {
        const fitted = Math.max(element.naturalWidth, element.naturalHeight) > IMAGE_MAX ? fittedCopy(element) : null;
        if (fitted) made.image = fitted;
        made.needsUpdate = true; host.invalidate();
      };
      element.src = image.src;
      textures.set(image.src, t);
    }
    return t;
  };
  const prune = () => {
    const used = new Set<string>([...(board?.images ?? []).map(image => image.src), ...Object.values(references).map(image => image!.src)]);
    for (const [src, t] of textures) if (!used.has(src)) { t.dispose(); textures.delete(src); }
  };

  let board: { id: string; images: StoredImage[] } | null = null, boardRevision = 0;
  let shown = true;
  try { shown = localStorage.getItem(BOARD_STORAGE) !== 'off'; } catch { /* Shown. */ }
  // One set a document: an opening brings a new one (restore), and each undo
  // state holds the set of the document it belongs to (restoreHistory), so
  // undoing an opening brings back the references it replaced.
  let references: References = {};

  // The board's display, on its null (made again when the null is, by an undo).
  const displays = new WeakMap<THREE.Mesh, { group: THREE.Group; revision: number; quads: THREE.Mesh[] }>();
  const quadGeometry = new THREE.PlaneGeometry(1, 1), plainFrame = new THREE.LineBasicMaterial({ color: 0x8a8f98 });
  // The null the display was last built on: each undo or redo makes the null
  // again, and a delete takes it away.
  let built: THREE.Mesh | null = null;
  function boardNull(): THREE.Mesh | null {
    if (!board) return null;
    return host.objects().find(object => object.uuid === board!.id) ?? null;
  }
  // A display taken off its null: its frame's outline is let go (never the
  // pictures' shared plane, nor the frame's colour, which is the null's
  // cross's: locator.ts), and its pictures' materials are given back, for the
  // display that replaces it or to be let go in their turn.
  function takeDisplay(object: THREE.Mesh | null): THREE.MeshBasicMaterial[] {
    const old = object ? displays.get(object) : undefined;
    if (!object || !old) return [];
    old.group.removeFromParent(); (old.group.getObjectByName('Board frame') as THREE.LineLoop | undefined)?.geometry.dispose();
    displays.delete(object);
    return old.quads.map(quad => quad.material as THREE.MeshBasicMaterial);
  }
  // A display let go: its pictures' materials with it.
  function dropDisplay(object: THREE.Mesh | null) {
    for (const material of takeDisplay(object)) material.dispose();
  }
  function buildDisplay(object: THREE.Mesh) {
    // The display it replaces, on this null or on the one it was made again
    // from (each undo and redo makes the null again), hands its pictures'
    // materials on to this one. Let go here, before the new ones are drawn,
    // they would take their shader programs with them, to be compiled again
    // in the next frame: a hitch on every undo, on integrated graphics.
    const handed = takeDisplay(object);
    if (built !== object) handed.push(...takeDisplay(built));
    built = object;
    const group = new THREE.Group();
    group.name = 'Mood board display'; group.userData.boardDisplay = true;
    const rects = boardLayout(board!.images), quads: THREE.Mesh[] = [];
    rects.forEach((rect, i) => {
      const map = texture(board!.images[i]), kept = handed.findIndex(material => material.map === map);
      // (A cut-out picture keeps its transparency.)
      const material = kept < 0 ? new THREE.MeshBasicMaterial({ map, side: THREE.DoubleSide, toneMapped: false, transparent: true }) : handed.splice(kept, 1)[0];
      const quad = new THREE.Mesh(quadGeometry, material);
      quad.position.set(rect.x + rect.width / 2, rect.y - rect.height / 2, 0);
      quad.scale.set(rect.width, rect.height, 1);
      quad.name = `Board picture ${i + 1}`;
      group.add(quad); quads.push(quad);
    });
    // (Those of pictures no longer on the board are let go.)
    for (const material of handed) material.dispose();
    // A frame about them all, lit as the null's (hidden) cross is: brighter
    // while the board is selected (locator.ts).
    const right = Math.max(0, ...rects.map(rect => rect.x + rect.width)), bottom = Math.min(0, ...rects.map(rect => rect.y - rect.height));
    const cross = object.children.find(child => child.userData.locatorDisplay) as THREE.LineSegments | undefined;
    const pad = 0.03, frame = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(-pad, pad, 0), new THREE.Vector3(right + pad, pad, 0), new THREE.Vector3(right + pad, bottom - pad, 0), new THREE.Vector3(-pad, bottom - pad, 0),
    ]), cross?.material ?? plainFrame);
    frame.name = 'Board frame';
    group.add(frame);
    object.add(group);
    displays.set(object, { group, revision: boardRevision, quads });
    // Picked where its pictures are (its null's cross is not drawn), by
    // their distance: a shape before the board is picked before it.
    object.raycast = (raycaster, intersections) => {
      if (!shown || !object.visible) return;
      const hits: THREE.Intersection[] = [];
      for (const quad of quads) { quad.updateWorldMatrix(true, false); quad.raycast(raycaster, hits); }
      for (const hit of hits) intersections.push({ ...hit, object, drawn: true } as THREE.Intersection);
    };
  }

  // References: one plane a view, a backdrop while the view is snapped to it.
  const referenceGroup = new THREE.Group();
  referenceGroup.name = 'Reference images';
  host.scene.add(referenceGroup);
  const referenceQuads = new Map<ReferenceView, THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>>();
  const right = new THREE.Vector3(), up = new THREE.Vector3(), axis = new THREE.Vector3(), center = new THREE.Vector3();

  // While the board's null is gone (deleted, or undone to a scene without
  // it), its display and its own pictures are let go of the graphics card,
  // once a change rather than every frame (syncBoard runs each frame). Their
  // textures are kept with the decoded pictures, so an undo that brings the
  // board back shows it at once (three.js uploads them again when they are
  // next drawn); those a reference image shows stay as they are.
  let letGo = false;
  function letGoOfBoard() {
    if (letGo) return;
    letGo = true;
    dropDisplay(built); built = null;
    const referenced = new Set(Object.values(references).map(image => image!.src));
    for (const image of board?.images ?? []) if (!referenced.has(image.src)) textures.get(image.src)?.dispose();
  }

  // The board drawn on its null (made again when the null is, by an undo), at
  // once when its pictures change, so it is picked as drawn before a frame.
  function syncBoard() {
    const object = boardNull();
    if (!object) { letGoOfBoard(); return; }
    letGo = false;
    const display = displays.get(object);
    if (!display || display.revision !== boardRevision || display.group.parent !== object) buildDisplay(object);
    // (A null's size is its display's scale, as the scale tool and channels set it.)
    const group = displays.get(object)!.group;
    group.visible = shown; group.scale.copy(getLocatorDisplayScale(object));
    for (const child of object.children) if (child.userData.locatorDisplay) child.visible = false;
  }
  function setShown(on: boolean) {
    shown = on;
    try { localStorage.setItem(BOARD_STORAGE, shown ? 'on' : 'off'); } catch { /* Not kept. */ }
  }
  // A new board's null: behind the scene as the camera sees it, facing it,
  // half the view's height to its unit, the first picture centred in the view.
  function makeBoard(first: StoredImage) {
    const camera = host.camera(), position = camera.getWorldPosition(new THREE.Vector3());
    const forward = camera.getWorldDirection(new THREE.Vector3()), box = host.bounds();
    const sphere = box.isEmpty() ? new THREE.Sphere(host.target().clone(), 25) : box.getBoundingSphere(new THREE.Sphere());
    const distance = Math.max(sphere.center.clone().sub(position).dot(forward) + sphere.radius * 1.3, 1e-3);
    const height = camera instanceof THREE.PerspectiveCamera ? 2 * distance * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) / camera.zoom
      : camera instanceof THREE.OrthographicCamera ? (camera.top - camera.bottom) / camera.zoom : 50;
    const size = height * 0.5, aspect = first.width / Math.max(first.height, 1);
    const quaternion = camera.getWorldQuaternion(new THREE.Quaternion());
    const xAxis = new THREE.Vector3(1, 0, 0).applyQuaternion(quaternion), yAxis = new THREE.Vector3(0, 1, 0).applyQuaternion(quaternion);
    // (The board's origin is the first picture's top left.)
    const at = position.addScaledVector(forward, distance).addScaledVector(xAxis, -aspect * size / 2).addScaledVector(yAxis, size / 2);
    return host.createBoard(at, quaternion, size);
  }

  const api = {
    get board() { return board; },
    get shown() { return shown; },
    get references(): Readonly<References> { return references; },
    /** Whether there is a board in the scene (its null is one of the objects). */
    get present() { return !!boardNull(); },
    /** Whether `object` is the mood board's null. */
    isBoard(object: THREE.Object3D) { return !!board && object.uuid === board.id; },
    /** Shows or hides the board (a view's choice, remembered). */
    toggle(on = !shown) {
      setShown(on); syncBoard(); host.invalidate(); host.onChange?.();
    },
    /** Adds pictures to the board (one edit), making one behind the scene,
     * facing the view, where there is none, and shows it. Resolves to how many it added. */
    async addImages(blobs: readonly Blob[]) {
      const images: StoredImage[] = [];
      for (const blob of blobs) images.push(await readImage(blob));
      if (!images.length) return 0;
      host.edit(() => {
        // (A board whose null has gone is let go first, if no frame has yet.)
        if (!boardNull()) { letGoOfBoard(); board = { id: makeBoard(images[0]).uuid, images: [] }; }
        board!.images.push(...images); boardRevision++;
      });
      setShown(true); syncBoard(); host.invalidate(); host.onChange?.();
      return images.length;
    },
    /** Takes the board's last picture away (one edit). */
    removeLast() {
      if (!board?.images.length || !boardNull()) return;
      host.edit(() => { board!.images.pop(); boardRevision++; });
      prune(); syncBoard(); host.invalidate(); host.onChange?.();
    },
    /** The board as the undo history keeps it (its pictures are never changed, only replaced). */
    historyState(): BoardHistory | null {
      return board ? { id: board.id, images: [...board.images] } : null;
    },
    /** Takes the board back to a state the undo history kept (its null is
     * the scene's), and the references to that state's document's (`kept`:
     * the set itself, as it was last changed, not a copy of an earlier moment). */
    restoreHistory(state: BoardHistory | null, kept?: Readonly<References> | null) {
      board = state ? { id: state.id, images: [...state.images] } : null;
      if (kept) references = kept;
      letGo = false;
      boardRevision++; prune(); syncBoard(); host.invalidate(); host.onChange?.();
    },
    /** Sets `view`'s reference image (null clears it). */
    setReference(view: ReferenceView, image: StoredImage | null, size?: number) {
      if (!image) delete references[view];
      else references[view] = { ...image, size: size ?? references[view]?.size ?? 100, offset: references[view]?.offset ?? [0, 0], opacity: references[view]?.opacity ?? 0.6 };
      letGo = false;
      prune(); host.invalidate(); host.onChange?.();
    },
    updateReference(view: ReferenceView, change: Partial<Pick<ReferenceImage, 'size' | 'offset' | 'opacity'>>) {
      const reference = references[view];
      if (!reference) return;
      Object.assign(reference, change); host.invalidate(); host.onChange?.();
    },
    /** What a project keeps of them. (A board emptied by Remove last is kept too: its null is still the board.) */
    extras(): ImagesExtras | undefined {
      const kept: ImagesExtras = {};
      if (board && boardNull()) kept.board = { id: board.id, images: board.images.map(image => ({ ...image })) };
      const views = REFERENCE_VIEWS.filter(view => references[view]);
      if (views.length) kept.references = Object.fromEntries(views.map(view => [view, { ...references[view]!, offset: [...references[view]!.offset] as [number, number] }]));
      return kept.board || kept.references ? kept : undefined;
    },
    /** Takes them up from a project (after its objects, in the edit that loads them). */
    restore(extras: ImagesExtras | undefined) {
      board = extras?.board ? { id: extras.board.id, images: extras.board.images.map(image => ({ ...image })) } : null;
      boardRevision++;
      // A new set, not the old one emptied: the undo history still holds that.
      references = {};
      for (const view of REFERENCE_VIEWS) { const reference = extras?.references?.[view]; if (reference) references[view] = { ...reference, offset: [...reference.offset] as [number, number] }; }
      letGo = false;
      prune(); syncBoard(); host.invalidate(); host.onChange?.();
    },
    /** Each frame: the board drawn on its null (shown or not), the reference of the view snapped to. */
    sync() {
      syncBoard();
      const view = viewOfDirection(host.snapped());
      for (const [name, quad] of referenceQuads) if (name !== view || !references[name]) quad.visible = false;
      const reference = view ? references[view] : undefined;
      if (view && reference) {
        let quad = referenceQuads.get(view);
        if (!quad) {
          // A backdrop: drawn first of all (an opaque object, by its order),
          // blended over the background, whatever its depth, so the board,
          // the shapes and the grid all draw over it.
          quad = new THREE.Mesh(quadGeometry as THREE.PlaneGeometry, new THREE.MeshBasicMaterial({
            side: THREE.DoubleSide, toneMapped: false, depthTest: false, depthWrite: false,
            blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
            blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
          }));
          quad.name = `${VIEW_LABELS[view]} reference`; quad.renderOrder = -1000;
          referenceGroup.add(quad); referenceQuads.set(view, quad);
        }
        const camera = host.camera(), material = quad.material;
        material.map = texture(reference); material.opacity = reference.opacity; material.needsUpdate = material.map !== quad.userData.map; quad.userData.map = material.map;
        // Facing the view, centred on the origin (offset along the view's right
        // and up), in the plane through the view's target (always between its
        // near and far planes: a plane beyond them would be clipped).
        camera.getWorldQuaternion(quad.quaternion);
        right.set(1, 0, 0).applyQuaternion(quad.quaternion); up.set(0, 1, 0).applyQuaternion(quad.quaternion); axis.set(0, 0, 1).applyQuaternion(quad.quaternion);
        center.set(0, 0, 0).addScaledVector(right, reference.offset[0]).addScaledVector(up, reference.offset[1]);
        quad.position.copy(center).addScaledVector(axis, host.target().dot(axis) - center.dot(axis));
        quad.scale.set(reference.size * reference.width / Math.max(reference.height, 1), reference.size, 1);
        quad.visible = true;
      }
    },
    dispose() {
      for (const t of textures.values()) t.dispose();
      textures.clear(); referenceGroup.removeFromParent(); quadGeometry.dispose(); plainFrame.dispose();
      for (const quad of referenceQuads.values()) quad.material.dispose();
    },
  };
  return api;
}
