//! Finer where detailed: an export's mesh remade on a finer lattice in the
//! cells where it misses the true surface, joined watertight to the rest.
//!
//! The mesher (`sdf::triangulate_with`) cuts every lattice cell into six
//! tetrahedra around one body diagonal and joins the surface with straight
//! lines, so where the true surface bends within a cell (a crease, a fine
//! ridge) the mesh cuts it off. Here, after sharpening:
//!
//! 1. Each triangle's centroid is checked against the true field; a cell
//!    whose triangles stray more than `STRAY` of a step is marked.
//! 2. The cells to refine are those marked and their neighbours, so the
//!    join lies on plain surface. A cell is refined only when it and all 26
//!    around it are as the mesher made them (`plain`): sharpened creases and
//!    corners are never replaced.
//! 3. Inside those cells the lattice is `factor` times finer. A fine point
//!    takes the true field only when every base cell holding it is refined;
//!    on a face, edge or corner shared with a cell left as it was it takes
//!    the value the mesher's own tetrahedra give there (linear over each
//!    tetrahedron face). So the fine surface meets that face along the very
//!    straight segment the coarse cell has there.
//! 4. A fine edge on a coarse edge or face diagonal takes the coarse vertex
//!    itself, bit for bit. On each shared face the fine side's segments make
//!    a chain between the coarse segment's two ends, and the coarse triangle
//!    holding that segment is fanned over the chain: watertight by
//!    construction, with nothing stitched by distance.
//!
//! Anything unexpected (a vertex not found, a chain that does not close)
//! leaves the mesh exactly as it was.

use crate::fasthash::{FastMap, FastSet};
use crate::sdf::Lattice;

const FLOATS: usize = 21;
/// A cell is marked when a triangle's centroid lies further than this
/// fraction of a step from the true surface.
pub(crate) const STRAY: f64 = 0.05;

const CORNERS: [[i64; 3]; 8] = [
    [0, 0, 0],
    [1, 0, 0],
    [1, 1, 0],
    [0, 1, 0],
    [0, 0, 1],
    [1, 0, 1],
    [1, 1, 1],
    [0, 1, 1],
];
const TETS: [[usize; 4]; 6] = [
    [0, 5, 1, 6],
    [0, 1, 2, 6],
    [0, 2, 3, 6],
    [0, 3, 7, 6],
    [0, 7, 4, 6],
    [0, 4, 5, 6],
];

type Cell = [i64; 3];
type Key = [u32; 9];
/// A vertex by the lattice edge it lies on, in fine coordinates: a fine
/// edge (p, p + d), or a coarse edge (L f, (L + d) f).
type Edge = ([i64; 3], [i64; 3]);

/// What a refinement did.
#[derive(Default, Debug, Clone, Copy)]
pub(crate) struct Report {
    /// Cells whose triangles strayed.
    pub(crate) marked: usize,
    /// Cells remade finer.
    pub(crate) refined: usize,
    /// Triangles before and after.
    pub(crate) before: usize,
    pub(crate) after: usize,
    /// True field evaluations made.
    pub(crate) evaluations: usize,
    /// Why nothing was changed, when something was marked but left.
    pub(crate) declined: Option<&'static str>,
    /// Edges not met once each way by another triangle's, before and after
    /// (by position): a refinement that would open any is undone.
    pub(crate) open_before: usize,
    pub(crate) open_after: usize,
}

/// Directed edges without exactly one matching reverse edge, by position.
fn open_edges(parts: &[f32]) -> usize {
    let mut edges: FastMap<([u32; 3], [u32; 3]), i32> = FastMap::default();
    for t in parts.as_chunks::<FLOATS>().0 {
        let c = [corner(t, 0), corner(t, 1), corner(t, 2)];
        for k in 0..3 {
            *edges.entry((c[k], c[(k + 1) % 3])).or_insert(0) += 1;
        }
    }
    edges
        .iter()
        .filter(|&(&(a, b), &n)| n != 1 || edges.get(&(b, a)).copied() != Some(1))
        .count()
}

/// The base lattice an export was meshed on: its samples, as the mesher
/// read them.
pub(crate) struct Base<'a> {
    pub(crate) values: &'a [f32],
    pub(crate) dims: [usize; 3],
    pub(crate) lattice: Lattice,
    /// Whether the samples were kept off zero (`sdf::kept_off_zero`): the
    /// fine lattice's true samples are then kept so too, at its own step.
    pub(crate) kept_off_zero: bool,
}

impl Base<'_> {
    fn cells(&self) -> [i64; 3] {
        self.dims.map(|n| n as i64 - 1)
    }
    fn value(&self, p: [i64; 3]) -> f32 {
        let [nx, ny, _] = self.dims;
        self.values[((p[2] as usize * ny) + p[1] as usize) * nx + p[0] as usize]
    }
    /// A base sample's position, exactly as `Lattice::point` gives it.
    fn point(&self, p: [i64; 3]) -> [f32; 3] {
        let l = &self.lattice;
        crate::axes(|a| (((l.origin[a] + p[a]) as f64 + l.offset[a]) * l.step) as f32)
    }
    /// The cell holding a world point, if any.
    fn cell_of(&self, p: [f64; 3]) -> Option<Cell> {
        let l = &self.lattice;
        let cells = self.cells();
        let mut cell = [0i64; 3];
        for a in 0..3 {
            let local = (p[a] / l.step - l.offset[a]).floor() - l.origin[a] as f64;
            if !(local >= 0. && local < cells[a] as f64) {
                return None;
            }
            cell[a] = local as i64;
        }
        Some(cell)
    }
}

fn corner(t: &[f32], c: usize) -> [u32; 3] {
    [
        t[c * 7].to_bits(),
        t[c * 7 + 1].to_bits(),
        t[c * 7 + 2].to_bits(),
    ]
}

/// A triangle's corner positions, rotated to start at the least: the same
/// key for the same oriented triangle whichever corner it starts at.
fn key(t: &[f32]) -> Key {
    let c = [corner(t, 0), corner(t, 1), corner(t, 2)];
    let first = (0..3).min_by_key(|&i| c[i]).unwrap();
    let mut out = [0u32; 9];
    for k in 0..3 {
        out[k * 3..k * 3 + 3].copy_from_slice(&c[(first + k) % 3]);
    }
    out
}

fn centroid(t: &[f32]) -> [f64; 3] {
    crate::axes(|a| (t[a] as f64 + t[a + 7] as f64 + t[a + 14] as f64) / 3.)
}

fn neighbours(cell: Cell) -> impl Iterator<Item = Cell> {
    (0..27).map(move |i| {
        [
            cell[0] + i % 3 - 1,
            cell[1] + i / 3 % 3 - 1,
            cell[2] + i / 9 - 1,
        ]
    })
}

/// The mesher's vertex on the base edge from `a` to `a + d` (`d` one of the
/// seven positive diagonals), as `triangulate_with` places it.
fn coarse_vertex(base: &Base, a: [i64; 3], d: [i64; 3]) -> [f32; 3] {
    let b = [a[0] + d[0], a[1] + d[1], a[2] + d[2]];
    let (da, db) = (base.value(a), base.value(b));
    let (pa, pb) = (base.point(a), base.point(b));
    let t = (da / (da - db)).clamp(0., 1.);
    crate::axes(|k| pa[k] + (pb[k] - pa[k]) * t)
}

struct Refiner<'a, 'b> {
    base: &'b Base<'a>,
    factor: i64,
    fine: Lattice,
    exact: &'b dyn Fn([f64; 3]) -> f64,
    refined: FastSet<Cell>,
    values: FastMap<[i64; 3], f32>,
    evaluations: usize,
    positions: Vec<[f32; 3]>,
    edges: Vec<Edge>,
    ids: FastMap<Edge, u32>,
}

impl Refiner<'_, '_> {
    fn holding(&self, doubled: [i64; 3]) -> bool {
        // `doubled` is twice a fine coordinate: a base line where it is a
        // multiple of 2 * factor.
        let span = 2 * self.factor;
        let options = doubled.map(|v| {
            if v.rem_euclid(span) == 0 {
                [v / span - 1, v / span]
            } else {
                let c = v.div_euclid(span);
                [c, c]
            }
        });
        for x in options[0] {
            for y in options[1] {
                for z in options[2] {
                    if !self.refined.contains(&[x, y, z]) {
                        return false;
                    }
                }
            }
        }
        true
    }

    fn fine_point(&self, p: [i64; 3]) -> [f32; 3] {
        let l = &self.fine;
        crate::axes(|a| (((l.origin[a] + p[a]) as f64 + l.offset[a]) * l.step) as f32)
    }

    /// The value the coarse tetrahedra give at a fine point on a base face.
    fn linear(&self, p: [i64; 3]) -> f32 {
        let f = self.factor;
        let Some(axis) = (0..3).find(|&a| p[a].rem_euclid(f) == 0) else {
            unreachable!("a point inside one refined cell is refined");
        };
        let (u, v) = ((axis + 1) % 3, (axis + 2) % 3);
        let (u, v) = (u.min(v), u.max(v));
        let mut low = [0i64; 3];
        low[axis] = p[axis] / f;
        low[u] = p[u].div_euclid(f);
        low[v] = p[v].div_euclid(f);
        let (fu, fv) = (p[u] - low[u] * f, p[v] - low[v] * f);
        let at = |du: i64, dv: i64| {
            let mut q = low;
            q[u] += du;
            q[v] += dv;
            self.base.value(q) as f64
        };
        let (s, t) = (fu as f64 / f as f64, fv as f64 / f as f64);
        let f00 = at(0, 0);
        let value = if fu == fv {
            // On the face's diagonal, the diagonal's own line: monotone.
            f00 + (at(1, 1) - f00) * s
        } else if fu > fv {
            let f10 = at(1, 0);
            f00 + (f10 - f00) * s + (at(1, 1) - f10) * t
        } else {
            let f01 = at(0, 1);
            f00 + (f01 - f00) * t + (at(1, 1) - f01) * s
        };
        value as f32
    }

    fn value(&mut self, p: [i64; 3]) -> f32 {
        if let Some(&value) = self.values.get(&p) {
            return value;
        }
        let value = if self.holding(p.map(|v| 2 * v)) {
            let q = self.fine_point(p);
            self.evaluations += 1;
            let exact = (self.exact)(q.map(|c| c as f64)) as f32;
            if exact.is_finite() {
                if self.base.kept_off_zero {
                    crate::sdf::kept_off_zero(exact, self.fine.step)
                } else {
                    exact
                }
            } else {
                self.linear(p)
            }
        } else {
            self.linear(p)
        };
        self.values.insert(p, value);
        value
    }

    /// The vertex on fine edge (p, p + d): the coarse one where the edge lies
    /// on a coarse edge or face diagonal that keeps linear values.
    fn vertex(&mut self, p: [i64; 3], d: [i64; 3], vp: f32, vq: f32) -> u32 {
        let f = self.factor;
        let q = [p[0] + d[0], p[1] + d[1], p[2] + d[2]];
        let remainder = (0..3).find(|&a| d[a] == 1).map(|a| p[a].rem_euclid(f));
        let on_line = (0..3).all(|a| {
            if d[a] == 0 {
                p[a].rem_euclid(f) == 0
            } else {
                Some(p[a].rem_euclid(f)) == remainder
            }
        });
        let middle = [p[0] + q[0], p[1] + q[1], p[2] + q[2]];
        let key: Edge = if on_line && d.iter().sum::<i64>() < 3 && !self.holding(middle) {
            let r = remainder.unwrap_or(0);
            let low = [0, 1, 2].map(|a| (p[a] - if d[a] == 1 { r } else { 0 }) / f);
            (low.map(|v| v * f), [0, 1, 2].map(|a| (low[a] + d[a]) * f))
        } else {
            (p, q)
        };
        if let Some(&id) = self.ids.get(&key) {
            return id;
        }
        let position =
            if key.1[0] - key.0[0] > 1 || key.1[1] - key.0[1] > 1 || key.1[2] - key.0[2] > 1 {
                let low = key.0.map(|v| v / f);
                coarse_vertex(self.base, low, d)
            } else {
                let (pa, pb) = (self.fine_point(p), self.fine_point(q));
                let t = (vp / (vp - vq)).clamp(0., 1.);
                crate::axes(|k| pa[k] + (pb[k] - pa[k]) * t)
            };
        let id = self.positions.len() as u32;
        self.positions.push(position);
        self.edges.push(key);
        self.ids.insert(key, id);
        id
    }

    /// The fine triangles of one refined cell, as vertex ids, facing out.
    fn mesh_cell(&mut self, cell: Cell, out: &mut Vec<[u32; 3]>) {
        let f = self.factor;
        for sz in 0..f {
            for sy in 0..f {
                for sx in 0..f {
                    let p0 = [cell[0] * f + sx, cell[1] * f + sy, cell[2] * f + sz];
                    let points = CORNERS.map(|c| [p0[0] + c[0], p0[1] + c[1], p0[2] + c[2]]);
                    let values = points.map(|p| self.value(p));
                    let negative = values.iter().filter(|v| **v < 0.).count();
                    if negative == 0 || negative == 8 {
                        continue;
                    }
                    let positions = points.map(|p| self.fine_point(p));
                    let edge = |this: &mut Self, a: usize, b: usize| {
                        // Edges run along positive diagonals: the lower end first.
                        let (a, b) = if (0..3).all(|k| CORNERS[a][k] <= CORNERS[b][k]) {
                            (a, b)
                        } else {
                            (b, a)
                        };
                        let d = [0, 1, 2].map(|k| CORNERS[b][k] - CORNERS[a][k]);
                        this.vertex(points[a], d, values[a], values[b])
                    };
                    for tet in TETS {
                        let (mut inside, mut outside) = (Vec::new(), Vec::new());
                        for &v in &tet {
                            if values[v] < 0. {
                                inside.push(v)
                            } else {
                                outside.push(v)
                            }
                        }
                        let (ni, no) = (inside.len() as f32, outside.len() as f32);
                        let outward = crate::axes(|k| {
                            outside.iter().map(|&i| positions[i][k]).sum::<f32>() * ni
                                - inside.iter().map(|&i| positions[i][k]).sum::<f32>() * no
                        });
                        let mut emit = |this: &mut Self, mut t: [u32; 3]| {
                            let [a, b, c] = t.map(|i| this.positions[i as usize]);
                            let face = cross(sub(b, a), sub(c, a));
                            if dot(face, face).is_nan()
                                || dot(face, face) <= 0.
                                || t[0] == t[1]
                                || t[1] == t[2]
                                || t[0] == t[2]
                            {
                                return;
                            }
                            if dot(face, outward) < 0. {
                                t.swap(1, 2);
                            }
                            out.push(t);
                        };
                        match inside.len() {
                            1 => {
                                let t = [0, 1, 2].map(|k| edge(self, inside[0], outside[k]));
                                emit(self, t);
                            }
                            3 => {
                                let t = [0, 1, 2].map(|k| edge(self, outside[0], inside[k]));
                                emit(self, t);
                            }
                            2 => {
                                let a = edge(self, inside[0], outside[0]);
                                let b = edge(self, inside[0], outside[1]);
                                let c = edge(self, inside[1], outside[0]);
                                let d = edge(self, inside[1], outside[1]);
                                emit(self, [a, c, b]);
                                emit(self, [c, d, b]);
                            }
                            _ => {}
                        }
                    }
                }
            }
        }
    }

    /// Whether vertex `id` lies in the plane `axis` = `at` (fine units).
    fn in_plane(&self, id: u32, axis: usize, at: i64) -> bool {
        let (p, q) = self.edges[id as usize];
        p[axis] == at && q[axis] == at
    }

    /// The coarse vertex on base edge (low, low + d), by its key.
    fn coarse_id(&mut self, low: [i64; 3], d: [i64; 3]) -> u32 {
        let f = self.factor;
        let key: Edge = (low.map(|v| v * f), [0, 1, 2].map(|a| (low[a] + d[a]) * f));
        if let Some(&id) = self.ids.get(&key) {
            return id;
        }
        let id = self.positions.len() as u32;
        self.positions.push(coarse_vertex(self.base, low, d));
        self.edges.push(key);
        self.ids.insert(key, id);
        id
    }
}

fn sub(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
fn dot(a: [f32; 3], b: [f32; 3]) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn cross(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

/// One base cell meshed alone, as the chunked mesher meshed it (positions
/// bit for bit), or None where the mesher would not.
fn remesh(base: &Base, cell: Cell) -> Option<Vec<f32>> {
    let lo = cell.map(|c| (c - 1).max(0));
    let hi = [0, 1, 2].map(|a| (cell[a] + 2).min(base.dims[a] as i64 - 1));
    let dims = [0, 1, 2].map(|a| (hi[a] - lo[a] + 1) as usize);
    let mut sub = Vec::with_capacity(dims[0] * dims[1] * dims[2]);
    for z in lo[2]..=hi[2] {
        for y in lo[1]..=hi[1] {
            for x in lo[0]..=hi[0] {
                sub.push(base.value([x, y, z]));
            }
        }
    }
    let lattice = Lattice {
        origin: [0, 1, 2].map(|a| base.lattice.origin[a] + lo[a]),
        offset: base.lattice.offset,
        step: base.lattice.step,
    };
    let own = [0, 1, 2].map(|a| [(cell[a] - lo[a]) as usize, (cell[a] - lo[a] + 1) as usize]);
    crate::sdf::mesh_lattice(&sub, dims, lattice, own)
}

/// Each corner's base edge in a remeshed cell's triangles, from the
/// vertices the mesher places on the cell's tetrahedron edges.
fn coarse_edges(base: &Base, cell: Cell) -> FastMap<[u32; 3], ([i64; 3], [i64; 3])> {
    let mut found = FastMap::default();
    let mut seen = FastSet::default();
    for tet in TETS {
        for i in 0..4 {
            for j in i + 1..4 {
                let (a, b) = (tet[i], tet[j]);
                let (a, b) = if (0..3).all(|k| CORNERS[a][k] <= CORNERS[b][k]) {
                    (a, b)
                } else {
                    (b, a)
                };
                if !seen.insert((a, b)) {
                    continue;
                }
                let low = [0, 1, 2].map(|k| cell[k] + CORNERS[a][k]);
                let d = [0, 1, 2].map(|k| CORNERS[b][k] - CORNERS[a][k]);
                let high = [0, 1, 2].map(|k| low[k] + d[k]);
                if (base.value(low) < 0.) == (base.value(high) < 0.) {
                    continue;
                }
                let p = coarse_vertex(base, low, d);
                found.insert(p.map(f32::to_bits), (low, d));
            }
        }
    }
    found
}

/// Refine `parts` (21 floats a triangle, meshed from `base` and sharpened)
/// `factor` times finer where it strays from the true field: `measure`
/// gives its size (its sign need not be right), `exact` the field itself.
/// `owner` tags new triangles by their centroid as the mesher's were.
pub(crate) fn refine(
    parts: &mut Vec<f32>,
    base: &Base,
    factor: usize,
    measure: &dyn Fn([f64; 3]) -> f64,
    exact: &dyn Fn([f64; 3]) -> f64,
    owner: &dyn Fn([f64; 3]) -> f32,
) -> Report {
    let mut report = Report {
        before: parts.len() / FLOATS,
        after: parts.len() / FLOATS,
        ..Default::default()
    };
    if factor < 2 || parts.is_empty() || base.dims.iter().any(|&n| n < 4) {
        return report;
    }
    let step = base.lattice.step;
    let cells = base.cells();
    // 1. The soup by triangle and by cell; marked cells.
    let mut keys: FastMap<Key, u32> = FastMap::default();
    let mut count: FastMap<Cell, u32> = FastMap::default();
    let mut cell_of: Vec<Option<Cell>> = Vec::with_capacity(report.before);
    let mut marked: FastSet<Cell> = FastSet::default();
    for (i, t) in parts.as_chunks::<FLOATS>().0.iter().enumerate() {
        keys.insert(key(t), i as u32);
        let c = centroid(t);
        let cell = base.cell_of(c);
        if let Some(cell) = cell {
            *count.entry(cell).or_insert(0) += 1;
            report.evaluations += 1;
            let value = measure(c);
            if value.is_nan() || value.abs() > STRAY * step {
                marked.insert(cell);
            }
        }
        cell_of.push(cell);
    }
    report.marked = marked.len();
    if marked.is_empty() {
        return report;
    }
    // 2. Cells to refine: marked and their neighbours, inside the lattice
    // with a cell to spare, all 27 around plain.
    let interior = |c: Cell| (0..3).all(|a| c[a] >= 1 && c[a] + 1 < cells[a]);
    let mut candidates: FastSet<Cell> = FastSet::default();
    for &cell in &marked {
        candidates.extend(neighbours(cell).filter(|&c| interior(c)));
    }
    let mut plain: FastMap<Cell, Option<Vec<f32>>> = FastMap::default();
    let mut is_plain = |cell: Cell| -> bool {
        if let Some(found) = plain.get(&cell) {
            return found.is_some();
        }
        let corners = CORNERS.map(|c| [cell[0] + c[0], cell[1] + c[1], cell[2] + c[2]]);
        let mut result = None;
        if corners.iter().all(|&p| base.value(p) != 0.) {
            if let Some(triangles) = remesh(base, cell) {
                let n = triangles.len() / FLOATS;
                let all = triangles
                    .as_chunks::<FLOATS>()
                    .0
                    .iter()
                    .all(|t| keys.contains_key(&key(t)));
                if all && n as u32 == count.get(&cell).copied().unwrap_or(0) {
                    result = Some(triangles);
                }
            }
        }
        let ok = result.is_some();
        plain.insert(cell, result);
        ok
    };
    let mut refined: FastSet<Cell> = FastSet::default();
    let mut ordered: Vec<Cell> = candidates.into_iter().collect();
    ordered.sort();
    for &cell in &ordered {
        if neighbours(cell).all(&mut is_plain) {
            refined.insert(cell);
        }
    }
    if refined.is_empty() {
        report.declined = Some("every marked cell is beside a sharpened one");
        return report;
    }
    let mut refined_list: Vec<Cell> = refined.iter().copied().collect();
    refined_list.sort();
    let f = factor as i64;
    let mut refiner = Refiner {
        base,
        factor: f,
        fine: Lattice {
            origin: base.lattice.origin.map(|o| o * f),
            offset: base.lattice.offset.map(|o| o * factor as f64),
            step: base.lattice.step / factor as f64,
        },
        exact,
        refined,
        values: FastMap::default(),
        evaluations: 0,
        positions: Vec::new(),
        edges: Vec::new(),
        ids: FastMap::default(),
    };
    // 3. Fine triangles, by refined cell.
    let mut fine: FastMap<Cell, Vec<[u32; 3]>> = FastMap::default();
    for &cell in &refined_list {
        let mut out = Vec::new();
        refiner.mesh_cell(cell, &mut out);
        fine.insert(cell, out);
    }
    // 4. Coarse triangles beside refined cells, fanned over the fine chains.
    let mut removed: FastSet<Key> = FastSet::default();
    let mut fans: Vec<[u32; 3]> = Vec::new();
    let mut beside: Vec<Cell> = Vec::new();
    for &cell in &refined_list {
        for a in 0..3 {
            for side in [-1i64, 1] {
                let mut n = cell;
                n[a] += side;
                if !refiner.refined.contains(&n) {
                    beside.push(n);
                }
            }
        }
    }
    beside.sort();
    beside.dedup();
    for &cell in &beside {
        let Some(Some(triangles)) = plain.get(&cell).cloned() else {
            report.declined = Some("a cell beside a refined one was not plain");
            return report;
        };
        let edges = coarse_edges(base, cell);
        for t in triangles.as_chunks::<FLOATS>().0 {
            let mut corners = [0u32; 3];
            let mut lines = [([0i64; 3], [0i64; 3]); 3];
            for c in 0..3 {
                let Some(&(low, d)) = edges.get(&corner(t, c)) else {
                    report.declined = Some("a coarse vertex was not found on its edge");
                    return report;
                };
                lines[c] = (low, d);
                corners[c] = refiner.coarse_id(low, d);
            }
            // Which of its edges lie in a face shared with a refined cell.
            let mut polygon: Vec<u32> = Vec::new();
            let mut split = 0;
            for c in 0..3 {
                let (u, v) = (corners[c], corners[(c + 1) % 3]);
                polygon.push(u);
                let mut chain = None;
                for axis in 0..3 {
                    for side in [0i64, 1] {
                        let plane = cell[axis] + side;
                        let flat =
                            |(low, d): ([i64; 3], [i64; 3])| d[axis] == 0 && low[axis] == plane;
                        if !(flat(lines[c]) && flat(lines[(c + 1) % 3])) {
                            continue;
                        }
                        let mut across = cell;
                        across[axis] += if side == 0 { -1 } else { 1 };
                        let Some(triangles) = fine.get(&across) else {
                            continue;
                        };
                        match walk(
                            &refiner,
                            triangles,
                            axis,
                            plane * f,
                            u,
                            v,
                            4 * f as usize + 8,
                        ) {
                            Some(path) => chain = Some(path),
                            None => {
                                report.declined = Some("a chain along a shared face did not close");
                                return report;
                            }
                        }
                    }
                }
                if let Some(path) = chain {
                    if !path.is_empty() {
                        split += 1;
                        polygon.extend(path);
                    }
                }
            }
            if split == 0 {
                continue;
            }
            removed.insert(key(t));
            let n = polygon.len();
            if split == 1 {
                // Fan from the corner opposite the split edge: the one
                // between two corners.
                let apex = (0..n)
                    .find(|&i| {
                        corners.contains(&polygon[i])
                            && corners.contains(&polygon[(i + 1) % n])
                            && corners.contains(&polygon[(i + n - 1) % n])
                    })
                    .unwrap_or(0);
                for k in 1..n - 1 {
                    fans.push([
                        polygon[apex],
                        polygon[(apex + k) % n],
                        polygon[(apex + k + 1) % n],
                    ]);
                }
            } else {
                let middle = refiner.positions.len() as u32;
                let [a, b, c] = corners.map(|i| refiner.positions[i as usize]);
                refiner
                    .positions
                    .push(crate::axes(|k| (a[k] + b[k] + c[k]) / 3.));
                refiner.edges.push(([i64::MIN; 3], [i64::MIN; 3]));
                for k in 0..n {
                    fans.push([middle, polygon[k], polygon[(k + 1) % n]]);
                }
            }
        }
    }
    // 5. The new soup: the old one less refined cells' triangles and the
    // fanned ones, then the fine triangles and the fans.
    let mut output = Vec::with_capacity(parts.len());
    for (t, cell) in parts.as_chunks::<FLOATS>().0.iter().zip(&cell_of) {
        if cell.is_some_and(|c| refiner.refined.contains(&c)) || removed.contains(&key(t)) {
            continue;
        }
        output.extend_from_slice(t);
    }
    let mut write = |ids: [u32; 3]| {
        let [a, b, c] = ids.map(|i| refiner.positions[i as usize]);
        let face = cross(sub(b, a), sub(c, a));
        let length = dot(face, face).sqrt();
        if length.is_nan() || length <= 0. || !length.is_finite() {
            return;
        }
        let n = face.map(|v| v / length);
        let centre = crate::axes(|k| (a[k] as f64 + b[k] as f64 + c[k] as f64) / 3.);
        let o = owner(centre);
        for p in [a, b, c] {
            output.extend_from_slice(&[p[0], p[1], p[2], n[0], n[1], n[2], o]);
        }
    };
    for &cell in &refined_list {
        for &t in &fine[&cell] {
            write(t);
        }
    }
    for &t in &fans {
        write(t);
    }
    report.evaluations += refiner.evaluations;
    // Never open what was closed.
    report.open_before = open_edges(parts);
    report.open_after = open_edges(&output);
    if report.open_after > report.open_before {
        report.declined = Some("the refined mesh would not have been closed");
        return report;
    }
    report.refined = refined_list.len();
    report.after = output.len() / FLOATS;
    *parts = output;
    report
}

/// The fine vertices between coarse vertices `from` and `to` along the
/// fine segments in plane `axis` = `at`, exclusive of both ends: empty when
/// one segment joins them; None when no chain does.
fn walk(
    refiner: &Refiner,
    triangles: &[[u32; 3]],
    axis: usize,
    at: i64,
    from: u32,
    to: u32,
    limit: usize,
) -> Option<Vec<u32>> {
    let mut next: FastMap<u32, Vec<u32>> = FastMap::default();
    for t in triangles {
        for k in 0..3 {
            let (u, v) = (t[k], t[(k + 1) % 3]);
            if refiner.in_plane(u, axis, at) && refiner.in_plane(v, axis, at) {
                next.entry(u).or_default().push(v);
                next.entry(v).or_default().push(u);
            }
        }
    }
    let starts = next.get(&from)?.clone();
    let coarse = |id: u32| {
        let (p, q) = refiner.edges[id as usize];
        (0..3).any(|a| q[a] - p[a] > 1)
    };
    let mut found: Option<Vec<u32>> = None;
    for start in starts {
        let (mut previous, mut current) = (from, start);
        let mut path = Vec::new();
        let mut ok = false;
        for _ in 0..limit {
            if current == to {
                ok = true;
                break;
            }
            if coarse(current) {
                break;
            }
            path.push(current);
            let Some(list) = next.get(&current) else {
                break;
            };
            let onward: Vec<u32> = list.iter().copied().filter(|&v| v != previous).collect();
            if onward.len() != 1 {
                break;
            }
            (previous, current) = (current, onward[0]);
        }
        if ok {
            if found.is_some() {
                return None;
            }
            found = Some(path);
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A field on a lattice: samples of `field` at the lattice points.
    fn sampled(
        field: &dyn Fn([f64; 3]) -> f64,
        n: usize,
        step: f64,
        offset: f64,
    ) -> (Vec<f32>, Lattice) {
        let lattice = Lattice {
            origin: [-(n as i64) / 2; 3],
            offset: [offset, offset * 0.7, offset * 0.3],
            step,
        };
        let mut values = Vec::with_capacity(n * n * n);
        for z in 0..n as i64 {
            for y in 0..n as i64 {
                for x in 0..n as i64 {
                    let p = crate::axes(|a| {
                        (((lattice.origin[a] + [x, y, z][a]) as f64 + lattice.offset[a])
                            * lattice.step) as f32 as f64
                    });
                    values.push(field(p) as f32);
                }
            }
        }
        (values, lattice)
    }

    fn whole(values: &[f32], n: usize, lattice: Lattice) -> Vec<f32> {
        crate::sdf::mesh_lattice(values, [n; 3], lattice, [[0, n - 1]; 3]).unwrap()
    }

    /// Every edge used once each way: closed and consistently oriented.
    fn closed(parts: &[f32]) -> Result<(), String> {
        let mut edges: FastMap<([u32; 3], [u32; 3]), i32> = FastMap::default();
        for t in parts.as_chunks::<FLOATS>().0 {
            let c = [corner(t, 0), corner(t, 1), corner(t, 2)];
            for k in 0..3 {
                *edges.entry((c[k], c[(k + 1) % 3])).or_insert(0) += 1;
            }
        }
        for (&(a, b), &n) in &edges {
            let back = edges.get(&(b, a)).copied().unwrap_or(0);
            if n != 1 || back != 1 {
                return Err(format!("edge {a:?} {b:?}: {n} forward, {back} back"));
            }
        }
        Ok(())
    }

    fn worst(parts: &[f32], field: &dyn Fn([f64; 3]) -> f64) -> f64 {
        parts
            .as_chunks::<FLOATS>()
            .0
            .iter()
            .map(|t| field(centroid(t)).abs())
            .fold(0., f64::max)
    }

    fn cube(p: [f64; 3], half: f64, centre: [f64; 3]) -> f64 {
        let q = crate::axes(|a| (p[a] - centre[a]).abs() - half);
        let outside = crate::axes(|a| q[a].max(0.));
        (outside[0] * outside[0] + outside[1] * outside[1] + outside[2] * outside[2]).sqrt()
            + q[0].max(q[1]).max(q[2]).min(0.)
    }

    fn sphere(p: [f64; 3], r: f64, c: [f64; 3]) -> f64 {
        ((p[0] - c[0]).powi(2) + (p[1] - c[1]).powi(2) + (p[2] - c[2]).powi(2)).sqrt() - r
    }

    #[test]
    fn remeshing_a_cell_gives_the_whole_mesh_triangles() {
        let field = |p: [f64; 3]| cube(p, 0.55, [0.03, -0.02, 0.01]);
        let (values, lattice) = sampled(&field, 16, 0.1, 0.37);
        let all = whole(&values, 16, lattice);
        let keys: FastSet<Key> = all.as_chunks::<FLOATS>().0.iter().map(|t| key(t)).collect();
        let base = Base {
            values: &values,
            dims: [16; 3],
            lattice,
            kept_off_zero: false,
        };
        let mut total = 0;
        for z in 0..15 {
            for y in 0..15 {
                for x in 0..15 {
                    let mine = remesh(&base, [x, y, z]).unwrap();
                    for t in mine.as_chunks::<FLOATS>().0 {
                        assert!(keys.contains(&key(t)));
                    }
                    let edges = coarse_edges(&base, [x, y, z]);
                    for t in mine.as_chunks::<FLOATS>().0 {
                        for c in 0..3 {
                            assert!(edges.contains_key(&corner(t, c)), "vertex on its edge");
                        }
                    }
                    total += mine.len();
                }
            }
        }
        assert_eq!(total, all.len());
    }

    #[test]
    fn nothing_strays_nothing_changes() {
        // A plane meshes exactly: nothing marked, the soup untouched.
        let field = |p: [f64; 3]| p[2] - 0.0123 + 0.3 * p[0];
        let (values, lattice) = sampled(&field, 12, 0.1, 0.21);
        let mut parts = whole(&values, 12, lattice);
        let before = parts.clone();
        let base = Base {
            values: &values,
            dims: [12; 3],
            lattice,
            kept_off_zero: false,
        };
        let report = refine(&mut parts, &base, 2, &field, &field, &|_| 0.);
        assert_eq!(report.marked, 0);
        assert_eq!(parts, before);
    }

    #[test]
    fn a_cube_refined_stays_closed_and_comes_closer() {
        for factor in [2, 3, 4] {
            let field = |p: [f64; 3]| cube(p, 0.52, [0.031, -0.017, 0.012]);
            let (values, lattice) = sampled(&field, 18, 0.1, 0.37);
            let mut parts = whole(&values, 18, lattice);
            closed(&parts).unwrap();
            let before = worst(&parts, &field);
            let base = Base {
                values: &values,
                dims: [18; 3],
                lattice,
                kept_off_zero: false,
            };
            let report = refine(&mut parts, &base, factor, &field, &field, &|_| 0.);
            assert!(report.refined > 0, "{report:?}");
            closed(&parts).unwrap_or_else(|e| panic!("factor {factor}: {e} {report:?}"));
            let after = worst(&parts, &field);
            assert!(
                after < before * 0.75,
                "factor {factor}: {before} -> {after}"
            );
        }
    }

    /// Random unions and cuts of spheres and boxes on random lattices: every
    /// refinement closed and oriented, nothing allowed for noise.
    #[test]
    fn random_forms_stay_closed() {
        let mut seed = 0x2545F4914F6CDD1Du64;
        let mut random = move || {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            (seed >> 11) as f64 / (1u64 << 53) as f64
        };
        let mut refined = 0;
        let cases: usize = std::env::var("ADAPTIVE_CASES")
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(60);
        for case in 0..cases {
            let shapes: Vec<(bool, bool, [f64; 3], f64)> = (0..1 + (random() * 4.) as usize)
                .map(|i| {
                    (
                        random() < 0.5,
                        i > 0 && random() < 0.3,
                        crate::axes(|_| (random() - 0.5) * 0.6),
                        0.15 + random() * 0.35,
                    )
                })
                .collect();
            let field = move |p: [f64; 3]| {
                let mut value = f64::INFINITY;
                for &(boxy, cut, c, r) in &shapes {
                    let d = if boxy { cube(p, r, c) } else { sphere(p, r, c) };
                    value = if cut { value.max(-d) } else { value.min(d) };
                }
                value
            };
            let n = 14 + (random() * 8.) as usize;
            let (values, lattice) = sampled(&field, n, 1.4 / n as f64, random());
            let mut parts = whole(&values, n, lattice);
            if parts.is_empty() || closed(&parts).is_err() {
                continue;
            }
            let base = Base {
                values: &values,
                dims: [n; 3],
                lattice,
                kept_off_zero: false,
            };
            let factor = 2 + case % 3;
            let report = refine(&mut parts, &base, factor, &field, &field, &|_| 0.);
            refined += report.refined;
            if std::env::var("ADAPTIVE_DEBUG").is_ok() && report.refined > 0 {
                let original: FastSet<Key> = whole(&values, n, lattice)
                    .as_chunks::<FLOATS>()
                    .0
                    .iter()
                    .map(|t| key(t))
                    .collect();
                let w = parts
                    .as_chunks::<FLOATS>()
                    .0
                    .iter()
                    .max_by(|a, b| {
                        field(centroid(&a[..]))
                            .abs()
                            .total_cmp(&field(centroid(&b[..])).abs())
                    })
                    .unwrap();
                let c = centroid(w);
                let cell = base.cell_of(c);
                let kind = if original.contains(&key(w)) {
                    "original"
                } else {
                    "new"
                };
                let size = {
                    let [a, b, cc] = [0, 1, 2].map(|k| [w[k * 7], w[k * 7 + 1], w[k * 7 + 2]]);
                    let e = |p: [f32; 3], q: [f32; 3]| {
                        ((p[0] - q[0]).powi(2) + (p[1] - q[1]).powi(2) + (p[2] - q[2]).powi(2))
                            .sqrt()
                    };
                    e(a, b).max(e(b, cc)).max(e(a, cc)) / lattice.step as f32
                };
                let mut sorted: Vec<f64> = parts
                    .as_chunks::<FLOATS>()
                    .0
                    .iter()
                    .map(|t| field(centroid(t)).abs() / lattice.step)
                    .collect();
                sorted.sort_by(f64::total_cmp);
                let mut old: Vec<f64> = whole(&values, n, lattice)
                    .as_chunks::<FLOATS>()
                    .0
                    .iter()
                    .map(|t| field(centroid(t)).abs() / lattice.step)
                    .collect();
                old.sort_by(f64::total_cmp);
                let q = |v: &Vec<f64>, f: f64| v[((v.len() - 1) as f64 * f) as usize];
                eprintln!("   worst {kind} cell {cell:?} longest edge {size:.2} steps; 95%: {:.4} -> {:.4}, 99%: {:.4} -> {:.4}", q(&old, 0.95), q(&sorted, 0.95), q(&old, 0.99), q(&sorted, 0.99));
            }
            if std::env::var("ADAPTIVE_DEBUG").is_ok() {
                eprintln!(
                    "case {case} f{factor}: {:?} worst {:.4} -> {:.4}",
                    report,
                    worst(&whole(&values, n, lattice), &field) / lattice.step,
                    worst(&parts, &field) / lattice.step
                );
            }
            closed(&parts)
                .unwrap_or_else(|e| panic!("case {case}, factor {factor}: {e} {report:?}"));
        }
        assert!(refined > 0);
    }
}
