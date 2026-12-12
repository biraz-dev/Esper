//! Evaluate the Catmull–Clark position, tangent and preceding-step masks.
use super::{
    add, mean, norm, position, smooth, Id, LimitPoint, LimitSample, ParentVertex, RefinementPoint,
    Row, SmoothMask, V,
};
use crate::cross;

impl RefinementPoint {
    pub(super) fn point(&self, rows: &[Row], values: &[V], neighbor_pool: &[[Id; 2]]) -> V {
        match self {
            &Self::Sample(c) => position(&rows[c / 3], c % 3),
            &Self::Mean(ids) => mean(ids.map(|v| values[v])),
            Self::Smooth {
                p,
                neighbors,
                scale,
            } => {
                let at = values[*p];
                let mut sum = [0.; 3];
                for &[e, f] in &neighbor_pool[neighbors.clone()] {
                    sum = add(
                        add(sum, add(values[e], at, -1.), 1.),
                        add(values[f], at, -1.),
                        1.,
                    );
                }
                add(at, sum, *scale)
            }
        }
    }
}
impl LimitSample {
    pub(super) fn eval(&self, points: &[V]) -> LimitPoint {
        match self {
            &Self::Regular { p, e, d } => {
                regular_limit(points[p], e.map(|i| points[i]), d.map(|i| points[i]))
            }
            Self::Extraordinary { p, basis, scale } => {
                let p = points[*p];
                let mut sum = [0.; 3];
                let mut u = [0.; 3];
                let mut v = [0.; 3];
                for &(e, d, w) in basis {
                    let e = add(points[e], p, -1.);
                    let d = add(points[d], p, -1.);
                    sum = add(add(sum, e, 4.), d, 1.);
                    u = add(add(u, e, w[0]), d, w[2]);
                    v = add(add(v, e, w[1]), d, w[3]);
                }
                LimitPoint {
                    p: add(p, sum, *scale),
                    n: norm(cross(u, v)),
                }
            }
        }
    }
}
// Invert an ordinary subdivision step around a closed fan. At valence
// three the vertex equation is singular, so recover it from a neighbor and
// the edge identity P0 + P1 = 4 E' - F0' - F1'.
impl ParentVertex {
    pub(super) fn eval(&self, points: &[V], old: &[[f64; 3]], term_pool: &[[Id; 2]]) -> [f64; 3] {
        let d = |i: Id| points[i].map(f64::from);
        match self {
            Self::Solve { p, terms, scale } => {
                let at = d(*p);
                let mut s = [0.; 3];
                for &[mid, face] in &term_pool[terms.clone()] {
                    let m = d(mid);
                    let f = d(face);
                    for k in 0..3 {
                        s[k] += 4. * (m[k] - at[k]) - (f[k] - at[k]);
                    }
                }
                std::array::from_fn(|k| at[k] - s[k] * scale)
            }
            &Self::Borrow {
                other,
                mid,
                centers,
            } => {
                let m = d(mid);
                let [a, b] = centers.map(d);
                std::array::from_fn(|k| 4. * m[k] - a[k] - b[k] - old[other][k])
            }
        }
    }
}
// A smooth parent reproduces its center and all four edge points. A finite
// residual identifies a semi-sharp crease or arbitrary fitted detail.
impl SmoothMask {
    pub(super) fn confidence(&self, points: &[V], previous: &[[f64; 3]]) -> f32 {
        let p = self.old.map(|i| previous[i]);
        let center = points[self.center].map(f64::from);
        let mut extent = 0_f64;
        let mut residual = 0_f64;
        for k in 0..3 {
            let size = p
                .iter()
                .map(|v| (v[k] - center[k]).abs())
                .fold(0., f64::max);
            extent = extent.max(size);
            let magnitude = p.iter().map(|v| v[k].abs()).fold(center[k].abs(), f64::max);
            let roundoff = 16. * f64::from(f32::EPSILON) * magnitude;
            let mean = 0.25 * (p[0][k] + p[1][k] + p[2][k] + p[3][k]);
            residual = residual.max((mean - center[k]).abs() - roundoff);
            for j in 0..4 {
                let mid = f64::from(points[self.mid[j]][k]);
                let other = f64::from(points[self.neighbor[j]][k]);
                let edge = 4. * mid - center[k] - other;
                residual = residual.max((p[j][k] + p[(j + 1) % 4][k] - edge).abs() - roundoff);
            }
        }
        if extent <= 0. {
            return 0.;
        }
        // Semi-sharp creases enter the last subdivision step continuously.
        // Fade their contribution in proportion to the actual change in the
        // edge mask. An exact smooth mask retains its full tangent plane.
        1. - smooth((residual / (0.10 * extent)) as f32)
    }
}

fn regular_limit(p: V, edges: [V; 4], diagonals: [V; 4]) -> LimitPoint {
    let e = edges.map(|v| add(v, p, -1.));
    let d = diagonals.map(|v| add(v, p, -1.));
    let sum = std::array::from_fn(|k| {
        e.iter().map(|v| 4. * v[k]).sum::<f32>() + d.iter().map(|v| v[k]).sum::<f32>()
    });
    let u =
        std::array::from_fn(|k| 4. * (e[0][k] - e[2][k]) + d[0][k] - d[1][k] - d[2][k] + d[3][k]);
    let v =
        std::array::from_fn(|k| 4. * (e[1][k] - e[3][k]) + d[0][k] + d[1][k] - d[2][k] - d[3][k]);
    LimitPoint {
        p: add(p, sum, 1. / 36.),
        n: norm(cross(u, v)),
    }
}
