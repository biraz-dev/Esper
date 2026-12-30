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
  const pixel = pixelAt(camera, shown, view.height), { clientX: x, clientY: y } = from;
  const onScreen = (at: THREE.Vector3) => { const p = at.project(camera); return new THREE.Vector2(p.x * view.width / 2, -p.y * view.height / 2); };
  const seen = onScreen(shown.clone().addScaledVector(out, pixel)).sub(onScreen(shown.clone())), share = seen.length();
  if (share < .34) seen.set(0, -1); else seen.divideScalar(share);
  const scale = pixel / Math.min(1, Math.max(.5, share < .34 ? 1 : share));
  return now => ((now.clientX - x) * seen.x + (now.clientY - y) * seen.y) * scale;
}
