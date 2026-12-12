//! Intersect the actual trilinear zero set. Sampling only the ends of a
//! voxel interval misses tangencies and narrow double crossings.
use crate::{Point3, SdfGrid};

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct WorldSurfaceHit {
    pub position: [f64; 3],
    pub distance: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SurfaceHit {
    pub position: Point3,
    /// Distance from the ray origin in model units.
    pub distance: f32,
}

fn value(c: [f64; 4], t: f64) -> f64 {
    ((c[3] * t + c[2]) * t + c[1]) * t + c[0]
}

// Split a cubic at each stationary point. Each remaining interval contains
// at most one isolated zero. A stationary point itself can touch the surface.
fn first_zero(c: [f64; 4], tolerance: f64) -> Option<f64> {
    let [_, d, b, a] = c;
    let (a, b) = (3. * a, 2. * b);
    let mut ends = [1.; 3];
    let mut count = 0;
    let mut retain = |t: f64| {
        if t > 0. && t < 1. {
            ends[count] = t;
            count += 1;
        }
    };
    if a == 0. {
        if b != 0. {
            retain(-d / b);
        }
    } else {
        let disc = b * b - 4. * a * d;
        if disc >= 0. {
            let q = -0.5 * (b + disc.sqrt().copysign(b));
            if q == 0. {
                retain(-b / (2. * a));
            } else {
                retain(q / a);
                retain(d / q);
            }
        }
    }
    ends[..count].sort_unstable_by(f64::total_cmp);
    let mut lo = 0.;
    let mut flo = c[0];
    if flo.abs() <= tolerance {
        return Some(0.);
    }
    for &end in &ends[..=count] {
        let fhi = value(c, end);
        if flo.is_sign_negative() != fhi.is_sign_negative() {
            let mut hi = end;
            for _ in 0..34 {
                let mid = (lo + hi) * 0.5;
                if value(c, mid).is_sign_negative() == flo.is_sign_negative() {
                    lo = mid;
                } else {
                    hi = mid;
                }
            }
            return Some((lo + hi) * 0.5);
        }
        if fhi.abs() <= tolerance {
            return Some(end);
        }
        lo = end;
        flo = fhi;
    }
    None
}

fn cell_zero(f: [f64; 8], p: [f64; 3], step: [f64; 3]) -> Option<f64> {
    if f.iter().all(|&v| v > 0.) || f.iter().all(|&v| v < 0.) {
        return None;
    }
    let [x, y, z] = p;
    let [u, v, w] = step;
    let [ax, ay, az] = [f[1] - f[0], f[2] - f[0], f[4] - f[0]];
    let xy = f[3] - f[1] - f[2] + f[0];
    let xz = f[5] - f[1] - f[4] + f[0];
    let yz = f[6] - f[2] - f[4] + f[0];
    let xyz = f[7] - f[3] - f[5] - f[6] + f[1] + f[2] + f[4] - f[0];
    let c = [
        f[0] + ax * x + ay * y + az * z + xy * x * y + xz * x * z + yz * y * z + xyz * x * y * z,
        u * (ax + xy * y + xz * z + xyz * y * z)
            + v * (ay + xy * x + yz * z + xyz * x * z)
            + w * (az + xz * x + yz * y + xyz * x * y),
        u * v * (xy + xyz * z) + u * w * (xz + xyz * y) + v * w * (yz + xyz * x),
        xyz * u * v * w,
    ];
    let scale = f.iter().fold(0_f64, |sum, &v| sum.max(v.abs()));
    first_zero(c, scale * 2e-13)
}

impl SdfGrid<'_> {
    /// Intersect a ray expressed in double-precision world coordinates.
    pub fn raycast_world(
        &self,
        origin: [f64; 3],
        direction: Point3,
        max_distance: f64,
    ) -> Option<WorldSurfaceHit> {
        if max_distance.is_nan() || max_distance < 0. {
            return None;
        }
        let local = std::array::from_fn(|i| origin[i] - self.frame.origin[i]);
        let (distance, p) = self.trace_interval(local, direction, 0., max_distance)?;
        Some(WorldSurfaceHit {
            position: self.frame.to_world(p),
            distance,
        })
    }
    /// First surface along a local ray, including an exit when the origin lies
    /// inside. Direction is normalized internally. A finite positive limit
    /// or infinity may be supplied. A ray starting on the field returns zero.
    pub fn raycast(
        &self,
        origin: Point3,
        direction: Point3,
        max_distance: f32,
    ) -> Option<SurfaceHit> {
        if max_distance.is_nan() || max_distance < 0. {
            return None;
        }
        let (distance, position) = self.trace_interval(
            origin.map(f64::from),
            direction,
            0.,
            f64::from(max_distance),
        )?;
        Some(SurfaceHit {
            position,
            distance: distance as f32,
        })
    }
    fn trace_interval(
        &self,
        origin: [f64; 3],
        direction: Point3,
        mut enter: f64,
        mut leave: f64,
    ) -> Option<(f64, Point3)> {
        let dims = self.dimensions;
        let length = direction
            .map(f64::from)
            .iter()
            .map(|v| v * v)
            .sum::<f64>()
            .sqrt();
        let h = f64::from(self.spacing);
        if dims.iter().any(|&n| n < 2)
            || dims[0].checked_mul(dims[1])?.checked_mul(dims[2])? != self.distances.len()
            || !h.is_finite()
            || h <= 0.
            || !length.is_finite()
            || length == 0.
            || origin.iter().any(|x| !x.is_finite())
            || self.origin.iter().any(|x| !x.is_finite())
        {
            return None;
        }
        let dir = direction.map(|v| f64::from(v) / length);
        let p: [f64; 3] = std::array::from_fn(|i| (origin[i] - f64::from(self.origin[i])) / h);
        let d = dir.map(|v| v / h);
        for i in 0..3 {
            let last = (dims[i] - 1) as f64;
            if d[i] == 0. {
                if p[i] < 0. || p[i] > last {
                    return None;
                }
            } else {
                let a = -p[i] / d[i];
                let b = (last - p[i]) / d[i];
                enter = enter.max(a.min(b));
                leave = leave.min(a.max(b));
            }
        }
        if enter > leave {
            return None;
        }
        let mut cell: [usize; 3] = std::array::from_fn(|i| {
            let at = p[i] + enter * d[i];
            let n = if d[i] < 0. {
                at.ceil() - 1.
            } else {
                at.floor()
            };
            (n as usize).min(dims[i] - 2)
        });
        let crossing = |i: usize, cell: usize| {
            if d[i] == 0. {
                f64::INFINITY
            } else {
                ((cell + usize::from(d[i] > 0.)) as f64 - p[i]) / d[i]
            }
        };
        let mut next: [f64; 3] = std::array::from_fn(|i| crossing(i, cell[i]));
        let mut t = enter;
        loop {
            let end = next.iter().copied().fold(leave, f64::min).max(t);
            let idx = (cell[2] * dims[1] + cell[1]) * dims[0] + cell[0];
            let f = std::array::from_fn(|j| {
                f64::from(
                    self.distances
                        [idx + (j & 1) + ((j >> 1) & 1) * dims[0] + (j >> 2) * dims[0] * dims[1]],
                )
            });
            let start = std::array::from_fn(|i| (p[i] + d[i] * t - cell[i] as f64).clamp(0., 1.));
            if let Some(u) = cell_zero(f, start, d.map(|v| v * (end - t))) {
                let hit = t + (end - t) * u;
                let point = std::array::from_fn(|i| (origin[i] + dir[i] * hit) as f32);
                return Some((hit, point));
            }
            if end >= leave {
                return None;
            }
            // A corner or edge crossing advances all tied axes at once.
            for i in 0..3 {
                if next[i] <= end {
                    cell[i] = if d[i] > 0. {
                        cell[i] + 1
                    } else {
                        cell[i].checked_sub(1)?
                    };
                    if cell[i] >= dims[i] - 1 {
                        return None;
                    }
                    next[i] = crossing(i, cell[i]);
                }
            }
            t = end;
        }
    }
}

/// Orthographic cursor depth measured toward the viewer from its view plane.
#[no_mangle]
pub extern "C" fn pick_depth(x: f32, y: f32, z: f32, fx: f32, fy: f32, fz: f32) -> f32 {
    crate::SCENE.with_borrow(|s| {
        SdfGrid::from(&s.volume)
            .trace_interval(
                [x, y, z].map(f64::from),
                [-fx, -fy, -fz],
                f64::NEG_INFINITY,
                f64::INFINITY,
            )
            .map_or(f32::NEG_INFINITY, |(t, _)| -t as f32)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn test_grid(f: &[f32]) -> SdfGrid<'_> {
        SdfGrid {
            origin: [0.; 3],
            frame: Default::default(),
            spacing: 1.,
            dimensions: [2; 3],
            distances: f,
        }
    }
    #[test]
    fn inward_exit_limit_scaled_direction_and_boundary() {
        let f = std::array::from_fn::<_, 8, _>(|i| (i & 1) as f32 - 0.25);
        let g = test_grid(&f);
        let a = g.raycast([-1., 0.5, 0.5], [2., 0., 0.], 3.).unwrap();
        assert_eq!(a.position, [0.25, 0.5, 0.5]);
        assert_eq!(a.distance, 1.25);
        assert_eq!(
            g.raycast([0.1, 0.5, 0.5], [1., 0., 0.], 1.)
                .unwrap()
                .position,
            a.position
        );
        assert!(g.raycast([-1., 0.5, 0.5], [1., 0., 0.], 1.).is_none());
        assert!(g.raycast([0., 2., 0.], [1., 0., 0.], 2.).is_none());
        assert!(g.raycast([0.; 3], [0.; 3], f32::INFINITY).is_none());
        assert_eq!(
            g.raycast(a.position, [1., 0., 0.], 0.).unwrap().distance,
            0.
        );
    }
    #[test]
    fn finds_first_of_three_roots_and_stationary_touch() {
        for factors in [[0.25, 0.5, 0.75], [0.5, 0.5, 2.]] {
            let f = std::array::from_fn::<_, 8, _>(|j| {
                (0..3).map(|k| ((j >> k) & 1) as f32 - factors[k]).product()
            });
            let hit = test_grid(&f).raycast([0.; 3], [1.; 3], 4.).unwrap();
            assert!((hit.position[0] - factors[0]).abs() < 1e-6);
        }
    }
}
