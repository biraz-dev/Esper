//! True distances beyond the engine's narrow band, and where a cage's own
//! parts cross.
//!
//! The engine keeps exact distances only within about two grid steps of the
//! surface. Beyond them it extends the values by steps along the grid's axes,
//! and those run up to 42% too large 8 to 13 steps out. Where a cage's own
//! parts cross they run too large nearer the surface as well: inside, beside
//! the crossing, a node a few steps in can read a step or more too deep, so a
//! Shell wall there came out a third thinner than asked. Esper reads a cage's
//! grid as far as a blend reaches, as deep as a Shell wall and wherever its
//! display steps, so this pass makes the values true distances:
//!
//! - The surface is where the grid's sign changes: the form the mesher
//!   exports. Every node keeps the engine's sign, and every corner of a cell
//!   whose corners have both signs (a cell the surface crosses) keeps the
//!   engine's value, to the bit. So the surface itself never moves, nor does
//!   any place where the mesher finds it crossing an edge of the grid.
//! - On a grid of half the resolution, each node that is such a corner marks
//!   the nearest place where the sign changes along an edge of the eight
//!   cells around it, read between the edge's two values as the mesher places
//!   its vertices: a point of the surface itself. Every cell the surface
//!   crosses has a corner on the half-resolution grid, so every crossing is
//!   marked. Each other half-resolution node within [`KEPT_STEPS`] starts
//!   from the place where the sign changes nearest the point the grid's slope
//!   there leads to, in the cell holding that point, measured afresh: also a
//!   point of the surface, so never nearer than the surface is (and where the
//!   sign does not change in that cell, as along a sheet, from nothing).
//!   Beside a crossing, where the engine reads too deep, the slope leads past
//!   the surface and the start is too far; one round of two sweeps (forward
//!   through the 13 neighbours met before a node, then backward through the
//!   other 13) carries nearer points from the marked nodes, and carries the
//!   closest points outward to every node. Without those starts, the marked
//!   points alone lie too sparsely to give the nodes just beyond the band
//!   their nearest point: they read up to a tenth too far there, and a fifth
//!   beside a thin spike.
//! - Each half-resolution node's distance is then its distance to the closest
//!   point it holds, and every other node reads those distances between the
//!   half-resolution nodes around it (trilinear interpolation), as the cage
//!   note's trial did.
//! - Within [`KEPT_STEPS`] of the surface a node keeps the engine's value
//!   where that lies within [`AGREE_STEPS`] of the reading, as it does all
//!   round a smooth form, where the engine's values are exact, or of its
//!   distance to the nearest of the closest points the half-resolution nodes
//!   around it hold. Read between the nodes, a distance runs shallow across a
//!   ridge, as along the middle of a sharp edge, inside, where the engine's
//!   values are right: without the second reading a Shell wall came out
//!   thicker there than it does with the engine's own values (by up to a
//!   third of the wall, on the Twin horns, against a sixth). Elsewhere the
//!   node takes the reading, with the engine's sign.
//! - The engine also measures sheets across which the sign never changes: a
//!   part of a cage folded back through itself, a spike pulled thinner than
//!   the grid, or the buried skin of a branch inside another. Near such a
//!   sheet its values read as if a surface were there, in empty space (or
//!   deep in the clay). No sign changes there, so a sheet marks no closest
//!   point, and its values, far below the reading, take the reading: so a
//!   blend adds no clay to nothing, a Shell walls in no buried skin, and the
//!   display draws no sheet.
//!
//! The corners kept as the engine has them lie no further from the surface
//! than a cell's diagonal where its values beside the surface are right, but
//! beside a crossing of the cage's own parts some read deeper. A Shell wall
//! well under the depth they read opens there, and one nearer it comes out
//! thin. Nor is the band beside such a place quite true: where the engine
//! reads a little too deep there, its value stays as long as it lies within
//! [`AGREE_STEPS`] of the reading, and the reading itself runs a little deep
//! beside a buried skin, so a wall within [`KEPT_STEPS`] can come out thinner
//! than asked there. The pass reports the deepest such corner inside
//! ([`TruePass::kept`]) and how many values within [`KEPT_STEPS`] it took from
//! its own reading ([`TruePass::replaced`]: none where the engine's values
//! beside the surface are right), so that Esper can say how thick a wall holds
//! where a cage's own parts meet (src/volume-quality.ts, cageMeetingWall).
use crate::SdfGrid;

/// Grid steps from the surface within which the engine's values may stay, and
/// within which half-resolution nodes start from the surface.
pub const KEPT_STEPS: f32 = 4.;
/// Within [`KEPT_STEPS`], how near the distance the pass reads there the
/// engine's value must lie to stay, in grid steps. Where the engine's values
/// are exact the reading lies well within that of them, so they stay as they
/// are; where they read too deep beside a crossing of the cage's own parts,
/// or near nothing along a sheet, they take the reading.
pub const AGREE_STEPS: f32 = 0.5;

/// The 13 neighbours a forward sweep (x fastest, then y, then z) meets before
/// a node. A backward sweep takes their opposites.
const BEHIND: [[isize; 3]; 13] = [
    [-1, -1, -1],
    [0, -1, -1],
    [1, -1, -1],
    [-1, 0, -1],
    [0, 0, -1],
    [1, 0, -1],
    [-1, 1, -1],
    [0, 1, -1],
    [1, 1, -1],
    [-1, -1, 0],
    [0, -1, 0],
    [1, -1, 0],
    [-1, 0, 0],
];

/// Buffers kept between passes, so that a drag does not allocate each time.
#[derive(Default)]
pub(crate) struct TruePass {
    /// Each node of the half-resolution grid, with one node of padding all
    /// round: the closest surface point found so far and its squared
    /// distance. The distance is stored negative at the nodes marked beside
    /// the surface, whose points stay fixed. Padding and unreached nodes hold
    /// no point (infinite coordinates).
    nodes: Vec<[f32; 4]>,
    /// Each half-resolution node's distance, laid out as `nodes`.
    values: Vec<f32>,
    /// One bit for each node of the fine grid, in rows along x of whole
    /// 64-bit words (row `y + ny * z`): set at every corner of a cell whose
    /// corners have both signs.
    crossed: Vec<u64>,
    /// The same rows' signs: set where the engine's value has its sign bit
    /// set (inside, -0 included, as the engine's winding gave it).
    inside: Vec<u64>,
    /// After a run, the deepest value inside at a corner of a cell the
    /// surface crosses (each kept as the engine has it), or 0.
    pub(crate) kept: f32,
    /// After a run, how many values within [`KEPT_STEPS`] of the surface took
    /// the pass's reading, the engine's own lying further from it than
    /// [`AGREE_STEPS`]: as beside a crossing of the cage's own parts, a buried
    /// skin or a sheet; none where the engine's values there are right.
    pub(crate) replaced: usize,
}

/// The half-resolution grid laid over a fine one: its node `c` on an axis
/// sits on fine node `min(2c, n - 1)`, so that its last node is the fine
/// grid's last node whether the fine count is odd or even.
#[derive(Clone, Copy)]
pub(crate) struct Coarse {
    pub counts: [usize; 3],
    /// Counts with the padding.
    pub padded: [usize; 3],
}
impl Coarse {
    pub fn over(dims: [usize; 3]) -> Self {
        let counts = dims.map(|n| n / 2 + 1);
        Self {
            counts,
            padded: counts.map(|c| c + 2),
        }
    }
    /// The fine node under half-resolution node `c` on an axis of `n` nodes.
    pub fn fine(c: usize, n: usize) -> usize {
        (2 * c).min(n - 1)
    }
    /// Where fine node `v` of `n` lies between half-resolution nodes: the
    /// node at or below it, and the weight of the next one.
    pub fn between(v: usize, n: usize) -> (usize, f32) {
        let c = v / 2;
        if v.is_multiple_of(2) {
            (c, 0.)
        } else if Self::fine(c + 1, n) == v {
            // The last node of an even count sits on the last fine node.
            (c + 1, 0.)
        } else {
            (c, 0.5)
        }
    }
    /// Index of half-resolution node `c` in the padded buffer.
    pub fn index(&self, c: [usize; 3]) -> usize {
        (c[0] + 1) + self.padded[0] * ((c[1] + 1) + self.padded[1] * (c[2] + 1))
    }
    fn offsets(&self, sign: isize) -> [isize; 13] {
        let [px, py, _] = self.padded.map(|p| p as isize);
        BEHIND.map(|[x, y, z]| sign * (x + px * (y + py * z)))
    }
}

impl SdfGrid<'_> {
    /// The grid's values made true distances (see the module's notes): the
    /// engine's sign everywhere, its values at every corner of a cell the
    /// surface crosses to the bit, and the distance to the surface's nearest
    /// crossing elsewhere, ordered as the grid's own: x first, then y, then z.
    pub fn true_distances(&self) -> Vec<f32> {
        let mut out = Vec::new();
        TruePass::default().run(self, &mut out);
        out
    }
}

/// Whether bit `x` of the row of bits starting at `row` is set.
fn bit(bits: &[u64], row: usize, x: usize) -> bool {
    bits[row + x / 64] >> (x % 64) & 1 == 1
}

impl TruePass {
    /// Write the grid's true distances into `out`, replacing its contents.
    pub(crate) fn run(&mut self, grid: &SdfGrid<'_>, out: &mut Vec<f32>) {
        out.clear();
        out.extend_from_slice(grid.distances);
        self.kept = 0.;
        self.replaced = 0;
        let dims = grid.dimensions;
        let limit = KEPT_STEPS * grid.spacing;
        let usable = limit.is_finite() && limit > 0.;
        if !usable || dims.iter().any(|&n| n < 3) || dims.iter().product::<usize>() != out.len() {
            return;
        }
        let coarse = Coarse::over(dims);
        // With no surface crossing an edge there is nothing to carry.
        let seeded = self.seed(grid, coarse, limit);
        self.kept = self.deepest_kept(grid);
        if seeded {
            self.sweep(grid, coarse);
            self.spread(grid, coarse, limit, out);
        }
    }

    /// The deepest value inside at a corner of a cell the surface crosses
    /// (marked by `mark_crossed`), leaving out the engine's word for no
    /// reading (the largest number a value can hold).
    fn deepest_kept(&self, grid: &SdfGrid<'_>) -> f32 {
        let nx = grid.dimensions[0];
        let words = nx.div_ceil(64);
        let mut deepest = 0f32;
        for (row, values) in grid.distances.chunks_exact(nx).enumerate() {
            for w in 0..words {
                let mut bits = self.crossed[row * words + w] & self.inside[row * words + w];
                while bits != 0 {
                    let depth = values[64 * w + bits.trailing_zeros() as usize].abs();
                    bits &= bits - 1;
                    if depth < f32::MAX {
                        deepest = deepest.max(depth);
                    }
                }
            }
        }
        deepest
    }

    /// Mark every corner of every cell whose corners have both signs, a row
    /// of 64 nodes a word at a time, from the four rows of nodes around each
    /// row of cells.
    fn mark_crossed(&mut self, grid: &SdfGrid<'_>) {
        let [nx, ny, nz] = grid.dimensions;
        let words = nx.div_ceil(64);
        self.inside.clear();
        self.inside.resize(words * ny * nz, 0);
        for (row, values) in grid.distances.chunks_exact(nx).enumerate() {
            let bits = &mut self.inside[row * words..(row + 1) * words];
            for (x, v) in values.iter().enumerate() {
                bits[x / 64] |= u64::from(v.is_sign_negative()) << (x % 64);
            }
        }
        self.crossed.clear();
        self.crossed.resize(self.inside.len(), 0);
        // The cells along a row run from node 0 to node nx - 2.
        let cells = |w: usize| -> u64 {
            let first = 64 * w;
            match (nx - 1).saturating_sub(first) {
                n if n >= 64 => u64::MAX,
                n => (1u64 << n) - 1,
            }
        };
        for z in 0..nz - 1 {
            for y in 0..ny - 1 {
                let rows = [
                    y + ny * z,
                    y + 1 + ny * z,
                    y + ny * (z + 1),
                    y + 1 + ny * (z + 1),
                ]
                .map(|r| r * words);
                // Of the four rows' nodes at each x: all inside, and any inside.
                let all = |w: usize| rows.iter().fold(u64::MAX, |m, &r| m & self.inside[r + w]);
                let any = |w: usize| rows.iter().fold(0, |m, &r| m | self.inside[r + w]);
                let mut before = 0u64;
                for w in 0..words {
                    let (all_here, any_here) = (all(w), any(w));
                    let (all_next, any_next) = if w + 1 < words {
                        (all(w + 1), any(w + 1))
                    } else {
                        (0, 0)
                    };
                    // Cell x has nodes x and x + 1 on each of the four rows.
                    let all_inside = all_here & (all_here >> 1 | all_next << 63);
                    let any_inside = any_here | (any_here >> 1 | any_next << 63);
                    let crossing = any_inside & !all_inside & cells(w);
                    // Each crossed cell's corners: nodes x and x + 1.
                    let corners = crossing | crossing << 1 | before >> 63;
                    before = crossing;
                    for &r in &rows {
                        self.crossed[r + w] |= corners;
                    }
                }
            }
        }
    }

    /// Mark, at each half-resolution node that is a corner of a cell the
    /// surface crosses, the nearest place where the sign changes along an
    /// edge of the eight cells around it; and start each other node within
    /// `limit` of the surface from the place where the sign changes nearest
    /// the point its slope leads to, in the cell holding that point. False if
    /// no node was marked.
    pub(crate) fn seed(&mut self, grid: &SdfGrid<'_>, coarse: Coarse, limit: f32) -> bool {
        self.mark_crossed(grid);
        let dist = grid.distances;
        let [nx, ny, nz] = grid.dimensions;
        let strides = [1, nx, nx * ny];
        let words = nx.div_ceil(64);
        self.nodes.clear();
        self.nodes
            .resize(coarse.padded.iter().product(), [f32::INFINITY; 4]);
        let mut seeded = false;
        for cz in 0..coarse.counts[2] {
            let z = Coarse::fine(cz, nz);
            for cy in 0..coarse.counts[1] {
                let y = Coarse::fine(cy, ny);
                let row = words * (y + ny * z);
                for cx in 0..coarse.counts[0] {
                    let x = Coarse::fine(cx, nx);
                    let p = [x, y, z];
                    let at = p.map(|v| v as f32);
                    let marked = bit(&self.crossed, row, x);
                    let found = if marked {
                        let lo = p.map(|v| v.saturating_sub(1));
                        let hi = std::array::from_fn(|a| (p[a] + 1).min(grid.dimensions[a] - 1));
                        nearest_crossing(grid, lo, hi, at)
                    } else {
                        // The slope needs a neighbour on each side.
                        let i = x + nx * (y + ny * z);
                        let d = dist[i];
                        let inner = (0..3).all(|a| p[a] > 0 && p[a] + 1 < grid.dimensions[a]);
                        if !inner || d.is_nan() || d.abs() > limit {
                            continue;
                        }
                        let slope = strides.map(|s| dist[i + s] - dist[i - s]);
                        let length = slope.iter().map(|v| v * v).sum::<f32>().sqrt();
                        if length == 0. || !length.is_finite() {
                            continue;
                        }
                        let led: [f32; 3] =
                            std::array::from_fn(|a| at[a] - d / grid.spacing * (slope[a] / length));
                        let lo: [usize; 3] = std::array::from_fn(|a| {
                            (led[a].floor().max(0.) as usize).min(grid.dimensions[a] - 2)
                        });
                        nearest_crossing(grid, lo, lo.map(|v| v + 1), led)
                    };
                    let Some(point) = found else {
                        continue;
                    };
                    let squared: f32 = (0..3).map(|a| (point[a] - at[a]).powi(2)).sum();
                    let held = squared * grid.spacing * grid.spacing;
                    let q: [f32; 3] =
                        std::array::from_fn(|a| grid.origin[a] + point[a] * grid.spacing);
                    let node = coarse.index([cx, cy, cz]);
                    self.nodes[node] = [q[0], q[1], q[2], if marked { -held } else { held }];
                    seeded |= marked;
                }
            }
        }
        seeded
    }

    /// One round: carry closest points forward, then backward, through the
    /// half-resolution grid. The marked nodes' own points stay as they are.
    pub(crate) fn sweep(&mut self, grid: &SdfGrid<'_>, coarse: Coarse) {
        self.sweep_with(grid, coarse, &coarse.offsets(1), &coarse.offsets(-1));
    }
    /// The round with the neighbours given for each sweep.
    pub(crate) fn sweep_with(
        &mut self,
        grid: &SdfGrid<'_>,
        coarse: Coarse,
        behind: &[isize],
        ahead: &[isize],
    ) {
        self.sweep_once::<true>(grid, coarse, behind);
        self.sweep_once::<false>(grid, coarse, ahead);
    }
    fn sweep_once<const FORWARD: bool>(
        &mut self,
        grid: &SdfGrid<'_>,
        coarse: Coarse,
        offsets: &[isize],
    ) {
        let along = |c: usize, count: usize| if FORWARD { c } else { count - 1 - c };
        let at = |a: usize, c: usize| {
            grid.origin[a] + Coarse::fine(c, grid.dimensions[a]) as f32 * grid.spacing
        };
        let [cx_count, cy_count, cz_count] = coarse.counts;
        for kz in 0..cz_count {
            let cz = along(kz, cz_count);
            let z = at(2, cz);
            for ky in 0..cy_count {
                let cy = along(ky, cy_count);
                let y = at(1, cy);
                let row = coarse.index([0, cy, cz]);
                for kx in 0..cx_count {
                    let cx = along(kx, cx_count);
                    let i = row + cx;
                    let mut best = self.nodes[i][3];
                    if best.is_sign_negative() {
                        continue;
                    }
                    let x = at(0, cx);
                    let mut from = usize::MAX;
                    for &o in offsets {
                        let j = i.wrapping_add_signed(o);
                        let q = self.nodes[j];
                        let e = [x - q[0], y - q[1], z - q[2]];
                        let s = e[0] * e[0] + e[1] * e[1] + e[2] * e[2];
                        if s < best {
                            best = s;
                            from = j;
                        }
                    }
                    if from != usize::MAX {
                        let q = self.nodes[from];
                        self.nodes[i] = [q[0], q[1], q[2], best];
                    }
                }
            }
        }
    }

    /// Give each fine node the distance read between the half-resolution
    /// nodes around it, with the engine's sign, except where it keeps the
    /// engine's value: at every corner of a cell the surface crosses, and
    /// within the kept band where that value lies within [`AGREE_STEPS`] of
    /// the reading. Counts the values within the band it replaces.
    pub(crate) fn spread(
        &mut self,
        grid: &SdfGrid<'_>,
        coarse: Coarse,
        limit: f32,
        out: &mut [f32],
    ) {
        let [nx, ny, nz] = grid.dimensions;
        let dist = grid.distances;
        let words = nx.div_ceil(64);
        let agree = AGREE_STEPS * grid.spacing;
        // Each half-resolution node's distance: to the closest point it holds
        // (one round reaches every node once any node is marked), or else the
        // engine's own value. Padding reads 0 and always has weight 0.
        self.values.clear();
        self.values.resize(self.nodes.len(), 0.);
        for cz in 0..coarse.counts[2] {
            for cy in 0..coarse.counts[1] {
                for cx in 0..coarse.counts[0] {
                    let i = coarse.index([cx, cy, cz]);
                    let held = self.nodes[i][3];
                    self.values[i] = if held.is_finite() {
                        held.abs().sqrt()
                    } else {
                        let f = [
                            Coarse::fine(cx, nx),
                            Coarse::fine(cy, ny),
                            Coarse::fine(cz, nz),
                        ];
                        dist[f[0] + nx * (f[1] + ny * f[2])].abs()
                    };
                }
            }
        }
        let xs: Vec<(usize, f32)> = (0..nx).map(|x| Coarse::between(x, nx)).collect();
        let [px, py, _] = coarse.padded;
        let mut replaced = 0;
        for z in 0..nz {
            let (cz, wz) = Coarse::between(z, nz);
            for y in 0..ny {
                let (cy, wy) = Coarse::between(y, ny);
                let row = nx * (y + ny * z);
                let bits = words * (y + ny * z);
                let base = coarse.index([0, cy, cz]);
                for (x, &(cx, wx)) in xs.iter().enumerate() {
                    let d = dist[row + x];
                    if !d.is_finite() || bit(&self.crossed, bits, x) {
                        continue;
                    }
                    let corner = |dx: usize, dy: usize, dz: usize| {
                        self.values[base + cx + dx + px * (dy + py * dz)]
                    };
                    let along = |dy: usize, dz: usize| {
                        corner(0, dy, dz) * (1. - wx) + corner(1, dy, dz) * wx
                    };
                    let near = along(0, 0) * (1. - wy) + along(1, 0) * wy;
                    let far = along(0, 1) * (1. - wy) + along(1, 1) * wy;
                    let read = near * (1. - wz) + far * wz;
                    if d.abs() <= limit {
                        if (d.abs() - read).abs() <= agree
                            || (d.abs() - self.held_near(grid, coarse, [x, y, z], [wx, wy, wz]))
                                .abs()
                                <= agree
                        {
                            continue;
                        }
                        replaced += 1;
                    }
                    out[row + x] = read.copysign(d);
                }
            }
        }
        self.replaced = replaced;
    }
    /// The distance from fine node `p` to the nearest of the closest points
    /// held by the half-resolution nodes it lies among (those it is read
    /// between, `weights` along each axis as `Coarse::between` gives them),
    /// or infinity if none holds one.
    fn held_near(
        &self,
        grid: &SdfGrid<'_>,
        coarse: Coarse,
        p: [usize; 3],
        weights: [f32; 3],
    ) -> f32 {
        let [nx, ny, nz] = grid.dimensions;
        let c = [
            Coarse::between(p[0], nx).0,
            Coarse::between(p[1], ny).0,
            Coarse::between(p[2], nz).0,
        ];
        let at: [f32; 3] = std::array::from_fn(|a| grid.origin[a] + p[a] as f32 * grid.spacing);
        let mut least = f32::INFINITY;
        for dz in 0..=usize::from(weights[2] > 0.) {
            for dy in 0..=usize::from(weights[1] > 0.) {
                for dx in 0..=usize::from(weights[0] > 0.) {
                    let q = self.nodes[coarse.index([c[0] + dx, c[1] + dy, c[2] + dz])];
                    if q[3].is_finite() {
                        least = least.min((0..3).map(|a| (at[a] - q[a]).powi(2)).sum());
                    }
                }
            }
        }
        least.sqrt()
    }
}

/// The place nearest the point `from` where the grid's sign changes along an
/// edge between the nodes from `lo` to `hi` (a block of cells), placed between
/// the edge's two values as the mesher places its vertices, in grid
/// coordinates. Sides are judged by the sign bit, as the engine's winding
/// gave them, so a buried node at no distance, -0, is inside.
fn nearest_crossing(
    grid: &SdfGrid<'_>,
    lo: [usize; 3],
    hi: [usize; 3],
    from: [f32; 3],
) -> Option<[f32; 3]> {
    let [nx, ny, _] = grid.dimensions;
    let strides = [1, nx, nx * ny];
    let span: [[usize; 2]; 3] = std::array::from_fn(|a| [lo[a], hi[a]]);
    let mut best = None;
    let mut least = f32::INFINITY;
    for z in span[2][0]..=span[2][1] {
        for y in span[1][0]..=span[1][1] {
            for x in span[0][0]..=span[0][1] {
                let a = [x, y, z];
                let i = x + nx * (y + ny * z);
                let da = grid.distances[i];
                for axis in 0..3 {
                    if a[axis] == span[axis][1] {
                        continue;
                    }
                    let db = grid.distances[i + strides[axis]];
                    if da.is_sign_negative() == db.is_sign_negative() || da.is_nan() || db.is_nan()
                    {
                        continue;
                    }
                    let t = da / (da - db);
                    let mut c = a.map(|v| v as f32);
                    c[axis] += if t.is_finite() { t.clamp(0., 1.) } else { 0.5 };
                    let s: f32 = (0..3).map(|k| (c[k] - from[k]).powi(2)).sum();
                    if s < least {
                        least = s;
                        best = Some(c);
                    }
                }
            }
        }
    }
    best
}

/// The pass as the WebAssembly module offers it, on the latest grid.
#[cfg(target_arch = "wasm32")]
mod exports {
    use super::TruePass;
    use crate::{SdfGrid, SCENE};
    use std::cell::RefCell;

    thread_local! {
        static PASS: RefCell<(TruePass, Vec<f32>)> = RefCell::new((TruePass::default(), Vec::new()));
    }

    /// Run the pass on the latest grid. The values, one per grid node in the
    /// grid's own order, stay readable until the next call.
    #[no_mangle]
    pub extern "C" fn true_distances() -> *const f32 {
        SCENE.with_borrow(|scene| {
            PASS.with_borrow_mut(|(pass, out)| {
                pass.run(&SdfGrid::from(&scene.volume), out);
                out.as_ptr()
            })
        })
    }

    /// The deepest value the latest run kept inside at a corner of a cell the
    /// surface crosses ([`TruePass::kept`]), in the grid's units.
    #[no_mangle]
    pub extern "C" fn true_distance_kept() -> f32 {
        PASS.with_borrow(|(pass, _)| pass.kept)
    }

    /// How many values within 4 grid steps of the surface the latest run took
    /// from its own reading ([`TruePass::replaced`]).
    #[no_mangle]
    pub extern "C" fn true_distance_replaced() -> u32 {
        PASS.with_borrow(|(pass, _)| u32::try_from(pass.replaced).unwrap_or(u32::MAX))
    }

    /// Where the latest grid's first node sits, along `axis`, in the
    /// coordinates of the samples the grid was built from.
    #[no_mangle]
    pub extern "C" fn grid_origin(axis: usize) -> f32 {
        SCENE.with_borrow(|scene| scene.volume.origin.get(axis).copied().unwrap_or(0.))
    }
}

#[cfg(test)]
#[path = "true_distance_tests.rs"]
mod tests;
