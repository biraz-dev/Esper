//! True distances beyond the engine's narrow band.
//!
//! The engine keeps exact distances only within about two grid steps of the
//! surface. Beyond them it extends the values by steps along the grid's axes,
//! and those run up to 42% too large 8 to 13 steps out. Esper reads a cage's
//! grid as far as a blend reaches, as deep as a Shell wall and wherever its
//! display steps, so this pass makes the far values true distances:
//!
//! - The engine's values within 4 grid steps of the surface stay exactly as
//!   they are, to the bit. The cells that hold the surface lie well inside
//!   those 4 steps, so the surface itself never moves.
//! - The engine's sign stays everywhere: inside and outside are decided by the
//!   engine's winding, not by this pass.
//! - On a grid of half the resolution, each node within the 4 steps marks the
//!   closest point of the surface, along the grid's own slope. One round of two
//!   sweeps (forward through the 13 neighbours met before a node, then backward
//!   through the other 13) carries those closest points outward to every node.
//! - Each half-resolution node's distance is then its distance to the closest
//!   point it holds, and each node beyond the 4 steps reads those distances
//!   between the half-resolution nodes around it (trilinear interpolation), as
//!   the cage note's trial did.
use crate::SdfGrid;

/// Grid steps from the surface within which the engine's values are kept.
pub const KEPT_STEPS: f32 = 4.;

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
    /// distance. The distance is stored negative at the nodes within the kept
    /// band, whose points stay fixed. Padding and unreached nodes hold no
    /// point (infinite coordinates).
    nodes: Vec<[f32; 4]>,
    /// Each half-resolution node's distance, laid out as `nodes`.
    values: Vec<f32>,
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
    /// The grid's values with true distances beyond 4 grid steps of the
    /// surface, ordered as the grid's own: x first, then y, then z.
    pub fn true_distances(&self) -> Vec<f32> {
        let mut out = Vec::new();
        TruePass::default().run(self, &mut out);
        out
    }
}

impl TruePass {
    /// Write the grid's true distances into `out`, replacing its contents.
    pub(crate) fn run(&mut self, grid: &SdfGrid<'_>, out: &mut Vec<f32>) {
        out.clear();
        out.extend_from_slice(grid.distances);
        let dims = grid.dimensions;
        let limit = KEPT_STEPS * grid.spacing;
        let usable = limit.is_finite() && limit > 0.;
        if !usable || dims.iter().any(|&n| n < 3) || dims.iter().product::<usize>() != out.len() {
            return;
        }
        let coarse = Coarse::over(dims);
        // With no surface point within the band there is nothing to carry.
        if self.seed(grid, coarse, limit) {
            self.sweep(grid, coarse);
            self.spread(grid, coarse, limit, out);
        }
    }

    /// Mark the closest surface point of each half-resolution node within
    /// the kept band, along the fine grid's slope there. False if there was
    /// none.
    pub(crate) fn seed(&mut self, grid: &SdfGrid<'_>, coarse: Coarse, limit: f32) -> bool {
        let dist = grid.distances;
        let [nx, ny, nz] = grid.dimensions;
        let strides = [1, nx, nx * ny];
        self.nodes.clear();
        self.nodes
            .resize(coarse.padded.iter().product(), [f32::INFINITY; 4]);
        let mut any = false;
        for cz in 0..coarse.counts[2] {
            let z = Coarse::fine(cz, nz);
            for cy in 0..coarse.counts[1] {
                let y = Coarse::fine(cy, ny);
                for cx in 0..coarse.counts[0] {
                    let x = Coarse::fine(cx, nx);
                    // The slope needs a neighbour on each side.
                    if x == 0 || y == 0 || z == 0 || x + 1 == nx || y + 1 == ny || z + 1 == nz {
                        continue;
                    }
                    let i = x + nx * (y + ny * z);
                    let d = dist[i];
                    if d.is_nan() || d.abs() > limit {
                        continue;
                    }
                    let slope = strides.map(|s| dist[i + s] - dist[i - s]);
                    let length = slope.iter().map(|v| v * v).sum::<f32>().sqrt();
                    if length == 0. || !length.is_finite() {
                        continue;
                    }
                    let p = [x, y, z];
                    let q: [f32; 3] = std::array::from_fn(|a| {
                        grid.origin[a] + p[a] as f32 * grid.spacing - d * (slope[a] / length)
                    });
                    self.nodes[coarse.index([cx, cy, cz])] = [q[0], q[1], q[2], -(d * d)];
                    any = true;
                }
            }
        }
        any
    }

    /// One round: carry closest points forward, then backward, through the
    /// half-resolution grid. The band's own points stay as they are.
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

    /// Give each fine node beyond the kept band the distance read between the
    /// half-resolution nodes around it, with the engine's sign. Within the
    /// band, `out` keeps the engine's values.
    pub(crate) fn spread(
        &mut self,
        grid: &SdfGrid<'_>,
        coarse: Coarse,
        limit: f32,
        out: &mut [f32],
    ) {
        let [nx, ny, nz] = grid.dimensions;
        let dist = grid.distances;
        // Each half-resolution node's distance: to the closest point it holds
        // (one round reaches every node once any node is seeded), or else the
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
        for z in 0..nz {
            let (cz, wz) = Coarse::between(z, nz);
            for y in 0..ny {
                let (cy, wy) = Coarse::between(y, ny);
                let row = nx * (y + ny * z);
                let base = coarse.index([0, cy, cz]);
                for (x, &(cx, wx)) in xs.iter().enumerate() {
                    let d = dist[row + x];
                    if d.abs() <= limit || !d.is_finite() {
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
                    out[row + x] = (near * (1. - wz) + far * wz).copysign(d);
                }
            }
        }
    }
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
