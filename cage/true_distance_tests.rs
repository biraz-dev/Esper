//! The true-distance pass, proved on the eleven cages of Esper's cage note
//! (docs/cage-in-esper.md, section 9) and on random poses of them:
//!
//! - The surface stays the engine's: every node keeps the engine's sign, and
//!   every node with a neighbour of the other sign among its 26 (every corner
//!   of a cell the surface crosses) keeps the engine's value, to the bit.
//!   The same check fails on a wrong pass that reads every value, the
//!   surface's own corners too, on every cage, so it is shown able to catch
//!   one every time it runs. It failed too with stage 1's own pass on a pose
//!   of the Crossing (a corner beside its crossing branches moved).
//! - Within 4 grid steps of the surface the engine's values stay where they
//!   are right, all of them to the bit on a form whose parts do not meet; and
//!   beside a crossing of a cage's own parts, where the engine reads the
//!   depth of a buried skin, or too deep, the pass reads the true depth, and
//!   neighbours do not come out unevenly (three crossings, below). It says
//!   how deep a value it keeps beside the surface there, and how many values
//!   within 4 steps it moved by over half a step (none on a block).
//! - Beyond 4 steps, at random grid nodes, the pass's value divided by the exact
//!   distance to the cage's surface triangles stays within 0.75 to 1.07 at 4
//!   to 8 grid steps and 0.85 to 1.06 at 8 to 13. Those are stage 1's pass's
//!   range over every such node of these cages (0.78 to 1.06, and 0.88 to
//!   1.047), rounded out. The note's trial found 0.89 to 1.04 and 0.95 to 1.03
//!   at fewer points; the rare nodes beyond those lie just past the 4 steps,
//!   where the pass reads the band's own values, and, below 1 (the safe
//!   side), where two parts of the surface are about equally near. A second
//!   round of sweeps was measured too: it brings 8 to 13 steps down to 1.04
//!   at most and leaves 4 to 8 as it was. The pass that measures from the
//!   surface's own crossings (stage 1c) reads 0.883 to 1.058 and 0.914 to
//!   1.042 at these nodes of the cages built in code, and 0.871 to 1.055 and
//!   0.906 to 1.040 on the lab's files. Started from the crossings beside the
//!   surface alone, as it was first built, it read up to 1.108 and 1.064 on
//!   the cages built in code and 1.223 and 1.112 on the lab's files (beside
//!   the Needle's thin shaft), and failed here: hence its starts at every
//!   half-resolution node within the band.
//! - Nodes are left out where the triangles are not the engine's surface: as
//!   in the note, inside a cage whose branches overlap, and where a node's
//!   nearest point on the triangles lies off the engine's surface by more than
//!   a fifth of a grid step (in a junction's fillet, or across a pinch).
//! - The same check fails on the engine's own values and on two wrong passes:
//!   one that leaves out a direction (straight down in the forward sweep) and
//!   one that carries distances instead of closest points. Each test runs the
//!   check on all three and asserts that it fails on each, so the check is
//!   shown able to catch them every time it runs. The tests were also run with
//!   each of the three put in the pass's place, and failed on the bounds each
//!   time, as they did before the pass was written.
//!
//! Without the `project` feature the cages are the four the lab builds in
//! code (the Rounded box and Curled tentacle starting forms, a 32-cell arch
//! and a 64-cell block) and random poses of them. With it, the seven cages
//! the lab keeps as files are read with the lab's own reader, with random
//! poses of four of them.
use super::{Coarse, TruePass, KEPT_STEPS};
use crate::{CageSurface, EdgeCrease, HexCage, SdfGrid, SurfaceTriangle};

type D = [f64; 3];
type Lattice = (Vec<D>, Vec<[u32; 8]>);

/// Bounds of the pass's value over the exact distance, by distance in grid
/// steps: stage 1's pass's range over every node these cages have in each
/// band (0.78 to 1.06, and 0.88 to 1.047), rounded out.
const BOUNDS: [(f64, f64, f64, f64); 2] = [(4., 8., 0.75, 1.07), (8., 13., 0.85, 1.06)];
/// Random grid nodes checked in each band on each cage.
const NODES: usize = 1000;

struct Rng(u64);
impl Rng {
    fn unit(&mut self) -> f64 {
        // A 64-bit linear congruential step; the top 53 bits as a fraction.
        self.0 = self
            .0
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        (self.0 >> 11) as f64 / (1u64 << 53) as f64
    }
    fn below(&mut self, n: usize) -> usize {
        ((self.unit() * n as f64) as usize).min(n - 1)
    }
}

// The lab's starting forms (cage.js) and the two cages made for the note.
fn rounded_box() -> Lattice {
    let points = (0..8)
        .map(|i| std::array::from_fn(|a| if i & (1 << a) != 0 { 0.72 } else { -0.72 }))
        .collect();
    (points, vec![[0, 1, 2, 3, 4, 5, 6, 7]])
}
fn curled_tentacle() -> Lattice {
    let path: [[f64; 2]; 10] = [
        [-1.72, -0.78],
        [-0.77, -0.78],
        [0.29, -0.78],
        [1.12, -0.51],
        [1.46, 0.20],
        [1.21, 0.96],
        [0.52, 1.36],
        [-0.24, 1.30],
        [-0.75, 0.84],
        [-0.78, 0.16],
    ];
    let mut points = Vec::new();
    let mut cells = Vec::new();
    for (i, [x, y]) in path.iter().copied().enumerate() {
        let a = path[i.saturating_sub(1)];
        let b = path[(i + 1).min(path.len() - 1)];
        let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
        let length = dx.hypot(dy);
        let r = 0.41 - 0.18 * i as f64 / (path.len() - 1) as f64;
        for z in [-r, r] {
            for u in [-r, r] {
                points.push([x - dy / length * u, y + dx / length * u, z]);
            }
        }
        if i > 0 {
            cells.push(std::array::from_fn(|j| (4 * (i - 1) + j) as u32));
        }
    }
    (points, cells)
}
/// A tube of `count` cells along a half circle.
fn arch(count: usize) -> Lattice {
    let mut points = Vec::new();
    let mut cells = Vec::new();
    for i in 0..=count {
        let a = std::f64::consts::PI * i as f64 / count as f64;
        let (s, c) = a.sin_cos();
        let r = 0.3;
        for v in 0..4 {
            let u = if v & 1 != 0 { r } else { -r };
            let w = if v & 2 != 0 { r } else { -r };
            points.push([c * 1.6 - c * u, s * 1.6 - s * u, w]);
        }
        if i > 0 {
            cells.push(std::array::from_fn(|k| (4 * (i - 1) + k) as u32));
        }
    }
    (points, cells)
}
/// An n by n by n block of cells, 1.44 across like the Rounded box.
fn block(n: u32) -> Lattice {
    cell_box([-0.72; 3], [0.72; 3], [n; 3])
}
/// A box from `low` to `high` cut into `counts` cells along the axes.
fn cell_box(low: D, high: D, counts: [u32; 3]) -> Lattice {
    let id = |x: u32, y: u32, z: u32| x + (counts[0] + 1) * (y + (counts[1] + 1) * z);
    let mut points = Vec::new();
    let mut cells = Vec::new();
    for z in 0..=counts[2] {
        for y in 0..=counts[1] {
            for x in 0..=counts[0] {
                let v = [x, y, z];
                points.push(std::array::from_fn(|a| {
                    low[a] + (high[a] - low[a]) * f64::from(v[a]) / f64::from(counts[a])
                }));
            }
        }
    }
    for z in 0..counts[2] {
        for y in 0..counts[1] {
            for x in 0..counts[0] {
                cells.push(std::array::from_fn(|i| {
                    let i = i as u32;
                    id(x + (i & 1), y + (i >> 1 & 1), z + (i >> 2 & 1))
                }));
            }
        }
    }
    (points, cells)
}
/// Two bars of three cells each, crossing like a plus sign, the second a
/// little taller, so that their tops do not lie in one plane.
fn crossing_bars() -> Lattice {
    let (mut points, mut cells) = cell_box([-1.2, -0.3, -0.3], [1.2, 0.3, 0.3], [3, 1, 1]);
    let (more, others) = cell_box([-0.3, -1.2, -0.42], [0.3, 1.2, 0.42], [1, 3, 1]);
    let first = points.len() as u32;
    points.extend(more);
    cells.extend(others.into_iter().map(|cell| cell.map(|i| i + first)));
    (points, cells)
}

/// Two blocks of flat faces and sharp edges, given by their low and high
/// corners, one through the other, the second turned by `lean` degrees
/// about x.
fn crossing_blocks(one: [D; 2], other: [D; 2], lean: f64, blend: f32) -> CageSurface {
    let (sin, cos) = lean.to_radians().sin_cos();
    let mut points = cell_box(one[0], one[1], [1; 3]).0;
    let turned = |[x, y, z]: D| [x, cos * y - sin * z, sin * y + cos * z];
    points.extend(
        cell_box(other[0], other[1], [1; 3])
            .0
            .into_iter()
            .map(turned),
    );
    let cells: [[u32; 8]; 2] = [0, 8].map(|first| std::array::from_fn(|i| first + i as u32));
    let edges = |cell: &[u32; 8]| {
        let cell = *cell;
        (0..8usize)
            .flat_map(|i| (0..3).map(move |a| [i, i | 1 << a]))
            .filter(|[i, j]| i != j)
            .map(move |ends| EdgeCrease {
                vertices: ends.map(|i| cell[i]),
                weight: 1.,
            })
    };
    let creases: Vec<_> = cells.iter().flat_map(edges).collect();
    let cage = HexCage::new(points.len(), &cells).unwrap();
    let framed = cage.subdivision().framed_triangles(&points, &creases);
    CageSurface::from_boundary_auto(&framed.unwrap().1, blend).unwrap()
}

/// A settled cage, the triangles it was built from, and whether its
/// branches overlap.
struct Case {
    name: String,
    surface: CageSurface,
    nearest: Nearest,
    overlapping: bool,
}
impl Case {
    fn new(name: String, triangles: &[SurfaceTriangle], surface: CageSurface) -> Self {
        let rows: Vec<f32> = triangles
            .iter()
            .flat_map(|t| std::iter::once(t.cell as f32).chain(t.points.into_iter().flatten()))
            .collect();
        let owners: std::collections::BTreeSet<_> = triangles.iter().map(|t| t.cell).collect();
        let overlapping = owners.len() > 1 && !crate::contact::find(&rows, None).is_empty();
        let h = f64::from(surface.voxel_size());
        Self {
            name,
            nearest: Nearest::new(triangles, 3. * h),
            surface,
            overlapping,
        }
    }
}

/// A cage built from its control points alone, as the lab's starting forms
/// are. None when a cell is folded (the poses below keep every cell whole).
fn plain(name: String, (points, cells): &Lattice, blend: f32) -> Option<Case> {
    for cell in cells {
        crate::validate_cell(&cell.map(|i| points[i as usize])).ok()?;
    }
    let cage = HexCage::new(points.len(), cells).ok()?;
    let (_, triangles) = cage.subdivision().framed_triangles(points, &[]).ok()?;
    let surface = CageSurface::from_boundary_auto(&triangles, blend).ok()?;
    Some(Case::new(name, &triangles, surface))
}

/// Move every point a little and one point further, keeping the pinned ones:
/// by up to a fifth and up to three fifths of the shortest edge of a cell.
fn pose(points: &[D], cells: &[[u32; 8]], pinned: &[u32], rng: &mut Rng) -> Vec<D> {
    let edge = cells
        .iter()
        .flat_map(|cell| {
            let edges =
                crate::HEX_FACES.map(|f| [0, 1, 2, 3].map(|k| (cell[f[k]], cell[f[(k + 1) % 4]])));
            edges.into_iter().flatten()
        })
        .map(|(a, b)| {
            let (p, q) = (points[a as usize], points[b as usize]);
            ((p[0] - q[0]).powi(2) + (p[1] - q[1]).powi(2) + (p[2] - q[2]).powi(2)).sqrt()
        })
        .fold(f64::INFINITY, f64::min);
    let mut moved: Vec<D> = points
        .iter()
        .map(|p| p.map(|v| v + (rng.unit() - 0.5) * 0.4 * edge))
        .collect();
    let far = rng.below(points.len());
    for v in &mut moved[far] {
        *v += (rng.unit() - 0.5) * 1.2 * edge;
    }
    for &id in pinned {
        moved[id as usize] = points[id as usize];
    }
    moved
}

/// Exact distances to the cage's triangles, which are sorted into cubes so
/// that a query looks only near its point.
struct Nearest {
    triangles: Vec<[D; 3]>,
    lo: D,
    size: f64,
    counts: [usize; 3],
    cubes: Vec<Vec<u32>>,
}
impl Nearest {
    fn new(triangles: &[SurfaceTriangle], size: f64) -> Self {
        let triangles: Vec<[D; 3]> = triangles
            .iter()
            .map(|t| t.points.map(|p| p.map(f64::from)))
            .collect();
        let points = || triangles.iter().flatten();
        let lo: D = std::array::from_fn(|a| points().fold(f64::INFINITY, |m, p| m.min(p[a])));
        let hi: D = std::array::from_fn(|a| points().fold(f64::NEG_INFINITY, |m, p| m.max(p[a])));
        let counts: [usize; 3] = std::array::from_fn(|a| ((hi[a] - lo[a]) / size) as usize + 1);
        let mut cubes = vec![Vec::new(); counts.iter().product()];
        let cube = |v: f64, a: usize| (((v - lo[a]) / size) as usize).min(counts[a] - 1);
        for (i, t) in triangles.iter().enumerate() {
            let range: [[usize; 2]; 3] = std::array::from_fn(|a| {
                let (min, max) = t
                    .iter()
                    .fold((f64::INFINITY, f64::NEG_INFINITY), |(m, n), p| {
                        (m.min(p[a]), n.max(p[a]))
                    });
                [cube(min, a), cube(max, a)]
            });
            for z in range[2][0]..=range[2][1] {
                for y in range[1][0]..=range[1][1] {
                    for x in range[0][0]..=range[0][1] {
                        cubes[x + counts[0] * (y + counts[1] * z)].push(i as u32);
                    }
                }
            }
        }
        Self {
            triangles,
            lo,
            size,
            counts,
            cubes,
        }
    }
    /// The distance from p to the triangles, and the nearest point on them.
    fn closest(&self, p: D) -> (f64, D) {
        // Cube coordinates of p, which may lie outside the cubes' box.
        let at: [isize; 3] =
            std::array::from_fn(|a| ((p[a] - self.lo[a]) / self.size).floor() as isize);
        let counts = self.counts.map(|c| c as isize);
        // Shells of cubes around p: after shell r, any triangle not yet met
        // lies more than r cube sizes from p.
        let start = (0..3)
            .map(|a| (-at[a]).max(at[a] - (counts[a] - 1)).max(0))
            .max()
            .unwrap();
        let mut best = (f64::INFINITY, p);
        for r in start.. {
            if best.0 <= (r - 1).max(0) as f64 * self.size {
                break;
            }
            let lo: [isize; 3] = std::array::from_fn(|a| (at[a] - r).max(0));
            let hi: [isize; 3] = std::array::from_fn(|a| (at[a] + r).min(counts[a] - 1));
            if (0..3).any(|a| lo[a] > hi[a]) {
                break;
            }
            for z in lo[2]..=hi[2] {
                for y in lo[1]..=hi[1] {
                    for x in lo[0]..=hi[0] {
                        let shell = (x - at[0])
                            .abs()
                            .max((y - at[1]).abs())
                            .max((z - at[2]).abs());
                        if shell != r {
                            continue;
                        }
                        let cube = (x + counts[0] * (y + counts[1] * z)) as usize;
                        for &t in &self.cubes[cube] {
                            let near = point_triangle(p, &self.triangles[t as usize]);
                            if near.0 < best.0 {
                                best = near;
                            }
                        }
                    }
                }
            }
        }
        best
    }
}

/// The distance from p to a triangle, and the triangle's nearest point
/// (Ericson, Real-Time Collision Detection 5.1.5).
fn point_triangle(p: D, [a, b, c]: &[D; 3]) -> (f64, D) {
    let sub = |u: D, v: D| -> D { std::array::from_fn(|i| u[i] - v[i]) };
    let dot = |u: D, v: D| u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
    let to = |q: D| (dot(sub(p, q), sub(p, q)).sqrt(), q);
    let at = |o: D, u: D, t: f64| -> D { std::array::from_fn(|i| o[i] + u[i] * t) };
    let (ab, ac, ap) = (sub(*b, *a), sub(*c, *a), sub(p, *a));
    let (d1, d2) = (dot(ab, ap), dot(ac, ap));
    if d1 <= 0. && d2 <= 0. {
        return to(*a);
    }
    let bp = sub(p, *b);
    let (d3, d4) = (dot(ab, bp), dot(ac, bp));
    if d3 >= 0. && d4 <= d3 {
        return to(*b);
    }
    let vc = d1 * d4 - d3 * d2;
    if vc <= 0. && d1 >= 0. && d3 <= 0. {
        return to(at(*a, ab, d1 / (d1 - d3)));
    }
    let cp = sub(p, *c);
    let (d5, d6) = (dot(ab, cp), dot(ac, cp));
    if d6 >= 0. && d5 <= d6 {
        return to(*c);
    }
    let vb = d5 * d2 - d1 * d6;
    if vb <= 0. && d2 >= 0. && d6 <= 0. {
        return to(at(*a, ac, d2 / (d2 - d6)));
    }
    let va = d3 * d6 - d5 * d4;
    if va <= 0. && d4 - d3 >= 0. && d5 - d6 >= 0. {
        return to(at(*b, sub(*c, *b), (d4 - d3) / ((d4 - d3) + (d5 - d6))));
    }
    let den = 1. / (va + vb + vc);
    to(at(at(*a, ab, vb * den), ac, vc * den))
}

/// Exact distances to the engine's own surface: its mesh, whose corners lie
/// on it.
fn meshed(surface: &CageSurface) -> Nearest {
    let mesh = surface.mesh();
    let corner = |i: u32| mesh.positions[i as usize];
    let triangles: Vec<SurfaceTriangle> = mesh
        .triangles
        .iter()
        .map(|t| t.map(corner))
        .chain(mesh.quads.iter().flat_map(|q| {
            let p = q.map(corner);
            [[p[0], p[1], p[2]], [p[0], p[2], p[3]]]
        }))
        .map(|points| SurfaceTriangle { points, cell: 0 })
        .collect();
    Nearest::new(&triangles, 3. * f64::from(surface.voxel_size()))
}

/// Ratios of values to exact distances at random nodes, per distance band.
struct Tally {
    label: &'static str,
    low: [f64; 2],
    high: [f64; 2],
    count: [usize; 2],
    worst: String,
}
impl Tally {
    fn new(label: &'static str) -> Self {
        Self {
            label,
            low: [f64::INFINITY; 2],
            high: [f64::NEG_INFINITY; 2],
            count: [0; 2],
            worst: String::new(),
        }
    }
    fn add(&mut self, band: usize, ratio: f64, at: impl Fn() -> String) {
        self.count[band] += 1;
        self.low[band] = self.low[band].min(ratio);
        self.high[band] = self.high[band].max(ratio);
        let (_, _, lo, hi) = BOUNDS[band];
        if !(lo..=hi).contains(&ratio) && self.worst.is_empty() {
            self.worst = at();
        }
    }
    fn within(&self) -> bool {
        (0..2).all(|b| self.low[b] >= BOUNDS[b].2 && self.high[b] <= BOUNDS[b].3)
    }
    fn summary(&self) -> String {
        format!(
            "{}: {:.3} to {:.3} at 4 to 8 steps ({} nodes), {:.3} to {:.3} at 8 to 13 ({} nodes){}",
            self.label,
            self.low[0],
            self.high[0],
            self.count[0],
            self.low[1],
            self.high[1],
            self.count[1],
            if self.worst.is_empty() {
                String::new()
            } else {
                format!("; first outside: {}", self.worst)
            }
        )
    }
}

/// A wrong pass: the right one with the straight-down neighbour left out of
/// the forward sweep.
fn without_straight_down(grid: &crate::SdfGrid<'_>) -> Vec<f32> {
    let mut out = grid.distances.to_vec();
    let coarse = Coarse::over(grid.dimensions);
    let limit = KEPT_STEPS * grid.spacing;
    let mut pass = TruePass::default();
    assert!(pass.seed(grid, coarse, limit));
    let down = coarse.padded[0] as isize * coarse.padded[1] as isize;
    let behind: Vec<isize> = coarse
        .offsets(1)
        .into_iter()
        .filter(|&o| o != -down)
        .collect();
    pass.sweep_with(grid, coarse, &behind, &coarse.offsets(-1));
    pass.spread(grid, coarse, limit, &mut out);
    out
}

/// A wrong pass: seeded and read the same way, but carrying each node's
/// distance plus the step to the next instead of a closest point.
fn carrying_distances(grid: &crate::SdfGrid<'_>) -> Vec<f32> {
    let coarse = Coarse::over(grid.dimensions);
    let limit = KEPT_STEPS * grid.spacing;
    let mut pass = TruePass::default();
    assert!(pass.seed(grid, coarse, limit));
    // The band's own distances, fixed; every other node starts unreached.
    let mut far: Vec<f32> = pass
        .nodes
        .iter()
        .map(|node| {
            if node[3].is_sign_negative() {
                (-node[3]).sqrt()
            } else {
                f32::INFINITY
            }
        })
        .collect();
    let fixed: Vec<bool> = pass
        .nodes
        .iter()
        .map(|node| node[3].is_sign_negative())
        .collect();
    // The length of each step, as a closest point's carrier would measure it.
    let lengths = super::BEHIND
        .map(|o| o.iter().map(|&v| (v * v) as f32).sum::<f32>().sqrt() * 2. * grid.spacing);
    for sign in [1isize, -1] {
        let offsets = coarse.offsets(sign);
        let order = |n: usize| -> Vec<usize> {
            if sign > 0 {
                (0..n).collect()
            } else {
                (0..n).rev().collect()
            }
        };
        for cz in order(coarse.counts[2]) {
            for cy in order(coarse.counts[1]) {
                for cx in order(coarse.counts[0]) {
                    let i = coarse.index([cx, cy, cz]);
                    if fixed[i] {
                        continue;
                    }
                    for (o, step) in offsets.iter().zip(lengths) {
                        far[i] = far[i].min(far[i.wrapping_add_signed(*o)] + step);
                    }
                }
            }
        }
    }
    for (node, far) in pass.nodes.iter_mut().zip(far) {
        if !node[3].is_sign_negative() && far < f32::INFINITY {
            node[3] = far * far;
        }
    }
    let mut out = grid.distances.to_vec();
    pass.spread(grid, coarse, limit, &mut out);
    out
}

/// A wrong pass: seeded and swept as the pass is, but with every value read
/// between the half-resolution nodes, the surface's own corners too.
fn reading_everything(grid: &SdfGrid<'_>) -> Vec<f32> {
    let coarse = Coarse::over(grid.dimensions);
    let mut pass = TruePass::default();
    assert!(pass.seed(grid, coarse, KEPT_STEPS * grid.spacing));
    pass.sweep(grid, coarse);
    // The spread works out each half-resolution node's distance.
    let mut out = grid.distances.to_vec();
    pass.spread(grid, coarse, KEPT_STEPS * grid.spacing, &mut out);
    let [nx, ny, nz] = grid.dimensions;
    for z in 0..nz {
        let (cz, wz) = Coarse::between(z, nz);
        for y in 0..ny {
            let (cy, wy) = Coarse::between(y, ny);
            for x in 0..nx {
                let (cx, wx) = Coarse::between(x, nx);
                let mut read = 0.;
                for k in 0..8 {
                    let [dx, dy, dz] = [0, 1, 2].map(|a| k >> a & 1);
                    let weight = [(wx, dx), (wy, dy), (wz, dz)]
                        .iter()
                        .map(|&(w, d)| if d == 1 { w } else { 1. - w })
                        .product::<f32>();
                    if weight > 0. {
                        read += weight * pass.values[coarse.index([cx + dx, cy + dy, cz + dz])];
                    }
                }
                let i = x + nx * (y + ny * z);
                out[i] = read.copysign(grid.distances[i]);
            }
        }
    }
    out
}

/// Whether `values` keep what the pass must keep of the engine's grid: every
/// node's sign; to the bit, the value of every node with a neighbour of the
/// other sign among its 26, that is every corner of a cell the surface
/// crosses (judged by the sign bit, as the engine's winding gave it).
/// Otherwise the first node where they do not.
fn keeps_the_surface(grid: &SdfGrid<'_>, values: &[f32]) -> Result<(), String> {
    let [nx, ny, nz] = grid.dimensions;
    let engine = grid.distances;
    let around = |v: usize, n: usize| v.saturating_sub(1)..=(v + 1).min(n - 1);
    for z in 0..nz {
        for y in 0..ny {
            for x in 0..nx {
                let i = x + nx * (y + ny * z);
                let (e, v) = (engine[i], values[i]);
                if e.to_bits() == v.to_bits() {
                    continue;
                }
                let at = [x, y, z];
                let inside = e.is_sign_negative();
                if v.is_sign_negative() != inside {
                    return Err(format!("node {at:?} changed sides, {e} to {v}"));
                }
                let crossed = around(z, nz).any(|c| {
                    around(y, ny).any(|b| {
                        around(x, nx)
                            .any(|a| engine[a + nx * (b + ny * c)].is_sign_negative() != inside)
                    })
                });
                if crossed {
                    return Err(format!(
                        "node {at:?}, beside the surface, moved from {e} to {v}"
                    ));
                }
            }
        }
    }
    Ok(())
}

/// The grid's value at p, read between nodes as the engine reads it.
fn sample(grid: &crate::SdfGrid<'_>, p: D) -> f64 {
    let [nx, ny, _] = grid.dimensions;
    let h = f64::from(grid.spacing);
    let at: D = std::array::from_fn(|a| (p[a] - f64::from(grid.origin[a])) / h);
    let corner: [usize; 3] =
        std::array::from_fn(|a| (at[a].floor().max(0.) as usize).min(grid.dimensions[a] - 2));
    let t: D = std::array::from_fn(|a| at[a] - corner[a] as f64);
    (0..8)
        .map(|k: usize| {
            let [x, y, z] = [0, 1, 2].map(|a| corner[a] + (k >> a & 1));
            let weight: f64 = (0..3)
                .map(|a| if k >> a & 1 == 1 { t[a] } else { 1. - t[a] })
                .product();
            weight * f64::from(grid.distances[x + nx * (y + ny * z)])
        })
        .sum()
}

/// The proof over a set of cages, one cage at a time: the surface kept on
/// every cage, and that check failing on a pass that reads every value; the
/// pass within the note's bounds at random nodes beyond the band, and that
/// check failing on the engine's own values and on two wrong passes.
struct Proof {
    rng: Rng,
    tallies: [Tally; 4],
}
impl Proof {
    fn new(seed: u64) -> Self {
        Self {
            rng: Rng(seed),
            tallies: [
                Tally::new("the pass"),
                Tally::new("the engine's own values"),
                Tally::new("a pass without straight down"),
                Tally::new("a pass carrying distances"),
            ],
        }
    }
    fn check(&mut self, case: Case) {
        let grid = case.surface.grid();
        let engine = grid.distances;
        let truer = grid.true_distances();
        assert_eq!(truer.len(), engine.len(), "{}", case.name);
        if let Err(at) = keeps_the_surface(&grid, &truer) {
            panic!("{}: {at}", case.name);
        }
        assert!(
            keeps_the_surface(&grid, &reading_everything(&grid)).is_err(),
            "{}: the check misses a pass that reads every value",
            case.name
        );
        let limit = KEPT_STEPS * grid.spacing;
        let wrong = [without_straight_down(&grid), carrying_distances(&grid)];
        let values: [&[f32]; 4] = [&truer, engine, &wrong[0], &wrong[1]];
        let [nx, ny, nz] = grid.dimensions;
        let h = f64::from(grid.spacing);
        let mut counts = [0; 2];
        for _ in 0..400 * NODES {
            if counts == [NODES; 2] {
                break;
            }
            let rng = &mut self.rng;
            let ijk = [
                1 + rng.below(nx - 2),
                1 + rng.below(ny - 2),
                1 + rng.below(nz - 2),
            ];
            let i = ijk[0] + nx * (ijk[1] + ny * ijk[2]);
            // Only nodes beyond the band, which the pass always sets, and only
            // those that can lie within 13 steps (the engine's values run at
            // most half as large again).
            // Inside a cage whose branches overlap, the triangles are not the
            // surface.
            let e = engine[i];
            if e.abs() <= limit || e.abs() > 20. * grid.spacing || (e < 0. && case.overlapping) {
                continue;
            }
            let p: D =
                std::array::from_fn(|a| f64::from(grid.origin[a] + ijk[a] as f32 * grid.spacing));
            let (exact, foot) = case.nearest.closest(p);
            // Nor are they where their nearest point lies off the engine's
            // surface: in a junction's fillet, or across a pinch.
            if sample(&grid, foot).abs() > 0.2 * h {
                continue;
            }
            let steps = exact / h;
            let Some(band) = BOUNDS
                .iter()
                .position(|&(a, b, ..)| (a..b).contains(&steps))
            else {
                continue;
            };
            if counts[band] == NODES {
                continue;
            }
            counts[band] += 1;
            for (tally, v) in self.tallies.iter_mut().zip(values) {
                let value = f64::from(v[i].abs());
                tally.add(band, value / exact, || {
                    let name = &case.name;
                    format!(
                        "{name}, node {ijk:?}, {steps:.2} steps out, value {:.2}",
                        value / h
                    )
                });
            }
        }
        assert_eq!(counts, [NODES; 2], "{}: too few nodes in a band", case.name);
    }
    fn finish(self) {
        let [right, engine, down, carried] = &self.tallies;
        assert!(right.within(), "{}", right.summary());
        for wrong in [engine, down, carried] {
            assert!(!wrong.within(), "the check misses {}", wrong.summary());
        }
    }
}

/// The four cages built in code, each settled and in two random poses with
/// every cell kept whole.
fn cages_built_in_code(mut each: impl FnMut(Case)) {
    let forms = [
        ("Rounded box", rounded_box()),
        ("Curled tentacle", curled_tentacle()),
        ("32-cell arch", arch(32)),
        ("64-cell block", block(4)),
    ];
    let mut rng = Rng(18);
    for (name, lattice) in &forms {
        each(plain(name.to_string(), lattice, 0.24).unwrap());
        let mut made = 0;
        for attempt in 0..40 {
            let moved = (
                pose(&lattice.0, &lattice.1, &[], &mut rng),
                lattice.1.clone(),
            );
            if let Some(case) = plain(format!("{name}, pose {attempt}"), &moved, 0.24) {
                each(case);
                made += 1;
                if made == 2 {
                    break;
                }
            }
        }
        assert_eq!(made, 2, "{name}: no whole pose in 40 tries");
    }
}

/// The seven cages the lab keeps as files, read with the lab's own reader,
/// and a random pose of four of them, as a drag would leave it, with every
/// cell kept whole.
#[cfg(feature = "project")]
fn cages_from_files(mut each: impl FnMut(Case)) {
    use crate::CageProject;
    let files = [
        ("Open handle", include_str!("examples/open-handle.esper")),
        ("Twin horns", include_str!("examples/twin-horns.esper")),
        ("Crossing", include_str!("examples/crossing.esper")),
        ("Needle", include_str!("examples/needle.esper")),
        ("Pinch", include_str!("examples/pinch.esper")),
        ("Pinched curl", include_str!("examples/pinched-curl.esper")),
        (
            "Concave inset",
            include_str!("review/concave-inset-after.esper"),
        ),
    ];
    // Needle and Pinched curl each have a folded cell as saved, and Pinch's
    // one cell folds under most poses.
    let posed = ["Open handle", "Twin horns", "Crossing", "Concave inset"];
    let mut rng = Rng(81);
    for (name, text) in files {
        let project = CageProject::read(text).unwrap();
        let boundary = project.boundary().unwrap();
        let surface = boundary.surface(project.blend()).unwrap();
        each(Case::new(name.to_string(), &boundary.triangles, surface));
        if posed.contains(&name) {
            let posed = (0..40).find_map(|_| {
                let moved = pose(
                    project.positions(),
                    project.cells(),
                    project.pinned_controls(),
                    &mut rng,
                );
                for cell in project.cells() {
                    crate::validate_cell(&cell.map(|i| moved[i as usize])).ok()?;
                }
                let boundary = project.evaluate_live(&moved, project.creases()).ok()?;
                let surface = boundary.surface(project.blend()).ok()?;
                Some(Case::new(
                    format!("{name}, a pose"),
                    &boundary.triangles,
                    surface,
                ))
            });
            each(posed.unwrap_or_else(|| panic!("{name}: no whole pose in 40 tries")));
        }
    }
}

#[test]
fn the_pass_is_true_beyond_the_band_on_the_cages_built_in_code_and_random_poses() {
    let mut proof = Proof::new(1218);
    cages_built_in_code(|case| proof.check(case));
    proof.finish();
}

#[cfg(feature = "project")]
#[test]
fn the_pass_is_true_beyond_the_band_on_the_lab_files_and_random_poses() {
    let mut proof = Proof::new(1812);
    cages_from_files(|case| proof.check(case));
    proof.finish();
}

// The deepest value the pass keeps inside at a corner of a cell the surface
// crosses, as a Shell wall must be thicker than it to hold there: at most a
// cell's diagonal on a smooth block, and where two bars cross, since the join
// reads its fillet from both their skins; and the deepest inside among the
// nodes with a node of the other sign among their 26 neighbours (as
// `keeps_the_surface` reckons the corners kept). The engine's first join read
// deeper than the diagonal beside a crossing: with that fault put back by
// hand, half as deep again about the crossing, the pass must still say so.
#[test]
fn the_pass_reports_the_deepest_value_it_keeps_beside_the_surface() {
    for (case, too_deep) in [
        (plain("Block".into(), &block(2), 0.).unwrap(), false),
        (
            plain("Crossing bars".into(), &crossing_bars(), 0.24).unwrap(),
            false,
        ),
        (
            plain("Crossing bars, too deep".into(), &crossing_bars(), 0.24).unwrap(),
            true,
        ),
    ] {
        let right = case.surface.grid();
        let deeper: Vec<f32> = (right.distances.iter().enumerate())
            .map(|(i, &d)| {
                let [nx, ny, _] = right.dimensions;
                let at = [i % nx, i / nx % ny, i / (nx * ny)];
                let near =
                    (0..3).all(|a| (right.origin[a] + at[a] as f32 * right.spacing).abs() < 0.6);
                if too_deep && near && d < 0. {
                    1.5 * d
                } else {
                    d
                }
            })
            .collect();
        let grid = SdfGrid {
            distances: &deeper,
            ..case.surface.grid()
        };
        let [nx, ny, nz] = grid.dimensions;
        let mut deepest = 0f32;
        for z in 0..nz {
            for y in 0..ny {
                for x in 0..nx {
                    let v = grid.distances[x + nx * (y + ny * z)];
                    let around = |n: usize, c: usize| c.saturating_sub(1)..=(c + 1).min(n - 1);
                    let beside = around(nz, z).any(|c| {
                        around(ny, y).any(|b| {
                            around(nx, x).any(|a| {
                                grid.distances[a + nx * (b + ny * c)].is_sign_negative()
                                    != v.is_sign_negative()
                            })
                        })
                    });
                    if beside && v.is_sign_negative() {
                        deepest = deepest.max(v.abs());
                    }
                }
            }
        }
        let mut pass = TruePass::default();
        pass.run(&grid, &mut Vec::new());
        let diagonal = 3f32.sqrt() * grid.spacing;
        assert_eq!(pass.kept, deepest, "{}", case.name);
        assert_eq!(
            pass.kept > diagonal,
            too_deep,
            "{}: {} against {diagonal}",
            case.name,
            pass.kept
        );
    }
}

// Two bars crossing like a plus sign, at the lab's blend. The engine's first join read the
// clay beside such a crossing up to about two steps too deep, so a Shell wall came out a third
// thinner there. The join is made another way now and reads those nodes right, so that fault is
// put back by hand here, for the pass must not lean on the engine for its depths. Of the 3,825
// nodes 2.5 to 3.5 steps deep that then read over half a step too deep (by 1.09 steps at the
// median), the pass reads 0.02 step off at the median and 0.97 at the worst, 3,565 of them within
// 0.15 step. Seen failing, on the worst and on the count within 0.15 step alike, on three wrong
// passes: one that keeps the engine's values wherever they lie within a whole step of the pass's
// own reading, not half a step (1.23 at the worst, 2,442 within 0.15 step), within three quarters
// of a step (1.19 and 2,951), and one that keeps every value within 4 steps (1.33 and 2,316).
#[test]
fn beside_a_crossing_of_the_cages_own_parts_the_pass_reads_the_true_depth() {
    let case = plain("Crossing bars".into(), &crossing_bars(), 0.24).unwrap();
    let right = case.surface.grid();
    // The old join's fault: from two steps deep, 0.6 to 2 steps too deep, by turns.
    let deeper: Vec<f32> = (right.distances.iter().enumerate())
        .map(|(i, &d)| {
            let [nx, ny, _] = right.dimensions;
            let at = [i % nx, i / nx % ny, i / (nx * ny)].map(|v| v as f32);
            let near = (0..3).all(|a| {
                let p = right.origin[a] + at[a] * right.spacing;
                p.abs() < 0.6
            });
            let depth = -d / right.spacing;
            let turns = at.map(|v| (0.7 * v).sin()).iter().sum::<f32>() / 3.;
            let fault = (depth - 2.).clamp(0., 1.) * (1.3 + 0.7 * turns);
            if near {
                d - fault * right.spacing
            } else {
                d
            }
        })
        .collect();
    let grid = SdfGrid {
        distances: &deeper,
        ..case.surface.grid()
    };
    let truer = grid.true_distances();
    let h = f64::from(grid.spacing);
    let surface = meshed(&case.surface);
    let [nx, ny, nz] = grid.dimensions;
    // At each node 2.5 to 3.5 steps deep that the engine reads more than half
    // a step too deep, how far the engine's depth and the pass's lie from the
    // true depth, in steps. The engine reads such nodes over 3 steps deep and,
    // here, at most about 2 steps too deep, so nodes it reads 3 to 8 steps
    // deep are measured.
    let (mut engine, mut pass) = (Vec::new(), Vec::new());
    for z in 1..nz - 1 {
        for y in 1..ny - 1 {
            for x in 1..nx - 1 {
                let i = x + nx * (y + ny * z);
                let read = -f64::from(grid.distances[i]) / h;
                if !(read > 3. && read <= 8.) {
                    continue;
                }
                let p: D = std::array::from_fn(|a| {
                    f64::from(grid.origin[a] + [x, y, z][a] as f32 * grid.spacing)
                });
                let depth = surface.closest(p).0 / h;
                if (2.5..=3.5).contains(&depth) && read - depth > 0.5 {
                    engine.push(read - depth);
                    pass.push(-f64::from(truer[i]) / h - depth);
                }
            }
        }
    }
    let median = |list: &[f64]| {
        let mut sorted = list.to_vec();
        sorted.sort_by(f64::total_cmp);
        sorted[sorted.len() / 2]
    };
    let count = pass.len();
    assert!(
        count >= 500,
        "only {count} nodes beside the crossing read too deep"
    );
    let worst = pass.iter().fold(0f64, |m, v| m.max(v.abs()));
    let within = pass.iter().filter(|v| v.abs() <= 0.15).count();
    let summary = format!(
        "{count} nodes 2.5 to 3.5 steps deep that the engine reads too deep, by {:.2} steps \
         at the median: the pass {:.2} off at the median and {worst:.2} at the worst, {within} \
         within 0.15 step",
        median(&engine),
        median(&pass)
    );
    assert!(median(&pass).abs() <= 0.15, "{summary}");
    assert!(within >= 3_300, "{summary}");
    assert!(worst <= 1., "{summary}");
}

/// Two blocks run through each other, the second leaning by so many degrees.
fn blocks_at(lean: f64) -> CageSurface {
    let level = [[-0.9, -0.5, -0.3], [0.9, 0.5, 0.3]];
    let leaning = [[-1.2, -0.7, -0.22], [1.2, 0.7, 0.22]];
    if lean == 0. {
        crossing_blocks(level, [[-0.3, -0.9, -0.3], [0.3, 0.7, 0.3]], 0., 0.24)
    } else {
        crossing_blocks(leaning, [[-0.3, -1.1, -0.6], [0.3, 1.1, 0.6]], lean, 0.24)
    }
}

// Under the surface where parts cross, where a Shell's inner skin lies. The engine's own values
// there are those of the buried skins (off by 1.4 to 2.3 steps at one node in a hundred of the
// band, by more than 3 at the worst). In the band the pass is within 0.27 of a step of the true
// depth at 99 nodes in 100, and deeper, to 14 steps, within 0.17; at most one pair of neighbours
// in 500 is unevenly off, by over 0.3 of a step, which is what shows as a ring of pimples, and as
// beads along the middle of a bar as thick as two walls; and hardly a value moves away from the
// truth. Along the tentacle, whose parts do not meet, 5 values move by a hair, at the band's very
// edge: the engine puts them just past it. Seen failing
// - on the rule before it (a value within half a step of its reading stays, the reading taken
//   between nodes): 0.37 to 0.42, one pair in 40, 357 values the worse for it, and deeper up to
//   0.49 and one pair in 13; or with the measured distance in place of the reading: one in 41;
// - deeper, with the reading between nodes taken across a ridge too (0.48, one pair in 14), or
//   measured afresh only where that reading is nearly level (0.47, also one in 14) or flatter than
//   0.96 (one in 297 along the tentacle);
// - on a held point not followed to the foot of the node (up to 0.29, one in 100, 762 values the
//   worse for it), and on one followed to a skin buried in the clay as well (12);
// - on the engine's word for the place it means with no look whether the surface passes there (15);
// - on no passing over from the one value to the other (77 there, 49 on the leaning ones);
// - and, along the tentacle and the bars, on half-resolution nodes that start from the places on
//   the grid's edges instead of from their feet (0.21 deeper).
#[test]
fn under_the_surface_where_parts_cross_the_pass_is_true_and_even() {
    let smooth = |lattice: Lattice| plain(String::new(), &lattice, 0.24).unwrap().surface;
    let mut faults = Vec::new();
    for (name, form) in [
        ("Curled tentacle", smooth(curled_tentacle())),
        ("Crossing bars", smooth(crossing_bars())),
        ("Level blocks", blocks_at(0.)),
        ("Leaning blocks", blocks_at(20.)),
    ] {
        let grid = form.grid();
        let truer = grid.true_distances();
        let surface = meshed(&form);
        let (h, [nx, ny, _]) = (grid.spacing, grid.dimensions);
        let band = KEPT_STEPS * h;
        // How far the pass's depth lies from the true one, in steps.
        let mut off = vec![f32::NAN; truer.len()];
        let (mut errors, mut deeper) = (Vec::new(), Vec::new());
        let (mut moved, mut worse) = (0, 0);
        for (i, (&engine, &value)) in grid.distances.iter().zip(&truer).enumerate() {
            if value >= 0. || value < -14. * h {
                continue;
            }
            let at = [i % nx, i / nx % ny, i / (nx * ny)];
            let p: D = std::array::from_fn(|a| f64::from(grid.origin[a] + at[a] as f32 * h));
            let depth = surface.closest(p).0 as f32;
            off[i] = (-value - depth) / h;
            if -value <= band {
                errors.push(off[i].abs());
                moved += usize::from(engine.to_bits() != value.to_bits());
                worse += usize::from(off[i].abs() > (engine.abs() - depth).abs() / h + 0.05);
            } else {
                deeper.push(off[i].abs());
            }
        }
        let (mut near, mut deep) = ([0; 2], [0; 2]);
        for i in 0..off.len() - nx * ny {
            for j in [i + 1, i + nx, i + nx * ny] {
                let gap = (off[i] - off[j]).abs();
                let (high, low) = (truer[i].max(truer[j]), truer[i].min(truer[j]));
                // (Nearer the surface than that a value is mostly a kept corner.)
                if gap.is_nan() || high >= -1.5 * h {
                    continue;
                }
                let pairs = if low >= -band { &mut near } else { &mut deep };
                *pairs = [pairs[0] + 1, pairs[1] + usize::from(gap > 0.3)];
            }
        }
        let [most, below] = [errors, deeper].map(|mut list| {
            list.sort_by(f32::total_cmp);
            list[list.len() * 99 / 100]
        });
        let meet = name != "Curled tentacle";
        let right = most < 0.29
            && below < 0.18
            && 400 * near[1] < near[0]
            && 400 * deep[1] < deep[0]
            && worse < 40
            && if meet { moved > 100 } else { moved < 20 };
        if !right {
            faults.push(format!(
                "{name}: {most:.3} of a step off at 99 of 100 nodes, {near:?} pairs uneven; \
                 deeper {below:.3}, {deep:?}; {moved} moved, {worse} the worse for it"
            ));
        }
    }
    assert!(faults.is_empty(), "\n{}", faults.join("\n"));
}

// Two bars run through each other, square to the grid. Along their middles up to four faces are as
// near, and the half-resolution nodes that a node there lies between can each hold the point of
// another face than its nearest. No node deeper than the band is too deep by more than 0.3 of a
// step (0.21). Seen failing on a measure that asks only the nodes it lies between (0.66), and not
// those to either side of one it is level with.
#[test]
fn along_the_middle_of_a_bar_no_depth_is_too_deep() {
    let (a, b, end) = (0.233, 0.2015, 0.9964);
    let long = [[-0.9, -a, -a], [end, a, a]];
    let across = [[-b, -0.7, -b], [b, end, b]];
    let form = crossing_blocks(long, across, 0., 0.12);
    let (grid, surface) = (form.grid(), meshed(&form));
    let truer = grid.true_distances();
    let (h, [nx, ny, _]) = (grid.spacing, grid.dimensions);
    let mut most = 0f32;
    let mut middle = 0;
    for (i, &value) in truer.iter().enumerate() {
        if value > -KEPT_STEPS * h {
            continue;
        }
        let at = [i % nx, i / nx % ny, i / (nx * ny)];
        let p: D = std::array::from_fn(|a| f64::from(grid.origin[a] + at[a] as f32 * h));
        most = most.max((-value - surface.closest(p).0 as f32) / h);
        middle += usize::from(value < -11.5 * h);
    }
    println!("too deep by {most:.3} of a step at the most, of {middle} nodes along the middles");
    assert!(
        middle > 100 && most < 0.3,
        "too deep by {most:.3} of a step"
    );
}

// Two pairs of bars through each other, aslant, from a search of sixty: how many nodes of the clay
// are too deep by over a quarter of a step, and how many neighbours are unevenly off by over 0.6 of
// one. A depth is measured to every place that may be the nearest, and to none that is not on the
// surface. Seen failing on a measure that asks only the half-resolution nodes a node lies between
// (64 too deep on the first pair), on one that never asks for the place the engine's own value means
// (6 on the second), and on one that takes that place unseen, though it may be a buried skin's (205
// uneven on the first, a ring of pimples).
#[test]
fn a_depth_is_measured_to_every_place_that_may_be_the_nearest_and_to_no_other() {
    let bars = [(0.228, 0.254, 1.191, 16.6), (0.169, 0.272, 1.081, 32.9)];
    let found = bars.map(|(a, b, end, lean): (f64, f64, f64, f64)| {
        let one = [[-0.9, -a, -a], [end, a, a]];
        let other = [[-b, -0.7, -b], [b, end, b]];
        let form = crossing_blocks(one, other, lean, 0.36);
        let (grid, surface) = (form.grid(), meshed(&form));
        let (h, [nx, ny, _]) = (grid.spacing, grid.dimensions);
        let mut off = grid.true_distances();
        for (i, value) in off.iter_mut().enumerate() {
            let at = [i % nx, i / nx % ny, i / (nx * ny)];
            let p: D = std::array::from_fn(|a| f64::from(grid.origin[a] + at[a] as f32 * h));
            *value = if *value < -1.5 * h {
                (-*value - surface.closest(p).0 as f32) / h
            } else {
                f32::NAN
            };
        }
        let deep = off.iter().filter(|&&off| off > 0.25).count();
        let beside = |i: usize| [i + 1, i + nx, i + nx * ny].map(|j| (off[i] - off[j]).abs());
        let gaps = (0..off.len() - nx * ny).flat_map(beside);
        [deep, gaps.filter(|&gap| gap > 0.6).count()]
    });
    println!("too deep, and uneven pairs: {found:?}");
    let [first, second] = found;
    assert!(first[0] < 40 && first[1] < 12, "{found:?}");
    assert!(second[0] < 4 && second[1] < 12, "{found:?}");
}

// Two blocks that lean apart leave a narrow groove between them, sharp at its bottom. Every place
// where the grid's sign changes along one of its lines is a place of the surface, so no node may
// say that it lies deeper than the way to the nearest of them. Within the band, where a Shell's
// inner skin mostly lies, it comes to 0.18 of a step at the most (beyond, where a node is read
// between others, to 0.58). Seen failing on a pass that asks for no crossing about the place it
// found (0.92: a wall 1.5 mm thick came out at 0.6 of that), or only where it found no foot at all
// (0.28), or for the one nearest that place (0.92), or in that place's own cell alone (0.68).
#[test]
fn under_a_narrow_groove_no_depth_reaches_past_its_bottom() {
    let still = [[-0.4, -0.6, -0.5], [0.4, 0.5, 0.]];
    let leaning = [[-0.4, -0.6, 0.05], [0.4, 0.5, 0.5]];
    let mut found = Vec::new();
    for lean in [20., 30., 40., 50., 60., 70., 80.] {
        let form = crossing_blocks(still, leaning, lean, 0.);
        let grid = form.grid();
        let truer = grid.true_distances();
        let (h, [nx, ny, nz]) = (grid.spacing, grid.dimensions);
        let inside = |i: usize| grid.distances[i].is_sign_negative();
        // A slice across the groove, midway along it, and the crossings of a few to either side.
        let middle = ((0. - grid.origin[0]) / h) as usize;
        let mut crossings = Vec::new();
        for z in 1..nz - 1 {
            for y in 1..ny - 1 {
                for x in middle - 6..middle + 7 {
                    let i = x + nx * (y + ny * z);
                    for (axis, stride) in [1, nx, nx * ny].into_iter().enumerate() {
                        if inside(i) != inside(i + stride) {
                            let mut at = [x as f32, y as f32, z as f32];
                            let (a, b) = (grid.distances[i], grid.distances[i + stride]);
                            at[axis] += a / (a - b);
                            crossings.push(at);
                        }
                    }
                }
            }
        }
        let mut most = 0f32;
        for z in 0..nz {
            for y in 0..ny {
                let i = middle + nx * (y + ny * z);
                let deep = -truer[i] / h;
                if !(1.8..KEPT_STEPS).contains(&deep) {
                    continue;
                }
                let node = [middle as f32, y as f32, z as f32];
                let far = |at: &[f32; 3]| (0..3).map(|a| (at[a] - node[a]).powi(2)).sum::<f32>();
                let nearest = crossings.iter().map(far).fold(f32::INFINITY, f32::min);
                most = most.max(deep - nearest.sqrt());
            }
        }
        found.push((lean, most));
    }
    println!("deeper than the way to the nearest crossing, by steps: {found:?}");
    assert!(found.iter().all(|f| f.1 < 0.2), "{found:?}");
}

// The places the half-resolution nodes start from lie on the surface: a third of a step from it at
// the most (0.24, 0.32 and 0.31), as the mesher's triangles lie from the values' own zero. A place
// that lies in the clay is carried to every node beyond it, and a Shell's inner skin comes out too
// near there. Beside a crossing a buried skin can run through a cell of which one corner stands
// outside, and the values mislead: seen failing on a foot taken without the look at how the values
// rise there (0.50, 0.52 and 0.43; a whole step on a tentacle pushed through itself), and with a
// buried skin's own places taken.
#[test]
fn each_place_that_a_measure_starts_from_lies_on_the_surface() {
    for lean in [0., 8., 20.] {
        let form = blocks_at(lean);
        let (grid, surface) = (form.grid(), meshed(&form));
        let mut pass = TruePass::default();
        let limit = KEPT_STEPS * grid.spacing;
        assert!(pass.seed(&grid, Coarse::over(grid.dimensions), limit));
        let held = pass.nodes.iter().filter(|q| q[0].is_finite());
        let off = |q: &[f32; 4]| surface.closest([q[0], q[1], q[2]].map(f64::from)).0;
        let most = held.map(off).fold(0f64, f64::max) / f64::from(grid.spacing);
        assert!(most < 0.36, "leaning by {lean}: {most:.2} of a step off");
    }
}

/// A ball 10 grid steps across its radius, as the engine measures one: true
/// values within its band and values a third too large beyond, where the
/// engine steps along the grid's axes. Beside it, two sheets the engine
/// measured that have nothing inside them, so that the grid's sign never
/// changes across them: values near zero in empty space, 16 steps out, as a
/// cage folded back through itself or pulled into a spike too thin for the
/// grid leaves them; and inside the ball, near zero below its middle, as two
/// branches run through each other leave their buried skins.
struct Sheets {
    dims: [usize; 3],
    engine: Vec<f32>,
    /// The distance from each node to the ball, negative inside.
    exact: Vec<f32>,
    /// The distance from each node to the nearer sheet.
    sheet: Vec<f32>,
}
fn ball_and_sheets() -> Sheets {
    let dims = [64, 48, 48];
    let centre = [20.3, 24.2, 24.1];
    let to_square = |p: [f32; 3], x: f32, lo: f32, hi: f32| {
        let off = |v: f32| (lo - v).max(v - hi).max(0.);
        ((p[0] - x).powi(2) + off(p[1]).powi(2) + off(p[2]).powi(2)).sqrt()
    };
    let count = dims.iter().product();
    let (mut engine, mut exact, mut sheet) = (
        Vec::with_capacity(count),
        Vec::with_capacity(count),
        Vec::with_capacity(count),
    );
    for z in 0..dims[2] {
        for y in 0..dims[1] {
            for x in 0..dims[0] {
                let p = [x, y, z].map(|v| v as f32);
                let ball = (0..3)
                    .map(|a| (p[a] - centre[a]).powi(2))
                    .sum::<f32>()
                    .sqrt()
                    - 10.;
                let outer = to_square(p, 46., 12., 36.);
                let inner = to_square(p, 20., 20., 28.);
                let value = if ball.abs() <= 4. {
                    ball
                } else {
                    ball * 4. / 3.
                };
                engine.push(if ball < 0. {
                    -(-value).min(inner)
                } else {
                    value.min(outer)
                });
                exact.push(ball);
                sheet.push(if ball < 0. { inner } else { outer });
            }
        }
    }
    Sheets {
        dims,
        engine,
        exact,
        sheet,
    }
}

// Seen failing on the pass before it left out such sheets (706 nodes read as
// if on a surface): it kept their values, as within 4 grid steps of a surface,
// and carried distances out from them, so a ball blended 8 mm from a Concave
// inset pulled into a spike added 78 mm³ of clay where the form has none, and
// a Shell kept clay round a buried skin. Seen failing too on three wrong
// cures: one that only stops the sheets' closest points (706: the values
// along the sheets kept), one that only takes the distance read between
// coarse nodes where a value lies well below it (706: the coarse nodes still
// measure to the sheets), and one that judges sides by `< 0.` (81: a buried
// skin's -0 reads as outside).
#[test]
fn a_sheet_with_nothing_inside_it_is_no_surface_and_the_pass_measures_past_it() {
    let s = ball_and_sheets();
    let grid = crate::SdfGrid {
        origin: [0.; 3],
        frame: Default::default(),
        spacing: 1.,
        dimensions: s.dims,
        distances: &s.engine,
    };
    let truer = grid.true_distances();
    let mut moved_near = 0;
    let mut ghosts = 0;
    let mut off = Tally::new("near the sheets");
    for (i, &value) in truer.iter().enumerate() {
        let exact = s.exact[i];
        // The ball's own band, nearer the ball than a sheet, is kept to the bit.
        if exact.abs() <= KEPT_STEPS
            && s.sheet[i] > exact.abs() + 4.
            && value.to_bits() != s.engine[i].to_bits()
        {
            moved_near += 1;
        }
        // Nothing more than 3 steps from the ball reads as if on a surface.
        if exact.abs() > 3. && value.abs() < 0.25 {
            ghosts += 1;
        }
        // Near a sheet, the distance read is the distance to the ball.
        if s.sheet[i] <= 2. && exact.abs() > 4. {
            let band = usize::from(exact.abs() >= 8.);
            off.add(band, f64::from(value.abs() / exact.abs()), || {
                format!("node {i}")
            });
        }
    }
    assert_eq!(moved_near, 0, "values within 4 steps of the ball changed");
    assert_eq!(
        ghosts, 0,
        "{ghosts} nodes more than 3 steps from the ball read under a quarter step"
    );
    assert!(off.count[0] > 0 && off.count[1] > 0, "{}", off.summary());
    assert!(off.within(), "{}", off.summary());
}
