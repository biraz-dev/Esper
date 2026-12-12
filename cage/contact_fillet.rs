//! Local morphological closing at a certified curved contact. Centers of an
//! exterior sphere lie on the unblended field's positive radius isosurface.
//! Eroding that offset by the same radius fills the reentrant shoulder.
use super::{add, dot, mesh::value_gradient, norm, volume::Volume, V};
use std::collections::{BTreeMap, HashMap, HashSet};

struct EdgeProbe {
    offset: V,
    index_offset: isize,
    axis: usize,
    lower_bound: f32,
}

fn probes(radius: f32, strides: [usize; 3]) -> Vec<EdgeProbe> {
    let span = radius.ceil() as isize;
    let mut edges = Vec::new();
    for z in -span..=span {
        for y in -span..=span {
            for x in -span..=span {
                let grid = [x, y, z];
                for axis in 0..3 {
                    let mut closest = grid.map(|i| i as f32);
                    if grid[axis] < 0 {
                        closest[axis] += 1.;
                    }
                    let lower_bound = dot(closest, closest);
                    if lower_bound < radius * radius {
                        edges.push(EdgeProbe {
                            offset: grid.map(|i| i as f32),
                            index_offset: x + y * strides[1] as isize + z * strides[2] as isize,
                            axis,
                            lower_bound,
                        });
                    }
                }
            }
        }
    }
    edges.sort_by(|a, b| a.lower_bound.total_cmp(&b.lower_bound));
    edges
}

// Project the nearest grid-edge crossing toward the closest point on the same
// trilinear offset surface. Use the last converged point at an offset crease.
fn center_distance(
    id: usize,
    radius: f32,
    field: &[f32],
    h: f32,
    strides: [usize; 3],
    corners: [usize; 8],
    edges: &[EdgeProbe],
) -> Option<f32> {
    let mut best = f32::INFINITY;
    let mut point = [0.; 3];
    for e in edges {
        if e.lower_bound >= best {
            break;
        }
        let j = id.wrapping_add_signed(e.index_offset);
        let a = field[j] - radius * h;
        let b = field[j + strides[e.axis]] - radius * h;
        if (a < 0.) == (b < 0.) {
            continue;
        }
        let mut crossing = e.offset;
        crossing[e.axis] += a / (a - b);
        let distance = dot(crossing, crossing);
        if distance < best {
            best = distance;
            point = crossing;
        }
    }
    if !best.is_finite() {
        return None;
    }
    let sample = |q: V| {
        let cell = q.map(|x| x.floor() as isize);
        let j = id.wrapping_add_signed(
            cell[0] + cell[1] * strides[1] as isize + cell[2] * strides[2] as isize,
        );
        let f = corners.map(|k| field[j + k] / h - radius);
        value_gradient(&f, std::array::from_fn(|k| q[k] - cell[k] as f32))
    };
    for _ in 0..3 {
        let normal = norm(sample(point).1);
        let step = add(normal.map(|v| v * dot(point, normal)), point, -1.);
        let mut next = add(point, step, 0.8);
        for _ in 0..3 {
            let (d, g) = sample(next);
            next = add(next, g, (-d / dot(g, g).max(0.01)).clamp(-0.75, 0.75));
            if dot(next, next) > best + 2. {
                return Some(best.sqrt());
            }
        }
        let distance = dot(next, next);
        if distance >= best || sample(next).0.abs() > 0.001 {
            break;
        }
        best = distance;
        point = next;
    }
    Some(best.sqrt())
}

pub(crate) fn influence(depth: f32, radius: f32) -> f32 {
    if radius < 0.35 {
        return 0.;
    }
    // A subvoxel graze has no resolved interior arc. At a fully buried
    // intersection, retain the established deep weld.
    let smooth = |x: f32| {
        let t = x.clamp(0., 1.);
        t * t * (3. - 2. * t)
    };
    let ratio = depth / radius;
    smooth(2. * ratio - 1.) * smooth(2. - ratio)
}

pub(crate) fn apply(
    vol: &mut Volume,
    original: &[f32],
    sites: HashMap<usize, (f32, f32)>,
    radius: f32,
) {
    if sites.is_empty() {
        return;
    }
    let [nx, ny, _] = vol.dims;
    let mut updates = Vec::new();
    let stride = [1, nx, nx * ny];
    let corners = std::array::from_fn(|c| (c & 1) + ((c >> 1) & 1) * nx + (c >> 2) * nx * ny);
    let span = radius + 2.5;
    let edges = probes(span, stride);
    let margin = span.ceil() as usize + 3;
    for (i, (strength, lower_bound)) in sites {
        let p = [i % nx, (i / nx) % ny, i / (nx * ny)];
        if original[i] >= radius * vol.h
            || (0..3).any(|k| p[k] < margin || p[k] + margin >= vol.dims[k])
        {
            continue;
        }
        let Some(distance) = center_distance(i, radius, original, vol.h, stride, corners, &edges)
        else {
            continue;
        };
        let closed = original[i]
            .min(vol.h * (radius - distance))
            .max(lower_bound);
        let next = vol.dist[i] + strength * (closed - vol.dist[i]);

        if (next - vol.dist[i]).abs() > vol.h * 1e-6 {
            updates.push(Change {
                index: i,
                after: next,
            });
        }
    }
    accept_patches(vol, updates);
}

struct Change {
    index: usize,
    after: f32,
}

#[derive(Default, PartialEq, Eq, PartialOrd, Ord)]
struct Component {
    twice_euler: i64,
    boundary: Vec<[[u32; 3]; 2]>,
}

fn components(volume: &Volume) -> Vec<Component> {
    // Use the exporter's exact saddle decisions and component splits. Placement
    // on the collar is identical before and after because its samples are fixed.
    let mesh = crate::mesh::cell_mesh(volume);
    let faces = || {
        mesh.quads
            .iter()
            .map(|f| &f[..])
            .chain(mesh.triangles.iter().map(|f| &f[..]))
    };
    let mut parent: Vec<_> = (0..mesh.positions.len() as u32).collect();
    fn root(parent: &mut [u32], mut id: u32) -> u32 {
        while parent[id as usize] != id {
            parent[id as usize] = parent[parent[id as usize] as usize];
            id = parent[id as usize];
        }
        id
    }
    let mut used = vec![false; parent.len()];
    let mut boundary = HashSet::new();
    for face in faces() {
        for (i, &a) in face.iter().enumerate() {
            let b = face[(i + 1) % face.len()];
            let from = root(&mut parent, a);
            parent[from as usize] = root(&mut parent, b);
            used[a as usize] = true;
            let edge = [a.min(b), a.max(b)];
            if !boundary.insert(edge) {
                boundary.remove(&edge);
            }
        }
    }
    let mut groups = BTreeMap::<u32, Component>::new();
    for (id, active) in used.into_iter().enumerate() {
        if active {
            groups
                .entry(root(&mut parent, id as u32))
                .or_default()
                .twice_euler += 2;
        }
    }
    // 2E is the sum of face arities plus the number of boundary edges.
    for face in faces() {
        groups
            .get_mut(&root(&mut parent, face[0]))
            .unwrap()
            .twice_euler += 2 - face.len() as i64;
    }
    for edge in boundary {
        let group = groups.get_mut(&root(&mut parent, edge[0])).unwrap();
        group.twice_euler -= 1;
        let mut points = edge.map(|i| mesh.positions[i as usize].map(f32::to_bits));
        points.sort_unstable();
        group.boundary.push(points);
    }
    let mut result: Vec<_> = groups.into_values().collect();
    for group in &mut result {
        group.boundary.sort_unstable();
    }
    result.sort_unstable();
    result
}

fn same_patch(vol: &Volume, changes: &[Change]) -> bool {
    let [nx, ny, _] = vol.dims;
    let coords = |i: usize| [i % nx, (i / nx) % ny, i / (nx * ny)];
    let mut lo = vol.dims;
    let mut hi = [0; 3];
    for change in changes {
        let p = coords(change.index);
        for axis in 0..3 {
            lo[axis] = lo[axis].min(p[axis]);
            hi[axis] = hi[axis].max(p[axis]);
        }
    }
    for axis in 0..3 {
        lo[axis] = lo[axis].saturating_sub(3);
        hi[axis] = (hi[axis] + 3).min(vol.dims[axis] - 1);
    }
    let dims = std::array::from_fn(|k| hi[k] - lo[k] + 1);
    let mut dist = Vec::with_capacity(dims.iter().product());
    for z in lo[2]..=hi[2] {
        for y in lo[1]..=hi[1] {
            let row = (z * ny + y) * nx + lo[0];
            dist.extend_from_slice(&vol.dist[row..row + dims[0]]);
        }
    }
    let mut patch = Volume {
        origin: [0.; 3],
        h: vol.h,
        dims,
        dist,
        guide: Vec::new(),
    };
    let before = components(&patch);
    for change in changes {
        let [x, y, z] = coords(change.index);
        patch.dist[((z - lo[2]) * dims[1] + y - lo[1]) * dims[0] + x - lo[0]] = change.after;
    }
    components(&patch) == before
}

fn accept_patches(vol: &mut Volume, changes: Vec<Change>) {
    // Certify each spatially connected group against its fixed collar as a
    // whole. A rejected profile cannot leave seams or affect distant contacts.
    let [nx, ny, _] = vol.dims;
    let mut tiles = BTreeMap::<[usize; 3], Vec<Change>>::new();
    for change in changes {
        let i = change.index;
        let tile = [i % nx / 16, (i / nx) % ny / 16, i / (nx * ny) / 16];
        tiles.entry(tile).or_default().push(change);
    }
    while let Some((first, mut patch)) = tiles.pop_first() {
        let mut pending = vec![first];
        while let Some([x, y, z]) = pending.pop() {
            for k in z.saturating_sub(1)..=z + 1 {
                for j in y.saturating_sub(1)..=y + 1 {
                    for i in x.saturating_sub(1)..=x + 1 {
                        let next = [i, j, k];
                        if let Some(other) = tiles.remove(&next) {
                            patch.extend(other);
                            pending.push(next);
                        }
                    }
                }
            }
        }
        if same_patch(vol, &patch) {
            for change in patch {
                vol.dist[change.index] = change.after;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_an_enclosed_air_pocket_without_discarding_a_distant_contact() {
        let mut vol = Volume {
            dims: [80, 15, 15],
            h: 1.,
            origin: [0.; 3],
            dist: Vec::new(),
            guide: Vec::new(),
        };
        for _ in 0..15 {
            for y in 0..15 {
                vol.dist.extend(std::iter::repeat_n(y as f32 - 8.25, 80));
            }
        }
        let idx = |x, y, z| (z * vol.dims[1] + y) * vol.dims[0] + x;
        let pocket = idx(7, 4, 7);
        let shoulder = idx(70, 8, 7);
        accept_patches(
            &mut vol,
            vec![
                Change {
                    index: pocket,
                    after: 0.5,
                },
                Change {
                    index: shoulder,
                    after: 0.5,
                },
            ],
        );
        assert_eq!(vol.dist[pocket], -4.25);
        assert_eq!(vol.dist[shoulder], 0.5);
    }
}
