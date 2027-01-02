/** A surface's triangles (nine numbers each), bent, and parted where the bent surface leaves them: a mesh whose corners alone
 * are moved cuts off what comes to stand between them, and a thin horn came out of the file shorter than the screen showed it
 * (31 December). `rest` and `bent` hold the same triangles before and after, and `bend` takes any other places there. A side
 * is parted in its middle, at rest, where that comes to lie farther than `off` from the middle of the bent side. It is
 * judged by its two ends alone, so the triangle beside it parts it at the same place, and a closed surface stays closed.
 * Where more than `most` triangles would be made, more is let pass. */
export function bentTriangles(rest: Float32Array, bent: Float32Array, bend: (places: Float32Array) => Float32Array, off: number, most: number, rounds = 12): Float32Array {
  const done: Float32Array[] = []; let made = 0, from = rest, to = bent;
  for (let round = 0; from.length && round < rounds; round++) {
    // (Every side is asked, also of a triangle whose corners stay where they are: a pull smaller than it can take hold of
    // the middle of a side alone, and the triangle beside it would part that by itself.)
    const count = to.length / 9, middles = new Float32Array(count * 9), stray = new Float32Array(count * 3);
    for (let at = 0; at < from.length; at += 9) for (let side = 0; side < 9; side += 3) for (let axis = 0; axis < 3; axis++) middles[at + side + axis] = (from[at + side + axis] + from[at + (side + 3) % 9 + axis]) / 2;
    const gone = bend(middles);
    for (let at = 0; at < to.length; at += 9) for (let side = 0; side < 3; side++) {
      const p = at + side * 3, q = at + (side * 3 + 3) % 9;
      stray[at / 3 + side] = Math.hypot(gone[p] - (to[p] + to[q]) / 2, gone[p + 1] - (to[p + 1] + to[q + 1]) / 2, gone[p + 2] - (to[p + 2] + to[q + 2]) / 2);
    }
    // How many sides are parted, and of how many triangles: one with one side parted is two, with two three, with three four.
    let sides = 0, parted = 0;
    for (;;) {
      sides = 0; parted = 0;
      for (let i = 0; i < stray.length; i += 3) { const its = +(stray[i] > off) + +(stray[i + 1] > off) + +(stray[i + 2] > off); sides += its; if (its) parted++; }
      if (!sides || made + count + sides <= most) break;
      off *= 1.5;
    }
    if (!sides) break;
    // (Written into lists made once: gathered number by number, a large form's took several hundred megabytes for a moment.)
    const kept = new Float32Array((count - parted) * 9), nextFrom = new Float32Array((parted + sides) * 9), nextTo = new Float32Array((parted + sides) * 9);
    let keeps = 0, next = 0, at = 0, turn = 0;
    // Places 0 to 2 are a triangle's corners and 3 to 5 the middles of its sides, turned so that its first side is a parted
    // one, and with two, its last is not.
    const spot = (place: number) => at + (place % 3 + turn) % 3 * 3;
    const put = (a: number, b: number, c: number) => { for (const place of [a, b, c]) { const k = spot(place), rests = place < 3 ? from : middles, bents = place < 3 ? to : gone;
      for (let axis = 0; axis < 3; axis++) { nextFrom[next] = rests[k + axis]; nextTo[next++] = bents[k + axis]; } } };
    const far = (p: number, q: number) => { const a = p < 3 ? to : gone, b = q < 3 ? to : gone, i = spot(p), j = spot(q); return Math.hypot(a[i] - b[j], a[i + 1] - b[j + 1], a[i + 2] - b[j + 2]); };
    for (let i = 0; i < count; i++) {
      at = i * 9;
      const first = stray[i * 3] > off, second = stray[i * 3 + 1] > off, third = stray[i * 3 + 2] > off, its = +first + +second + +third;
      if (!its) { for (let k = 0; k < 9; k++) kept[keeps++] = to[at + k]; continue; }
      turn = its === 2 ? first && second ? 0 : second && third ? 1 : 2 : first ? 0 : second ? 1 : 2;
      if (its === 1) { put(0, 3, 2); put(3, 1, 2); continue; }
      put(3, 1, 4);
      if (its === 3) { put(0, 3, 5); put(5, 4, 2); put(3, 4, 5); continue; }
      // (The four-sided rest by its shorter diagonal: by the longer one its two triangles can be slivers.)
      if (far(0, 4) < far(3, 2)) { put(0, 3, 4); put(0, 4, 2); } else { put(0, 3, 2); put(3, 4, 2); }
    }
    done.push(kept); made += kept.length / 9; from = nextFrom; to = nextTo;
  }
  if (!done.length) return bent;
  const all = new Float32Array(made * 9 + to.length); let at = 0; for (const part of [...done, to]) { all.set(part, at); at += part.length; }
  return all;
}
