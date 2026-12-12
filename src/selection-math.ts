export type ScreenPoint = { x: number; y: number };
export type ScreenRect = { left: number; top: number; right: number; bottom: number };
export type WeightedSelection = { id: string; weight: number };
export type SelectionOperation = 'replace' | 'add' | 'subtract';

export function selectionRect(a: ScreenPoint, b: ScreenPoint): ScreenRect {
  return { left: Math.min(a.x, b.x), top: Math.min(a.y, b.y), right: Math.max(a.x, b.x), bottom: Math.max(a.y, b.y) };
}
export function rectContains(rect: ScreenRect, point: ScreenPoint) {
  return point.x >= rect.left && point.x <= rect.right && point.y >= rect.top && point.y <= rect.bottom;
}
export function rectIntersects(a: ScreenRect, b: ScreenRect) {
  return a.left <= b.right && a.right >= b.left && a.top <= b.bottom && a.bottom >= b.top;
}
export function distanceToSegment(point: ScreenPoint, a: ScreenPoint, b: ScreenPoint) {
  const x = b.x - a.x, y = b.y - a.y;
  const length = x * x + y * y;
  const t = length ? Math.max(0, Math.min(1, ((point.x - a.x) * x + (point.y - a.y) * y) / length)) : 0;
  return Math.hypot(point.x - a.x - t * x, point.y - a.y - t * y);
}
export function pointInLasso(point: ScreenPoint, polygon: ScreenPoint[]) {
  if (polygon.length < 3) return false;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i], b = polygon[j];
    if (distanceToSegment(point, a, b) < 1e-7) return true;
    if ((a.y > point.y) !== (b.y > point.y) && point.x < (b.x - a.x) * (point.y - a.y) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}
function corners(rect: ScreenRect): ScreenPoint[] {
  return [{ x: rect.left, y: rect.top }, { x: rect.right, y: rect.top },
    { x: rect.right, y: rect.bottom }, { x: rect.left, y: rect.bottom }];
}
function segmentsIntersect(a: ScreenPoint, b: ScreenPoint, c: ScreenPoint, d: ScreenPoint) {
  const cross = (p: ScreenPoint, q: ScreenPoint, r: ScreenPoint) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const ac = cross(a, b, c), ad = cross(a, b, d), ca = cross(c, d, a), cb = cross(c, d, b);
  if (ac * ad < 0 && ca * cb < 0) return true;
  return Math.min(distanceToSegment(a, c, d), distanceToSegment(b, c, d),
    distanceToSegment(c, a, b), distanceToSegment(d, a, b)) < 1e-7;
}
export function lassoIntersectsRect(polygon: ScreenPoint[], rect: ScreenRect) {
  if (polygon.length < 3) return false;
  const square = corners(rect);
  if (polygon.some(point => rectContains(rect, point)) || square.some(point => pointInLasso(point, polygon))) return true;
  return polygon.some((point, i) => square.some((corner, j) =>
    segmentsIntersect(point, polygon[(i + 1) % polygon.length], corner, square[(j + 1) % square.length])));
}

// Falloff is the fraction of the brush radius occupied by its soft outer band.
// The hard inner area stays at 1; the outer area uses a smooth cubic ramp to 0.
export function brushWeight(distance: number, radius: number, falloff = .75) {
  if (!Number.isFinite(distance) || !Number.isFinite(radius) || radius <= 0 || distance >= radius) return 0;
  const soft = Math.max(0, Math.min(1, falloff));
  const inner = radius * (1 - soft);
  if (distance <= inner || soft === 0) return 1;
  const t = (distance - inner) / (radius - inner);
  return 1 - t * t * (3 - 2 * t);
}
export function strokeDistance(point: ScreenPoint, stroke: ScreenPoint[], rect?: ScreenRect) {
  if (!stroke.length) return Infinity;
  const path = stroke.length === 1 ? [stroke[0], stroke[0]] : stroke;
  let minimum = Infinity;
  const square = rect && corners(rect);
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i];
    if (!rect || !square) minimum = Math.min(minimum, distanceToSegment(point, a, b));
    else {
      if (rectContains(rect, a) || rectContains(rect, b)) return 0;
      for (let j = 0; j < square.length; j++) {
        const c = square[j], d = square[(j + 1) % square.length];
        if (segmentsIntersect(a, b, c, d)) return 0;
        minimum = Math.min(minimum, distanceToSegment(c, a, b), distanceToSegment(a, c, d), distanceToSegment(b, c, d));
      }
    }
  }
  return minimum;
}
export function mergeWeightedSelection(existing: WeightedSelection[], hits: WeightedSelection[], operation: SelectionOperation) {
  const values = new Map(operation === 'replace' ? [] : existing.map(hit => [hit.id, hit.weight]));
  for (const hit of hits) {
    const weight = Math.max(0, Math.min(1, hit.weight));
    if (!Number.isFinite(weight) || weight <= .001) continue;
    if (operation === 'subtract') values.delete(hit.id);
    else values.set(hit.id, Math.max(values.get(hit.id) ?? 0, weight));
  }
  return [...values].map(([id, weight]) => ({ id, weight }));
}
