//! Matrix's release classifier (docs/matrix-design.md, sections 4, 5 and 18).
//!
//! For points on a form's surface and a set of pull directions, it decides
//! whether each point leaves the cast along each pull: it faces the pull
//! (draft no more negative than a small angular tolerance) and the straight
//! path from it along the pull does not go into the form by more than the
//! interference tolerance.
//!
//! The paths are cast against the form's mesh (`M`), which lies within a
//! measured error `e_m` of the form itself (`F`, the field). A path that never
//! enters `M` cannot go into `F` by more than `e_m`, so with the
//! interference tolerance at least `e_m` it is certainly clear. A path that
//! goes into `M` deeper than tolerance + `e_m` is certainly blocked. Anything
//! between, and any stretch through a cell where the mesh was found to
//! differ from the field ("doubtful"), becomes a task: points along the
//! stretch whose field values the caller works out, and `resolve` settles.
//! What they cannot settle stays unresolved; it is never passed.
//!
//! Every answer for a point depends only on that point, so any split of
//! the points between workers gives the same bytes.

use std::cell::RefCell;

type V = [f64; 3];
#[inline(always)]
fn sub(a: V, b: V) -> V {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
#[inline(always)]
fn add(a: V, b: V) -> V {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}
#[inline(always)]
fn mul(a: V, s: f64) -> V {
    [a[0] * s, a[1] * s, a[2] * s]
}
#[inline(always)]
fn dot(a: V, b: V) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
#[inline(always)]
fn cross(a: V, b: V) -> V {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}
#[inline(always)]
fn along(o: V, d: V, t: f64) -> V {
    [o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t]
}
fn unit(a: V) -> Option<V> {
    let l = dot(a, a).sqrt();
    (l.is_finite() && l > 0.).then(|| mul(a, 1. / l))
}

/// The class of a point for a pull.
pub const NOT_FACING: u8 = 0;
pub const CLEAR: u8 = 1;
pub const LOW_DRAFT: u8 = 2;
pub const BLOCKED: u8 = 3;
pub const UNRESOLVED: u8 = 4;
/// Waiting for the field's values at a task's points (`resolve`).
pub const PENDING: u8 = 5;

#[derive(Clone, Copy)]
struct Tri {
    a: V,
    e1: V,
    e2: V,
    /// Unit outward normal.
    n: V,
}

#[derive(Clone, Copy)]
struct Node {
    min: V,
    max: V,
    /// A leaf's first triangle, or an inner node's left child (the right
    /// child follows the left subtree: `right`).
    first: u32,
    count: u32,
    right: u32,
}

/// Triangles and a bounding volume hierarchy over them, for rays and
/// nearest distances.
pub struct Mesh {
    tris: Vec<Tri>,
    /// Each triangle's box, while the tree is built.
    boxes: Vec<(V, V)>,
    nodes: Vec<Node>,
    pub min: V,
    pub max: V,
    area: f64,
}

const LEAF: usize = 4;
const HEADER: usize = 9;

impl Mesh {
    /// The mesh and its tree as numbers, for another worker to load
    /// (`from_numbers`) without building the tree again.
    pub fn to_numbers(&self) -> Vec<f64> {
        let mut out = Vec::with_capacity(HEADER + self.tris.len() * 12 + self.nodes.len() * 9);
        out.extend([self.tris.len() as f64, self.nodes.len() as f64, self.area]);
        out.extend(self.min);
        out.extend(self.max);
        for t in &self.tris {
            out.extend(t.a.iter().chain(&t.e1).chain(&t.e2).chain(&t.n));
        }
        for n in &self.nodes {
            out.extend(n.min.iter().chain(&n.max));
            out.extend([n.first as f64, n.count as f64, n.right as f64]);
        }
        out
    }
    /// A mesh from `to_numbers`, or None when they do not hold one.
    pub fn from_numbers(values: &[f64]) -> Option<Mesh> {
        let (&tris, &nodes) = (values.first()?, values.get(1)?);
        // Counted in f64, so no count can wrap a 32-bit length.
        if !(tris >= 1. && nodes >= 1. && tris.fract() == 0. && nodes.fract() == 0.)
            || values.len() as f64 != HEADER as f64 + tris * 12. + nodes * 9.
            || values.iter().any(|v| !v.is_finite())
        {
            return None;
        }
        let (tris, nodes) = (tris as usize, nodes as usize);
        let v3 = |at: usize| [values[at], values[at + 1], values[at + 2]];
        let tri_list = (0..tris)
            .map(|i| {
                let at = HEADER + i * 12;
                Tri {
                    a: v3(at),
                    e1: v3(at + 3),
                    e2: v3(at + 6),
                    n: v3(at + 9),
                }
            })
            .collect();
        let base = HEADER + tris * 12;
        let mut node_list = Vec::with_capacity(nodes);
        for i in 0..nodes {
            let at = base + i * 9;
            let (first, count, right) = (
                values[at + 6] as usize,
                values[at + 7] as usize,
                values[at + 8] as usize,
            );
            // Every index stays inside what it indexes, and every child comes
            // after its parent (as `build` lays them out), so the tree has no
            // loop for a search to circle in.
            let leaf_ok = count == 0 || first.checked_add(count).is_some_and(|end| end <= tris);
            let inner_ok = count > 0 || (first == i + 1 && first < right && right < nodes);
            if !(leaf_ok && inner_ok) {
                return None;
            }
            node_list.push(Node {
                min: v3(at),
                max: v3(at + 3),
                first: first as u32,
                count: count as u32,
                right: right as u32,
            });
        }
        Some(Mesh {
            tris: tri_list,
            boxes: Vec::new(),
            nodes: node_list,
            min: v3(3),
            max: v3(6),
            area: values[2],
        })
    }
    /// Triangles as nine coordinates each, wound outward. Degenerate ones
    /// are left out; none left, or a coordinate that is not finite, is None.
    pub fn new(xyz: &[f32]) -> Option<Mesh> {
        if !xyz.len().is_multiple_of(9) || xyz.iter().any(|v| !v.is_finite()) {
            return None;
        }
        let mut tris = Vec::with_capacity(xyz.len() / 9);
        let mut area = 0.;
        for t in xyz.as_chunks::<9>().0 {
            let p = |k: usize| [t[k] as f64, t[k + 1] as f64, t[k + 2] as f64];
            let (a, b, c) = (p(0), p(3), p(6));
            let (e1, e2) = (sub(b, a), sub(c, a));
            let n = cross(e1, e2);
            let twice = dot(n, n).sqrt();
            if twice.is_nan() || twice <= 0. {
                continue;
            }
            area += twice / 2.;
            tris.push(Tri {
                a,
                e1,
                e2,
                n: mul(n, 1. / twice),
            });
        }
        if tris.is_empty() {
            return None;
        }
        let boxes = tris
            .iter()
            .map(|t| {
                let (b, c) = (add(t.a, t.e1), add(t.a, t.e2));
                (
                    [0, 1, 2].map(|k| t.a[k].min(b[k]).min(c[k])),
                    [0, 1, 2].map(|k| t.a[k].max(b[k]).max(c[k])),
                )
            })
            .collect();
        let mut mesh = Mesh {
            tris,
            boxes,
            nodes: Vec::new(),
            min: [f64::INFINITY; 3],
            max: [f64::NEG_INFINITY; 3],
            area,
        };
        let count = mesh.tris.len();
        let mut centers: Vec<V> = mesh
            .tris
            .iter()
            .map(|t| add(t.a, mul(add(t.e1, t.e2), 1. / 3.)))
            .collect();
        let mut order: Vec<u32> = (0..count as u32).collect();
        mesh.nodes.reserve(2 * count / LEAF + 1);
        mesh.build(&mut order, &mut centers, 0, count);
        mesh.tris = order.iter().map(|&i| mesh.tris[i as usize]).collect();
        mesh.boxes = Vec::new();
        mesh.min = mesh.nodes[0].min;
        mesh.max = mesh.nodes[0].max;
        Some(mesh)
    }
    fn bounds(&self, order: &[u32], begin: usize, end: usize) -> (V, V) {
        let (mut lo, mut hi) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
        for &i in &order[begin..end] {
            let (min, max) = self.boxes[i as usize];
            for k in 0..3 {
                lo[k] = lo[k].min(min[k]);
                hi[k] = hi[k].max(max[k]);
            }
        }
        (lo, hi)
    }
    fn build(&mut self, order: &mut [u32], centers: &mut [V], begin: usize, end: usize) -> u32 {
        let id = self.nodes.len() as u32;
        let (min, max) = self.bounds(order, begin, end);
        self.nodes.push(Node {
            min,
            max,
            first: begin as u32,
            count: (end - begin) as u32,
            right: 0,
        });
        if end - begin <= LEAF {
            return id;
        }
        let (mut lo, mut hi) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
        for &i in &order[begin..end] {
            let c = centers[i as usize];
            for k in 0..3 {
                lo[k] = lo[k].min(c[k]);
                hi[k] = hi[k].max(c[k]);
            }
        }
        let mid = match self.surface_area_split(order, centers, (begin, end), (lo, hi), (min, max))
        {
            Some(mid) => mid,
            None => {
                // No split better than a leaf, or all centres alike: halves by
                // the longest axis. Ties broken by index keep the tree the
                // same on every run.
                let axis = (0..3)
                    .max_by(|&a, &b| (hi[a] - lo[a]).total_cmp(&(hi[b] - lo[b])))
                    .unwrap();
                let mid = (begin + end) / 2;
                order[begin..end].select_nth_unstable_by(mid - begin, |&a, &b| {
                    centers[a as usize][axis]
                        .total_cmp(&centers[b as usize][axis])
                        .then(a.cmp(&b))
                });
                mid
            }
        };
        self.build(order, centers, begin, mid);
        let right = self.build(order, centers, mid, end);
        let node = &mut self.nodes[id as usize];
        node.count = 0;
        node.first = id + 1;
        node.right = right;
        id
    }
    /// The binned surface-area split of `order[begin..end]` (16 bins along
    /// the longest axis of its centres): partitions it and returns where, or None when no bin boundary
    /// splits it into two.
    fn surface_area_split(
        &self,
        order: &mut [u32],
        centers: &[V],
        (begin, end): (usize, usize),
        (lo, hi): (V, V),
        node: (V, V),
    ) -> Option<usize> {
        const BINS: usize = 16;
        let area = |min: V, max: V| {
            let e = sub(max, min);
            if e[0] < 0. {
                0.
            } else {
                e[0] * e[1] + e[1] * e[2] + e[2] * e[0]
            }
        };
        let mut best: Option<(f64, usize, usize)> = None;
        // Only along the centres' longest axis: nearly as good, a third the work.
        let longest = (0..3)
            .max_by(|&a, &b| (hi[a] - lo[a]).total_cmp(&(hi[b] - lo[b])))
            .unwrap();
        for axis in [longest] {
            let extent = hi[axis] - lo[axis];
            if extent.is_nan() || extent <= 0. {
                continue;
            }
            let bin = |c: V| (((c[axis] - lo[axis]) / extent * BINS as f64) as usize).min(BINS - 1);
            let mut counts = [0usize; BINS];
            let mut boxes = [([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]); BINS];
            for &i in &order[begin..end] {
                let b = bin(centers[i as usize]);
                counts[b] += 1;
                let (min, max) = self.boxes[i as usize];
                for k in 0..3 {
                    boxes[b].0[k] = boxes[b].0[k].min(min[k]);
                    boxes[b].1[k] = boxes[b].1[k].max(max[k]);
                }
            }
            // Areas and counts from the left, then the cost of each boundary from the right.
            let mut left = [(0., 0usize); BINS];
            let (mut min, mut max, mut n) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3], 0);
            for b in 0..BINS {
                n += counts[b];
                for k in 0..3 {
                    min[k] = min[k].min(boxes[b].0[k]);
                    max[k] = max[k].max(boxes[b].1[k]);
                }
                left[b] = (area(min, max), n);
            }
            let (mut min, mut max, mut n) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3], 0);
            for b in (1..BINS).rev() {
                n += counts[b];
                for k in 0..3 {
                    min[k] = min[k].min(boxes[b].0[k]);
                    max[k] = max[k].max(boxes[b].1[k]);
                }
                let (left_area, left_count) = left[b - 1];
                if left_count == 0 || n == 0 {
                    continue;
                }
                let cost = left_area * left_count as f64 + area(min, max) * n as f64;
                if best.is_none_or(|(c, _, _)| cost < c) {
                    best = Some((cost, axis, b));
                }
            }
        }
        let (cost, axis, split) = best?;
        let (min, max) = node;
        // A leaf when splitting would not pay, for a few triangles.
        if end - begin <= 2 * LEAF && cost >= area(min, max) * (end - begin) as f64 {
            return None;
        }
        let extent = hi[axis] - lo[axis];
        let goes_left = |i: u32| {
            ((((centers[i as usize][axis] - lo[axis]) / extent * BINS as f64) as usize)
                .min(BINS - 1))
                < split
        };
        let mut mid = begin;
        for k in begin..end {
            if goes_left(order[k]) {
                order.swap(k, mid);
                mid += 1;
            }
        }
        (mid > begin && mid < end).then_some(mid)
    }
    pub fn triangles(&self) -> usize {
        self.tris.len()
    }
    pub fn area(&self) -> f64 {
        self.area
    }
    /// Every crossing of the ray `o + t d` with `t` in `(0, limit)`: its `t`
    /// and +1 entering (against the outward normal) or -1 leaving, in
    /// increasing `t` (ties by sign, entering first, then by triangle).
    pub fn crossings(&self, o: V, d: V, limit: f64, out: &mut Vec<(f64, i32, u32)>) {
        out.clear();
        let inv = [1. / d[0], 1. / d[1], 1. / d[2]];
        let mut stack = [0u32; 64];
        let mut top = 1;
        while top > 0 {
            top -= 1;
            let node = &self.nodes[stack[top] as usize];
            if !slab(node.min, node.max, o, inv, limit) {
                continue;
            }
            if node.count > 0 {
                for i in node.first..node.first + node.count {
                    let t = &self.tris[i as usize];
                    if let Some(at) = hit(t, o, d) {
                        if at > 0. && at < limit {
                            let sign = if dot(t.n, d) < 0. { 1 } else { -1 };
                            out.push((at, sign, i));
                        }
                    }
                }
            } else if top + 2 <= stack.len() {
                stack[top] = node.right;
                stack[top + 1] = node.first;
                top += 2;
            }
        }
        out.sort_by(|a, b| a.0.total_cmp(&b.0).then(b.1.cmp(&a.1)).then(a.2.cmp(&b.2)));
    }
    /// The distance from `p` to the nearest triangle, or `limit` if none is
    /// nearer.
    pub fn distance(&self, p: V, limit: f64) -> f64 {
        let mut best = limit * limit;
        let mut stack = [0u32; 64];
        let mut top = 1;
        while top > 0 {
            top -= 1;
            let node = &self.nodes[stack[top] as usize];
            if box_distance_squared(node.min, node.max, p) >= best {
                continue;
            }
            if node.count > 0 {
                for i in node.first..node.first + node.count {
                    best = best.min(triangle_distance_squared(p, &self.tris[i as usize]));
                }
            } else if top + 2 <= stack.len() {
                let (l, r) = (node.first, node.right);
                let (dl, dr) = (
                    box_distance_squared(self.nodes[l as usize].min, self.nodes[l as usize].max, p),
                    box_distance_squared(self.nodes[r as usize].min, self.nodes[r as usize].max, p),
                );
                // Nearer child last, so it is visited first.
                if dl < dr {
                    stack[top] = r;
                    stack[top + 1] = l;
                } else {
                    stack[top] = l;
                    stack[top + 1] = r;
                }
                top += 2;
            }
        }
        best.sqrt()
    }
    /// Whether some triangle lies within `r` of `p`: it stops at the first.
    pub fn near(&self, p: V, r: f64) -> bool {
        let r2 = r * r;
        let mut stack = [0u32; 64];
        let mut top = 1;
        while top > 0 {
            top -= 1;
            let node = &self.nodes[stack[top] as usize];
            if box_distance_squared(node.min, node.max, p) > r2 {
                continue;
            }
            if node.count > 0 {
                for i in node.first..node.first + node.count {
                    if triangle_distance_squared(p, &self.tris[i as usize]) <= r2 {
                        return true;
                    }
                }
            } else if top + 2 <= stack.len() {
                stack[top] = node.right;
                stack[top + 1] = node.first;
                top += 2;
            }
        }
        false
    }
    /// The signed distance from `p` to the mesh: negative inside, by the
    /// winding of a ray in a fixed slanted direction.
    pub fn signed_distance(&self, p: V, limit: f64, scratch: &mut Vec<(f64, i32, u32)>) -> f64 {
        let distance = self.distance(p, limit);
        let d = [0.267_261_24, 0.534_522_5, 0.801_783_7];
        self.crossings(p, d, f64::INFINITY, scratch);
        let winding: i32 = scratch.iter().map(|c| c.1).sum();
        // Leaving more than entering along the ray to infinity: inside.
        if winding < 0 {
            -distance
        } else {
            distance
        }
    }
}

fn slab(min: V, max: V, o: V, inv: V, limit: f64) -> bool {
    let (mut t0, mut t1) = (0f64, limit);
    for k in 0..3 {
        if !inv[k].is_finite() {
            // Parallel to this slab: in it or not, faces included.
            if o[k] < min[k] || o[k] > max[k] {
                return false;
            }
            continue;
        }
        let (a, b) = ((min[k] - o[k]) * inv[k], (max[k] - o[k]) * inv[k]);
        let (a, b) = if a < b { (a, b) } else { (b, a) };
        if a > t0 {
            t0 = a;
        }
        if b < t1 {
            t1 = b;
        }
        if t0 > t1 {
            return false;
        }
    }
    true
}

const EDGE: f64 = 1e-9;

/// Möller–Trumbore, both sides; the `t` of the crossing.
#[inline(always)]
fn hit(t: &Tri, o: V, d: V) -> Option<f64> {
    let p = cross(d, t.e2);
    let det = dot(t.e1, p);
    if det.abs() < 1e-300 {
        return None;
    }
    let inv = 1. / det;
    let s = sub(o, t.a);
    let u = dot(s, p) * inv;
    // A little past the edges, so a ray through an edge or corner is never
    // missed by every triangle there (counted twice, it still balances).
    if !(-EDGE..=1. + EDGE).contains(&u) {
        return None;
    }
    let q = cross(s, t.e1);
    let v = dot(d, q) * inv;
    if v < -EDGE || u + v > 1. + EDGE {
        return None;
    }
    Some(dot(t.e2, q) * inv)
}

fn box_distance_squared(min: V, max: V, p: V) -> f64 {
    let mut s = 0.;
    for k in 0..3 {
        let e = (min[k] - p[k]).max(0.).max(p[k] - max[k]);
        s += e * e;
    }
    s
}

/// Squared distance from `p` to a triangle (Ericson, Real-Time Collision
/// Detection, 5.1.5).
fn triangle_distance_squared(p: V, t: &Tri) -> f64 {
    let (a, b, c) = (t.a, add(t.a, t.e1), add(t.a, t.e2));
    let (ab, ac, ap) = (t.e1, t.e2, sub(p, a));
    let (d1, d2) = (dot(ab, ap), dot(ac, ap));
    let near = |q: V| {
        let e = sub(p, q);
        dot(e, e)
    };
    if d1 <= 0. && d2 <= 0. {
        return near(a);
    }
    let bp = sub(p, b);
    let (d3, d4) = (dot(ab, bp), dot(ac, bp));
    if d3 >= 0. && d4 <= d3 {
        return near(b);
    }
    let vc = d1 * d4 - d3 * d2;
    if vc <= 0. && d1 >= 0. && d3 <= 0. {
        return near(add(a, mul(ab, d1 / (d1 - d3))));
    }
    let cp = sub(p, c);
    let (d5, d6) = (dot(ab, cp), dot(ac, cp));
    if d6 >= 0. && d5 <= d6 {
        return near(c);
    }
    let vb = d5 * d2 - d1 * d6;
    if vb <= 0. && d2 >= 0. && d6 <= 0. {
        return near(add(a, mul(ac, d2 / (d2 - d6))));
    }
    let va = d3 * d6 - d5 * d4;
    if va <= 0. && (d4 - d3) >= 0. && (d5 - d6) >= 0. {
        let bc = sub(c, b);
        return near(add(b, mul(bc, (d4 - d3) / ((d4 - d3) + (d5 - d6)))));
    }
    let inv = 1. / (va + vb + vc);
    let q = add(a, add(mul(ab, vb * inv), mul(ac, vc * inv)));
    near(q)
}

/// Cells where the mesh was found to differ from the field by more than its
/// error: paths through them are checked against the field itself.
pub struct Doubt {
    origin: V,
    step: f64,
    dims: [usize; 3],
    cells: Vec<u8>,
    /// The box of the marked cells.
    min: V,
    max: V,
}

impl Doubt {
    fn new(origin: V, step: f64, dims: [usize; 3], cells: Vec<u8>) -> Option<Doubt> {
        let (mut lo, mut hi) = ([usize::MAX; 3], [0usize; 3]);
        for (index, &c) in cells.iter().enumerate() {
            if c == 0 {
                continue;
            }
            let at = [
                index % dims[0],
                index / dims[0] % dims[1],
                index / (dims[0] * dims[1]),
            ];
            for k in 0..3 {
                lo[k] = lo[k].min(at[k]);
                hi[k] = hi[k].max(at[k] + 1);
            }
        }
        if lo[0] == usize::MAX {
            return None;
        }
        Some(Doubt {
            min: [0, 1, 2].map(|k| origin[k] + lo[k] as f64 * step),
            max: [0, 1, 2].map(|k| origin[k] + hi[k] as f64 * step),
            origin,
            step,
            dims,
            cells,
        })
    }
    /// The stretches of `o + t d`, `t` in `(0, limit)`, through marked cells:
    /// exactly the cells the path passes through (a grid walk), within the
    /// box of the marked cells, each stretch widened by a hundredth of a cell.
    fn stretches(&self, o: V, d: V, limit: f64, out: &mut Vec<(f64, f64)>) {
        out.clear();
        let inv = [1. / d[0], 1. / d[1], 1. / d[2]];
        // Where the path is inside the box.
        let (mut t0, mut t1) = (0f64, limit);
        for k in 0..3 {
            if !inv[k].is_finite() {
                if o[k] < self.min[k] || o[k] > self.max[k] {
                    return;
                }
                continue;
            }
            let (a, b) = ((self.min[k] - o[k]) * inv[k], (self.max[k] - o[k]) * inv[k]);
            t0 = t0.max(a.min(b));
            t1 = t1.min(a.max(b));
        }
        if t0 > t1 {
            return;
        }
        // Walk the cells from t0 (Amanatides and Woo).
        let start = along(o, d, t0);
        let mut cell = [0i64; 3];
        let (mut next, mut delta, mut stride) = ([f64::INFINITY; 3], [f64::INFINITY; 3], [0i64; 3]);
        for k in 0..3 {
            let c = ((start[k] - self.origin[k]) / self.step).floor();
            cell[k] = (c as i64).clamp(0, self.dims[k] as i64 - 1);
            if inv[k].is_finite() {
                stride[k] = if d[k] > 0. { 1 } else { -1 };
                let boundary = self.origin[k] + (cell[k] + i64::from(d[k] > 0.)) as f64 * self.step;
                next[k] = t0 + (boundary - start[k]) * inv[k];
                delta[k] = self.step * inv[k].abs();
            }
        }
        let widen = self.step / 100.;
        let mut t = t0;
        let mut open: Option<f64> = None;
        loop {
            let inside = (0..3).all(|k| cell[k] >= 0 && (cell[k] as usize) < self.dims[k]);
            if !inside {
                break;
            }
            let index = cell[0] as usize
                + self.dims[0] * (cell[1] as usize + self.dims[1] * cell[2] as usize);
            let marked = self.cells[index] != 0;
            let axis = (0..3).min_by(|&a, &b| next[a].total_cmp(&next[b])).unwrap();
            let leave = next[axis].min(t1);
            match (marked, open) {
                (true, None) => open = Some((t - widen).max(0.)),
                (false, Some(from)) => {
                    out.push((from, (t + widen).min(limit)));
                    open = None;
                }
                _ => {}
            }
            if leave >= t1 {
                break;
            }
            t = next[axis];
            cell[axis] += stride[axis];
            next[axis] += delta[axis];
        }
        if let Some(from) = open {
            out.push((from, (t1 + widen).min(limit)));
        }
    }
}

/// The classifier's settings, as `params` hands them over (see `Settings::read`).
#[derive(Clone, Copy)]
pub struct Settings {
    /// Below this sine of the draft a releasing point is low draft.
    pub comfortable: f64,
    /// A point whose draft's sine is below minus this faces away.
    pub tangent: f64,
    /// Interference tolerance: going into the form by less is not blocked.
    pub tolerance: f64,
    /// The mesh's error from the field.
    pub mesh_error: f64,
    /// How far a path starts off the surface, along its normal.
    pub lift: f64,
    /// The field's Lipschitz bound.
    pub lipschitz: f64,
}

impl Settings {
    pub fn read(values: &[f64]) -> Settings {
        Settings {
            comfortable: values[0].to_radians().sin(),
            tangent: values[1].to_radians().sin(),
            tolerance: values[2],
            mesh_error: values[3],
            lift: values[4],
            lipschitz: values[5].max(1.),
        }
    }
}

/// A stretch of one point's path along one pull, to be checked against the
/// field (the caller marches it: see matrix-release.ts `march`).
#[derive(Clone, Copy)]
pub struct Task {
    pub pair: u32,
    pub origin: V,
    pub direction: V,
    pub from: f64,
    pub to: f64,
}

/// The classifier: a mesh, its doubtful cells and the settings.
pub struct Classifier<'a> {
    pub mesh: &'a Mesh,
    pub doubt: Option<&'a Doubt>,
    pub settings: Settings,
}

/// Scratch space for one thread of classification.
#[derive(Default)]
pub struct Scratch {
    hits: Vec<(f64, i32, u32)>,
    stretches: Vec<(f64, f64)>,
    chords: Vec<(f64, f64)>,
}

impl Classifier<'_> {
    /// How far a path is followed: past the mesh's box.
    fn reach(&self, o: V) -> f64 {
        let (lo, hi) = (self.mesh.min, self.mesh.max);
        let mut far = 0f64;
        for corner in 0..8 {
            let c = [
                if corner & 1 == 0 { lo[0] } else { hi[0] },
                if corner & 2 == 0 { lo[1] } else { hi[1] },
                if corner & 4 == 0 { lo[2] } else { hi[2] },
            ];
            let e = sub(c, o);
            far = far.max(dot(e, e).sqrt());
        }
        far * 1.01 + self.settings.lift
    }
    /// The stretches where the path from `o` along `d` is inside the mesh.
    /// None when the crossings do not balance (a path along an edge), which
    /// makes the whole path a task.
    fn chords(&self, o: V, d: V, limit: f64, scratch: &mut Scratch) -> Option<()> {
        // A path along an edge can cross unevenly: the same path moved a
        // hair's breadth sideways (the same every run) is asked instead.
        let helper = if d[0].abs() < 0.9 {
            [1., 0., 0.]
        } else {
            [0., 1., 0.]
        };
        let side = unit(cross(d, helper)).unwrap_or([0., 0., 0.]);
        let hair = 1e-7 * limit.max(1.);
        for attempt in 0..3 {
            let start = add(o, mul(side, hair * attempt as f64));
            if self.chords_from(start, d, limit, scratch).is_some() {
                return Some(());
            }
        }
        None
    }
    fn chords_from(&self, o: V, d: V, limit: f64, scratch: &mut Scratch) -> Option<()> {
        self.mesh.crossings(o, d, limit, &mut scratch.hits);
        scratch.chords.clear();
        let lowest = scratch
            .hits
            .iter()
            .scan(0, |w, h| {
                *w += h.1;
                Some(*w)
            })
            .min()
            .unwrap_or(0)
            .min(0);
        // A start a little inside the mesh (the mesh above the form there)
        // begins at the lowest winding: what lies above it is inside.
        let mut winding = -lowest;
        let mut open = if winding > 0 { Some(0.) } else { None };
        for &(t, sign, _) in &scratch.hits {
            winding += sign;
            match (winding > 0, open) {
                (true, None) => open = Some(t),
                (false, Some(start)) => {
                    scratch.chords.push((start, t));
                    open = None;
                }
                _ => {}
            }
        }
        if winding != -lowest {
            return None;
        }
        Some(())
    }
    /// Whether a chord certainly goes deeper into the mesh than `depth`:
    /// its middle, or one of its quarters, has no triangle that near.
    fn deeper(&self, o: V, d: V, chord: (f64, f64), depth: f64) -> bool {
        if chord.1 - chord.0 <= 2. * depth {
            return false;
        }
        [0.5, 0.25, 0.75].iter().any(|f| {
            let p = along(o, d, chord.0 + (chord.1 - chord.0) * f);
            !self.mesh.near(p, depth)
        })
    }
    fn task(&self, pair: u32, o: V, d: V, from: f64, to: f64, tasks: &mut Vec<Task>) {
        tasks.push(Task {
            pair,
            origin: o,
            direction: d,
            from,
            to,
        });
    }
    /// The class of point `p` (unit outward normal `n`) for pull `d`, and
    /// the tasks its path needs (pair index `pair`).
    pub fn classify(
        &self,
        pair: u32,
        p: V,
        n: V,
        d: V,
        tasks: &mut Vec<Task>,
        scratch: &mut Scratch,
    ) -> u8 {
        let s = &self.settings;
        let facing = dot(n, d);
        if facing < -s.tangent {
            return NOT_FACING;
        }
        let o = add(p, mul(n, s.lift));
        let limit = self.reach(o);
        let first = tasks.len();
        if self.chords(o, d, limit, scratch).is_none() {
            self.task(pair, o, d, 0., limit, tasks);
        } else {
            let chords = std::mem::take(&mut scratch.chords);
            for &chord in &chords {
                if self.deeper(o, d, chord, s.tolerance + s.mesh_error) {
                    tasks.truncate(first);
                    scratch.chords = chords;
                    return BLOCKED;
                }
                // A shallow chord: settled by the field around it.
                let margin = s.tolerance + s.mesh_error;
                self.task(
                    pair,
                    o,
                    d,
                    (chord.0 - margin).max(0.),
                    chord.1 + margin,
                    tasks,
                );
            }
            scratch.chords = chords;
        }
        if let Some(doubt) = self.doubt {
            doubt.stretches(o, d, limit, &mut scratch.stretches);
            for &(from, to) in &scratch.stretches {
                self.task(pair, o, d, from, to, tasks);
            }
        }
        if tasks.len() > first {
            PENDING
        } else if facing >= s.comfortable {
            CLEAR
        } else {
            LOW_DRAFT
        }
    }
    /// Whether the path from `o` along `d` stays out of the mesh, to within
    /// its error, for the overlap search (a start inside the mesh does not).
    /// Overlaps are geometry: the interference tolerance plays no part.
    fn passes(&self, o: V, d: V, scratch: &mut Scratch) -> bool {
        let limit = self.reach(o);
        if self.chords(o, d, limit, scratch).is_none() {
            return false;
        }
        let chords = std::mem::take(&mut scratch.chords);
        let start_inside = chords.first().is_some_and(|c| c.0 == 0.);
        let clear = !start_inside
            && chords
                .iter()
                .all(|&c| !self.deeper(o, d, c, 2. * self.settings.mesh_error + 1e-9));
        scratch.chords = chords;
        clear
    }
    /// The overlap of point `p` (normal `n`) for pull `d`: the smallest
    /// sideways shift, square to the pull, in one of `ways` directions, that
    /// clears its path; up to `most`, or infinity.
    pub fn overlap(&self, p: V, n: V, d: V, ways: usize, most: f64, scratch: &mut Scratch) -> f64 {
        let o = add(p, mul(n, self.settings.lift));
        if self.passes(o, d, scratch) {
            return 0.;
        }
        let helper = if d[0].abs() < 0.9 {
            [1., 0., 0.]
        } else {
            [0., 1., 0.]
        };
        let Some(u) = unit(cross(d, helper)) else {
            return f64::INFINITY;
        };
        let v = cross(d, u);
        let smallest = (self.settings.tolerance / 4.).min(0.01).max(most * 1e-6);
        let mut best = f64::INFINITY;
        for way in 0..ways {
            let angle = std::f64::consts::TAU * way as f64 / ways as f64;
            let side = add(mul(u, angle.cos()), mul(v, angle.sin()));
            // Doubling to the first clear shift, then halving between.
            // Never past the best shift so far: a way that needs more cannot win.
            let cap = most.min(best);
            let (mut lo, mut hi) = (0., smallest.min(cap));
            let mut found = true;
            while !self.passes(add(o, mul(side, hi)), d, scratch) {
                if hi >= cap {
                    found = false;
                    break;
                }
                lo = hi;
                hi = (hi * 2.).min(cap);
            }
            if !found {
                continue;
            }
            while hi - lo > smallest {
                let mid = (lo + hi) / 2.;
                if self.passes(add(o, mul(side, mid)), d, scratch) {
                    hi = mid;
                } else {
                    lo = mid;
                }
            }
            best = best.min(hi);
        }
        // Measured from the surface: the lift moved the path sideways too.
        let facing = dot(n, d);
        best + self.settings.lift * (1. - facing * facing).max(0.).sqrt()
    }
}

/// Deterministic points over the mesh, about `spacing` apart: one per
/// `spacing²` of area, placed by stratified cumulative area. Positions and
/// the triangles' normals, six numbers each.
pub fn surface_points(mesh: &Mesh, spacing: f64, seed: u32, most: usize) -> Vec<f32> {
    let count = ((mesh.area / (spacing * spacing)).round() as usize).clamp(1, most);
    let mut cumulative = Vec::with_capacity(mesh.tris.len());
    let mut total = 0.;
    for t in &mesh.tris {
        total += dot(cross(t.e1, t.e2), cross(t.e1, t.e2)).sqrt() / 2.;
        cumulative.push(total);
    }
    let mut state = 0x9e37_79b9_7f4a_7c15u64 ^ seed as u64;
    let mut random = || {
        // splitmix64
        state = state.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = state;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        ((z ^ (z >> 31)) >> 11) as f64 / (1u64 << 53) as f64
    };
    let mut out = Vec::with_capacity(count * 6);
    for k in 0..count {
        let target = (k as f64 + random()) / count as f64 * total;
        let i = cumulative
            .partition_point(|&c| c < target)
            .min(mesh.tris.len() - 1);
        let t = &mesh.tris[i];
        let (mut a, mut b) = (random(), random());
        if a + b > 1. {
            (a, b) = (1. - a, 1. - b);
        }
        let p = add(t.a, add(mul(t.e1, a), mul(t.e2, b)));
        out.extend(p.iter().chain(t.n.iter()).map(|&v| v as f32));
    }
    out
}

// --------------------------------------------------------------------------
// C ABI. One mesh, its doubtful cells and the last classification's tasks
// are held between calls.

struct Held {
    mesh: Mesh,
    doubt: Option<Doubt>,
    settings: Option<Settings>,
    tasks: Vec<Task>,
    /// Each task's place in the class table.
    codes_len: usize,
}

thread_local! {
    static HELD: RefCell<Option<Held>> = const { RefCell::new(None) };
}

/// Holds the mesh of `count` floats at `xyz` (nine per triangle). Returns
/// its triangles, or -1 when it cannot be read.
///
/// # Safety
/// `xyz` must point to `count` floats.
#[no_mangle]
pub unsafe extern "C" fn nv_matrix_mesh(xyz: *const f32, count: usize) -> i32 {
    let xyz = std::slice::from_raw_parts(xyz, count);
    match Mesh::new(xyz) {
        Some(mesh) => {
            let triangles = mesh.triangles() as i32;
            HELD.with(|held| {
                *held.borrow_mut() = Some(Held {
                    mesh,
                    doubt: None,
                    settings: None,
                    tasks: Vec::new(),
                    codes_len: 0,
                })
            });
            triangles
        }
        None => -1,
    }
}

/// How many numbers the held mesh and its tree take (`nv_matrix_mesh_save`), or -1.
#[no_mangle]
pub extern "C" fn nv_matrix_mesh_size() -> i32 {
    HELD.with(|held| {
        held.borrow()
            .as_ref()
            .map_or(-1, |h| h.mesh.to_numbers().len() as i32)
    })
}

/// Writes the held mesh and its tree, as `nv_matrix_mesh_size` counted.
///
/// # Safety
/// `out` must hold that many doubles.
#[no_mangle]
pub unsafe extern "C" fn nv_matrix_mesh_save(out: *mut f64) {
    HELD.with(|held| {
        if let Some(h) = held.borrow().as_ref() {
            let numbers = h.mesh.to_numbers();
            std::ptr::copy_nonoverlapping(numbers.as_ptr(), out, numbers.len());
        }
    })
}

/// Holds a mesh another worker saved; returns its triangles, or -1.
///
/// # Safety
/// `values` must point to `count` doubles.
#[no_mangle]
pub unsafe extern "C" fn nv_matrix_mesh_load(values: *const f64, count: usize) -> i32 {
    match Mesh::from_numbers(std::slice::from_raw_parts(values, count)) {
        Some(mesh) => {
            let triangles = mesh.triangles() as i32;
            HELD.with(|held| {
                *held.borrow_mut() = Some(Held {
                    mesh,
                    doubt: None,
                    settings: None,
                    tasks: Vec::new(),
                    codes_len: 0,
                })
            });
            triangles
        }
        None => -1,
    }
}

/// The held mesh's area and box (seven numbers).
///
/// # Safety
/// `out` must point to seven doubles.
#[no_mangle]
pub unsafe extern "C" fn nv_matrix_mesh_info(out: *mut f64) -> i32 {
    HELD.with(|held| {
        let held = held.borrow();
        let Some(h) = held.as_ref() else { return -1 };
        let out = std::slice::from_raw_parts_mut(out, 7);
        out[0] = h.mesh.area;
        out[1..4].copy_from_slice(&h.mesh.min);
        out[4..7].copy_from_slice(&h.mesh.max);
        0
    })
}

/// Points over the held mesh about `spacing` apart, at most `most`; returns
/// how many. Take them (six floats each) with `nv_matrix_points_take`.
#[no_mangle]
pub extern "C" fn nv_matrix_points(spacing: f64, seed: u32, most: u32) -> i32 {
    HELD.with(|held| {
        let held = held.borrow();
        let Some(h) = held.as_ref() else { return -1 };
        let points = surface_points(&h.mesh, spacing, seed, most as usize);
        let count = points.len() / 6;
        POINTS.with(|p| *p.borrow_mut() = points);
        count as i32
    })
}

thread_local! {
    static POINTS: RefCell<Vec<f32>> = const { RefCell::new(Vec::new()) };
}

/// # Safety
/// `out` must hold six floats for each point `nv_matrix_points` made.
#[no_mangle]
pub unsafe extern "C" fn nv_matrix_points_take(out: *mut f32) {
    POINTS.with(|p| {
        let points = std::mem::take(&mut *p.borrow_mut());
        std::ptr::copy_nonoverlapping(points.as_ptr(), out, points.len());
    });
}

/// Signed distances from `count` points (xyz) to the held mesh, at most
/// `limit` in size, into `out`.
///
/// # Safety
/// `points` must hold `3 count` floats, `out` `count`.
#[no_mangle]
pub unsafe extern "C" fn nv_matrix_signed(
    points: *const f32,
    count: usize,
    limit: f64,
    out: *mut f32,
) -> i32 {
    HELD.with(|held| {
        let held = held.borrow();
        let Some(h) = held.as_ref() else { return -1 };
        let points = std::slice::from_raw_parts(points, count * 3);
        let out = std::slice::from_raw_parts_mut(out, count);
        let mut scratch = Vec::new();
        for (i, p) in points.as_chunks::<3>().0.iter().enumerate() {
            let p = [p[0] as f64, p[1] as f64, p[2] as f64];
            out[i] = h.mesh.signed_distance(p, limit, &mut scratch) as f32;
        }
        0
    })
}

/// Marks doubtful cells: a grid of `nx ny nz` cells of `step` from `origin`
/// (x fastest), nonzero bytes doubtful. `count` zero clears them.
///
/// # Safety
/// `origin` must hold three doubles and `cells` `nx ny nz` bytes.
#[no_mangle]
pub unsafe extern "C" fn nv_matrix_doubt(
    origin: *const f64,
    step: f64,
    nx: u32,
    ny: u32,
    nz: u32,
    cells: *const u8,
) -> i32 {
    HELD.with(|held| {
        let mut held = held.borrow_mut();
        let Some(h) = held.as_mut() else { return -1 };
        let count = nx as usize * ny as usize * nz as usize;
        if count == 0 {
            h.doubt = None;
            return 0;
        }
        let origin = std::slice::from_raw_parts(origin, 3);
        let cells = std::slice::from_raw_parts(cells, count).to_vec();
        let marked = cells.iter().filter(|&&c| c != 0).count();
        h.doubt = Doubt::new(
            [origin[0], origin[1], origin[2]],
            step,
            [nx as usize, ny as usize, nz as usize],
            cells,
        );
        marked as i32
    })
}

/// Classifies `count` points (position and unit normal, six floats each)
/// for `pulls` directions (three floats each, unit): one byte each into
/// `codes`, point by point. `params` (six doubles): comfortable draft and
/// tangent tolerance in degrees, interference tolerance, mesh error, lift,
/// Lipschitz bound. Returns how many tasks need the field
/// (`nv_matrix_tasks_take`), or -1.
///
/// # Safety
/// The pointers must hold what is described.
#[no_mangle]
pub unsafe extern "C" fn nv_matrix_classify(
    points: *const f32,
    count: usize,
    pulls: *const f32,
    pull_count: usize,
    params: *const f64,
    codes: *mut u8,
) -> i32 {
    HELD.with(|held| {
        let mut held = held.borrow_mut();
        let Some(h) = held.as_mut() else { return -1 };
        let points = std::slice::from_raw_parts(points, count * 6);
        let pulls = read_pulls(std::slice::from_raw_parts(pulls, pull_count * 3));
        let settings = Settings::read(std::slice::from_raw_parts(params, 6));
        let codes = std::slice::from_raw_parts_mut(codes, count * pull_count);
        let classifier = Classifier {
            mesh: &h.mesh,
            doubt: h.doubt.as_ref(),
            settings,
        };
        let mut tasks = Vec::new();
        let mut scratch = Scratch::default();
        for (i, point) in points.as_chunks::<6>().0.iter().enumerate() {
            let (p, n) = read_point(point);
            for (j, &d) in pulls.iter().enumerate() {
                let pair = (i * pull_count + j) as u32;
                codes[pair as usize] = classifier.classify(pair, p, n, d, &mut tasks, &mut scratch);
            }
        }
        let total = tasks.len();
        h.settings = Some(settings);
        h.tasks = tasks;
        h.codes_len = codes.len();
        total as i32
    })
}

fn read_point(point: &[f32]) -> (V, V) {
    let p = [point[0] as f64, point[1] as f64, point[2] as f64];
    let n = [point[3] as f64, point[4] as f64, point[5] as f64];
    (p, unit(n).unwrap_or([0., 0., 1.]))
}

fn read_pulls(pulls: &[f32]) -> Vec<V> {
    pulls
        .as_chunks::<3>()
        .0
        .iter()
        .map(|d| unit([d[0] as f64, d[1] as f64, d[2] as f64]).unwrap_or([0., 0., 1.]))
        .collect()
}

/// The last classification's tasks, eight floats each: the path's start
/// and direction, and the stretch of it to march, from and to.
///
/// # Safety
/// `out` must hold eight floats for each task `nv_matrix_classify` counted.
#[no_mangle]
pub unsafe extern "C" fn nv_matrix_tasks_take(out: *mut f32) {
    HELD.with(|held| {
        let held = held.borrow();
        let Some(h) = held.as_ref() else { return };
        for (k, task) in h.tasks.iter().enumerate() {
            let values = [
                task.origin[0],
                task.origin[1],
                task.origin[2],
                task.direction[0],
                task.direction[1],
                task.direction[2],
                task.from,
                task.to,
            ];
            for (a, v) in values.iter().enumerate() {
                *out.add(k * 8 + a) = *v as f32;
            }
        }
    })
}

/// The last classification's tasks' places in its class table (each task's
/// pair: point times the pull count, plus pull), one `u32` a task, in the
/// tasks' order: with these a caller can settle the table itself
/// (`nv_matrix_settle`), on another instance of the module.
///
/// # Safety
/// `out` must hold one `u32` for each task `nv_matrix_classify` counted.
#[no_mangle]
pub unsafe extern "C" fn nv_matrix_task_pairs(out: *mut u32) {
    HELD.with(|held| {
        let held = held.borrow();
        let Some(h) = held.as_ref() else { return };
        for (k, task) in h.tasks.iter().enumerate() {
            *out.add(k) = task.pair;
        }
    })
}

/// Settles pending codes from each task's verdict (BLOCKED, UNRESOLVED or
/// CLEAR): blocked if any stretch of a pair is, unresolved if any cannot be
/// settled, else clear or low draft by the draft.
fn settle(
    codes: &mut [u8],
    pairs: impl Iterator<Item = u32>,
    verdicts: &[u8],
    points: &[f32],
    pulls: &[V],
    comfortable: f64,
) -> bool {
    // The worst verdict of each pending pair: blocked over unresolved over clear.
    let rank = |c: u8| match c {
        BLOCKED => 2,
        UNRESOLVED => 1,
        _ => 0,
    };
    let pull_count = pulls.len();
    for (pair, &verdict) in pairs.zip(verdicts) {
        let verdict = match verdict {
            BLOCKED | UNRESOLVED | CLEAR => verdict,
            _ => UNRESOLVED,
        };
        let Some(code) = codes.get_mut(pair as usize) else {
            return false;
        };
        if *code == PENDING || rank(verdict) > rank(*code) {
            *code = if rank(verdict) > 0 {
                verdict
            } else {
                // Clear: by the draft.
                let (i, j) = (pair as usize / pull_count, pair as usize % pull_count);
                let (_, n) = read_point(&points[i * 6..i * 6 + 6]);
                if dot(n, pulls[j]) >= comfortable {
                    CLEAR
                } else {
                    LOW_DRAFT
                }
            };
        }
    }
    true
}

/// Settles the last classification's pending codes from each task's
/// verdict (in the tasks' order: see `settle`). `points` and `pulls` are
/// those classified. Returns how many pairs stay unresolved.
///
/// # Safety
/// The pointers must hold what `nv_matrix_classify` was given and
/// `verdicts` one byte per task.
#[no_mangle]
pub unsafe extern "C" fn nv_matrix_resolve(
    verdicts: *const u8,
    points: *const f32,
    count: usize,
    pulls: *const f32,
    pull_count: usize,
    codes: *mut u8,
) -> i32 {
    HELD.with(|held| {
        let mut held = held.borrow_mut();
        let Some(h) = held.as_mut() else { return -1 };
        let Some(settings) = h.settings else {
            return -1;
        };
        let codes = std::slice::from_raw_parts_mut(codes, count * pull_count);
        if codes.len() != h.codes_len {
            return -1;
        }
        let points = std::slice::from_raw_parts(points, count * 6);
        let pulls = read_pulls(std::slice::from_raw_parts(pulls, pull_count * 3));
        let verdicts = std::slice::from_raw_parts(verdicts, h.tasks.len());
        let pairs = h.tasks.iter().map(|task| task.pair);
        if !settle(codes, pairs, verdicts, points, &pulls, settings.comfortable) {
            return -1;
        }
        h.tasks.clear();
        codes.iter().filter(|&&c| c == UNRESOLVED).count() as i32
    })
}

/// `nv_matrix_resolve` for a class table classified elsewhere (on another
/// instance of the module): `pairs` each task's place in it
/// (`nv_matrix_task_pairs`), `verdicts` one byte a task, `params` as for
/// `nv_matrix_classify`. Holds no mesh. Returns how many pairs stay
/// unresolved, or -1 when a pair lies outside the table.
///
/// # Safety
/// The pointers must hold what is described: `tasks` pairs and verdicts,
/// `count` points of six floats, `pull_count` pulls, six doubles, and
/// `count * pull_count` codes.
#[no_mangle]
pub unsafe extern "C" fn nv_matrix_settle(
    verdicts: *const u8,
    pairs: *const u32,
    tasks: usize,
    points: *const f32,
    count: usize,
    pulls: *const f32,
    pull_count: usize,
    params: *const f64,
    codes: *mut u8,
) -> i32 {
    if pull_count == 0 {
        return -1;
    }
    let settings = Settings::read(std::slice::from_raw_parts(params, 6));
    let codes = std::slice::from_raw_parts_mut(codes, count * pull_count);
    let points = std::slice::from_raw_parts(points, count * 6);
    let pulls = read_pulls(std::slice::from_raw_parts(pulls, pull_count * 3));
    let verdicts = std::slice::from_raw_parts(verdicts, tasks);
    let pairs = std::slice::from_raw_parts(pairs, tasks).iter().copied();
    if !settle(codes, pairs, verdicts, points, &pulls, settings.comfortable) {
        return -1;
    }
    codes.iter().filter(|&&c| c == UNRESOLVED).count() as i32
}

/// Overlaps for `count` points (six floats each) and one pull each
/// (`pull_index` into `pulls`): the smallest sideways shift, in `ways`
/// directions, up to `most`, that clears the path (infinity when none).
/// `params` as for `nv_matrix_classify`.
///
/// # Safety
/// The pointers must hold what is described.
#[no_mangle]
pub unsafe extern "C" fn nv_matrix_overlap(
    points: *const f32,
    count: usize,
    pulls: *const f32,
    pull_count: usize,
    pull_index: *const u32,
    params: *const f64,
    ways: u32,
    most: f64,
    out: *mut f32,
) -> i32 {
    HELD.with(|held| {
        let held = held.borrow();
        let Some(h) = held.as_ref() else { return -1 };
        let points = std::slice::from_raw_parts(points, count * 6);
        let pulls = read_pulls(std::slice::from_raw_parts(pulls, pull_count * 3));
        let index = std::slice::from_raw_parts(pull_index, count);
        let out = std::slice::from_raw_parts_mut(out, count);
        let classifier = Classifier {
            mesh: &h.mesh,
            doubt: None,
            settings: Settings::read(std::slice::from_raw_parts(params, 6)),
        };
        let mut scratch = Scratch::default();
        for i in 0..count {
            let (p, n) = read_point(&points[i * 6..i * 6 + 6]);
            let Some(&d) = pulls.get(index[i] as usize) else {
                out[i] = f32::NAN;
                continue;
            };
            out[i] = classifier.overlap(p, n, d, ways.max(1) as usize, most, &mut scratch) as f32;
        }
        0
    })
}

/// Lets the held mesh and tasks go.
#[no_mangle]
pub extern "C" fn nv_matrix_release() {
    HELD.with(|held| *held.borrow_mut() = None);
    POINTS.with(|p| *p.borrow_mut() = Vec::new());
}

#[cfg(test)]
mod tests {
    use super::*;

    pub(super) fn ball_for_timing(radius: f64, levels: u32) -> Vec<f32> {
        ball(radius, levels)
    }

    /// A closed octahedron-subdivided ball of `radius`, wound outward.
    fn ball(radius: f64, levels: u32) -> Vec<f32> {
        let mut tris: Vec<[V; 3]> = Vec::new();
        let p = [
            [1., 0., 0.],
            [-1., 0., 0.],
            [0., 1., 0.],
            [0., -1., 0.],
            [0., 0., 1.],
            [0., 0., -1.],
        ];
        for &(a, b, c) in &[
            (0, 2, 4),
            (2, 1, 4),
            (1, 3, 4),
            (3, 0, 4),
            (2, 0, 5),
            (1, 2, 5),
            (3, 1, 5),
            (0, 3, 5),
        ] {
            tris.push([p[a], p[b], p[c]]);
        }
        for _ in 0..levels {
            let mut next = Vec::new();
            for [a, b, c] in tris {
                let m = |x: V, y: V| unit(add(x, y)).unwrap();
                let (ab, bc, ca) = (m(a, b), m(b, c), m(c, a));
                next.extend([[a, ab, ca], [ab, b, bc], [ca, bc, c], [ab, bc, ca]]);
            }
            tris = next;
        }
        tris.iter()
            .flat_map(|t| {
                t.iter()
                    .flat_map(|v| v.iter().map(|&x| (x * radius) as f32))
            })
            .collect()
    }

    fn settings() -> Settings {
        Settings::read(&[3., 0.5, 0.05, 0.01, 0.02, 1.])
    }

    #[test]
    fn rays_cross_a_ball_twice_entering_then_leaving() {
        let mesh = Mesh::new(&ball(1., 4)).unwrap();
        let mut hits = Vec::new();
        mesh.crossings([0.1, 0.13, -3.], [0., 0., 1.], 10., &mut hits);
        assert_eq!(hits.len(), 2);
        assert_eq!((hits[0].1, hits[1].1), (1, -1));
        assert!((hits[0].0 - 2.).abs() < 0.02 && (hits[1].0 - 4.).abs() < 0.02);
        // Through a corner shared by several triangles: each counts, and
        // the crossings still balance, entering before leaving.
        mesh.crossings([0., 0., -3.], [0., 0., 1.], 10., &mut hits);
        assert!(hits.len() >= 2);
        assert_eq!(hits.iter().map(|h| h.1).sum::<i32>(), 0);
        assert_eq!(hits[0].1, 1);
        let mut scratch = Vec::new();
        assert!(mesh.signed_distance([0., 0., 0.], 10., &mut scratch) < -0.99);
        assert!((mesh.signed_distance([0., 0., 2.], 10., &mut scratch) - 1.).abs() < 0.01);
    }

    #[test]
    fn the_ball_releases_up_above_its_equator_and_not_below() {
        let mesh = Mesh::new(&ball(10., 5)).unwrap();
        let c = Classifier {
            mesh: &mesh,
            doubt: None,
            settings: settings(),
        };
        let (mut tasks, mut scratch) = (Vec::new(), Scratch::default());
        let up = [0., 0., 1.];
        let at = |lat: f64| {
            let n = [lat.to_radians().cos(), 0., lat.to_radians().sin()];
            (mul(n, 10.), n)
        };
        let (p, n) = at(45.);
        assert_eq!(c.classify(0, p, n, up, &mut tasks, &mut scratch), CLEAR);
        let (p, n) = at(1.);
        assert_eq!(c.classify(0, p, n, up, &mut tasks, &mut scratch), LOW_DRAFT);
        let (p, n) = at(-30.);
        assert_eq!(
            c.classify(0, p, n, up, &mut tasks, &mut scratch),
            NOT_FACING
        );
        assert!(tasks.is_empty());
    }

    #[test]
    fn a_ball_shadows_one_beneath_it() {
        // Two balls, one above the other: the lower one's top is blocked going up.
        let mut xyz = ball(10., 4);
        xyz.extend(
            ball(10., 4)
                .chunks(3)
                .flat_map(|v| [v[0], v[1], v[2] + 30.]),
        );
        let mesh = Mesh::new(&xyz).unwrap();
        let c = Classifier {
            mesh: &mesh,
            doubt: None,
            settings: settings(),
        };
        let (mut tasks, mut scratch) = (Vec::new(), Scratch::default());
        let top = ([0., 0., 10.], [0., 0., 1.]);
        assert_eq!(
            c.classify(0, top.0, top.1, [0., 0., 1.], &mut tasks, &mut scratch),
            BLOCKED
        );
        // Sideways it is clear (low draft: the top faces up).
        assert_eq!(
            c.classify(0, top.0, top.1, [1., 0., 0.], &mut tasks, &mut scratch),
            LOW_DRAFT
        );
        // Its overlap upward: shifting sideways by the upper ball's radius clears it.
        let o = c.overlap(top.0, top.1, [0., 0., 1.], 16, 50., &mut scratch);
        assert!((o - 10.).abs() < 0.2, "{o}");
    }

    #[test]
    fn a_saved_mesh_loads_and_answers_the_same() {
        let mesh = Mesh::new(&ball(10., 4)).unwrap();
        let loaded = Mesh::from_numbers(&mesh.to_numbers()).unwrap();
        let (mut a, mut b) = (Vec::new(), Vec::new());
        for k in 0..20 {
            let o = [0.3 * k as f64 - 3., 0.17, -30.];
            mesh.crossings(o, [0., 0., 1.], 100., &mut a);
            loaded.crossings(o, [0., 0., 1.], 100., &mut b);
            assert_eq!(a, b);
        }
        assert_eq!(mesh.to_numbers(), loaded.to_numbers());
        // Nonsense is refused.
        let mut broken = mesh.to_numbers();
        broken[0] += 1.;
        assert!(Mesh::from_numbers(&broken).is_none());
        // A tree that loops back on itself (an inner node its own child).
        let mut looped = mesh.to_numbers();
        let tris = looped[0] as usize;
        let root = HEADER + tris * 12;
        looped[root + 6] = 0.;
        assert!(Mesh::from_numbers(&looped).is_none());
        // A count that would wrap a 32-bit length.
        let mut huge = mesh.to_numbers();
        huge[1] = 477_218_589.;
        assert!(Mesh::from_numbers(&huge).is_none());
    }

    #[test]
    fn a_path_finds_exactly_the_marked_cells_it_passes() {
        // A 10 x 10 x 10 grid of unit cells; one marked at (5, 5, 5).
        let mut cells = vec![0u8; 1000];
        cells[5 + 10 * (5 + 10 * 5)] = 1;
        let doubt = Doubt::new([0., 0., 0.], 1., [10, 10, 10], cells).unwrap();
        let mut out = Vec::new();
        doubt.stretches([5.5, 5.5, -2.], [0., 0., 1.], 20., &mut out);
        assert_eq!(out.len(), 1);
        assert!(
            (out[0].0 - 7.).abs() < 0.02 && (out[0].1 - 8.).abs() < 0.02,
            "{out:?}"
        );
        // Slanted through it.
        let d = unit([1., 1., 1.]).unwrap();
        doubt.stretches([0.2, 0.2, 0.2], d, 30., &mut out);
        assert_eq!(out.len(), 1);
        // Beside it: nothing.
        doubt.stretches([4.5, 4.5, -2.], [0., 0., 1.], 20., &mut out);
        assert!(out.is_empty());
    }

    #[test]
    fn points_are_on_the_mesh_with_its_normals_and_repeat() {
        let mesh = Mesh::new(&ball(10., 4)).unwrap();
        let a = surface_points(&mesh, 1., 7, 100_000);
        assert_eq!(a, surface_points(&mesh, 1., 7, 100_000));
        let count = a.len() / 6;
        assert!((count as f64 - mesh.area()).abs() < 2., "{count}");
        for p in a.as_chunks::<6>().0 {
            let r = (p[0] * p[0] + p[1] * p[1] + p[2] * p[2]).sqrt();
            assert!((r - 10.).abs() < 0.1);
            let along = (p[0] * p[3] + p[1] * p[4] + p[2] * p[5]) / r;
            assert!(along > 0.99);
        }
    }
}
#[cfg(test)]
fn tests_ball(radius: f64, levels: u32) -> Vec<f32> {
    tests::ball_for_timing(radius, levels)
}

#[cfg(test)]
mod timing {
    #[test]
    #[ignore]
    fn build_time() {
        let xyz = super::tests_ball(10., 7);
        let t = std::time::Instant::now();
        let mesh = super::Mesh::new(&xyz).unwrap();
        eprintln!("{} triangles built in {:?}", mesh.triangles(), t.elapsed());
    }
}
