// Matrix's labels, kept small (docs/matrix-design.md, stage 1b).
//
// The display reads an arrangement's labels from a grid over the whole form: a label, a border byte and the piece
// across the border for every cell (matrix-job.ts, labelsOn). But only a thin shell of cells near the surface
// carries anything, about a tenth of the grid at Detail: Fine, and only the cells along a border have the other
// two bytes. Whole, an arrangement is three bytes a cell (11 million bytes for a ball at Fine), and the page
// keeps one for every budget of the pieces slider.
//
// So the worker sends them packed: once for the answer, which cells carry a label (`cells`, in the grid's own
// order); and for each arrangement one byte for each of those, with the border's two bytes for the few that have
// them. The page writes out only the arrangement it shows, into the one buffer its texture is made from.

/** One arrangement's labels, packed against the answer's `cells` (MatrixResult.cells). */
export type PackedLabels = {
  /** The label of each cell that has one, in the order of `cells`. */
  labels: Uint8Array;
  /** The cells that have a border byte or a piece across the border: their places in `cells`, in order. */
  bordered: Uint32Array;
  /** For each of those, its border byte and the piece across (255: none). Two bytes each. */
  border: Uint8Array;
};

/** The value of a cell that carries nothing: no label, no border, no piece across. */
const NO_LABEL = 255, NO_BORDER = 0, NO_PIECE = 255;

/** Packs an arrangement's labels: `grid` (one byte a cell) and `edge` (the border bytes, then the pieces across:
 * twice the grid's length), of which only `cells` carry anything. */
export function packLabels(cells: Int32Array, grid: Uint8Array, edge: Uint8Array): PackedLabels {
  const all = grid.length, labels = new Uint8Array(cells.length);
  let count = 0;
  for (let n = 0; n < cells.length; n++) {
    const at = cells[n];
    labels[n] = grid[at];
    if (edge[at] !== NO_BORDER || edge[all + at] !== NO_PIECE) count++;
  }
  const bordered = new Uint32Array(count), border = new Uint8Array(2 * count);
  for (let n = 0, k = 0; k < count; n++) {
    const at = cells[n], byte = edge[at], across = edge[all + at];
    if (byte === NO_BORDER && across === NO_PIECE) continue;
    bordered[k] = n; border[2 * k] = byte; border[2 * k + 1] = across; k++;
  }
  return { labels, bordered, border };
}

/** Writes an arrangement's labels out whole, as the display's texture holds them: `into` is three times the
 * grid's cells, the labels first, then the border bytes, then the pieces across.
 *
 * `over`: the arrangement `into` holds now, written out with these same `cells` (so every other cell is empty
 * already). Then only what is its own is taken away, the few cells along its borders, and only the cells that
 * carry a label are written. That is a move of the pieces slider. (Every label, not only those that differ:
 * telling them apart took twice as long as writing them all.) */
export function expandLabels(cells: Int32Array, packed: PackedLabels, into: Uint8Array, over?: PackedLabels | null): void {
  const all = into.length / 3, { labels, bordered, border } = packed;
  if (over) for (let k = 0; k < over.bordered.length; k++) { const at = cells[over.bordered[k]]; into[all + at] = NO_BORDER; into[2 * all + at] = NO_PIECE; }
  else { into.fill(NO_LABEL, 0, all); into.fill(NO_BORDER, all, 2 * all); into.fill(NO_PIECE, 2 * all); }
  for (let n = 0; n < cells.length; n++) into[cells[n]] = labels[n];
  for (let k = 0; k < bordered.length; k++) { const at = cells[bordered[k]]; into[all + at] = border[2 * k]; into[2 * all + at] = border[2 * k + 1]; }
}

/** How many bytes an arrangement's packed labels take. */
export const packedBytes = (packed: PackedLabels) => packed.labels.byteLength + packed.bordered.byteLength + packed.border.byteLength;
