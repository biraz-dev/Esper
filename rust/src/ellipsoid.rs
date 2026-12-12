//! The distance to an ellipsoid: src/sdf-primitives.ts ellipsoidEvaluator,
//! operation for operation (which says how it works), in single precision
//! for the mesher (sdf.rs) and double for the grid kernel (field.rs), whose
//! values are then the page's own to the bit.

macro_rules! ellipsoid {
    ($name:ident, $t:ty) => {
        /// The signed distance from `p` to the ellipsoid with semi-axes `e`
        /// about the origin: never above the true distance in size, and
        /// within a thousandth of it.
        pub fn $name(p: [$t; 3], e: [$t; 3]) -> $t {
            // The positive root x of x² (A + k x) = P, A = D - k, nearly: the
            // least of three bounds right of it, then one Halley step in k x.
            fn cubic(p: $t, d: $t, k: $t) -> $t {
                let k = k.max(1e-30);
                let a = d - k;
                let ik = 1. / k;
                let s2 = (p * ik).sqrt().sqrt();
                let s3 = s2.sqrt();
                let s4 = s3.sqrt();
                let mut x = (-a * ik).max(0.) + s2 * s3.max(s4);
                if a > 1e-12 {
                    x = x.min((p / a).sqrt());
                }
                let f11 = 2. * d + k;
                if f11 > 1e-12 {
                    x = x.min(1. + (p - d) / f11);
                }
                x = x.min(1e15);
                let xi = k * x;
                let e = a + xi;
                let f = xi * xi * e - p * k * k;
                let f1 = xi * (2. * e + xi);
                let f2 = 2. * e + 4. * xi;
                let f1f1 = f1 * f1;
                (xi - 2. * f * f1 / (2. * f1f1 - f * f2).max(f1f1).max(1e-37)) * ik
            }
            let m = e[0].min(e[1]).min(e[2]);
            let m2 = m * m;
            let delta = e.map(|axis| (axis - m) * (axis + m));
            let dmax = delta[0].max(delta[1]).max(delta[2]);
            let inverse = e.map(|axis| 1. / axis);
            let p = p.map(|value| value.abs());
            let z = [0, 1, 2].map(|i| p[i] * inverse[i]);
            let s0 = z[0] * z[0] + z[1] * z[1] + z[2] * z[2];
            let v = [0, 1, 2].map(|i| z[i] * inverse[i]);
            let t0 = v[0] * v[0] + v[1] * v[1] + v[2] * v[2];
            let k0 = s0.sqrt();
            let inside = s0 < 1.;
            let g = [0, 1, 2].map(|i| e[i] * p[i]);
            // The root lies between these: at or below m² inside, above it outside.
            let mut lo = (g[0] - delta[0])
                .max(g[1] - delta[1])
                .max(g[2] - delta[2])
                .max(1e-10 * m2);
            let mut hi = m2;
            if !inside {
                lo = lo.max(m2);
                hi = g[0] + g[1] + g[2];
            }
            hi = hi.max(lo);
            // From the surface's own multiplier, a step that stops short of the root.
            let mut u = (m2 + (s0 / t0.max(1e-30)).max(m2) * (k0 - 1.))
                .max(lo)
                .min(hi);
            let mut n = 0;
            let (r, s, t) = loop {
                let r = delta.map(|d| 1. / (u + d));
                let w = [0, 1, 2].map(|i| g[i] * r[i]);
                let sq = w.map(|value| value * value);
                let tq = [0, 1, 2].map(|i| sq[i] * r[i]);
                let s = sq[0] + sq[1] + sq[2];
                let t = tq[0] + tq[1] + tq[2];
                if n == 2 {
                    break (r, s, t);
                }
                n += 1;
                // The terms nearest their poles are solved for as one pole (a
                // cubic), the rest by their tangent.
                let step = (s / t.max(1e-30)).max(u) * (s.sqrt() - 1.);
                let near = 6. * step.max(0.);
                let o = r.map(|value| (near * value).min(1.));
                let f = o.map(|value| 1. - value);
                let pole = o[0] * sq[0] + o[1] * sq[1] + o[2] * sq[2];
                let pole_slope = o[0] * tq[0] + o[1] * tq[1] + o[2] * tq[2];
                let rest = f[0] * sq[0] + f[1] * sq[1] + f[2] * sq[2];
                let rest_slope = f[0] * tq[0] + f[1] * tq[1] + f[2] * tq[2];
                let vk = (pole / pole_slope.max(1e-30)).max(u).min(u + dmax);
                u = (u + (cubic(pole, 1. - rest, 2. * rest_slope * vk) - 1.) * vk)
                    .max(u + step)
                    .max(lo)
                    .min(hi);
            };
            // The dual value at u, with what its curve gains to the right;
            // never below the field of the ball scaled by its least axis.
            let over = (s - 1.).max(0.);
            let q = (u - m2) * (p[0] * p[0] * r[0] + p[1] * p[1] * r[1] + p[2] * p[2] * r[2] - 1.)
                + over * over / (4. * t.max(1e-30));
            let d = q.max(0.).sqrt().max((k0 - 1.).abs() * m);
            if inside {
                -d
            } else {
                d
            }
        }
    };
}

ellipsoid!(distance, f32);
ellipsoid!(distance_double, f64);

#[cfg(test)]
mod tests {
    use super::*;

    /// The true distance, by bisection on the nearest point's multiplier
    /// (outside, where the root is single), in double precision.
    fn outside(p: [f64; 3], e: [f64; 3]) -> f64 {
        let y = p.map(f64::abs);
        let f = |t: f64| {
            (0..3)
                .map(|i| (e[i] * y[i] / (t + e[i] * e[i])).powi(2))
                .sum::<f64>()
                - 1.
        };
        let (mut a, mut b) = (0., (0..3).map(|i| e[i] * y[i]).sum::<f64>() + 1.);
        for _ in 0..200 {
            let middle = (a + b) / 2.;
            if f(middle) > 0. {
                a = middle;
            } else {
                b = middle;
            }
        }
        (0..3)
            .map(|i| (y[i] - e[i] * e[i] * y[i] / (a + e[i] * e[i])).powi(2))
            .sum::<f64>()
            .sqrt()
    }

    #[test]
    fn an_ellipsoids_distance_is_true_outside_and_never_over() {
        let mut seed = 5u32;
        let mut random = || {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            seed as f64 / 4294967296.
        };
        for e in [[1.5, 0.75, 1.], [1., 1.2, 1.], [1., 1., 0.4], [3., 0.3, 1.]] {
            for _ in 0..2000 {
                let p = e.map(|axis| (random() * 2. - 1.) * axis * 2.);
                if (0..3).map(|i| (p[i] / e[i]).powi(2)).sum::<f64>() <= 1. {
                    continue;
                }
                let (truth, double) = (outside(p, e), distance_double(p, e));
                assert!(double <= truth * (1. + 1e-9) + 1e-12, "{p:?} {e:?}");
                assert!(double >= truth * (1. - 1e-4) - 1e-12, "{p:?} {e:?}");
                let single = distance(p.map(|v| v as f32), e.map(|v| v as f32)) as f64;
                assert!((single - truth).abs() <= 1e-4 * truth + 2e-6, "{p:?} {e:?}");
            }
        }
    }

    #[test]
    fn an_ellipsoids_depth_is_exact_on_its_axes_and_at_its_centre() {
        let e = [1.5, 0.75, 1.];
        assert_eq!(distance_double([0., 0., 0.], e), -0.75);
        assert_eq!(distance([0., 0., 0.], [1.5, 0.75, 1.]), -0.75);
        // Along the short axis the nearest point is its pole.
        assert!((distance_double([0., 0.5, 0.], e) + 0.25).abs() < 1e-12);
        assert!((distance_double([0., 2., 0.], e) - 1.25).abs() < 1e-12);
        assert!((distance_double([4., 0., 0.], e) - 2.5).abs() < 1e-9);
        // A ball's is its own.
        assert!((distance_double([0.3, 0.4, 1.2], [2., 2., 2.]) + 0.7).abs() < 1e-12);
        for p in [[1e9, 3., 2.], [0., 0., 1e-30], [1.5, 0., 0.]] {
            assert!(distance(p, [1.5, 0.75, 1.]).is_finite());
        }
    }
}
