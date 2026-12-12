//! Offset a region along its corner normals and check the entire new volume.
//! Each cell corner references either a source vertex (2*i) or its cap (2*i+1).
use super::V;

fn jacobian<T: Into<f64> + Copy>(points: &[[T; 3]; 8], uvw: [f64; 3]) -> f64 {
    let derivatives: [[f64; 3]; 3] = std::array::from_fn(|axis| {
        let bit = 1 << axis;
        let mut d = [0.; 3];
        for i in 0..8 {
            if i & bit != 0 {
                continue;
            }
            let weight: f64 = (0..3)
                .filter(|&j| j != axis)
                .map(|j| {
                    if i & (1 << j) == 0 {
                        1. - uvw[j]
                    } else {
                        uvw[j]
                    }
                })
                .product();
            for (k, component) in d.iter_mut().enumerate() {
                *component += weight * (points[i | bit][k].into() - points[i][k].into());
            }
        }
        d
    });
    let [a, b, c] = derivatives;
    a[0] * (b[1] * c[2] - b[2] * c[1])
        + a[1] * (b[2] * c[0] - b[0] * c[2])
        + a[2] * (b[0] * c[1] - b[1] * c[0])
}

// The determinant of a trilinear map is at most quadratic along each axis.
// Its tensor Bernstein coefficients bound it everywhere inside the cell.
fn positive(coeff: &[f64; 27], eps: f64, level: usize) -> bool {
    if coeff.iter().all(|&c| c > eps) {
        return true;
    }
    if level == 12
        || [0, 2, 6, 8, 18, 20, 24, 26]
            .iter()
            .any(|&k| coeff[k] <= eps)
    {
        return false;
    }
    let stride = [1, 3, 9][level % 3];
    let (mut lo, mut hi) = (*coeff, *coeff);
    for i in (0..27).filter(|i| (i / stride) % 3 == 0) {
        let (j, k) = (i + stride, i + 2 * stride);
        let a = (coeff[i] + coeff[j]) * 0.5;
        let b = (coeff[j] + coeff[k]) * 0.5;
        lo[j] = a;
        lo[k] = (a + b) * 0.5;
        hi[i] = lo[k];
        hi[j] = b;
    }
    positive(&lo, eps, level + 1) && positive(&hi, eps, level + 1)
}

pub(crate) fn oriented<T: Into<f64> + Copy>(points: &[[T; 3]; 8]) -> bool {
    let mut coeff: [f64; 27] =
        std::array::from_fn(|i| jacobian(points, [1, 3, 9].map(|s| (i / s % 3) as f64 * 0.5)));
    for stride in [1, 3, 9] {
        for i in (0..27).filter(|i| (i / stride) % 3 == 0) {
            let j = i + stride;
            coeff[j] = 2. * coeff[j] - (coeff[i] + coeff[j + stride]) * 0.5;
        }
    }
    let eps = coeff.iter().fold(0_f64, |a, x| a.max(x.abs())) * 1e-10;
    positive(&coeff, eps, 0)
}

pub fn solve(data: &mut [f32], n: usize, count: usize, distance: f32) -> bool {
    if !(1..=256).contains(&n)
        || !(1..=64).contains(&count)
        || n * 6 + count * 8 != data.len()
        || !distance.is_finite()
        || distance <= 0.
    {
        return false;
    }
    let (rays, cells) = data.split_at_mut(n * 6);
    let mut positions = Vec::with_capacity(n * 2);
    for ray in rays.as_chunks::<6>().0 {
        let root: V = [ray[0], ray[1], ray[2]];
        let cap: V = std::array::from_fn(|a| root[a] + ray[a + 3] * distance);
        // The SDF triangle routines square cross products of model edges.
        if !root
            .iter()
            .chain(&cap)
            .all(|v| v.abs() < f32::MAX.sqrt().sqrt() * 0.25)
        {
            return false;
        }
        positions.extend([root, cap]);
    }
    for cell in cells.as_chunks::<8>().0 {
        let mut corners = [[0.; 3]; 8];
        for (corner, &value) in corners.iter_mut().zip(cell) {
            if !value.is_finite() || value < 0. || value.fract() != 0. {
                return false;
            }
            let Some(&p) = positions.get(value as usize) else {
                return false;
            };
            *corner = p;
        }
        if !oriented(&corners) {
            return false;
        }
    }
    for (i, ray) in rays.as_chunks_mut::<6>().0.iter_mut().enumerate() {
        ray[..3].copy_from_slice(&positions[2 * i + 1]);
    }
    true
}

/// Largest rim smoothing fraction that retains at least one eighth of every
/// surviving triangle's oriented area in its original tangent plane.
/// Each record contains the two original edges followed by their full changes.
pub fn rim_scale(triangles: &[f32]) -> f32 {
    let cross = |a: [f64; 3], b: [f64; 3]| {
        [
            a[1] * b[2] - a[2] * b[1],
            a[2] * b[0] - a[0] * b[2],
            a[0] * b[1] - a[1] * b[0],
        ]
    };
    let dot = |a: [f64; 3], b: [f64; 3]| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    let mut scale = 1.0_f64;
    for tri in triangles.as_chunks::<12>().0 {
        let [ab, ac, db, dc] = [0, 3, 6, 9].map(|i| std::array::from_fn(|j| f64::from(tri[i + j])));
        let n = cross(ab, ac);
        let area = dot(n, n);
        if area == 0. {
            continue;
        }
        let linear = (dot(n, cross(db, ac)) + dot(n, cross(ab, dc))) / area;
        let quadratic = dot(n, cross(db, dc)) / area;
        let projected_area = |t| 1. + t * (linear + t * quadratic);
        let lowest = if quadratic > 0. {
            (-linear / (2. * quadratic)).clamp(0., scale)
        } else {
            scale
        };
        if projected_area(lowest) < 0.125 {
            let (mut lo, mut hi) = (0., lowest);
            for _ in 0..18 {
                let mid = (lo + hi) * 0.5;
                if projected_area(mid) < 0.125 {
                    hi = mid;
                } else {
                    lo = mid;
                }
            }
            scale = lo;
        }
    }
    scale as f32
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catches_a_fold_between_positive_corners() {
        let p = [
            [-0.8, -0.2, 0.2],
            [1.6, 0.6, 0.0],
            [0.4, 0.4, 0.8],
            [0.6, 1.6, 0.8],
            [-0.6, -0.4, 1.6],
            [1.4, 0.0, 1.0],
            [0.0, 0.4, 0.4],
            [0.4, 1.4, 1.0],
        ];
        for i in 0..8 {
            assert!(jacobian(&p, [1, 2, 4].map(|b| f64::from(i & b != 0))) > 0.);
        }
        assert!(jacobian(&p, [0., 0.5, 0.]) < 0.);
        assert!(!oriented(&p));
    }

    #[test]
    fn evaluates_caps_and_rejects_inversion_without_writing_output() {
        let rays = [
            0., 0., 0., 0., 0., 1., 1., 0., 0., 0., 0., 1., 0., 1., 0., 0., 0., 1., 1., 1., 0., 0.,
            0., 1., 0., 2., 4., 6., 1., 3., 5., 7.,
        ];
        let mut valid = rays;
        assert!(solve(&mut valid, 4, 1, 3.125));
        assert_eq!(&valid[18..21], &[1., 1., 3.125]);
        let mut invalid = rays;
        invalid[23] = -1.;
        let before = invalid;
        assert!(!solve(&mut invalid, 4, 1, 3.125));
        assert_eq!(invalid, before);
    }
}
