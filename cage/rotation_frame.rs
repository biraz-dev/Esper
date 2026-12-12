//! Fit each rotating cell to a local rigid frame before restoring its volume.
//! A weighted turn otherwise shears neighboring cross-sections past one another.
use super::{Constraint, Point};
use crate::hexahedron::{cross, dot, sub};
type Matrix = [Point; 3]; // columns
fn add(a: Point, b: Point, k: f64) -> Point {
    std::array::from_fn(|i| a[i] + k * b[i])
}
fn multiply(m: Matrix, p: Point) -> Point {
    std::array::from_fn(|i| m[0][i] * p[0] + m[1][i] * p[1] + m[2][i] * p[2])
}
fn jacobian(p: &[Point; 8]) -> Matrix {
    [1, 2, 4].map(|bit| {
        let mut edge = [0.; 3];
        for i in 0..8 {
            if i & bit == 0 {
                edge = add(edge, sub(p[i | bit], p[i]), 0.25);
            }
        }
        edge
    })
}
fn inverse_transpose(m: Matrix) -> Option<Matrix> {
    let dual = [cross(m[1], m[2]), cross(m[2], m[0]), cross(m[0], m[1])];
    let det = dot(m[0], dual[0]);
    (det.is_finite() && det > 0.).then(|| dual.map(|v| v.map(|x| x / det)))
}
fn centered(points: [Point; 8]) -> [Point; 8] {
    let local = points.map(|p| sub(p, points[0]));
    let center = std::array::from_fn(|a| local.iter().map(|p| p[a] * 0.125).sum());
    local.map(|p| sub(p, center))
}
// Scaled Newton iteration gives the closest rigid rotation to a local
// deformation gradient. Reflections and singular frames have no usable fit.
fn polar_rotation(mut deformation: Matrix) -> Option<Matrix> {
    let frobenius_squared = |m: Matrix| m.iter().map(|&v| dot(v, v)).sum::<f64>();
    for _ in 0..4 {
        let reciprocal = inverse_transpose(deformation)?;
        let scale = (frobenius_squared(reciprocal) / frobenius_squared(deformation))
            .sqrt()
            .sqrt();
        if !scale.is_finite() || scale <= 0. {
            return None;
        }
        deformation = std::array::from_fn(|i| {
            std::array::from_fn(|j| 0.5 * (scale * deformation[i][j] + reciprocal[i][j] / scale))
        });
    }
    Some(deformation)
}
struct Frame {
    ids: [usize; 8],
    arms: [Point; 8],
    reciprocal: Matrix,
}
pub(super) fn align(
    source: &[Point],
    cells: &[Constraint],
    mobility: &[f64],
    authored: &[Point],
    budget: &[f64],
) -> Vec<Point> {
    let n = source.len();
    let mut frames = Vec::new();
    let mut current = authored.to_vec();
    let mut count = vec![0u32; n];
    for cell in cells {
        let ids = cell.ids;
        let arms = centered(ids.map(|i| source[i]));
        if let Some(reciprocal) = inverse_transpose(jacobian(&arms)) {
            for &i in &ids {
                count[i] += 1;
            }
            frames.push(Frame {
                ids,
                arms,
                reciprocal,
            });
        }
    }
    let mut offsets = vec![[0.; 3]; n];
    // Average local rigid fits at shared corners, tethering each free control
    // to the artist's requested arc. All cells read the same pose per sweep.
    for _ in 0..10 {
        offsets.fill([0.; 3]);
        for f in &frames {
            let posed = centered(f.ids.map(|i| current[i]));
            let posed_axes = jacobian(&posed);
            let deformation =
                std::array::from_fn(|a| multiply(posed_axes, f.reciprocal.map(|col| col[a])));
            let Some(rot) = polar_rotation(deformation) else {
                continue;
            };
            for (k, &i) in f.ids.iter().enumerate() {
                offsets[i] = add(offsets[i], sub(multiply(rot, f.arms[k]), posed[k]), 1.);
            }
        }
        for i in 0..n {
            let m = mobility[i];
            if m <= 0. || count[i] == 0 {
                continue;
            }
            let delta = add(
                sub(current[i], authored[i]),
                offsets[i],
                0.9 * m / f64::from(count[i]),
            )
            .map(|x| x * 0.93);
            let len = dot(delta, delta).sqrt();
            let gain = if len > budget[i] { budget[i] / len } else { 1. };
            current[i] = add(authored[i], delta, gain);
        }
    }
    current
}
