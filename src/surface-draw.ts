import * as THREE from 'three';
import { frameFromIntersection, type SurfaceHit } from './workplane-frame';
import { boxHoldsPage } from './box-presses';

/** A surface's frame under a press: where, and turned so that local +Y is the surface's normal. */
export type SurfaceFrame = { position: THREE.Vector3; orientation: THREE.Quaternion };

/** What a press on a surface has put there, while the drag sizes it. */
export type SurfaceDrawn = {
  /** The drag's length, in world units at the surface: the size it takes. */
  resize(size: number): void;
  /** Let go. `size` null: a click with no drag, which takes the usual size. */
  commit(size: number | null): void;
  /** Escape, or the press was taken away: nothing is left. */
  cancel(): void;
};

/** How a shape drawn on a surface sits there: its middle on the surface,
 * half sunk in (Centre, as it always has, and the default), or standing on
 * it (Base). */
export type SurfaceRest = 'centre' | 'base';
/** Where the choice is kept between visits. */
export const SURFACE_REST_KEY = 'esper-surface-draw-rest-v1';

/** Where a shape of `size` drawn at `frame` stands. Centre: at the press.
 * Base: lifted along the surface's normal, which is the shape's own +Y (the
 * frame turns it so), by as much as its own box reaches below its middle,
 * `bottom` (the box's least y at size 1, negative), so the lowest side of
 * that box touches the surface: a ball on its bottom, a box or a cylinder
 * on a flat face, a cone on its round base, a ring lying flat. */
export function surfacePosition(frame: SurfaceFrame, size: number, bottom: number, rest: SurfaceRest): THREE.Vector3 {
  const position = frame.position.clone();
  if (rest !== 'base' || !Number.isFinite(bottom)) return position;
  return position.addScaledVector(new THREE.Vector3(0, 1, 0).applyQuaternion(frame.orientation), -bottom * size);
}

type Storage = { getItem(key: string): string | null; setItem(key: string, value: string): void };

/** The Centre / Base choice beside the tool, in `container` (the view's
 * tool bar), shown only while the tool is out (setShown) and remembered in
 * `storage` (the browser's, where it may be had). */
export function createSurfaceRestChoice(options: { container: Element | null; report: (message: string) => void; storage?: Storage | null }) {
  const storage = options.storage !== undefined ? options.storage : (() => { try { return localStorage; } catch { return null; } })();
  let rest: SurfaceRest = 'centre';
  try { if (storage?.getItem(SURFACE_REST_KEY) === 'base') rest = 'base'; } catch { /* (No storage: Centre.) */ }
  const group = document.createElement('div');
  group.id = 'surface-draw-rest'; group.className = 'surface-draw-rest';
  group.setAttribute('role', 'group'); group.setAttribute('aria-label', 'How a shape drawn on a surface sits there');
  group.hidden = true;
  const label = document.createElement('span'); label.className = 'tool-target'; label.textContent = 'On surface';
  const made = new Map<SurfaceRest, HTMLButtonElement>();
  for (const [value, text, title, said] of [
    ['centre', 'Centre', 'Centre · Each shape drawn has its middle on the surface, half sunk in',
      'Draw on surface · Centre: each shape drawn has its middle on the surface, half sunk in'],
    ['base', 'Base', 'Base · Each shape drawn sits on the surface, its base touching it',
      'Draw on surface · Base: each shape drawn sits on the surface, its base touching it'],
  ] as const) {
    const button = document.createElement('button'); button.type = 'button'; button.id = `surface-draw-${value}`;
    button.textContent = text; button.title = title;
    button.onclick = () => {
      rest = value; sync();
      try { storage?.setItem(SURFACE_REST_KEY, value); } catch { /* (Not kept, then.) */ }
      options.report(said);
    };
    made.set(value, button);
  }
  group.append(label, ...made.values());
  options.container?.append(group);
  function sync() { for (const [value, button] of made) button.setAttribute('aria-pressed', String(value === rest)); }
  sync();
  return {
    get rest() { return rest; },
    setShown(shown: boolean) { group.hidden = !shown; },
  };
}

/** World units a screen pixel spans at `point` (as far from the eye as it is). */
export function unitsPerPixel(camera: THREE.Camera, point: THREE.Vector3, viewportHeight: number): number {
  const height = Math.max(viewportHeight, 1);
  if (camera instanceof THREE.OrthographicCamera) return (camera.top - camera.bottom) / camera.zoom / height;
  const perspective = camera as THREE.PerspectiveCamera;
  camera.updateMatrixWorld();
  const depth = Math.abs(point.clone().applyMatrix4(camera.matrixWorldInverse).z);
  return 2 * depth * Math.tan(THREE.MathUtils.degToRad(perspective.fov / 2)) / perspective.zoom / height;
}

/** Pixels a press may wander and still be a click. */
export const DRAW_SLACK = 4;

type Options = {
  canvas: HTMLCanvasElement; button: HTMLButtonElement;
  getCamera: () => THREE.Camera;
  /** The surface under a point of the page (the selection's own pick), or none. */
  surfaceAt: (x: number, y: number) => SurfaceHit | undefined;
  canStart: () => boolean;
  /** Put the shape on the surface, at its smallest: the drag then sizes it. Null: refused. */
  place: (frame: SurfaceFrame, size: number, on: THREE.Object3D) => SurfaceDrawn | null;
  onActiveChange: (active: boolean) => void; setNavigation: (enabled: boolean) => void;
  report: (message: string) => void;
};

// Draw on surface: while the tool is out, a press on a surface puts the
// chosen shape there, turned to the surface, and the drag from the press
// sizes it. A press on nothing is the view's (it turns), so the form can be
// turned between one shape and the next. It stays out until Escape or its
// button: decorating a surface is many shapes.
export function createSurfaceDraw(options: Options) {
  const { canvas, button } = options;
  let active = false;
  let press: { id: number; x: number; y: number; unit: number; drawn: SurfaceDrawn; moved: boolean; size: number } | null = null;
  const size = (event: PointerEvent) => Math.hypot(event.clientX - press!.x, event.clientY - press!.y) * press!.unit;
  function end(commit: boolean) {
    if (!press) return;
    const { id, drawn, moved, size } = press; press = null;
    if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
    options.setNavigation(true);
    if (commit) drawn.commit(moved ? size : null); else drawn.cancel();
  }
  function leave(message?: string) {
    if (!active) return;
    end(false); active = false; canvas.classList.remove('drawing-on-surface');
    button.setAttribute('aria-pressed', 'false'); options.onActiveChange(false);
    if (message) options.report(message);
  }
  canvas.addEventListener('pointerdown', event => {
    // (A finger that lands while another is down, as a pinch's second does, is the view's.)
    if (!active || press || event.button !== 0 || !event.isPrimary || !options.canStart()) return;
    const hit = options.surfaceAt(event.clientX, event.clientY), frame = hit && frameFromIntersection(hit);
    // A press on nothing is the view's.
    if (!frame) return;
    event.preventDefault(); event.stopImmediatePropagation(); canvas.focus({ preventScroll: true });
    const unit = unitsPerPixel(options.getCamera(), frame.position, canvas.clientHeight), drawn = options.place(frame, DRAW_SLACK * unit, hit!.object);
    if (!drawn) return;
    press = { id: event.pointerId, x: event.clientX, y: event.clientY, unit, drawn, moved: false, size: DRAW_SLACK * unit };
    canvas.setPointerCapture(event.pointerId); options.setNavigation(false);
  }, true);
  canvas.addEventListener('pointermove', event => {
    if (!press || event.pointerId !== press.id) return;
    const dragged = size(event);
    if (!press.moved && dragged < DRAW_SLACK * press.unit) return;
    press.moved = true; press.size = Math.max(dragged, DRAW_SLACK * press.unit); press.drawn.resize(press.size);
  });
  canvas.addEventListener('pointerup', event => { if (press?.id === event.pointerId) end(true); });
  canvas.addEventListener('pointercancel', event => { if (press?.id === event.pointerId) end(false); });
  // The pointer taken away with no release (after one, the drag has ended already): as a cancel.
  canvas.addEventListener('lostpointercapture', event => { if (press?.id === event.pointerId) end(false); });
  window.addEventListener('blur', () => end(false));
  window.addEventListener('keydown', event => {
    if (!active || event.key !== 'Escape') return;
    const target = event.target as HTMLElement;
    // (Nor an Escape while a box that holds the page is open, Hotkeys or the rename box: that one is the box's, which
    // closes it, though the focus has fallen from it to the page, as it does when Hotkeys redraws its rows.)
    if (target.closest?.('input, textarea, select, dialog') || boxHoldsPage()) return;
    event.preventDefault(); event.stopImmediatePropagation();
    // The shape being drawn first; the tool with the next.
    if (press) { end(false); options.report('Draw on surface · That one is taken back · Escape again puts the tool away'); } else leave('Draw on surface is off.');
  }, true);
  return {
    get active() { return active; },
    /** A shape is being sized by a drag. */
    get drawing() { return !!press; },
    begin() {
      if (active || !options.canStart()) return;
      active = true; canvas.classList.add('drawing-on-surface'); button.setAttribute('aria-pressed', 'true');
      canvas.focus({ preventScroll: true }); options.onActiveChange(true);
    },
    cancel: () => leave(),
  };
}
