// Geometry of the marking menu: an inner ring of categories around the press
// point, each growing its items outward in an arc beyond it. Selection is by
// direction and distance from the centre, so a practised flick works without
// looking: toward a category, on through it, a little left or right.

export type MenuNode = { id: string; label: string; icon: string; command?: string; children?: MenuNode[] };
export type Pick = { top: number | null; child: number | null; expanded: number | null };

export const RING = {
  /** Within this distance of the centre nothing is chosen (release cancels). */
  dead: 24,
  /** Radius of the categories' ring. */
  inner: 104,
  /** Radius of the items' arc. */
  outer: 198,
  /** Item diameter. */
  bubble: 52,
  /** Spacing between neighbouring items along their arc. */
  spacing: 70,
} as const;

const TAU = Math.PI * 2;
/** Signed angle from b to a, wrapped to [-π, π). */
export function angleBetween(a: number, b: number): number {
  return ((a - b + Math.PI) % TAU + TAU) % TAU - Math.PI;
}

/** Categories clockwise from straight up (screen y grows downward). */
export function topAngles(count: number): number[] {
  return Array.from({ length: count }, (_, i) => -Math.PI / 2 + i * TAU / Math.max(1, count));
}

/** Items in an arc centred on their category's direction, outside the ring. */
export function childAngles(parent: number, count: number): number[] {
  const step = RING.spacing / RING.outer;
  return Array.from({ length: count }, (_, i) => parent + (i - (count - 1) / 2) * step);
}

/** Where a node's bubble sits, relative to the centre. */
export function position(angle: number, radius: number): { x: number; y: number } {
  return { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius };
}

function nearest(angles: number[], angle: number): number {
  let best = 0;
  for (let i = 1; i < angles.length; i++) {
    if (Math.abs(angleBetween(angle, angles[i])) < Math.abs(angleBetween(angle, angles[best]))) best = i;
  }
  return best;
}

/**
 * What the pointer at (dx, dy) from the centre chooses. `expanded` is the
 * category whose items are already showing: it stays open while the pointer
 * remains beyond most of the ring and within its items' fan, so a sideways
 * move picks a neighbouring item rather than a neighbouring category.
 */
export function pick(nodes: MenuNode[], dx: number, dy: number, expanded: number | null): Pick {
  const distance = Math.hypot(dx, dy);
  if (!nodes.length || !(distance >= RING.dead)) return { top: null, child: null, expanded: null };
  const angle = Math.atan2(dy, dx), tops = topAngles(nodes.length);
  const reach = RING.inner + RING.bubble * .5;
  const childOf = (index: number) => {
    const kids = nodes[index].children ?? [];
    return distance > reach ? nearest(childAngles(tops[index], kids.length), angle) : null;
  };
  if (expanded !== null && expanded < nodes.length && nodes[expanded].children?.length) {
    const kids = nodes[expanded].children!.length, step = RING.spacing / RING.outer;
    const fan = Math.max((kids - 1) / 2 * step + step / 2 + .2, Math.PI / nodes.length);
    if (distance > RING.inner * .7 && Math.abs(angleBetween(angle, tops[expanded])) <= fan) {
      return { top: expanded, child: childOf(expanded), expanded };
    }
  }
  const top = nearest(tops, angle);
  // Moving out through a category grows its items.
  const grows = !!nodes[top].children?.length && distance > RING.inner + RING.bubble * .25;
  return { top, child: grows ? childOf(top) : null, expanded: grows ? top : null };
}
