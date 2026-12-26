//! Subvoxel reconstruction at a sharp junction of two guide patches.
use super::volume::{Triangle, Volume};
use super::{add, cross, dot, norm, GuideTriangle, V};
use std::collections::HashMap;

fn smoothstep(t: f32) -> f32 {
    let t = t.clamp(0., 1.);
    t * t * (3. - 2. * t)
}

/// What the crisp edges near a node ask of it.
struct Claim {
    /// How far off the nearest of them lies, in steps of the grid, squared, and
    /// the piece of the cage that it is on.
    nearest: (f32, usize),
    /// The same of the nearest one that is an edge of the form's own.
    own: (f32, usize),
    /// The distance that edge asks for.
    distance: f32,
}
impl Claim {
    /// The distance the node takes in place of its own. Beside a hidden edge
    /// it stays as it is: the next edge, two or three steps off, has no better
    /// right to it. But where the edges of two parts lie in one line, the
    /// hidden one may be the nearer by a rounding.
    fn asked(&self, held: f32) -> f32 {
        let further = self.own.0.sqrt() - self.nearest.0.sqrt();
        if further <= 0. {
            self.distance
        } else if self.own.1 == self.nearest.1 {
            held
        } else {
            held + (1. - smoothstep(further / 0.1)) * (self.distance - held)
        }
    }
}

struct Edge {
    a: V,
    b: V,
    normals: [V; 2],
    sign: f32,
    cosine: f32,
    facets: [usize; 2],
    owners: [usize; 2],
    component: usize,
    planar: bool,
    plane_agreement: f32,
}

/// `seen`: whether a facet is seen at one of its places, and not buried in
/// another part of the form. Returns whether any air became clay.
pub(super) fn reconstruct(
    volume: &mut Volume,
    guides: &[GuideTriangle],
    data: &[f32],
    refinement: &crate::volume::Refinement,
    seen: impl Fn(usize, V) -> bool,
) -> bool {
    // The existing split-normal test excludes the ordinary smooth patches.
    if guides.iter().all(|g| g.sharp == [0.; 3]) {
        return false;
    }
    let mut incidents = HashMap::new();
    let mut updates = HashMap::new();
    for (facet, (row, guide)) in data.as_chunks::<10>().0.iter().zip(guides).enumerate() {
        // (One with no area lies on an edge that two others share: they meet there without it.)
        if guide.sharp == [0.; 3] || Triangle::new(row).is_line() {
            continue;
        }
        let p: [V; 3] = std::array::from_fn(|a| row[1 + a * 3..4 + a * 3].try_into().unwrap());
        let normal = norm(cross(add(p[1], p[0], -1.), add(p[2], p[0], -1.)));
        let plane_agreement = guide
            .normals
            .iter()
            .map(|&n| dot(normal, n))
            .fold(1., f32::min);
        for i in 0..3 {
            let next = (i + 1) % 3;
            if guide.sharp[i] == 0. || guide.sharp[next] == 0. {
                continue;
            }
            let mut id = [guide.corners[i], guide.corners[next]];
            id.sort_unstable();
            if let Some((beside, other, owner, planar, agreement)) = incidents.remove(&id) {
                let cosine = dot(normal, other);
                // Coincident, opposing sheets have no stable wedge bisector.
                if (-0.9..0.92).contains(&cosine) {
                    let side = dot(add(p[(i + 2) % 3], p[i], -1.), other);
                    Edge {
                        a: p[i],
                        b: p[next],
                        normals: [normal, other],
                        sign: if side < 0. { 1. } else { -1. },
                        cosine,
                        facets: [facet, beside],
                        owners: [row[0] as usize, owner],
                        planar: guide.planar && planar,
                        plane_agreement: plane_agreement.min(agreement),
                        component: guide.component,
                    }
                    .accumulate(volume, &mut updates, guides, data, &seen);
                }
            } else {
                let own = (
                    facet,
                    normal,
                    row[0] as usize,
                    guide.planar,
                    plane_agreement,
                );
                incidents.insert(id, own);
            }
        }
    }
    let mut closed = false;
    for (i, claim) in updates {
        let distance = claim.asked(volume.dist[i]);
        // Near a thin skin the crease stencil can span both sides of the
        // material. Respect the sign resolved by the local winding probes,
        // or a fit to the far side can carve a second shell inside the solid.
        if (volume.dist[i] < 0.) != (distance < 0.) {
            let id = (volume.guide[i] & 0x00ff_ffff) as usize;
            if refinement
                .thin_owners
                .contains(&(data[(id - 1) * 10] as usize))
            {
                continue;
            }
        }
        closed |= volume.dist[i] >= 0. && distance < 0.;
        volume.dist[i] = distance;
    }
    closed
}

fn wedge_distance(a: f32, b: f32, cosine: f32) -> f32 {
    if a.max(b) <= 0. || (a >= b && b <= a * cosine) || (b >= a && a <= b * cosine) {
        a.max(b)
    } else {
        ((a * a + b * b - 2. * a * b * cosine) / (1. - cosine.powi(2)))
            .max(0.)
            .sqrt()
    }
}

impl Edge {
    fn accumulate(
        &self,
        v: &Volume,
        updates: &mut HashMap<usize, Claim>,
        guides: &[GuideTriangle],
        data: &[f32],
        seen: &impl Fn(usize, V) -> bool,
    ) {
        let axis = add(self.b, self.a, -1.);
        let length2 = dot(axis, axis);
        if length2 < v.h * v.h * 1e-4 {
            return;
        }
        let bounds = |upper: bool| -> [usize; 3] {
            std::array::from_fn(|k| {
                let p = if upper {
                    self.a[k].max(self.b[k])
                } else {
                    self.a[k].min(self.b[k])
                };
                let u = (p - v.origin[k]) / v.h;
                let cell = if upper { u.ceil() + 3. } else { u.floor() - 3. };
                cell.clamp(1., (v.dims[k] - 2) as f32) as usize
            })
        };
        let lo = bounds(false);
        let hi = bounds(true);
        // A different owner can put a buried boundary or a second side
        // of an air slit inside this edge's three-voxel fitting band.
        let competing_skin = (lo[2]..=hi[2]).any(|z| {
            (lo[1]..=hi[1]).any(|y| {
                let row = (z * v.dims[1] + y) * v.dims[0];
                v.guide[row + lo[0]..=row + hi[0]].iter().any(|code| {
                    let id = (code & 0x00ff_ffff) as usize;
                    id != 0 && !self.owners.contains(&(data[(id - 1) * 10] as usize)) && {
                        let guide = &guides[id - 1];
                        let threshold = if guide.planar { -0.70 } else { -0.97 };
                        guide.component != self.component
                            || (guide.planar && self.planar)
                            || self
                                .normals
                                .iter()
                                .any(|&n| dot(n, guide.normals[0]) < threshold)
                    }
                })
            })
        });
        let angle =
            smoothstep((0.92 - self.cosine) / 0.38) * smoothstep((self.cosine + 0.9) / 0.18);
        // A straight crease visits many phases of the sampling grid. A wider
        // smooth maximum reduces variation along the ridge. Fade into this fit
        // continuously as both incident shading fans flatten.
        let flat = smoothstep((self.plane_agreement - 0.9998) / 0.0002);
        let width = 1.5 + flat;
        let recenter_width = 2.2 + 0.8 * flat;
        let recenter_peak = 0.38 - 0.02 * flat;
        for z in lo[2]..=hi[2] {
            for y in lo[1]..=hi[1] {
                for x in lo[0]..=hi[0] {
                    let i = (z * v.dims[1] + y) * v.dims[0] + x;
                    // Where a fillet begins the edge gives way to it: gradually, and wholly where
                    // it has changed the distance by a tenth of a step.
                    let changed = (v.guide[i] >> 24) as f32 / 255. / 4.;
                    if v.guide[i] == 0 || changed >= 0.1 {
                        continue;
                    }
                    let cell = [x, y, z];
                    let p = std::array::from_fn(|k| v.origin[k] + v.h * cell[k] as f32);
                    let from_a = add(p, self.a, -1.);
                    let t = (dot(from_a, axis) / length2).clamp(0., 1.);
                    let r = add(from_a, axis, -t);
                    let radius2 = dot(r, r) / (v.h * v.h);
                    if radius2 >= 9. {
                        continue;
                    }
                    let [a, b] = self.normals.map(|n| dot(from_a, n) * self.sign / v.h);
                    let prior = v.dist[i] * self.sign / v.h;
                    // The scalar value alone can match a buried crease or a
                    // different sheet across a slit. Fit only where this wedge
                    // also explains the surrounding signed field.
                    let mut error = (prior - wedge_distance(a, b, self.cosine)).abs();
                    if error >= 0.48 {
                        continue;
                    }
                    if competing_skin {
                        for (k, stride) in [1, v.dims[0], v.dims[0] * v.dims[1]]
                            .into_iter()
                            .enumerate()
                        {
                            let da = self.sign * self.normals[0][k];
                            let db = self.sign * self.normals[1][k];
                            for (j, u, w) in
                                [(i - stride, a - da, b - db), (i + stride, a + da, b + db)]
                            {
                                let target = wedge_distance(u, w, self.cosine);
                                error = error.max((v.dist[j] * self.sign / v.h - target).abs());
                            }
                        }
                    }
                    let agreement = if competing_skin {
                        1. - smoothstep(error / 0.18)
                    } else {
                        1. - smoothstep((error - 0.18) / 0.3)
                    };
                    let left = 1. - smoothstep(changed / 0.1);
                    let w = angle * agreement * left * smoothstep(3. - radius2.sqrt());
                    if w <= 0. {
                        continue;
                    }
                    let claim = updates.entry(i).or_insert(Claim {
                        nearest: (f32::MAX, 0),
                        own: (f32::MAX, 0),
                        distance: v.dist[i],
                    });
                    if radius2 < claim.nearest.0 {
                        claim.nearest = (radius2, self.component);
                    }
                    if radius2 >= claim.own.0 {
                        continue;
                    }
                    // Only where both its sides are seen is the edge one of the
                    // form's own: under another part's clay it would be cut out
                    // of that. (Each side is read a twentieth of a step in, so
                    // that an edge level with another part's face is hidden,
                    // whichever way a hair's move puts it.)
                    let foot = add(self.a, axis, t);
                    if !(0..2).all(|k| {
                        let away = add(self.normals[1 - k], self.normals[k], -self.cosine);
                        let within = add(foot, norm(away), -0.05 * self.sign * v.h);
                        seen(self.facets[k], within)
                    }) {
                        continue;
                    }
                    let separation = (a - b).abs();
                    let rounded = (width - separation).max(0.).powi(2) / (4. * width);
                    let recenter = recenter_peak * (1. - smoothstep(separation / recenter_width));
                    // Lift the middle of the flat-patch fillet together, so
                    // recovering the guide location does not sharpen its crest.
                    let lift = 0.14 * flat * (1. - smoothstep((separation - 1.) / 2.));
                    let fitted = a.max(b) + rounded - recenter - lift;
                    claim.own = (radius2, self.component);
                    claim.distance = (prior + w * (fitted - prior)) * self.sign * v.h;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{EdgeCrease, HexCage};

    #[test]
    fn oblique_flat_crests_stay_straight_and_close_to_the_guide() {
        let cage = HexCage::new(8, &[[0, 1, 2, 3, 4, 5, 6, 7]]).unwrap();
        let mut creases = Vec::new();
        for v in 0..8 {
            for bit in [1, 2, 4] {
                if v & bit == 0 {
                    creases.push(EdgeCrease {
                        vertices: [v, v | bit],
                        weight: 1.,
                    });
                }
            }
        }
        for (half, angles) in [
            ([1.04, 0.108, 0.153], [1.34_f64, 0.63, -0.67]),
            ([0.61, 0.054, 0.046], [-0.35, 0.28, 0.37]),
        ] {
            let [(sa, ca), (sb, cb), (sc, cc)] = angles.map(f64::sin_cos);
            let positions: [[f64; 3]; 8] = std::array::from_fn(|i| {
                let [x, y, z] = std::array::from_fn(|axis| {
                    if (i >> axis) & 1 == 0 {
                        -half[axis]
                    } else {
                        half[axis]
                    }
                });
                let (x, z) = (x * ca + z * sa, z * ca - x * sa);
                let (y, z) = (y * cb - z * sb, y * sb + z * cb);
                [x * cc - y * sc, x * sc + y * cc, z]
            });
            let surface = cage.surface(&positions, &creases, 0.).unwrap();
            let h = surface.voxel_size();
            let points = positions.map(|p| p.map(|x| x as f32));
            for i in [0, 2, 4, 6] {
                let start = points[i];
                let edge = add(points[i + 1], start, -1.);
                let outward = norm(add(
                    norm(add(start, points[i ^ 2], -1.)),
                    norm(add(start, points[i ^ 4], -1.)),
                    1.,
                ));
                let mut min = f32::INFINITY;
                let mut max = f32::NEG_INFINITY;
                let mut sum = 0.;
                for j in 0..220 {
                    let p = add(start, edge, 0.15 + 0.7 * j as f32 / 219.);
                    let (mut inside, mut outside) = (-h, h);
                    for _ in 0..16 {
                        let mid = (inside + outside) * 0.5;
                        if surface.distance(add(p, outward, mid)) < 0. {
                            inside = mid;
                        } else {
                            outside = mid;
                        }
                    }
                    let offset = (inside + outside) / (2. * h);
                    min = min.min(offset);
                    max = max.max(offset);
                    sum += offset;
                }
                assert!(max - min < 0.16, "crest ripple of {} voxels", max - min);
                assert!(
                    (-0.36..-0.12).contains(&(sum / 220.)),
                    "crest offset {}",
                    sum / 220.
                );
            }
        }
    }
}
