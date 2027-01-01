//! Mesh deformers ported from TypeScript with the same results: the Field
//! falloff deformer, the quadratic lattice (FFD) and bilateral symmetry. The
//! matrix helpers reproduce three.js's own formulas term for term.
// Index loops mirror three.js's column/row matrix slots.
#![allow(clippy::needless_range_loop)]
use crate::jsmath;
use std::cell::RefCell;

// --------------------------------------------------------------------------
// three.js arithmetic (column-major elements, as THREE.Matrix4/Matrix3)

pub type Mat4 = [f64; 16];
pub type Mat3 = [f64; 9];
type V3 = [f64; 3];

/// Matrix4.invert (gl-matrix formulation).
pub fn invert4(te: &Mat4) -> Mat4 {
    let [n11, n21, n31, n41, n12, n22, n32, n42, n13, n23, n33, n43, n14, n24, n34, n44] = *te;
    let t1 = n11 * n22 - n21 * n12;
    let t2 = n11 * n32 - n31 * n12;
    let t3 = n11 * n42 - n41 * n12;
    let t4 = n21 * n32 - n31 * n22;
    let t5 = n21 * n42 - n41 * n22;
    let t6 = n31 * n42 - n41 * n32;
    let t7 = n13 * n24 - n23 * n14;
    let t8 = n13 * n34 - n33 * n14;
    let t9 = n13 * n44 - n43 * n14;
    let t10 = n23 * n34 - n33 * n24;
    let t11 = n23 * n44 - n43 * n24;
    let t12 = n33 * n44 - n43 * n34;
    let det = t1 * t12 - t2 * t11 + t3 * t10 + t4 * t9 - t5 * t8 + t6 * t7;
    if det == 0. {
        return [0.; 16];
    }
    let d = 1. / det;
    [
        (n22 * t12 - n32 * t11 + n42 * t10) * d,
        (n31 * t11 - n21 * t12 - n41 * t10) * d,
        (n24 * t6 - n34 * t5 + n44 * t4) * d,
        (n33 * t5 - n23 * t6 - n43 * t4) * d,
        (n32 * t9 - n12 * t12 - n42 * t8) * d,
        (n11 * t12 - n31 * t9 + n41 * t8) * d,
        (n34 * t3 - n14 * t6 - n44 * t2) * d,
        (n13 * t6 - n33 * t3 + n43 * t2) * d,
        (n12 * t11 - n22 * t9 + n42 * t7) * d,
        (n21 * t9 - n11 * t11 - n41 * t7) * d,
        (n14 * t5 - n24 * t3 + n44 * t1) * d,
        (n23 * t3 - n13 * t5 - n43 * t1) * d,
        (n22 * t8 - n12 * t10 - n32 * t7) * d,
        (n11 * t10 - n21 * t8 + n31 * t7) * d,
        (n24 * t2 - n14 * t4 - n34 * t1) * d,
        (n13 * t4 - n23 * t2 + n33 * t1) * d,
    ]
}

/// Matrix3.invert.
fn invert3(te: &Mat3) -> Mat3 {
    let [n11, n21, n31, n12, n22, n32, n13, n23, n33] = *te;
    let t11 = n33 * n22 - n32 * n23;
    let t12 = n32 * n13 - n33 * n12;
    let t13 = n23 * n12 - n22 * n13;
    let det = n11 * t11 + n21 * t12 + n31 * t13;
    if det == 0. {
        return [0.; 9];
    }
    let d = 1. / det;
    [
        t11 * d,
        (n31 * n23 - n33 * n21) * d,
        (n32 * n21 - n31 * n22) * d,
        t12 * d,
        (n33 * n11 - n31 * n13) * d,
        (n31 * n12 - n32 * n11) * d,
        t13 * d,
        (n21 * n13 - n23 * n11) * d,
        (n22 * n11 - n21 * n12) * d,
    ]
}

fn transpose3(m: &Mat3) -> Mat3 {
    [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]]
}

/// Matrix3.determinant.
fn determinant3(te: &Mat3) -> f64 {
    let [a, b, c, d, e, f, g, h, i] = *te;
    a * e * i - a * f * h - b * d * i + b * f * g + c * d * h - c * e * g
}

/// Matrix3.setFromMatrix4: the upper 3x3.
fn upper3(me: &Mat4) -> Mat3 {
    [
        me[0], me[1], me[2], me[4], me[5], me[6], me[8], me[9], me[10],
    ]
}

/// Matrix3.getNormalMatrix.
pub fn normal_matrix(m: &Mat4) -> Mat3 {
    transpose3(&invert3(&upper3(m)))
}

/// Vector3.applyMatrix4.
fn apply4(e: &Mat4, [x, y, z]: V3) -> V3 {
    let w = 1. / (e[3] * x + e[7] * y + e[11] * z + e[15]);
    [
        (e[0] * x + e[4] * y + e[8] * z + e[12]) * w,
        (e[1] * x + e[5] * y + e[9] * z + e[13]) * w,
        (e[2] * x + e[6] * y + e[10] * z + e[14]) * w,
    ]
}

/// Vector3.applyMatrix3.
fn apply3(e: &Mat3, [x, y, z]: V3) -> V3 {
    [
        e[0] * x + e[3] * y + e[6] * z,
        e[1] * x + e[4] * y + e[7] * z,
        e[2] * x + e[5] * y + e[8] * z,
    ]
}

fn length([x, y, z]: V3) -> f64 {
    (x * x + y * y + z * z).sqrt()
}

/// Vector3.normalize: divideScalar(length || 1), i.e. multiply by its reciprocal.
fn normalize(v: V3) -> V3 {
    let l = length(v);
    let s = 1. / if l == 0. || l.is_nan() { 1. } else { l };
    [v[0] * s, v[1] * s, v[2] * s]
}

fn lerp(a: V3, b: V3, t: f64) -> V3 {
    [
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t,
        a[2] + (b[2] - a[2]) * t,
    ]
}

/// Quaternion.setFromEuler with order XYZ, then Matrix4.compose.
fn compose(translation: V3, degrees: V3, scale: V3) -> Mat4 {
    const DEG2RAD: f64 = std::f64::consts::PI / 180.;
    let [x, y, z] = degrees.map(|d| d * DEG2RAD);
    let (c1, c2, c3) = (
        jsmath::cos(x / 2.),
        jsmath::cos(y / 2.),
        jsmath::cos(z / 2.),
    );
    let (s1, s2, s3) = (
        jsmath::sin(x / 2.),
        jsmath::sin(y / 2.),
        jsmath::sin(z / 2.),
    );
    let qx = s1 * c2 * c3 + c1 * s2 * s3;
    let qy = c1 * s2 * c3 - s1 * c2 * s3;
    let qz = c1 * c2 * s3 + s1 * s2 * c3;
    let qw = c1 * c2 * c3 - s1 * s2 * s3;
    let (x2, y2, z2) = (qx + qx, qy + qy, qz + qz);
    let (xx, xy, xz) = (qx * x2, qx * y2, qx * z2);
    let (yy, yz, zz) = (qy * y2, qy * z2, qz * z2);
    let (wx, wy, wz) = (qw * x2, qw * y2, qw * z2);
    let [sx, sy, sz] = scale;
    [
        (1. - (yy + zz)) * sx,
        (xy + wz) * sx,
        (xz - wy) * sx,
        0.,
        (xy - wz) * sy,
        (1. - (xx + zz)) * sy,
        (yz + wx) * sy,
        0.,
        (xz + wy) * sz,
        (yz - wx) * sz,
        (1. - (xx + yy)) * sz,
        0.,
        translation[0],
        translation[1],
        translation[2],
        1.,
    ]
}

fn read(data: &[f32], i: usize) -> V3 {
    [
        data[i * 3] as f64,
        data[i * 3 + 1] as f64,
        data[i * 3 + 2] as f64,
    ]
}
fn write(out: &mut [f32], i: usize, v: V3) {
    out[i * 3] = v[0] as f32;
    out[i * 3 + 1] = v[1] as f32;
    out[i * 3 + 2] = v[2] as f32;
}

// --------------------------------------------------------------------------
// Deformers

/// Normalized Field parameters: radius, strength, translation, rotation in
/// degrees (XYZ order) and scale.
pub struct FieldData {
    pub radius: f64,
    pub strength: f64,
    pub translation: V3,
    pub rotation: V3,
    pub scale: V3,
}

/// Quintic smoothstep: unit at the center, zero value, slope and curvature at the radius.
fn field_weight(distance: f64, radius: f64) -> f64 {
    if !distance.is_finite() || !radius.is_finite() || radius <= 0. || distance >= radius {
        return 0.;
    }
    let t = jsmath::max(0., distance / radius);
    1. - t * t * t * (10. + t * (-15. + 6. * t))
}

/// The Field deformer about its own origin in `frame`. Returns new positions
/// and, when given, normals; None when no point moves.
pub fn field(
    positions: &[f32],
    normals: Option<&[f32]>,
    frame: &Mat4,
    data: &FieldData,
) -> Option<(Vec<f32>, Option<Vec<f32>>)> {
    let count = positions.len() / 3;
    let inverse = invert4(frame);
    let into = normal_matrix(frame);
    let out = normal_matrix(&inverse);
    let transform = compose(data.translation, data.rotation, data.scale);
    let linear = upper3(&transform);
    let mut output = vec![0f32; count * 3];
    let mut shading = normals.map(|_| vec![0f32; count * 3]);
    let mut changed = false;
    for i in 0..count {
        let point = apply4(frame, read(positions, i));
        let distance = length(point);
        let weight = field_weight(distance, data.radius) * data.strength;
        let mut normal = normals.map_or([0.; 3], |n| read(n, i));
        if weight > 0. {
            let moved = apply4(&transform, point);
            let offset = [
                moved[0] - point[0],
                moved[1] - point[1],
                moved[2] - point[2],
            ];
            let t = distance / data.radius;
            let slope = -30. * t * t * ((1. - t) * (1. - t)) / data.radius * data.strength;
            let factor = if distance > 1e-12 {
                slope / distance
            } else {
                0.
            };
            let gradient = [point[0] * factor, point[1] * factor, point[2] * factor];
            // J = I + w(A - I) + (A p + translation - p) outer grad(w).
            let mut jacobian: Mat3 = [1., 0., 0., 0., 1., 0., 0., 0., 1.];
            for column in 0..3 {
                for row in 0..3 {
                    let slot = column * 3 + row;
                    jacobian[slot] += weight * (linear[slot] - (row == column) as u8 as f64)
                        + offset[row] * gradient[column];
                }
            }
            let displaced = [
                point[0] + offset[0] * weight,
                point[1] + offset[1] * weight,
                point[2] + offset[2] * weight,
            ];
            write(&mut output, i, apply4(&inverse, displaced));
            if normals.is_some() && determinant3(&jacobian).abs() > 1e-12 {
                let normal_jacobian = transpose3(&invert3(&jacobian));
                normal = normalize(apply3(
                    &out,
                    apply3(&normal_jacobian, apply3(&into, normal)),
                ));
            }
            changed = changed
                || (offset[0] * offset[0] + offset[1] * offset[1] + offset[2] * offset[2]) * weight
                    > 1e-24;
        } else {
            output[i * 3..i * 3 + 3].copy_from_slice(&positions[i * 3..i * 3 + 3]);
        }
        if let Some(shading) = shading.as_mut() {
            write(shading, i, normal);
        }
    }
    changed.then_some((output, shading))
}

/// The most control points a lattice axis takes.
pub const LATTICE_AXIS_MAX: usize = 6;

/// A lattice axis of `count` control points (1 to LATTICE_AXIS_MAX), at `t`
/// in 0..1: clamped quadratic B-splines, of degree `count - 1` below three
/// points. Returns the first point with weight there, the (up to three)
/// weights from it on, and their slopes in `t`. Three points are the
/// quadratic Bernstein basis, written as it always was, so a 3x3x3 lattice
/// bends exactly as before; more are uniform pieces between knots.
pub fn lattice_axis(count: usize, t: f64) -> (usize, [f64; 3], [f64; 3]) {
    match count {
        0 | 1 => (0, [1., 0., 0.], [0., 0., 0.]),
        2 => (0, [1. - t, t, 0.], [-1., 1., 0.]),
        3 => (
            0,
            [(1. - t) * (1. - t), 2. * t * (1. - t), t * t],
            [-2. * (1. - t), 2. - 4. * t, 2. * t],
        ),
        _ => {
            // Knots 0, 0, 0, 1/m, ..., (m - 1)/m, 1, 1, 1 for m pieces; the
            // piece holding t is knot span s + 2 (The NURBS Book, A2.2).
            let m = (count - 2) as f64;
            let knot = |i: usize| ((i as f64 - 2.) / m).clamp(0., 1.);
            let s = ((t * m).floor().max(0.) as usize).min(count - 3);
            let i = s + 2;
            // Degree one, then two, from the span's knots.
            let (l1, r1) = (t - knot(i), knot(i + 1) - t);
            let one = [r1 / (r1 + l1), l1 / (r1 + l1)];
            let (l2, r2) = (t - knot(i - 1), knot(i + 2) - t);
            let a = one[0] / (r1 + l2);
            let b = one[1] / (r2 + l1);
            let weights = [r1 * a, l2 * a + r2 * b, l1 * b];
            // N'(k, 2) = 2 (N(k, 1) / (u[k+2] - u[k]) - N(k+1, 1) / (u[k+3] - u[k+1])).
            let span = |from: usize, to: usize| {
                let width = knot(to) - knot(from);
                if width > 0. {
                    2. / width
                } else {
                    0.
                }
            };
            let slopes = [
                -one[0] * span(i - 1, i + 1),
                one[0] * span(i - 1, i + 1) - one[1] * span(i, i + 2),
                one[1] * span(i, i + 2),
            ];
            (s, weights, slopes)
        }
    }
}

/// Lattice FFD of the unit cage in `frame`, `divisions` control points along
/// x, y and z (any number; the app takes 1 to LATTICE_AXIS_MAX each), displaced by `offsets` (three values a point, z
/// varying fastest, then y, then x). Returns new positions and normals. A
/// point outside the cage takes the displacement of the nearest point on the
/// cage (as in Blender), so a shape crossing a moved cage face bends
/// continuously instead of tearing there.
pub fn lattice(
    positions: &[f32],
    normals: &[f32],
    frame: &Mat4,
    divisions: [usize; 3],
    offsets: &[f64],
) -> (Vec<f32>, Vec<f32>) {
    let count = positions.len() / 3;
    let inverse = invert4(frame);
    let into = normal_matrix(frame);
    let out = normal_matrix(&inverse);
    let mut output = vec![0f32; count * 3];
    let mut shading = vec![0f32; count * 3];
    let mut first = [0usize; 3];
    let mut basis = [[0f64; 3]; 3];
    let mut derivative = [[0f64; 3]; 3];
    let width = divisions.map(|n| n.clamp(1, 3));
    for v in 0..count {
        let point = apply4(frame, read(positions, v));
        let mut normal = read(normals, v);
        let extent = jsmath::max(jsmath::max(point[0].abs(), point[1].abs()), point[2].abs());
        let inside = extent <= 0.500001;
        for a in 0..3 {
            let unclamped = point[a] + 0.5;
            let t = jsmath::clamp(unclamped, 0., 1.);
            let (start, weights, slopes) = lattice_axis(divisions[a], t);
            first[a] = start;
            basis[a] = weights;
            // Beyond a face the displacement no longer changes along this axis.
            derivative[a] = if inside || unclamped == t {
                slopes
            } else {
                [0., 0., 0.]
            };
        }
        let mut delta = [0f64; 3];
        let mut jacobian: Mat3 = [1., 0., 0., 0., 1., 0., 0., 0., 1.];
        for x in 0..width[0] {
            for y in 0..width[1] {
                for z in 0..width[2] {
                    let i = ((first[0] + x) * divisions[1] + first[1] + y) * divisions[2]
                        + first[2]
                        + z;
                    let weight = basis[0][x] * basis[1][y] * basis[2][z];
                    for axis in 0..3 {
                        delta[axis] += offsets[i * 3 + axis] * weight;
                    }
                    let weights = [
                        derivative[0][x] * basis[1][y] * basis[2][z],
                        basis[0][x] * derivative[1][y] * basis[2][z],
                        basis[0][x] * basis[1][y] * derivative[2][z],
                    ];
                    for column in 0..3 {
                        for row in 0..3 {
                            jacobian[column * 3 + row] += offsets[i * 3 + row] * weights[column];
                        }
                    }
                }
            }
        }
        if !inside && delta == [0., 0., 0.] {
            // Outside and not moved: keep the exact input.
            output[v * 3..v * 3 + 3].copy_from_slice(&positions[v * 3..v * 3 + 3]);
        } else {
            let moved = [
                point[0] + delta[0],
                point[1] + delta[1],
                point[2] + delta[2],
            ];
            write(&mut output, v, apply4(&inverse, moved));
            // A collapsed Jacobian has no unique normal; keep the source normal.
            if determinant3(&jacobian).abs() > 1e-12 {
                let normal_jacobian = transpose3(&invert3(&jacobian));
                normal = normalize(apply3(
                    &out,
                    apply3(&normal_jacobian, apply3(&into, normal)),
                ));
            }
        }
        write(&mut shading, v, normal);
    }
    (output, shading)
}

/// The least-squares change of basis along one lattice axis, from `from`
/// control points to `to` (a `to` x `from` matrix, row major): the new
/// points' displacements that bend this axis as closely as the old ones did.
/// Integrated exactly (three Gauss points on every piece of both bases).
fn axis_refit(from: usize, to: usize) -> Vec<f64> {
    let breaks = |count: usize| -> Vec<f64> {
        let pieces = count.saturating_sub(2).max(1);
        (0..=pieces).map(|k| k as f64 / pieces as f64).collect()
    };
    let mut cuts: Vec<f64> = breaks(from).into_iter().chain(breaks(to)).collect();
    cuts.sort_by(|a, b| a.partial_cmp(b).unwrap());
    cuts.dedup_by(|a, b| (*a - *b).abs() < 1e-12);
    let nodes = [-(0.6f64).sqrt(), 0., (0.6f64).sqrt()];
    let gauss = [5. / 9., 8. / 9., 5. / 9.];
    let full = |count: usize, t: f64| {
        let (start, weights, _) = lattice_axis(count, t);
        let mut row = vec![0f64; count];
        for (k, w) in weights.iter().enumerate().take(count.min(3)) {
            row[start + k] = *w;
        }
        row
    };
    let mut gram = vec![0f64; to * to];
    let mut cross = vec![0f64; to * from];
    for piece in cuts.windows(2) {
        let (a, b) = (piece[0], piece[1]);
        for (node, weight) in nodes.iter().zip(gauss) {
            let t = (a + b) / 2. + (b - a) / 2. * node;
            let w = weight * (b - a) / 2.;
            let (new, old) = (full(to, t), full(from, t));
            for i in 0..to {
                for j in 0..to {
                    gram[i * to + j] += w * new[i] * new[j];
                }
                for j in 0..from {
                    cross[i * from + j] += w * new[i] * old[j];
                }
            }
        }
    }
    // Solve gram * result = cross (symmetric positive definite): elimination
    // with partial pivoting, all `from` columns at once.
    let mut result = cross;
    for c in 0..to {
        let pivot = (c..to)
            .max_by(|&a, &b| {
                gram[a * to + c]
                    .abs()
                    .partial_cmp(&gram[b * to + c].abs())
                    .unwrap()
            })
            .unwrap();
        for k in 0..to {
            gram.swap(c * to + k, pivot * to + k);
        }
        for k in 0..from {
            result.swap(c * from + k, pivot * from + k);
        }
        let d = gram[c * to + c];
        for r in 0..to {
            if r == c {
                continue;
            }
            let f = gram[r * to + c] / d;
            if f == 0. {
                continue;
            }
            for k in 0..to {
                gram[r * to + k] -= f * gram[c * to + k];
            }
            for k in 0..from {
                result[r * from + k] -= f * result[c * from + k];
            }
        }
    }
    for r in 0..to {
        let d = gram[r * to + r];
        for k in 0..from {
            result[r * from + k] /= d;
        }
    }
    result
}

/// Displacements for a lattice of `to` points a side that bend as closely as
/// `offsets` did on `from` (least squares, one axis after another). Exact
/// whenever the new pieces hold the old (3 to any more; 2 to any more).
pub fn lattice_refit(from: [usize; 3], offsets: &[f64], to: [usize; 3]) -> Vec<f64> {
    let mut current = offsets.to_vec();
    let mut shape = from;
    for axis in 0..3 {
        let matrix = axis_refit(shape[axis], to[axis]);
        let mut next_shape = shape;
        next_shape[axis] = to[axis];
        let mut next = vec![0f64; next_shape.iter().product::<usize>() * 3];
        let index = |s: [usize; 3], p: [usize; 3]| ((p[0] * s[1] + p[1]) * s[2] + p[2]) * 3;
        for x in 0..next_shape[0] {
            for y in 0..next_shape[1] {
                for z in 0..next_shape[2] {
                    let target = [x, y, z];
                    let out = index(next_shape, target);
                    for j in 0..shape[axis] {
                        let mut source = target;
                        source[axis] = j;
                        let w = matrix[target[axis] * shape[axis] + j];
                        let at = index(shape, source);
                        for c in 0..3 {
                            next[out + c] += w * current[at + c];
                        }
                    }
                }
            }
        }
        current = next;
        shape = next_shape;
    }
    current
}

/// Clip triangles to local +X in `frame`, then reflect them across the local
/// YZ plane: one bilateral surface, no caps or welding.
///
/// `near` is 0 for a surface that may be open, an import's: it is cut at the
/// plane, and a corner or a face that lies in the plane stays there, once.
///
/// Above 0 the surface is a body's own, closed, and comes out closed, for it
/// may be printed. It is cut `near` inside the plane (in the frame's units, a
/// small part of the step it was sampled at), and the cut's edge is drawn out
/// onto the plane:
/// - What lies in the plane but for a hair is the wall between the body and its
///   mirror image, and goes; so the two are one, whichever side of the plane
///   the mesher put its corners.
/// - A body that only touches the plane, along an edge or at a point, is joined
///   to its image by a thin neck, where two bodies would share an edge.
/// - What becomes of a corner or an edge hangs on its place alone, so all the
///   triangles that share it agree, those of another shape of the form too.
///
/// No triangle is left out for being thin: the thinnest close the gaps between
/// their neighbours, and an export takes them out with care (stl.rs).
pub fn symmetry(
    positions: &[f32],
    normals: &[f32],
    index: Option<&[u32]>,
    frame: &Mat4,
    near: f64,
) -> (Vec<f32>, Vec<f32>) {
    let inverse = invert4(frame);
    let into = normal_matrix(frame);
    let out = normal_matrix(&inverse);
    let mut points: Vec<f32> = Vec::new();
    let mut shading: Vec<f32> = Vec::new();
    let closed = near > 0.;
    // How far from the plane a corner still counts as on it.
    let on = if closed { near } else { 1e-7 };
    let vertex = |i: usize| -> (V3, V3) {
        (
            apply4(frame, read(positions, i)),
            normalize(apply3(&into, read(normals, i))),
        )
    };
    let mut emit = |vertices: &[(V3, V3); 3], mirror: bool| {
        let order = if mirror { [0, 2, 1] } else { [0, 1, 2] };
        let moved = order.map(|k| {
            let (mut p, mut n) = vertices[k];
            if mirror {
                p[0] *= -1.;
                n[0] *= -1.;
            }
            (
                apply4(&inverse, p).map(|v| v as f32),
                normalize(apply3(&out, n)).map(|v| v as f32),
            )
        });
        // (With two corners in one place its other two sides are one, and nothing opens as it goes.)
        if moved[0].0 == moved[1].0 || moved[1].0 == moved[2].0 || moved[2].0 == moved[0].0 {
            return;
        }
        for (p, n) in moved {
            points.extend(p);
            shading.extend(n);
        }
    };
    let count = index.map_or(positions.len() / 3, |i| i.len());
    let mut t = 0;
    while t + 2 < count {
        let triangle = [0, 1, 2].map(|k| vertex(index.map_or(t + k, |i| i[t + k] as usize)));
        t += 3;
        if triangle.iter().flat_map(|(p, _)| p).any(|v| !v.is_finite()) {
            continue;
        }
        // (A sheet in the plane is its own mirror image.)
        if !closed && triangle.iter().all(|(p, _)| p[0].abs() <= on) {
            emit(&triangle, false);
            continue;
        }
        let mut clipped: Vec<(V3, V3)> = Vec::new();
        for e in 0..3 {
            let (a, b) = (triangle[e], triangle[(e + 1) % 3]);
            if a.0[0] > on {
                clipped.push(a);
            }
            if (a.0[0] > on) == (b.0[0] > on) {
                continue;
            }
            // Where this edge is cut, worked out from its end that stays, whichever of its two triangles asks.
            let (a, b) = if a.0[0] > on { (a, b) } else { (b, a) };
            let share = if closed {
                (a.0[0] - near) / (a.0[0] - b.0[0])
            } else if b.0[0] >= -on {
                1.
            } else {
                a.0[0] / (a.0[0] - b.0[0])
            };
            let (mut point, normal) = if share >= 1. {
                b
            } else {
                (lerp(a.0, b.0, share), normalize(lerp(a.1, b.1, share)))
            };
            point[0] = 0.;
            clipped.push((point, normal));
        }
        for i in 1..clipped.len().saturating_sub(1) {
            let vertices = [clipped[0], clipped[i], clipped[i + 1]];
            emit(&vertices, false);
            emit(&vertices, true);
        }
    }
    (points, shading)
}

// --------------------------------------------------------------------------
// C ABI

thread_local! {
    static DEFORMED: RefCell<(Vec<f32>, Vec<f32>)> = const { RefCell::new((Vec::new(), Vec::new())) };
}

fn keep(positions: Vec<f32>, normals: Vec<f32>) -> isize {
    let length = positions.len() as isize;
    DEFORMED.with(|stored| *stored.borrow_mut() = (positions, normals));
    length
}

unsafe fn matrix(pointer: *const f64) -> Mat4 {
    std::slice::from_raw_parts(pointer, 16).try_into().unwrap()
}

/// Field deformer over `count` vertices; `normals` may be null. `params` holds
/// radius, strength, translation (3), rotation in degrees (3) and scale (3).
/// Returns the position float count, 0 when nothing moved; read the result
/// with `nv_deformed`.
///
/// # Safety
/// Buffers must hold `count * 3` floats, `frame` 16 and `params` 11 doubles.
#[no_mangle]
pub unsafe extern "C" fn nv_field_deform(
    positions: *const f32,
    normals: *const f32,
    count: usize,
    frame: *const f64,
    params: *const f64,
) -> isize {
    let p = std::slice::from_raw_parts(params, 11);
    let data = FieldData {
        radius: p[0],
        strength: p[1],
        translation: [p[2], p[3], p[4]],
        rotation: [p[5], p[6], p[7]],
        scale: [p[8], p[9], p[10]],
    };
    let normals = if normals.is_null() {
        None
    } else {
        Some(std::slice::from_raw_parts(normals, count * 3))
    };
    match field(
        std::slice::from_raw_parts(positions, count * 3),
        normals,
        &matrix(frame),
        &data,
    ) {
        Some((output, shading)) => keep(output, shading.unwrap_or_default()),
        None => 0,
    }
}

/// The control points a lattice export takes: each axis 1 to
/// LATTICE_AXIS_MAX (0 or more counts as the nearest).
fn divisions_of(x: usize, y: usize, z: usize) -> [usize; 3] {
    [x, y, z].map(|n| n.clamp(1, LATTICE_AXIS_MAX))
}

/// Lattice deformer over `count` vertices, `x` by `y` by `z` control points.
///
/// # Safety
/// Buffers must hold `count * 3` floats, `frame` 16 and `offsets` 3 doubles a
/// control point.
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn nv_lattice_deform(
    positions: *const f32,
    normals: *const f32,
    count: usize,
    frame: *const f64,
    offsets: *const f64,
    x: usize,
    y: usize,
    z: usize,
) -> isize {
    let divisions = divisions_of(x, y, z);
    let (output, shading) = lattice(
        std::slice::from_raw_parts(positions, count * 3),
        std::slice::from_raw_parts(normals, count * 3),
        &matrix(frame),
        divisions,
        std::slice::from_raw_parts(offsets, divisions.iter().product::<usize>() * 3),
    );
    keep(output, shading)
}

/// `lattice_refit` into `output`: displacements for `to_x` by `to_y` by
/// `to_z` points from `offsets` on `from_x` by `from_y` by `from_z`.
///
/// # Safety
/// `offsets` must hold 3 doubles an old point and `output` 3 a new one.
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn nv_lattice_refit(
    from_x: usize,
    from_y: usize,
    from_z: usize,
    offsets: *const f64,
    to_x: usize,
    to_y: usize,
    to_z: usize,
    output: *mut f64,
) {
    let (from, to) = (
        divisions_of(from_x, from_y, from_z),
        divisions_of(to_x, to_y, to_z),
    );
    let refit = lattice_refit(
        from,
        std::slice::from_raw_parts(offsets, from.iter().product::<usize>() * 3),
        to,
    );
    std::slice::from_raw_parts_mut(output, refit.len()).copy_from_slice(&refit);
}

/// Bilateral symmetry over `count` vertices and an optional index list (`symmetry`).
///
/// # Safety
/// Buffers must hold `count * 3` floats, `index` `index_count` u32 (or be null) and `frame` 16 doubles.
#[no_mangle]
pub unsafe extern "C" fn nv_symmetry(
    positions: *const f32,
    normals: *const f32,
    count: usize,
    index: *const u32,
    index_count: usize,
    frame: *const f64,
    near: f64,
) -> isize {
    let index = if index.is_null() {
        None
    } else {
        Some(std::slice::from_raw_parts(index, index_count))
    };
    let (output, shading) = symmetry(
        std::slice::from_raw_parts(positions, count * 3),
        std::slice::from_raw_parts(normals, count * 3),
        index,
        &matrix(frame),
        near,
    );
    keep(output, shading)
}

/// Copy the last deformation out: positions and normals (same length). Null
/// normals leave them out; null positions release both uncopied.
///
/// # Safety
/// Each output must hold the float count the deformer returned, or be null.
#[no_mangle]
pub unsafe extern "C" fn nv_deformed(positions: *mut f32, normals: *mut f32) {
    DEFORMED.with(|stored| {
        let (output, shading) = std::mem::take(&mut *stored.borrow_mut());
        if positions.is_null() {
            return;
        }
        std::ptr::copy_nonoverlapping(output.as_ptr(), positions, output.len());
        if !normals.is_null() {
            std::ptr::copy_nonoverlapping(shading.as_ptr(), normals, shading.len());
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    // The 3x3x3 lattice as it was before lattices took other sizes.
    fn old_lattice(
        positions: &[f32],
        normals: &[f32],
        frame: &Mat4,
        offsets: &[f64],
    ) -> (Vec<f32>, Vec<f32>) {
        let count = positions.len() / 3;
        let inverse = invert4(frame);
        let into = normal_matrix(frame);
        let out = normal_matrix(&inverse);
        let mut output = vec![0f32; count * 3];
        let mut shading = vec![0f32; count * 3];
        let mut basis = [[0f64; 3]; 3];
        let mut derivative = [[0f64; 3]; 3];
        for v in 0..count {
            let point = apply4(frame, read(positions, v));
            let mut normal = read(normals, v);
            let extent = jsmath::max(jsmath::max(point[0].abs(), point[1].abs()), point[2].abs());
            let inside = extent <= 0.500001;
            for a in 0..3 {
                let unclamped = point[a] + 0.5;
                let t = jsmath::clamp(unclamped, 0., 1.);
                basis[a] = [(1. - t) * (1. - t), 2. * t * (1. - t), t * t];
                // Beyond a face the displacement no longer changes along this axis.
                derivative[a] = if inside || unclamped == t {
                    [-2. * (1. - t), 2. - 4. * t, 2. * t]
                } else {
                    [0., 0., 0.]
                };
            }
            let mut delta = [0f64; 3];
            let mut jacobian: Mat3 = [1., 0., 0., 0., 1., 0., 0., 0., 1.];
            for i in 0..27 {
                let (x, y, z) = (i / 9, (i / 3) % 3, i % 3);
                let weight = basis[0][x] * basis[1][y] * basis[2][z];
                for axis in 0..3 {
                    delta[axis] += offsets[i * 3 + axis] * weight;
                }
                let weights = [
                    derivative[0][x] * basis[1][y] * basis[2][z],
                    basis[0][x] * derivative[1][y] * basis[2][z],
                    basis[0][x] * basis[1][y] * derivative[2][z],
                ];
                for column in 0..3 {
                    for row in 0..3 {
                        jacobian[column * 3 + row] += offsets[i * 3 + row] * weights[column];
                    }
                }
            }
            if !inside && delta == [0., 0., 0.] {
                // Outside and not moved: keep the exact input.
                output[v * 3..v * 3 + 3].copy_from_slice(&positions[v * 3..v * 3 + 3]);
            } else {
                let moved = [
                    point[0] + delta[0],
                    point[1] + delta[1],
                    point[2] + delta[2],
                ];
                write(&mut output, v, apply4(&inverse, moved));
                // A collapsed Jacobian has no unique normal; keep the source normal.
                if determinant3(&jacobian).abs() > 1e-12 {
                    let normal_jacobian = transpose3(&invert3(&jacobian));
                    normal = normalize(apply3(
                        &out,
                        apply3(&normal_jacobian, apply3(&into, normal)),
                    ));
                }
            }
            write(&mut shading, v, normal);
        }
        (output, shading)
    }

    // A small xorshift for repeatable random cases.
    struct Random(u64);
    impl Random {
        fn next(&mut self) -> f64 {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 7;
            self.0 ^= self.0 << 17;
            (self.0 >> 11) as f64 / (1u64 << 53) as f64
        }
        fn range(&mut self, lo: f64, hi: f64) -> f64 {
            lo + (hi - lo) * self.next()
        }
    }
    // A rotated, scaled, moved cage frame and points around (some outside) it.
    fn case(random: &mut Random, count: usize) -> (Mat4, Vec<f32>, Vec<f32>) {
        let frame = invert4(&compose(
            [
                random.range(-1., 1.),
                random.range(-1., 1.),
                random.range(-1., 1.),
            ],
            [
                random.range(-90., 90.),
                random.range(-90., 90.),
                random.range(-90., 90.),
            ],
            [
                random.range(1., 3.),
                random.range(1., 3.),
                random.range(1., 3.),
            ],
        ));
        let positions: Vec<f32> = (0..count * 3)
            .map(|_| random.range(-2.5, 2.5) as f32)
            .collect();
        let normals: Vec<f32> = (0..count)
            .flat_map(|_| {
                let n = normalize([
                    random.range(-1., 1.),
                    random.range(-1., 1.),
                    random.range(-1., 1.),
                ]);
                [n[0] as f32, n[1] as f32, n[2] as f32]
            })
            .collect();
        (frame, positions, normals)
    }

    #[test]
    fn a_three_point_lattice_bends_exactly_as_before() {
        let mut random = Random(0x9e37_79b9_7f4a_7c15);
        for _ in 0..20 {
            let (frame, positions, normals) = case(&mut random, 200);
            let offsets: Vec<f64> = (0..81).map(|_| random.range(-0.4, 0.4)).collect();
            let (a, an) = lattice(&positions, &normals, &frame, [3, 3, 3], &offsets);
            let (b, bn) = old_lattice(&positions, &normals, &frame, &offsets);
            assert!(
                a.iter().zip(&b).all(|(x, y)| x.to_bits() == y.to_bits()),
                "positions bit for bit"
            );
            assert!(
                an.iter().zip(&bn).all(|(x, y)| x.to_bits() == y.to_bits()),
                "normals bit for bit"
            );
        }
    }

    #[test]
    fn every_axis_size_weighs_points_positively_summing_to_one_with_true_slopes() {
        let mut random = Random(7);
        for count in 1..=LATTICE_AXIS_MAX {
            for _ in 0..400 {
                let t = random.next();
                let (first, weights, slopes) = lattice_axis(count, t);
                let width = count.min(3);
                assert!(
                    first + width <= count,
                    "{count}: points {first}.. within the axis"
                );
                assert!(
                    weights[..width].iter().all(|&w| w >= -1e-15),
                    "{count} at {t}: {weights:?}"
                );
                assert!(
                    (weights[..width].iter().sum::<f64>() - 1.).abs() < 1e-12,
                    "{count} at {t}: they sum to one"
                );
                // The slopes, against the weights a little either side (away from knots).
                let h = 1e-6;
                if count < 2
                    || ((t * (count.max(3) - 2) as f64).fract() - 0.5).abs() > 0.49
                    || t < h
                    || t > 1. - h
                {
                    continue;
                }
                let weigh = |t: f64| {
                    let (start, w, _) = lattice_axis(count, t);
                    let mut row = vec![0f64; count];
                    row[start..start + width].copy_from_slice(&w[..width]);
                    row
                };
                let (above, below) = (weigh(t + h), weigh(t - h));
                for k in 0..width {
                    let numeric = (above[first + k] - below[first + k]) / (2. * h);
                    assert!(
                        (numeric - slopes[k]).abs() < 1e-5,
                        "{count} at {t}: slope {k} {} against {numeric}",
                        slopes[k]
                    );
                }
            }
        }
    }

    #[test]
    fn a_six_point_axis_bends_only_near_the_point_moved() {
        let identity: Mat4 = [
            1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1.,
        ];
        let mut offsets = vec![0f64; 6 * 3];
        offsets[3 * 3 + 1] = 0.3; // the fourth point, up
        let xs: Vec<f32> = (0..=40)
            .flat_map(|i| [i as f32 / 40. - 0.5, 0., 0.])
            .collect();
        let normals: Vec<f32> = (0..=40).flat_map(|_| [0f32, 1., 0.]).collect();
        let (moved, _) = lattice(&xs, &normals, &identity, [6, 1, 1], &offsets);
        // Four pieces: its B-spline spans t 0.25 to 1 (x -0.25 to 0.5) and
        // peaks at 0.75 at its rest point, t 0.625 (x 0.125).
        for i in 0..=40 {
            let (x, lift) = (xs[i * 3], moved[i * 3 + 1]);
            if (x as f64) < -0.25 - 1e-6 {
                assert_eq!(lift, 0., "x {x}: beyond its three pieces, untouched");
            }
        }
        assert!(
            (moved[25 * 3 + 1] - 0.3 * 0.75).abs() < 1e-6,
            "its rest point rises by its peak weight"
        );
    }

    #[test]
    fn refitting_to_more_points_keeps_the_bend_and_back_recovers_the_points() {
        let mut random = Random(99);
        let check = |from: [usize; 3], to: [usize; 3], random: &mut Random| {
            let count = from.iter().product::<usize>() * 3;
            let offsets: Vec<f64> = (0..count).map(|_| random.range(-0.3, 0.3)).collect();
            let refit = lattice_refit(from, &offsets, to);
            assert_eq!(refit.len(), to.iter().product::<usize>() * 3);
            let (frame, positions, normals) = case(random, 300);
            let (a, _) = lattice(&positions, &normals, &frame, from, &offsets);
            let (b, _) = lattice(&positions, &normals, &frame, to, &refit);
            let worst = a
                .iter()
                .zip(&b)
                .map(|(x, y)| (x - y).abs())
                .fold(0f32, f32::max);
            assert!(worst < 1e-5, "{from:?} to {to:?}: moved {worst}");
            let back = lattice_refit(to, &refit, from);
            let error = back
                .iter()
                .zip(&offsets)
                .map(|(x, y)| (x - y).abs())
                .fold(0., f64::max);
            assert!(error < 1e-9, "{from:?} to {to:?} and back: {error}");
        };
        for (from, to) in [
            ([3, 3, 3], [5, 6, 4]),
            ([2, 3, 1], [4, 5, 2]),
            ([1, 2, 3], [6, 6, 6]),
            ([4, 4, 4], [6, 6, 6]),
            ([3, 3, 3], [3, 3, 3]),
        ] {
            check(from, to, &mut random);
        }
        // Fewer points: as close as they can, and unchanged by fitting again.
        let offsets: Vec<f64> = (0..5 * 5 * 5 * 3)
            .map(|_| random.range(-0.3, 0.3))
            .collect();
        let fewer = lattice_refit([5, 5, 5], &offsets, [3, 3, 3]);
        let again = lattice_refit([3, 3, 3], &fewer, [3, 3, 3]);
        assert!(fewer.iter().zip(&again).all(|(x, y)| (x - y).abs() < 1e-12));
        // A translation stays one at any size.
        let shift: Vec<f64> = (0..5 * 4 * 3 * 3)
            .map(|i| [0.1, -0.2, 0.3][i % 3])
            .collect();
        let refit = lattice_refit([5, 4, 3], &shift, [2, 6, 1]);
        assert!(refit.chunks(3).all(|p| (p[0] - 0.1).abs() < 1e-12
            && (p[1] + 0.2).abs() < 1e-12
            && (p[2] - 0.3).abs() < 1e-12));
    }

    #[test]
    fn inverse_and_normal_matrix_of_a_scaled_translation() {
        let m: Mat4 = [
            2., 0., 0., 0., 0., 4., 0., 0., 0., 0., 8., 0., 1., 2., 3., 1.,
        ];
        let inverse = invert4(&m);
        let p = apply4(&inverse, apply4(&m, [0.3, -0.2, 0.7]));
        assert!(
            (p[0] - 0.3).abs() < 1e-12 && (p[1] + 0.2).abs() < 1e-12 && (p[2] - 0.7).abs() < 1e-12
        );
        let n = normal_matrix(&m);
        assert_eq!([n[0], n[4], n[8]], [0.5, 0.25, 0.125]);
    }

    #[test]
    fn identity_field_moves_nothing_and_symmetry_mirrors() {
        let identity: Mat4 = [
            1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1.,
        ];
        let positions = [0.1f32, 0., 0., 0.2, 0.1, 0., 0.1, 0.2, 0.];
        let normals = [0f32, 0., 1., 0., 0., 1., 0., 0., 1.];
        let still = FieldData {
            radius: 1.,
            strength: 1.,
            translation: [0.; 3],
            rotation: [0.; 3],
            scale: [1.; 3],
        };
        assert!(field(&positions, Some(&normals), &identity, &still).is_none());
        let (points, _) = symmetry(&positions, &normals, None, &identity, 0.);
        assert_eq!(points.len(), 18);
        assert_eq!(points[9], -0.1);
    }

    /// The triangles of a body of `rings` rows of `around` corners and two tips, each where `place` puts that of a ball
    /// of radius 1 about the middle, tips along y: closed, its triangles sharing their corners to the last bit.
    fn body(rings: usize, around: usize, place: &mut dyn FnMut(V3) -> V3) -> Vec<f32> {
        let mut at = |ring: usize, turn: usize| {
            let (down, about) = (
                std::f64::consts::PI * ring as f64 / (rings + 1) as f64,
                std::f64::consts::TAU * turn as f64 / around as f64,
            );
            let wide = down.sin();
            place([wide * about.cos(), down.cos(), wide * about.sin()]).map(|v| v as f32)
        };
        let (top, foot) = (at(0, 0), at(rings + 1, 0));
        let rows: Vec<Vec<[f32; 3]>> = (1..=rings)
            .map(|ring| (0..around).map(|turn| at(ring, turn)).collect())
            .collect();
        let mut out = Vec::new();
        for turn in 0..around {
            let next = (turn + 1) % around;
            out.extend([top, rows[0][next], rows[0][turn]]);
            out.extend([foot, rows[rings - 1][turn], rows[rings - 1][next]]);
            for pair in rows.windows(2) {
                out.extend([pair[0][turn], pair[0][next], pair[1][turn]]);
                out.extend([pair[1][turn], pair[0][next], pair[1][next]]);
            }
        }
        out.concat()
    }

    /// How many edges of these triangles are not met by another running the other way, corner for corner to the last bit.
    fn unmet(points: &[f32]) -> usize {
        let mut edges = std::collections::HashMap::new();
        for triangle in points.chunks(9) {
            // (Minus nothing is nothing.)
            let corner = |k: usize| [0, 1, 2].map(|a| (triangle[k * 3 + a] + 0.).to_bits());
            for k in 0..3 {
                let (a, b) = (corner(k), corner((k + 1) % 3));
                *edges
                    .entry(if a < b { (a, b) } else { (b, a) })
                    .or_insert(0) += if a < b { 1 } else { -1 };
            }
        }
        edges.values().filter(|&&n| n != 0).count()
    }

    // (Wrong versions seen to fail here: the thinnest triangles left out, as until 31 December; the cut's point worked out
    // from whichever end its triangle comes to first; a face in the plane kept; the cut in the plane itself.)
    #[test]
    fn a_closed_body_is_closed_still_when_it_is_mirrored_wherever_its_corners_lie() {
        let identity: Mat4 = [
            1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1.,
        ];
        // Turned, 25 times as large, and far from the middle.
        let turned: Mat4 = [
            0.032, 0.024, 0., 0., -0.0144, 0.0192, 0.032, 0., 0.0192, -0.0256, 0.024, 0., 3.7,
            -2.1, 5.3, 1.,
        ];
        let near = 0.002;
        let mut state = 7u32;
        let mut chance = |most: usize| {
            state = state.wrapping_mul(1664525).wrapping_add(1013904223);
            (state >> 8) as usize % most
        };
        let (mut cut, mut tried) = (0, 0);
        for frame in [&identity, &turned] {
            let world = invert4(frame);
            for middle in [-1.2, -0.4, 0., 0.3, 0.999, 1., 1.002, 1.2] {
                for _ in 0..12 {
                    // Of the corners near the plane some lie on it, on the cut, a hair to one side of either, or behind it.
                    let positions = body(7, 12, &mut |[x, y, z]| {
                        let x = x + middle;
                        let beside = [
                            0.,
                            near,
                            -near,
                            1e-9,
                            -1e-9,
                            near + 1e-9,
                            near - 1e-9,
                            1e-12,
                            near * 1.5,
                            -0.3,
                        ];
                        let x = if x.abs() < 0.3 && chance(3) > 0 {
                            beside[chance(beside.len())]
                        } else {
                            x
                        };
                        apply4(&world, [x, y, z])
                    });
                    assert_eq!(unmet(&positions), 0, "as it is made");
                    let normals = vec![1.; positions.len()];
                    let (points, _) = symmetry(&positions, &normals, None, frame, near);
                    assert_eq!(unmet(&points), 0, "its middle {middle} from the plane");
                    let on_plane = |corner: &[f32]| {
                        apply4(frame, [0, 1, 2].map(|a| f64::from(corner[a])))[0].abs() < 1e-6
                    };
                    // No wall is left between it and its image: no face has all its corners in the plane but for a hair.
                    assert!(!points
                        .chunks(9)
                        .any(|triangle| triangle.chunks(3).all(on_plane) && area(triangle) > 1e-9));
                    cut += usize::from(points.chunks(3).any(on_plane));
                    tried += 1;
                }
            }
        }
        assert!(cut > tried / 2, "{cut} of {tried} reach the plane");
    }

    fn area(triangle: &[f32]) -> f64 {
        let at = |k: usize| [0, 1, 2].map(|a| f64::from(triangle[k * 3 + a]));
        let (a, b, c) = (at(0), at(1), at(2));
        let (u, w) = (
            [0, 1, 2].map(|k| b[k] - a[k]),
            [0, 1, 2].map(|k| c[k] - a[k]),
        );
        let cross = [
            u[1] * w[2] - u[2] * w[1],
            u[2] * w[0] - u[0] * w[2],
            u[0] * w[1] - u[1] * w[0],
        ];
        cross.iter().map(|v| v * v).sum::<f64>().sqrt() / 2.
    }

    #[test]
    fn a_body_that_only_touches_the_plane_is_joined_to_its_image_by_a_neck() {
        let identity: Mat4 = [
            1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1.,
        ];
        // (Four around, two of them on the x axis: one corner touches the plane.)
        let positions = body(3, 4, &mut |[x, y, z]| [x + 1., y, z]);
        let normals = vec![1.; positions.len()];
        let on_plane = |points: &[f32]| {
            let mut found: Vec<[u32; 3]> = (points.chunks(3).filter(|p| p[0] == 0.))
                .map(|p| [0, 1, 2].map(|a| (p[a] + 0.).to_bits()))
                .collect();
            found.sort_unstable();
            found.dedup();
            found.len()
        };
        let (joined, _) = symmetry(&positions, &normals, None, &identity, 0.01);
        assert_eq!(
            (unmet(&joined), on_plane(&joined)),
            (0, 6),
            "a neck, its edge of six corners"
        );
        // An import is mirrored as it is: the two share the corner.
        let (touching, _) = symmetry(&positions, &normals, None, &identity, 0.);
        assert_eq!((unmet(&touching), on_plane(&touching)), (0, 1));
        assert_eq!(touching.len(), 2 * positions.len());
    }
}

/// Copies of a mesh, one per transform (16 doubles each): positions by the
/// transform, normals by its normal matrix, normalized. Indexed meshes keep
/// their topology with reversed winding for mirrored copies; unindexed ones
/// swap the last two corners of each triangle instead. Returns positions,
/// normals (empty when absent) and indices (empty when unindexed).
pub fn array(
    positions: &[f32],
    normals: Option<&[f32]>,
    index: Option<&[u32]>,
    transforms: &[Mat4],
) -> (Vec<f32>, Vec<f32>, Vec<u32>) {
    let count = positions.len() / 3;
    let corners = index.map_or(count, |i| i.len());
    let mut output = vec![0f32; transforms.len() * count * 3];
    let mut shading = normals.map_or(Vec::new(), |_| vec![0f32; output.len()]);
    let mut indices = index.map_or(Vec::new(), |_| vec![0u32; transforms.len() * corners]);
    for (copy, transform) in transforms.iter().enumerate() {
        let normal_matrix = normal_matrix(transform);
        let mirrored = determinant4(transform) < 0.;
        let base = copy * count;
        for vertex in 0..count {
            let corner = vertex % 3;
            let source = if index.is_none() && mirrored && corner > 0 {
                if corner == 1 {
                    vertex + 1
                } else {
                    vertex - 1
                }
            } else {
                vertex
            };
            write(
                &mut output,
                base + vertex,
                apply4(transform, read(positions, source)),
            );
            if let Some(normals) = normals {
                write(
                    &mut shading,
                    base + vertex,
                    normalize(apply3(&normal_matrix, read(normals, source))),
                );
            }
        }
        if let Some(index) = index {
            for corner in 0..corners {
                let vertex = corner % 3;
                let ordered = if mirrored && vertex > 0 {
                    if vertex == 1 {
                        corner + 1
                    } else {
                        corner - 1
                    }
                } else {
                    corner
                };
                indices[copy * corners + corner] = (base as u32) + index[ordered];
            }
        }
    }
    (output, shading, indices)
}

/// Matrix4.determinant.
pub fn determinant4(te: &Mat4) -> f64 {
    let (n11, n12, n13, n14) = (te[0], te[4], te[8], te[12]);
    let (n21, n22, n23, n24) = (te[1], te[5], te[9], te[13]);
    let (n31, n32, n33, n34) = (te[2], te[6], te[10], te[14]);
    let (n41, n42, n43, n44) = (te[3], te[7], te[11], te[15]);
    let t11 = n23 * n34 - n24 * n33;
    let t12 = n22 * n34 - n24 * n32;
    let t13 = n22 * n33 - n23 * n32;
    let t21 = n21 * n34 - n24 * n31;
    let t22 = n21 * n33 - n23 * n31;
    let t23 = n21 * n32 - n22 * n31;
    n11 * (n42 * t11 - n43 * t12 + n44 * t13) - n12 * (n41 * t11 - n43 * t21 + n44 * t22)
        + n13 * (n41 * t12 - n42 * t21 + n44 * t23)
        - n14 * (n41 * t13 - n42 * t22 + n43 * t23)
}

thread_local! {
    static ARRAY_INDICES: RefCell<Vec<u32>> = const { RefCell::new(Vec::new()) };
}

/// Array copies (see `array`); `normals` and `index` may be null. Returns
/// the position float count; read positions and normals with `nv_deformed`
/// and indices with `nv_array_indices`.
///
/// # Safety
/// Buffers must hold `count * 3` floats, `index_count` u32 and `copies * 16` doubles.
#[no_mangle]
pub unsafe extern "C" fn nv_array(
    positions: *const f32,
    normals: *const f32,
    count: usize,
    index: *const u32,
    index_count: usize,
    transforms: *const f64,
    copies: usize,
) -> isize {
    let normals = if normals.is_null() {
        None
    } else {
        Some(std::slice::from_raw_parts(normals, count * 3))
    };
    let index = if index.is_null() {
        None
    } else {
        Some(std::slice::from_raw_parts(index, index_count))
    };
    let transforms: Vec<Mat4> = std::slice::from_raw_parts(transforms, copies * 16)
        .as_chunks::<16>()
        .0
        .to_vec();
    let (output, shading, indices) = array(
        std::slice::from_raw_parts(positions, count * 3),
        normals,
        index,
        &transforms,
    );
    ARRAY_INDICES.with(|stored| *stored.borrow_mut() = indices);
    keep(output, shading)
}

/// Take the indices of the last `nv_array` call; a null `output` releases them uncopied.
///
/// # Safety
/// `output` must hold the index count of the last `nv_array` call, or be null.
#[no_mangle]
pub unsafe extern "C" fn nv_array_indices(output: *mut u32) {
    ARRAY_INDICES.with(|stored| {
        let indices = std::mem::take(&mut *stored.borrow_mut());
        if !output.is_null() {
            std::ptr::copy_nonoverlapping(indices.as_ptr(), output, indices.len());
        }
    });
}
