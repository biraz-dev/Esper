// What the user has set of Matrix's proposal (docs/matrix-design.md, stage
// 2): pulls turned by dragging the arrows (the two blocks' parting
// direction, and pulls for further pieces), and surface painted onto a
// piece. They are the scene's: saved with the project (project.ts and
// rust/src/project.rs), one undo step a drag or a stroke. Directions and
// painted points are kept in the room: turning the whole form does not
// turn them.

type Vector = [number, number, number];

/** `parting`: the pull of the first of the two blocks (the other is its
 * opposite). `pieces`: pulls set for further pieces, each with the place its
 * arrow stood when set (where it is drawn if it takes no surface).
 * `locked`: the pieces "Propose again" leaves as they are, by the part each
 * plays (0 and 1 the two blocks, 2 + n the user's n-th pull). */
export type MatrixPins = { parting?: Vector; pieces: MatrixPull[]; paint?: MatrixStroke[]; locked?: number[]; seams?: MatrixSeam[] };
/** A pull the user set for a further piece: its direction, and the place its
 * arrow stood when set (the piece that stands there is its piece).
 * `follows`: the pull is chosen again at each check for what its piece then
 * holds (the worker says which it chose); turned by hand, or locked, it stays
 * where it is put. Painting set this until 20 November 2026, and projects
 * saved before then still hold it; since then a pull stays put while its
 * piece is painted onto, and only Best pull sets this, for one round of
 * checks (matrix-preview.ts).
 * `begun`: the pull was begun by a stroke of the brush (Shift held), on no
 * piece of its own: its piece is its paint and no more. */
export type MatrixPull = { direction: Vector; anchor: Vector; hold?: MatrixHold; follows?: true; begun?: true };

/** What a pull, a stroke or a seam holds to: the Scene-list shape it was
 * set on (`on`, the shape's id) and where that shape stood then (`at`, its
 * world matrix, 16 numbers). When the shape is moved, turned or scaled,
 * what holds to it goes with it (matrix-hold.ts). The parting holds to
 * nothing: it is the whole form's. */
export type MatrixHold = { on: string; at: number[] };
const holdOf = (value: unknown): MatrixHold | null => {
  const { on, at } = (value ?? {}) as { on?: unknown; at?: unknown };
  if (typeof on !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(on)) return null;
  return Array.isArray(at) && at.length === 16 && at.every(v => typeof v === 'number' && Number.isFinite(v)) ? { on, at: [...at] as number[] } : null;
};

/** A seam drawn on the surface: a line (flat xyz, in the room) that no
 * piece may run across. Where it divides a piece, the two sides are pieces
 * of their own. */
export type MatrixSeam = { points: number[]; hold?: MatrixHold };
/** The most seams kept (rust/src/project.rs MATRIX_SEAMS_LIMIT); each of at most MOST_STROKE_POINTS points. */
export const MOST_SEAMS = 60;

/** A stroke of the brush: the surface within `radius` of any of its points
 * (flat xyz, in the room) goes to the piece of that `role`: 0 and 1 the two
 * blocks (the parting is then pinned), 2 + n the user's n-th pull; or with
 * -1 back to Matrix (rubbing paint out). Strokes are kept in the order they
 * were made, and where they overlap the later one holds. */
export type MatrixStroke = { role: number; radius: number; points: number[]; hold?: MatrixHold };
/** The most strokes kept, and the most points in one (rust/src/project.rs
 * MATRIX_STROKES_LIMIT and MATRIX_STROKE_NUMBERS / 3). */
export const MOST_STROKES = 400, MOST_STROKE_POINTS = 500;

export const NO_PINS: MatrixPins = Object.freeze({ pieces: [] }) as MatrixPins;
/** The most piece pulls kept (rust/src/project.rs MATRIX_PINS_LIMIT). */
export const MOST_PINS = 10;

const unit = (v: unknown): Vector | null => {
  if (!Array.isArray(v) || v.length !== 3 || !v.every(x => typeof x === 'number' && Number.isFinite(x))) return null;
  const l = Math.hypot(v[0], v[1], v[2]);
  return l > 1e-9 ? [v[0] / l, v[1] / l, v[2] / l] : null;
};
const point = (v: unknown): Vector | null =>
  Array.isArray(v) && v.length === 3 && v.every(x => typeof x === 'number' && Number.isFinite(x)) ? [v[0], v[1], v[2]] : null;

/** Pins as read from anywhere (a project file, an undo state): unit
 * directions, what cannot be read left out. */
export function normalizePins(value: unknown): MatrixPins {
  if (!value || typeof value !== 'object') return NO_PINS;
  const { parting, pieces, paint, locked, seams } = value as { parting?: unknown; pieces?: unknown; paint?: unknown; locked?: unknown; seams?: unknown };
  const pins: MatrixPins = { pieces: [] };
  const d = unit(parting);
  if (d) pins.parting = d;
  for (const piece of Array.isArray(pieces) ? pieces.slice(0, MOST_PINS) : []) {
    const direction = unit((piece as { direction?: unknown })?.direction), anchor = point((piece as { anchor?: unknown })?.anchor);
    const hold = holdOf((piece as { hold?: unknown })?.hold);
    if (direction && anchor) pins.pieces.push({ direction, anchor, ...(hold ? { hold } : {}), ...((piece as { follows?: unknown }).follows === true ? { follows: true as const } : {}),
      ...((piece as { begun?: unknown }).begun === true ? { begun: true as const } : {}) });
  }
  const strokes: MatrixStroke[] = [];
  for (const stroke of Array.isArray(paint) ? paint.slice(-MOST_STROKES) : []) {
    const { role, radius, points } = (stroke ?? {}) as { role?: unknown; radius?: unknown; points?: unknown };
    if (!Number.isInteger(role) || typeof radius !== 'number' || !(radius > 0) || !Number.isFinite(radius)) continue;
    if (!Array.isArray(points) || !points.length || points.length % 3 || points.length > MOST_STROKE_POINTS * 3 || !points.every(v => typeof v === 'number' && Number.isFinite(v))) continue;
    // (A stroke for a piece the pins no longer have says nothing.)
    const r = role as number;
    if (r < -1 || (r >= 0 && r < 2 && !pins.parting) || r >= 2 + pins.pieces.length) continue;
    const hold = holdOf((stroke as { hold?: unknown })?.hold);
    strokes.push({ role: r, radius, points: [...points] as number[], ...(hold ? { hold } : {}) });
  }
  // (Strokes that only give surface back, with nothing before them to give back, say nothing either.)
  while (strokes.length && strokes[0].role < 0) strokes.shift();
  if (strokes.length) pins.paint = strokes;
  // (A lock on a piece the pins do not have says nothing.)
  const held = (role: number) => Number.isInteger(role) && (role === 0 || role === 1 ? !!pins.parting : role >= 2 && role < 2 + pins.pieces.length);
  const roles = [...new Set(Array.isArray(locked) ? (locked as unknown[]).filter((role): role is number => typeof role === 'number' && held(role)) : [])].sort((a, b) => a - b);
  if (roles.length) pins.locked = roles;
  // Seams: lines of two points or more.
  const lines: MatrixSeam[] = [];
  for (const seam of Array.isArray(seams) ? seams.slice(-MOST_SEAMS) : []) {
    const points = (seam as { points?: unknown } | null)?.points;
    if (!Array.isArray(points) || points.length < 6 || points.length % 3 || points.length > MOST_STROKE_POINTS * 3 || !points.every(v => typeof v === 'number' && Number.isFinite(v))) continue;
    const hold = holdOf((seam as { hold?: unknown })?.hold);
    lines.push({ points: [...points] as number[], ...(hold ? { hold } : {}) });
  }
  if (lines.length) pins.seams = lines;
  return hasPins(pins) ? pins : NO_PINS;
}

export const hasPins = (pins: MatrixPins) => !!pins.parting || pins.pieces.length > 0 || !!pins.seams?.length;
// A text for the paint: how many strokes, and two running sums over them. (The paint itself can run to tens of
// thousands of numbers, and the key is compared every frame: worked out once for each set of pins.)
// (Each stroke's own sums are kept too: while a stroke is drawn the list is new at every stretch, but the strokes
// before it are the same ones, and only the one under way is read again.)
const painted = new WeakMap<MatrixStroke[], string>(), strokeSums = new WeakMap<MatrixStroke, [number, number]>();
function sumsOf(stroke: MatrixStroke): [number, number] {
  let sums = strokeSums.get(stroke);
  if (!sums) {
    let a = 2166136261, b = 5381;
    const mix = (v: number) => { const n = Math.round(v * 1e6) | 0; a = Math.imul(a ^ n, 16777619); b = (Math.imul(b, 33) + n) | 0; };
    mix(stroke.role); mix(stroke.radius); for (const v of stroke.points) mix(v);
    strokeSums.set(stroke, sums = [a, b]);
  }
  return sums;
}
const seamed = new WeakMap<MatrixSeam[], string>(), seamSums = new WeakMap<MatrixSeam, [number, number]>();
function seamsKey(seams: MatrixSeam[]): string {
  let key = seamed.get(seams);
  if (key === undefined) {
    let a = 2166136261, b = 5381;
    for (const seam of seams) {
      let sums = seamSums.get(seam);
      if (!sums) {
        let p = 2166136261, q = 5381;
        for (const v of seam.points) { const n = Math.round(v * 1e6) | 0; p = Math.imul(p ^ n, 16777619); q = (Math.imul(q, 33) + n) | 0; }
        seamSums.set(seam, sums = [p, q]);
      }
      a = Math.imul(a ^ sums[0], 16777619); b = (Math.imul(b, 33) + sums[1]) | 0;
    }
    seamed.set(seams, key = `${seams.length}:${a >>> 0}:${b >>> 0}`);
  }
  return key;
}
function paintKey(strokes: MatrixStroke[]): string {
  let key = painted.get(strokes);
  if (key === undefined) {
    let a = 2166136261, b = 5381;
    for (const stroke of strokes) { const [p, q] = sumsOf(stroke); a = Math.imul(a ^ p, 16777619); b = (Math.imul(b, 33) + q) | 0; }
    painted.set(strokes, key = `${strokes.length}:${a >>> 0}:${b >>> 0}`);
  }
  return key;
}
/** A text that changes whenever the pulls or the paint do: what a check of the pieces depends on. */
export const pullsKey = (pins: MatrixPins) => hasPins(pins)
  ? `${JSON.stringify([pins.parting ?? null, pins.pieces.map(pin => pin.follows || pin.begun ? [pin.direction, pin.anchor, pin.follows ? 1 : 0, pin.begun ? 1 : 0] : [pin.direction, pin.anchor])])}${pins.paint?.length ? paintKey(pins.paint) : ''}${pins.seams?.length ? `S${seamsKey(pins.seams)}` : ''}` : '';
/** A text that changes whenever the pins do (the locks too, which change no check). */
export const pinsKey = (pins: MatrixPins) => `${pullsKey(pins)}${hasPins(pins) && pins.locked?.length ? `L${pins.locked.join(',')}` : ''}`;

/** The pins without some of the user's pulls (roles of 2 and up): their
 * paint goes to the piece of role `into`, or goes with them, and the parts
 * after them move down to close the gaps. */
export function withoutPieces(pins: MatrixPins, roles: number[], into = -2): MatrixPins {
  const gone = new Set(roles.filter(role => role >= 2 && role < 2 + pins.pieces.length));
  if (!gone.size) return pins;
  // (Where each part goes: -2 for nowhere.)
  const moved = (role: number): number => {
    if (role < 2) return role;
    if (gone.has(role)) return into === -2 || gone.has(into) ? -2 : moved(into);
    let down = 0;
    for (const g of gone) if (g < role) down++;
    return role - down;
  };
  const next: MatrixPins = { ...(pins.parting ? { parting: pins.parting } : {}), pieces: pins.pieces.filter((_, n) => !gone.has(n + 2)), ...(pins.seams ? { seams: pins.seams } : {}) };
  const paint = (pins.paint ?? []).flatMap(stroke => { const role = moved(stroke.role); return role === -2 ? [] : [role === stroke.role ? stroke : { ...stroke, role }]; });
  while (paint.length && paint[0].role < 0) paint.shift();
  if (paint.length) next.paint = paint;
  // (A lock goes with its piece: it does not pass to the piece its paint went to.)
  const locked = [...new Set((pins.locked ?? []).filter(role => !gone.has(role)).map(moved).filter(role => role >= 0))].sort((a, b) => a - b);
  if (locked.length) next.locked = locked;
  return hasPins(next) ? next : NO_PINS;
}

/** What "Propose again" leaves: the locked pieces, with their pulls and
 * their paint (and what was rubbed out of it); everything else is Matrix's
 * to choose afresh. */
export function lockedOnly(pins: MatrixPins): MatrixPins {
  const locked = new Set(pins.locked ?? []);
  if (!locked.size) return NO_PINS;
  const loose = pins.pieces.map((_, n) => n + 2).filter(role => !locked.has(role));
  const paint = (pins.paint ?? []).filter(stroke => stroke.role < 0 || locked.has(stroke.role));
  // (The parting is kept only for a locked block.)
  // (Seams are forgotten with the rest: they belong to no piece.)
  const { parting, paint: _all, seams: _seams, ...rest } = pins;
  const held: MatrixPins = { ...rest, ...(parting && (locked.has(0) || locked.has(1)) ? { parting } : {}), ...(paint.length ? { paint } : {}) };
  const kept = loose.length ? withoutPieces(held, loose) : held;
  // (Rubbing-out strokes with nothing before them say nothing.)
  const strokes = [...(kept.paint ?? [])];
  while (strokes.length && strokes[0].role < 0) strokes.shift();
  const { paint: _kept, ...bare } = kept;
  const next: MatrixPins = { ...bare, ...(strokes.length ? { paint: strokes } : {}) };
  return hasPins(next) ? next : NO_PINS;
}

/** Strokes that give a whole piece's surface, as the labels show it, to the
 * piece of a role.
 *
 * The piece's cells at the surface are taken in cubes: large ones where no
 * other piece is near, small ones (two cells) beside another piece. Each
 * cube gives one point, at the middle of the piece's cells in it, with the
 * reach that covers them. So the paint follows the piece's border to about
 * a cell, however large the piece. `inset`: the small cubes that hold
 * another piece, or stand next to one that does, are left out, so the paint
 * stops a few cells short of the border and takes nothing from the
 * neighbours (a lock); without it the paint covers the border, and up to
 * about a cell beyond (a merge). */
export function fillStrokes(labels: { grid: Uint8Array; dims: readonly number[]; origin: readonly number[]; cell: number }, piece: number, role: number,
  inset: boolean, most = MOST_STROKE_POINTS * 4): MatrixStroke[] {
  const [w, h, d] = labels.dims, { grid, origin, cell } = labels, plane = w * h, FINE = 2;
  // The piece's cells at the surface itself: those with labels on every side (the labels reach two and a half
  // cells off the surface, so a point of the surface always lies in such a cell). And the other pieces' cells.
  const mine: number[] = [], others: number[] = [];
  for (let z = 0; z < d; z++) for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const at = x + w * y + plane * z, label = grid[at];
    if (label === 255) continue;
    if ((label & 15) !== piece) { others.push(x, y, z); continue; }
    if (x < 1 || y < 1 || z < 1 || x > w - 2 || y > h - 2 || z > d - 2) continue;
    if (grid[at - 1] === 255 || grid[at + 1] === 255 || grid[at - w] === 255 || grid[at + w] === 255 || grid[at - plane] === 255 || grid[at + plane] === 255) continue;
    mine.push(x, y, z);
  }
  if (!mine.length) return [];
  type Box = [number, number, number, number, number, number];
  /** The box of the piece's cells in each cube of a size, for the cells `only` lets through. */
  const boxed = (side: number, only: (x: number, y: number, z: number) => boolean) => {
    const bw = Math.ceil(w / side), bh = Math.ceil(h / side), boxes = new Map<number, Box>();
    for (let n = 0; n < mine.length; n += 3) {
      const x = mine[n], y = mine[n + 1], z = mine[n + 2];
      if (!only(x, y, z)) continue;
      const key = Math.floor(x / side) + bw * (Math.floor(y / side) + bh * Math.floor(z / side)), box = boxes.get(key);
      if (!box) boxes.set(key, [x, y, z, x, y, z]);
      else { if (x < box[0]) box[0] = x; if (y < box[1]) box[1] = y; if (z < box[2]) box[2] = z; if (x > box[3]) box[3] = x; if (y > box[4]) box[4] = y; if (z > box[5]) box[5] = z; }
    }
    return boxes;
  };
  /** Whether a cell lies in a cube of a size that holds another piece, or stands next to one that does. */
  const beside = (side: number) => {
    const bw = Math.ceil(w / side) + 2, bh = Math.ceil(h / side) + 2, bd = Math.ceil(d / side) + 2, near = new Uint8Array(bw * bh * bd);
    for (let n = 0; n < others.length; n += 3) {
      const at = Math.floor(others[n] / side) + 1 + bw * (Math.floor(others[n + 1] / side) + 1 + bh * (Math.floor(others[n + 2] / side) + 1));
      if (near[at] === 2) continue;
      near[at] = 2;
      for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const q = at + dx + bw * (dy + bh * dz); if (!near[q]) near[q] = 1; }
    }
    return (x: number, y: number, z: number) => near[Math.floor(x / side) + 1 + bw * (Math.floor(y / side) + 1 + bh * (Math.floor(z / side) + 1))] > 0;
  };
  // (Inset: not the small cubes beside another piece either, so no reach crosses the border.)
  const border = inset ? beside(FINE) : null;
  // Beside another piece the small cubes are used; elsewhere the large.
  const split = (side: number) => {
    const close = beside(side);
    return { coarse: boxed(side, (x, y, z) => !close(x, y, z)), fine: boxed(FINE, (x, y, z) => close(x, y, z) && !border?.(x, y, z)) };
  };
  // Larger cubes are fewer, but leave more to the small ones: the size that gives the fewest points, of a few tried.
  let best = split(FINE * 2);
  for (let side = FINE * 3; side <= FINE * 8 && best.coarse.size + best.fine.size > most / 2; side += FINE) {
    const next = split(side);
    if (next.coarse.size + next.fine.size >= best.coarse.size + best.fine.size) break;
    best = next;
  }
  const { coarse, fine } = best;
  // A point at the middle of each box, reaching its corners and the whole of its cells (0.87 of a cell more).
  // Reaches are in half cells beside another piece, and one reach for all the large cubes: so the strokes are few.
  const reachOf = (box: Box) => Math.ceil((Math.hypot(box[3] - box[0], box[4] - box[1], box[5] - box[2]) / 2 + .87) * 2);
  const middle = (box: Box) => [origin[0] + ((box[0] + box[3]) / 2 + .5) * cell, origin[1] + ((box[1] + box[4]) / 2 + .5) * cell, origin[2] + ((box[2] + box[5]) / 2 + .5) * cell];
  const byReach = new Map<number, number[]>();
  const add = (reach: number, box: Box) => { let points = byReach.get(reach); if (!points) byReach.set(reach, points = []); points.push(...middle(box)); };
  for (const box of fine.values()) add(reachOf(box), box);
  let widest = 0;
  for (const box of coarse.values()) widest = Math.max(widest, reachOf(box));
  for (const box of coarse.values()) add(widest, box);
  const strokes: MatrixStroke[] = [];
  for (const reach of [...byReach.keys()].sort((p, q) => p - q)) {
    const points = byReach.get(reach)!, radius = Number((reach / 2 * cell).toPrecision(6));
    for (let n = 0; n < points.length; n += MOST_STROKE_POINTS * 3) strokes.push({ role, radius, points: points.slice(n, n + MOST_STROKE_POINTS * 3) });
  }
  return strokes;
}

/** The least distance between two stretches, p to q and r to t (each may be a single point). */
export function apart(p: readonly number[], q: readonly number[], r: readonly number[], t: readonly number[]): number {
  const u = [q[0] - p[0], q[1] - p[1], q[2] - p[2]], v = [t[0] - r[0], t[1] - r[1], t[2] - r[2]], w = [p[0] - r[0], p[1] - r[1], p[2] - r[2]];
  const a = u[0] * u[0] + u[1] * u[1] + u[2] * u[2], b = u[0] * v[0] + u[1] * v[1] + u[2] * v[2], c = v[0] * v[0] + v[1] * v[1] + v[2] * v[2];
  const d = u[0] * w[0] + u[1] * w[1] + u[2] * w[2], e = v[0] * w[0] + v[1] * w[1] + v[2] * w[2], D = a * c - b * b;
  // (The second a single point: the nearest place of the first to it.)
  if (!(c > 0)) { const along = a > 0 ? Math.max(0, Math.min(1, -d / a)) : 0; return Math.hypot(w[0] + along * u[0], w[1] + along * u[1], w[2] + along * u[2]); }
  // (The nearest places on the two lines, each held to its own stretch.)
  let sN = 0, sD = D, tN = e, tD = D;
  if (D > 1e-12 * Math.max(1, a * c)) { sN = b * e - c * d; tN = a * e - b * d; if (sN < 0) { sN = 0; tN = e; tD = c; } else if (sN > sD) { sN = sD; tN = e + b; tD = c; } }
  else { sD = 1; tD = c; }
  if (tN < 0) { tN = 0; if (-d < 0) sN = 0; else if (-d > a) sN = sD; else { sN = -d; sD = a; } }
  else if (tN > tD) { tN = tD; if (b - d < 0) sN = 0; else if (b - d > a) sN = sD; else { sN = b - d; sD = a; } }
  const sc = Math.abs(sN) < 1e-12 || !(sD > 0) ? 0 : sN / sD, tc = Math.abs(tN) < 1e-12 || !(tD > 0) ? 0 : tN / tD;
  return Math.hypot(w[0] + sc * u[0] - tc * v[0], w[1] + sc * u[1] - tc * v[1], w[2] + sc * u[2] - tc * v[2]);
}
/** The seams less those a path, from one place to the next, comes within a distance of: measured to the seam's
 * line, not only to its points (a seam drawn quickly has few), and from the path, not only its ends. */
export function seamsAway(seams: MatrixSeam[], from: readonly number[], to: readonly number[], within: number): MatrixSeam[] {
  return seams.filter(seam => {
    const points = seam.points;
    for (let n = 0; n + 3 < points.length; n += 3) if (apart(from, to, points.slice(n, n + 3), points.slice(n + 3, n + 6)) <= within) return false;
    return true;
  });
}

// The square directions and the 45-degree steps between them: 26 in all.
const SNAPS: Vector[] = [];
for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) {
  if (x || y || z) { const l = Math.hypot(x, y, z); SNAPS.push([x / l, y / l, z / l]); }
}
/** The nearest of the square directions and the 45-degree steps between them (Shift while dragging). */
export function snapPull(direction: Vector): Vector {
  let best = SNAPS[0], most = -Infinity;
  for (const snap of SNAPS) {
    const dot = snap[0] * direction[0] + snap[1] * direction[1] + snap[2] * direction[2];
    if (dot > most) { most = dot; best = snap; }
  }
  return [...best];
}

/** The two directions across a pull, as "Look along pull" shows them: right
 * and up on the screen (unit vectors). The view keeps the world's upright;
 * looking straight down or up, the screen's upright is the Z axis. */
export function acrossPull(pull: readonly number[]): { right: [number, number, number]; up: [number, number, number] } {
  const [x, y, z] = pull;
  if (Math.abs(y) > .99999) return { right: [1, 0, 0], up: [0, 0, 1] };
  // right = Y × pull, up = pull × right.
  const length = Math.hypot(z, x), right: [number, number, number] = [z / length, 0, -x / length];
  return { right, up: [y * right[2] - z * right[1], z * right[0] - x * right[2], x * right[1] - y * right[0]] };
}
