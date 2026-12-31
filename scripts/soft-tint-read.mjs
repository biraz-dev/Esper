// A soft selection's gradient read as the display reads it, for the tests that ask what is tinted where.

/** What the display reads at a place of the world, as it filters a texture; beyond the sides, the edge's own. */
export function read({ data, dims, rows }, at) {
  const p = [0, 1, 2].map(k => (rows[4 * k] * at[0] + rows[4 * k + 1] * at[1] + rows[4 * k + 2] * at[2] + rows[4 * k + 3]) * dims[k] - .5), low = p.map(Math.floor), held = (value, k) => Math.min(dims[k] - 1, Math.max(0, value));
  let sum = 0;
  for (let c = 0; c < 8; c++) {
    const o = [c & 1, c >> 1 & 1, c >> 2], share = o.reduce((all, one, k) => all * (one ? p[k] - low[k] : 1 - p[k] + low[k]), 1);
    sum += share * data[held(low[0] + o[0], 0) + dims[0] * (held(low[1] + o[1], 1) + dims[1] * held(low[2] + o[2], 2))] / 255;
  }
  return sum;
}
