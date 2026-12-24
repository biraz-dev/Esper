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
