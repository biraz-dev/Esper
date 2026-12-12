//! Compact region displacement on the inherited subdivision surface.
use crate::CageQuad;
use std::collections::VecDeque;

fn delta(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    std::array::from_fn(|k| a[k] - b[k])
}
fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn smoother(t: f64) -> f64 {
    t * t * t * (t * (t * 6. - 15.) + 10.)
}
struct Segment {
    start: [f64; 3],
    axis: [f64; 3],
    inverse_squared: f64,
    sharp: f64,
}
impl Segment {
    fn distance_squared(&self, p: [f64; 3]) -> f64 {
        let v = delta(p, self.start);
        let t = (dot(v, self.axis) * self.inverse_squared).clamp(0., 1.);
        let offset = std::array::from_fn(|k| v[k] - t * self.axis[k]);
        dot(offset, offset)
    }
}
fn sample_edges(
    quads: &[CageQuad],
    count: usize,
    position: impl Fn(usize) -> [f64; 3],
) -> Vec<Vec<(usize, f64)>> {
    let mut adjacency = vec![Vec::new(); count];
    for q in quads {
        for (i, &a) in q.vertices.iter().enumerate() {
            for &b in &q.vertices[i + 1..] {
                let (a, b) = (a as usize, b as usize);
                let d = delta(position(a), position(b));
                let length = dot(d, d).sqrt();
                adjacency[a].push((b, length));
                adjacency[b].push((a, length));
            }
        }
    }
    adjacency
}

fn distances(
    adjacency: &[Vec<(usize, f64)>],
    seed: impl Fn(usize) -> bool,
    allowed: impl Fn(usize) -> bool,
    width: f64,
    limit: f64,
) -> Vec<f64> {
    let mut distance = vec![f64::INFINITY; adjacency.len()];
    let mut queued = vec![false; adjacency.len()];
    let mut queue = VecDeque::new();
    for i in 0..adjacency.len() {
        if seed(i) {
            distance[i] = 0.;
            queued[i] = true;
            queue.push_back(i);
        }
    }
    while let Some(a) = queue.pop_front() {
        queued[a] = false;
        for &(b, length) in &adjacency[a] {
            let d = distance[a] + length;
            if !allowed(b) || d >= distance[b] - 1e-12 * width || d >= limit {
                continue;
            }
            distance[b] = d;
            if !queued[b] {
                queued[b] = true;
                queue.push_back(b);
            }
        }
    }
    distance
}

/// Each sample carries its inherited position and a mask for a pinned face.
/// The result pairs its smooth translation weight with the influence of
/// explicit creases on the cap perimeter and the opposite collar edges.
pub(crate) fn weights(
    quads: &[CageQuad],
    samples: &[[f64; 4]],
    rim: &[[f64; 3]],
    width: f64,
) -> Option<Vec<[f64; 2]>> {
    if !width.is_finite() || width <= 0. {
        return None;
    }
    let position = |i: usize| {
        let [x, y, z, _] = samples[i];
        [x, y, z]
    };
    let mut segments = Vec::with_capacity(rim.len());
    for &[a, b, sharp] in rim {
        let (a, b) = (a as usize, b as usize);
        if a >= samples.len() || b >= samples.len() || !(0. ..=1.).contains(&sharp) {
            return None;
        }
        let start = position(a);
        let axis = delta(position(b), start);
        let squared = dot(axis, axis);
        segments.push(Segment {
            start,
            axis,
            inverse_squared: if squared > 0. { squared.recip() } else { 0. },
            sharp,
        });
    }

    // Accumulate length along the mesh as well as measuring the continuous
    // perimeter. Nearby disconnected sheets and the reverse side of a folded
    // limb must follow their own path to the selected faces.
    let adjacency = sample_edges(quads, samples.len(), position);
    let distance = distances(
        &adjacency,
        |i| samples[i][3] == 1.,
        |_| true,
        width,
        2. * width,
    );
    let creased: Vec<_> = segments.iter().filter(|s| s.sharp > 0.).collect();
    let mut out = vec![[0.; 2]; samples.len()];
    for (i, &path) in distance.iter().enumerate() {
        let pinned = samples[i][3] == 1.;
        if pinned && creased.is_empty() {
            out[i][0] = 1.;
            continue;
        }
        if !path.is_finite() {
            continue;
        }
        let p = position(i);
        let closest = segments
            .iter()
            .map(|s| s.distance_squared(p))
            .fold(f64::INFINITY, f64::min)
            .sqrt();
        let mut hardness = 0.0_f64;
        for s in &creased {
            // Fade around the perimeter, preserving the selected sharpness
            // across the collar. Fading radially creates a second raised rim.
            let across = (s.distance_squared(p).sqrt() - closest).max(0.);
            hardness = hardness.max(s.sharp * smoother((1. - across / width).max(0.)));
        }
        // A shortest edge walk can run diagonally across skewed quads. Fade
        // in the excess path length smoothly beyond that metric distortion.
        let extra = (path - std::f64::consts::SQRT_2 * closest).max(0.);
        let d = closest + extra * extra / (extra + 0.1 * width);
        let weight = if pinned {
            1.
        } else {
            smoother((1. - d / width).max(0.))
        };
        out[i] = [weight, hardness];
    }
    Some(out)
}

fn normal(v: [f64; 3]) -> [f64; 3] {
    let length = dot(v, v).sqrt().max(1e-30);
    v.map(|x| x / length)
}

/// Smooth a region indicator on the inherited skin by integrating against
/// surface area. Rectangular collar charts can have very uneven sample
/// density. Point counts would print their grid onto the shoulder.
pub(crate) fn crown(
    quads: &[CageQuad],
    samples: &[[f64; 7]],
    width: f64,
    reentrant: bool,
) -> Option<Vec<f64>> {
    use std::collections::BTreeMap;
    if !width.is_finite() || width <= 0. {
        return None;
    }
    let count = samples.len();
    let place = |id: usize| [samples[id][0], samples[id][1], samples[id][2]];
    let mut areas = vec![0.; count];
    let mut normals = vec![[0.; 3]; count];
    for quad in quads {
        let [a, b, c, d] = quad.vertices.map(|i| place(i as usize));
        let u = delta(c, a);
        let v = delta(d, b);
        let cross = [
            u[1] * v[2] - u[2] * v[1],
            u[2] * v[0] - u[0] * v[2],
            u[0] * v[1] - u[1] * v[0],
        ];
        let share = dot(cross, cross).sqrt() / 8.;
        for id in quad.vertices.map(|i| i as usize) {
            areas[id] += share;
            for (x, n) in normals[id].iter_mut().zip(cross) {
                *x += n;
            }
        }
    }
    normals.iter_mut().for_each(|v| *v = normal(*v));
    let mut mean = [0.; 3];
    for (i, _) in samples.iter().enumerate().filter(|(_, r)| r[5] == 1.) {
        for (x, v) in mean.iter_mut().zip(normals[i]) {
            *x += v * areas[i];
        }
    }
    let mean = normal(mean);
    let mut out = vec![0.; count + 1];
    out[0] = samples
        .iter()
        .enumerate()
        .filter(|(_, r)| r[5] == 1.)
        .map(|(i, _)| dot(normals[i], mean))
        .fold(1., f64::min);
    if !reentrant && out[0] <= std::f64::consts::FRAC_PI_6.cos() {
        return Some(out);
    }
    let mut mask: Vec<f64> = samples.iter().map(|row| row[3]).collect();
    if reentrant {
        let edges = sample_edges(quads, count, place);
        let distance_to = |value| {
            distances(
                &edges,
                |i| mask[i] == value,
                |i| mask[i] < 0.,
                width,
                f64::INFINITY,
            )
        };
        let active = distance_to(1.);
        let fixed = distance_to(0.);
        for (i, value) in mask.iter_mut().enumerate().filter(|(_, v)| **v < 0.) {
            *value = match (active[i].is_finite(), fixed[i].is_finite()) {
                (true, true) => {
                    let total = active[i] + fixed[i];
                    let t = if total > 0. { fixed[i] / total } else { 0. };
                    t * t * (3. - 2. * t)
                }
                (true, false) => 1.,
                _ => 0.,
            };
        }
    }
    let sigma = width * 0.29;
    let radius = 3.75 * sigma;
    let inverse = 0.5 / (sigma * sigma);
    let bin = |point: [f64; 3]| point.map(|v| (v / radius).floor() as i64);
    let mut bins: BTreeMap<[i64; 4], Vec<usize>> = BTreeMap::new();
    for (i, &area) in areas.iter().enumerate() {
        if area > 0. {
            let [x, y, z] = bin(place(i));
            bins.entry([samples[i][6] as i64, z, y, x])
                .or_default()
                .push(i);
        }
    }
    let neighbors = |[component, z, y, x]: [i64; 4]| {
        (0..27).map(move |i| {
            [
                component,
                z.saturating_add(i / 9 - 1),
                y.saturating_add(i / 3 % 3 - 1),
                x.saturating_add(i % 3 - 1),
            ]
        })
    };
    let influence = |p, n, j: usize| {
        let v = delta(p, place(j));
        let d = dot(v, v);
        if d >= radius * radius {
            return 0.;
        }
        let alignment = dot(n, normals[j]);
        if alignment <= 0. {
            0.
        } else {
            (-d * inverse).exp() * alignment
        }
    };
    // The reentrant crown requests every sample. An unordered pair shares
    // both its Gaussian and its normal alignment. Accumulate bins in z/y/x
    // order and samples in input order on both sides, including diagonal bins.
    let mirrored = reentrant
        && bins
            .keys()
            .all(|key| key[1..].iter().all(|&v| v != i64::MIN && v != i64::MAX));
    if mirrored {
        let mut mass = vec![0.; count];
        for (&key, rows) in &bins {
            for neighbor in neighbors(key).filter(|other| *other >= key) {
                let Some(other) = bins.get(&neighbor) else {
                    continue;
                };
                for &i in rows {
                    let p = place(i);
                    let n = normals[i];
                    for &j in other {
                        if key == neighbor && i > j {
                            continue;
                        }
                        let k = influence(p, n, j);
                        if k == 0. {
                            continue;
                        }
                        let w = k * areas[j];
                        out[i + 1] += w * mask[j];
                        mass[i] += w;
                        if i != j {
                            let w = k * areas[i];
                            out[j + 1] += w * mask[i];
                            mass[j] += w;
                        }
                    }
                }
            }
        }
        for (value, mass) in out[1..].iter_mut().zip(mass) {
            if mass > 0. {
                *value /= mass;
            }
        }
    }
    // Gather one way for sparse targets, zero-area samples and bins whose
    // coordinates saturate. A clipped neighborhood can repeat a source bin.
    for i in 0..count {
        if mirrored && areas[i] > 0. || !reentrant && samples[i][4] <= 0. {
            continue;
        }
        let p = place(i);
        let n = normals[i];
        let [x, y, z] = bin(p);
        let mut weight = 0.;
        let mut mass = 0.;
        for key in neighbors([samples[i][6] as i64, z, y, x]) {
            let Some(indices) = bins.get(&key) else {
                continue;
            };
            for &j in indices {
                let k = influence(p, n, j);
                if k == 0. {
                    continue;
                }
                let w = k * areas[j];
                weight += w * mask[j];
                mass += w;
            }
        }
        if mass > 0. {
            out[i + 1] = weight / mass
                * if reentrant {
                    1.
                } else {
                    (10. * samples[i][4]).min(1.)
                };
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_shared_crown_preserves_each_gather_sum() {
        const W: u32 = 9;
        const H: u32 = 7;
        let mut samples = Vec::new();
        let mut quads = Vec::new();
        for shell in 0..2 {
            let base = shell * W * H;
            for y in 0..H {
                for x in 0..W {
                    let i = base + y * W + x;
                    let u = f64::from(x) * 0.21;
                    let v = f64::from(y) * 0.19;
                    // Two overlapping charts with nonconstant masks and unequal
                    // sample areas. The same mask is legal for either gather.
                    samples.push([
                        u + 0.03 * v * v,
                        v + 0.04 * u,
                        0.06 * u * v + 0.01 * f64::from(shell),
                        f64::from((i * 19 + 7) % 31) / 31.,
                        1.,
                        f64::from(i == W + 1),
                        f64::from(shell),
                    ]);
                    if x + 1 < W && y + 1 < H {
                        quads.push(CageQuad {
                            vertices: [i, i + 1, i + W + 1, i + W],
                            cell: shell,
                        });
                    }
                }
            }
        }
        // Unreferenced controls do not contribute surface area.
        samples.push([0.4, 0.2, 0.1, 0.8, 1., 0., 0.]);
        for z in [0., 1e20] {
            for p in &mut samples {
                p[2] += z;
            }
            let gathered = crown(&quads, &samples, 0.65, false).unwrap();
            let shared = crown(&quads, &samples, 0.65, true).unwrap();
            assert!(gathered[1] > 0. && gathered[1] < 1.);
            assert!(gathered
                .iter()
                .zip(shared)
                .all(|(a, b)| a.to_bits() == b.to_bits()));
        }
    }
}
