//! Sharp edges and corners for meshed distance fields: feature-sensitive
//! surface extraction (Kobbelt, Botsch, Schwanecke and Seidel, 2001),
//! applied to the marching-tetrahedra output of `sdf::triangulate_with`.
//!
//! Marching tetrahedra places every vertex on a lattice edge, so a crease
//! between two faces (a cylinder's rim, a hard cut) is cut off inside every
//! cell it passes, a little differently in each: a ratty chamfer. Here:
//!
//! 1. Cells whose vertices' normals disagree are examined, and so are cells
//!    beside them whose patch strays from the true surface (a face clipping
//!    a corner of the cell without crossing its edges). On a field lattice,
//!    whose vertices were placed by linear interpolation, vertices off the
//!    exact surface mark their cells too. Only these cells and two layers
//!    around them are read at all, so smooth surfaces cost little.
//! 2. Each vertex there moves to the field's exact zero along its lattice
//!    edge, and takes the exact normal (Hermite data). A vertex decided by a
//!    stored volume grid keeps its place: the grid is only an estimate.
//! 3. A cell is a crease or corner when its normals form two or three tight
//!    groups and the field's gradient truly jumps across the fitted point. A
//!    tight but smooth curve, such as a blend's fillet, is left alone.
//! 4. The point that best fits the cell's tangent planes (on the crease, or
//!    at the corner) becomes the patch's centre: a fan around it, or, where
//!    the patch is not star-shaped from it, each side's half laid flat on
//!    its own face. The patch keeps its boundary, so the mesh stays closed.
//!    A crease or corner passing just beside the cell, through a neighbour
//!    the mesher left empty, keeps its point there on the true feature.
//! 5. Edges between fans flip to join their crease points; an edge across
//!    the crease into a cell without one is split where the crease crosses
//!    it; a vertex between two unjoined crease points slides onto the
//!    crease. Creases then run along the feature instead of zigzagging.
//! 6. On a field lattice, a cell left as it was can still hold a vertex the
//!    mesher put off the surface: on a lattice edge whose two samples
//!    different terms decide (a stored volume one, a cutter the other), its
//!    straight line between them lands on neither. Such a vertex moves to
//!    the exact zero too, so the cells beside a crease keep no ledge.
//!
//! Every change is checked: triangles stay solid in f32, facing out, and far
//! from needle-thin, or the cell is left as the mesher made it. Nothing
//! depends on hash map order, so the output is deterministic.
//!
//! Each patch reads what the ones decided before it moved, so the order of
//! decisions matters. For primitives they are decided slab by slab: slabs of
//! `SLAB_LAYERS` cell layers along z, every other slab first, each in cell
//! order. A patch reads and writes only within a few cells of its own, so
//! slabs decided in the same pass cannot touch each other: they can be
//! decided apart, on several workers, with the same result.

use crate::fasthash::FastMap;

/// Normals farther apart than this (cosine, about 25 degrees) can be two
/// faces of a crease.
const FEATURE_COSINE: f64 = 0.9;
/// Normals just either side of a true crease differ by more than this
/// (cosine, about 15 degrees).
const KINK_COSINE: f64 = 0.966;
/// Normals within a face's group stay this close (cosine, about 8 degrees).
const GROUP_COSINE: f64 = 0.99;
/// The corner screen: a mesher's normal beside a crease this far from both
/// of its faces (cosine, about 41 degrees) may be a third face's.
const THIRD_FACE_COSINE: f64 = 0.75;
/// A probed vertex this far (fraction of a cell) off the exact surface marks
/// its cell for examination.
const PROBE_FRACTION: f64 = 0.02;
/// Cheaper screen on the mesher's own normals: cells whose normals all agree
/// within this are left alone without any field evaluation.
const CANDIDATE_COSINE: f64 = 0.95;
/// Eigenvalues below this fraction of the largest are dropped from the fit,
/// so a crease (two plane directions) slides its point along the crease to
/// the cell's middle instead of anywhere along it.
const SINGULAR_FRACTION: f64 = 0.1;
/// At a corner (three faces), a much smaller fraction: the third face's
/// direction stays in the fit however few vertices lend it.
const CORNER_SINGULAR_FRACTION: f64 = 0.005;
const FLOATS: usize = 21;
/// Cell layers in a slab of patch decisions (see the module's notes). A
/// patch reaches at most two cells beyond its own (a merged neighbour, then
/// the triangles around its ring), so slabs of the same pass, a slab apart,
/// never meet.
const SLAB_LAYERS: i64 = 8;

/// How a sharpening reads its field and orders its decisions.
#[derive(Clone, Copy, Default)]
pub(crate) struct Options<'a> {
    /// The mesher placed vertices by linear interpolation of the samples (a
    /// field lattice): each vertex is then checked against the exact field,
    /// as one put on the wrong face beside a crease looks smooth.
    pub(crate) probe: bool,
    /// Some of the field's values can be estimates (a stored volume grid).
    pub(crate) pins: bool,
    /// Patches are decided slab by slab (see the module's notes); otherwise
    /// in cell order.
    pub(crate) slabs: bool,
    /// Some where a hard cut crosses a stored volume (field.rs
    /// `Plan::cuts_volume`), and says whether a hard operand decides the
    /// field at a point: the cut's edge runs through cells whose corners
    /// different terms decide. A vertex the volume decides is probed too,
    /// where its lattice edge reaches a corner a hard operand decides (see
    /// `hermite`); a corner another term decides (a primitive blended with
    /// the volume, say) leaves it be. The rest holds across the whole
    /// field, cut or not nearby: crease points closer than `CUT_APART` of a
    /// step count as one, and a vertex moved onto a crease a cell missed,
    /// or onto a segment between crease points, must leave its triangles
    /// facing out where they lie.
    pub(crate) cut: Option<&'a dyn Fn(V3) -> bool>,
    /// The triangles leave Esper (an export-quality build with a stored
    /// volume, field.rs `Plan::keeps_off_zero`), so they take the care that
    /// makes them print ready: the result checked as the print check would
    /// see it, faults held and sharpened again (`sharpened`), no needle
    /// beside a cut (`needle`), a zero on a lattice point's doorstep settled
    /// off it, and fins dropped (`drop_fins`). Off, sharpening runs once, as
    /// it did before that care, so the view the owner works in neither
    /// changes nor slows down for it.
    pub(crate) export: bool,
    /// The field holds the pieces of a Slice, joined with no blend
    /// (sdf.rs `triangulate_held`): in place they read nothing all over the
    /// face they share, inside the form. A zero is then searched by sign
    /// alone, to where inside ends for good (`zero`), and a normal reads
    /// its outward side (`normal_at`); otherwise vertices beside the cut
    /// line are moved onto that face, into the form. Fins are dropped too
    /// (`drop_fins`), as for `export`: a side of the cut that Export STL
    /// meshes alone (src/export-selection.ts) has a crease along its rim.
    pub(crate) apart: bool,
}

/// Whether a crease point among the corners of triangles `around` (indices
/// into `live`) lies within `CUT_APART` of `at`.
fn near_crease(
    around: impl IntoIterator<Item = u32>,
    live: &[([u32; 3], f32, bool, bool)],
    positions: &[V3],
    crease: &[bool],
    at: V3,
    step: f64,
) -> bool {
    around.into_iter().any(|t| {
        live[t as usize].0.iter().any(|&u| {
            let gap = sub(positions[u as usize], at);
            crease[u as usize] && dot(gap, gap) < (CUT_APART * step).powi(2)
        })
    })
}

/// How close two fan centres on one crease may come, in steps, where a hard
/// cut crosses a stored volume (`Options::cut`): two cells beside the cut's
/// edge put theirs a few thousandths of a step apart (the volume's estimate
/// and the cut's exact plane meet there at a slant), and the second fan
/// folded back across the first, a self-intersection the print check finds.
/// The same holds for a point put on the crease later (a split, a vertex
/// moved onto it). A twentieth of a step is under 0.02 mm at a fine
/// export's step, far below what a printer resolves.
const CUT_APART: f64 = 5e-2;

/// The sampling lattice: cell (i, j, k) spans `min + i * step` onward.
pub(crate) struct Cells {
    pub(crate) min: [f64; 3],
    pub(crate) step: [f64; 3],
}

type V3 = [f64; 3];
/// A crease cell left as it was: its vertices, the crease point, the
/// crease's direction (none at a corner) and the cell.
type Missed = (Vec<u32>, V3, Option<V3>, [i64; 3]);
fn sub(a: V3, b: V3) -> V3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
fn add(a: V3, b: V3) -> V3 {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}
fn scale(a: V3, s: f64) -> V3 {
    [a[0] * s, a[1] * s, a[2] * s]
}
fn dot(a: V3, b: V3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn cross(a: V3, b: V3) -> V3 {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}
fn unit(a: V3) -> Option<V3> {
    let length = dot(a, a).sqrt();
    (length > 0. && length.is_finite()).then(|| scale(a, 1. / length))
}

/// Whether a triangle keeps a nonzero area once its corners are rounded to
/// the output's f32: a zero one would leave an open edge.
fn solid(a: V3, b: V3, c: V3, step: f64) -> bool {
    let f = |p: V3| p.map(|v| v as f32 as f64);
    let (a, b, c) = (f(a), f(b), f(c));
    // Corners also stay apart, so no later weld can join two of them.
    let apart = (step * 1e-4).powi(2);
    if dot(sub(a, b), sub(a, b)) < apart
        || dot(sub(b, c), sub(b, c)) < apart
        || dot(sub(c, a), sub(c, a)) < apart
    {
        return false;
    }
    let n = cross(sub(b, a), sub(c, a));
    let area = dot(n, n);
    area > 0. && area.is_finite()
}

/// Whether a triangle is a needle: an angle under `FAULT_DEGREES` and an
/// edge shorter than `NEEDLE` of a cell (`step`). Mesh Master's cleaning
/// collapses most thin triangles, but not one like this beside a crease or
/// a cut, where the collapse would move the surface or turn a neighbour:
/// its print check finds it as a sliver.
fn needle(p: [V3; 3], step: f64) -> bool {
    let short = NEEDLE * step;
    let cosine = FAULT_DEGREES.to_radians().cos();
    let shortest = (0..3)
        .map(|k| {
            let e = sub(p[(k + 1) % 3], p[k]);
            dot(e, e).sqrt()
        })
        .fold(f64::INFINITY, f64::min);
    shortest < short
        && (0..3).any(|k| {
            let (u, w) = (sub(p[(k + 1) % 3], p[k]), sub(p[(k + 2) % 3], p[k]));
            let (lu, lw) = (dot(u, u).sqrt(), dot(w, w).sqrt());
            !(lu > 0. && lw > 0.) || dot(u, w) > cosine * lu * lw
        })
}

/// `solid`, and no needle: a triangle this method makes stands at least a
/// ten-thousandth of a cell tall, so rounding cannot turn it over later.
fn sturdy(a: V3, b: V3, c: V3, step: f64) -> bool {
    if !solid(a, b, c, step) {
        return false;
    }
    let longest = [sub(a, b), sub(b, c), sub(c, a)]
        .iter()
        .map(|e| dot(*e, *e))
        .fold(0., f64::max)
        .sqrt();
    let n = cross(sub(b, a), sub(c, a));
    dot(n, n).sqrt() / longest >= step * 1e-4
}

/// Whether `normals` meet at a crease or corner: two or three tight groups
/// (the faces) far apart. A smooth but tightly curved surface spreads its
/// normals evenly instead, and is left as the mesher made it.
fn is_crease(normals: &[V3]) -> Option<(V3, V3, bool)> {
    // Each normal once, in the order they first come, with how many times:
    // a flat face, or a straight wall along its axis, gives the same normal
    // to many vertices. Two equal (unit) normals meet at 1, never at a
    // crease, and the first of equals is the one each search below keeps, so
    // the answer is the same as over every normal, with far fewer pairs.
    let mut distinct: Vec<(V3, usize)> = Vec::with_capacity(normals.len());
    for &n in normals {
        let bits = n.map(f64::to_bits);
        match distinct
            .iter_mut()
            .find(|(m, _)| m.map(f64::to_bits) == bits)
        {
            Some((_, count)) => *count += 1,
            None => distinct.push((n, 1)),
        }
    }
    let mut lowest = (1f64, 0, 0);
    for (i, &(a, _)) in distinct.iter().enumerate() {
        for (j, &(b, _)) in distinct.iter().enumerate().skip(i + 1) {
            let d = dot(a, b);
            if d < lowest.0 {
                lowest = (d, i, j);
            }
        }
    }
    if lowest.0 >= FEATURE_COSINE {
        return None;
    }
    let (side_a, side_b) = (distinct[lowest.1].0, distinct[lowest.2].0);
    let mut seeds = vec![side_a, side_b];
    let nearest = |n: V3, seeds: &[V3]| seeds.iter().map(|&s| dot(n, s)).fold(-1f64, f64::max);
    // A third face, at a corner: the normal farthest from both.
    let far = distinct
        .iter()
        .map(|&(n, _)| n)
        .min_by(|a, b| nearest(*a, &seeds).total_cmp(&nearest(*b, &seeds)));
    let corner = far.is_some_and(|n| nearest(n, &seeds) < FEATURE_COSINE);
    if let Some(far) = far.filter(|_| corner) {
        seeds.push(far);
    }
    // A vertex right on the crease has a mixed normal; allow a few.
    let strays: usize = distinct
        .iter()
        .filter(|&&(n, _)| nearest(n, &seeds) < GROUP_COSINE)
        .map(|&(_, count)| count)
        .sum();
    (strays <= (normals.len() / 5).max(1)).then_some((side_a, side_b, corner))
}

/// Triangulate a simple polygon (corners in order, counterclockwise seen
/// from along `normal`) lying roughly in a plane: indices of its triangles,
/// or None if it is not simple or turns the other way.
fn ear_clip(corners: &[V3], normal: V3) -> Option<Vec<[usize; 3]>> {
    let n = corners.len();
    if n < 3 {
        return None;
    }
    let helper = if normal[0].abs() < 0.9 {
        [1., 0., 0.]
    } else {
        [0., 1., 0.]
    };
    let u = unit(cross(helper, normal))?;
    let v = cross(normal, u);
    let flat: Vec<[f64; 2]> = corners.iter().map(|&p| [dot(p, u), dot(p, v)]).collect();
    let turn = |a: [f64; 2], b: [f64; 2], c: [f64; 2]| {
        (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
    };
    let area: f64 = (0..n)
        .map(|i| {
            let (a, b) = (flat[i], flat[(i + 1) % n]);
            a[0] * b[1] - a[1] * b[0]
        })
        .sum();
    if area <= 0. {
        return None;
    }
    let mut left: Vec<usize> = (0..n).collect();
    let mut tris = Vec::new();
    while left.len() > 3 {
        let m = left.len();
        let ear = (0..m).find(|&i| {
            let (a, b, c) = (left[(i + m - 1) % m], left[i], left[(i + 1) % m]);
            if turn(flat[a], flat[b], flat[c]) <= 0. {
                return false;
            }
            left.iter().all(|&p| {
                p == a || p == b || p == c || {
                    let q = flat[p];
                    !(turn(flat[a], flat[b], q) >= 0.
                        && turn(flat[b], flat[c], q) >= 0.
                        && turn(flat[c], flat[a], q) >= 0.)
                }
            })
        })?;
        let m = left.len();
        tris.push([left[(ear + m - 1) % m], left[ear], left[(ear + 1) % m]]);
        left.remove(ear);
    }
    tris.push([left[0], left[1], left[2]]);
    Some(tris)
}

/// The point of the line `x + t d` nearest the box `low`..`high` (distance
/// to a box is convex along a line).
fn nearest_to_box(x: V3, d: V3, low: V3, high: V3) -> V3 {
    let size = (0..3).map(|a| high[a] - low[a]).fold(0., f64::max);
    let gap = |t: f64| {
        let p = add(x, scale(d, t));
        let q = crate::axes(|a| p[a].clamp(low[a], high[a]));
        dot(sub(p, q), sub(p, q))
    };
    let reach = 4. * size + dot(sub(x, low), sub(x, low)).sqrt();
    let (mut lo, mut hi) = (-reach, reach);
    for _ in 0..80 {
        let (m1, m2) = (lo + (hi - lo) / 3., hi - (hi - lo) / 3.);
        if gap(m1) <= gap(m2) {
            hi = m2;
        } else {
            lo = m1;
        }
    }
    add(x, scale(d, (lo + hi) / 2.))
}

/// Eigenvalues and eigenvectors (columns) of a symmetric 3x3 matrix, by
/// cyclic Jacobi rotations.
fn eigen(mut a: [[f64; 3]; 3]) -> ([f64; 3], [[f64; 3]; 3]) {
    let mut v = [[1., 0., 0.], [0., 1., 0.], [0., 0., 1.]];
    for _ in 0..32 {
        let off = a[0][1].abs() + a[0][2].abs() + a[1][2].abs();
        if off < 1e-30 {
            break;
        }
        for (p, q) in [(0, 1), (0, 2), (1, 2)] {
            if a[p][q].abs() < 1e-300 {
                continue;
            }
            let theta = (a[q][q] - a[p][p]) / (2. * a[p][q]);
            let t = theta.signum() / (theta.abs() + (theta * theta + 1.).sqrt());
            let t = if theta == 0. { 1. } else { t };
            let c = 1. / (t * t + 1.).sqrt();
            let s = t * c;
            for row in &mut a {
                let (akp, akq) = (row[p], row[q]);
                row[p] = c * akp - s * akq;
                row[q] = s * akp + c * akq;
            }
            let (rp, rq) = (a[p], a[q]);
            a[p] = std::array::from_fn(|k| c * rp[k] - s * rq[k]);
            a[q] = std::array::from_fn(|k| s * rp[k] + c * rq[k]);
            for row in &mut v {
                let (vp, vq) = (row[p], row[q]);
                row[p] = c * vp - s * vq;
                row[q] = s * vp + c * vq;
            }
        }
    }
    ([a[0][0], a[1][1], a[2][2]], v)
}

/// The point nearest, in least squares, to the planes through `points` with
/// `normals`, preferring their mass point along under-determined directions.
fn fit(points: &[V3], normals: &[V3], singular: f64) -> (V3, Vec<V3>) {
    let count = points.len() as f64;
    let centre = scale(points.iter().fold([0.; 3], |s, &p| add(s, p)), 1. / count);
    let mut a = [[0.; 3]; 3];
    let mut b = [0.; 3];
    for (&p, &n) in points.iter().zip(normals) {
        let d = dot(n, sub(p, centre));
        for i in 0..3 {
            b[i] += n[i] * d;
            for j in 0..3 {
                a[i][j] += n[i] * n[j];
            }
        }
    }
    let (values, vectors) = eigen(a);
    let largest = values.iter().fold(0f64, |m, v| m.max(v.abs()));
    let mut x = centre;
    let mut free = Vec::new();
    for k in 0..3 {
        let vector = [vectors[0][k], vectors[1][k], vectors[2][k]];
        if values[k].abs() > singular * largest {
            x = add(x, scale(vector, dot(vector, b) / values[k]));
        } else {
            free.push(vector);
        }
    }
    (x, free)
}

/// Move `x` along the one free direction of a crease to the nearest point
/// inside the box `low`..`high`, if the crease line passes through it.
fn into_box(x: V3, free: &[V3], low: V3, high: V3) -> Option<V3> {
    let inside = |p: V3| (0..3).all(|a| p[a] >= low[a] && p[a] <= high[a]);
    if inside(x) {
        return Some(x);
    }
    let [d] = free else {
        return None;
    };
    let (mut from, mut to) = (f64::NEG_INFINITY, f64::INFINITY);
    for a in 0..3 {
        if d[a].abs() < 1e-12 {
            if x[a] < low[a] || x[a] > high[a] {
                return None;
            }
            continue;
        }
        let (t0, t1) = ((low[a] - x[a]) / d[a], (high[a] - x[a]) / d[a]);
        from = from.max(t0.min(t1));
        to = to.min(t0.max(t1));
    }
    if from <= to {
        return Some(add(x, scale(*d, 0f64.clamp(from, to))));
    }
    // The crease passes beside the box: two face pieces cross the cell,
    // joined by the mesher across the crease's corner. Take the crease's
    // point nearest the box (distance to a box is convex along a line),
    // clamped onto it.
    let size = (0..3).map(|a| high[a] - low[a]).fold(0., f64::max);
    let clamp = |p: V3| crate::axes(|a| p[a].clamp(low[a], high[a]));
    let gap = |t: f64| {
        let p = add(x, scale(*d, t));
        let q = clamp(p);
        dot(sub(p, q), sub(p, q))
    };
    let (mut lo, mut hi) = (
        -4. * size - dot(sub(x, clamp(x)), sub(x, clamp(x))).sqrt(),
        0.,
    );
    hi += -lo;
    for _ in 0..80 {
        let (m1, m2) = (lo + (hi - lo) / 3., hi - (hi - lo) / 3.);
        if gap(m1) <= gap(m2) {
            hi = m2;
        } else {
            lo = m1;
        }
    }
    (gap((lo + hi) / 2.) <= (0.5 * size).powi(2)).then(|| clamp(add(x, scale(*d, (lo + hi) / 2.))))
}

/// The parameters `t` for which `x + t d` lies inside the box `low`..`high`,
/// if the line crosses it.
fn crease_span(x: V3, d: V3, low: V3, high: V3) -> Option<(f64, f64)> {
    let (mut from, mut to) = (f64::NEG_INFINITY, f64::INFINITY);
    for a in 0..3 {
        if d[a].abs() < 1e-12 {
            if x[a] < low[a] || x[a] > high[a] {
                return None;
            }
            continue;
        }
        let (t0, t1) = ((low[a] - x[a]) / d[a], (high[a] - x[a]) / d[a]);
        from = from.max(t0.min(t1));
        to = to.min(t0.max(t1));
    }
    (from < to && from.is_finite() && to.is_finite()).then_some((from, to))
}

/// The lattice edge through `p`: corners that differ by one step on each
/// axis where `p` is not on a lattice plane, by equal fractions (the
/// mesher's edges all run along positive axis or diagonal directions).
fn edge_of(p: V3, cells: &Cells) -> Option<(V3, V3)> {
    let u = crate::axes(|a| (p[a] - cells.min[a]) / cells.step[a]);
    let mut fraction: Option<f64> = None;
    let (mut a, mut b) = ([0.; 3], [0.; 3]);
    for k in 0..3 {
        let nearest = u[k].round();
        if (u[k] - nearest).abs() < 1e-4 {
            a[k] = nearest;
            b[k] = nearest;
            continue;
        }
        let low = u[k].floor();
        let f = u[k] - low;
        if fraction.is_some_and(|g| (g - f).abs() > 1e-3) {
            return None;
        }
        fraction = Some(f);
        a[k] = low;
        b[k] = low + 1.;
    }
    fraction?;
    let at = |i: V3| crate::axes(|k| cells.min[k] + i[k] * cells.step[k]);
    Some((at(a), at(b)))
}

/// The field's zero between `a` and `b` (opposite signs), by false position
/// with the Illinois modification; `p` when they do not bracket one. With
/// `apart` (see `Options::apart`) the place found must have the field just
/// outward of it read outside; otherwise the edge is halved by sign alone,
/// to the outside end of where the sign changes, and a sheet of nothing
/// between two pieces is passed over (sdf.rs `SHEET`).
fn zero(field: &dyn Fn(V3) -> f64, a: V3, b: V3, p: V3, apart: bool) -> V3 {
    let (mut fa, mut fb) = (field(a), field(b));
    if !(fa.is_finite() && fb.is_finite()) || (fa < 0.) == (fb < 0.) {
        return p;
    }
    let inside = fa < 0.;
    let point = |t: f64| add(a, scale(sub(b, a), t));
    // Close enough: a ten-millionth of the edge's length off the surface.
    let tolerance = dot(sub(b, a), sub(b, a)).sqrt() * 1e-7;
    let (mut lo, mut hi) = (0f64, 1f64);
    let mut side = 0;
    let mut t = 0.5;
    let mut found = false;
    for _ in 0..24 {
        t = lo + (hi - lo) * fa / (fa - fb);
        if !t.is_finite() {
            t = (lo + hi) / 2.;
        }
        let f = field(point(t));
        if f.abs() <= tolerance || (hi - lo) < 1e-9 {
            found = true;
            break;
        }
        if (f < 0.) == (fa < 0.) {
            lo = t;
            fa = f;
            if side == -1 {
                fb /= 2.;
            }
            side = -1;
        } else {
            hi = t;
            fb = f;
            if side == 1 {
                fa /= 2.;
            }
            side = 1;
        }
    }
    if !apart {
        return point(t);
    }
    let reads_inside = |t: f64| field(point(t)) < 0.;
    let hop = (crate::sdf::SHEET as f64 / dot(sub(b, a), sub(b, a)).sqrt()).clamp(1e-3, 0.25);
    let outward = |t: f64| {
        if inside {
            (t + hop).min(1.)
        } else {
            (t - hop).max(0.)
        }
    };
    if found && !reads_inside(outward(t)) {
        return point(t);
    }
    if reads_inside(t) == inside {
        lo = lo.max(t);
    } else {
        hi = hi.min(t);
    }
    for _ in 0..3 {
        for _ in 0..40 {
            if hi - lo < 1e-9 {
                break;
            }
            let middle = (lo + hi) / 2.;
            if reads_inside(middle) == inside {
                lo = middle;
            } else {
                hi = middle;
            }
        }
        t = if inside { hi } else { lo };
        let beyond = outward(t);
        if beyond == t || !reads_inside(beyond) {
            break;
        }
        (lo, hi) = if inside { (beyond, 1.) } else { (0., beyond) };
    }
    point(t)
}

/// The field's normal at `p`, by central differences a little over
/// `epsilon` apart. With `apart` (see `Options::apart`) an axis whose two
/// samples lie either side of the surface reads the outside one against
/// the field at `p` itself: the inside one may have the shared face nearer
/// than the surface.
fn normal_at(field: &dyn Fn(V3) -> f64, p: V3, epsilon: f64, apart: bool) -> Option<V3> {
    let here = if apart { field(p) } else { 0. };
    unit(crate::axes(|a| {
        let e = epsilon.max(p[a].abs() * 1e-6);
        let (mut hi, mut lo) = (p, p);
        hi[a] += e;
        lo[a] -= e;
        let (ahead, behind) = (field(hi), field(lo));
        if apart && ahead >= 0. && behind < 0. {
            (ahead - here) / e
        } else if apart && behind >= 0. && ahead < 0. {
            (here - behind) / e
        } else {
            (ahead - behind) / (2. * e)
        }
    }))
}

/// A vertex's Hermite data, from its place `p` alone: the field's exact
/// zero along its lattice edge (the mesher interpolated it linearly), the
/// field's normal there, and whether a stored volume decides it. One a
/// volume decides keeps its place, where the mesher put it from that
/// volume's exact samples; unless another term decides an end of its
/// lattice edge (the two ends lie either side of a cut's edge, say): the
/// mesher's straight line between them lands on neither's surface, and the
/// vertex takes the zero like any other.
fn hermite(
    p: V3,
    cells: &Cells,
    field: &dyn Fn(V3) -> f64,
    pinned: &dyn Fn(V3) -> bool,
    epsilon: f64,
    apart: bool,
) -> Option<(V3, V3, bool)> {
    let mut estimate = pinned(p);
    let root = match edge_of(p, cells) {
        Some((a, b)) if !(estimate && pinned(a) && pinned(b)) => {
            let root = zero(field, a, b, p, apart);
            estimate = estimate && pinned(root);
            root
        }
        _ => p,
    };
    normal_at(field, root, epsilon, apart).and_then(|n| {
        root.iter()
            .all(|c| c.is_finite())
            .then_some((root, n, estimate))
    })
}

/// Whether a place that reads nothing lies on the surface: the field reads
/// outside a little way off it, along one of twenty-six directions. With
/// the pieces of a Slice in place (`Options::apart`) the field reads nothing
/// all over the face they share as well, inside the form, where it reads
/// inside all round: a place there is no place for a vertex, though its
/// reading says it is. (A place on that face nearer the surface than the
/// reach, a fiftieth of a step, still passes.)
fn beside_outside(field: &dyn Fn(V3) -> f64, p: V3, min_step: f64) -> bool {
    let sheet = crate::sdf::SHEET as f64;
    let reach = (0.02 * min_step).max(4. * sheet);
    let outside = (0.1 * reach).max(sheet);
    for x in [0., 1., -1.] {
        for y in [0., 1., -1.] {
            for z in [0., 1., -1.] {
                let Some(d) = unit([x, y, z]) else {
                    continue;
                };
                if field(add(p, scale(d, reach))) > outside {
                    return true;
                }
            }
        }
    }
    false
}

/// The vertices among a cell's whose exact zero lies more than `limit` from
/// where the mesher put them, added to `strays` with that zero and the
/// normal there. `planes`: each vertex's Hermite data, in step.
fn stray(
    strays: &mut Vec<(u32, V3, V3)>,
    vertices: &[u32],
    planes: &[(V3, V3, bool)],
    positions: &[V3],
    limit: f64,
) {
    for (&v, &(root, normal, _)) in vertices.iter().zip(planes) {
        let gap = sub(root, positions[v as usize]);
        if dot(gap, gap).sqrt() > limit {
            strays.push((v, root, normal));
        }
    }
}

/// The cell holding a triangle (`FLOATS` floats), from its centroid, which
/// lies inside the cell's closed cube. `base`: three times the lattice's
/// minimum; `inverse`: one over three steps.
fn cell_at(k: &[f32], base: V3, inverse: V3) -> [i32; 3] {
    crate::axes(|a| {
        let sum = k[a] as f64 + k[a + 7] as f64 + k[a + 14] as f64;
        ((sum - base[a]) * inverse[a]).floor() as i32
    })
}

/// Whether a triangle's corner normals disagree: its cell is a candidate.
fn rough(k: &[f32]) -> bool {
    let n = crate::map3([3, 10, 17], |c| [k[c], k[c + 1], k[c + 2]]);
    let d = |a: [f32; 3], b: [f32; 3]| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    (d(n[0], n[1]).min(d(n[1], n[2])).min(d(n[0], n[2])) as f64) < CANDIDATE_COSINE
}

/// Whether a triangle beside a candidate strays from the true surface: its
/// centre lies off it (a face clipping its cell's corner).
fn strays_off(
    k: &[f32],
    field: &dyn Fn(V3) -> f64,
    pinned: &dyn Fn(V3) -> bool,
    min_step: f64,
) -> bool {
    let centroid = crate::axes(|a| (k[a] as f64 + k[a + 7] as f64 + k[a + 14] as f64) / 3.);
    field(centroid).abs() > 0.05 * min_step && !pinned(centroid)
}

/// A region cell beside a candidate (marked 2) whose triangles were found
/// not to stray, all at once: it is read no more.
const BESIDE_READ: u8 = 4;

/// Directed edges, each to the live triangle holding it, as a map of them
/// answers (nothing depends on its order): the live triangles' edges in
/// runs by their first vertex, a later triangle holding an edge winning as
/// inserting them in order would; the few edges the flips add past those
/// in a map. A run is a handful of edges, read in order: no hashing.
struct Edges {
    start: Vec<u32>,
    /// Each run's second vertices (`NONE` past its last), and the triangle
    /// holding each edge (`NONE` once removed).
    ends: Vec<u32>,
    triangles: Vec<u32>,
    more: FastMap<(u32, u32), u32>,
}

/// No vertex, or no triangle.
const NONE: u32 = u32::MAX;

impl Edges {
    /// The live triangles' edges (`vertices` vertices).
    fn of(live: &[([u32; 3], f32, bool, bool)], vertices: usize) -> Self {
        let mut start = vec![0u32; vertices + 1];
        for entry in live.iter().filter(|entry| entry.3) {
            for &v in &entry.0 {
                start[v as usize + 1] += 1;
            }
        }
        for v in 0..vertices {
            start[v + 1] += start[v];
        }
        let total = start[vertices] as usize;
        let (mut ends, mut triangles) = (vec![NONE; total], vec![NONE; total]);
        let mut end = start.clone();
        for (i, entry) in live.iter().enumerate().filter(|(_, entry)| entry.3) {
            for c in 0..3 {
                let (a, b) = (entry.0[c] as usize, entry.0[(c + 1) % 3]);
                let run = start[a] as usize..end[a] as usize;
                match ends[run.clone()].iter().position(|&e| e == b) {
                    Some(k) => triangles[run.start + k] = i as u32,
                    None => {
                        ends[run.end] = b;
                        triangles[run.end] = i as u32;
                        end[a] += 1;
                    }
                }
            }
        }
        Edges {
            start,
            ends,
            triangles,
            more: FastMap::default(),
        }
    }

    /// Where an edge is in the runs.
    #[inline]
    fn slot(&self, &(a, b): &(u32, u32)) -> Option<usize> {
        let a = a as usize;
        let run = *self.start.get(a)? as usize..*self.start.get(a + 1)? as usize;
        let k = self.ends[run.clone()].iter().position(|&e| e == b)?;
        Some(run.start + k)
    }

    fn get(&self, edge: &(u32, u32)) -> Option<&u32> {
        match self.slot(edge) {
            Some(k) => (self.triangles[k] != NONE).then_some(&self.triangles[k]),
            None => self.more.get(edge),
        }
    }

    fn contains_key(&self, edge: &(u32, u32)) -> bool {
        self.get(edge).is_some()
    }

    fn insert(&mut self, edge: (u32, u32), triangle: u32) {
        match self.slot(&edge) {
            Some(k) => self.triangles[k] = triangle,
            None => {
                self.more.insert(edge, triangle);
            }
        }
    }

    fn remove(&mut self, edge: &(u32, u32)) {
        match self.slot(edge) {
            Some(k) => self.triangles[k] = NONE,
            None => {
                self.more.remove(edge);
            }
        }
    }
}

/// Words a vertex takes in `ahead`'s tables: its position's bits, a status
/// (0 no Hermite data, 1 some, 2 some from an estimate), then the root and
/// the normal as the bits of f64 values, low word first.
const HERMITE_WORDS: usize = 16;
/// Words a cell takes: its index (i32 bits) and whether it strays.
const CELL_WORDS: usize = 4;

/// What the workers that built parts of a lattice's triangles found ahead
/// of sharpening them joined (`ahead`): Hermite data by vertex position, and
/// which cells beside candidates stray. Each entry is what `sharpen` would
/// work out itself, so reading it changes only the time sharpening takes.
#[derive(Default)]
pub(crate) struct Known {
    hermite: FastMap<[u32; 3], Option<(V3, V3, bool)>>,
    strays: FastMap<[i64; 3], bool>,
    /// Exact points sharpening looked for here, and how many it did not
    /// find (for tests).
    #[cfg(test)]
    pub(crate) asked: std::cell::Cell<[usize; 2]>,
}

impl Known {
    /// Tables from `ahead`, one after another; None when they do not parse.
    pub(crate) fn read(mut words: &[u32]) -> Option<Self> {
        let mut known = Self::default();
        while !words.is_empty() {
            let (vertices, cells) = (*words.first()? as usize, *words.get(1)? as usize);
            let length = vertices
                .checked_mul(HERMITE_WORDS)?
                .checked_add(cells.checked_mul(CELL_WORDS)?)?
                .checked_add(2)?;
            let (table, rest) = words.split_at_checked(length)?;
            let (records, cell_records) = table[2..].split_at(vertices * HERMITE_WORDS);
            for r in records.as_chunks::<HERMITE_WORDS>().0 {
                let f = |i: usize| f64::from_bits(r[i] as u64 | (r[i + 1] as u64) << 32);
                let entry = match r[3] {
                    0 => None,
                    1 | 2 => Some(([f(4), f(6), f(8)], [f(10), f(12), f(14)], r[3] == 2)),
                    _ => return None,
                };
                known.hermite.insert([r[0], r[1], r[2]], entry);
            }
            for c in cell_records.as_chunks::<CELL_WORDS>().0 {
                known
                    .strays
                    .insert([c[0], c[1], c[2]].map(|w| w as i32 as i64), c[3] != 0);
            }
            words = rest;
        }
        Some(known)
    }

    /// The Hermite data found for a vertex at `p`, if any.
    fn hermite_at(&self, p: V3) -> Option<Option<(V3, V3, bool)>> {
        if self.hermite.is_empty() {
            return None;
        }
        let key = p.map(|c| c as f32);
        let found = (0..3)
            .all(|a| key[a] as f64 == p[a])
            .then(|| self.hermite.get(&key.map(f32::to_bits)).copied())
            .flatten();
        #[cfg(test)]
        {
            let [asked, missed] = self.asked.get();
            self.asked
                .set([asked + 1, missed + found.is_none() as usize]);
        }
        found
    }
}

/// What a worker that built cell layers `layers` (z from..to) of a
/// lattice's triangles, `soup`, can work out ahead for `sharpen` once every
/// part is joined (see `Known`): which cells beside its candidates stray,
/// in layers whose triangles all lie in `soup`, and the Hermite data of
/// every vertex in its candidates and the straying cells beside them, the
/// first things sharpening reads there. Arguments as for `sharpen`.
pub(crate) fn ahead(
    soup: &[f32],
    cells: &Cells,
    field: &dyn Fn(V3) -> (f64, bool),
    options: Options<'_>,
    layers: [usize; 2],
) -> Vec<u32> {
    let Options {
        probe,
        pins,
        cut: hard,
        apart,
        ..
    } = options;
    let field_and_pin = field;
    let pinned = |p: V3| pins && field(p).1;
    let field = &|p: V3| field(p).0;
    let count = soup.len() / FLOATS;
    if count == 0
        || cells
            .step
            .iter()
            .any(|s| s.partial_cmp(&0.) != Some(std::cmp::Ordering::Greater) || !s.is_finite())
    {
        return Vec::new();
    }
    let min_step = cells.step.iter().copied().fold(f64::INFINITY, f64::min);
    let inverse = cells.step.map(|s| 1. / (3. * s));
    let base = [0, 1, 2].map(|a| 3. * cells.min[a]);
    let triangle = |t: usize| &soup[t * FLOATS..t * FLOATS + FLOATS];
    // Candidates, as `sharpen` finds them.
    let (mut low, mut high) = ([i64::MAX; 3], [i64::MIN; 3]);
    let mut candidates: Vec<[i64; 3]> = Vec::new();
    let mut cell_list: Vec<[i64; 3]> = Vec::with_capacity(count);
    for t in 0..count {
        let k = triangle(t);
        let cell = cell_at(k, base, inverse).map(|c| c as i64);
        cell_list.push(cell);
        let rough = rough(k);
        let strays = probe
            && !rough
            && [0, 7, 14].iter().any(|&c| {
                let p = [k[c] as f64, k[c + 1] as f64, k[c + 2] as f64];
                let (value, estimate) = field_and_pin(p);
                let mixed = |hard: &dyn Fn(V3) -> bool| {
                    edge_of(p, cells)
                        .is_some_and(|(a, b)| !(pinned(a) && pinned(b)) && (hard(a) || hard(b)))
                };
                value.abs() > PROBE_FRACTION * min_step && (!estimate || hard.is_some_and(mixed))
            });
        // A cell's triangles come together: it is a candidate once for them.
        if (rough || strays) && candidates.last() != Some(&cell) {
            for a in 0..3 {
                low[a] = low[a].min(cell[a] - 1);
                high[a] = high[a].max(cell[a] + 1);
            }
            candidates.push(cell);
        }
    }
    if candidates.is_empty() {
        return Vec::new();
    }
    let dims = [0, 1, 2].map(|a| (high[a] - low[a] + 1) as usize);
    let Some(total) = dims[0]
        .checked_mul(dims[1])
        .and_then(|n| n.checked_mul(dims[2]))
        .filter(|&n| n <= 1 << 27)
    else {
        return Vec::new();
    };
    let slot = |c: [i64; 3]| -> Option<usize> {
        let l = crate::axes(|a| c[a] - low[a]);
        let within = |a: usize| l[a] >= 0 && (l[a] as usize) < dims[a];
        (within(0) && within(1) && within(2))
            .then(|| (l[2] as usize * dims[1] + l[1] as usize) * dims[0] + l[0] as usize)
    };
    // 3: a candidate; 2: beside one. The box holds every candidate's cells
    // one around: a row of them is a run of slots from the candidate's own.
    let mut marks = vec![0u8; total];
    let (row, layer) = (dims[0] as i64, (dims[0] * dims[1]) as i64);
    for &c in &candidates {
        let centre = slot(c).unwrap() as i64;
        for dz in -1..=1 {
            for dy in -1..=1 {
                let middle = (centre + dz * layer + dy * row) as usize;
                for m in &mut marks[middle - 1..=middle + 1] {
                    *m = (*m).max(2);
                }
            }
        }
    }
    for &c in &candidates {
        marks[slot(c).unwrap()] = 3;
    }
    drop(candidates);
    // Cells beside candidates: 1 when none of their triangles strays, 2 when
    // one does (the rest then need no reading).
    let mut beside = vec![0u8; total];
    for (t, &cell) in cell_list.iter().enumerate() {
        let Some(i) = slot(cell).filter(|&i| marks[i] == 2 && beside[i] != 2) else {
            continue;
        };
        beside[i] = if strays_off(triangle(t), field, &pinned, min_step) {
            2
        } else {
            1
        };
    }
    let epsilon = min_step * 0.01;
    let mut out = vec![0u32; 2];
    let mut seen: crate::fasthash::Ids<3> = crate::fasthash::Ids::new(count, count / 4 + 16);
    // Each vertex's exact normal, by its id in `seen`.
    let mut normals: Vec<Option<V3>> = Vec::new();
    // A triangle's vertices not yet in the table, worked out and added.
    let work_out = |k: &[f32],
                    seen: &mut crate::fasthash::Ids<3>,
                    normals: &mut Vec<Option<V3>>,
                    out: &mut Vec<u32>| {
        for c in [0, 7, 14] {
            let key = [k[c].to_bits(), k[c + 1].to_bits(), k[c + 2].to_bits()];
            if !seen.id(key).1 {
                continue;
            }
            let p = [k[c] as f64, k[c + 1] as f64, k[c + 2] as f64];
            let found = hermite(p, cells, field, &pinned, epsilon, apart);
            normals.push(found.map(|(_, normal, _)| normal));
            out.extend_from_slice(&key);
            let (status, root, normal) = match found {
                None => (0, [0.; 3], [0.; 3]),
                Some((root, normal, estimate)) => (1 + estimate as u32, root, normal),
            };
            out.push(status);
            for value in root.into_iter().chain(normal) {
                let bits = value.to_bits();
                out.extend_from_slice(&[bits as u32, (bits >> 32) as u32]);
            }
        }
    };
    for (t, &cell) in cell_list.iter().enumerate() {
        if slot(cell).is_some_and(|i| marks[i] == 3 || beside[i] == 2) {
            work_out(triangle(t), &mut seen, &mut normals, &mut out);
        }
    }
    // Corners' third faces: where a candidate's crease has a third face
    // beside it, sharpening's corner screen reads the exact points of every
    // vertex in the cells around. The same screen here (on the mesher's
    // normals, as sharpening starts from) finds most of those cells.
    // Each cell beside or at a candidate (by an id in `ids`, in order of
    // first use) and its triangles, as a run of `members`.
    let mut ids: crate::fasthash::Ids<1> = crate::fasthash::Ids::new(count, count / 4 + 16);
    let mut slot_of: Vec<usize> = Vec::new();
    let mut start: Vec<u32> = Vec::new();
    let in_cell: Vec<u32> = cell_list
        .iter()
        .map(|&cell| match slot(cell).filter(|&i| marks[i] >= 2) {
            Some(i) => {
                let (id, first) = ids.id([i as u32]);
                if first {
                    slot_of.push(i);
                    start.push(0);
                }
                start[id as usize] += 1;
                id
            }
            None => u32::MAX,
        })
        .collect();
    let mut at = 0;
    for s in &mut start {
        (*s, at) = (at, at + *s);
    }
    start.push(at);
    let mut members = vec![0u32; at as usize];
    let mut fill = start.clone();
    for (t, &id) in in_cell.iter().enumerate() {
        if id != u32::MAX {
            members[fill[id as usize] as usize] = t as u32;
            fill[id as usize] += 1;
        }
    }
    drop((in_cell, fill));
    let cell_triangles = |id: usize| &members[start[id] as usize..start[id + 1] as usize];
    // The 27 cells around slot `i`, itself among them.
    let around = |i: usize| {
        let l = [i % dims[0], i / dims[0] % dims[1], i / (dims[0] * dims[1])];
        let cell = crate::axes(|a| low[a] + l[a] as i64);
        (-1..=1).flat_map(move |dz| {
            (-1..=1).flat_map(move |dy| {
                (-1..=1).map(move |dx| [cell[0] + dx, cell[1] + dy, cell[2] + dz])
            })
        })
    };
    let mut needed = vec![false; slot_of.len()];
    let mut faces: Vec<V3> = Vec::new();
    for (id, &i) in slot_of.iter().enumerate() {
        if marks[i] != 3 {
            continue;
        }
        faces.clear();
        for &t in cell_triangles(id) {
            let k = triangle(t as usize);
            for c in [0, 7, 14] {
                let key = [k[c].to_bits(), k[c + 1].to_bits(), k[c + 2].to_bits()];
                if let Some(n) = seen.get(&key).and_then(|v| normals[v as usize]) {
                    faces.push(n);
                }
            }
        }
        let Some((a, b, false)) = is_crease(&faces) else {
            continue;
        };
        let third = around(i).filter_map(&slot).filter(|&j| j != i).any(|j| {
            ids.get(&[j as u32]).is_some_and(|near| {
                cell_triangles(near as usize).iter().any(|&t| {
                    let k = triangle(t as usize);
                    [3, 10, 17].iter().any(|&c| {
                        let n = [k[c] as f64, k[c + 1] as f64, k[c + 2] as f64];
                        dot(n, a).max(dot(n, b)) < THIRD_FACE_COSINE
                    })
                })
            })
        });
        if third {
            for j in around(i).filter_map(&slot) {
                if let Some(near) = ids.get(&[j as u32]) {
                    needed[near as usize] = true;
                }
            }
        }
    }
    for (id, _) in needed.iter().enumerate().filter(|(_, &n)| n) {
        for &t in cell_triangles(id) {
            work_out(triangle(t as usize), &mut seen, &mut normals, &mut out);
        }
    }
    out[0] = normals.len() as u32;
    // A triangle's centre can round into the next layer, so cells in a part's
    // first and last layers may hold triangles of the parts beside it.
    let (first, last) = (layers[0] as i64 + 1, layers[1] as i64 - 2);
    let mut reported = 0u32;
    for z in 0..dims[2] {
        for y in 0..dims[1] {
            for x in 0..dims[0] {
                let i = (z * dims[1] + y) * dims[0] + x;
                let cell = [low[0] + x as i64, low[1] + y as i64, low[2] + z as i64];
                if marks[i] != 2 || beside[i] == 0 || cell[2] < first || cell[2] > last {
                    continue;
                }
                out.extend(cell.map(|c| c as i32 as u32));
                out.push((beside[i] == 2) as u32);
                reported += 1;
            }
        }
    }
    out[1] = reported;
    out
}

/// Sharpen `soup` (21 floats a triangle: position, normal, owner per corner)
/// in place. `field` is the signed distance the soup was meshed from, and
/// whether that value there is only an estimate (a stored volume grid): such
/// a vertex keeps its place and lends only its tangent plane (see `Options`
/// for the rest). `known`: what was worked out ahead (see `ahead`), read
/// instead of computed again.
pub(crate) fn sharpen(
    soup: &mut Vec<f32>,
    cells: &Cells,
    field: &dyn Fn(V3) -> (f64, bool),
    options: Options<'_>,
    known: &Known,
) {
    if let Some(sharpened) = sharpened(soup, cells, field, options, known) {
        *soup = sharpened;
    }
}

/// `sharpen`, into a new soup; None when nothing changes.
///
/// Every triangle sharpening changed is checked at the end as the print
/// check would see it (`faults`): one that crosses another, or a needle.
/// Each check is local and cannot see everything a later step does beside
/// it, so this one looks at the result. Where it finds a fault, the cells
/// about it are held (`HOLD_REACH`) and sharpening runs again, leaving the
/// mesher's triangles there as they were: a crease a little less crisp in
/// that spot is better than an export the print check refuses. At most
/// `HOLD_ROUNDS` runs; the last one's result stands. Only for an export
/// with stored volumes (`Options::export`, `Options::pins`): anything else
/// is sharpened once, as before.
pub(crate) fn sharpened(
    soup: &[f32],
    cells: &Cells,
    field: &dyn Fn(V3) -> (f64, bool),
    options: Options<'_>,
    known: &Known,
) -> Option<Vec<f32>> {
    let mut held = crate::fasthash::FastSet::<[i64; 3]>::default();
    for round in 1.. {
        #[cfg(test)]
        ROUNDS.with(|rounds| rounds.set(rounds.get() + 1));
        let (output, faults) = sharpened_holding(soup, cells, field, options, known, &held)?;
        if !options.export {
            return Some(output);
        }
        let before = held.len();
        for cell in faults {
            for dz in -HOLD_REACH..=HOLD_REACH {
                for dy in -HOLD_REACH..=HOLD_REACH {
                    for dx in -HOLD_REACH..=HOLD_REACH {
                        held.insert([cell[0] + dx, cell[1] + dy, cell[2] + dz]);
                    }
                }
            }
        }
        if held.len() == before || round == HOLD_ROUNDS {
            return Some(output);
        }
    }
    None
}

#[cfg(test)]
thread_local! {
    /// How many times `sharpened` has run sharpening on this thread.
    pub(crate) static ROUNDS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
    /// How many needles beside a cut the last `faults` on this thread found:
    /// after `sharpened`, those its result still has.
    pub(crate) static NEEDLES: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

/// How many cells about a fault are held, each way (see `sharpened`).
const HOLD_REACH: i64 = 1;
/// How many times sharpening runs at most (see `sharpened`).
const HOLD_ROUNDS: usize = 4;
/// A needle's smallest angle is under this, in degrees (see `needle`): Mesh
/// Master's print check finds a triangle under it as a sliver.
const FAULT_DEGREES: f64 = 1.;
/// A needle's shortest edge is under this, in cells (see `needle`).
const NEEDLE: f64 = 0.05;

/// `sharpened`, holding the cells `held` as the mesher made them: none is
/// rebuilt, and no vertex of their triangles moves but a stray onto its
/// exact zero (which mends a ledge). Also the cells of the triangles it
/// changed that are faults (see `faults`; none on a primitive's exact
/// field, `Options::pins` off, which is left as it was).
fn sharpened_holding(
    soup: &[f32],
    cells: &Cells,
    field: &dyn Fn(V3) -> (f64, bool),
    options: Options<'_>,
    known: &Known,
    held: &crate::fasthash::FastSet<[i64; 3]>,
) -> Option<(Vec<f32>, Vec<[i64; 3]>)> {
    let Options {
        probe,
        pins,
        slabs,
        cut: hard,
        export,
        apart,
    } = options;
    let cut = hard.is_some();
    let field_and_pin = field;
    let pinned = |p: V3| pins && field(p).1;
    let field = &|p: V3| field(p).0;
    let probe_step = cells.step.iter().copied().fold(f64::INFINITY, f64::min);
    let count = soup.len() / FLOATS;
    if count == 0
        || cells
            .step
            .iter()
            .any(|s| s.partial_cmp(&0.) != Some(std::cmp::Ordering::Greater) || !s.is_finite())
    {
        return None;
    }
    let corner = |t: usize, c: usize| &soup[t * FLOATS + c * 7..t * FLOATS + c * 7 + 7];
    // Each triangle's cell, from its centroid (inside the cell's closed cube).
    let inverse = cells.step.map(|s| 1. / (3. * s));
    let base = [0, 1, 2].map(|a| 3. * cells.min[a]);
    let cell_of = |t: usize| cell_at(&soup[t * FLOATS..t * FLOATS + FLOATS], base, inverse);
    // Candidate cells hold a triangle whose corner normals disagree. Only
    // they can change, and only triangles in them or next to them are read.
    let (mut low, mut high) = ([i64::MAX; 3], [i64::MIN; 3]);
    let mut candidates: Vec<[i64; 3]> = Vec::new();
    let mut cell_list: Vec<[i32; 3]> = Vec::with_capacity(count);
    // A vertex is a corner of the several triangles around it: it is probed
    // once, its verdict kept by its id (room for every corner apart).
    let (mut probed, mut verdicts) = if probe {
        (
            crate::fasthash::Ids::<3>::new(3 * count + 16, count / 2 + 16),
            Vec::with_capacity(count / 2 + 16),
        )
    } else {
        (crate::fasthash::Ids::<3>::new(16, 0), Vec::new())
    };
    for t in 0..count {
        let cell = cell_of(t);
        cell_list.push(cell);
        let k = &soup[t * FLOATS..t * FLOATS + FLOATS];
        let rough = rough(k);
        let strays = probe
            && !rough
            && [0, 7, 14].iter().any(|&c| {
                let (id, new) = probed.id([k[c].to_bits(), k[c + 1].to_bits(), k[c + 2].to_bits()]);
                if new {
                    let p = [k[c] as f64, k[c + 1] as f64, k[c + 2] as f64];
                    let (value, estimate) = field_and_pin(p);
                    let off = value.abs() > PROBE_FRACTION * probe_step;
                    // Beside a hard cut, a vertex a volume decides strays
                    // like any other when an end of its lattice edge lies
                    // under the cut: the mesher's straight line between
                    // the two terms' values lands on neither's surface (a
                    // tooth along the cut's edge). `hermite` takes its zero.
                    // Only a hard operand's corner counts: along a soft
                    // blend's seam the volume's estimate goes on deciding.
                    let mixed = |hard: &dyn Fn(V3) -> bool| {
                        edge_of(p, cells)
                            .is_some_and(|(a, b)| !(pinned(a) && pinned(b)) && (hard(a) || hard(b)))
                    };
                    verdicts.push(off && (!estimate || hard.is_some_and(mixed)));
                }
                verdicts[id as usize]
            });
        // A cell's triangles come together: it is a candidate once for them.
        if (rough || strays) && candidates.last() != Some(&cell.map(|c| c as i64)) {
            let cell = cell.map(|c| c as i64);
            for a in 0..3 {
                low[a] = low[a].min(cell[a] - 2);
                high[a] = high[a].max(cell[a] + 2);
            }
            candidates.push(cell);
        }
    }
    if candidates.is_empty() {
        return None;
    }
    let dims = [0, 1, 2].map(|a| (high[a] - low[a] + 1) as usize);
    let total = dims[0]
        .checked_mul(dims[1])
        .and_then(|n| n.checked_mul(dims[2]))?;
    if total > 1 << 27 {
        return None;
    }
    // 3: a candidate; 2: next to one; 1: two cells from one. Every vertex
    // that can move belongs to a cell marked 2 or 3, so all its triangles
    // lie in the region and move with it.
    let mut marks = vec![0u8; total];
    let slot = |c: [i64; 3]| -> Option<usize> {
        let l = crate::axes(|a| c[a] - low[a]);
        let within = |a: usize| l[a] >= 0 && (l[a] as usize) < dims[a];
        (within(0) && within(1) && within(2))
            .then(|| (l[2] as usize * dims[1] + l[1] as usize) * dims[0] + l[0] as usize)
    };
    // The box holds every candidate's cells two around: a row of them is a
    // run of slots from the candidate's own, a row and a layer apart.
    let (row, layer) = (dims[0] as i64, (dims[0] * dims[1]) as i64);
    for (reach, mark) in [(2i64, 1u8), (1, 2)] {
        for &c in &candidates {
            let centre = slot(c).unwrap() as i64;
            for dz in -reach..=reach {
                for dy in -reach..=reach {
                    let middle = (centre + dz * layer + dy * row) as usize;
                    for m in &mut marks[middle - reach as usize..=middle + reach as usize] {
                        *m = (*m).max(mark);
                    }
                }
            }
        }
    }
    for &c in &candidates {
        marks[slot(c).unwrap()] = 3;
    }
    drop(candidates);
    let min_step = cells.step.iter().copied().fold(f64::INFINITY, f64::min);
    // Beside a hard cut through a stored volume (a corner of the cell about
    // the triangle's centre decided by a hard operand), a needle is a fault:
    // Mesh Master's cleaning cannot take one away there. Elsewhere it may be.
    let beside_cut = |p: [V3; 3]| {
        hard.is_some_and(|hard| {
            let centre = scale(add(add(p[0], p[1]), p[2]), 1. / 3.);
            let low = [0, 1, 2].map(|a| ((centre[a] - cells.min[a]) / cells.step[a]).floor());
            (0..8).any(|k: usize| {
                hard(
                    [0, 1, 2]
                        .map(|a| cells.min[a] + (low[a] + ((k >> a) & 1) as f64) * cells.step[a]),
                )
            })
        })
    };
    // (Only for an export: `Options::export`.)
    let strict = |p: [V3; 3]| export && needle(p, min_step) && beside_cut(p);
    // A zero on a lattice point's doorstep beside a cut (within a needle's
    // edge of it) stops at its edge's needle length out from the point.
    // The mesher moved a sample a hair from zero there off it
    // (`sdf::triangulate_with`'s `cut`); the exact zero would bring back the
    // speck of needles that care removed: two vertices on edges from one
    // point, a hair apart, and every triangle joining them to a third.
    // (Only for an export: `Options::export`.)
    let settle = |root: V3| -> V3 {
        if !export {
            return root;
        }
        let gap = crate::axes(|a| {
            let u = (root[a] - cells.min[a]) / cells.step[a];
            (u - u.round()) * cells.step[a]
        });
        if dot(gap, gap).sqrt() >= NEEDLE * min_step || !beside_cut([root; 3]) {
            return root;
        }
        let Some((a, b)) = edge_of(root, cells) else {
            return root;
        };
        let (node, other) = if dot(sub(root, a), sub(root, a)) <= dot(sub(root, b), sub(root, b)) {
            (a, b)
        } else {
            (b, a)
        };
        unit(sub(other, node)).map_or(root, |d| add(node, scale(d, NEEDLE * min_step)))
    };
    // `sturdy`, and no needle beside a cut.
    let sound = |a: V3, b: V3, c: V3| sturdy(a, b, c, min_step) && !strict([a, b, c]);
    // A cell next to a crease whose patch strays from the true surface: one
    // face clips its corner without crossing any of its lattice edges, so
    // its vertices all agree. It is examined too (from its first triangle
    // that strays, the rest need no reading).
    let mut in_region = 0;
    for (t, cell) in cell_list.iter().enumerate() {
        let cell = crate::map3(*cell, |c| c as i64);
        let Some(i) = slot(cell) else {
            continue;
        };
        in_region += (marks[i] > 0) as usize;
        if marks[i] != 2 {
            continue;
        }
        match known.strays.get(&cell) {
            // The cell's answer, the same for each of its triangles.
            Some(&strays) => marks[i] = if strays { 3 } else { BESIDE_READ },
            None => {
                if strays_off(
                    &soup[t * FLOATS..t * FLOATS + FLOATS],
                    field,
                    &pinned,
                    min_step,
                ) {
                    marks[i] = 3;
                }
            }
        }
    }
    // The region's triangles, welded by exact position: the mesher gives a
    // shared vertex bit-identical coordinates in every cell and chunk.
    // Sized for the region at once (about one vertex for two triangles).
    let mut region_of = vec![u32::MAX; count];
    let mut origin: Vec<u32> = Vec::with_capacity(in_region);
    let mut keyed: Vec<([i64; 3], u32)> = Vec::new();
    let mut ids: crate::fasthash::Ids<3> =
        crate::fasthash::Ids::new(2 * (in_region * 3 / 5 + 16), in_region * 3 / 5 + 16);
    let mut positions: Vec<V3> = Vec::with_capacity(in_region * 3 / 5 + 16);
    let mut vertex_normal: Vec<V3> = Vec::with_capacity(in_region * 3 / 5 + 16);
    let mut triangles: Vec<[u32; 3]> = Vec::with_capacity(in_region);
    let mut tri_cells: Vec<[i64; 3]> = Vec::with_capacity(in_region);
    // Region cells holding any of the mesher's triangles.
    let mut occupied = vec![false; total];
    for (t, cell) in cell_list.into_iter().enumerate() {
        let cell = crate::map3(cell, |c| c as i64);
        let Some(mark) = slot(cell).map(|i| marks[i]).filter(|&m| m > 0) else {
            continue;
        };
        occupied[slot(cell).unwrap()] = true;
        let r = origin.len() as u32;
        region_of[t] = r;
        origin.push(t as u32);
        tri_cells.push(cell);
        if mark == 3 {
            keyed.push((cell, r));
        }
        let mut tri = [0u32; 3];
        for (c, vertex) in tri.iter_mut().enumerate() {
            let k = corner(t, c);
            let (id, first) = ids.id([k[0].to_bits(), k[1].to_bits(), k[2].to_bits()]);
            if first {
                positions.push([k[0] as f64, k[1] as f64, k[2] as f64]);
                vertex_normal.push([k[3] as f64, k[4] as f64, k[5] as f64]);
            }
            *vertex = id;
        }
        triangles.push(tri);
    }
    drop((ids, marks));
    let region = triangles.len();
    // Each region cell's triangles in order, to borrow the tangent planes
    // beside a cell when looking for a corner: a run of one list for each
    // (a list for each was a small allocation for every cell).
    // A cell's words: its i32 indices (cells are found from i32s).
    let cell_key = |c: [i64; 3]| -> Option<[u32; 3]> {
        let word = |a: usize| i32::try_from(c[a]).ok().map(|i| i as u32);
        Some([word(0)?, word(1)?, word(2)?])
    };
    let mut cell_index: crate::fasthash::Ids<3> =
        crate::fasthash::Ids::new(region, region / 2 + 16);
    let mut cell_start: Vec<u32> = Vec::new();
    let in_cell: Vec<u32> = tri_cells
        .iter()
        .map(|&cell| {
            let (k, first) = cell_index.id(cell_key(cell).unwrap_or_default());
            if first {
                cell_start.push(0);
            }
            cell_start[k as usize] += 1;
            k
        })
        .collect();
    // Vertices of held cells' triangles never move.
    let mut frozen = vec![false; if held.is_empty() { 0 } else { positions.len() }];
    if !held.is_empty() {
        for (r, cell) in tri_cells.iter().enumerate() {
            if held.contains(cell) {
                for v in triangles[r] {
                    frozen[v as usize] = true;
                }
            }
        }
    }
    let frozen = |v: u32| frozen.get(v as usize).copied().unwrap_or(false);
    drop(tri_cells);
    let mut at = 0;
    for start in &mut cell_start {
        (*start, at) = (at, at + *start);
    }
    cell_start.push(at);
    let mut cell_triangles = vec![0u32; region];
    let mut fill = cell_start.clone();
    for (r, &k) in in_cell.iter().enumerate() {
        cell_triangles[fill[k as usize] as usize] = r as u32;
        fill[k as usize] += 1;
    }
    drop((in_cell, fill));
    let region_cell = |c: [i64; 3]| {
        cell_index.get(&cell_key(c)?).map(|k| {
            &cell_triangles[cell_start[k as usize] as usize..cell_start[k as usize + 1] as usize]
        })
    };
    sort_runs(&mut keyed);
    // Each vertex's region triangles, as offsets into one list.
    let mut offsets = vec![0usize; positions.len() + 1];
    for tri in &triangles {
        for &v in tri {
            offsets[v as usize + 1] += 1;
        }
    }
    for i in 0..positions.len() {
        offsets[i + 1] += offsets[i];
    }
    let mut incident = vec![0u32; offsets[positions.len()]];
    let mut fill = offsets.clone();
    for (r, tri) in triangles.iter().enumerate() {
        for &v in tri {
            incident[fill[v as usize]] = r as u32;
            fill[v as usize] += 1;
        }
    }
    drop(fill);
    // How many candidate cells use each vertex; a vertex the fan drops must
    // belong to its own cell alone.
    let mut users = vec![0u8; positions.len()];
    let mut last_cell: Vec<Option<[i64; 3]>> = vec![None; positions.len()];
    for &(cell, r) in &keyed {
        for &v in &triangles[r as usize] {
            if last_cell[v as usize] != Some(cell) {
                last_cell[v as usize] = Some(cell);
                users[v as usize] = users[v as usize].saturating_add(1);
            }
        }
    }
    drop(last_cell);
    let epsilon = min_step * 0.01;
    let normal_of = |p: V3| normal_at(field, p, epsilon, apart);
    // Whether a place that reads nothing may hold a vertex (see
    // `beside_outside`): asked only of a field that holds a Slice's pieces.
    let on_surface = |p: V3| !apart || beside_outside(field, p, min_step);
    // Hermite data (see `hermite`), kept by vertex the first time it is
    // asked (outer None: not yet; vertices added later read as unknown);
    // found ahead where it was (see `ahead`).
    let mut exact: Vec<Option<Option<(V3, V3, bool)>>> = vec![None; positions.len()];
    let mut exact_of = |v: u32, positions: &[V3]| -> Option<(V3, V3, bool)> {
        if let Some(cached) = exact.get(v as usize).copied().flatten() {
            return cached;
        }
        let p = positions[v as usize];
        let found = known
            .hermite_at(p)
            .unwrap_or_else(|| hermite(p, cells, field, &pinned, epsilon, apart));
        if v as usize >= exact.len() {
            exact.resize(v as usize + 1, None);
        }
        exact[v as usize] = Some(found);
        found
    };
    let owner_of = |r: usize| soup[origin[r] as usize * FLOATS + 6];
    let mut removed = vec![false; region];
    let mut improved = vec![false; positions.len()];
    // Vertices on a crease or corner: fan centres.
    let mut crease = vec![false; positions.len()];
    // Each crease point's direction along its crease (none at a corner).
    let mut crease_along: FastMap<u32, V3> = FastMap::default();
    let mut added: Vec<([u32; 3], f32)> = Vec::new();
    // The fan centres by the ring vertices around them: a later fan's new
    // point at (or a weld from) one of them beside its own ring would lay its
    // triangles back to back on the earlier fan's, a fin of no volume.
    let mut centres_at: FastMap<u32, Vec<u32>> = FastMap::default();
    // Crease cells whose patch could not be rebuilt: their vertices, the
    // crease point, and the crease's direction (none at a corner).
    let mut missed: Vec<Missed> = Vec::new();
    // On a field lattice: vertices of cells left as they are that the mesher
    // put off the surface, each with its exact zero and the normal there.
    let mut strays: Vec<(u32, V3, V3)> = Vec::new();
    let first_feature = positions.len() as u32;
    // The patches: each candidate cell's triangles. A cell whose triangles
    // form two separate pieces (one on each face of a crease running through
    // it, joined in a neighbour) is merged with the face neighbour that joins
    // them, so the pair is one disc and the crease through both is found.
    let mut patches: Vec<(Vec<[i64; 3]>, Vec<usize>)> = Vec::new();
    let mut start = 0;
    while start < keyed.len() {
        let cell = keyed[start].0;
        let mut end = start;
        while end < keyed.len() && keyed[end].0 == cell {
            end += 1;
        }
        patches.push((
            vec![cell],
            keyed[start..end].iter().map(|&(_, r)| r as usize).collect(),
        ));
        start = end;
    }
    let loop_count = |group: &[usize]| -> Option<usize> {
        let mut edges: Vec<(u32, u32)> = group
            .iter()
            .flat_map(|&r| {
                let [a, b, c] = triangles[r];
                [(a, b), (b, c), (c, a)]
            })
            .collect();
        edges.sort_unstable();
        let boundary: Vec<(u32, u32)> = edges
            .iter()
            .copied()
            .filter(|&(a, b)| edges.binary_search(&(b, a)).is_err())
            .collect();
        if boundary.windows(2).any(|w| w[0].0 == w[1].0) {
            return None;
        }
        let mut seen = vec![false; boundary.len()];
        let mut loops = 0;
        for first in 0..boundary.len() {
            if seen[first] {
                continue;
            }
            loops += 1;
            let mut i = first;
            while !seen[i] {
                seen[i] = true;
                let Ok(next) = boundary.binary_search_by(|e| e.0.cmp(&boundary[i].1)) else {
                    return None;
                };
                i = next;
            }
        }
        Some(loops)
    };
    let index_of: FastMap<[i64; 3], usize> = patches
        .iter()
        .enumerate()
        .map(|(i, p)| (p.0[0], i))
        .collect();
    let mut merged_into = vec![usize::MAX; patches.len()];
    for i in 0..patches.len() {
        if merged_into[i] != usize::MAX || loop_count(&patches[i].1) != Some(2) {
            continue;
        }
        let cell = patches[i].0[0];
        for (axis, sign) in [(0, -1), (0, 1), (1, -1), (1, 1), (2, -1), (2, 1)] {
            let mut next = cell;
            next[axis] += sign;
            let Some(&j) = index_of.get(&next) else {
                continue;
            };
            if j == i || merged_into[j] != usize::MAX || patches[j].0.len() != 1 {
                continue;
            }
            let mut union = patches[i].1.clone();
            union.extend_from_slice(&patches[j].1);
            union.sort_unstable();
            if loop_count(&union) == Some(1) {
                let other = std::mem::take(&mut patches[j]);
                patches[i].0.extend(other.0);
                patches[i].1 = union;
                merged_into[j] = i;
                break;
            }
        }
    }
    drop(index_of);
    let mut order: Vec<(Vec<[i64; 3]>, Vec<usize>)> = patches
        .into_iter()
        .zip(merged_into)
        .filter_map(|(p, m)| (m == usize::MAX).then_some(p))
        .collect();
    // Slab by slab, every other slab first (see the module's notes); within
    // a slab, in cell order (the sort keeps it).
    if slabs {
        order.sort_by_key(|(patch_cells, _)| {
            let slab = patch_cells[0][2].div_euclid(SLAB_LAYERS);
            (slab.rem_euclid(2), slab)
        });
    }
    // The corner screen's vertices, one buffer for every patch, each listed
    // once (`listed`: the patch that last listed it).
    let mut near: Vec<u32> = Vec::new();
    let mut listed = vec![u32::MAX; positions.len()];
    // Each patch's working lists, kept from one patch to the next (cleared,
    // not made again: there are thousands of patches).
    let mut vertices: Vec<u32> = Vec::new();
    let mut planes: Vec<(V3, V3, bool)> = Vec::new();
    let mut normals: Vec<V3> = Vec::new();
    let mut roots: Vec<V3> = Vec::new();
    let mut fit_points: Vec<V3> = Vec::new();
    let mut fit_normals: Vec<V3> = Vec::new();
    let mut corner_points: Vec<V3> = Vec::new();
    let mut corner_normals: Vec<V3> = Vec::new();
    let mut edges: Vec<(u32, u32)> = Vec::new();
    let mut boundary: Vec<(u32, u32)> = Vec::new();
    let mut ring: Vec<u32> = Vec::new();
    let mut on_ring: Vec<u32> = Vec::new();
    'patches: for (patch, (patch_cells, group)) in order.into_iter().enumerate() {
        let cell = patch_cells[0];
        if group.len() < 2 || group.iter().any(|&r| owner_of(r) != owner_of(group[0])) {
            continue;
        }
        vertices.clear();
        vertices.extend(group.iter().flat_map(|&r| triangles[r]));
        vertices.sort_unstable();
        vertices.dedup();
        // Each vertex's exact point, up to the first that has none.
        planes.clear();
        for &v in &vertices {
            let Some(plane) = exact_of(v, &positions) else {
                continue 'patches;
            };
            planes.push(plane);
        }
        // Whatever becomes of the cell, its vertices off the surface are
        // remembered (a rebuilt cell's ring takes its zeros by itself).
        if probe {
            stray(
                &mut strays,
                &vertices,
                &planes,
                &positions,
                PROBE_FRACTION * min_step,
            );
        }
        // A stored volume's grid bends its gradient at every cell face; only
        // an exact term (a primitive, a cut) can show a true crease.
        // A held cell keeps the mesher's patch (its strays are still taken).
        if patch_cells.iter().any(|c| held.contains(c)) {
            continue;
        }
        if planes.iter().all(|p| p.2) {
            continue;
        }
        normals.clear();
        normals.extend(planes.iter().map(|p| p.1));
        // Tangent planes for the fit: the vertices', and, where the patch
        // strays from the surface (a face clipping the cell's corner without
        // crossing its edges), the true surface's beneath the farthest
        // triangle centre.
        fit_points.clear();
        fit_points.extend(planes.iter().map(|p| p.0));
        fit_normals.clear();
        fit_normals.extend_from_slice(&normals);
        let farthest = group
            .iter()
            .map(|&r| {
                let [p, q, c] = crate::map3(triangles[r], |v| positions[v as usize]);
                scale(add(add(p, q), c), 1. / 3.)
            })
            .map(|c| (field(c).abs(), c))
            .filter(|(f, _)| f.is_finite())
            .max_by(|a, b| a.0.total_cmp(&b.0));
        if let Some((gap, c)) = farthest.filter(|&(gap, _)| gap > 0.05 * min_step) {
            let _ = gap;
            let mut q = c;
            for _ in 0..3 {
                let (Some(n), value) = (normal_of(q), field(q)) else {
                    break;
                };
                if !value.is_finite() {
                    break;
                }
                q = sub(q, scale(n, value));
            }
            if let Some(n) =
                normal_of(q).filter(|_| field(q).abs() < 0.01 * min_step && on_surface(q))
            {
                fit_points.push(q);
                fit_normals.push(n);
            }
        }
        // A corner whose third face lends no vertex here looks like a plain
        // crease. The true surface beneath the cell's corners and centre
        // shows that face: if it makes a corner, its planes join the fit.
        let mut fit_crease = is_crease(&fit_normals);
        if let Some((a, b, false)) = fit_crease {
            near.clear();
            for dz in -1..=1 {
                for dy in -1..=1 {
                    for dx in -1..=1 {
                        let around = [cell[0] + dx, cell[1] + dy, cell[2] + dz];
                        if patch_cells.contains(&around) {
                            continue;
                        }
                        for &r in region_cell(around).unwrap_or_default() {
                            for v in triangles[r as usize] {
                                if listed[v as usize] != patch as u32 {
                                    listed[v as usize] = patch as u32;
                                    near.push(v);
                                }
                            }
                        }
                    }
                }
            }
            // Cheap screen on the mesher's own normals: only a cell with a
            // third face beside it is worth exact planes.
            let third = near.iter().any(|&v| {
                let n = vertex_normal[v as usize];
                dot(n, a).max(dot(n, b)) < THIRD_FACE_COSINE
            });
            if third {
                let first =
                    crate::axes(|a| patch_cells.iter().map(|c| c[a]).min().unwrap_or(cell[a]));
                let last =
                    crate::axes(|a| patch_cells.iter().map(|c| c[a]).max().unwrap_or(cell[a]) + 1);
                let lo = crate::axes(|a| cells.min[a] + first[a] as f64 * cells.step[a]);
                let hi = crate::axes(|a| cells.min[a] + last[a] as f64 * cells.step[a]);
                corner_points.clear();
                corner_points.extend_from_slice(&fit_points);
                corner_normals.clear();
                corner_normals.extend_from_slice(&fit_normals);
                near.sort_unstable();
                for &v in &near {
                    if vertices.binary_search(&v).is_ok() {
                        continue;
                    }
                    if let Some((q, n, false)) = exact_of(v, &positions) {
                        corner_points.push(q);
                        corner_normals.push(n);
                    }
                }
                let inside = |x: V3| (0..3).all(|a| x[a] >= lo[a] && x[a] <= hi[a]);
                let crease = is_crease(&corner_normals);
                if crease.is_some_and(|c| c.2)
                    && inside(fit(&corner_points, &corner_normals, CORNER_SINGULAR_FRACTION).0)
                {
                    std::mem::swap(&mut fit_points, &mut corner_points);
                    std::mem::swap(&mut fit_normals, &mut corner_normals);
                    fit_crease = crease;
                }
            }
        }
        let Some((side_a, side_b, corner)) = fit_crease else {
            continue;
        };
        // The patch's boundary: directed edges without their reverse here.
        edges.clear();
        edges.extend(group.iter().flat_map(|&r| {
            let [a, b, c] = triangles[r];
            [(a, b), (b, c), (c, a)]
        }));
        edges.sort_unstable();
        boundary.clear();
        boundary.extend(
            edges
                .iter()
                .copied()
                .filter(|&(a, b)| edges.binary_search(&(b, a)).is_err()),
        );
        if boundary.len() < 3 || boundary.windows(2).any(|w| w[0].0 == w[1].0) {
            continue;
        }
        // One loop through every boundary edge: the patch is a disc.
        ring.clear();
        ring.push(boundary[0].0);
        let mut at = boundary[0].1;
        while at != ring[0] && ring.len() <= boundary.len() {
            ring.push(at);
            let Ok(next) = boundary.binary_search_by(|e| e.0.cmp(&at)) else {
                break;
            };
            at = boundary[next].1;
        }
        if at != ring[0] || ring.len() != boundary.len() {
            continue;
        }
        // A vertex the fan drops must lie inside this cell, used by no other.
        let low = crate::axes(|a| {
            let first = patch_cells.iter().map(|c| c[a]).min().unwrap_or(cell[a]);
            cells.min[a] + first as f64 * cells.step[a]
        });
        let high = crate::axes(|a| {
            let last = patch_cells.iter().map(|c| c[a]).max().unwrap_or(cell[a]);
            cells.min[a] + (last + 1) as f64 * cells.step[a]
        });
        let interior = |v: u32| {
            let p = positions[v as usize];
            let within = |a: usize| {
                let margin = cells.step[a] * 1e-4;
                p[a] > low[a] + margin && p[a] < high[a] - margin
            };
            within(0) && within(1) && within(2)
        };
        on_ring.clear();
        on_ring.extend_from_slice(&ring);
        on_ring.sort_unstable();
        if vertices.iter().any(|&v| {
            on_ring.binary_search(&v).is_err()
                && (users[v as usize] as usize > patch_cells.len() || !interior(v))
        }) {
            continue;
        }
        roots.clear();
        roots.extend(planes.iter().map(|p| settle(p.0)));
        // At a corner the third face may lend only a vertex or two: keep its
        // direction in the fit, so the point lands on the corner itself.
        let (on_crease, free) = fit(
            &fit_points,
            &fit_normals,
            if corner {
                CORNER_SINGULAR_FRACTION
            } else {
                SINGULAR_FRACTION
            },
        );
        let free_count = free.len();
        // A true crease: just to either side of it, across it, the field's
        // normals are the two faces'. Along a tight but smooth curve (a
        // blend's fillet) they barely differ, and the cell stays as it is.
        let kink_at = |p: V3| {
            unit(sub(side_a, side_b)).is_some_and(|across| {
                let offset = scale(across, min_step * 0.05);
                match (normal_of(add(p, offset)), normal_of(sub(p, offset))) {
                    (Some(n), Some(m)) => dot(n, m) < KINK_COSINE,
                    _ => false,
                }
            })
        };
        // Also where the crease line meets the cell: a fit point far along
        // the crease, outside it, can sit where the faces have changed.
        let kinked = kink_at(on_crease)
            || match free[..] {
                [d] => crease_span(on_crease, d, low, high)
                    .is_some_and(|(from, to)| kink_at(add(on_crease, scale(d, (from + to) / 2.)))),
                _ => false,
            };
        if !kinked {
            continue;
        }
        // A crease (or corner) just beside the cell, in a neighbour the
        // mesher left empty (all its corners on one side): the point stays
        // on the crease there, where no other triangles lie.
        let beside = match free[..] {
            [d] => Some(nearest_to_box(on_crease, d, low, high)),
            [] => Some(on_crease),
            _ => None,
        }
        .filter(|beside| {
            let gap = sub(*beside, crate::axes(|a| beside[a].clamp(low[a], high[a])));
            let target =
                crate::axes(|a| ((beside[a] - cells.min[a]) / cells.step[a]).floor() as i64);
            !patch_cells.contains(&target)
                && slot(target).is_some_and(|i| !occupied[i])
                && dot(gap, gap).sqrt() <= 0.6 * min_step
                && beside.iter().all(|c| c.is_finite())
        });
        let Some(fitted) = beside.or_else(|| {
            into_box(on_crease, &free, low, high).filter(|x| x.iter().all(|c| c.is_finite()))
        }) else {
            continue;
        };
        // Onto the exact surface: at a crease the dominant exact term (a cut
        // plane, say) pulls the point onto itself.
        let mut x = fitted;
        for _ in 0..2 {
            let value = field(x);
            let gradient = crate::axes(|a| {
                let e = epsilon.max(x[a].abs() * 1e-6);
                let (mut hi, mut lo) = (x, x);
                hi[a] += e;
                lo[a] -= e;
                (field(hi) - field(lo)) / (2. * e)
            });
            let length = dot(gradient, gradient);
            if !(value.is_finite() && length > 0.) {
                break;
            }
            x = sub(x, scale(gradient, value / length));
        }
        if !x.iter().all(|c| c.is_finite())
            || dot(sub(x, fitted), sub(x, fitted)).sqrt() > 0.1 * min_step
            || !on_surface(x)
        {
            x = fitted;
        }
        // A point the fit put off the true surface (a stray plane in the fit)
        // would dent the crease: leave the cell to the fallback below. So
        // would one on the face two pieces of a Slice share.
        if field(x).abs().partial_cmp(&(0.05 * min_step)) == Some(std::cmp::Ordering::Greater)
            || field(x).is_nan()
            || !on_surface(x)
        {
            missed.push((
                vertices.clone(),
                on_crease,
                (free_count == 1).then(|| free[0]),
                cell,
            ));
            continue;
        }
        let normal_at = |v: u32| normals[vertices.binary_search(&v).unwrap()];
        let root_at = |v: u32| roots[vertices.binary_search(&v).unwrap()];
        // A crease through a ring vertex: fan from that vertex instead of
        // adding one beside it.
        let centre = ring
            .iter()
            .copied()
            .map(|v| (dot(sub(root_at(v), x), sub(root_at(v), x)), v))
            .filter(|&(d, _)| d.sqrt() < 0.02 * min_step)
            .min_by(|p, q| p.0.total_cmp(&q.0))
            .map(|(_, v)| v);
        // Triangles of the new patch; CENTRE stands for the crease point.
        const CENTRE: u32 = u32::MAX;
        let at = |v: u32, centre_at: V3| if v == CENTRE { centre_at } else { root_at(v) };
        // Each triangle must be sturdy and face out along the surface at one
        // of its ring corners at least (a small one's facing is noise).
        let holds = |tris: &[[u32; 3]], centre_at: V3| {
            tris.len() >= 2
                && tris.iter().all(|tri| {
                    let [pa, pb, pc] = crate::map3(*tri, |v| at(v, centre_at));
                    let face = cross(sub(pb, pa), sub(pc, pa));
                    sound(pa, pb, pc)
                        && (dot(face, face).sqrt() < 1e-4 * min_step * min_step
                            || tri
                                .iter()
                                .any(|&v| v != CENTRE && dot(face, normal_at(v)) > 0.))
                })
        };
        // The plain fan: every ring edge to the centre.
        let fan = |centre: Option<u32>| -> Vec<[u32; 3]> {
            let hub = centre.unwrap_or(CENTRE);
            ring.iter()
                .enumerate()
                .map(|(i, &a)| (a, ring[(i + 1) % ring.len()]))
                .filter(|&(a, b)| a != hub && b != hub)
                .map(|(a, b)| [a, b, hub])
                .collect()
        };
        // When the patch is not star-shaped from the crease point: split the
        // ring where it crosses the crease, lay each side's chain with the
        // point flat on its own face (ear clipping), and join the sides by
        // the two triangles across the crease.
        let split = |centre_at: V3| -> Option<Vec<[u32; 3]>> {
            let side = |v: u32| dot(normal_at(v), side_a) >= dot(normal_at(v), side_b);
            let n = ring.len();
            let changes: Vec<usize> = (0..n)
                .filter(|&i| side(ring[i]) != side(ring[(i + 1) % n]))
                .collect();
            let [first, second] = changes[..] else {
                return None;
            };
            let chain = |from: usize, to: usize| -> Vec<u32> {
                let mut list = Vec::new();
                let mut i = (from + 1) % n;
                loop {
                    list.push(ring[i]);
                    if i == to {
                        break;
                    }
                    i = (i + 1) % n;
                }
                list
            };
            let (one, two) = (chain(first, second), chain(second, first));
            let mut tris = Vec::new();
            for (list, normal) in [(&one, normal_at(one[0])), (&two, normal_at(two[0]))] {
                let mut polygon: Vec<u32> = list.clone();
                polygon.push(CENTRE);
                let corners: Vec<V3> = polygon.iter().map(|&v| at(v, centre_at)).collect();
                for [i, j, k] in ear_clip(&corners, normal)? {
                    tris.push([polygon[i], polygon[j], polygon[k]]);
                }
            }
            tris.push([*one.last()?, two[0], CENTRE]);
            tris.push([*two.last()?, one[0], CENTRE]);
            Some(tris)
        };
        // A point on the cell's face can sit on a ring edge, making a needle;
        // a nudge toward the patch's middle clears it.
        let middle = scale(
            roots.iter().fold([0.; 3], |s, &p| add(s, p)),
            1. / roots.len() as f64,
        );
        // Where the crease point makes a needle or turns a triangle over, try
        // other points along the crease inside the cell first: they stay on
        // the feature. Only then nudge toward the patch's middle. Each is
        // placed only when it comes to be tried.
        let along_crease = || {
            let span = match free[..] {
                [d] => crease_span(x, d, low, high).map(|span| (d, span)),
                _ => None,
            };
            span.into_iter()
                .flat_map(move |(d, (from, to))| {
                    [0.5, 0.3, 0.7, 0.15, 0.85].into_iter().map(move |f| {
                        let mut p = add(x, scale(d, from + (to - from) * f));
                        for _ in 0..2 {
                            let value = field(p);
                            let Some(n) = normal_of(p) else { break };
                            if !value.is_finite() {
                                break;
                            }
                            p = sub(p, scale(n, value));
                        }
                        p
                    })
                })
                .filter(|p| p.iter().all(|c| c.is_finite()))
        };
        let chosen = match centre {
            Some(v) => {
                let tris = fan(Some(v));
                holds(&tris, root_at(v)).then(|| (root_at(v), tris))
            }
            None => std::iter::once(x)
                .chain(std::iter::once(()).flat_map(|()| along_crease()))
                .chain(
                    [0.01, 0.05]
                        .iter()
                        .map(|&t| add(x, scale(sub(middle, x), t))),
                )
                .find_map(|p| {
                    let tris = fan(None);
                    if holds(&tris, p) {
                        return Some((p, tris));
                    }
                    split(p).filter(|tris| holds(tris, p)).map(|tris| (p, tris))
                }),
        };
        let Some((x, patch)) = chosen else {
            missed.push((
                vertices.clone(),
                x,
                (free_count == 1).then(|| free[0]),
                cell,
            ));
            continue;
        };
        // Two cells beside one crease can find the same point on it (or one
        // a hair away): the second fan would fold back on the first across
        // the edge they share. The cell stays as the mesher made it.
        let apart = (min_step * if cut { CUT_APART } else { 1e-4 }).powi(2);
        if centre.is_none()
            && ring.iter().any(|v| {
                centres_at.get(v).is_some_and(|list| {
                    list.iter().any(|&f| {
                        let d = sub(positions[f as usize], x);
                        dot(d, d) < apart
                    })
                })
            })
        {
            continue;
        }
        // The ring moves to its exact zeros; triangles of other cells that
        // share those vertices must stay solid and keep their facing.
        let moved = |u: u32| {
            if on_ring.binary_search(&u).is_ok() {
                root_at(u)
            } else {
                positions[u as usize]
            }
        };
        let neighbours_hold = ring.iter().all(|&v| {
            !frozen(v)
                && incident[offsets[v as usize]..offsets[v as usize + 1]]
                    .iter()
                    .all(|&r| {
                        let r = r as usize;
                        if removed[r] || group.binary_search(&r).is_ok() {
                            return true;
                        }
                        let tri = triangles[r];
                        let [a, b, c] = crate::map3(tri, moved);
                        let [p, q, s] = crate::map3(tri, |u| positions[u as usize]);
                        solid(a, b, c, min_step)
                            && (!strict([a, b, c]) || needle([p, q, s], min_step))
                            && dot(cross(sub(b, a), sub(c, a)), cross(sub(q, p), sub(s, p))) > 0.
                    })
        });
        // Moving the ring to its exact zeros would spoil a neighbour (a sliver
        // turning over). Where the ring already sits on the surface, within a
        // hair, it can stay put if the patch still holds there.
        let stay = !neighbours_hold
            && ring.iter().all(|&v| {
                let d = sub(root_at(v), positions[v as usize]);
                dot(d, d).sqrt() < 1e-3 * min_step
            })
            && patch.iter().all(|tri| {
                let [pa, pb, pc] = crate::map3(*tri, |v| {
                    if v == CENTRE {
                        x
                    } else {
                        positions[v as usize]
                    }
                });
                let face = cross(sub(pb, pa), sub(pc, pa));
                sound(pa, pb, pc)
                    && (dot(face, face).sqrt() < 1e-4 * min_step * min_step
                        || tri
                            .iter()
                            .any(|&v| v != CENTRE && dot(face, normal_at(v)) > 0.))
            });
        if !neighbours_hold && !stay {
            missed.push((
                vertices.clone(),
                x,
                (free_count == 1).then(|| free[0]),
                cell,
            ));
            continue;
        }
        // The ring takes its exact zeros and the field's normals.
        for &v in &ring {
            if !stay {
                positions[v as usize] = root_at(v);
            }
            vertex_normal[v as usize] = normal_at(v);
            improved[v as usize] = true;
        }
        let feature = match centre {
            Some(v) => v,
            None => {
                positions.push(x);
                vertex_normal.push([0.; 3]);
                improved.push(false);
                crease.push(false);
                positions.len() as u32 - 1
            }
        };
        crease[feature as usize] = true;
        for &v in &ring {
            centres_at.entry(v).or_default().push(feature);
        }
        if free_count == 1 {
            if let Some(d) = unit(cross(side_a, side_b)) {
                crease_along.insert(feature, d);
            }
        }
        let owner = owner_of(group[0]);
        for &r in &group {
            removed[r] = true;
        }
        for tri in patch {
            let tri = crate::map3(tri, |v| if v == CENTRE { feature } else { v });
            // The crease point last, as the flips below expect.
            let tri = match tri.iter().position(|&v| v == feature) {
                Some(0) => [tri[1], tri[2], tri[0]],
                Some(1) => [tri[2], tri[0], tri[1]],
                _ => tri,
            };
            added.push((tri, owner));
        }
    }
    if added.is_empty() && missed.is_empty() && strays.is_empty() {
        return None;
    }
    // The region's triangles (index r), then the fans: (corners, owner,
    // rewritten, alive).
    let mut live: Vec<([u32; 3], f32, bool, bool)> = (0..region)
        .map(|r| {
            let tri = triangles[r];
            let rewrite = tri.iter().any(|&v| improved[v as usize]);
            (tri, owner_of(r), rewrite, !removed[r])
        })
        .collect();
    let first_added = live.len();
    live.extend(added.iter().map(|&(tri, owner)| (tri, owner, true, true)));
    let mut half = Edges::of(&live, positions.len());
    let face = |tri: [u32; 3], positions: &[V3]| {
        let [a, b, c] = crate::map3(tri, |v| positions[v as usize]);
        cross(sub(b, a), sub(c, a))
    };
    // A crease cell whose patch could not be rebuilt would leave a gap in
    // the crease: its vertex nearest the crease moves onto it instead, if
    // every triangle around stays sturdy and keeps its facing.
    let (around_start, around_list) = runs_around(&live, positions.len());
    let around_live = |v: u32| {
        &around_list[around_start[v as usize] as usize..around_start[v as usize + 1] as usize]
    };
    // A vertex the mesher put off the surface in a cell that stays as it is
    // (beside a crease, on a lattice edge whose ends lie under different
    // faces): it takes its exact zero, if every triangle around stays
    // sturdy and keeps its facing, or comes to face out along the surface
    // beneath it (a ledge the mesher left under a cut's edge turns into the
    // wall it should have been). A rebuilt cell's ring has taken its own.
    // Beside a cut, not onto a lattice point's doorstep (`settle`), and
    // never making a needle there (`sound`, as every other change). A held
    // cell's strays are taken too: they mend a ledge, and leaving them would
    // leave a tooth; so a needle one made would come back in every run.
    for &(v, root, normal) in &strays {
        let root = settle(root);
        if improved[v as usize] || positions[v as usize] == root {
            continue;
        }
        let around = around_live(v);
        let before = positions[v as usize];
        let old: Vec<V3> = around
            .iter()
            .map(|&i| face(live[i as usize].0, &positions))
            .collect();
        positions[v as usize] = root;
        let holds = around.iter().zip(&old).all(|(&i, old)| {
            let [p, q, r] = live[i as usize].0.map(|u| positions[u as usize]);
            let new = face(live[i as usize].0, &positions);
            sound(p, q, r)
                && (dot(new, *old).partial_cmp(&0.) == Some(std::cmp::Ordering::Greater)
                    || normal_of(scale(add(add(p, q), r), 1. / 3.))
                        .is_some_and(|n| dot(new, n) > 0.5 * dot(new, new).sqrt()))
        });
        if !holds {
            positions[v as usize] = before;
            continue;
        }
        vertex_normal[v as usize] = normal;
        for &i in around {
            live[i as usize].2 = true;
        }
    }
    for (verts, x, d, cell) in &missed {
        let target_of = |p: V3| match d {
            Some(d) => add(*x, scale(*d, dot(sub(p, *x), *d))),
            None => *x,
        };
        // At a corner, whose own cell may hold none of its third face, the
        // neighbouring cells' vertices are candidates too.
        let mut pool = verts.clone();
        if d.is_none() {
            for dz in -1..=1 {
                for dy in -1..=1 {
                    for dx in -1..=1 {
                        if let Some(list) = region_cell([cell[0] + dx, cell[1] + dy, cell[2] + dz])
                        {
                            pool.extend(list.iter().flat_map(|&r| triangles[r as usize]));
                        }
                    }
                }
            }
            pool.sort_unstable();
            pool.dedup();
        }
        let reach = if d.is_some() { 0.5 } else { 0.9 } * min_step;
        let mut options: Vec<(f64, u32, V3)> = pool
            .iter()
            .copied()
            .filter(|&v| !crease[v as usize] && !frozen(v) && !around_live(v).is_empty())
            .map(|v| {
                let p = positions[v as usize];
                let t = target_of(p);
                (dot(sub(p, t), sub(p, t)), v, t)
            })
            .filter(|&(gap, _, t)| {
                gap.sqrt() <= reach
                    && t.iter().all(|c| c.is_finite())
                    && field(t).abs().partial_cmp(&(0.02 * min_step))
                        == Some(std::cmp::Ordering::Less)
                    && on_surface(t)
                    // A failed cell's crease estimate can lie beside the
                    // crease: the target must be on a true crease, where the
                    // normals either side of it differ.
                    && d.is_none_or(|d| {
                        let Some(across) = normal_of(t).and_then(|n| unit(cross(d, n))) else {
                            return false;
                        };
                        let offset = scale(across, 0.05 * min_step);
                        match (normal_of(add(t, offset)), normal_of(sub(t, offset))) {
                            (Some(a), Some(b)) => dot(a, b) < KINK_COSINE,
                            _ => false,
                        }
                    })
            })
            .collect();
        options.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
        for &(_, v, target) in options.iter().take(4) {
            let around = around_live(v);
            // A crease point beside it already there: the two would fold
            // the triangles between them (see `CUT_APART`).
            if cut
                && near_crease(
                    around.iter().copied(),
                    &live,
                    &positions,
                    &crease,
                    target,
                    min_step,
                )
            {
                continue;
            }
            let old: Vec<V3> = around
                .iter()
                .map(|&i| face(live[i as usize].0, &positions))
                .collect();
            let before = positions[v as usize];
            positions[v as usize] = target;
            let holds = around.iter().zip(&old).all(|(&i, &o)| {
                let tri = live[i as usize].0;
                let [p, q, r] = crate::map3(tri, |u| positions[u as usize]);
                let new = face(tri, &positions);
                // Beside a cut, a triangle may keep its own facing and still
                // fold over its neighbour: it must face out where it lies.
                let out = || {
                    normal_of(scale(add(add(p, q), r), 1. / 3.)).is_some_and(|n| dot(new, n) > 0.)
                };
                sound(p, q, r) && dot(new, o) > 0. && (!cut || out())
            });
            if !holds {
                positions[v as usize] = before;
                continue;
            }
            crease[v as usize] = true;
            if let Some(d) = d {
                crease_along.insert(v, *d);
            }
            for &i in around {
                live[i as usize].2 = true;
            }
            break;
        }
    }
    // Flip each edge between two fans to join their feature points.
    // Triangles a split adds are visited too, so a crease crossing several
    // edges between two crease points is followed edge by edge.
    let mut queue: std::collections::VecDeque<usize> = (first_added..live.len()).collect();
    let mut budget = 4 * queue.len() + 64;
    // The triangles each flip or split below rewrites or adds, by corner:
    // with `around_live`, every triangle that may hold a vertex now.
    let mut rewritten: FastMap<u32, Vec<u32>> = FastMap::default();
    while let Some(i) = queue.pop_front() {
        if budget == 0 {
            break;
        }
        budget -= 1;
        let [a, b, f] = live[i].0;
        if !crease[f as usize] || crease[a as usize] || crease[b as usize] {
            continue;
        }
        let Some(&j) = half.get(&(b, a)) else {
            continue;
        };
        let j = j as usize;
        let twin = live[j].0;
        let Some(c) = (0..3).find(|&c| twin[c] == b && twin[(c + 1) % 3] == a) else {
            continue;
        };
        let g = twin[(c + 2) % 3];
        if [a, b, g].into_iter().any(frozen) {
            continue;
        }
        if !crease[g as usize] {
            // The neighbour across this edge has no crease point: put one
            // where the crease crosses the edge, splitting both triangles.
            let normal = |v: u32| {
                exact
                    .get(v as usize)
                    .copied()
                    .flatten()
                    .flatten()
                    .map(|e| e.1)
                    .or_else(|| normal_of(positions[v as usize]))
            };
            let (Some(na), Some(nb), Some(&d)) = (normal(a), normal(b), crease_along.get(&f))
            else {
                continue;
            };
            if dot(na, nb) >= FEATURE_COSINE || live[i].1 != live[j].1 {
                continue;
            }
            let (pa, pb, pf) = (
                positions[a as usize],
                positions[b as usize],
                positions[f as usize],
            );
            // Closest points of the crease line pf + t d and the segment.
            let e = sub(pb, pa);
            let w = sub(pf, pa);
            let (ee, ed, dd) = (dot(e, e), dot(e, d), dot(d, d));
            let denominator = ee * dd - ed * ed;
            if denominator.is_nan() || denominator <= 1e-12 * ee * dd {
                continue;
            }
            let s = (dot(w, e) * dd - dot(w, d) * ed) / denominator;
            if !(s > 0.02 && s < 0.98) {
                continue;
            }
            let t = (dot(w, e) * ed - dot(w, d) * ee) / denominator;
            let mut m = add(pf, scale(d, t));
            let on_edge = add(pa, scale(e, s));
            if dot(sub(m, on_edge), sub(m, on_edge)).sqrt() > 0.75 * min_step {
                continue;
            }
            for _ in 0..2 {
                let value = field(m);
                let Some(n) = normal_of(m) else { break };
                if !value.is_finite() {
                    break;
                }
                m = sub(m, scale(n, value));
            }
            // Pulled onto the face two pieces of a Slice share, and not onto
            // the surface: no split there.
            if !on_surface(m) {
                continue;
            }
            // Where the crease passes a hair from a crease point already
            // beside this edge, the split would put a second point on top of
            // it, and the triangles between them fold (see `CUT_APART`).
            if cut
                && [a, b].into_iter().any(|v| {
                    let around = around_live(v)
                        .iter()
                        .chain(rewritten.get(&v).into_iter().flatten())
                        .copied()
                        .filter(|&t| live[t as usize].0.contains(&v));
                    near_crease(around, &live, &positions, &crease, m, min_step)
                })
            {
                continue;
            }
            let id = positions.len() as u32;
            positions.push(m);
            // The split point last in the far triangles too, so the crease
            // can be followed on across their far edges.
            let tris = [[a, id, f], [id, b, f], [g, b, id], [a, g, id]];
            let checks = tris.iter().zip([na, nb, nb, na]).all(|(tri, n)| {
                let [p, q, r] = crate::map3(*tri, |u| positions[u as usize]);
                sound(p, q, r) && dot(face(*tri, &positions), n) > 0.
            });
            if !checks {
                positions.pop();
                continue;
            }
            vertex_normal.push([0.; 3]);
            improved.push(false);
            crease.push(true);
            crease_along.insert(id, d);
            for (x, y) in [(a, b), (b, f), (f, a), (b, a), (a, g), (g, b)] {
                half.remove(&(x, y));
            }
            live[i].0 = tris[0];
            live[j].0 = tris[2];
            live[j].2 = true;
            live.push((tris[1], live[i].1, true, true));
            live.push((tris[3], live[i].1, true, true));
            let n = live.len();
            for (k, tri) in [
                (i, tris[0]),
                (j, tris[2]),
                (n - 2, tris[1]),
                (n - 1, tris[3]),
            ] {
                for c in 0..3 {
                    half.insert((tri[c], tri[(c + 1) % 3]), k as u32);
                    if cut {
                        rewritten.entry(tri[c]).or_default().push(k as u32);
                    }
                }
            }
            queue.push_back(j);
            queue.push_back(n - 1);
            continue;
        }
        if g == f
            || half.contains_key(&(f, g))
            || half.contains_key(&(g, f))
            || live[i].1 != live[j].1
        {
            continue;
        }
        // Only an edge across the crease (its ends on differently facing
        // sides) flips, and each new triangle faces out along its own side.
        let normal = |v: u32| {
            exact
                .get(v as usize)
                .copied()
                .flatten()
                .flatten()
                .map(|e| e.1)
        };
        let (Some(na), Some(nb)) = (normal(a), normal(b)) else {
            continue;
        };
        if dot(na, nb) >= FEATURE_COSINE {
            continue;
        }
        let one = [a, g, f];
        let two = [g, b, f];
        let corners = |t: [u32; 3]| crate::map3(t, |u| positions[u as usize]);
        let ([p1, q1, r1], [p2, q2, r2]) = (corners(one), corners(two));
        if !sound(p1, q1, r1) || !sound(p2, q2, r2) {
            continue;
        }
        if !(dot(face(one, &positions), na) > 0. && dot(face(two, &positions), nb) > 0.) {
            continue;
        }
        for (x, y) in [(a, b), (b, f), (f, a), (b, a), (a, g), (g, b)] {
            half.remove(&(x, y));
        }
        live[i].0 = one;
        live[j].0 = two;
        live[j].2 = true;
        for (k, tri) in [(i, one), (j, two)] {
            for c in 0..3 {
                half.insert((tri[c], tri[(c + 1) % 3]), k as u32);
                if cut {
                    rewritten.entry(tri[c]).or_default().push(k as u32);
                }
            }
        }
    }
    // Each vertex's live triangles as the flips left them: the corners and
    // slides below move vertices, not triangles.
    let (around_start, around_list) = runs_around(&live, positions.len());
    let live_around = |v: u32| {
        &around_list[around_start[v as usize] as usize..around_start[v as usize + 1] as usize]
    };
    // Corners: where the crease lines through nearby crease points meet. A
    // corner whose tip falls in a cell the mesher left empty is seen by no
    // single cell; two of its edges' crease points find it. The nearest vertex
    // moves onto it when no triangle around it turns over.
    {
        let directed: Vec<u32> = (0..positions.len() as u32)
            .filter(|&v| crease[v as usize] && crease_along.contains_key(&v))
            .collect();
        let along: Vec<V3> = directed.iter().map(|v| crease_along[v]).collect();
        let bucket = |p: V3| {
            [0, 1, 2].map(|a| ((p[a] - cells.min[a]) / (2. * cells.step[a])).floor() as i64)
        };
        // Each bucket's crease points, by their place in `directed`.
        let mut buckets: FastMap<[i64; 3], Vec<u32>> = FastMap::default();
        for (k, &v) in directed.iter().enumerate() {
            buckets
                .entry(bucket(positions[v as usize]))
                .or_default()
                .push(k as u32);
        }
        let mut corners: Vec<V3> = Vec::new();
        for (k, &f) in directed.iter().enumerate() {
            let (pf, df) = (positions[f as usize], along[k]);
            let home = bucket(pf);
            for dz in -1..=1 {
                for dy in -1..=1 {
                    for dx in -1..=1 {
                        let Some(list) = buckets.get(&[home[0] + dx, home[1] + dy, home[2] + dz])
                        else {
                            continue;
                        };
                        for &j in list {
                            let g = directed[j as usize];
                            if g <= f {
                                continue;
                            }
                            let (pg, dg) = (positions[g as usize], along[j as usize]);
                            let cosine = dot(df, dg);
                            if cosine.abs() > 0.8
                                || dot(sub(pg, pf), sub(pg, pf)).sqrt() > 2.5 * min_step
                            {
                                continue;
                            }
                            // Closest points of the two lines.
                            let w = sub(pf, pg);
                            let (b, d, e) = (cosine, dot(df, w), dot(dg, w));
                            let denominator = 1. - b * b;
                            let s = (b * e - d) / denominator;
                            let t = (e - b * d) / denominator;
                            let (a, c) = (add(pf, scale(df, s)), add(pg, scale(dg, t)));
                            let gap = sub(a, c);
                            let corner = scale(add(a, c), 0.5);
                            if dot(gap, gap).sqrt() > 0.05 * min_step
                                || s.abs() > 2. * min_step
                                || t.abs() > 2. * min_step
                                || !corner.iter().all(|x| x.is_finite())
                                || field(corner).abs() > 0.02 * min_step
                                || !on_surface(corner)
                            {
                                continue;
                            }
                            if !corners.iter().any(|&k| {
                                dot(sub(k, corner), sub(k, corner)).sqrt() < 0.2 * min_step
                            }) {
                                corners.push(corner);
                            }
                        }
                    }
                }
            }
        }
        if !corners.is_empty() {
            // The live vertices by lattice cell, kept where they are as they
            // move: those within 0.9 of the smallest step of a point lie in
            // its cell or the 26 around it. Only those cells are searched, and
            // a vertex moves only from one of them into a corner's own.
            let home =
                |p: V3| [0, 1, 2].map(|a| ((p[a] - cells.min[a]) / cells.step[a]).floor() as i64);
            let mut searched: crate::fasthash::FastSet<[i64; 3]> = Default::default();
            for corner in &corners {
                let at = home(*corner);
                for dz in -1..=1 {
                    for dy in -1..=1 {
                        for dx in -1..=1 {
                            searched.insert([at[0] + dx, at[1] + dy, at[2] + dz]);
                        }
                    }
                }
            }
            let mut near: FastMap<[i64; 3], Vec<u32>> = FastMap::default();
            for v in 0..positions.len() as u32 {
                if !live_around(v).is_empty() {
                    let cell = home(positions[v as usize]);
                    if searched.contains(&cell) {
                        near.entry(cell).or_default().push(v);
                    }
                }
            }
            for corner in corners {
                // Already there?
                let at = home(corner);
                let mut options: Vec<(f64, u32)> = Vec::new();
                for dz in -1..=1 {
                    for dy in -1..=1 {
                        for dx in -1..=1 {
                            let Some(list) = near.get(&[at[0] + dx, at[1] + dy, at[2] + dz]) else {
                                continue;
                            };
                            for &v in list {
                                let gap = dot(
                                    sub(positions[v as usize], corner),
                                    sub(positions[v as usize], corner),
                                );
                                if gap.sqrt() <= 0.9 * min_step && !frozen(v) {
                                    options.push((gap, v));
                                }
                            }
                        }
                    }
                }
                options.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
                if options
                    .first()
                    .is_some_and(|&(gap, _)| gap.sqrt() < 0.02 * min_step)
                {
                    continue;
                }
                for &(_, v) in options.iter().take(6) {
                    let ring = live_around(v);
                    let old: Vec<V3> = ring
                        .iter()
                        .map(|&i| face(live[i as usize].0, &positions))
                        .collect();
                    let before = positions[v as usize];
                    positions[v as usize] = corner;
                    let holds = ring.iter().zip(&old).all(|(&i, &o)| {
                        let tri = live[i as usize].0;
                        let [p, q, r] = crate::map3(tri, |u| positions[u as usize]);
                        sound(p, q, r) && dot(face(tri, &positions), o) > 0.
                    });
                    if !holds {
                        positions[v as usize] = before;
                        continue;
                    }
                    let (from, to) = (home(before), home(corner));
                    if from != to {
                        if let Some(list) = near.get_mut(&from) {
                            list.retain(|&u| u != v);
                        }
                        near.entry(to).or_default().push(v);
                    }
                    crease[v as usize] = true;
                    crease_along.remove(&v);
                    for &i in ring {
                        live[i as usize].2 = true;
                    }
                    break;
                }
            }
        }
    }
    let is_feature = |v: u32| crease[v as usize];
    // Where a crease passes between two cells that meet only along a lattice
    // edge, no flip can join their feature points: the crease runs through
    // the vertex on that edge, a little off it. Slide such a vertex, joined
    // to exactly two unjoined feature points, onto the segment between them.
    let mut snapped = vec![false; positions.len()];
    for v in 0..first_feature {
        let around = live_around(v);
        if crease[v as usize] || !improved[v as usize] || around.is_empty() || frozen(v) {
            continue;
        }
        let mut features: Vec<u32> = around
            .iter()
            .flat_map(|&i| live[i as usize].0)
            .filter(|&u| is_feature(u))
            .collect();
        features.sort_unstable();
        features.dedup();
        // Of the unjoined pairs of crease points beside it, the one whose
        // segment, running along their crease, passes nearest.
        let p = positions[v as usize];
        let mut best: Option<(f64, V3, V3)> = None;
        for (k, &f) in features.iter().enumerate() {
            for &g in &features[k + 1..] {
                if half.contains_key(&(f, g)) || half.contains_key(&(g, f)) {
                    continue;
                }
                let (pf, pg) = (positions[f as usize], positions[g as usize]);
                let segment = sub(pg, pf);
                let length = dot(segment, segment);
                if length.is_nan() || length <= 0. {
                    continue;
                }
                let straight = [f, g].iter().all(|u| {
                    crease_along
                        .get(u)
                        .is_none_or(|&d| dot(d, segment).abs() >= 0.8 * length.sqrt())
                });
                let t = dot(sub(p, pf), segment) / length;
                if !straight || !(t > 0.05 && t < 0.95) {
                    continue;
                }
                let target = add(pf, scale(segment, t));
                let gap = dot(sub(p, target), sub(p, target));
                if best.is_none_or(|(b, _, _)| gap < b) {
                    best = Some((gap, target, segment));
                }
            }
        }
        let Some((gap, target, segment)) = best else {
            continue;
        };
        // The segment can cut a corner between two different creases, or run
        // inside a curved one: the vertex moves only onto the true surface,
        // and onto a true crease there (the normals either side of it differ).
        let on_crease = || {
            let (Some(n), Some(along)) = (normal_of(target), unit(segment)) else {
                return false;
            };
            let Some(across) = unit(cross(along, n)) else {
                return false;
            };
            let offset = scale(across, 0.05 * min_step);
            match (
                normal_of(add(target, offset)),
                normal_of(sub(target, offset)),
            ) {
                (Some(a), Some(b)) => dot(a, b) < KINK_COSINE,
                _ => false,
            }
        };
        if gap.sqrt() > 0.5 * min_step
            || field(target).abs().partial_cmp(&(0.02 * min_step)) != Some(std::cmp::Ordering::Less)
            || !on_surface(target)
            || !on_crease()
        {
            continue;
        }
        let before = positions[v as usize];
        let faces = |positions: &[V3]| {
            around
                .iter()
                .map(|&i| face(live[i as usize].0, positions))
                .collect::<Vec<_>>()
        };
        let old = faces(&positions);
        positions[v as usize] = target;
        let new = faces(&positions);
        let degenerate = around.iter().zip(&new).any(|(&i, &n)| {
            let [p, q, r] = live[i as usize].0.map(|u| positions[u as usize]);
            // Beside a cut, as for a vertex moved onto a missed crease.
            let out =
                || normal_of(scale(add(add(p, q), r), 1. / 3.)).is_some_and(|m| dot(n, m) > 0.);
            !sound(p, q, r) || cut && !out()
        });
        if degenerate
            || old
                .iter()
                .zip(&new)
                .any(|(a, b)| dot(*a, *b).partial_cmp(&0.) != Some(std::cmp::Ordering::Greater))
        {
            positions[v as usize] = before;
            continue;
        }
        snapped[v as usize] = true;
        for &i in around {
            live[i as usize].2 = true;
        }
    }
    // (A form that holds a Slice's pieces, meshed to leave Esper, drops them
    // too: the cut one side of it keeps makes a crease along the rim.)
    let fins = export || apart;
    if fins {
        drop_fins(&mut live, &positions);
    }
    // Each region triangle's corners as the mesher made them.
    let made = |r: usize| {
        let t = origin[r] as usize;
        [0, 7, 14].map(|c| {
            let k = &soup[t * FLOATS + c..t * FLOATS + c + 3];
            [k[0] as f64, k[1] as f64, k[2] as f64]
        })
    };
    // Only an export with stored volumes is checked (`Options::export`;
    // a primitive's exact field has `pins` off).
    let faults = if pins && export {
        faults(&live, &positions, cells, first_added, &made, &strict)
    } else {
        Vec::new()
    };
    // Write back in the original order: untouched triangles exactly as they
    // were; changed ones take each vertex's normal, and the face's own normal
    // at a crease point; the fans follow.
    let is_feature = |v: u32| crease[v as usize] || snapped[v as usize];
    let mut output: Vec<f32> = Vec::with_capacity(soup.len() + added.len() * FLOATS);
    // Untouched triangles (outside the region, or in it and unchanged) are
    // copied a run at a time.
    let mut kept = 0;
    for t in 0..count {
        let r = region_of[t];
        if r == u32::MAX || live[r as usize].3 && !live[r as usize].2 {
            continue;
        }
        output.extend_from_slice(&soup[kept * FLOATS..t * FLOATS]);
        kept = t + 1;
        // Changed (and still there) or removed.
        let (tri, owner, _, alive) = live[r as usize];
        if alive {
            write(
                &mut output,
                tri,
                owner,
                &positions,
                &vertex_normal,
                &is_feature,
                &face,
                &normal_of,
            );
        }
    }
    output.extend_from_slice(&soup[kept * FLOATS..count * FLOATS]);
    for &(tri, owner, _, alive) in &live[first_added..] {
        // (Only `drop_fins` drops one: none without `Options::export` or
        // `Options::apart`.)
        if fins && !alive {
            continue;
        }
        write(
            &mut output,
            tri,
            owner,
            &positions,
            &vertex_normal,
            &is_feature,
            &face,
            &normal_of,
        );
    }
    Some((output, faults))
}

/// The cells of the triangles sharpening changed that the print check would
/// find fault with, as written (in f32): one crossing another triangle
/// (`printcheck::intersects`, at its tolerance for these coordinates), or
/// a `needle` beside a cut (`strict`) where the mesher's triangle was
/// none. Only triangles of the region can meet a changed one: every change
/// lies a cell or more inside it.
fn faults(
    live: &[([u32; 3], f32, bool, bool)],
    positions: &[V3],
    cells: &Cells,
    region: usize,
    made: &dyn Fn(usize) -> [V3; 3],
    strict: &dyn Fn([V3; 3]) -> bool,
) -> Vec<[i64; 3]> {
    let written = |v: u32| positions[v as usize].map(|x| x as f32 as f64);
    let corners = |tri: [u32; 3]| crate::map3(tri, written);
    // Corners as the print check welds them: by their written position (two
    // vertices can be written to one point, a fan's centre onto a corner).
    let mut welded: FastMap<[u32; 3], u32> = FastMap::default();
    let mut weld = vec![NONE; positions.len()];
    for entry in live.iter().filter(|entry| entry.3) {
        for v in entry.0 {
            if weld[v as usize] == NONE {
                let key = written(v).map(|x| if x == 0. { 0 } else { (x as f32).to_bits() });
                let next = welded.len() as u32;
                weld[v as usize] = *welded.entry(key).or_insert(next);
            }
        }
    }
    let ids = |tri: [u32; 3]| tri.map(|v| weld[v as usize]);
    let largest = live
        .iter()
        .filter(|entry| entry.3)
        .flat_map(|entry| entry.0)
        .map(|v| written(v).iter().fold(0f64, |m, x| m.max(x.abs())))
        .fold(0f64, f64::max);
    let near = crate::printcheck::tolerance(largest);
    let cell_of = |p: V3| [0, 1, 2].map(|a| ((p[a] - cells.min[a]) / cells.step[a]).floor() as i64);
    // Each live triangle under every cell its box (padded) touches.
    let mut grid: FastMap<[i64; 3], Vec<u32>> = FastMap::default();
    let reach = |tri: [u32; 3]| {
        let (low, high) = crate::printcheck::bounds(&corners(tri), 2. * near);
        (cell_of(low), cell_of(high))
    };
    for (i, entry) in live.iter().enumerate() {
        if !entry.3 {
            continue;
        }
        let (low, high) = reach(entry.0);
        if (0..3).any(|a| high[a] - low[a] > 4) {
            continue;
        }
        for z in low[2]..=high[2] {
            for y in low[1]..=high[1] {
                for x in low[0]..=high[0] {
                    grid.entry([x, y, z]).or_default().push(i as u32);
                }
            }
        }
    }
    let min_step = cells.step.iter().copied().fold(f64::INFINITY, f64::min);
    let mut found = Vec::new();
    #[cfg(test)]
    NEEDLES.with(|needles| needles.set(0));
    let mut seen: crate::fasthash::FastSet<(u32, u32)> = Default::default();
    for (i, entry) in live.iter().enumerate() {
        if !(entry.2 && entry.3) {
            continue;
        }
        let p = corners(entry.0);
        let centre = cell_of(scale(add(add(p[0], p[1]), p[2]), 1. / 3.));
        // A needle where the mesher's triangle was none (Mesh Master
        // cleans the mesher's own).
        let thin = strict(p) && (i >= region || !needle(made(i), min_step));
        if thin {
            #[cfg(test)]
            NEEDLES.with(|needles| needles.set(needles.get() + 1));
            found.push(centre);
            continue;
        }
        let (low, high) = reach(entry.0);
        let mut crossed = false;
        'cells: for z in low[2]..=high[2] {
            for y in low[1]..=high[1] {
                for x in low[0]..=high[0] {
                    for &j in grid.get(&[x, y, z]).map(Vec::as_slice).unwrap_or_default() {
                        if j as usize == i {
                            continue;
                        }
                        let pair = (j.min(i as u32), j.max(i as u32));
                        if !seen.insert(pair) {
                            continue;
                        }
                        let other = live[j as usize].0;
                        if crate::printcheck::intersects(
                            ids(entry.0),
                            p,
                            ids(other),
                            corners(other),
                            near,
                        ) {
                            let q = corners(other);
                            found.push(cell_of(scale(add(add(q[0], q[1]), q[2]), 1. / 3.)));
                            crossed = true;
                            break 'cells;
                        }
                    }
                }
            }
        }
        if crossed {
            found.push(centre);
        }
    }
    found.sort_unstable();
    found.dedup();
    found
}

/// Two neighbouring cells rebuilt about one crease can each close their
/// patch with a triangle lying in the face they share, on the same three
/// points and facing opposite ways: a fin of no thickness, whose edges are
/// each used twice each way, so the export is not closed (Mesh Master
/// refuses it). The two cancel: both go, and the patches meet along the
/// fin's edges as the rest of the surface does.
fn drop_fins(live: &mut [([u32; 3], f32, bool, bool)], positions: &[V3]) {
    // Corners as written, by their bits: one way round and the other.
    type Ways = (Vec<usize>, Vec<usize>);
    let mut ways: FastMap<[[u32; 3]; 3], Ways> = FastMap::default();
    for (i, entry) in live.iter().enumerate() {
        if !entry.3 {
            continue;
        }
        let c = entry
            .0
            .map(|v| positions[v as usize].map(|x| (x as f32).to_bits()));
        if c[0] == c[1] || c[1] == c[2] || c[2] == c[0] {
            continue;
        }
        // Turned to start at the least corner: the other two in order or not.
        let first = (0..3).min_by_key(|&k| c[k]).unwrap_or(0);
        let (a, b, d) = (c[first], c[(first + 1) % 3], c[(first + 2) % 3]);
        let key = [a, b.min(d), b.max(d)];
        let (forward, backward) = ways.entry(key).or_default();
        if b < d {
            forward.push(i);
        } else {
            backward.push(i);
        }
    }
    for (forward, backward) in ways.values() {
        for (&f, &b) in forward.iter().zip(backward) {
            live[f].3 = false;
            live[b].3 = false;
        }
    }
}

/// Candidate cells' triangles (in triangle order) sorted by cell and then
/// triangle, as `sort_unstable` sorts them: a cell's triangles come
/// together, so its runs are sorted as wholes, by cell and first triangle.
fn sort_runs(keyed: &mut Vec<([i64; 3], u32)>) {
    let mut runs: Vec<(usize, usize)> = Vec::new();
    let mut start = 0;
    for i in 1..=keyed.len() {
        if i == keyed.len() || keyed[i].0 != keyed[start].0 || keyed[i].1 < keyed[i - 1].1 {
            runs.push((start, i));
            start = i;
        }
    }
    runs.sort_unstable_by(|a, b| keyed[a.0].cmp(&keyed[b.0]));
    *keyed = runs
        .iter()
        .flat_map(|&(from, to)| keyed[from..to].iter().copied())
        .collect();
}

/// Each vertex's live triangles (`vertices` of them), in order: where each
/// one's run of the list starts, and the list (a list per vertex was a
/// small allocation for every one).
fn runs_around(live: &[([u32; 3], f32, bool, bool)], vertices: usize) -> (Vec<u32>, Vec<u32>) {
    let mut start = vec![0u32; vertices + 1];
    for entry in live.iter().filter(|entry| entry.3) {
        for &v in &entry.0 {
            start[v as usize + 1] += 1;
        }
    }
    for v in 0..vertices {
        start[v + 1] += start[v];
    }
    let mut list = vec![0u32; start[vertices] as usize];
    let mut fill = start.clone();
    for (i, entry) in live.iter().enumerate() {
        if entry.3 {
            for &v in &entry.0 {
                list[fill[v as usize] as usize] = i as u32;
                fill[v as usize] += 1;
            }
        }
    }
    (start, list)
}

#[allow(clippy::too_many_arguments)]
fn write(
    output: &mut Vec<f32>,
    tri: [u32; 3],
    owner: f32,
    positions: &[V3],
    vertex_normal: &[V3],
    is_feature: &impl Fn(u32) -> bool,
    face: &impl Fn([u32; 3], &[V3]) -> V3,
    normal_of: &impl Fn(V3) -> Option<V3>,
) {
    let flat = unit(face(tri, positions)).unwrap_or([0.; 3]);
    let centroid = scale(
        tri.iter()
            .fold([0.; 3], |s, &v| add(s, positions[v as usize])),
        1. / 3.,
    );
    for v in tri {
        let p = positions[v as usize];
        let n = if is_feature(v) {
            // The field's normal on this triangle's own face, just off the
            // crease point: shading meets its neighbours' smoothly while the
            // crease stays sharp. A thin triangle along the crease keeps the
            // first sample within reach of the other face, whose blended
            // normal would shade a band: look further in, and take only a
            // normal that agrees with this face.
            [0.1, 0.35, 1.]
                .iter()
                .find_map(|&t| {
                    normal_of(add(p, scale(sub(centroid, p), t))).filter(|&n| dot(n, flat) > 0.97)
                })
                .unwrap_or(flat)
        } else {
            vertex_normal[v as usize]
        };
        output.extend_from_slice(&[
            p[0] as f32,
            p[1] as f32,
            p[2] as f32,
            n[0] as f32,
            n[1] as f32,
            n[2] as f32,
            owner,
        ]);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // A small xorshift: the same draws every run.
    fn draws() -> impl FnMut(u32) -> u32 {
        let mut state = 0x9e37_79b9_7f4a_7c15u64;
        move |n| {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            (state % n as u64) as u32
        }
    }

    // The edges answer as a map of them does: built from live triangles in
    // order (some removed, some holding an edge twice), then changed as the
    // flips change them, past the vertices they began with too.
    #[test]
    fn edges_answer_as_a_map_does() {
        let mut next = draws();
        for vertices in [4u32, 30, 400] {
            let live: Vec<([u32; 3], f32, bool, bool)> = (0..vertices * 3)
                .map(|_| {
                    let tri = [next(vertices), next(vertices), next(vertices)];
                    (tri, 0., false, next(5) > 0)
                })
                .collect();
            let mut edges = Edges::of(&live, vertices as usize);
            let mut map: std::collections::HashMap<(u32, u32), u32> = Default::default();
            for (i, entry) in live.iter().enumerate().filter(|(_, entry)| entry.3) {
                for c in 0..3 {
                    map.insert((entry.0[c], entry.0[(c + 1) % 3]), i as u32);
                }
            }
            for step in 0..20_000u32 {
                let edge = (next(vertices + 4), next(vertices + 4));
                match next(4) {
                    0 => {
                        edges.insert(edge, step);
                        map.insert(edge, step);
                    }
                    1 => {
                        edges.remove(&edge);
                        map.remove(&edge);
                    }
                    _ => {}
                }
                let probe = (next(vertices + 4), next(vertices + 4));
                assert_eq!(
                    edges.get(&probe),
                    map.get(&probe),
                    "{vertices} vertices, step {step}"
                );
                assert_eq!(edges.contains_key(&probe), map.contains_key(&probe));
            }
            for (edge, triangle) in &map {
                assert_eq!(edges.get(edge), Some(triangle));
            }
        }
    }

    // Ids come in the order keys first come, and are found again.
    #[test]
    fn ids_follow_first_use() {
        let mut next = draws();
        let mut ids: crate::fasthash::Ids<3> = crate::fasthash::Ids::new(0, 0);
        let mut first: Vec<[u32; 3]> = Vec::new();
        for _ in 0..5000 {
            let key = [next(9), next(9), next(9)];
            let (id, new) = ids.id(key);
            match first.iter().position(|k| *k == key) {
                Some(seen) => assert_eq!((id, new), (seen as u32, false)),
                None => {
                    assert_eq!((id, new), (first.len() as u32, true));
                    first.push(key);
                }
            }
        }
        for (id, key) in first.iter().enumerate() {
            assert_eq!(ids.get(key), Some(id as u32));
        }
        assert_eq!(ids.get(&[9, 9, 9]), None);
    }
}
