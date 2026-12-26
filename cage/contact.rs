//! Proper intersections of evaluated boundary sheets. A shared edge or corner
//! is a seam of the cage and has no transverse intersection interval.
use crate::V;
use std::collections::BTreeMap;

type D = [f64; 3];
fn difference(a: D, b: D) -> D {
    std::array::from_fn(|i| a[i] - b[i])
}
fn dot(a: D, b: D) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn cross(a: D, b: D) -> D {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}
#[derive(Clone, Copy)]
struct Sheet {
    p: [D; 3],
    n: D,
    bounds: [V; 2],
}
impl Sheet {
    fn new(row: &[f32; 10]) -> Self {
        let pts: [V; 3] = std::array::from_fn(|j| row[1 + j * 3..4 + j * 3].try_into().unwrap());
        Self::from_points(pts.map(|v| v.map(f64::from)))
    }
    fn from_points(p: [D; 3]) -> Self {
        let bounds = [
            std::array::from_fn(|i| p[0][i].min(p[1][i]).min(p[2][i]) as f32),
            std::array::from_fn(|i| p[0][i].max(p[1][i]).max(p[2][i]) as f32),
        ];
        let n = cross(difference(p[1], p[0]), difference(p[2], p[0]));
        Self { p, n, bounds }
    }
    fn section(&self, other: &Self, axis: usize) -> Option<[D; 2]> {
        // (A corner that both have lies in either's plane, whatever the rounding makes of it: else
        // two parts whose sampled edges fall on one line lose stretches of their crossing.)
        let heights = self.p.map(|p| {
            if other.p.contains(&p) {
                0.
            } else {
                dot(difference(p, other.p[0]), other.n)
            }
        });
        if heights.iter().all(|&d| d > 0.) || heights.iter().all(|&d| d < 0.) || heights == [0.; 3]
        {
            return None;
        }
        let mut section = [[0.; 3]; 2];
        let mut count = 0;
        for (i, &a) in heights.iter().enumerate() {
            let j = (i + 1) % 3;
            let b = heights[j];
            if a != 0. && a * b >= 0. {
                continue;
            }
            let u = if a == 0. { 0. } else { a / (a - b) };
            section[count] =
                std::array::from_fn(|k| self.p[i][k] + u * (self.p[j][k] - self.p[i][k]));
            count += 1;
        }
        if count != 2 {
            return None;
        }
        if section[0][axis] > section[1][axis] {
            section.swap(0, 1)
        }
        Some(section)
    }
    fn crossing(&self, other: &Self) -> Option<Seam> {
        if !(0..3).all(|i| {
            self.bounds[1][i] >= other.bounds[0][i] && other.bounds[1][i] >= self.bounds[0][i]
        }) {
            return None;
        }
        let axis_dir = cross(self.n, other.n).map(f64::abs);
        let axis = if axis_dir[0] >= axis_dir[1] && axis_dir[0] >= axis_dir[2] {
            0
        } else if axis_dir[1] >= axis_dir[2] {
            1
        } else {
            2
        };
        let a = self.section(other, axis)?;
        let b = other.section(self, axis)?;
        let lo = if a[0][axis] > b[0][axis] { a[0] } else { b[0] };
        let hi = if a[1][axis] < b[1][axis] { a[1] } else { b[1] };
        if hi[axis] - lo[axis] <= 32. * f64::EPSILON * lo[axis].abs().max(hi[axis].abs()).max(1.) {
            return None;
        }
        let unit = |p: D| p.map(|v| v / dot(p, p).sqrt());
        let na = unit(self.n);
        let nb = unit(other.n);
        let inward = unit(std::array::from_fn(|i| -na[i] - nb[i]));
        Some(Seam {
            ends: [lo, hi].map(|p| p.map(|v| v as f32)),
            facing: dot(na, nb) as f32,
            inward: inward.map(|v| v as f32),
            triangles: [0; 2],
        })
    }
}

// In the coarse tangent frame, bound the partial derivatives of the two
// projected coordinates on every triangle. If their diagonal product exceeds
// the off-diagonal product, two distinct parameters cannot project to the
// same point: integrate first along u, then along v. The argument applies to
// either diagonal of each grid square and certifies the common unfolded case.
fn injective_projection(root: &crate::CageQuad, quads: &[crate::CageQuad], points: &[D]) -> bool {
    let [a, b, c, d] = root.vertices.map(|id| points[id as usize]);
    let u = std::array::from_fn(|i| (b[i] - a[i]) + (c[i] - d[i]));
    let v = std::array::from_fn(|i| (d[i] - a[i]) + (c[i] - b[i]));
    let n = cross(u, v);
    let axes = [cross(v, n), cross(n, u)];
    let mut diagonal = [f64::INFINITY; 2];
    let mut off = [0_f64; 2];
    for (i, quad) in quads.iter().enumerate() {
        // The four children rotate once around each parent. Sum the base-4
        // child indices to recover global chart (u,v) from leaf vertex order.
        let rotation = (i + (i >> 2) + (i >> 4) + (i >> 6)) & 3;
        let point = |k: usize| points[quad.vertices[(k + 4 - rotation) & 3] as usize];
        let [p, q, r, s] = [point(0), point(1), point(2), point(3)];
        for (axis, e) in [
            (0, difference(q, p)),
            (0, difference(r, s)),
            (1, difference(s, p)),
            (1, difference(r, q)),
        ] {
            let slope = dot(axes[axis], e);
            if slope <= 0. {
                return false;
            }
            diagonal[axis] = diagonal[axis].min(slope);
            off[axis] = off[axis].max(dot(axes[1 - axis], e).abs());
        }
    }
    diagonal[0] * diagonal[1] > (1. + 1e-12) * off[0] * off[1]
}

/// A coarse face must remain an embedded disk even when different parts of
/// the cage intersect. Its dyadic children occupy a contiguous block.
pub(crate) fn chart_folded(
    root: &crate::CageQuad,
    quads: &[crate::CageQuad],
    points: &[D],
) -> bool {
    if injective_projection(root, quads, points) {
        return false;
    }
    let origin =
        crate::SurfaceFrame::for_positions(&root.vertices.map(|id| points[id as usize])).origin;
    let mut tris = Vec::with_capacity(quads.len() * 2);
    let mut bounds = [[f32::INFINITY; 3], [f32::NEG_INFINITY; 3]];
    for quad in quads {
        let [a, b, c, d] = quad.vertices;
        for ids in [[a, b, c], [a, c, d]] {
            let tri = Sheet::from_points(ids.map(|i| difference(points[i as usize], origin)));
            extend(&mut bounds, tri.bounds);
            tris.push((ids, tri));
        }
    }
    let axis = (0..3)
        .max_by(|&a, &b| (bounds[1][a] - bounds[0][a]).total_cmp(&(bounds[1][b] - bounds[0][b])))
        .unwrap();
    tris.sort_unstable_by(|a, b| a.1.bounds[0][axis].total_cmp(&b.1.bounds[0][axis]));
    for (i, (ids, a)) in tris.iter().enumerate() {
        for (other, b) in &tris[i + 1..] {
            if b.bounds[0][axis] > a.bounds[1][axis] {
                break;
            }
            if !ids.iter().any(|id| other.contains(id)) && a.crossing(b).is_some() {
                return true;
            }
        }
    }
    false
}

#[derive(Clone, Copy)]
pub(crate) struct Seam {
    pub ends: [V; 2],
    pub inward: V,
    pub facing: f32,
    /// The two triangles that cross here, by their rows in the samples, the lower first.
    pub triangles: [u32; 2],
}
pub(crate) type Seams = BTreeMap<(usize, usize), Vec<Seam>>;
struct Owner {
    triangles: Vec<Sheet>,
    rows: Vec<u32>,
    bounds: [V; 2],
    blocks: Vec<([V; 2], usize)>,
}
fn meets(a: [V; 2], b: [V; 2]) -> bool {
    (0..3).all(|i| a[1][i] >= b[0][i] && b[1][i] >= a[0][i])
}
fn extend(a: &mut [V; 2], b: [V; 2]) {
    for i in 0..3 {
        a[0][i] = a[0][i].min(b[0][i]);
        a[1][i] = a[1][i].max(b[1][i]);
    }
}
const BLOCK: usize = 8;
type Owners = BTreeMap<usize, Owner>;
fn build_owners<'a>(rows: impl Iterator<Item = (usize, &'a [f32; 10])>) -> Owners {
    let mut owners = Owners::new();
    for (index, row) in rows {
        let s = Sheet::new(row);
        let group = owners.entry(row[0] as usize).or_insert_with(|| Owner {
            triangles: Vec::new(),
            rows: Vec::new(),
            bounds: s.bounds,
            blocks: Vec::new(),
        });
        extend(&mut group.bounds, s.bounds);
        group.triangles.push(s);
        group.rows.push(index as u32);
    }
    // Packed dyadic charts keep nearby triangles together. Blocks also
    // work for arbitrary native triangle order with the same exact result.
    for group in owners.values_mut() {
        for (i, part) in group.triangles.chunks(BLOCK).enumerate() {
            let mut bounds = part[0].bounds;
            for tri in &part[1..] {
                extend(&mut bounds, tri.bounds);
            }
            group.blocks.push((bounds, i * BLOCK));
        }
        group
            .blocks
            .sort_unstable_by(|a, b| a.0[0][0].total_cmp(&b.0[0][0]));
    }
    owners
}

type EdgeBits = [[u32; 3]; 2];
#[derive(Default)]
struct Crossings {
    seams: Vec<Seam>,
    coincident: Vec<(EdgeBits, Seam)>,
}
impl Crossings {
    fn between(left: &Owner, right: &Owner) -> Self {
        let mut crossings = Self::default();
        for &(lb, i) in &left.blocks {
            for &(rb, j) in &right.blocks {
                if rb[0][0] > lb[1][0] {
                    break;
                }
                if !meets(lb, rb) {
                    continue;
                }
                let run = |owner: &'_ Owner, start: usize| {
                    start..(start + BLOCK).min(owner.triangles.len())
                };
                for (p, &row) in left.triangles[run(left, i)]
                    .iter()
                    .zip(&left.rows[run(left, i)])
                {
                    for (q, &other) in right.triangles[run(right, j)]
                        .iter()
                        .zip(&right.rows[run(right, j)])
                    {
                        // Always asked of the lower row, so that the crossing is the same to the
                        // bit whatever the owners are called.
                        let found = if row < other {
                            p.crossing(q)
                        } else {
                            q.crossing(p)
                        };
                        if let Some(mut segment) = found {
                            segment.triangles = [row.min(other), row.max(other)];
                            let mut shared = p.p.iter().filter(|v| q.p.contains(v));
                            if let (Some(u), Some(v)) = (shared.next(), shared.next()) {
                                let mut edge = [*u, *v].map(|p| {
                                    p.map(|s| if s == 0. { 0 } else { (s as f32).to_bits() })
                                });
                                edge.sort_unstable();
                                crossings.coincident.push((edge, segment));
                            } else {
                                crossings.seams.push(segment);
                            }
                        }
                    }
                }
            }
        }
        crossings
    }
}

#[derive(Default)]
pub(crate) struct EditContacts {
    samples: Vec<[f32; 10]>,
    owners: Owners,
    crossings: BTreeMap<(usize, usize), Crossings>,
}
impl EditContacts {
    pub(crate) fn update(&mut self, data: &[f32]) -> Seams {
        let rows = data.as_chunks::<10>().0;
        let same_layout = self.samples.len() == rows.len()
            && self.samples.iter().zip(rows).all(|(a, b)| a[0] == b[0]);
        if same_layout {
            let mut dirty = std::collections::BTreeSet::new();
            for (a, b) in self.samples.iter().zip(rows) {
                if a.map(f32::to_bits) != b.map(f32::to_bits) {
                    dirty.insert(b[0] as usize);
                }
            }
            if !dirty.is_empty() {
                // A moved sheet can start or end an intersection with any other
                // owner. Retain only pair tests whose two inputs are unchanged.
                self.owners.extend(build_owners(
                    rows.iter()
                        .enumerate()
                        .filter(|(_, r)| dirty.contains(&(r[0] as usize))),
                ));
                self.crossings
                    .retain(|(a, b), _| !dirty.contains(a) && !dirty.contains(b));
            }
        } else {
            self.owners = build_owners(rows.iter().enumerate());
            self.crossings.clear();
        }
        self.samples.clear();
        self.samples.extend_from_slice(rows);
        // Multiple owners can meet on a sampled edge. Resolve those witnesses
        // together each time, even when some pair tests were cached.
        find_owners(&self.owners, None, &mut self.crossings)
    }
}

pub(crate) fn find(data: &[f32], pairs: Option<&[f32]>) -> Seams {
    find_owners(
        &build_owners(data.as_chunks::<10>().0.iter().enumerate()),
        pairs,
        &mut BTreeMap::new(),
    )
}
fn find_owners(
    owners: &Owners,
    pairs: Option<&[f32]>,
    cache: &mut BTreeMap<(usize, usize), Crossings>,
) -> Seams {
    let mut coincident =
        std::collections::HashMap::<[[u32; 3]; 2], Vec<(usize, usize, Seam)>>::new();
    let mut result = Seams::new();
    let mut visit = |a: usize, b: usize| {
        let (Some(left), Some(right)) = (owners.get(&a), owners.get(&b)) else {
            return;
        };
        if !meets(left.bounds, right.bounds) {
            return;
        }
        let crossings = cache
            .entry((a, b))
            .or_insert_with(|| Crossings::between(left, right));
        if !crossings.seams.is_empty() {
            result
                .entry((a.max(b), a.min(b)))
                .or_default()
                .extend_from_slice(&crossings.seams);
        }
        for &(key, segment) in &crossings.coincident {
            coincident.entry(key).or_default().push((a, b, segment));
        }
    };
    if let Some(pairs) = pairs {
        for &[a, b] in pairs.as_chunks::<2>().0 {
            visit(a as usize, b as usize);
        }
    } else {
        for &a in owners.keys() {
            for &b in owners.range(..a).map(|(key, _)| key) {
                visit(a, b);
            }
        }
    }
    // A matched pair of equal endpoints can be an ordinary topological
    // edge, or two unrelated sheets crossing exactly on their sampled edges.
    for (edge, matches) in coincident {
        if matches.len() == 1 {
            if pairs.is_none() {
                continue;
            }
            let points = edge.map(|p| p.map(|v| f64::from(f32::from_bits(v))));
            let bounds = [
                std::array::from_fn(|i| points[0][i].min(points[1][i]) as f32),
                std::array::from_fn(|i| points[0][i].max(points[1][i]) as f32),
            ];
            let mut incident = 0;
            for owner in owners.values().filter(|o| meets(o.bounds, bounds)) {
                for &(bb, start) in &owner.blocks {
                    if !meets(bb, bounds) {
                        continue;
                    }
                    for t in &owner.triangles[start..(start + BLOCK).min(owner.triangles.len())] {
                        if t.p.contains(&points[0]) && t.p.contains(&points[1]) {
                            incident += 1;
                        }
                    }
                }
            }
            if incident <= 2 {
                continue;
            }
        }
        for (a, b, s) in matches {
            result.entry((a.max(b), a.min(b))).or_default().push(s);
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use crate::{CageSurface, SurfaceTriangle};

    fn cube(center: [f32; 3], cell: u32) -> Vec<SurfaceTriangle> {
        let points: [[_; 3]; 8] = std::array::from_fn(|i| {
            std::array::from_fn(|a| center[a] + if i & (1 << a) == 0 { -1. } else { 1. })
        });
        [
            [0, 4, 6, 2],
            [1, 3, 7, 5],
            [0, 1, 5, 4],
            [2, 6, 7, 3],
            [0, 2, 3, 1],
            [4, 5, 7, 6],
        ]
        .into_iter()
        .flat_map(|[a, b, c, d]| [[a, b, c], [a, c, d]])
        .map(|ids| SurfaceTriangle {
            points: ids.map(|i| points[i]),
            cell,
        })
        .collect()
    }
    #[test]
    fn cached_pairs_follow_moves_relabels_and_topology_changes() {
        use super::{find, EditContacts, Seams};
        fn signature(seams: Seams) -> Vec<Vec<u32>> {
            let mut list = Vec::new();
            for ((a, b), segments) in seams {
                for segment in segments {
                    let mut row = vec![a as u32, b as u32];
                    row.extend(
                        segment
                            .ends
                            .into_iter()
                            .flatten()
                            .chain(segment.inward)
                            .chain([segment.facing])
                            .map(f32::to_bits),
                    );
                    list.push(row);
                }
            }
            list.sort_unstable();
            list
        }
        let mut cache = EditContacts::default();
        for (shift, owner, third) in [
            (3., 2, true),
            (1.9, 2, true),
            (1., 2, true),
            (0., 2, true),
            (0., 2, true),
            (-0.4, 15, true),
            (-0.4, 15, false),
            (3., 2, true),
        ] {
            let mut tris = cube([0.; 3], 0);
            tris.extend(cube([1.1, 0.3, 0.2], 1));
            if third {
                tris.extend(cube([shift, 0.2, 0.3], owner));
            }
            let rows = tris
                .iter()
                .flat_map(|tri| {
                    std::iter::once(tri.cell as f32).chain(tri.points.into_iter().flatten())
                })
                .collect::<Vec<_>>();
            let expected = signature(find(&rows, None));
            assert!(!expected.is_empty());
            assert_eq!(signature(cache.update(&rows)), expected);
        }
    }
    // Two sheets through each other along an edge that both have, as where two bars set out on round
    // numbers have a line of their samples in one place: whichever triangle of the one and of the
    // other is asked, they cross along the whole of that edge. Seen failing on 371 of 800 pairs
    // where the height of an end of it over the other's plane is worked out as any other corner's:
    // it comes out a rounding off, and the crossing is lost.
    #[test]
    fn sheets_cross_along_the_whole_of_an_edge_that_both_have() {
        let mut state = 7u32;
        let mut next = || {
            state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (state >> 8) as f32 / (1u32 << 23) as f32 - 1.
        };
        let mut lost = 0;
        for _ in 0..200 {
            let [p, q, one, other]: [[f32; 3]; 4] =
                std::array::from_fn(|_| std::array::from_fn(|_| next()));
            // The two triangles of a sheet at the edge, on either side of it.
            let sheet = |way: [f32; 3], turn: usize| {
                [1., -1.].map(|side| {
                    let third = std::array::from_fn(|i| 0.5 * (p[i] + q[i]) + side * way[i]);
                    let mut corners = [p, q, third];
                    corners.rotate_left(turn);
                    let row: Vec<f32> = [0.].into_iter().chain(corners.concat()).collect();
                    super::Sheet::new(&row.try_into().unwrap())
                })
            };
            let turn = (next().abs() * 3.) as usize % 3;
            for a in sheet(one, turn) {
                for b in sheet(other, (turn + 1) % 3) {
                    let whole = a
                        .crossing(&b)
                        .is_some_and(|seam| seam.ends == [p, q] || seam.ends == [q, p]);
                    lost += usize::from(!whole);
                }
            }
        }
        assert_eq!(lost, 0, "of 800 pairs");
    }
    /// The same surface in triangles half as long: each in four.
    fn finer(tris: Vec<SurfaceTriangle>) -> Vec<SurfaceTriangle> {
        let four = |SurfaceTriangle { points, cell }| {
            let [a, b, c] = points;
            let half = |p: [f32; 3], q: [f32; 3]| std::array::from_fn(|k| 0.5 * (p[k] + q[k]));
            let [ab, bc, ca] = [half(a, b), half(b, c), half(c, a)];
            [[a, ab, ca], [ab, b, bc], [ca, bc, c], [ab, bc, ca]]
                .map(|points| SurfaceTriangle { points, cell })
        };
        tris.into_iter().flat_map(four).collect()
    }
    // (The faces are in triangles of half a unit, not in two as wide as the cube: how far a sheet
    // of the join has run from its curve is known at the corners of the triangles, and it runs
    // 0.76 here. The edges along which these cubes' ends lie level used to count as hollows of
    // their own, and had lent it theirs.)
    #[test]
    fn another_overlap_of_the_same_owners_cannot_blend_a_gap() {
        let mut tris = cube([0.; 3], 1);
        tris.extend(cube([1.3, 1.3, 0.], 2));
        tris.extend(cube([5., 0., 0.], 1));
        tris.extend(cube([7.08, 0., 0.], 2));
        let tris = finer(finer(tris));
        let hard = CageSurface::from_boundary(&tris, &[[1, 2]], 0.).unwrap();
        let soft = CageSurface::from_boundary(&tris, &[[1, 2]], 0.24).unwrap();
        let joint = [1.015, 0.285, 0.12];
        assert!(hard.distance(joint) > 0. && soft.distance(joint) < 0.);
        for x in [6.01, 6.04, 6.07] {
            for y in [-0.8, 0., 0.6] {
                let p = [x, y, 0.3];
                assert!((soft.distance(p) - hard.distance(p)).abs() < 2e-6);
            }
        }
    }
}
