//! The 3D print check: whether triangles make a solid a printer can take.
//! Mesh Master runs it before it finishes any task. A mesh passes when it is
//! - closed: no holes (every edge has a triangle on both sides);
//! - manifold: every edge between exactly two triangles, and every vertex's
//!   triangles one fan around it (no bowties);
//! - consistently wound: neighbours run each shared edge in opposite
//!   directions, outer shells face out and cavities in;
//! - clean: no triangle repeats a vertex, has no area, is a sliver (an angle
//!   under the sliver limit) or repeats another;
//! - free of self-intersections: no two triangles cross;
//! - finite: every coordinate a number, every corner a vertex.
//!
//! Positions are f32 triples; corners index them, or, without an index,
//! every three positions are a triangle and equal positions are one vertex.
//! Geometric tests run in f64 with tolerances relative to the mesh's size.
// Triangle loops index several per-triangle tables at once; `!(x > y)` is
// meant: a NaN fails the test.
#![allow(clippy::needless_range_loop, clippy::neg_cmp_op_on_partial_ord)]
use crate::fasthash::FastMap;

/// Problem kinds, in report order; each keeps up to `SAMPLES` triangles.
pub const PROBLEMS: usize = 10;
pub const NON_FINITE: usize = 0;
pub const DEGENERATE: usize = 1;
pub const SLIVER: usize = 2;
pub const DUPLICATE: usize = 3;
pub const BOUNDARY: usize = 4;
pub const NON_MANIFOLD_EDGE: usize = 5;
pub const NON_MANIFOLD_VERTEX: usize = 6;
pub const MISORIENTED: usize = 7;
pub const INVERTED: usize = 8;
pub const INTERSECTING: usize = 9;
pub const SAMPLES: usize = 32;
/// Fixed fields before the per-problem counts in the numeric report.
pub const FIELDS: usize = 8;
/// Meshes larger than this are refused (its working memory).
pub const MAX_TRIANGLES: usize = 4_000_000;

#[derive(Debug, Clone)]
pub struct Report {
    pub triangles: usize,
    pub vertices: usize,
    pub shells: usize,
    /// The smallest angle of any triangle with area, in degrees.
    pub min_angle: f64,
    /// Signed volume (positive for an outward solid) and surface area.
    pub volume: f64,
    pub area: f64,
    /// How many of each problem kind: vertices for NON_FINITE and
    /// NON_MANIFOLD_VERTEX, edges for BOUNDARY, NON_MANIFOLD_EDGE and
    /// MISORIENTED, shells for INVERTED, pairs for INTERSECTING, triangles
    /// otherwise.
    pub counts: [usize; PROBLEMS],
    /// Up to SAMPLES triangles showing each problem.
    pub samples: [Vec<u32>; PROBLEMS],
    /// The sliver limit used, in degrees.
    pub sliver_degrees: f64,
    /// Distances under this counted as zero.
    pub tolerance: f64,
}

impl Report {
    /// Whether a printer can take the mesh.
    pub fn passes(&self) -> bool {
        self.triangles > 0 && self.counts.iter().all(|&c| c == 0)
    }
    fn note(&mut self, kind: usize, triangle: usize) {
        if self.samples[kind].len() < SAMPLES && !self.samples[kind].contains(&(triangle as u32)) {
            self.samples[kind].push(triangle as u32);
        }
    }
    fn flag(&mut self, kind: usize, triangles: &[usize]) {
        self.counts[kind] += 1;
        for &t in triangles {
            self.note(kind, t);
        }
    }
    /// The numbers the TypeScript side reads (FIELDS, then the counts, then
    /// how many samples each kind has).
    pub fn numbers(&self) -> Vec<f64> {
        let mut out = vec![
            self.triangles as f64,
            self.vertices as f64,
            self.shells as f64,
            self.min_angle,
            self.volume,
            self.area,
            self.sliver_degrees,
            self.tolerance,
        ];
        out.extend(self.counts.iter().map(|&c| c as f64));
        out.extend(self.samples.iter().map(|s| s.len() as f64));
        out
    }
}

pub(crate) type V3 = [f64; 3];
pub(crate) fn sub(a: V3, b: V3) -> V3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
pub(crate) fn dot(a: V3, b: V3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
pub(crate) fn cross(a: V3, b: V3) -> V3 {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}
pub(crate) fn length(a: V3) -> f64 {
    dot(a, a).sqrt()
}
pub(crate) fn scale(a: V3, s: f64) -> V3 {
    [a[0] * s, a[1] * s, a[2] * s]
}
pub(crate) fn add(a: V3, b: V3) -> V3 {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

/// Triangles within this many tolerances of each other's planes are judged
/// as coplanar where their planes' meeting line would be too ill-placed to
/// trust (nearly parallel planes).
const FLAT: f64 = 8.;

/// Distances under this count as zero, for a mesh whose largest coordinate
/// is `largest`: about four half-units in the last place of f32 there.
/// f32 positions cannot decide anything finer: rounding a point to f32
/// moves it about as far. (It grows smoothly with the mesh: a step at each
/// power of two would put shapes that reach exactly ±1, as SDF primitives
/// do, on its edge.)
pub(crate) fn tolerance(largest: f64) -> f64 {
    let largest = if largest.is_finite() && largest > 1e-30 {
        largest
    } else {
        1e-30
    };
    largest * 2f64.powi(-22)
}

/// Checks `positions` (xyz per vertex) with `index` (three corners per
/// triangle; None: every three positions are one). `sliver_degrees`: the
/// smallest angle a triangle may have. None when the mesh is too large.
pub fn check(positions: &[f32], index: Option<&[u32]>, sliver_degrees: f64) -> Option<Report> {
    check_at(positions, index, sliver_degrees, None)
}

/// `check` at a given tolerance (distances under it count as zero), or the
/// mesh's own (`tolerance`) with None. Mesh Master checks what it makes at
/// its input's, the one its steps were tested at.
pub fn check_at(
    positions: &[f32],
    index: Option<&[u32]>,
    sliver_degrees: f64,
    near: Option<f64>,
) -> Option<Report> {
    let sliver_degrees = if sliver_degrees.is_finite() {
        sliver_degrees.clamp(0., 30.)
    } else {
        1.
    };
    let mut report = Report {
        triangles: 0,
        vertices: 0,
        shells: 0,
        min_angle: 180.,
        volume: 0.,
        area: 0.,
        counts: [0; PROBLEMS],
        samples: Default::default(),
        sliver_degrees,
        tolerance: 0.,
    };
    if !positions.len().is_multiple_of(3) {
        return None;
    }
    // Vertices and corners: without an index, equal positions are one vertex
    // (exact bits; -0 and 0 alike).
    let (points, corners): (Vec<V3>, Vec<u32>) = match index {
        Some(index) => {
            if !index.len().is_multiple_of(3) {
                return None;
            }
            let points = positions
                .as_chunks::<3>()
                .0
                .iter()
                .map(|p| [p[0] as f64, p[1] as f64, p[2] as f64])
                .collect();
            (points, index.to_vec())
        }
        None => {
            let mut ids: FastMap<[u32; 3], u32> = FastMap::default();
            let mut points = Vec::new();
            let mut corners = Vec::with_capacity(positions.len() / 3);
            for p in positions.as_chunks::<3>().0 {
                let key = [0, 1, 2].map(|k| if p[k] == 0. { 0 } else { p[k].to_bits() });
                let next = points.len() as u32;
                let id = *ids.entry(key).or_insert_with(|| {
                    points.push([p[0] as f64, p[1] as f64, p[2] as f64]);
                    next
                });
                corners.push(id);
            }
            if !corners.len().is_multiple_of(3) {
                return None;
            }
            (points, corners)
        }
    };
    let triangles = corners.len() / 3;
    if triangles > MAX_TRIANGLES {
        return None;
    }
    report.triangles = triangles;
    report.vertices = points.len();
    if triangles == 0 {
        return Some(report);
    }

    // Finite vertices and corners in range; the size sets the tolerances.
    let finite: Vec<bool> = points
        .iter()
        .map(|p| p.iter().all(|v| v.is_finite()))
        .collect();
    let (mut low, mut high) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
    for (p, &ok) in points.iter().zip(&finite) {
        if ok {
            for k in 0..3 {
                low[k] = low[k].min(p[k]);
                high[k] = high[k].max(p[k]);
            }
        }
    }
    report.counts[NON_FINITE] = finite.iter().filter(|&&ok| !ok).count();
    let largest = if low[0] <= high[0] {
        (0..3).fold(0f64, |m, k| m.max(low[k].abs()).max(high[k].abs()))
    } else {
        1.
    };
    let near = near
        .filter(|n| n.is_finite() && *n > 0.)
        .unwrap_or_else(|| tolerance(largest));
    report.tolerance = near;
    // A triangle the geometric tests can trust: corners in range, finite.
    let mut usable = vec![true; triangles];
    let tri = |t: usize| [corners[t * 3], corners[t * 3 + 1], corners[t * 3 + 2]];
    for t in 0..triangles {
        let v = tri(t);
        if v.iter().any(|&i| i as usize >= points.len()) {
            usable[t] = false;
            report.counts[NON_FINITE] += 1;
            report.note(NON_FINITE, t);
        } else if v.iter().any(|&i| !finite[i as usize]) {
            usable[t] = false;
            report.note(NON_FINITE, t);
        }
    }

    // Each triangle: repeated corners, area, angles, a repeat of another.
    let mut flat = vec![false; triangles];
    let sliver_cos = (sliver_degrees.to_radians()).cos();
    let mut largest_cosine = f64::NEG_INFINITY;
    for t in 0..triangles {
        if !usable[t] {
            continue;
        }
        let v = tri(t);
        if v[0] == v[1] || v[1] == v[2] || v[0] == v[2] {
            flat[t] = true;
            report.flag(DEGENERATE, &[t]);
            continue;
        }
        let [a, b, c] = v.map(|i| points[i as usize]);
        let n = cross(sub(b, a), sub(c, a));
        let twice = length(n);
        let (ab, bc, ca) = (length(sub(b, a)), length(sub(c, b)), length(sub(a, c)));
        let longest = ab.max(bc).max(ca);
        report.area += twice / 2.;
        report.volume += dot(a, cross(b, c)) / 6.;
        // No area: its height under a millionth of its longest edge.
        if !(twice > 1e-6 * longest * longest) || longest <= near {
            flat[t] = true;
            report.flag(DEGENERATE, &[t]);
            continue;
        }
        let mut sliver = false;
        for (p, q, r, lu, lw) in [(a, b, c, ab, ca), (b, c, a, bc, ab), (c, a, b, ca, bc)] {
            let (u, w) = (sub(q, p), sub(r, p));
            let cosine = dot(u, w) / (lu * lw);
            if cosine > sliver_cos {
                sliver = true;
            }
            // The smallest angle is the largest cosine's: its arc cosine
            // is taken at every corner within a hair of the largest so far
            // (so the arc cosine's rounding cannot pick another corner).
            let cosine = cosine.clamp(-1., 1.);
            if cosine >= largest_cosine - 1e-9 {
                largest_cosine = largest_cosine.max(cosine);
                report.min_angle = report.min_angle.min(cosine.acos().to_degrees());
            }
        }
        if sliver && sliver_degrees > 0. {
            report.flag(SLIVER, &[t]);
        }
    }
    if report.min_angle == 180. {
        report.min_angle = 0.;
    }

    // Repeats: a triangle with the same corners as an earlier one, found
    // by counting the triangles out by their smallest corner (`first`: each
    // vertex's first slot).
    let distinct = |t: usize| {
        let v = tri(t);
        (usable[t] && v[0] != v[1] && v[1] != v[2] && v[0] != v[2]).then_some(v)
    };
    let sorted = |v: [u32; 3]| {
        let mut key = v;
        key.sort_unstable();
        key
    };
    let mut first = vec![0u32; points.len() + 1];
    for t in 0..triangles {
        if let Some(v) = distinct(t) {
            first[sorted(v)[0] as usize + 1] += 1;
        }
    }
    for i in 0..points.len() {
        first[i + 1] += first[i];
    }
    let mut keys = vec![(0u32, 0u32, 0u32); first[points.len()] as usize];
    let mut next = first.clone();
    for t in 0..triangles {
        if let Some(v) = distinct(t) {
            let [a, b, c] = sorted(v);
            keys[next[a as usize] as usize] = (b, c, t as u32);
            next[a as usize] += 1;
        }
    }
    // (the repeat, the first with its corners)
    let mut repeats: Vec<(u32, u32)> = Vec::new();
    for w in first.windows(2) {
        let same = &mut keys[w[0] as usize..w[1] as usize];
        same.sort_unstable();
        for run in same.chunk_by(|x, y| (x.0, x.1) == (y.0, y.1)) {
            repeats.extend(run[1..].iter().map(|r| (r.2, run[0].2)));
        }
    }
    drop(keys);
    repeats.sort_unstable();
    for &(t, original) in &repeats {
        report.flag(DUPLICATE, &[original as usize, t as usize]);
    }

    // Edges: sorted (low vertex, high vertex, triangle, direction), counted
    // out by their low vertex, then each vertex's few sorted.
    first.fill(0);
    for t in 0..triangles {
        if let Some(v) = distinct(t) {
            for k in 0..3 {
                first[v[k].min(v[(k + 1) % 3]) as usize + 1] += 1;
            }
        }
    }
    for i in 0..points.len() {
        first[i + 1] += first[i];
    }
    let mut half: Vec<(u64, u32, bool)> = vec![(0, 0, false); first[points.len()] as usize];
    next.copy_from_slice(&first);
    for t in 0..triangles {
        if let Some(v) = distinct(t) {
            for k in 0..3 {
                let (p, q) = (v[k], v[(k + 1) % 3]);
                let low = p.min(q) as usize;
                half[next[low] as usize] =
                    (((low as u64) << 32) | p.max(q) as u64, t as u32, p < q);
                next[low] += 1;
            }
        }
    }
    drop(next);
    for w in first.windows(2) {
        half[w[0] as usize..w[1] as usize].sort_unstable_by_key(|h| (h.0, h.1));
    }
    drop(first);
    // Shells: triangles joined by their edges.
    let mut parent: Vec<u32> = (0..triangles as u32).collect();
    fn find(parent: &mut [u32], mut x: u32) -> u32 {
        while parent[x as usize] != x {
            parent[x as usize] = parent[parent[x as usize] as usize];
            x = parent[x as usize];
        }
        x
    }
    let mut open_shell_triangles: Vec<u32> = Vec::new();
    let mut start = 0;
    while start < half.len() {
        let mut end = start + 1;
        while end < half.len() && half[end].0 == half[start].0 {
            end += 1;
        }
        let group = &half[start..end];
        let faces: Vec<usize> = group.iter().map(|h| h.1 as usize).collect();
        match group.len() {
            1 => {
                report.flag(BOUNDARY, &faces);
                open_shell_triangles.push(faces[0] as u32);
            }
            2 => {
                if group[0].2 == group[1].2 {
                    report.flag(MISORIENTED, &faces);
                    open_shell_triangles.push(faces[0] as u32);
                }
            }
            _ => {
                report.flag(NON_MANIFOLD_EDGE, &faces);
                open_shell_triangles.push(faces[0] as u32);
            }
        }
        for w in group.windows(2) {
            let (a, b) = (find(&mut parent, w[0].1), find(&mut parent, w[1].1));
            if a != b {
                parent[a as usize] = b;
            }
        }
        start = end;
    }

    drop(half);
    // Vertices: their triangles must be one fan (joined through edges at the vertex).
    // Triangles with three distinct corners make the topology, area or not.
    let topological: Vec<bool> = (0..triangles)
        .map(|t| {
            let v = tri(t);
            usable[t] && v[0] != v[1] && v[1] != v[2] && v[0] != v[2]
        })
        .collect();
    let mut offsets = vec![0u32; points.len() + 1];
    for t in 0..triangles {
        if topological[t] {
            for &v in &tri(t) {
                offsets[v as usize + 1] += 1;
            }
        }
    }
    for i in 0..points.len() {
        offsets[i + 1] += offsets[i];
    }
    let mut around = vec![0u32; offsets[points.len()] as usize];
    let mut fill = offsets.clone();
    for t in 0..triangles {
        if topological[t] {
            for &v in &tri(t) {
                around[fill[v as usize] as usize] = t as u32;
                fill[v as usize] += 1;
            }
        }
    }
    let mut spokes: Vec<(u32, u32)> = Vec::new();
    let mut local: Vec<u32> = Vec::new();
    for v in 0..points.len() {
        let faces = &around[offsets[v] as usize..offsets[v + 1] as usize];
        if faces.len() < 2 {
            continue;
        }
        spokes.clear();
        for (k, &t) in faces.iter().enumerate() {
            for &w in &tri(t as usize) {
                if w as usize != v {
                    spokes.push((w, k as u32));
                }
            }
        }
        spokes.sort_unstable();
        local.clear();
        local.extend(0..faces.len() as u32);
        for pair in spokes.windows(2) {
            if pair[0].0 == pair[1].0 {
                let (a, b) = (find(&mut local, pair[0].1), find(&mut local, pair[1].1));
                if a != b {
                    local[a as usize] = b;
                }
            }
        }
        let fans = (0..faces.len() as u32)
            .filter(|&k| find(&mut local, k) == k)
            .count();
        if fans > 1 {
            let sample: Vec<usize> = faces.iter().take(2).map(|&t| t as usize).collect();
            report.flag(NON_MANIFOLD_VERTEX, &sample);
        }
    }

    // Self-intersections, over a tree of triangle boxes. A pair is tested
    // when the box of its first triangle (the lower index), padded by the
    // tolerance, meets the other's leaf box and padded box: as a search
    // down the tree from the first would find it. The pairs come from the
    // tree against itself, passing by leaves whose boxes stay farther apart
    // than the tolerance, and what crosses is reported in the order those
    // searches (later child first) would find it.
    let solid: Vec<usize> = (0..triangles).filter(|&t| usable[t] && !flat[t]).collect();
    let tree = Tree::build(&solid, |t| tri(t).map(|i| points[i as usize]));
    // Unit normals, in the tree's order (a solid triangle always has one).
    let normals: Vec<V3> = tree
        .order
        .iter()
        .map(|&t| unit_normal(&tri(t as usize).map(|i| points[i as usize])).unwrap_or_default())
        .collect();
    // (first triangle, the second's leaf, the second's place in `order`, the second).
    let mut crossing: Vec<(u32, u32, u32, u32)> = Vec::new();
    let padded = |n: &Node| (n.low.map(|v| v - near), n.high.map(|v| v + near));
    let mut leaf = [Held::default(); 4];
    let mut other = leaf;
    let fill = |node: &Node, into: &mut [Held; 4]| {
        let start = node.start as usize;
        for (k, &t) in tree.order[start..start + node.count as usize]
            .iter()
            .enumerate()
        {
            let v = tri(t as usize);
            let p = v.map(|i| points[i as usize]);
            let (low, high) = bounds(&p, near);
            into[k] = Held {
                t: t as usize,
                v,
                p,
                normal: normals[start + k],
                low,
                high,
            };
        }
    };
    let test = |a: &Held,
                b: &Held,
                b_leaf: &Node,
                b_place: u32,
                crossing: &mut Vec<(u32, u32, u32, u32)>| {
        if !overlaps(&b_leaf.low, &b_leaf.high, &a.low, &a.high)
            || !overlaps(&b.low, &b.high, &a.low, &a.high)
        {
            return;
        }
        // Which of each one's corners the other has.
        let (a_in_b, b_in_a) = (shared_corners(b.v, a.v), shared_corners(a.v, b.v));
        if a_in_b == [true; 3] {
            return; // a duplicate, already reported
        }
        let (na, nb) = (Some(a.normal), Some(b.normal));
        if !apart(&a.p, na, &b.p, b_in_a, near)
            && !apart(&b.p, nb, &a.p, a_in_b, near)
            && decide(a.v, a.p, na, b.v, b.p, nb, near)
        {
            crossing.push((a.t as u32, b_leaf.start, b_place, b.t as u32));
        }
    };
    let mut pairs: Vec<(u32, u32)> = if solid.is_empty() {
        Vec::new()
    } else {
        vec![(0, 0)]
    };
    while let Some((a, b)) = pairs.pop() {
        let (na, nb) = (&tree.nodes[a as usize], &tree.nodes[b as usize]);
        if a == b {
            if na.count == 0 {
                let (l, r) = (na.start, na.start + 1);
                pairs.extend([(l, l), (r, r), (l, r)]);
                continue;
            }
            fill(na, &mut leaf);
            let n = na.count as usize;
            for i in 0..n {
                for j in i + 1..n {
                    // Both in this leaf: the later one in `order` is found
                    // later in the first one's search.
                    let (first, second, place) = if leaf[i].t < leaf[j].t {
                        (i, j, na.start + j as u32)
                    } else {
                        (j, i, na.start + i as u32)
                    };
                    test(&leaf[first], &leaf[second], na, place, &mut crossing);
                }
            }
            continue;
        }
        let ((alo, ahi), (blo, bhi)) = (padded(na), padded(nb));
        if !overlaps(&nb.low, &nb.high, &alo, &ahi) && !overlaps(&na.low, &na.high, &blo, &bhi) {
            continue;
        }
        match (na.count > 0, nb.count > 0) {
            (true, true) => {
                fill(na, &mut leaf);
                fill(nb, &mut other);
                for i in 0..na.count as usize {
                    for j in 0..nb.count as usize {
                        if leaf[i].t < other[j].t {
                            test(&leaf[i], &other[j], nb, nb.start + j as u32, &mut crossing);
                        } else {
                            test(&other[j], &leaf[i], na, na.start + i as u32, &mut crossing);
                        }
                    }
                }
            }
            (true, false) => pairs.extend([(a, nb.start), (a, nb.start + 1)]),
            (false, true) => pairs.extend([(na.start, b), (na.start + 1, b)]),
            (false, false) => pairs.extend([
                (na.start, nb.start),
                (na.start, nb.start + 1),
                (na.start + 1, nb.start),
                (na.start + 1, nb.start + 1),
            ]),
        }
    }
    crossing.sort_unstable_by_key(|&(t, leaf, place, _)| (t, std::cmp::Reverse(leaf), place));
    for &(t, _, _, o) in &crossing {
        report.flag(INTERSECTING, &[t as usize, o as usize]);
    }

    // Shells: count them; closed ones must face out at even depth, in at odd.
    let mut shell_of = vec![u32::MAX; triangles];
    let mut shells: Vec<Vec<usize>> = Vec::new();
    let mut ids: FastMap<u32, u32> = FastMap::default();
    for t in (0..triangles).filter(|&t| topological[t]) {
        let root = find(&mut parent, t as u32);
        let next = shells.len() as u32;
        let id = *ids.entry(root).or_insert_with(|| {
            shells.push(Vec::new());
            next
        });
        shell_of[t] = id;
        shells[id as usize].push(t);
    }
    report.shells = shells.len();
    let mut open = vec![false; shells.len()];
    for &t in &open_shell_triangles {
        if shell_of[t as usize] != u32::MAX {
            open[shell_of[t as usize] as usize] = true;
        }
    }
    // A ray from a point on each shell, in a direction no mesh lines up with,
    // crosses another shell an odd number of times when it is inside it.
    let direction = {
        let d = [0.577_350_3, 0.577_350_9, 0.577_349_7];
        scale(d, 1. / length(d))
    };
    for (s, faces) in shells.iter().enumerate() {
        if open[s] {
            continue;
        }
        let origin = faces[0];
        let p = tri(origin).map(|i| points[i as usize]);
        let start = scale(add(add(p[0], p[1]), p[2]), 1. / 3.);
        let mut crossings: FastMap<u32, u32> = FastMap::default();
        tree.ray(start, direction, |t| {
            let other = shell_of[t];
            if other as usize != s && other != u32::MAX && !open[other as usize] {
                let q = tri(t).map(|i| points[i as usize]);
                if ray_hits(start, direction, &q) {
                    *crossings.entry(other).or_insert(0) += 1;
                }
            }
        });
        let depth = crossings.values().filter(|&&c| c % 2 == 1).count();
        let base = points[tri(origin)[0] as usize];
        let volume: f64 = faces
            .iter()
            .map(|&t| {
                let [a, b, c] = tri(t).map(|i| sub(points[i as usize], base));
                dot(a, cross(b, c)) / 6.
            })
            .sum();
        let outward = volume > 0.;
        if outward != depth.is_multiple_of(2) {
            report.flag(INVERTED, &[origin]);
        }
    }
    Some(report)
}

pub(crate) fn bounds(p: &[V3; 3], pad: f64) -> (V3, V3) {
    let mut lo = p[0];
    let mut hi = p[0];
    for q in &p[1..] {
        for k in 0..3 {
            lo[k] = lo[k].min(q[k]);
            hi[k] = hi[k].max(q[k]);
        }
    }
    (lo.map(|v| v - pad), hi.map(|v| v + pad))
}
pub(crate) fn overlaps(a_lo: &V3, a_hi: &V3, b_lo: &V3, b_hi: &V3) -> bool {
    // Without branches: neighbours' boxes meet about half the time.
    (a_lo[0] <= b_hi[0])
        & (b_lo[0] <= a_hi[0])
        & (a_lo[1] <= b_hi[1])
        & (b_lo[1] <= a_hi[1])
        & (a_lo[2] <= b_hi[2])
        & (b_lo[2] <= a_hi[2])
}

/// A triangle as the self-intersection search holds it: its index,
/// corners, unit normal and box padded by the tolerance.
#[derive(Clone, Copy, Default)]
struct Held {
    t: usize,
    v: [u32; 3],
    p: [V3; 3],
    normal: V3,
    low: V3,
    high: V3,
}

struct Node {
    low: V3,
    high: V3,
    /// A leaf's first entry in `order`; an inner node's first child.
    start: u32,
    /// Triangles in a leaf; 0 for an inner node.
    count: u32,
}
/// A bounding-box tree over triangles (median splits, four to a leaf).
struct Tree {
    nodes: Vec<Node>,
    order: Vec<u32>,
}
impl Tree {
    fn build(triangles: &[usize], corners: impl Fn(usize) -> [V3; 3]) -> Tree {
        let mut nodes = vec![Node {
            low: [0.; 3],
            high: [0.; 3],
            start: 0,
            count: 0,
        }];
        if triangles.is_empty() {
            nodes[0].low = [1.; 3];
            nodes[0].high = [-1.; 3];
            return Tree {
                nodes,
                order: Vec::new(),
            };
        }
        // Splits at the median of the triangles' box centres, top down; the
        // boxes join up from the leaves after (the same boxes: each is its
        // triangles'). Each entry carries its centre, so a split reads its
        // range in order.
        let mut entries: Vec<(V3, u32)> = triangles
            .iter()
            .enumerate()
            .map(|(i, &t)| {
                let (lo, hi) = bounds(&corners(t), 0.);
                (scale(add(lo, hi), 0.5), i as u32)
            })
            .collect();
        // (node, first, last) ranges of `entries` still to split.
        let mut work = vec![(0usize, 0usize, entries.len())];
        while let Some((n, first, last)) = work.pop() {
            if last - first <= 4 {
                nodes[n].start = first as u32;
                nodes[n].count = (last - first) as u32;
                continue;
            }
            let (mut clo, mut chi) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
            for (c, _) in &entries[first..last] {
                for k in 0..3 {
                    clo[k] = clo[k].min(c[k]);
                    chi[k] = chi[k].max(c[k]);
                }
            }
            let axis = (0..3)
                .max_by(|&a, &b| (chi[a] - clo[a]).total_cmp(&(chi[b] - clo[b])))
                .unwrap_or(0);
            let middle = (first + last) / 2;
            entries[first..last]
                .select_nth_unstable_by(middle - first, |a, b| a.0[axis].total_cmp(&b.0[axis]));
            let child = nodes.len();
            for _ in 0..2 {
                nodes.push(Node {
                    low: [0.; 3],
                    high: [0.; 3],
                    start: 0,
                    count: 0,
                });
            }
            nodes[n].start = child as u32;
            work.push((child, first, middle));
            work.push((child + 1, middle, last));
        }
        let order: Vec<u32> = entries
            .iter()
            .map(|e| triangles[e.1 as usize] as u32)
            .collect();
        drop(entries);
        // Boxes, from the leaves up (a node's children come after it).
        for n in (0..nodes.len()).rev() {
            let (start, count) = (nodes[n].start as usize, nodes[n].count as usize);
            let (mut lo, mut hi) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
            if count > 0 {
                for &t in &order[start..start + count] {
                    let (blo, bhi) = bounds(&corners(t as usize), 0.);
                    for k in 0..3 {
                        lo[k] = lo[k].min(blo[k]);
                        hi[k] = hi[k].max(bhi[k]);
                    }
                }
            } else {
                for child in &nodes[start..start + 2] {
                    for k in 0..3 {
                        lo[k] = lo[k].min(child.low[k]);
                        hi[k] = hi[k].max(child.high[k]);
                    }
                }
            }
            nodes[n].low = lo;
            nodes[n].high = hi;
        }
        Tree { nodes, order }
    }
    /// Calls `visit` with each triangle whose box the ray from `origin` meets.
    fn ray(&self, origin: V3, direction: V3, mut visit: impl FnMut(usize)) {
        if self.order.is_empty() {
            return;
        }
        let inverse = direction.map(|d| if d == 0. { f64::INFINITY } else { 1. / d });
        let mut stack = vec![0u32];
        while let Some(n) = stack.pop() {
            let node = &self.nodes[n as usize];
            let (mut near, mut far) = (0f64, f64::INFINITY);
            let mut hit = true;
            for k in 0..3 {
                let (a, b) = (
                    (node.low[k] - origin[k]) * inverse[k],
                    (node.high[k] - origin[k]) * inverse[k],
                );
                let (a, b) = if a <= b { (a, b) } else { (b, a) };
                near = near.max(a);
                far = far.min(b);
                if near > far || far.is_nan() {
                    hit = false;
                    break;
                }
            }
            if !hit {
                continue;
            }
            if node.count > 0 {
                for &t in &self.order[node.start as usize..(node.start + node.count) as usize] {
                    visit(t as usize);
                }
            } else {
                stack.push(node.start);
                stack.push(node.start + 1);
            }
        }
    }
}

/// Whether the ray from `origin` along `direction` passes through the
/// triangle beyond its origin (Möller–Trumbore).
fn ray_hits(origin: V3, direction: V3, q: &[V3; 3]) -> bool {
    let (e1, e2) = (sub(q[1], q[0]), sub(q[2], q[0]));
    let p = cross(direction, e2);
    let det = dot(e1, p);
    if det.abs() < 1e-300 {
        return false;
    }
    let inv = 1. / det;
    let s = sub(origin, q[0]);
    let u = dot(s, p) * inv;
    if !(0. ..=1.).contains(&u) {
        return false;
    }
    let qv = cross(s, e1);
    let v = dot(direction, qv) * inv;
    if v < 0. || u + v > 1. {
        return false;
    }
    dot(e2, qv) * inv > 0.
}

/// A unit normal, or None for a triangle without one.
fn unit_normal(p: &[V3; 3]) -> Option<V3> {
    let n = cross(sub(p[1], p[0]), sub(p[2], p[0]));
    let l = length(n);
    (l > 0.).then(|| scale(n, 1. / l))
}

/// Whether `u` lies strictly inside the angle from `e1` to `e2` (about the
/// plane normal `n`): the angle opens by more than `near` and the tip of
/// `u` stands more than `near` off both its sides.
fn inside_angle(e1: V3, e2: V3, u: V3, n: V3, near: f64) -> bool {
    let (l1, l2) = (length(e1), length(e2));
    let turn = dot(n, cross(e1, e2));
    if turn.abs() <= near * l1.max(l2) {
        return false;
    }
    let s = turn.signum();
    s * dot(n, cross(e1, u)) > near * l1 && s * dot(n, cross(u, e2)) > near * l2
}

/// Whether two triangles cross where they should not: anywhere for
/// triangles with no corner in common, beyond the corner they share, or
/// folded onto each other over the edge they share. The answer does not
/// depend on which comes first: they are tested in an order set by their
/// coordinates (the decimator tests new triangles against old ones, the
/// check in index order, and nearly coplanar pairs are where rounding
/// could otherwise tell them apart).
pub(crate) fn intersects(v: [u32; 3], p: [V3; 3], w: [u32; 3], q: [V3; 3], near: f64) -> bool {
    // Apart: one triangle's corners (those not shared) all well to one
    // side of the other's plane, by twice the tolerance, so whichever
    // order the full test takes, it finds the same.
    let np = unit_normal(&p);
    if apart(&p, np, &q, shared_corners(v, w), near) {
        return false;
    }
    let nq = unit_normal(&q);
    !apart(&q, nq, &p, shared_corners(w, v), near) && decide(v, p, np, w, q, nq, near)
}
/// Which of `w`'s corners are also corners of `v`.
fn shared_corners(v: [u32; 3], w: [u32; 3]) -> [bool; 3] {
    w.map(|c| v[0] == c || v[1] == c || v[2] == c)
}
/// The full test of a pair not apart, in the order set by their corners.
fn decide(
    v: [u32; 3],
    p: [V3; 3],
    np: Option<V3>,
    w: [u32; 3],
    q: [V3; 3],
    nq: Option<V3>,
    near: f64,
) -> bool {
    if order(&p, &q) == std::cmp::Ordering::Greater {
        intersects_in_order(w, q, nq, v, p, np, near)
    } else {
        intersects_in_order(v, p, np, w, q, nq, near)
    }
}
/// Whether the corners of `q` that `p` (unit normal `np`) does not share
/// (`shared`) all lie more than twice `near` to one side of `p`'s plane
/// (with at least one such corner).
fn apart(p: &[V3; 3], np: Option<V3>, q: &[V3; 3], shared: [bool; 3], near: f64) -> bool {
    let Some(n) = np else {
        return false;
    };
    let (mut above, mut below) = (0, 0);
    for j in 0..3 {
        if shared[j] {
            continue;
        }
        let d = dot(n, sub(q[j], p[0]));
        if d > 2. * near {
            above += 1;
        } else if d < -2. * near {
            below += 1;
        } else {
            return false;
        }
    }
    (above > 0) != (below > 0)
}
fn lexical(a: &V3, b: &V3) -> std::cmp::Ordering {
    a[0].total_cmp(&b[0])
        .then(a[1].total_cmp(&b[1]))
        .then(a[2].total_cmp(&b[2]))
}
/// Triangles in an order set by their corners alone: sorted, compared
/// lexically (the smallest corners first: usually enough).
fn order(p: &[V3; 3], q: &[V3; 3]) -> std::cmp::Ordering {
    let sorted = |t: &[V3; 3]| {
        let [mut a, mut b, mut c] = *t;
        if lexical(&a, &b).is_gt() {
            std::mem::swap(&mut a, &mut b);
        }
        if lexical(&b, &c).is_gt() {
            std::mem::swap(&mut b, &mut c);
        }
        if lexical(&a, &b).is_gt() {
            std::mem::swap(&mut a, &mut b);
        }
        [a, b, c]
    };
    let (kp, kq) = (sorted(p), sorted(q));
    lexical(&kp[0], &kq[0])
        .then_with(|| lexical(&kp[1], &kq[1]))
        .then_with(|| lexical(&kp[2], &kq[2]))
}
fn intersects_in_order(
    v: [u32; 3],
    p: [V3; 3],
    np: Option<V3>,
    w: [u32; 3],
    q: [V3; 3],
    nq: Option<V3>,
    near: f64,
) -> bool {
    // Corners in common, as (index in p, index in q).
    let mut common = [(0usize, 0usize); 3];
    let mut shared = 0;
    for i in 0..3 {
        for j in 0..3 {
            if v[i] == w[j] && shared < 3 {
                common[shared] = (i, j);
                shared += 1;
            }
        }
    }
    let (Some(np), Some(nq)) = (np, nq) else {
        return false;
    };
    match shared {
        0 => triangles_cross(&p, &q, np, nq, near),
        1 => {
            // Rotate both so the shared corner comes first.
            let (i, j) = common[0];
            let p = [p[i], p[(i + 1) % 3], p[(i + 2) % 3]];
            let q = [q[j], q[(j + 1) % 3], q[(j + 2) % 3]];
            corner_cross(&p, &q, np, nq, near) || corner_cross(&q, &p, nq, np, near)
        }
        _ => {
            // Folded over the shared edge: coplanar, the third corners on the same side.
            let (i0, _) = common[0];
            let (i1, _) = common[1];
            let k = 3 - i0 - i1;
            let l = (0..3)
                .find(|&j| w[j] != v[i0] && w[j] != v[i1])
                .unwrap_or(0);
            let (a, b) = (p[i0], p[i1]);
            let (c, d) = (p[k], q[l]);
            if dot(np, sub(d, a)).abs() > FLAT * near {
                return false;
            }
            let edge = sub(b, a);
            let side_c = dot(np, cross(edge, sub(c, a)));
            let side_d = dot(np, cross(edge, sub(d, a)));
            let eps = near * length(edge);
            side_c.abs() > eps && side_d.abs() > eps && side_c.signum() == side_d.signum()
        }
    }
}

/// Triangles `p` and `q` sharing their first corner: whether the edge of `p`
/// opposite it (or a corner of `p` lying in `q`'s plane) enters `q` beyond it.
fn corner_cross(p: &[V3; 3], q: &[V3; 3], np: V3, nq: V3, near: f64) -> bool {
    let o = q[0];
    let (e1, e2) = (sub(q[1], o), sub(q[2], o));
    let distance = |x: V3| {
        let d = dot(nq, sub(x, o));
        if d.abs() <= near {
            0.
        } else {
            d
        }
    };
    // Both far corners within a few tolerances of q's plane: p lies in it
    // as far as rounding can tell (see triangles_cross).
    let flat = |x: V3| dot(nq, sub(x, o)).abs() <= FLAT * near;
    let (da, db) = if flat(p[1]) && flat(p[2]) {
        (0., 0.)
    } else {
        (distance(p[1]), distance(p[2]))
    };
    let mut points = [[0.; 3]; 3];
    let mut found = 0;
    if da == 0. {
        points[found] = p[1];
        found += 1;
    }
    if db == 0. {
        points[found] = p[2];
        found += 1;
    }
    if da * db < 0. {
        points[found] = add(p[1], scale(sub(p[2], p[1]), da / (da - db)));
        found += 1;
    }
    if da == 0. && db == 0. {
        // Coplanar: the angles at the shared corner overlap.
        let (f1, f2) = (sub(p[1], o), sub(p[2], o));
        // A direction inside p's angle, as long as half its shorter side.
        let (l1, l2) = (length(f1).max(1e-300), length(f2).max(1e-300));
        let bisector = scale(add(scale(f1, 1. / l1), scale(f2, 1. / l2)), l1.min(l2) / 2.);
        return inside_angle(e1, e2, f1, nq, near)
            || inside_angle(e1, e2, f2, nq, near)
            || inside_angle(f1, f2, e1, np, near)
            || inside_angle(f1, f2, e2, np, near)
            || inside_angle(e1, e2, bisector, nq, near);
    }
    points[..found].iter().any(|&x| {
        let u = sub(x, o);
        length(u) > near && inside_angle(e1, e2, u, nq, near)
    })
}

/// Triangles with no corner in common: whether they cross (Möller's
/// interval test; coplanar pairs by their edges and corners).
fn triangles_cross(p: &[V3; 3], q: &[V3; 3], np: V3, nq: V3, near: f64) -> bool {
    let snap = |d: f64| if d.abs() <= near { 0. } else { d };
    let dp = p.map(|x| snap(dot(nq, sub(x, q[0]))));
    if dp.iter().all(|&d| d > 0.) || dp.iter().all(|&d| d < 0.) {
        return false;
    }
    let dq = q.map(|x| snap(dot(np, sub(x, p[0]))));
    if dq.iter().all(|&d| d > 0.) || dq.iter().all(|&d| d < 0.) {
        return false;
    }
    // Each within a few tolerances of the other's plane, straddling it:
    // their planes meet along a line rounding cannot place, so they are
    // judged as coplanar, by their overlap in the plane.
    let within =
        |t: &[V3; 3], n: V3, o: V3| t.iter().all(|&x| dot(n, sub(x, o)).abs() <= FLAT * near);
    let line = cross(np, nq);
    let l = length(line);
    if dp.iter().all(|&d| d == 0.) || l < 1e-12 || (within(p, nq, q[0]) && within(q, np, p[0])) {
        return coplanar_cross(p, q, np, near);
    }
    let line = scale(line, 1. / l);
    let interval = |t: &[V3; 3], d: &[f64; 3]| -> Option<(f64, f64)> {
        let proj = t.map(|x| dot(line, x));
        let (mut lo, mut hi, mut any) = (f64::INFINITY, f64::NEG_INFINITY, false);
        for i in 0..3 {
            let j = (i + 1) % 3;
            if d[i] == 0. {
                lo = lo.min(proj[i]);
                hi = hi.max(proj[i]);
                any = true;
            }
            if d[i] * d[j] < 0. {
                let x = proj[i] + (proj[j] - proj[i]) * d[i] / (d[i] - d[j]);
                lo = lo.min(x);
                hi = hi.max(x);
                any = true;
            }
        }
        any.then_some((lo, hi))
    };
    match (interval(p, &dp), interval(q, &dq)) {
        (Some((a0, a1)), Some((b0, b1))) => a1.min(b1) - a0.max(b0) > near,
        _ => false,
    }
}

/// Coplanar triangles with no corner in common: whether they overlap with area.
fn coplanar_cross(p: &[V3; 3], q: &[V3; 3], n: V3, near: f64) -> bool {
    // Drop the axis the plane faces most.
    let k = (0..3)
        .max_by(|&a, &b| n[a].abs().total_cmp(&n[b].abs()))
        .unwrap_or(2);
    let (x, y) = ((k + 1) % 3, (k + 2) % 3);
    let flat = |t: &[V3; 3]| t.map(|v| [v[x], v[y]]);
    let (a, b) = (flat(p), flat(q));
    let orient = |o: [f64; 2], u: [f64; 2], v: [f64; 2]| {
        (u[0] - o[0]) * (v[1] - o[1]) - (u[1] - o[1]) * (v[0] - o[0])
    };
    // Sides by more than `near`: an orientation is an edge's length times
    // a distance from its line.
    let reach = |o: [f64; 2], u: [f64; 2]| near * (u[0] - o[0]).hypot(u[1] - o[1]);
    // Edges crossing properly.
    for i in 0..3 {
        let (a0, a1) = (a[i], a[(i + 1) % 3]);
        let ea = reach(a0, a1);
        for j in 0..3 {
            let (b0, b1) = (b[j], b[(j + 1) % 3]);
            let eb = reach(b0, b1);
            let (o1, o2) = (orient(a0, a1, b0), orient(a0, a1, b1));
            let (o3, o4) = (orient(b0, b1, a0), orient(b0, b1, a1));
            if ((o1 > ea && o2 < -ea) || (o1 < -ea && o2 > ea))
                && ((o3 > eb && o4 < -eb) || (o3 < -eb && o4 > eb))
            {
                return true;
            }
        }
    }
    // A corner strictly inside the other.
    let inside = |t: &[[f64; 2]; 3], v: [f64; 2]| {
        let s = orient(t[0], t[1], t[2]).signum();
        (0..3).all(|i| s * orient(t[i], t[(i + 1) % 3], v) > reach(t[i], t[(i + 1) % 3]))
    };
    a.iter().any(|&v| inside(&b, v)) || b.iter().any(|&v| inside(&a, v))
}

/// Writes a check's report for TypeScript (src/print-check.ts): `report`
/// takes FIELDS + 2 × PROBLEMS numbers, `samples` PROBLEMS × SAMPLES
/// triangles. `tolerance`: the one to check at, or 0 for the mesh's own.
/// Returns 0, or -1 for input it cannot read or a mesh too large.
///
/// # Safety
/// The pointers must hold the counts given.
#[no_mangle]
pub unsafe extern "C" fn nv_print_check(
    positions: *const f32,
    count: usize,
    index: *const u32,
    index_count: usize,
    sliver_degrees: f64,
    tolerance: f64,
    report: *mut f64,
    samples: *mut u32,
) -> i32 {
    if positions.is_null() || report.is_null() || samples.is_null() {
        return -1;
    }
    let positions = if count == 0 {
        &[][..]
    } else {
        std::slice::from_raw_parts(positions, count)
    };
    let index = (!index.is_null()).then(|| std::slice::from_raw_parts(index, index_count));
    let Some(result) = check_at(positions, index, sliver_degrees, Some(tolerance)) else {
        return -1;
    };
    let numbers = result.numbers();
    std::ptr::copy_nonoverlapping(numbers.as_ptr(), report, numbers.len());
    for (kind, list) in result.samples.iter().enumerate() {
        std::ptr::copy_nonoverlapping(list.as_ptr(), samples.add(kind * SAMPLES), list.len());
    }
    0
}

#[cfg(test)]
mod tests {
    use super::*;

    // A unit cube, outward, 12 triangles over 8 shared vertices.
    fn cube(offset: [f32; 3], size: f32) -> (Vec<f32>, Vec<u32>) {
        let mut p = Vec::new();
        for z in 0..2 {
            for y in 0..2 {
                for x in 0..2 {
                    p.extend([
                        offset[0] + x as f32 * size,
                        offset[1] + y as f32 * size,
                        offset[2] + z as f32 * size,
                    ]);
                }
            }
        }
        let quads = [
            [0, 2, 3, 1],
            [4, 5, 7, 6],
            [0, 1, 5, 4],
            [2, 6, 7, 3],
            [0, 4, 6, 2],
            [1, 3, 7, 5],
        ];
        let mut i = Vec::new();
        for q in quads {
            i.extend([q[0], q[1], q[2], q[0], q[2], q[3]]);
        }
        (p, i)
    }
    fn join(a: (Vec<f32>, Vec<u32>), b: (Vec<f32>, Vec<u32>)) -> (Vec<f32>, Vec<u32>) {
        let n = (a.0.len() / 3) as u32;
        let mut p = a.0;
        p.extend(b.0);
        let mut i = a.1;
        i.extend(b.1.iter().map(|v| v + n));
        (p, i)
    }
    fn report(mesh: &(Vec<f32>, Vec<u32>)) -> Report {
        check(&mesh.0, Some(&mesh.1), 1.).unwrap()
    }

    #[test]
    fn a_closed_outward_cube_passes() {
        let r = report(&cube([0.; 3], 1.));
        assert!(r.passes(), "{r:?}");
        assert_eq!((r.triangles, r.vertices, r.shells), (12, 8, 1));
        assert!((r.volume - 1.).abs() < 1e-9 && (r.area - 6.).abs() < 1e-9);
        assert!((r.min_angle - 45.).abs() < 1e-6);
    }

    #[test]
    fn unindexed_triangles_are_welded_by_position() {
        let (p, i) = cube([0.; 3], 1.);
        let corners: Vec<f32> = i
            .iter()
            .flat_map(|&v| p[v as usize * 3..v as usize * 3 + 3].to_vec())
            .collect();
        let r = check(&corners, None, 1.).unwrap();
        assert!(r.passes(), "{r:?}");
        assert_eq!(r.vertices, 8);
    }

    #[test]
    fn a_hole_is_its_boundary_edges() {
        let mut m = cube([0.; 3], 1.);
        m.1.truncate(m.1.len() - 3);
        let r = report(&m);
        assert!(!r.passes());
        assert_eq!(r.counts[BOUNDARY], 3);
        // The hole's three edges border three different triangles.
        assert_eq!(r.samples[BOUNDARY].len(), 3);
    }

    #[test]
    fn a_flipped_triangle_is_misoriented() {
        let mut m = cube([0.; 3], 1.);
        m.1.swap(1, 2);
        let r = report(&m);
        assert_eq!(r.counts[MISORIENTED], 3);
        assert!(r.samples[MISORIENTED].contains(&0));
    }

    #[test]
    fn an_inside_out_solid_is_inverted_and_a_cavity_is_not() {
        let mut m = cube([0.; 3], 1.);
        for t in m.1.as_chunks_mut::<3>().0 {
            t.swap(1, 2);
        }
        let r = report(&m);
        assert_eq!(r.counts[INVERTED], 1, "{r:?}");
        // A hollow cube: an outward outer shell and an inward inner one passes.
        let outer = cube([0.; 3], 3.);
        let mut inner = cube([1.; 3], 1.);
        for t in inner.1.as_chunks_mut::<3>().0 {
            t.swap(1, 2);
        }
        let hollow = join(outer.clone(), inner.clone());
        let r = report(&hollow);
        assert!(r.passes(), "{r:?}");
        assert_eq!(r.shells, 2);
        assert!((r.volume - 26.).abs() < 1e-6);
        // The cavity facing out is inverted.
        let r = report(&join(outer, cube([1.; 3], 1.)));
        assert_eq!(r.counts[INVERTED], 1);
    }

    #[test]
    fn overlapping_solids_cross_and_apart_ones_do_not() {
        let r = report(&join(cube([0.; 3], 1.), cube([0.5, 0.5, 0.5], 1.)));
        assert!(r.counts[INTERSECTING] > 0, "{r:?}");
        let r = report(&join(cube([0.; 3], 1.), cube([2., 0., 0.], 1.)));
        assert!(r.passes(), "{r:?}");
        assert_eq!(r.shells, 2);
    }

    #[test]
    fn a_bowtie_vertex_is_non_manifold() {
        // Two cubes sharing one corner vertex.
        let (mut p, mut i) = cube([0.; 3], 1.);
        let (q, j) = cube([1., 1., 1.], 1.);
        let n = (p.len() / 3) as u32;
        p.extend(q);
        // Weld the second cube's corner 0 onto the first cube's corner 7.
        i.extend(j.iter().map(|&v| if v == 0 { 7 } else { v + n }));
        let r = check(&p, Some(&i), 1.).unwrap();
        assert_eq!(r.counts[NON_MANIFOLD_VERTEX], 1, "{r:?}");
        assert_eq!(
            r.counts[INTERSECTING], 0,
            "touching at a corner only: {r:?}"
        );
    }

    #[test]
    fn a_third_triangle_on_an_edge_is_non_manifold() {
        let mut m = cube([0.; 3], 1.);
        let n = (m.0.len() / 3) as u32;
        m.0.extend([0.5, -1., 0.5]);
        m.1.extend([0, 1, n]);
        let r = report(&m);
        assert!(r.counts[NON_MANIFOLD_EDGE] >= 1, "{r:?}");
    }

    #[test]
    fn degenerate_sliver_and_duplicate_triangles() {
        let mut m = cube([0.; 3], 1.);
        m.1.extend([0, 2, 3]); // a repeat
        let r = report(&m);
        assert!(r.counts[DUPLICATE] >= 1, "{r:?}");
        // A repeated corner, and a triangle with no area.
        let p = vec![0., 0., 0., 1., 0., 0., 2., 0., 0., 0., 1., 0.];
        let r = check(&p, Some(&[0, 0, 3, 0, 1, 2]), 1.).unwrap();
        assert_eq!(r.counts[DEGENERATE], 2, "{r:?}");
        // A sliver: an angle of about half a degree.
        let p = vec![0., 0., 0., 1., 0., 0., 0.5, 0.004, 0.];
        let r = check(&p, Some(&[0, 1, 2]), 1.).unwrap();
        assert_eq!(r.counts[SLIVER], 1, "{r:?}");
        assert!(r.min_angle < 1.);
        assert_eq!(check(&p, Some(&[0, 1, 2]), 0.25).unwrap().counts[SLIVER], 0);
    }

    #[test]
    fn non_finite_and_out_of_range_corners_are_reported() {
        let mut m = cube([0.; 3], 1.);
        m.0[0] = f32::NAN;
        let r = report(&m);
        assert_eq!(r.counts[NON_FINITE], 1);
        assert!(!r.passes());
        let mut m = cube([0.; 3], 1.);
        m.1[0] = 99;
        assert!(report(&m).counts[NON_FINITE] >= 1);
    }

    #[test]
    fn triangle_pairs_that_share_a_corner_cross_only_beyond_it() {
        let o = [0.; 3];
        // A fan around a corner: no crossing.
        let p = [o, [1., 0., 0.], [0., 1., 0.]];
        let q = [o, [0., 1., 0.], [-1., 0., 0.]];
        assert!(!intersects([0, 1, 2], p, [0, 2, 3], q, 1e-12));
        // A triangle pierced by another hinged at the shared corner.
        let q = [o, [0.3, 0.3, -1.], [0.3, 0.3, 1.]];
        assert!(intersects([0, 1, 2], p, [0, 4, 5], q, 1e-12));
        // Coplanar, overlapping wedges.
        let q = [o, [1., 0.5, 0.], [0.5, 1., 0.]];
        assert!(intersects([0, 1, 2], p, [0, 6, 7], q, 1e-12));
        // Folded over a shared edge.
        let p = [o, [1., 0., 0.], [0., 1., 0.]];
        let q = [o, [1., 0., 0.], [0.5, 0.5, 0.]];
        assert!(intersects([0, 1, 2], p, [0, 1, 8], q, 1e-12));
        let q = [o, [1., 0., 0.], [0.5, -0.5, 0.]];
        assert!(!intersects([0, 1, 2], p, [0, 1, 9], q, 1e-12));
    }
}
