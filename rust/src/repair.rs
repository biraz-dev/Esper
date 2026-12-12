//! Explicit mesh repair and precision-seam stitching: ports of
//! src/mesh-repair.ts and src/mesh-seams.ts that reproduce their output bit
//! for bit. Insertion-ordered maps stand in for JavaScript `Map`, and spatial
//! bins are keyed by the bits of their floor values with -0 folded into 0, as
//! JavaScript's string keys do.

#![allow(clippy::needless_range_loop, clippy::manual_range_contains)]

use crate::fasthash::{FastMap, FastSet};
use crate::jsmath::{hypot, max, min, pow};

const MAX_CAP_CHECKS: f64 = 8_000_000.;
const CAP_BUDGET_REASON: &str = "triangulation work budget exceeded.";

fn bits(value: f64) -> u64 {
    if value == 0. {
        0
    } else {
        value.to_bits()
    }
}
fn bin(x: f64, y: f64, z: f64) -> [u64; 3] {
    [bits(x), bits(y), bits(z)]
}
fn sorted(v: [u32; 3]) -> [u32; 3] {
    let mut v = v;
    v.sort_unstable();
    v
}
fn squared_distance(points: &[f64], a: usize, b: usize) -> f64 {
    let (x, y, z) = (
        points[a * 3] - points[b * 3],
        points[a * 3 + 1] - points[b * 3 + 1],
        points[a * 3 + 2] - points[b * 3 + 2],
    );
    x * x + y * y + z * z
}
fn point(points: &[f64], v: u32) -> [f64; 3] {
    let i = v as usize * 3;
    [points[i], points[i + 1], points[i + 2]]
}

#[derive(Clone, Copy)]
struct Bounds {
    min: [f64; 3],
    max: [f64; 3],
}
impl Bounds {
    fn empty() -> Self {
        Bounds {
            min: [f64::INFINITY; 3],
            max: [f64::NEG_INFINITY; 3],
        }
    }
    fn include(&mut self, p: [f64; 3]) {
        for axis in 0..3 {
            self.min[axis] = min(self.min[axis], p[axis]);
            self.max[axis] = max(self.max[axis], p[axis]);
        }
    }
    fn diagonal(&self) -> f64 {
        hypot(&[
            self.max[0] - self.min[0],
            self.max[1] - self.min[1],
            self.max[2] - self.min[2],
        ])
    }
}

pub struct Seams {
    pub mapping: Option<Vec<i32>>,
    pub welded: u32,
    pub warning: Option<String>,
}

/// A second, boundary-only weld for Float32 cracks (`stitchBoundarySeams`).
/// Nothing is proposed unless the whole mapping preserves every face and edge.
pub fn stitch_boundary_seams(
    points: &[f64],
    faces: &[[u32; 3]],
    boundary: &[[u32; 2]],
    tolerance: f64,
    max_checks: f64,
) -> Seams {
    let unchanged = |reason: Option<&str>| Seams {
        mapping: None,
        welded: 0,
        warning: reason.map(|reason| format!("Precision seams skipped: {reason}")),
    };
    if boundary.is_empty() {
        return unchanged(None);
    }
    if boundary.len() > 100_000 {
        return unchanged(Some("boundary work budget exceeded."));
    }
    let squared = tolerance * tolerance;
    let cell = |v: u32| {
        let p = point(points, v);
        [
            (p[0] / tolerance).floor(),
            (p[1] / tolerance).floor(),
            (p[2] / tolerance).floor(),
        ]
    };
    let mut bins: FastMap<[u64; 3], Vec<usize>> = FastMap::default();
    for (i, edge) in boundary.iter().enumerate() {
        let c = cell(edge[1]);
        bins.entry(bin(c[0], c[1], c[2])).or_default().push(i);
    }
    let mut matched = vec![-1i64; boundary.len()];
    let mut remaining = max_checks;
    let distance = |a: u32, b: u32| squared_distance(points, a as usize, b as usize);
    for i in 0..boundary.len() {
        let [a, b] = boundary[i];
        let [x, y, z] = cell(a);
        for dx in -1..=1 {
            for dy in -1..=1 {
                for dz in -1..=1 {
                    let Some(list) = bins.get(&bin(x + dx as f64, y + dy as f64, z + dz as f64))
                    else {
                        continue;
                    };
                    for &j in list {
                        remaining -= 1.;
                        if remaining < 0. {
                            return unchanged(Some("matching work budget exceeded."));
                        }
                        if j == i {
                            continue;
                        }
                        let [c, d] = boundary[j];
                        let (ad, bc) = (distance(a, d), distance(b, c));
                        let limit = min(squared, 0.0025 * min(distance(a, b), distance(c, d)));
                        if ad > limit || bc > limit {
                            continue;
                        }
                        if matched[i] != -1 {
                            return unchanged(Some("boundary matching is ambiguous."));
                        }
                        matched[i] = j as i64;
                    }
                }
            }
        }
    }
    if !matched.iter().any(|&other| other >= 0) {
        return unchanged(None);
    }
    let count = points.len() / 3;
    let mut mapping: Vec<i32> = (0..count as i32).collect();
    fn root(mapping: &mut [i32], mut v: usize) -> usize {
        while mapping[v] as usize != v {
            mapping[v] = mapping[mapping[v] as usize];
            v = mapping[v] as usize;
        }
        v
    }
    let mut welded = 0;
    let mut join = |mapping: &mut [i32], a: u32, b: u32| {
        let (a, b) = (root(mapping, a as usize), root(mapping, b as usize));
        if a != b {
            mapping[a.max(b)] = a.min(b) as i32;
            welded += 1;
        }
    };
    for i in 0..matched.len() {
        let j = matched[i];
        if j <= i as i64 || matched[j as usize] != i as i64 {
            continue;
        }
        let j = j as usize;
        join(&mut mapping, boundary[i][0], boundary[j][1]);
        join(&mut mapping, boundary[i][1], boundary[j][0]);
    }
    if welded == 0 {
        return unchanged(None);
    }
    for v in 0..count {
        mapping[v] = root(&mut mapping, v) as i32;
    }

    // Validate the whole proposal before modifying a face.
    let mut edges: FastMap<u64, i8> = FastMap::default();
    let mut triangles: FastSet<[u32; 3]> = FastSet::default();
    let normal = |ids: [u32; 3]| {
        let (a, b, c) = (
            ids[0] as usize * 3,
            ids[1] as usize * 3,
            ids[2] as usize * 3,
        );
        let (ux, uy, uz) = (
            points[b] - points[a],
            points[b + 1] - points[a + 1],
            points[b + 2] - points[a + 2],
        );
        let (vx, vy, vz) = (
            points[c] - points[a],
            points[c + 1] - points[a + 1],
            points[c + 2] - points[a + 2],
        );
        [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx]
    };
    for face in faces {
        remaining -= 1.;
        if remaining < 0. {
            return unchanged(Some("validation work budget exceeded."));
        }
        let v = face.map(|id| mapping[id as usize] as u32);
        if v[0] == v[1] || v[1] == v[2] || v[2] == v[0] {
            return unchanged(Some("joining would collapse a triangle."));
        }
        for i in 0..3 {
            let (a, b) = (face[i], face[(i + 1) % 3]);
            let local = 0.0025 * distance(a, b);
            if distance(a, mapping[a as usize] as u32) > min(squared, local)
                || distance(b, mapping[b as usize] as u32) > min(squared, local)
            {
                return unchanged(Some("joining would alter a small existing feature."));
            }
        }
        let (before, after) = (normal(*face), normal(v));
        if before[0] * after[0] + before[1] * after[1] + before[2] * after[2] <= 0. {
            return unchanged(Some("joining would flatten or reverse a triangle."));
        }
        if !triangles.insert(sorted(v)) {
            return unchanged(Some("joining would duplicate a triangle."));
        }
        for i in 0..3 {
            let (a, b) = (v[i], v[(i + 1) % 3]);
            let edge = a.min(b) as u64 * count as u64 + a.max(b) as u64;
            let sign = if a < b { 1 } else { -1 };
            let previous = edges.get(&edge).copied();
            if previous == Some(0) || previous == Some(sign) {
                return unchanged(Some(
                    "joining would create conflicting or nonmanifold edges.",
                ));
            }
            edges.insert(edge, if previous.is_none() { sign } else { 0 });
        }
    }
    Seams {
        mapping: Some(mapping),
        welded,
        warning: None,
    }
}

/// `stitchTriangleSeams` after its cheap early returns, which stay in
/// TypeScript: the stitched positions, or `Err(reason)` / `Ok(None)` when the
/// source is returned unchanged.
pub fn stitch_triangle_seams(
    positions: &[f32],
    index: Option<&[u32]>,
) -> Result<Option<(Vec<f32>, u32)>, Option<String>> {
    let corners = index.map_or(positions.len() / 3, <[u32]>::len);
    let vertices = positions.len() / 3;
    let mut points: Vec<f64> = Vec::new();
    let mut faces: Vec<[u32; 3]> = Vec::with_capacity(corners / 3);
    let mut ids: FastMap<[u64; 3], u32> = FastMap::default();
    let mut source = vec![-1i32; vertices];
    let (mut low, mut high, mut maximum) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3], 0f64);
    for i in (0..corners).step_by(3) {
        let mut face = [0u32; 3];
        for (j, slot) in face.iter_mut().enumerate() {
            let v = index.map_or(i + j, |index| index[i + j] as usize);
            if v >= vertices {
                return Err(Some("index lies outside the position buffer.".into()));
            }
            if source[v] < 0 {
                let p = [
                    positions[v * 3] as f64,
                    positions[v * 3 + 1] as f64,
                    positions[v * 3 + 2] as f64,
                ];
                if !p.iter().all(|n| n.is_finite()) {
                    return Err(Some("finite coordinates required.".into()));
                }
                let id = *ids.entry(bin(p[0], p[1], p[2])).or_insert_with(|| {
                    let id = (points.len() / 3) as u32;
                    points.extend_from_slice(&p);
                    for axis in 0..3 {
                        low[axis] = min(low[axis], p[axis]);
                        high[axis] = max(high[axis], p[axis]);
                        maximum = max(maximum, p[axis].abs());
                    }
                    id
                });
                source[v] = id as i32;
            }
            *slot = source[v] as u32;
        }
        faces.push(face);
    }
    let mut order: Vec<(u32, u32, u32)> = Vec::new();
    let mut lookup: FastMap<u64, usize> = FastMap::default();
    for face in &faces {
        for i in 0..3 {
            let (a, b) = (face[i], face[(i + 1) % 3]);
            let key = ((a.min(b) as u64) << 32) | a.max(b) as u64;
            let slot = *lookup.entry(key).or_insert_with(|| {
                order.push((a, b, 0));
                order.len() - 1
            });
            order[slot].2 += 1;
        }
    }
    let ulp = pow(
        2.,
        (crate::stl::floor_log2(if maximum == 0. { 1. } else { maximum }) - 22) as f64,
    );
    let tolerance = max(
        max(pow(2., -149.), ulp),
        hypot(&[high[0] - low[0], high[1] - low[1], high[2] - low[2]]) * 1e-7,
    );
    let boundary: Vec<[u32; 2]> = order
        .iter()
        .filter(|edge| edge.2 == 1)
        .map(|edge| [edge.0, edge.1])
        .collect();
    let seams = stitch_boundary_seams(&points, &faces, &boundary, tolerance, 8_000_000.);
    let Some(mapping) = seams.mapping else {
        return Err(seams.warning.map(|warning| {
            warning
                .trim_start_matches("Precision seams skipped: ")
                .to_string()
        }));
    };
    let mut output = positions.to_vec();
    for v in 0..vertices {
        if source[v] >= 0 {
            let id = mapping[source[v] as usize] as usize;
            for axis in 0..3 {
                output[v * 3 + axis] = points[id * 3 + axis] as f32;
            }
        }
    }
    Ok(Some((output, seams.welded)))
}

#[derive(Clone, Copy)]
struct Face {
    v: [u32; 3],
    original: bool,
    flipped: bool,
}
fn flip(face: &mut Face) {
    face.v.swap(1, 2);
    face.flipped = !face.flipped;
}

struct Edge {
    a: u32,
    b: u32,
    faces: Vec<u32>,
    directions: Vec<i8>,
}

/// Undirected edges in first-use order, as the JavaScript `Map` iterates.
fn topology(faces: &[Face]) -> Vec<Edge> {
    let mut edges: Vec<Edge> = Vec::new();
    let mut lookup: FastMap<u64, usize> =
        FastMap::with_capacity_and_hasher(faces.len() * 3 / 2, Default::default());
    for (i, face) in faces.iter().enumerate() {
        for j in 0..3 {
            let (a, b) = (face.v[j], face.v[(j + 1) % 3]);
            let key = ((a.min(b) as u64) << 32) | a.max(b) as u64;
            let slot = *lookup.entry(key).or_insert_with(|| {
                edges.push(Edge {
                    a: a.min(b),
                    b: a.max(b),
                    faces: Vec::new(),
                    directions: Vec::new(),
                });
                edges.len() - 1
            });
            edges[slot].faces.push(i as u32);
            edges[slot].directions.push(if a < b { 1 } else { -1 });
        }
    }
    edges
}

struct Component {
    faces: Vec<u32>,
    /// `component.vertices[0]`, the containment sample.
    first: u32,
    bounds: Bounds,
    closed: bool,
    volume: f64,
}

fn orient(faces: &mut [Face], edges: &[Edge], points: &[f64]) -> Vec<Component> {
    let mut adjacent: Vec<Vec<(u32, bool)>> = vec![Vec::new(); faces.len()];
    for edge in edges {
        if edge.faces.len() == 2 {
            let (a, b) = (edge.faces[0], edge.faces[1]);
            let opposite = edge.directions[0] == edge.directions[1];
            adjacent[a as usize].push((b, opposite));
            adjacent[b as usize].push((a, opposite));
        }
    }
    let mut parity = vec![-1i8; faces.len()];
    let mut components = Vec::new();
    for root in 0..faces.len() {
        if parity[root] != -1 {
            continue;
        }
        let mut queue = vec![root as u32];
        parity[root] = 0;
        // Repeated vertices leave the bounds unchanged, so no vertex set is needed.
        let mut bounds = Bounds::empty();
        let mut i = 0;
        while i < queue.len() {
            let f = queue[i] as usize;
            for &v in &faces[f].v {
                bounds.include(point(points, v));
            }
            for &(other, opposite) in &adjacent[f] {
                if parity[other as usize] == -1 {
                    parity[other as usize] = parity[f] ^ opposite as i8;
                    queue.push(other);
                }
            }
            i += 1;
        }
        components.push(Component {
            faces: queue,
            first: faces[root].v[0],
            bounds,
            closed: true,
            volume: 0.,
        });
    }
    for (face, &parity) in faces.iter_mut().zip(&parity) {
        if parity != 0 {
            flip(face);
        }
    }
    components
}

fn signed_volume(component: &Component, faces: &[Face], points: &[f64]) -> f64 {
    let o = point(points, faces[component.faces[0] as usize].v[0]);
    let mut sum = 0.;
    for &f in &component.faces {
        let [a, b, c] = faces[f as usize].v.map(|v| {
            let p = point(points, v);
            [p[0] - o[0], p[1] - o[1], p[2] - o[2]]
        });
        sum += a[0] * (b[1] * c[2] - b[2] * c[1])
            + a[1] * (b[2] * c[0] - b[0] * c[2])
            + a[2] * (b[0] * c[1] - b[1] * c[0]);
    }
    sum / 6.
}

/// A containment probe determines shell depth (even/odd ray crossings).
fn contains(
    sample: [f64; 3],
    component: &Component,
    faces: &[Face],
    points: &[f64],
    tolerance: f64,
) -> bool {
    let d = [1., 0.3713906763541037, 0.529128784747792];
    let mut hits: Vec<f64> = Vec::new();
    for &f in &component.faces {
        let [a, b, c] = faces[f as usize].v.map(|v| point(points, v));
        let e = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        let g = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
        let p = [
            d[1] * g[2] - d[2] * g[1],
            d[2] * g[0] - d[0] * g[2],
            d[0] * g[1] - d[1] * g[0],
        ];
        let determinant = e[0] * p[0] + e[1] * p[1] + e[2] * p[2];
        if determinant.abs() < hypot(&e) * hypot(&g) * 1e-12 {
            continue;
        }
        let t = [sample[0] - a[0], sample[1] - a[1], sample[2] - a[2]];
        let inv = 1. / determinant;
        let u = (t[0] * p[0] + t[1] * p[1] + t[2] * p[2]) * inv;
        if u < -1e-10 || u > 1. + 1e-10 {
            continue;
        }
        let q = [
            t[1] * e[2] - t[2] * e[1],
            t[2] * e[0] - t[0] * e[2],
            t[0] * e[1] - t[1] * e[0],
        ];
        let v = (d[0] * q[0] + d[1] * q[1] + d[2] * q[2]) * inv;
        if v < -1e-10 || u + v > 1. + 1e-10 {
            continue;
        }
        let distance = (g[0] * q[0] + g[1] * q[1] + g[2] * q[2]) * inv;
        if distance > tolerance {
            hits.push(distance);
        }
    }
    hits.sort_by(f64::total_cmp);
    let (mut crossings, mut previous) = (0, f64::NEG_INFINITY);
    for hit in hits {
        if hit - previous > max(tolerance * 4., hit.abs() * 1e-10) {
            crossings += 1;
            previous = hit;
        }
    }
    crossings % 2 == 1
}

type Cap = Result<(Vec<[u32; 3]>, bool), &'static str>;

fn cap(lp: &[u32], points: &[f64], tolerance: f64, work: &mut f64) -> Cap {
    if *work <= 0. {
        return Err(CAP_BUDGET_REASON);
    }
    let p: Vec<[f64; 3]> = lp.iter().map(|&v| point(points, v)).collect();
    let (mut center, mut n) = ([0f64; 3], [0f64; 3]);
    let mut bounds = Bounds::empty();
    let len = p.len() as f64;
    for i in 0..p.len() {
        let (a, b) = (p[i], p[(i + 1) % p.len()]);
        bounds.include(a);
        for axis in 0..3 {
            center[axis] += a[axis] / len;
        }
        n[0] += (a[1] - b[1]) * (a[2] + b[2]);
        n[1] += (a[2] - b[2]) * (a[0] + b[0]);
        n[2] += (a[0] - b[0]) * (a[1] + b[1]);
    }
    let length = hypot(&n);
    if length == 0. || length.is_nan() {
        return Err("boundary has no stable cap plane.");
    }
    for value in &mut n {
        *value /= length;
    }
    let deviation = p.iter().fold(f64::NEG_INFINITY, |largest, a| {
        let mut sum = 0.;
        for axis in 0..3 {
            sum += (a[axis] - center[axis]) * n[axis];
        }
        max(largest, sum.abs())
    });
    if deviation > max(tolerance * 8., bounds.diagonal() * 0.05) {
        return Err("boundary is too nonplanar to cap safely.");
    }
    let near_planar = deviation > max(tolerance * 8., bounds.diagonal() * 0.001);
    let drop = if n[0].abs() > n[1].abs() {
        if n[0].abs() > n[2].abs() {
            0
        } else {
            2
        }
    } else if n[1].abs() > n[2].abs() {
        1
    } else {
        2
    };
    let flat: Vec<[f64; 2]> = p
        .iter()
        .map(|a| match drop {
            0 => [a[1], a[2]],
            1 => [a[0], a[2]],
            _ => [a[0], a[1]],
        })
        .collect();
    let cross = |a: [f64; 2], b: [f64; 2], c: [f64; 2]| {
        (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
    };
    let mut area = 0.;
    for i in 0..flat.len() {
        let (a, b) = (flat[i], flat[(i + 1) % flat.len()]);
        area += a[0] * b[1] - a[1] * b[0];
    }
    if area == 0. || area.is_nan() {
        return Err("projected boundary has zero area.");
    }
    let sign = area.signum();
    let eps = area.abs() * 1e-12;
    // Reject a self-crossing boundary; an automatic cap must not invent its intent.
    let on = |p: [f64; 2], q: [f64; 2], r: [f64; 2]| {
        cross(p, q, r).abs() <= eps
            && r[0] >= min(p[0], q[0]) - tolerance
            && r[0] <= max(p[0], q[0]) + tolerance
            && r[1] >= min(p[1], q[1]) - tolerance
            && r[1] <= max(p[1], q[1]) + tolerance
    };
    for i in 0..flat.len() {
        for j in i + 2..flat.len() {
            if i == 0 && j == flat.len() - 1 {
                continue;
            }
            *work -= 1.;
            if *work < 0. {
                return Err(CAP_BUDGET_REASON);
            }
            let (a, b, c, d) = (
                flat[i],
                flat[(i + 1) % flat.len()],
                flat[j],
                flat[(j + 1) % flat.len()],
            );
            if (cross(a, b, c) * cross(a, b, d) < -eps * eps
                && cross(c, d, a) * cross(c, d, b) < -eps * eps)
                || on(a, b, c)
                || on(a, b, d)
                || on(c, d, a)
                || on(c, d, b)
            {
                return Err("projected boundary crosses or touches itself.");
            }
        }
    }
    let mut remaining: Vec<usize> = (0..lp.len()).collect();
    let mut result = Vec::new();
    while remaining.len() > 3 {
        let mut clipped = false;
        for i in 0..remaining.len() {
            let count = remaining.len();
            let (a, b, c) = (
                remaining[(i + count - 1) % count],
                remaining[i],
                remaining[(i + 1) % count],
            );
            *work -= 1.;
            if *work < 0. {
                return Err(CAP_BUDGET_REASON);
            }
            if cross(flat[a], flat[b], flat[c]) * sign <= eps {
                continue;
            }
            let mut occupied = false;
            for &v in &remaining {
                if v == a || v == b || v == c {
                    continue;
                }
                *work -= 1.;
                if *work < 0. {
                    return Err(CAP_BUDGET_REASON);
                }
                if cross(flat[a], flat[b], flat[v]) * sign >= -eps
                    && cross(flat[b], flat[c], flat[v]) * sign >= -eps
                    && cross(flat[c], flat[a], flat[v]) * sign >= -eps
                {
                    occupied = true;
                    break;
                }
            }
            if occupied {
                continue;
            }
            result.push([lp[a], lp[b], lp[c]]);
            remaining.remove(i);
            clipped = true;
            break;
        }
        if !clipped {
            return Err("boundary cannot be triangulated safely.");
        }
    }
    if cross(flat[remaining[0]], flat[remaining[1]], flat[remaining[2]]) * sign <= eps {
        return Err("cap would contain a degenerate face.");
    }
    result.push([lp[remaining[0]], lp[remaining[1]], lp[remaining[2]]]);
    Ok((result, near_planar))
}

#[derive(Default)]
pub struct Report {
    pub input_triangles: f64,
    pub output_triangles: f64,
    pub welded_vertices: f64,
    pub removed_invalid: f64,
    pub removed_degenerate: f64,
    pub removed_duplicates: f64,
    pub flipped_faces: f64,
    pub filled_holes: f64,
    pub added_triangles: f64,
    pub boundary_edges: f64,
    pub non_manifold_edges: f64,
    pub inconsistent_edges: f64,
    pub unresolved_holes: f64,
    pub closed: bool,
    pub changed: bool,
    pub tolerance: f64,
    pub warnings: Vec<String>,
}
impl Report {
    /// The numeric fields in `MeshRepairReport` declaration order.
    pub fn numbers(&self) -> [f64; 16] {
        [
            self.input_triangles,
            self.output_triangles,
            self.welded_vertices,
            self.removed_invalid,
            self.removed_degenerate,
            self.removed_duplicates,
            self.flipped_faces,
            self.filled_holes,
            self.added_triangles,
            self.boundary_edges,
            self.non_manifold_edges,
            self.inconsistent_edges,
            self.unresolved_holes,
            self.closed as u8 as f64,
            self.changed as u8 as f64,
            self.tolerance,
        ]
    }
    fn warn(&mut self, warning: &str) {
        if !self.warnings.iter().any(|w| w == warning) {
            self.warnings.push(warning.to_string());
        }
    }
}

/// `repairMesh` after its input validation and first budget check, which stay
/// in TypeScript. `max_triangles`, `memory` (bytes) and `max_hole` are the
/// bounded limits it computed.
/// The repair's working memory a triangle at its peak, as `BYTES_PER_TRIANGLE`
/// in src/mesh-repair.ts checks before it starts (416 measured on a
/// 2,018,232-triangle scan): the openings' caps are held to the same budget.
const BYTES_PER_TRIANGLE: f64 = 512.;

pub fn repair(
    positions: &[f32],
    index: Option<&[u32]>,
    max_triangles: f64,
    memory: f64,
    max_hole: f64,
) -> Result<(Vec<f32>, Report), String> {
    let count = index.map_or(positions.len() / 3, <[u32]>::len);
    let mut report = Report {
        input_triangles: (count / 3) as f64,
        ..Report::default()
    };
    let fetch = |i: usize| -> Option<[f64; 3]> {
        let v = index.map_or(i, |index| index[i] as usize);
        // An index past the buffer reads `undefined` in JavaScript: not finite.
        let start = v.checked_mul(3)?;
        let p = positions.get(start..start + 3)?;
        let p = [p[0] as f64, p[1] as f64, p[2] as f64];
        p.iter().all(|n| n.is_finite()).then_some(p)
    };
    let mut bounds = Bounds::empty();
    let (mut maximum, mut minimum_edge) = (0f64, f64::INFINITY);
    for p in positions.as_chunks::<3>().0 {
        let p = [p[0] as f64, p[1] as f64, p[2] as f64];
        if (p[0] + p[1] + p[2]).is_finite() {
            bounds.include(p);
            maximum = max(max(max(maximum, p[0].abs()), p[1].abs()), p[2].abs());
        }
    }
    for i in (0..count).step_by(3) {
        let (Some(p0), Some(p1), Some(p2)) = (fetch(i), fetch(i + 1), fetch(i + 2)) else {
            continue;
        };
        let p = [p0, p1, p2];
        let a = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
        let b = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
        if hypot(&[
            a[1] * b[2] - a[2] * b[1],
            a[2] * b[0] - a[0] * b[2],
            a[0] * b[1] - a[1] * b[0],
        ]) == 0.
        {
            continue;
        }
        for j in 0..3 {
            let q = p[(j + 1) % 3];
            let length = hypot(&[p[j][0] - q[0], p[j][1] - q[1], p[j][2] - q[2]]);
            if length != 0. {
                minimum_edge = min(minimum_edge, length);
            }
        }
    }
    let size = bounds.diagonal();
    let ulp = pow(
        2.,
        (crate::stl::floor_log2(if maximum == 0. { 1. } else { maximum }) - 22) as f64,
    );
    let scaled = if size.is_finite() { size * 1e-7 } else { 0. };
    report.tolerance = max(pow(2., -149.), min(max(ulp, scaled), minimum_edge * 0.001));
    let tolerance = report.tolerance;
    let squared = tolerance * tolerance;

    let mut points: Vec<f64> = Vec::new();
    let mut bins: FastMap<[u64; 3], Vec<u32>> = FastMap::default();
    let mut faces: Vec<Face> = Vec::new();
    let mut seen: FastSet<[u32; 3]> = FastSet::default();
    let mut welded = 0f64;
    let mut weld = |points: &mut Vec<f64>, x: f64, y: f64, z: f64| -> u32 {
        let (gx, gy, gz) = (
            (x / tolerance).floor(),
            (y / tolerance).floor(),
            (z / tolerance).floor(),
        );
        let bucket = bin(gx, gy, gz);
        // STL repeats the same corners. Most lookups need no neighbor search.
        if let Some(list) = bins.get(&bucket) {
            for &id in list {
                let i = id as usize * 3;
                if points[i] == x && points[i + 1] == y && points[i + 2] == z {
                    return id;
                }
            }
        }
        let (mut closest, mut distance) = (-1i64, squared);
        for a in -1..=1 {
            for b in -1..=1 {
                for c in -1..=1 {
                    let Some(list) = bins.get(&bin(gx + a as f64, gy + b as f64, gz + c as f64))
                    else {
                        continue;
                    };
                    for &id in list {
                        let i = id as usize * 3;
                        let (dx, dy, dz) = (points[i] - x, points[i + 1] - y, points[i + 2] - z);
                        let d = dx * dx + dy * dy + dz * dz;
                        if d < distance || (d == distance && (closest < 0 || (id as i64) < closest))
                        {
                            closest = id as i64;
                            distance = d;
                        }
                    }
                }
            }
        }
        if closest >= 0 {
            if distance != 0. {
                welded += 1.;
            }
            return closest as u32;
        }
        let id = (points.len() / 3) as u32;
        points.extend_from_slice(&[x, y, z]);
        bins.entry(bucket).or_default().push(id);
        id
    };
    for i in (0..count).step_by(3) {
        let (Some(p0), Some(p1), Some(p2)) = (fetch(i), fetch(i + 1), fetch(i + 2)) else {
            report.removed_invalid += 1.;
            continue;
        };
        let v = [p0, p1, p2].map(|p| weld(&mut points, p[0], p[1], p[2]));
        let (a, b, c) = (v[1] as usize * 3, v[0] as usize * 3, v[2] as usize * 3);
        let ab = [
            points[a] - points[b],
            points[a + 1] - points[b + 1],
            points[a + 2] - points[b + 2],
        ];
        let ac = [
            points[c] - points[b],
            points[c + 1] - points[b + 1],
            points[c + 2] - points[b + 2],
        ];
        if v[0] == v[1]
            || v[1] == v[2]
            || v[0] == v[2]
            || hypot(&[
                ab[1] * ac[2] - ab[2] * ac[1],
                ab[2] * ac[0] - ab[0] * ac[2],
                ab[0] * ac[1] - ab[1] * ac[0],
            ]) == 0.
        {
            report.removed_degenerate += 1.;
            continue;
        }
        if !seen.insert(sorted(v)) {
            report.removed_duplicates += 1.;
            continue;
        }
        faces.push(Face {
            v,
            original: true,
            flipped: false,
        });
    }
    report.welded_vertices = welded;
    // Make neighboring faces agree before following their boundary directions.
    let mut edges = topology(&faces);
    orient(&mut faces, &edges, &points);
    drop(std::mem::take(&mut edges));
    edges = topology(&faces);
    // Stitch reversed open edges at Float32 precision before attempting caps.
    let seam_tolerance = max(max(ulp, scaled), pow(2., -149.));
    let directed: Vec<[u32; 2]> = edges
        .iter()
        .filter(|edge| edge.faces.len() == 1)
        .map(|edge| {
            if edge.directions[0] > 0 {
                [edge.a, edge.b]
            } else {
                [edge.b, edge.a]
            }
        })
        .collect();
    let corners: Vec<[u32; 3]> = faces.iter().map(|face| face.v).collect();
    let seams = stitch_boundary_seams(&points, &corners, &directed, seam_tolerance, 8_000_000.);
    if let Some(mapping) = &seams.mapping {
        for face in &mut faces {
            face.v = face.v.map(|v| mapping[v as usize] as u32);
        }
        report.welded_vertices += seams.welded as f64;
        report.tolerance = max(report.tolerance, seam_tolerance);
        // Caps use remapped vertex IDs when rejecting duplicate source faces.
        seen.clear();
        for face in &faces {
            seen.insert(sorted(face.v));
        }
        drop(std::mem::take(&mut edges));
        edges = topology(&faces);
    }
    if let Some(warning) = seams.warning {
        report.warnings.push(warning);
    }
    let vertex_count = points.len() / 3;
    let boundary_count = edges.iter().filter(|edge| edge.faces.len() == 1).count();
    let mut outgoing: Vec<Vec<u32>> = vec![Vec::new(); vertex_count];
    let mut starts: Vec<u32> = Vec::new();
    let mut incoming = vec![0u32; vertex_count];
    for edge in edges.iter().filter(|edge| edge.faces.len() == 1) {
        let (a, b) = if edge.directions[0] > 0 {
            (edge.a, edge.b)
        } else {
            (edge.b, edge.a)
        };
        if outgoing[a as usize].is_empty() {
            starts.push(a);
        }
        outgoing[a as usize].push(b);
        incoming[b as usize] += 1;
    }
    let mut used = vec![false; vertex_count];
    // Polygon checks are bounded across the whole repair, including concave loops.
    let mut work = MAX_CAP_CHECKS;
    let skipped = |report: &mut Report, reason: &str| {
        report.unresolved_holes += 1.;
        let warning = format!("Opening skipped: {reason}");
        if report.warnings.len() < 32 && !report.warnings.contains(&warning) {
            report.warnings.push(warning);
        }
    };
    let byte_length = (positions.len() + index.map_or(0, <[u32]>::len)) as f64 * 4.;
    for &start in &starts {
        if used[start as usize] {
            continue;
        }
        let mut lp: Vec<u32> = Vec::new();
        let (mut current, mut simple) = (start, true);
        loop {
            let c = current as usize;
            if used[c] || outgoing[c].len() != 1 || incoming[c] != 1 {
                simple = false;
                break;
            }
            used[c] = true;
            lp.push(current);
            current = outgoing[c][0];
            if !(current != start && lp.len() <= boundary_count) {
                break;
            }
        }
        if !simple {
            skipped(&mut report, "boundary branches or touches itself.");
            continue;
        }
        if lp.len() < 3 {
            skipped(&mut report, "boundary has fewer than three corners.");
            continue;
        }
        if lp.len() as f64 > max_hole {
            skipped(
                &mut report,
                &format!("{} edges exceed the {}-edge cap limit.", lp.len(), max_hole),
            );
            continue;
        }
        lp.reverse();
        let (triangles, near_planar) = match cap(&lp, &points, tolerance, &mut work) {
            Ok(capped) => capped,
            Err(reason) => {
                skipped(&mut report, reason);
                continue;
            }
        };
        if triangles.iter().any(|v| seen.contains(&sorted(*v))) {
            skipped(&mut report, "cap would duplicate an existing face.");
            continue;
        }
        let total = (faces.len() + triangles.len()) as f64;
        if total > max_triangles || byte_length + total * BYTES_PER_TRIANGLE > memory {
            return Err("Repairing the openings exceeds the CPU memory or triangle budget. Use a smaller mesh.".into());
        }
        for v in &triangles {
            faces.push(Face {
                v: *v,
                original: false,
                flipped: false,
            });
            seen.insert(sorted(*v));
        }
        if near_planar {
            report.warn("Near-planar openings capped; inspect repaired shape.");
        }
        report.filled_holes += 1.;
        report.added_triangles += triangles.len() as f64;
    }
    // Recheck caps, then orient complete nested shells by even/odd depth.
    drop(std::mem::take(&mut edges));
    edges = topology(&faces);
    let mut components = orient(&mut faces, &edges, &points);
    drop(std::mem::take(&mut edges));
    edges = topology(&faces);
    let mut component_of = vec![0usize; faces.len()];
    for (i, component) in components.iter().enumerate() {
        for &f in &component.faces {
            component_of[f as usize] = i;
        }
    }
    for edge in &edges {
        if edge.faces.len() != 2 || edge.directions[0] == edge.directions[1] {
            for &f in &edge.faces {
                components[component_of[f as usize]].closed = false;
            }
        }
    }
    let closed: Vec<usize> = (0..components.len())
        .filter(|&i| components[i].closed)
        .collect();
    for &i in &closed {
        components[i].volume = signed_volume(&components[i], &faces, &points);
    }
    if closed.len() <= 128 {
        for &i in &closed {
            let mut depth = 0;
            let sample = point(&points, components[i].first);
            let own = components[i].bounds;
            for &j in &closed {
                let other = &components[j];
                if j == i
                    || (0..3).any(|axis| {
                        own.min[axis] < other.bounds.min[axis] + tolerance
                            || own.max[axis] > other.bounds.max[axis] - tolerance
                    })
                {
                    continue;
                }
                if contains(sample, other, &faces, &points, tolerance) {
                    depth += 1;
                }
            }
            let sign = if depth % 2 == 1 { -1. } else { 1. };
            if components[i].volume * sign < 0. {
                for &f in &components[i].faces {
                    flip(&mut faces[f as usize]);
                }
            }
        }
    } else {
        report
            .warnings
            .push("Many closed shells: relative shell orientation was preserved.".into());
    }
    drop(std::mem::take(&mut edges));
    edges = topology(&faces);
    for edge in &edges {
        if edge.faces.len() == 1 {
            report.boundary_edges += 1.;
        }
        if edge.faces.len() > 2 {
            report.non_manifold_edges += 1.;
        }
        if edge.faces.len() == 2 && edge.directions[0] == edge.directions[1] {
            report.inconsistent_edges += 1.;
        }
    }
    report.flipped_faces = faces
        .iter()
        .filter(|face| face.original && face.flipped)
        .count() as f64;
    report.output_triangles = faces.len() as f64;
    let reliable = |c: &Component| c.volume.abs() > pow(c.bounds.diagonal(), 3.) * 1e-12;
    report.closed = !faces.is_empty()
        && report.boundary_edges == 0.
        && report.non_manifold_edges == 0.
        && report.inconsistent_edges == 0.
        && closed.iter().all(|&i| reliable(&components[i]));
    report.changed = report.welded_vertices != 0.
        || report.removed_invalid != 0.
        || report.removed_degenerate != 0.
        || report.removed_duplicates != 0.
        || report.flipped_faces != 0.
        || report.added_triangles != 0.;
    if report.boundary_edges != 0. {
        report
            .warnings
            .push("Open or nonplanar boundaries remain; inspect them before conversion.".into());
    }
    if report.non_manifold_edges != 0. {
        report.warnings.push(
            "Nonmanifold edges remain; automatic repair could not determine the intended solid."
                .into(),
        );
    }
    if report.inconsistent_edges != 0. {
        report
            .warnings
            .push("Conflicting face orientation remains.".into());
    }
    if report.output_triangles == 0. {
        report
            .warnings
            .push("No nondegenerate surface remains.".into());
    }
    if closed.iter().any(|&i| !reliable(&components[i])) {
        report
            .warnings
            .push("A closed shell has no reliable enclosed volume.".into());
    }
    report
        .warnings
        .push("Self-intersections are not checked or repaired.".into());
    let mut output = Vec::with_capacity(faces.len() * 9);
    for face in &faces {
        for &v in &face.v {
            output.extend(point(&points, v).map(|n| n as f32));
        }
    }
    Ok((output, report))
}

/// Results waiting for `nv_repair_take`.
#[derive(Default)]
struct Stash {
    floats: Vec<f32>,
    ints: Vec<i32>,
    numbers: Vec<f64>,
    text: String,
}
thread_local! {
    static STASH: std::cell::RefCell<Stash> = std::cell::RefCell::new(Stash::default());
}
fn stash(value: Stash) {
    STASH.with(|stored| *stored.borrow_mut() = value);
}
fn fail(message: String) -> i32 {
    crate::volume::report_error(crate::volume::Error {
        code: 1,
        message: Box::leak(message.into_boxed_str()),
    });
    -1
}
unsafe fn optional<'a>(pointer: *const u32, count: usize) -> Option<&'a [u32]> {
    (!pointer.is_null()).then(|| std::slice::from_raw_parts(pointer, count))
}

/// Repair `count` floats of XYZ triangles (`index` may be null). `limits`
/// holds maxTriangles, memory bytes and maxHoleEdges. Returns 0, or -1 with a
/// message from `nv_error`; the positions, the report numbers and the
/// newline-joined warnings wait for `nv_repair_take`.
///
/// # Safety
/// The pointers must hold the stated counts; `limits` holds 3 doubles.
#[no_mangle]
pub unsafe extern "C" fn nv_repair(
    positions: *const f32,
    count: usize,
    index: *const u32,
    index_count: usize,
    limits: *const f64,
) -> i32 {
    let positions = std::slice::from_raw_parts(positions, count);
    let limits = std::slice::from_raw_parts(limits, 3);
    match repair(
        positions,
        optional(index, index_count),
        limits[0],
        limits[1],
        limits[2],
    ) {
        Ok((floats, report)) => {
            stash(Stash {
                floats,
                ints: Vec::new(),
                numbers: report.numbers().to_vec(),
                text: report.warnings.join("\n"),
            });
            0
        }
        Err(message) => fail(message),
    }
}

/// `stitchBoundarySeams`: `points` holds `point_floats` doubles, `faces`
/// `face_count` index triples and `boundary` `boundary_count` directed pairs.
/// Returns the welded vertex count with the mapping stashed, or 0 when
/// unchanged (a warning, if any, is stashed as text).
///
/// # Safety
/// The pointers must hold the stated counts.
#[no_mangle]
pub unsafe extern "C" fn nv_seams(
    points: *const f64,
    point_floats: usize,
    faces: *const u32,
    face_count: usize,
    boundary: *const u32,
    boundary_count: usize,
    tolerance: f64,
    max_checks: f64,
) -> i32 {
    let points = std::slice::from_raw_parts(points, point_floats);
    let faces: Vec<[u32; 3]> = std::slice::from_raw_parts(faces, face_count * 3)
        .as_chunks::<3>()
        .0
        .to_vec();
    let boundary: Vec<[u32; 2]> = std::slice::from_raw_parts(boundary, boundary_count * 2)
        .as_chunks::<2>()
        .0
        .to_vec();
    let seams = stitch_boundary_seams(points, &faces, &boundary, tolerance, max_checks);
    stash(Stash {
        ints: seams.mapping.unwrap_or_default(),
        text: seams.warning.unwrap_or_default(),
        ..Stash::default()
    });
    seams.welded as i32
}

/// `stitchTriangleSeams` after its early returns: the welded vertex count
/// with the stitched positions stashed, or 0 when the source stays as it is
/// (the reason, if any, is stashed as text).
///
/// # Safety
/// The pointers must hold the stated counts.
#[no_mangle]
pub unsafe extern "C" fn nv_triangle_seams(
    positions: *const f32,
    count: usize,
    index: *const u32,
    index_count: usize,
) -> i32 {
    let positions = std::slice::from_raw_parts(positions, count);
    match stitch_triangle_seams(positions, optional(index, index_count)) {
        Ok(Some((floats, welded))) => {
            stash(Stash {
                floats,
                ..Stash::default()
            });
            welded as i32
        }
        Ok(None) => 0,
        Err(reason) => {
            stash(Stash {
                text: reason.unwrap_or_default(),
                ..Stash::default()
            });
            0
        }
    }
}

/// Element counts of the stashed result: floats, ints, numbers, text bytes
/// (nothing written to a null `sizes`).
///
/// # Safety
/// `sizes` must hold 4 u32, or be null.
#[no_mangle]
pub unsafe extern "C" fn nv_repair_sizes(sizes: *mut u32) {
    if sizes.is_null() {
        return;
    }
    STASH.with(|stored| {
        let stored = stored.borrow();
        let values = [
            stored.floats.len(),
            stored.ints.len(),
            stored.numbers.len(),
            stored.text.len(),
        ];
        for (i, value) in values.into_iter().enumerate() {
            *sizes.add(i) = value as u32;
        }
    });
}

/// Copy the stashed result out and release it; with any output null, release
/// it uncopied.
///
/// # Safety
/// Each pointer must hold the count `nv_repair_sizes` reported, or be null.
#[no_mangle]
pub unsafe extern "C" fn nv_repair_take(
    floats: *mut f32,
    ints: *mut i32,
    numbers: *mut f64,
    text: *mut u8,
) {
    let stored = STASH.with(|stored| std::mem::take(&mut *stored.borrow_mut()));
    if floats.is_null() || ints.is_null() || numbers.is_null() || text.is_null() {
        return;
    }
    std::ptr::copy_nonoverlapping(stored.floats.as_ptr(), floats, stored.floats.len());
    std::ptr::copy_nonoverlapping(stored.ints.as_ptr(), ints, stored.ints.len());
    std::ptr::copy_nonoverlapping(stored.numbers.as_ptr(), numbers, stored.numbers.len());
    std::ptr::copy_nonoverlapping(stored.text.as_ptr(), text, stored.text.len());
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cube() -> Vec<f32> {
        let p = |x: f32, y: f32, z: f32| [x, y, z];
        let v = [
            p(0., 0., 0.),
            p(1., 0., 0.),
            p(1., 1., 0.),
            p(0., 1., 0.),
            p(0., 0., 1.),
            p(1., 0., 1.),
            p(1., 1., 1.),
            p(0., 1., 1.),
        ];
        let faces = [
            [0, 2, 1],
            [0, 3, 2],
            [4, 5, 6],
            [4, 6, 7],
            [0, 1, 5],
            [0, 5, 4],
            [1, 2, 6],
            [1, 6, 5],
            [2, 3, 7],
            [2, 7, 6],
            [3, 0, 4],
            [3, 4, 7],
        ];
        faces
            .iter()
            .flat_map(|f: &[usize; 3]| f.iter().flat_map(|&i| v[i]))
            .collect()
    }

    #[test]
    fn closed_cube_is_unchanged_and_an_opening_is_capped() {
        let (output, report) = repair(&cube(), None, 200_000., 128. * 1048576., 1024.).unwrap();
        assert_eq!(output, cube());
        assert!(report.closed && !report.changed);
        let open = &cube()[18..];
        let (output, report) = repair(open, None, 200_000., 128. * 1048576., 1024.).unwrap();
        assert_eq!(
            (output.len(), report.filled_holes, report.added_triangles),
            (108, 1., 2.)
        );
        assert!(report.closed && report.changed);
    }

    #[test]
    fn a_float32_crack_is_stitched() {
        let mut soup = cube();
        // Nudge the last copy of corner (0, 1, 1) by a Float32 step; its
        // earlier copies keep the canonical value.
        let y = soup.len() - 2;
        soup[y] = f32::from_bits(soup[y].to_bits() + 1);
        let (stitched, welded) = stitch_triangle_seams(&soup, None).unwrap().unwrap();
        assert_eq!(welded, 1);
        assert_eq!(stitched, cube());
    }
}
