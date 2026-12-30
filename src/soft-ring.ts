import { softWeight, type SoftCurve } from './cage-soft';
import { setAttribute, setProperty } from './dom-sync';

// Soft selection's ring (soft-spot.ts, cage-handles.ts): a dashed circle as wide as the reach, shown while B is held
// and dragged. Its inside shows the strength (the owner's wish of 30 December): solid at the middle at 100%, clear at
// none, and thinning outwards by the falloff, so that the ring shows all that a drag of B sets.

const SVG = 'http://www.w3.org/2000/svg';
/** Places across the ring at which the falloff is told: enough for its curve to look smooth. */
const STOPS = 8;
let made = 0;

export function createSoftRing(wires: Element) {
  const make = (tag: string) => document.createElementNS(SVG, tag) as SVGElement;
  const id = `soft-ring-${++made}`, defs = make('defs'), fade = make('radialGradient'), disc = make('circle'), ring = make('circle');
  fade.setAttribute('id', id);
  const stops = Array.from({ length: STOPS + 1 }, (_, i) => { const stop = make('stop'); stop.setAttribute('offset', String(i / STOPS)); stop.setAttribute('stop-color', '#ffd84a'); fade.append(stop); return stop; });
  defs.append(fade);
  disc.setAttribute('class', 'cage-soft-disc'); disc.setAttribute('fill', `url(#${id})`); disc.style.display = 'none';
  ring.setAttribute('class', 'cage-soft-ring'); ring.style.display = 'none';
  wires.append(defs, disc, ring);
  let curved: SoftCurve | null = null;
  return {
    ring, disc,
    /** The ring at (x, y) in the view, `radius` pixels wide; its inside at `strength` (0 to 1), or empty (null). */
    show(x: number, y: number, radius: number, strength: number | null, curve: SoftCurve) {
      for (const circle of [ring, disc]) for (const [name, value] of [['cx', x], ['cy', y], ['r', Math.max(1, radius)]] as const) setAttribute(circle, name, String(value));
      setProperty(ring.style, 'display', ''); setProperty(disc.style, 'display', strength === null ? 'none' : '');
      if (strength === null) return;
      if (curve !== curved) { curved = curve; stops.forEach((stop, i) => stop.setAttribute('stop-opacity', softWeight(i / STOPS, 1, curve).toFixed(3))); }
      setAttribute(disc, 'fill-opacity', Math.min(1, Math.max(0, strength)).toFixed(3));
    },
    hide() { setProperty(ring.style, 'display', 'none'); setProperty(disc.style, 'display', 'none'); },
  };
}
