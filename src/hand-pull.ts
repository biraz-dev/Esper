import * as THREE from 'three';

// A drag on the clay read as a pull straight out of it, along its normal: a soft spot's (soft-spot.ts) and a Cage's
// face's (cage-handles.ts). Pure but for the camera it looks through.

/** How many of the world's units a pixel spans at `at`, in a view `height` pixels high. */
export function pixelAt(camera: THREE.Camera, at: THREE.Vector3, height: number): number {
  const view = camera as THREE.PerspectiveCamera & THREE.OrthographicCamera;
  view.updateMatrixWorld();
  const across = view.isPerspectiveCamera ? 2 * Math.max(1e-6, -at.clone().applyMatrix4(view.matrixWorldInverse).z) * Math.tan(THREE.MathUtils.degToRad(view.fov) / 2) / view.zoom
    : (view.top - view.bottom) / view.zoom;
  return Math.max(1e-9, across / Math.max(1, height));
}

/** How far a pointer that was pressed at `from` pulls along `out` (a unit way, in the world) from clay that shows at
 * `shown`, in the world's units, for each place it comes to; below zero, into the clay. `view`: the view's size on the
 * page.
 *
 * By the hand's way along `out` as the view shows it at the press, at the scale it has there: so the clay stays under
 * the hand, and a line that runs away from the eye cannot carry it off. Seen aslant it goes no more than twice as far as
 * the hand; where the surface looks at the eye, or away from it, `out` has no way across the screen, and up is out. */
export function pullAlong(camera: THREE.Camera, view: { width: number; height: number }, shown: THREE.Vector3, out: THREE.Vector3, from: { clientX: number; clientY: number }): (now: { clientX: number; clientY: number }) => number {
  const { along, scale } = pullWay(camera, view, shown, out), { clientX: x, clientY: y } = from;
  return now => ((now.clientX - x) * along.x + (now.clientY - y) * along.y) * scale;
}
/** Which way across the screen pulls the clay at `shown` along `out`, how far each pixel of it goes, and whether that is
 * `up` because the surface shows no way of its own there. */
export function pullWay(camera: THREE.Camera, view: { width: number; height: number }, shown: THREE.Vector3, out: THREE.Vector3): { along: THREE.Vector2; scale: number; up: boolean } {
  const pixel = pixelAt(camera, shown, view.height);
  const onScreen = (at: THREE.Vector3) => { const p = at.project(camera); return new THREE.Vector2(p.x * view.width / 2, -p.y * view.height / 2); };
  const along = onScreen(shown.clone().addScaledVector(out, pixel)).sub(onScreen(shown.clone())), share = along.length(), up = share < .34;
  if (up) along.set(0, -1); else along.divideScalar(share);
  return { along, scale: pixel / Math.min(1, Math.max(.5, up ? 1 : share)), up };
}
