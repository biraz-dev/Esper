//! The smooth surface a flat triangle stands for. A cage's surface is sampled as flat triangles
//! that share smooth normals at their corners; read to the flat triangles, a round form shows
//! every one of them as a tile. The nearest point stays the flat triangle's, but the distance is
//! read to the surface that bends through the corners along their normals (Phong tessellation at
//! a half, which is exact for a parabola).
use super::{add, dot, sq, sub, Triangle, Volume, V};
use crate::{norm, GuideTriangle};

/// How a point stands to a triangle's smooth surface.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Bent {
    /// The distance along `normal`: more than nothing outside, less inside.
    pub distance: f32,
    /// The smooth surface's normal at `point`, of length one.
    pub normal: V,
    /// The place on the smooth surface that answers to the flat triangle's nearest point.
    #[cfg_attr(not(test), allow(dead_code))]
    pub point: V,
}

/// Reads `p` to the smooth surface of `triangle`, whose corners' normals (split at a sharp edge)
/// are `guide`'s. Where the three normals are the facet's own, it is the flat distance, to the bit.
pub(crate) fn bent(p: V, triangle: &Triangle, guide: &GuideTriangle) -> Bent {
    let (weights, foot) = foot(p, triangle, guide);
    bent_at(p, weights, foot, triangle, guide)
}

/// The same from the flat triangle's nearest point, once `foot` has found it.
pub(super) fn bent_at(p: V, w: V, foot: V, triangle: &Triangle, guide: &GuideTriangle) -> Bent {
    if guide.planar {
        return Bent {
            distance: dot(sub(p, triangle.p[0]), triangle.n),
            normal: triangle.n,
            point: foot,
        };
    }
    let mut lift = [0.; 3];
    let mut sum = [0.; 3];
    for ((&corner, &normal), &weight) in triangle.p.iter().zip(&guide.normals).zip(&w) {
        let above = dot(sub(corner, foot), normal);
        lift = add(lift, normal, 0.5 * weight * above);
        sum = add(sum, normal, weight);
    }
    let normal = norm(sum);
    let point = add(foot, lift, 1.);
    Bent {
        distance: dot(sub(p, point), normal),
        normal,
        point,
    }
}

/// The nearest point of the flat triangle to `p`, and the weights of its corners there.
pub(super) fn foot(p: V, triangle: &Triangle, guide: &GuideTriangle) -> (V, V) {
    let mut best = f32::MAX;
    let mut found = ([0.; 3], [0.; 3]);
    for i in 0..3 {
        let d = sub(p, triangle.p[i]);
        if dot(d, triangle.inward[i]) >= 0. {
            continue;
        }
        let t = (dot(triangle.edge[i], d) * triangle.inv_len[i]).clamp(0., 1.);
        let away = add(d, triangle.edge[i], -t);
        let far = sq(away);
        if far < best {
            best = far;
            let mut weights = [0.; 3];
            weights[i] = 1. - t;
            weights[(i + 1) % 3] = t;
            found = (weights, sub(p, away));
        }
    }
    if best < f32::MAX {
        return found;
    }
    let d = sub(p, guide.origin);
    let (u, v) = (dot(d, guide.du), dot(d, guide.dv));
    let height = dot(sub(p, triangle.p[0]), triangle.n);
    ([1. - u - v, u, v], add(p, triangle.n, -height))
}

/// Reads the plain form's distances, near the skin that is seen, to its smooth surface.
///
/// (Between a node and its nearest triangle lies no other, so the node's winding says whether that
/// triangle is seen: air outside it, clay inside. A skin buried in the clay, or turned inside out,
/// keeps its flat distances, for its sides are not the form's.)
pub(super) fn smooth(
    vol: &mut Volume,
    tris: &[Triangle],
    guides: &[GuideTriangle],
    winding: &[i16],
) {
    if guides.len() != tris.len() {
        return;
    }
    let [nx, ny, _] = vol.dims;
    for (i, &winding) in winding.iter().enumerate() {
        let id = (vol.guide[i] & 0x00ff_ffff) as usize;
        if id == 0 || guides[id - 1].planar || !(0..=1).contains(&winding) {
            continue;
        }
        let (t, guide) = (&tris[id - 1], &guides[id - 1]);
        let p = vol.world(i % nx, i / nx % ny, i / (nx * ny));
        if (dot(sub(p, t.p[0]), t.n) < 0.) != (winding == 1) {
            continue;
        }
        let (weights, foot) = foot(p, t, guide);
        let smooth = bent_at(p, weights, foot, t, guide);
        // Round a sharp edge the way to the surface is not along its normal, and there the flat
        // distance is the true one.
        let away = sub(p, foot);
        let flat = sq(away).sqrt().max(f32::MIN_POSITIVE);
        let keep = ((dot(away, smooth.normal).abs() / flat - 0.5) / 0.4).clamp(0., 1.);
        let d = vol.dist[i];
        if (smooth.distance - d).abs() < 0.8 * vol.h {
            vol.dist[i] = d + keep * keep * (3. - 2. * keep) * (smooth.distance - d);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // A triangle with its corners on a ball of radius 1, about a tenth of a unit across, and the
    // same with its own normal at every corner.
    fn on_a_ball(flat: bool) -> (Triangle, GuideTriangle) {
        let p = [[0., 0.], [0.11, 0.01], [0.04, 0.09]].map(|[x, y]: [f32; 2]| {
            let z = (1. - x * x - y * y).sqrt();
            [x, y, z]
        });
        let mut row = [0.; 10];
        for (i, v) in p.iter().flatten().enumerate() {
            row[i + 1] = *v;
        }
        let triangle = Triangle::new(&row);
        let mut guide = GuideTriangle::from_samples(&row)[0].clone();
        (guide.normals, guide.planar) = if flat {
            ([triangle.n; 3], true)
        } else {
            (p, false)
        };
        (triangle, guide)
    }
    #[test]
    fn a_flat_facet_keeps_its_flat_distance_and_a_round_one_reads_its_ball() {
        let (triangle, planar) = on_a_ball(true);
        let (_, round) = on_a_ball(false);
        let (mut flat, mut smooth) = (0f32, 0f32);
        for i in 0..125 {
            let [u, v, up] = [i % 5, i / 5 % 5, i / 25].map(|v| v as f32 / 4.);
            let (u, v) = if u + v > 1. { (1. - u, 1. - v) } else { (u, v) };
            let on = add(
                add(triangle.p[0], sub(triangle.p[1], triangle.p[0]), u),
                sub(triangle.p[2], triangle.p[0]),
                v,
            );
            let p = add(on, triangle.n, 0.1 * up - 0.05);
            let height = dot(sub(p, triangle.p[0]), triangle.n);
            assert_eq!(
                bent(p, &triangle, &planar).distance.to_bits(),
                height.to_bits()
            );
            let read = bent(p, &triangle, &round);
            let ball = sq(p).sqrt() - 1.;
            flat = flat.max((height - ball).abs());
            smooth = smooth.max((read.distance - ball).abs());
            assert!((sq(read.normal).sqrt() - 1.).abs() < 1e-6);
            assert!(
                (sq(read.point).sqrt() - 1.).abs() < 1.5e-4,
                "the place is on the ball"
            );
        }
        // The facet's middle lies 0.0016 under the ball.
        assert!(
            flat > 1.2e-3 && smooth < 1.5e-4,
            "flat {flat}, smooth {smooth}"
        );
    }
}
