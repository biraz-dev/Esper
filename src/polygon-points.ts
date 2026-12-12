import type { ContourPoint } from './sdf-primitives';

export type PolygonPart = 'position' | 'in' | 'out';
export type PolygonPointUpdate = { index: number; part: PolygonPart; position: [number, number] };

export function polygonPoint(position: [number, number]): ContourPoint {
  return { position: [...position], in: [0, 0], out: [0, 0] };
}

export function polygonPartPosition(point: ContourPoint, part: PolygonPart): [number, number] {
  return part === 'position' ? [...point.position]
    : [point.position[0] + point[part][0], point.position[1] + point[part][1]];
}

export function curvedPolygonPoint(point: ContourPoint): boolean {
  return point.in.some(value => value !== 0) || point.out.some(value => value !== 0);
}

// Relative handles follow an anchor automatically, unless that handle is also
// selected. Selected handles retain their independently transformed positions.
export function applyPolygonPointUpdates(points: ContourPoint[], updates: PolygonPointUpdate[]): ContourPoint[] {
  const result = structuredClone(points);
  for (const update of updates) if (update.part === 'position' && result[update.index]) result[update.index].position = [...update.position];
  for (const { index, part, position } of updates) if (part !== 'position' && result[index]) {
    result[index][part] = [position[0] - result[index].position[0], position[1] - result[index].position[1]];
  }
  return result;
}

export function togglePolygonPoint(points: ContourPoint[], index: number): ContourPoint[] {
  const result = structuredClone(points), point = result[index];
  if (!point || points.length < 3) return result;
  if (curvedPolygonPoint(point)) { point.in = [0, 0]; point.out = [0, 0]; return result; }
  const previous = points[(index + points.length - 1) % points.length].position;
  const next = points[(index + 1) % points.length].position;
  const dx = next[0] - previous[0], dz = next[1] - previous[1];
  const length = Math.hypot(dx, dz);
  const handle = Math.min(Math.hypot(point.position[0] - previous[0], point.position[1] - previous[1]),
    Math.hypot(next[0] - point.position[0], next[1] - point.position[1])) / 3;
  if (length < 1e-12 || handle < 1e-12) return result;
  point.out = [dx / length * handle, dz / length * handle];
  point.in = [-point.out[0], -point.out[1]];
  return result;
}

// Display tessellation follows the same cubic control convention as the SDF.
export function polygonDisplayPoints(points: ContourPoint[], closed: boolean): [number, number][] {
  if (!points.length) return [];
  const result: [number, number][] = [[...points[0].position]];
  const segments = closed ? points.length : points.length - 1;
  for (let i = 0; i < segments; i++) {
    const a = points[i], b = points[(i + 1) % points.length];
    const start = a.position, end = b.position;
    const outgoing = polygonPartPosition(a, 'out'), incoming = polygonPartPosition(b, 'in');
    const steps = a.out.some(value => value !== 0) || b.in.some(value => value !== 0) ? 8 : 1;
    for (let j = 1; j <= steps; j++) {
      const t = j / steps, s = 1 - t;
      result.push([0, 1].map(axis => s ** 3 * start[axis] + 3 * s * s * t * outgoing[axis]
        + 3 * s * t * t * incoming[axis] + t ** 3 * end[axis]) as [number, number]);
    }
  }
  return result;
}
