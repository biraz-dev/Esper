// A cage for soft selection along the form (Surface): a palm of three cells in a row with a finger of `cells` cells on the
// first and on the last, half a cell of air between them wherever they are drawn together (`gap`).
// `at`: each finger's points, a ring of four a step, from the palm up.
export function hand(cells = 5, gap = .5) {
  const verts = [], cells_ = [], at = { left: [], right: [] };
  const ring = (x, y) => { const ids = []; for (const [dx, z] of [[0, 0], [1, 0], [0, 1], [1, 1]]) { ids.push(verts.length); verts.push([x + dx, y, z]); } return ids; };
  const cell = (low, high) => cells_.push([low[0], low[1], high[0], high[1], low[2], low[3], high[2], high[3]]);
  // (A cell's corners by bits: x, then y, then z, as the lab numbers them.)
  const feet = { left: [ring(0, 0), ring(0, 1)], right: [ring(1 + gap, 0), ring(1 + gap, 1)] };
  for (const [low, high] of Object.values(feet)) cell(low, high);
  const between = () => cells_.push([feet.left[0][1], feet.right[0][0], feet.left[1][1], feet.right[1][0], feet.left[0][3], feet.right[0][2], feet.left[1][3], feet.right[1][2]]);
  between();
  for (const [side, x] of [['left', 0], ['right', 1 + gap]]) {
    let last = feet[side][1]; at[side].push(last);
    for (let i = 1; i <= cells; i++) { const next = ring(x, 1 + i); cell(last, next); at[side].push(next); last = next; }
  }
  return { record: { verts, cells: cells_, creases: {}, blend: .2 }, at };
}
