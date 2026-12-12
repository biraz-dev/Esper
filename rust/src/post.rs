//! Mesh post-processing after sampling, ported from TypeScript with the same
//! results: conservative simplification, transforms back to object space,
//! and exact position + normal welding into indexed geometry.
use crate::fasthash::{FastMap, FastSet};
use crate::jsmath;

pub const MAX_DECIMATION_TRIANGLES: usize = 250_000;

// --------------------------------------------------------------------------
// Simplification

/// Conservative edge-collapse simplification of owner-tagged triangles (21
/// floats each: position, normal, owner per corner). Every collapse keeps an
/// existing endpoint, so no point drifts off the sampled surface; owner
/// seams, open borders and sharp creases stay fixed. The reduction is a
/// target: unsafe collapses are skipped. Returns None when nothing changes.
pub fn decimate(vertices: &[f32], reduction: f64) -> Option<Vec<f32>> {
    if !reduction.is_finite() || reduction <= 0. || !vertices.len().is_multiple_of(21) {
        return None;
    }
    let face_count = vertices.len() / 21;
    if !(8..=MAX_DECIMATION_TRIANGLES).contains(&face_count) {
        return None;
    }
    let reduction = jsmath::min(0.9, reduction);
    let target = jsmath::max(4., (face_count as f64 * (1. - reduction)).ceil()) as usize;
    // Exact Float32 positions identify vertices: two very close, disconnected
    // sheets must not be welded together.
    let mut ids: FastMap<[u32; 3], u32> = FastMap::default();
    let mut offsets: Vec<usize> = Vec::new();
    let mut indices = vec![0u32; face_count * 3];
    for i in (0..vertices.len()).step_by(7) {
        if !vertices[i..i + 7].iter().all(|v| v.is_finite()) {
            return None;
        }
        let key = [0, 1, 2].map(|a| {
            if vertices[i + a] == 0. {
                0
            } else {
                vertices[i + a].to_bits()
            }
        });
        let next = offsets.len() as u32;
        let id = *ids.entry(key).or_insert_with(|| {
            offsets.push(i);
            next
        });
        indices[i / 7] = id;
    }
    drop(ids);
    let count = offsets.len();
    let mut faces: Vec<Vec<u32>> = vec![Vec::new(); count];
    let mut active = vec![true; face_count];
    let mut locked = vec![false; count];
    let mut normals = vec![0f64; face_count * 3];
    let mut owner = vec![0f32; face_count];
    let point = |id: u32, axis: usize| vertices[offsets[id as usize] + axis] as f64;
    let normal = |a: u32, b: u32, c: u32| -> [f64; 3] {
        let (ux, uy, uz) = (
            point(b, 0) - point(a, 0),
            point(b, 1) - point(a, 1),
            point(b, 2) - point(a, 2),
        );
        let (vx, vy, vz) = (
            point(c, 0) - point(a, 0),
            point(c, 1) - point(a, 1),
            point(c, 2) - point(a, 2),
        );
        [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx]
    };
    let square = |n: &[f64]| n[0] * n[0] + n[1] * n[1] + n[2] * n[2];
    let edge_key = |a: u32, b: u32| a.min(b) as u64 * count as u64 + a.max(b) as u64;
    struct Edge {
        a: u32,
        b: u32,
        face: usize,
        count: u32,
    }
    let mut edges: FastMap<u64, Edge> = FastMap::default();
    for face in 0..face_count {
        let base = face * 3;
        let (a, b, c) = (indices[base], indices[base + 1], indices[base + 2]);
        owner[face] = vertices[face * 21 + 6];
        if owner[face] != vertices[face * 21 + 13]
            || owner[face] != vertices[face * 21 + 20]
            || a == b
            || b == c
            || a == c
        {
            return None;
        }
        normals[base..base + 3].copy_from_slice(&normal(a, b, c));
        // Grid-aligned tips can hold legitimate tiny facets: keep them fixed.
        if square(&normals[base..base + 3]) < 1e-30 {
            locked[a as usize] = true;
            locked[b as usize] = true;
            locked[c as usize] = true;
        }
        for v in [a, b, c] {
            faces[v as usize].push(face as u32);
        }
        for (u, v) in [(a, b), (b, c), (c, a)] {
            let key = edge_key(u, v);
            match edges.get_mut(&key) {
                None => {
                    edges.insert(
                        key,
                        Edge {
                            a: u,
                            b: v,
                            face,
                            count: 1,
                        },
                    );
                }
                Some(existing) => {
                    existing.count += 1;
                    let other = existing.face * 3;
                    let dot = normals[base] * normals[other]
                        + normals[base + 1] * normals[other + 1]
                        + normals[base + 2] * normals[other + 2];
                    let lengths =
                        square(&normals[base..base + 3]) * square(&normals[other..other + 3]);
                    if owner[face] != owner[existing.face]
                        || dot <= 0.
                        || dot * dot < 0.5625 * lengths
                    {
                        locked[u as usize] = true;
                        locked[v as usize] = true;
                    }
                }
            }
        }
    }
    for edge in edges.values() {
        if edge.count != 2 {
            locked[edge.a as usize] = true;
            locked[edge.b as usize] = true;
        }
    }
    drop(edges);

    let mut remaining = face_count;
    let mut attempts = 0usize;
    let contains = |indices: &[u32], face: u32, vertex: u32| {
        let f = face as usize * 3;
        indices[f] == vertex || indices[f + 1] == vertex || indices[f + 2] == vertex
    };
    let collapse = |remove: u32,
                    keep: u32,
                    indices: &mut Vec<u32>,
                    faces: &mut Vec<Vec<u32>>,
                    normals: &mut Vec<f64>,
                    active: &mut Vec<bool>,
                    remaining: &mut usize|
     -> bool {
        let (r, k) = (remove as usize, keep as usize);
        if locked[r] || faces[r].is_empty() || faces[k].is_empty() {
            return false;
        }
        let mut shared = Vec::new();
        let mut neighbors = FastSet::default();
        for &face in &faces[r] {
            if contains(indices, face, keep) {
                shared.push(face);
            }
            for i in 0..3 {
                neighbors.insert(indices[face as usize * 3 + i]);
            }
        }
        if shared.len() != 2 || *remaining <= 4 {
            return false;
        }
        neighbors.remove(&remove);
        neighbors.remove(&keep);
        let mut common = FastSet::default();
        for &face in &faces[k] {
            for i in 0..3 {
                let vertex = indices[face as usize * 3 + i];
                if neighbors.contains(&vertex) {
                    common.insert(vertex);
                }
            }
        }
        // The manifold link condition prevents pinched vertices and merged sheets.
        if common.len() != 2 {
            return false;
        }
        let mut affected: Vec<u32> = faces[r].clone();
        for &face in &faces[k] {
            if !affected.contains(&face) {
                affected.push(face);
            }
        }
        let mut triples = FastSet::default();
        let mut updates: Vec<(u32, [u32; 3], [f64; 3])> = Vec::new();
        for &face in &affected {
            if shared.contains(&face) {
                continue;
            }
            let base = face as usize * 3;
            let ids = [0, 1, 2].map(|i| {
                if indices[base + i] == remove {
                    keep
                } else {
                    indices[base + i]
                }
            });
            let mut sorted = ids;
            sorted.sort_unstable();
            // A tetrahedron must not collapse into two coincident faces.
            if !triples.insert(sorted) {
                return false;
            }
            if !faces[r].contains(&face) {
                continue;
            }
            let next = normal(ids[0], ids[1], ids[2]);
            let length = square(&next);
            let before = square(&normals[base..base + 3]);
            let dot =
                next[0] * normals[base] + next[1] * normals[base + 1] + next[2] * normals[base + 2];
            // Refuse flipped, almost collapsed or radically tilted triangles.
            if length < 1e-30
                || length < before * 0.0025
                || dot <= 0.
                || dot * dot < 0.1225 * length * before
            {
                return false;
            }
            updates.push((face, ids, next));
        }
        for &face in &shared {
            active[face as usize] = false;
            *remaining -= 1;
            for i in 0..3 {
                let vertex = indices[face as usize * 3 + i] as usize;
                faces[vertex].retain(|&f| f != face);
            }
        }
        for (face, ids, next) in updates {
            let base = face as usize * 3;
            indices[base..base + 3].copy_from_slice(&ids);
            normals[base..base + 3].copy_from_slice(&next);
            if !faces[k].contains(&face) {
                faces[k].push(face);
            }
        }
        faces[r].clear();
        true
    };
    // Bounded passes; candidates are rebuilt because earlier collapses may
    // have introduced useful shorter edges.
    let mut pass = 0;
    while pass < 3 && remaining > target && attempts < 160_000 {
        let mut candidates: Vec<(u32, u32, f64)> = Vec::new();
        let mut seen = FastSet::default();
        for face in 0..face_count {
            if !active[face] {
                continue;
            }
            let (a, b, c) = (
                indices[face * 3],
                indices[face * 3 + 1],
                indices[face * 3 + 2],
            );
            for (u, v) in [(a, b), (b, c), (c, a)] {
                if locked[u as usize] && locked[v as usize] {
                    continue;
                }
                if !seen.insert(edge_key(u, v)) {
                    continue;
                }
                let (p, q) = (offsets[u as usize], offsets[v as usize]);
                let f = |i: usize| vertices[i] as f64;
                let curvature = jsmath::max(
                    0.,
                    1. - (f(p + 3) * f(q + 3) + f(p + 4) * f(q + 4) + f(p + 5) * f(q + 5)),
                );
                let (dx, dy, dz) = (f(p) - f(q), f(p + 1) - f(q + 1), f(p + 2) - f(q + 2));
                let length = dx * dx + dy * dy + dz * dz;
                candidates.push((u, v, length * (1. + 20. * curvature)));
            }
        }
        // A stable sort, as Array.prototype.sort is.
        candidates.sort_by(|x, y| x.2.partial_cmp(&y.2).unwrap_or(std::cmp::Ordering::Equal));
        let before = remaining;
        for &(a, b, _) in &candidates {
            if remaining <= target {
                break;
            }
            let tried = attempts;
            attempts += 1;
            if tried >= 160_000 {
                break;
            }
            if !collapse(
                a,
                b,
                &mut indices,
                &mut faces,
                &mut normals,
                &mut active,
                &mut remaining,
            ) {
                collapse(
                    b,
                    a,
                    &mut indices,
                    &mut faces,
                    &mut normals,
                    &mut active,
                    &mut remaining,
                );
            }
        }
        if remaining == before {
            break;
        }
        pass += 1;
    }
    if remaining == face_count {
        return None;
    }
    let mut result = Vec::with_capacity(remaining * 21);
    for face in 0..face_count {
        if !active[face] {
            continue;
        }
        for i in 0..3 {
            let mut source = offsets[indices[face * 3 + i] as usize];
            let original = face * 21 + i * 7;
            // Keep a corner's own shading normal when its position stayed put.
            if (0..3).all(|axis| vertices[original + axis] == vertices[source + axis]) {
                source = original;
            }
            result.extend_from_slice(&vertices[source..source + 6]);
            result.push(owner[face]);
        }
    }
    Some(result)
}

// --------------------------------------------------------------------------
// Transforms and welding

/// Positions by an affine matrix (column-major, as THREE.Matrix4.elements),
/// normals by its normal matrix (column-major 3x3), renormalized.
pub fn transform(data: &mut [f32], e: &[f64; 16], m: &[f64; 9]) {
    for vertex in data.as_chunks_mut::<6>().0 {
        let (x, y, z) = (vertex[0] as f64, vertex[1] as f64, vertex[2] as f64);
        let w = 1. / (e[3] * x + e[7] * y + e[11] * z + e[15]);
        vertex[0] = ((e[0] * x + e[4] * y + e[8] * z + e[12]) * w) as f32;
        vertex[1] = ((e[1] * x + e[5] * y + e[9] * z + e[13]) * w) as f32;
        vertex[2] = ((e[2] * x + e[6] * y + e[10] * z + e[14]) * w) as f32;
        let (a, b, c) = (vertex[3] as f64, vertex[4] as f64, vertex[5] as f64);
        let nx = m[0] * a + m[3] * b + m[6] * c;
        let ny = m[1] * a + m[4] * b + m[7] * c;
        let nz = m[2] * a + m[5] * b + m[8] * c;
        let length = (nx * nx + ny * ny + nz * nz).sqrt();
        // `|| 1`: a zero or NaN length leaves the normal unscaled.
        let scale = 1.
            / if length == 0. || length.is_nan() {
                1.
            } else {
                length
            };
        vertex[3] = (nx * scale) as f32;
        vertex[4] = (ny * scale) as f32;
        vertex[5] = (nz * scale) as f32;
    }
}

/// Swap the first two corners of every triangle (6 floats per corner).
pub fn flip(data: &mut [f32]) {
    for triangle in data.as_chunks_mut::<18>().0 {
        let (first, rest) = triangle.split_at_mut(6);
        first.swap_with_slice(&mut rest[..6]);
    }
}

/// Vertex ids by key (fasthash.rs `Ids`): a slot per three corners
/// (doubled before it is half full), room for a key per five.
fn ids_for(corners: usize) -> crate::fasthash::Ids<6> {
    crate::fasthash::Ids::new(corners / 3, corners / 5 + 16)
}

/// A corner's welding key: its six words, 0 and -0 alike.
fn weld_key(corner: &[f32; 6]) -> [u32; 6] {
    // Written out: an array `map` here costs a call per word in WebAssembly.
    let bits = |a: usize| {
        if corner[a] == 0. {
            0
        } else {
            corner[a].to_bits()
        }
    };
    [bits(0), bits(1), bits(2), bits(3), bits(4), bits(5)]
}

/// Weld corners with identical position and normal (6 floats each). Returns
/// unique vertices in first-use order and an index per corner, or None when
/// every corner is already unique.
pub fn weld(corners: &[f32]) -> Option<(Vec<f32>, Vec<u32>)> {
    let count = corners.len() / 6;
    if count == 0 {
        return None;
    }
    // A closed mesh has about one vertex per six corners: room for a few more.
    let mut ids = ids_for(count);
    let mut unique: Vec<f32> = Vec::with_capacity((count / 5 + 16) * 6);
    let mut indices = Vec::with_capacity(count);
    for corner in corners.as_chunks::<6>().0 {
        let (id, first) = ids.id(weld_key(corner));
        if first {
            unique.extend_from_slice(corner);
        }
        indices.push(id);
    }
    if unique.len() == corners.len() {
        return None;
    }
    Some((unique, indices))
}

/// The weld of consecutive slices of corners from each slice's own weld
/// (its unique vertices and an index per corner, or no index when every
/// corner of it was unique): the same vertices in the same first-use order
/// and the same indices as welding them all at once, or None when every
/// corner is unique. Each slice's vertices are in its first-use order, so
/// taking them slice by slice meets every vertex first where all the corners
/// first use it. None when an index is out of range.
pub fn weld_join(slices: &[(&[f32], Option<&[u32]>)]) -> Option<Option<(Vec<f32>, Vec<u32>)>> {
    let corners: usize = slices
        .iter()
        .map(|(vertices, index)| index.map_or(vertices.len() / 6, |index| index.len()))
        .sum();
    let mut ids = ids_for(corners);
    let mut unique: Vec<f32> = Vec::with_capacity((corners / 5 + 16) * 6);
    let mut indices: Vec<u32> = Vec::with_capacity(corners);
    let mut global: Vec<u32> = Vec::new();
    for &(vertices, index) in slices {
        global.clear();
        for vertex in vertices.as_chunks::<6>().0 {
            let (id, first) = ids.id(weld_key(vertex));
            if first {
                unique.extend_from_slice(vertex);
            }
            global.push(id);
        }
        match index {
            Some(index) => {
                for &local in index {
                    indices.push(*global.get(local as usize)?);
                }
            }
            None => indices.extend_from_slice(&global),
        }
    }
    if unique.len() == corners * 6 {
        return Some(None);
    }
    Some(Some((unique, indices)))
}

#[cfg(test)]
mod tests {
    #[test]
    fn measure_gives_volume_area_and_bounds_in_placed_space() {
        // A unit cube, outward wound, indexed.
        let p: [f32; 24] = [
            0., 0., 0., 1., 0., 0., 1., 1., 0., 0., 1., 0., 0., 0., 1., 1., 0., 1., 1., 1., 1., 0.,
            1., 1.,
        ];
        let faces: [u32; 36] = [
            0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7,
            6, 3, 0, 4, 3, 4, 7,
        ];
        let identity = [
            1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1.,
        ];
        let r = super::measure(&p, 3, Some(&faces), &identity).unwrap();
        assert!(
            (r[0] - 1.).abs() < 1e-12 && (r[1] - 6.).abs() < 1e-12,
            "{r:?}"
        );
        // Scaled 2, 3, 4, mirrored in x and moved: volume 24, area 2(6+8+12), bounds placed.
        let m = [
            -2., 0., 0., 0., 0., 3., 0., 0., 0., 0., 4., 0., 10., 0., 0., 1.,
        ];
        let r = super::measure(&p, 3, Some(&faces), &m).unwrap();
        assert!(
            (r[0] - 24.).abs() < 1e-9 && (r[1] - 52.).abs() < 1e-9,
            "{r:?}"
        );
        assert_eq!(&r[2..], &[8., 0., 0., 10., 3., 4.]);
    }

    #[test]
    fn subdivision_keeps_the_surface_closed_and_in_place() {
        // A tetrahedron with one long edge.
        let p = [[0f32, 0., 0.], [3., 0., 0.], [0., 1., 0.], [0., 0., 1.]];
        let faces = [[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]];
        let xyz: Vec<f32> = faces
            .iter()
            .flat_map(|f| f.iter().flat_map(|&i| p[i]))
            .collect();
        let out = subdivide(&xyz, 0.2, 1_000_000).unwrap();
        let corners: Vec<[f32; 3]> = out.chunks(7).map(|c| [c[0], c[1], c[2]]).collect();
        let mut edges = std::collections::HashMap::new();
        let mut volume = 0f64;
        for t in corners.chunks(3) {
            for k in 0..3 {
                let (a, b) = (t[k], t[(k + 1) % 3]);
                let d: f32 = (0..3).map(|i| (a[i] - b[i]).powi(2)).sum::<f32>().sqrt();
                assert!(d <= 0.2 + 1e-6, "edge {d}");
                *edges
                    .entry((a.map(f32::to_bits), b.map(f32::to_bits)))
                    .or_insert(0) += 1;
            }
            let [a, b, c] = [t[0], t[1], t[2]].map(|v| v.map(|x| x as f64));
            volume += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0])
                + a[2] * (b[0] * c[1] - b[1] * c[0]))
                / 6.;
        }
        // Closed and consistently wound: every directed edge once, its reverse once.
        for (&(a, b), &n) in &edges {
            assert_eq!(n, 1);
            assert_eq!(edges.get(&(b, a)), Some(&1));
        }
        // The surface did not move: the enclosed volume is the tetrahedron's.
        assert!((volume - 0.5).abs() < 1e-6, "{volume}");
    }

    use super::*;

    #[test]
    fn welding_merges_exact_duplicates_only() {
        let corners = [
            0., 0., 0., 0., 0., 1., 1., 0., 0., 0., 0., 1., -0., 0., 0., 0., 0., 1., 0., 0., 0.,
            0., 1., 0.,
        ];
        let (unique, indices) = weld(&corners).unwrap();
        assert_eq!(indices, vec![0, 1, 0, 2]);
        assert_eq!(unique.len(), 18);
        assert!(weld(&corners[..12]).is_none());
    }

    #[test]
    fn joining_slices_welds_matches_welding_at_once() {
        // Corners from a pool of vertices, reused near and far, with -0
        // for 0 now and then; then the same with every corner unique.
        let mut seed = 11u64;
        let mut next = || {
            seed = seed
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            (seed >> 33) as usize
        };
        let pool: Vec<[f32; 6]> = (0..3_000)
            .map(|i| {
                let f = |k: usize| ((i * 7 + k * 13) % 101) as f32 * 0.25 - 12.;
                [f(0), f(1), f(2), 0., if i % 3 == 0 { 0. } else { 1. }, 0.]
            })
            .collect();
        let mut corners: Vec<f32> = Vec::new();
        for i in 0..30_000 {
            let near = (i / 6 + next() % 40) % pool.len();
            let pick = if next() % 10 == 0 {
                next() % pool.len()
            } else {
                near
            };
            let mut v = pool[pick];
            if next() % 7 == 0 {
                v[3] = -0.;
            }
            corners.extend_from_slice(&v);
        }
        let distinct: Vec<f32> = (0..9_000 * 6).map(|v| v as f32).collect();
        for data in [&corners[..], &distinct[..]] {
            let whole = weld(data);
            for cuts in [
                vec![],
                vec![6 * 9],
                vec![6 * 1000, 6 * 1001, 6 * 4000],
                vec![6 * 3, 6 * 2500, 6 * 7000],
            ] {
                let mut bounds = vec![0];
                bounds.extend(cuts.into_iter().filter(|&c| c < data.len()));
                bounds.push(data.len());
                let welds: Vec<(Vec<f32>, Option<Vec<u32>>)> = bounds
                    .windows(2)
                    .map(|w| match weld(&data[w[0]..w[1]]) {
                        Some((unique, indices)) => (unique, Some(indices)),
                        None => (data[w[0]..w[1]].to_vec(), None),
                    })
                    .collect();
                let parts: Vec<(&[f32], Option<&[u32]>)> =
                    welds.iter().map(|(v, i)| (&v[..], i.as_deref())).collect();
                let joined = weld_join(&parts).unwrap();
                match (&whole, &joined) {
                    (None, None) => {}
                    (Some((u, i)), Some((v, j))) => {
                        assert_eq!(i, j);
                        assert_eq!(
                            u.iter().map(|x| x.to_bits()).collect::<Vec<_>>(),
                            v.iter().map(|x| x.to_bits()).collect::<Vec<_>>()
                        );
                    }
                    _ => panic!("one welded, the other did not"),
                }
            }
        }
        // An index past its slice's vertices is refused.
        assert!(weld_join(&[(&[0.; 6][..], Some(&[0, 1, 0][..]))]).is_none());
    }

    #[test]
    fn flipping_swaps_the_first_two_corners() {
        let mut data: Vec<f32> = (0..18).map(|v| v as f32).collect();
        flip(&mut data);
        assert_eq!(&data[..6], &[6., 7., 8., 9., 10., 11.]);
        assert_eq!(&data[6..12], &[0., 1., 2., 3., 4., 5.]);
    }

    #[test]
    fn decimation_keeps_tiny_meshes_and_rejects_bad_input() {
        let triangle: Vec<f32> = [
            0., 0., 0., 0., 0., 1., 0., 1., 0., 0., 0., 0., 1., 0., 0., 1., 0., 0., 0., 1., 0.,
        ]
        .to_vec();
        assert!(decimate(&triangle.repeat(4), 0.5).is_none());
        assert!(decimate(&triangle.repeat(10), f64::NAN).is_none());
    }
}

/// Per-owner buffers ready for the viewport, with triangle counts before and
/// after simplification.
pub struct Finished {
    pub outputs: Vec<(Vec<f32>, Option<Vec<u32>>)>,
    pub sampled: usize,
    pub kept: usize,
}

/// Simplify, split by owner, return each owner's part to its object space
/// (inverse matrix and normal matrix, flipping winding for a mirrored one)
/// and optionally weld it into indexed geometry.
pub fn finish(
    triangles: Vec<f32>,
    reduction: f64,
    indexed: bool,
    owners: &[([f64; 16], [f64; 9], bool)],
) -> Finished {
    let sampled = triangles.len() / 21;
    let vertices = decimate(&triangles, reduction).unwrap_or(triangles);
    // Each owner's corners counted first, so its list is made once.
    let mut corners = vec![0usize; owners.len()];
    for corner in vertices.as_chunks::<7>().0 {
        if let Some(count) = corners.get_mut(corner[6] as usize) {
            *count += 1;
        }
    }
    let mut packed: Vec<Vec<f32>> = corners
        .iter()
        .map(|&count| Vec::with_capacity(count * 6))
        .collect();
    for corner in vertices.as_chunks::<7>().0 {
        if let Some(target) = packed.get_mut(corner[6] as usize) {
            target.extend_from_slice(&corner[..6]);
        }
    }
    let outputs = packed
        .into_iter()
        .zip(owners)
        .map(|(mut data, (inverse, normal, mirrored))| {
            transform(&mut data, inverse, normal);
            if *mirrored {
                flip(&mut data);
            }
            match if indexed { weld(&data) } else { None } {
                Some((unique, indices)) => (unique, Some(indices)),
                None => (data, None),
            }
        })
        .collect();
    Finished {
        outputs,
        sampled,
        kept: vertices.len() / 21,
    }
}

// --------------------------------------------------------------------------
// C ABI: one result at a time, taken by the caller.

thread_local! {
    static RESULT: std::cell::RefCell<(Vec<f32>, Vec<u32>)> = const { std::cell::RefCell::new((Vec::new(), Vec::new())) };
}

/// Simplify `count` floats of owner-tagged triangles. Returns the new float
/// count, or -1 when nothing changes; take the floats with `nv_post_floats`.
///
/// # Safety
/// `vertices` must hold `count` floats.
#[no_mangle]
pub unsafe extern "C" fn nv_decimate(vertices: *const f32, count: usize, reduction: f64) -> isize {
    if vertices.is_null() || count == 0 {
        return -1;
    }
    match decimate(std::slice::from_raw_parts(vertices, count), reduction) {
        Some(result) => {
            let length = result.len() as isize;
            RESULT.with(|stored| *stored.borrow_mut() = (result, Vec::new()));
            length
        }
        None => -1,
    }
}

/// Split closed triangles, without moving their surface, until no edge is
/// longer than `max_edge`: each long edge is cut at its midpoint, shared by
/// both triangles that use it, so the mesh stays closed, and each triangle
/// becomes two, three or four with its winding. A deformation then bends
/// the original surface smoothly, one generation from the source, where
/// resampling it would soften it. Returns 7 floats per corner (position,
/// face normal, owner 0), or None for invalid input or past `max_triangles`.
pub(crate) fn subdivide(xyz: &[f32], max_edge: f64, max_triangles: usize) -> Option<Vec<f32>> {
    if !max_edge.is_finite()
        || max_edge <= 0.
        || xyz.is_empty()
        || !xyz.len().is_multiple_of(9)
        || !xyz.iter().all(|v| v.is_finite())
    {
        return None;
    }
    let mut positions: Vec<[f32; 3]> = Vec::new();
    let mut welded: FastMap<[u32; 3], u32> = FastMap::default();
    let mut triangles: Vec<[u32; 3]> = xyz
        .as_chunks::<9>()
        .0
        .iter()
        .map(|t| {
            [0, 1, 2].map(|c| {
                let p = [t[c * 3], t[c * 3 + 1], t[c * 3 + 2]];
                // -0 and +0 are one point.
                let key = p.map(|v| if v == 0. { 0 } else { v.to_bits() });
                *welded.entry(key).or_insert_with(|| {
                    positions.push(p);
                    positions.len() as u32 - 1
                })
            })
        })
        .collect();
    let limit = max_edge * max_edge;
    loop {
        let mut middles: FastMap<(u32, u32), u32> = FastMap::default();
        let mut next = Vec::with_capacity(triangles.len());
        let mut split = false;
        for &[a, b, c] in &triangles {
            let mut middle = |p: u32, q: u32| -> Option<u32> {
                let (pp, qq) = (positions[p as usize], positions[q as usize]);
                let d: f64 = (0..3).map(|k| (pp[k] as f64 - qq[k] as f64).powi(2)).sum();
                if d <= limit {
                    return None;
                }
                let key = (p.min(q), p.max(q));
                Some(*middles.entry(key).or_insert_with(|| {
                    positions.push([0, 1, 2].map(|k| ((pp[k] as f64 + qq[k] as f64) / 2.) as f32));
                    positions.len() as u32 - 1
                }))
            };
            let (ab, bc, ca) = (middle(a, b), middle(b, c), middle(c, a));
            split |= ab.is_some() || bc.is_some() || ca.is_some();
            match (ab, bc, ca) {
                (None, None, None) => next.push([a, b, c]),
                (Some(ab), None, None) => next.extend([[a, ab, c], [ab, b, c]]),
                (None, Some(bc), None) => next.extend([[a, b, bc], [a, bc, c]]),
                (None, None, Some(ca)) => next.extend([[a, b, ca], [ca, b, c]]),
                (Some(ab), Some(bc), None) => next.extend([[ab, b, bc], [a, ab, bc], [a, bc, c]]),
                (None, Some(bc), Some(ca)) => next.extend([[ca, bc, c], [a, b, bc], [a, bc, ca]]),
                (Some(ab), None, Some(ca)) => next.extend([[a, ab, ca], [ab, b, c], [ab, c, ca]]),
                (Some(ab), Some(bc), Some(ca)) => {
                    next.extend([[a, ab, ca], [ab, b, bc], [ca, bc, c], [ab, bc, ca]])
                }
            }
            if next.len() > max_triangles {
                return None;
            }
        }
        triangles = next;
        if !split {
            break;
        }
    }
    let mut output = Vec::with_capacity(triangles.len() * 21);
    for t in &triangles {
        let [p, q, r] = t.map(|i| positions[i as usize].map(|v| v as f64));
        let (u, v) = (
            [q[0] - p[0], q[1] - p[1], q[2] - p[2]],
            [r[0] - p[0], r[1] - p[1], r[2] - p[2]],
        );
        let n = [
            u[1] * v[2] - u[2] * v[1],
            u[2] * v[0] - u[0] * v[2],
            u[0] * v[1] - u[1] * v[0],
        ];
        let length = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt();
        let normal = if length > 0. {
            n.map(|x| (x / length) as f32)
        } else {
            [0.; 3]
        };
        for i in *t {
            output.extend_from_slice(&positions[i as usize]);
            output.extend_from_slice(&normal);
            output.push(0.);
        }
    }
    Some(output)
}

/// `subdivide` on `count` floats of closed triangles. Returns the output
/// float count (take them with `nv_post_floats`), or -1.
///
/// # Safety
/// `xyz` must hold `count` floats.
#[no_mangle]
pub unsafe extern "C" fn nv_subdivide(
    xyz: *const f32,
    count: usize,
    max_edge: f64,
    max_triangles: usize,
) -> isize {
    if xyz.is_null() || count == 0 {
        return -1;
    }
    match subdivide(
        std::slice::from_raw_parts(xyz, count),
        max_edge,
        max_triangles,
    ) {
        Some(result) => {
            let length = result.len() as isize;
            RESULT.with(|stored| *stored.borrow_mut() = (result, Vec::new()));
            length
        }
        None => -1,
    }
}

/// Volume, surface area and bounds of triangles placed by an affine
/// column-major `matrix`: `[volume, area, min x, y, z, max x, y, z]` in its
/// space. Vertices are `stride` floats apart (position first); `index` lists
/// corners, or every vertex is one. Volume is positive for outward winding,
/// mirrored placements included.
pub(crate) fn measure(
    values: &[f32],
    stride: usize,
    index: Option<&[u32]>,
    matrix: &[f64; 16],
) -> Option<[f64; 8]> {
    if stride < 3 || !values.len().is_multiple_of(stride) {
        return None;
    }
    let vertices = values.len() / stride;
    let m = matrix;
    let point = |v: usize| -> [f64; 3] {
        let p = &values[v * stride..v * stride + 3];
        let (x, y, z) = (p[0] as f64, p[1] as f64, p[2] as f64);
        [0, 1, 2].map(|r| m[r] * x + m[r + 4] * y + m[r + 8] * z + m[r + 12])
    };
    let corners = index.map_or(vertices, |i| i.len());
    if !corners.is_multiple_of(3)
        || index.is_some_and(|i| i.iter().any(|&v| v as usize >= vertices))
    {
        return None;
    }
    let corner = |c: usize| index.map_or(c, |i| i[c] as usize);
    let (mut volume, mut area) = (0f64, 0f64);
    let (mut min, mut max) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
    for t in 0..corners / 3 {
        let [a, b, c] = [0, 1, 2].map(|k| point(corner(t * 3 + k)));
        for p in [a, b, c] {
            for k in 0..3 {
                min[k] = min[k].min(p[k]);
                max[k] = max[k].max(p[k]);
            }
        }
        volume += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0])
            + a[2] * (b[0] * c[1] - b[1] * c[0]))
            / 6.;
        let (u, v) = (
            [b[0] - a[0], b[1] - a[1], b[2] - a[2]],
            [c[0] - a[0], c[1] - a[1], c[2] - a[2]],
        );
        let n = [
            u[1] * v[2] - u[2] * v[1],
            u[2] * v[0] - u[0] * v[2],
            u[0] * v[1] - u[1] * v[0],
        ];
        area += (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt() / 2.;
    }
    // A mirroring placement reverses winding; the solid is the same.
    let determinant = m[0] * (m[5] * m[10] - m[9] * m[6]) - m[4] * (m[1] * m[10] - m[9] * m[2])
        + m[8] * (m[1] * m[6] - m[5] * m[2]);
    if determinant < 0. {
        volume = -volume;
    }
    Some([volume, area, min[0], min[1], min[2], max[0], max[1], max[2]])
}

/// `measure` into eight doubles at `output`; 0, or -1 for invalid input.
///
/// # Safety
/// `values` must hold `count` floats, `index` `index_count` u32s (or be
/// null), `matrix` sixteen doubles and `output` room for eight.
#[no_mangle]
pub unsafe extern "C" fn nv_measure(
    values: *const f32,
    count: usize,
    stride: usize,
    index: *const u32,
    index_count: usize,
    matrix: *const f64,
    output: *mut f64,
) -> i32 {
    if values.is_null() || matrix.is_null() || output.is_null() {
        return -1;
    }
    let values = if count == 0 {
        &[][..]
    } else {
        std::slice::from_raw_parts(values, count)
    };
    let index = (!index.is_null()).then(|| std::slice::from_raw_parts(index, index_count));
    let matrix: [f64; 16] = std::slice::from_raw_parts(matrix, 16)
        .try_into()
        .unwrap_or([0.; 16]);
    match measure(values, stride, index, &matrix) {
        Some(result) => {
            std::ptr::copy_nonoverlapping(result.as_ptr(), output, 8);
            0
        }
        None => -1,
    }
}

/// Weld `count` floats of position + normal corners. Returns the unique
/// float count, or -1 when every corner is unique; take the vertices with
/// `nv_post_floats` and one index per corner with `nv_post_indices`.
///
/// # Safety
/// `corners` must hold `count` floats.
#[no_mangle]
pub unsafe extern "C" fn nv_weld(corners: *const f32, count: usize) -> isize {
    if corners.is_null() || count == 0 {
        return -1;
    }
    match weld(std::slice::from_raw_parts(corners, count)) {
        Some((unique, indices)) => {
            let length = unique.len() as isize;
            RESULT.with(|stored| *stored.borrow_mut() = (unique, indices));
            length
        }
        None => -1,
    }
}

/// Join the welds of consecutive slices of corners (see `weld_join`):
/// `vertices` holds the slices' unique vertices one after another
/// (`floats` floats), `indices` their indices (`index_count`), and `sizes`
/// per slice its float count and its index count (0 when every corner of it
/// was unique). Returns the joined float count (take them with
/// `nv_post_floats` and the indices with `nv_post_indices`), -1 when every
/// corner is unique, -2 when the sizes or indices do not fit.
///
/// # Safety
/// The pointers must hold the counts given; `sizes` two u32 per slice.
#[no_mangle]
pub unsafe extern "C" fn nv_weld_join(
    vertices: *const f32,
    floats: usize,
    indices: *const u32,
    index_count: usize,
    sizes: *const u32,
    slices: usize,
) -> isize {
    let (vertices, indices, sizes) = (
        if floats == 0 {
            &[][..]
        } else {
            std::slice::from_raw_parts(vertices, floats)
        },
        if index_count == 0 {
            &[][..]
        } else {
            std::slice::from_raw_parts(indices, index_count)
        },
        if slices == 0 {
            &[][..]
        } else {
            std::slice::from_raw_parts(sizes, slices * 2)
        },
    );
    let (mut float_at, mut index_at) = (0usize, 0usize);
    let mut parts: Vec<(&[f32], Option<&[u32]>)> = Vec::with_capacity(slices);
    for size in sizes.as_chunks::<2>().0 {
        let (f, i) = (size[0] as usize, size[1] as usize);
        if !f.is_multiple_of(6) || float_at + f > vertices.len() || index_at + i > indices.len() {
            return -2;
        }
        let index = (i > 0).then(|| &indices[index_at..index_at + i]);
        parts.push((&vertices[float_at..float_at + f], index));
        float_at += f;
        index_at += i;
    }
    if float_at != vertices.len() || index_at != indices.len() {
        return -2;
    }
    match weld_join(&parts) {
        None => -2,
        Some(None) => -1,
        Some(Some((unique, indices))) => {
            let length = unique.len() as isize;
            RESULT.with(|stored| *stored.borrow_mut() = (unique, indices));
            length
        }
    }
}

/// Take the floats of the last call; a null `output` releases them uncopied
/// (the caller could not make a buffer for them).
///
/// # Safety
/// `output` must hold the float count the last call returned, or be null.
#[no_mangle]
pub unsafe extern "C" fn nv_post_floats(output: *mut f32) {
    RESULT.with(|stored| {
        let floats = std::mem::take(&mut stored.borrow_mut().0);
        if !output.is_null() {
            std::ptr::copy_nonoverlapping(floats.as_ptr(), output, floats.len());
        }
    });
}

/// Take the indices of the last weld; a null `output` releases them uncopied.
///
/// # Safety
/// `output` must hold one u32 per welded corner, or be null.
#[no_mangle]
pub unsafe extern "C" fn nv_post_indices(output: *mut u32) {
    RESULT.with(|stored| {
        let indices = std::mem::take(&mut stored.borrow_mut().1);
        if !output.is_null() {
            std::ptr::copy_nonoverlapping(indices.as_ptr(), output, indices.len());
        }
    });
}

thread_local! {
    static FINISHED: std::cell::RefCell<Option<Finished>> = const { std::cell::RefCell::new(None) };
}

/// Finish owner-tagged triangles as volume jobs do (see `finish`): `params`
/// holds the reduction, whether to weld, the owner count, then per owner 16
/// inverse-matrix, 9 normal-matrix elements and a mirrored flag. Writes the
/// triangle counts before and after simplification; read owners with
/// `nv_finished_size` and `nv_finished`.
///
/// # Safety
/// `vertices` must hold `count` floats, `params` `length` doubles and `counts` two usize.
#[no_mangle]
pub unsafe extern "C" fn nv_finish(
    vertices: *const f32,
    count: usize,
    params: *const f64,
    length: usize,
    counts: *mut usize,
) -> i32 {
    let params = std::slice::from_raw_parts(params, length);
    let n = params.get(2).copied().unwrap_or(-1.);
    if n < 0. || params.len() != 3 + n as usize * 26 || (vertices.is_null() && count > 0) {
        return 1;
    }
    let owners: Vec<([f64; 16], [f64; 9], bool)> = params[3..]
        .as_chunks::<26>()
        .0
        .iter()
        .map(|row| {
            (
                row[..16].try_into().unwrap(),
                row[16..25].try_into().unwrap(),
                row[25] != 0.,
            )
        })
        .collect();
    let triangles = if count == 0 {
        Vec::new()
    } else {
        std::slice::from_raw_parts(vertices, count).to_vec()
    };
    let done = finish(triangles, params[0], params[1] != 0., &owners);
    std::slice::from_raw_parts_mut(counts, 2).copy_from_slice(&[done.sampled, done.kept]);
    FINISHED.with(|stored| *stored.borrow_mut() = Some(done));
    0
}

/// Sizes of one finished owner's buffers: vertex floats and index count.
///
/// # Safety
/// `sizes` must hold two usize.
#[no_mangle]
pub unsafe extern "C" fn nv_finished_size(owner: usize, sizes: *mut usize) -> i32 {
    FINISHED.with(|stored| {
        match stored
            .borrow()
            .as_ref()
            .and_then(|done| done.outputs.get(owner))
        {
            Some((vertices, index)) => {
                std::slice::from_raw_parts_mut(sizes, 2)
                    .copy_from_slice(&[vertices.len(), index.as_ref().map_or(0, |i| i.len())]);
                0
            }
            None => 1,
        }
    })
}

/// Copy one finished owner's vertices and indices out; 1 (nothing written)
/// for an owner it does not have or a null output.
///
/// # Safety
/// The outputs must hold the sizes `nv_finished_size` reported.
#[no_mangle]
pub unsafe extern "C" fn nv_finished(owner: usize, vertices: *mut f32, indices: *mut u32) -> i32 {
    FINISHED.with(|stored| {
        match stored
            .borrow()
            .as_ref()
            .and_then(|done| done.outputs.get(owner))
        {
            Some((_, index)) if vertices.is_null() || index.is_some() && indices.is_null() => 1,
            Some((data, index)) => {
                std::ptr::copy_nonoverlapping(data.as_ptr(), vertices, data.len());
                if let Some(index) = index {
                    std::ptr::copy_nonoverlapping(index.as_ptr(), indices, index.len());
                }
                0
            }
            None => 1,
        }
    })
}

/// Release the finished buffers.
#[no_mangle]
pub extern "C" fn nv_finished_release() {
    FINISHED.with(|stored| *stored.borrow_mut() = None);
}
