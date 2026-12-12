import * as THREE from 'three';

// The geometry of dragging one of Matrix's arrows (matrix-preview.ts): which
// arrow's head a press is on, and the pull a pointer asks for. An arrow
// turns about its piece's middle; its tip follows the pointer on the ball
// its tip sweeps, on the side facing the viewer (turn the view to point a
// pull away).

/** An arrow that can be dragged: the part its pull plays (MatrixArrangement.roles;
 * -1 for a pull Matrix chose beyond the two blocks), the piece it stands
 * for (-1 for a pull that takes no surface), the middle it turns about, its
 * direction and its length from that middle to its tip. */
export type ArrowHandle = { role: number; piece: number; centre: THREE.Vector3; direction: THREE.Vector3; reach: number; head: number };

/** A handle's head on screen, in pixels from the canvas's corner: its tip and
 * the base of its cone. Null when behind the viewer. */
export function headOnScreen(handle: ArrowHandle, camera: THREE.Camera, width: number, height: number): { tip: THREE.Vector2; base: THREE.Vector2; depth: number } | null {
  const place = (distance: number) => {
    const p = handle.centre.clone().addScaledVector(handle.direction, distance).project(camera);
    return { xy: new THREE.Vector2((p.x + 1) / 2 * width, (1 - p.y) / 2 * height), z: p.z };
  };
  const tip = place(handle.reach), base = place(handle.reach - handle.head);
  if (tip.z > 1 || tip.z < -1 || base.z > 1 || base.z < -1) return null;
  return { tip: tip.xy, base: base.xy, depth: Math.min(tip.z, base.z) };
}

/** The handle whose head lies under a point of the canvas (within `slack`
 * pixels of its cone's axis), the nearest to the viewer if several do;
 * `seen` leaves out those the form hides. */
export function handleAt<T extends ArrowHandle>(handles: T[], x: number, y: number, camera: THREE.Camera, width: number, height: number,
  seen: (handle: T) => boolean = () => true, slack = 12): T | null {
  let best: T | null = null, nearest = Infinity;
  const point = new THREE.Vector2(x, y), closest = new THREE.Vector2();
  for (const handle of handles) {
    const on = headOnScreen(handle, camera, width, height);
    if (!on) continue;
    const axis = on.tip.clone().sub(on.base), length = axis.lengthSq();
    const t = length > 0 ? Math.max(0, Math.min(1, point.clone().sub(on.base).dot(axis) / length)) : 0;
    closest.copy(on.base).addScaledVector(axis, t);
    if (closest.distanceTo(point) <= slack && on.depth < nearest && seen(handle)) { nearest = on.depth; best = handle; }
  }
  return best;
}

/** The pull a pointer's ray asks of an arrow turning about `centre` with its
 * tip `reach` away: toward where the ray first meets the ball the tip
 * sweeps; past the ball's edge, toward the edge nearest the ray. Unit. */
export function pullFromRay(ray: THREE.Ray, centre: THREE.Vector3, reach: number): THREE.Vector3 {
  const hit = ray.intersectSphere(new THREE.Sphere(centre, reach), new THREE.Vector3());
  if (hit) return hit.sub(centre).normalize();
  // The point of the ray nearest the middle, pushed out to the ball: the silhouette.
  const nearest = ray.closestPointToPoint(centre, new THREE.Vector3()).sub(centre);
  return nearest.lengthSq() > 0 ? nearest.normalize() : ray.direction.clone().negate();
}

/** Whether a grid of labels (255 where no surface is near; x fastest) has
 * surface between a viewer and a point: the form hides the point. Stepped
 * at half a cell, within the grid's box, stopping `short` before the point.
 * The labels reach a few cells either side of the surface, so a sight line
 * that only passes close by would meet them too: a cell counts as surface
 * only where the labels go on two cells further along every axis (the
 * middle of their band). */
export function hiddenByLabels(grid: Uint8Array, origin: number[], cell: number, dims: number[], from: THREE.Vector3, to: THREE.Vector3, short: number): boolean {
  const d = to.clone().sub(from), distance = d.length() - short;
  if (!(distance > 0)) return false;
  d.normalize();
  // The stretch of the sight line inside the grid's box.
  let enter = 0, leave = distance;
  for (let a = 0; a < 3; a++) {
    const o = from.getComponent(a), v = d.getComponent(a), lo = origin[a], hi = origin[a] + dims[a] * cell;
    if (Math.abs(v) < 1e-12) { if (o < lo || o > hi) return false; continue; }
    const t0 = (lo - o) / v, t1 = (hi - o) / v;
    enter = Math.max(enter, Math.min(t0, t1)); leave = Math.min(leave, Math.max(t0, t1));
  }
  const [w, h, l] = dims;
  const labelled = (x: number, y: number, z: number) => x >= 0 && y >= 0 && z >= 0 && x < w && y < h && z < l && grid[x + w * (y + h * z)] !== 255;
  for (let t = enter; t < leave; t += cell * .5) {
    const x = Math.floor((from.x + d.x * t - origin[0]) / cell), y = Math.floor((from.y + d.y * t - origin[1]) / cell), z = Math.floor((from.z + d.z * t - origin[2]) / cell);
    if (labelled(x, y, z) && labelled(x - BAND, y, z) && labelled(x + BAND, y, z) && labelled(x, y - BAND, z) && labelled(x, y + BAND, z)
      && labelled(x, y, z - BAND) && labelled(x, y, z + BAND)) return true;
  }
  return false;
}
/** How far along each axis the labels must go on for a cell to count as surface (the labels reach 2.5 cells: matrix-job.ts). */
const BAND = 2;
