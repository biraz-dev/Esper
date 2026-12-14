//! Signed-distance primitives, Boolean operations, and a marching-tetrahedra
//! mesher. All calculations use world coordinates; no mesh Boolean library or
//! Rust/JavaScript binding dependency is required.
use std::sync::atomic::{AtomicUsize, Ordering};

const RECORD: usize = 19;
const SHAPE_RECORD: usize = 32;
const MAX_CONTOUR_POINTS: usize = 512;
// How far a polygon's sampled outline may reach from its origin, in its own
// units. Its points and their handles lie within ±1000 (src/sdf-primitives.ts
// validateContour), and the curve between two points reaches at most three
// quarters of a handle beyond them, so within ±1750.
const MAX_CONTOUR_REACH: f32 = 2000.;
// Matches the finest analytic sampling tier; output remains separately bounded.
const MAX_CELLS: usize = 1_800_000;
const MAX_OBJECTS: usize = 256;
const MAX_FLOATS: usize = 14_000_000;
// Imported CPU fields can use a larger user-selected working allowance without
// changing the existing analytic primitive mesher's limits.
const MAX_SAMPLED_CELLS: usize = 8_000_000;
const MAX_SAMPLED_FLOATS: usize = 56_000_000;
/// Where a hard cut crosses a stored volume, how near zero a sample may lie,
/// in steps (see `triangulate_with`'s `cut`); for any export with a stored
/// volume, see `kept_off_zero`.
const CUT_NUDGE: f32 = 1e-2;
/// How near zero an export's sample may lie where a stored volume takes
/// part, in steps (`kept_off_zero`).
const KEEP_OFF: f32 = 0.015;
/// Below this, in steps, a sample's sign is noise (`kept_off_zero`).
const SIGNLESS: f32 = 1e-6;

/// An export's sample where a stored volume takes part (field.rs
/// `Plan::keeps_off_zero`), kept off zero before anything meshes it. A
/// sample a hair from zero puts the vertices of every edge it ends on
/// almost onto it: a cap of specks about its lattice point, with needles
/// hanging from it, which Mesh Master's print check finds as slivers and
/// crossings. Such a sample is moved out to `KEEP_OFF` of a step, keeping
/// its sign. One within a millionth of a step has no sign to keep (a face
/// lying on a lattice plane gives zeros and noise of either sign, and a
/// surface folded through them): it counts as outside, as zero does.
/// Either way the surface moves `KEEP_OFF` of a step at most. Measured on
/// 300 random uncut converted shapes, failing the print check: 89 as they
/// were, 3 at a hundredth of a step (whose caps, about 0.014 of a step
/// across, are just too large for Mesh Master to collapse as specks), none
/// at `KEEP_OFF`. The value and the step alone decide, so every chunk reads
/// each sample alike, and the finer mesher (adaptive.rs) keeps its own
/// samples the same way at its own step.
pub(crate) fn kept_off_zero(value: f32, step: f64) -> f32 {
    let step = step as f32;
    let nudge = step * KEEP_OFF;
    if value.abs() < step * SIGNLESS {
        nudge
    } else if value.abs() < nudge {
        nudge.copysign(value)
    } else {
        value
    }
}
type Point = [f32; 3];

#[derive(Clone, Copy)]
struct Vertex {
    position: Point,
    normal: Point,
}

#[derive(Clone, Copy)]
struct Primitive<'a> {
    kind: u32,
    operation: u32,
    blend: f32,
    scale: f32,
    inverse: [f32; 16],
    // radius, width, height, depth, bottom/top radius, major/tube radius, bevel, sweep.
    parameters: [f32; 10],
    contour: &'a [[f32; 2]],
    /// Which groups it cuts or belongs to (see scope.rs); 0 for none.
    scope: u32,
}

fn dot(a: Point, b: Point) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn sub(a: Point, b: Point) -> Point {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
fn cross(a: Point, b: Point) -> Point {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}
fn unit(v: Point) -> Option<Point> {
    let length = dot(v, v).sqrt();
    (length.is_finite() && length > 0.).then(|| crate::map3(v, |value| value / length))
}

// IQ's exact capped-cone distance, including both end caps.
fn cone_distance(p: Point, bottom: f32, top: f32, half_height: f32) -> f32 {
    let q = [p[0].hypot(p[2]), p[1]];
    let ca = [
        q[0] - q[0].min(if q[1] < 0. { bottom } else { top }),
        q[1].abs() - half_height,
    ];
    let k = [top - bottom, 2. * half_height];
    let t = (((top - q[0]) * k[0] + (half_height - q[1]) * k[1]) / (k[0] * k[0] + k[1] * k[1]))
        .clamp(0., 1.);
    let cb = [q[0] - top + k[0] * t, q[1] - half_height + k[1] * t];
    let sign = if cb[0] < 0. && ca[1] < 0. { -1. } else { 1. };
    sign * (ca[0] * ca[0] + ca[1] * ca[1])
        .min(cb[0] * cb[0] + cb[1] * cb[1])
        .sqrt()
}

fn default_parameters(kind: u32) -> [f32; 10] {
    [
        1.,
        2. / 3.0_f32.sqrt(),
        2.,
        2. / 3.0_f32.sqrt(),
        0.75,
        if kind == 2 { 0. } else { 0.75 },
        0.7,
        0.25,
        0.,
        std::f32::consts::TAU,
    ]
}

fn polygon_distance(point: [f32; 2], contour: &[[f32; 2]]) -> f32 {
    let mut distance = f32::INFINITY;
    let mut inside = false;
    for i in 0..contour.len() {
        let a = contour[i];
        let b = contour[(i + 1) % contour.len()];
        let edge = [b[0] - a[0], b[1] - a[1]];
        let relative = [point[0] - a[0], point[1] - a[1]];
        let length = edge[0] * edge[0] + edge[1] * edge[1];
        let t = if length > 0. {
            ((relative[0] * edge[0] + relative[1] * edge[1]) / length).clamp(0., 1.)
        } else {
            0.
        };
        distance = distance.min((relative[0] - edge[0] * t).hypot(relative[1] - edge[1] * t));
        if (a[1] > point[1]) != (b[1] > point[1])
            && point[0] < a[0] + (point[1] - a[1]) * edge[0] / edge[1]
        {
            inside = !inside;
        }
    }
    if inside {
        -distance
    } else {
        distance
    }
}

fn extrude(distance: f32, height_distance: f32) -> f32 {
    distance.max(0.).hypot(height_distance.max(0.)) + distance.max(height_distance).min(0.)
}

impl<'a> Primitive<'a> {
    /// A solid unit sphere in no group, for set-ups that need some shape.
    fn default_sphere() -> Primitive<'static> {
        Primitive {
            kind: 0,
            operation: 0,
            blend: 0.,
            scale: 1.,
            inverse: [
                1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1.,
            ],
            parameters: default_parameters(0),
            contour: &[],
            scope: 0,
        }
    }

    fn read(row: &[f32]) -> Option<Self> {
        if row.len() != RECORD
            || !row.iter().all(|value| value.is_finite())
            || row[0] < 0.
            || row[0] >= 15.
            || row[0].fract() != 0.
            || row[1] < 0.
            || row[2] <= 0.
        {
            return None;
        }
        let kind = row[0] as u32 % 3;
        let mut parameters = default_parameters(kind);
        // The legacy cube had the same extent on all three axes.
        if kind == 1 {
            parameters[2] = parameters[1];
        }
        Some(Self {
            kind,
            operation: row[0] as u32 / 3,
            blend: row[1],
            scale: row[2],
            inverse: row[3..].try_into().ok()?,
            parameters,
            contour: &[],
            scope: 0,
        })
    }

    fn read_shape(row: &[f32], contours: &'a [[f32; 2]]) -> Option<Self> {
        if row.len() != SHAPE_RECORD
            || !row.iter().all(|value| value.is_finite())
            || row[0] < 0.
            || row[0] >= 30.
            || row[0].fract() != 0.
            || row[1] < 0.
            || row[2] <= 0.
        {
            return None;
        }
        let kind = row[0] as u32 % 6;
        let parameters: [f32; 10] = row[19..29].try_into().ok()?;
        let [radius, width, height, depth, bottom, top, major, tube, bevel, sweep] = parameters;
        if parameters.iter().any(|value| *value < 0. || *value > 1000.)
            || height <= 0.
            || sweep <= 0.
            || sweep > std::f32::consts::TAU + 1e-5
            || kind == 0 && radius <= 0.
            || kind == 1 && (width <= 0. || depth <= 0.)
            || (kind == 2 || kind == 3) && bottom + top <= 0.
            || kind == 4 && (major <= 0. || tube <= 0.)
            || bevel > 1000.
        {
            return None;
        }
        let offset = row[29];
        let count = row[30];
        if !crate::scope::valid(row[31] as f64) {
            return None;
        }
        if offset < 0.
            || count < 0.
            || offset.fract() != 0.
            || count.fract() != 0.
            || count > MAX_CONTOUR_POINTS as f32
        {
            return None;
        }
        let offset = offset as usize;
        let count = count as usize;
        let contour = contours.get(offset..offset.checked_add(count)?)?;
        if kind == 5 && contour.len() < 3 {
            return None;
        }
        Some(Self {
            kind,
            operation: row[0] as u32 / 6,
            blend: row[1],
            scale: row[2],
            inverse: row[3..19].try_into().ok()?,
            parameters,
            contour,
            scope: row[31] as u32,
        })
    }

    fn distance(&self, world: Point) -> f32 {
        let m = &self.inverse;
        let p = crate::axes(|i| {
            m[i] * world[0] + m[i + 4] * world[1] + m[i + 8] * world[2] + m[i + 12]
        });
        let [radius, width, height, depth, bottom, top, major, tube, bevel, sweep] =
            self.parameters;
        let distance = match self.kind {
            // A ball scaled unevenly comes as an ellipsoid in a rigid frame
            // (src/sdf-primitives.ts absorbedPrimitive): a ball has no bevel,
            // and that place says so, its semi-axes in the three sizes.
            0 if bevel >= 0.5 => crate::ellipsoid::distance(p, [width, height, depth]),
            0 => dot(p, p).sqrt() - radius,
            1 => {
                let b = bevel.min(width.min(height).min(depth) * 0.49);
                let size = [width, height, depth];
                let q = crate::axes(|i| p[i].abs() - size[i] * 0.5 + b);
                let outside = crate::map3(q, |value| value.max(0.));
                dot(outside, outside).sqrt() + q[0].max(q[1]).max(q[2]).min(0.) - b
            }
            2 | 3 => {
                let b = bevel.min(height * 0.49).min(bottom.max(top) * 0.49);
                let mut distance =
                    cone_distance(p, (bottom - b).max(0.), (top - b).max(0.), height * 0.5 - b) - b;
                if sweep < std::f32::consts::TAU - 1e-5 {
                    let half = sweep * 0.5;
                    let wedge = -half.sin() * p[0] + half.cos() * p[2].abs();
                    distance = distance.max(wedge);
                }
                distance
            }
            4 => {
                // Closest point on a bounded centerline arc gives round tube ends.
                let angle = p[2].atan2(p[0]).abs().min(sweep * 0.5);
                let x = p[0] - major * angle.cos();
                let z = p[2].abs() - major * angle.sin();
                (x * x + p[1] * p[1] + z * z).sqrt() - tube
            }
            _ => {
                let b = bevel.min(height * 0.49);
                extrude(
                    polygon_distance([p[0], p[2]], self.contour) + b,
                    p[1].abs() - height * 0.5 + b,
                ) - b
            }
        };
        distance * self.scale
    }
}

// Polynomial smooth-min: k=0 is a hard union; positive k rounds the joining
// region without shrinking either shape. The larger participating blend wins.
// More than two inputs are folded in their stable input order.
fn smooth_min(a: f32, b: f32, k: f32) -> (f32, bool) {
    if k <= 0. || (a - b).abs() >= k {
        return if a <= b { (a, true) } else { (b, false) };
    }
    let h = (0.5 + 0.5 * (b - a) / k).clamp(0., 1.);
    (b + (a - b) * h - k * h * (1. - h), h >= 0.5)
}

/// Two pieces of one Slice joined (scope.rs): the lesser of them, with no
/// blend. Where both read exactly nothing the join is just inside: on the cut
/// face of two pieces in place each reads 0, which the mesher counts as
/// outside, and the form was solid there before it was sliced.
fn apart_min(a: f32, b: f32) -> (f32, bool) {
    if a == 0. && b == 0. {
        (-f32::MIN_POSITIVE, true)
    } else if a <= b {
        (a, true)
    } else {
        (b, false)
    }
}

/// The larger of `a` and `b` with their corner rounded to radius `r` (a
/// smooth cut of a shell, scope.rs): the distance to the rounded corner,
/// exact where the two are distances to planes at right angles. It is
/// max(a, b), exactly, wherever either is at most -r. It changes by at most
/// sqrt(2) per unit length where the two change alike (smooth min and max by
/// one), so fields holding it take that bound (`ROUNDED_RATE`).
fn round_max(a: f32, b: f32, r: f32) -> f32 {
    if a <= -r || b <= -r {
        return a.max(b);
    }
    let (x, y) = (a + r, b + r);
    (x * x + y * y).sqrt() - r
}

/// How much faster than its shapes' distances a field with rounded cuts
/// (`round_max`) can change, with room for rounding.
const ROUNDED_RATE: f64 = std::f64::consts::SQRT_2 * (1. + 1e-6);

/// A cut of `value` by `other` (already negated for a subtraction) with
/// blend `k`, in a group whose `rim` is set (scope.rs): rounded there.
fn cut_value(value: f32, other: f32, k: f32, rim: Option<f32>) -> f32 {
    match rim {
        Some(rim) if k > 0. => round_max(value, other, k.min(rim)),
        _ => smooth_max(value, other, k).0,
    }
}

fn smooth_max(a: f32, b: f32, k: f32) -> (f32, bool) {
    let (distance, previous_wins) = smooth_min(-a, -b, k);
    (-distance, previous_wins)
}

#[cfg(test)]
fn field(objects: &[Primitive], point: Point) -> (f32, usize) {
    field_with(objects, None, &|i| objects[i].distance(point))
}

/// Whether shape `i` is evaluated under a block's plan (all are without one).
fn evaluated(active: Option<&[u64]>, i: usize) -> bool {
    active.is_none_or(|bits| bits[i / 64] >> (i % 64) & 1 == 1)
}

/// `field` from each shape's distance (`distance(i)`). A shape a block's plan
/// leaves out (`active`, see `plan_block`) is one whose fold would return the
/// value unchanged anywhere in that block, so skipping it gives the same bits;
/// its blend still counts toward the later folds, as it always did. Builds
/// use its folds worked out once (`folds`); tests check them against it.
#[cfg(test)]
fn field_with(
    objects: &[Primitive],
    active: Option<&[u64]>,
    distance: &impl Fn(usize) -> f32,
) -> (f32, usize) {
    // Build the positive volume first, so negative and intersection tools work
    // independently of where their rows occur in the input/outliner ordering.
    let mut additives = objects
        .iter()
        .enumerate()
        .filter(|(_, object)| object.operation == 0);
    let Some((mut owner, first)) = additives.next() else {
        return (1., 0);
    };
    let mut value = distance(owner);
    let mut blend = first.blend;
    for (i, object) in additives {
        blend = blend.max(object.blend);
        if !evaluated(active, i) {
            continue;
        }
        let (next, previous_wins) = smooth_min(value, distance(i), blend);
        value = next;
        if !previous_wins {
            owner = i;
        }
    }
    // Operations 3/4 are final hard variants for complementary slice results.
    // Apply ordinary Boolean operations first; otherwise a later soft clip can
    // round the outside cut differently from its complementary inside piece.
    for operation in 1..=4 {
        for (i, object) in objects
            .iter()
            .enumerate()
            .filter(|(_, object)| object.operation == operation)
        {
            if !evaluated(active, i) {
                continue;
            }
            let subtraction = object.operation == 1 || object.operation == 3;
            let other = distance(i) * if subtraction { -1. } else { 1. };
            let k = if object.operation >= 3 {
                0.
            } else {
                // A distant operator must not increase the next tool's blend.
                blend.max(object.blend)
            };
            // A cutter can affect several separately sampled positive groups.
            // Its new walls keep the target's positive owner/material rather
            // than transferring triangles onto the cutter's display object.
            value = smooth_max(value, other, k).0;
        }
    }
    (value, owner)
}

/// One fold of `field_with`, in its order (additive shapes by index, then
/// operators by operation and index), with the blend it uses there. That
/// blend comes from every additive shape before it, kept by a plan or not,
/// so it can be worked out once per build.
#[derive(Clone, Copy)]
struct Fold {
    index: usize,
    operation: u32,
    blend: f32,
}

/// `field_with`'s folds for `objects`; none when nothing is additive.
fn folds(objects: &[Primitive]) -> Vec<Fold> {
    let mut folds: Vec<Fold> = Vec::new();
    let mut blend = 0.;
    for (index, object) in objects.iter().enumerate() {
        if object.operation == 0 {
            blend = if folds.is_empty() {
                object.blend
            } else {
                blend.max(object.blend)
            };
            folds.push(Fold {
                index,
                operation: 0,
                blend,
            });
        }
    }
    if folds.is_empty() {
        return folds;
    }
    for operation in 1..=4 {
        for (index, object) in objects.iter().enumerate() {
            if object.operation == operation {
                let k = if operation >= 3 {
                    0.
                } else {
                    blend.max(object.blend)
                };
                folds.push(Fold {
                    index,
                    operation,
                    blend: k,
                });
            }
        }
    }
    folds
}

/// `field_with` from its folds (`folds`): the same folds in the same order,
/// in one pass over the shapes instead of five.
fn folded_field(
    folds: &[Fold],
    active: Option<&[u64]>,
    distance: &impl Fn(usize) -> f32,
) -> (f32, usize) {
    let Some((first, rest)) = folds.split_first() else {
        return (1., 0);
    };
    let mut owner = first.index;
    let mut value = distance(owner);
    for fold in rest {
        if !evaluated(active, fold.index) {
            continue;
        }
        if fold.operation == 0 {
            let (next, previous_wins) = smooth_min(value, distance(fold.index), fold.blend);
            value = next;
            if !previous_wins {
                owner = fold.index;
            }
        } else {
            let sign = if fold.operation == 1 || fold.operation == 3 {
                -1.
            } else {
                1.
            };
            value = smooth_max(value, distance(fold.index) * sign, fold.blend).0;
        }
    }
    (value, owner)
}

/// A plan's bits by fold (bit k for fold k) instead of by shape (bit i for
/// shape i): what `folded_field_sparse` reads.
fn plan_by_fold(folds: &[Fold], plan: &[u64], out: &mut [u64]) {
    out.fill(0);
    for (k, fold) in folds.iter().enumerate() {
        if evaluated(Some(plan), fold.index) {
            out[k / 64] |= 1 << (k % 64);
        }
    }
}

/// `folded_field` under a plan kept by fold (`mask`, see `plan_by_fold`):
/// the first fold, then only the folds the plan keeps, in order. The same
/// folds as `folded_field` takes under the plan, without stepping over the
/// many it leaves out (cells beside a few of many holes).
fn folded_field_sparse(
    folds: &[Fold],
    mask: &[u64],
    distance: &impl Fn(usize) -> f32,
) -> (f32, usize) {
    let Some(first) = folds.first() else {
        return (1., 0);
    };
    let mut owner = first.index;
    let mut value = distance(owner);
    for (w, &word) in mask.iter().enumerate() {
        let mut bits = if w == 0 { word & !1 } else { word };
        while bits != 0 {
            let fold = &folds[w * 64 + bits.trailing_zeros() as usize];
            bits &= bits - 1;
            if fold.operation == 0 {
                let (next, previous_wins) = smooth_min(value, distance(fold.index), fold.blend);
                value = next;
                if !previous_wins {
                    owner = fold.index;
                }
            } else {
                let sign = if fold.operation == 1 || fold.operation == 3 {
                    -1.
                } else {
                    1.
                };
                value = smooth_max(value, distance(fold.index) * sign, fold.blend).0;
            }
        }
    }
    (value, owner)
}

/// `field` with grouped cutters (see scope.rs): each group's members blend
/// first, an inner group as one member carrying the largest blend inside it,
/// then the group's own operators cut them in `field`'s order. The pieces of
/// one Slice (a group that is `apart`) join with no blend instead
/// (`apart_min`), and carry their largest blend as any group does. Smooth min
/// and max still mix gradients with weights summing to one, so the field
/// keeps the Lipschitz bound `mesh_with` relies on.
#[cfg(test)]
fn scoped_field(objects: &[Primitive], tree: &crate::scope::Tree, point: Point) -> (f32, usize) {
    scoped_field_with(objects, tree, None, &|i| objects[i].distance(point))
}

fn scoped_field_with(
    objects: &[Primitive],
    tree: &crate::scope::Tree,
    active: Option<&[u64]>,
    distance: &impl Fn(usize) -> f32,
) -> (f32, usize) {
    scoped_group(objects, tree, 0, active, distance)
        .map_or((1., 0), |(distance, owner, _)| (distance, owner))
}

/// A group's distance, owner and blend; None when it has no members here.
fn scoped_group(
    objects: &[Primitive],
    tree: &crate::scope::Tree,
    index: usize,
    active: Option<&[u64]>,
    distance: &impl Fn(usize) -> f32,
) -> Option<(f32, usize, f32)> {
    let group = &tree.groups[index];
    let mut current: Option<(f32, usize, f32)> = None;
    for item in &group.items {
        let next = match *item {
            crate::scope::Item::Operand(i) => {
                // Left out by the block's plan: the fold keeps its value; the blend counts.
                if let (false, Some((value, owner, blend))) = (evaluated(active, i), current) {
                    current = Some((value, owner, blend.max(objects[i].blend)));
                    continue;
                }
                (distance(i), i, objects[i].blend)
            }
            crate::scope::Item::Group(inner) => {
                match scoped_group(objects, tree, inner, active, distance) {
                    Some(value) => value,
                    None => continue,
                }
            }
        };
        current = Some(match current {
            None => next,
            Some((distance, owner, blend)) => {
                let blend = blend.max(next.2);
                let (value, previous_wins) = if group.apart {
                    apart_min(distance, next.0)
                } else {
                    smooth_min(distance, next.0, blend)
                };
                (value, if previous_wins { owner } else { next.1 }, blend)
            }
        });
    }
    let (mut value, owner, blend) = current?;
    // A shell's wall, before its own cutters open it (scope.rs).
    if let Some(wall) = group.shell {
        value = value.max(-value - wall);
    }
    for operation in 1..=4 {
        let subtraction = operation == 1 || operation == 3;
        let mut cut = |other: f32, own_blend: f32| {
            let k = if operation >= 3 {
                0.
            } else {
                blend.max(own_blend)
            };
            let other = other * if subtraction { -1. } else { 1. };
            value = cut_value(value, other, k, group.rim);
        };
        for &i in group
            .operators
            .iter()
            .filter(|&&i| objects[i].operation == operation)
        {
            if evaluated(active, i) {
                cut(distance(i), objects[i].blend);
            }
        }
        // Assemblies of this kind cut as their combined shape.
        for &inner in &group.assemblies {
            let Some((kind, own_blend)) = tree.groups[inner].cut else {
                continue;
            };
            if kind != operation {
                continue;
            }
            if let Some((cutting, _, _)) = scoped_group(objects, tree, inner, active, distance) {
                cut(cutting, own_blend);
            }
        }
    }
    Some((value, owner, blend))
}

/// Which shapes a block of points needs. `centers` holds each shape's
/// distance at the block's centre and `rates` how fast it can change (its
/// Lipschitz bound, as in `mesh_with`), so within `radius` of the centre a
/// shape's distance stays within rate * radius of its centre value. A shape
/// is left out (its bit cleared) only where its fold provably returns the
/// value unchanged at every point there, in exact arithmetic with a margin
/// for rounding: an additive shape at least the fold's blend farther away
/// than an earlier one of the same fold (smooth min then keeps the earlier
/// value and owner), or a subtraction whose distance plus the solid's lowest
/// possible value stays at least the cut's blend (smooth max then keeps the
/// value). The first shape of a fold, intersections and assemblies are
/// always evaluated. Bits set: evaluate.
/// `within`: a plan already made for a region holding this one (a cell's
/// block). The shapes it leaves out stay out and are not read (`centers`
/// may hold anything for them): their folds change nothing anywhere here,
/// so the value is the fold of the others, whose bounds bound it.
/// Writes the plan into `bits` (one bit per shape) and returns whether it
/// leaves any shape out.
fn plan_block(
    objects: &[Primitive],
    tree: Option<&crate::scope::Tree>,
    centers: &[f32],
    rates: &[f64],
    radius: f64,
    bits: &mut [u64],
    within: Option<&[u64]>,
) -> bool {
    match within {
        Some(plan) => bits.copy_from_slice(plan),
        None => {
            bits.fill(0);
            for i in 0..objects.len() {
                bits[i / 64] |= 1 << (i % 64);
            }
        }
    }
    #[cfg(test)]
    if tests::EVALUATE_ALL.with(|all| all.get()) {
        return false;
    }
    let bounds = Bounds {
        centers,
        rates,
        radius,
        within,
    };
    match tree {
        Some(tree) => {
            plan_group(objects, tree, 0, &bounds, bits);
        }
        None => plan_flat(objects, &bounds, bits),
    }
    (0..objects.len()).any(|i| !evaluated(Some(bits), i))
}

/// Below this many shapes, plans cost more than the evaluations they save.
const PLAN_SHAPES: usize = 4;

struct Bounds<'a> {
    centers: &'a [f32],
    rates: &'a [f64],
    radius: f64,
    within: Option<&'a [u64]>,
}

impl Bounds<'_> {
    /// Whether a plan for a region holding this one keeps shape `i`.
    fn kept(&self, i: usize) -> bool {
        evaluated(self.within, i)
    }
    fn lower(&self, i: usize) -> f64 {
        self.centers[i] as f64 - self.rates[i] * self.radius
    }
    fn upper(&self, i: usize) -> f64 {
        self.centers[i] as f64 + self.rates[i] * self.radius
    }
    /// Whether `low >= high` holds with room for f32 rounding of the values.
    fn clears(low: f64, high: f64) -> bool {
        low.is_finite() && high.is_finite() && low >= high + 1e-4 * (1. + low.abs() + high.abs())
    }
}

fn clear(bits: &mut [u64], i: usize) {
    bits[i / 64] &= !(1 << (i % 64));
}

fn plan_flat(objects: &[Primitive], bounds: &Bounds, bits: &mut [u64]) {
    // Smooth min never exceeds the least folded distance, and undershoots it
    // by at most k / 4 per fold that blends.
    let (mut least_upper, mut least_lower, mut undershoot) = (f64::INFINITY, f64::INFINITY, 0.);
    let mut blend: Option<f32> = None;
    for (i, object) in objects
        .iter()
        .enumerate()
        .filter(|(_, object)| object.operation == 0)
    {
        if let Some(previous) = blend {
            let k = previous.max(object.blend);
            blend = Some(k);
            if !bounds.kept(i) {
                continue;
            }
            if Bounds::clears(bounds.lower(i), least_upper + k as f64) {
                clear(bits, i);
            } else {
                undershoot += k as f64 / 4.;
            }
        } else {
            blend = Some(object.blend);
            if !bounds.kept(i) {
                continue;
            }
        }
        least_upper = least_upper.min(bounds.upper(i));
        least_lower = least_lower.min(bounds.lower(i));
    }
    let Some(blend) = blend else { return };
    // Operators only raise the value: the union's floor holds before each.
    let floor = least_lower - undershoot;
    for (i, object) in objects.iter().enumerate() {
        if object.operation != 1 && object.operation != 3 || !bounds.kept(i) {
            continue;
        }
        let k = if object.operation == 3 {
            0.
        } else {
            blend.max(object.blend) as f64
        };
        if Bounds::clears(bounds.lower(i), k - floor) {
            clear(bits, i);
        }
    }
}

/// Plans a group's members and operators (and its inner groups and
/// assemblies); returns its blend and the least value it can take in the
/// block, or None when it has no members.
fn plan_group(
    objects: &[Primitive],
    tree: &crate::scope::Tree,
    index: usize,
    bounds: &Bounds,
    bits: &mut [u64],
) -> Option<(f32, f64)> {
    let group = &tree.groups[index];
    let (mut least_upper, mut least_lower, mut undershoot) = (f64::INFINITY, f64::INFINITY, 0.);
    let mut blend: Option<f32> = None;
    for item in &group.items {
        match *item {
            crate::scope::Item::Operand(i) => {
                let own = objects[i].blend;
                if let Some(previous) = blend {
                    let k = previous.max(own);
                    blend = Some(k);
                    if !bounds.kept(i) {
                        continue;
                    }
                    if Bounds::clears(bounds.lower(i), least_upper + k as f64) {
                        clear(bits, i);
                    } else {
                        undershoot += k as f64 / 4.;
                    }
                } else {
                    blend = Some(own);
                    if !bounds.kept(i) {
                        continue;
                    }
                }
                least_upper = least_upper.min(bounds.upper(i));
                least_lower = least_lower.min(bounds.lower(i));
            }
            crate::scope::Item::Group(inner) => {
                // An inner group's value is unknown above, but not below.
                let Some((own, floor)) = plan_group(objects, tree, inner, bounds, bits) else {
                    continue;
                };
                if let Some(previous) = blend {
                    let k = previous.max(own);
                    blend = Some(k);
                    undershoot += k as f64 / 4.;
                } else {
                    blend = Some(own);
                }
                least_lower = least_lower.min(floor);
            }
        }
    }
    for &inner in &group.assemblies {
        plan_group(objects, tree, inner, bounds, bits);
    }
    let blend = blend?;
    let floor = least_lower - undershoot;
    for &i in &group.operators {
        let object = &objects[i];
        if object.operation != 1 && object.operation != 3 || !bounds.kept(i) {
            continue;
        }
        let k = if object.operation == 3 {
            0.
        } else {
            blend.max(object.blend)
        };
        // A rounded cut (`cut_value`) keeps the value only where the cutter
        // is also at least its radius away.
        let keeps = match group.rim {
            Some(rim) if k > 0. => f64::from(k.min(rim)).max(-floor),
            _ => f64::from(k) - floor,
        };
        if Bounds::clears(bounds.lower(i), keeps) {
            clear(bits, i);
        }
    }
    Some((blend, floor))
}

/// The field, grouped (`scoped_field_with`) when there is a group tree.
#[cfg(test)]
fn evaluate_field(
    objects: &[Primitive],
    tree: Option<&crate::scope::Tree>,
    active: Option<&[u64]>,
    distance: &impl Fn(usize) -> f32,
) -> (f32, usize) {
    match tree {
        Some(tree) => scoped_field_with(objects, tree, active, distance),
        None => field_with(objects, active, distance),
    }
}

fn gradient(sample: &impl Fn(Point) -> (f32, usize), point: Point, epsilon: f32) -> Point {
    crate::axes(|axis| {
        // Keep the finite difference representable after a large translation.
        let e = epsilon.max(point[axis].abs() * f32::EPSILON * 4.);
        let mut a = point;
        let mut b = point;
        a[axis] += e;
        b[axis] -= e;
        (sample(a).0 - sample(b).0) / (2. * e)
    })
}

fn triangle(
    output: &mut Vec<f32>,
    owner: &impl Fn(Point) -> usize,
    mut vertices: [Vertex; 3],
    outward: Point,
    max_floats: usize,
) -> Option<()> {
    let points = crate::map3(vertices, |vertex| vertex.position);
    let center = crate::axes(|axis| (points[0][axis] + points[1][axis] + points[2][axis]) / 3.);
    let face = cross(sub(points[1], points[0]), sub(points[2], points[0]));
    let Some(fallback) = unit(face) else {
        return Some(());
    };
    // Orient against the tetrahedron's inside/outside partition. The exact
    // analytic gradient may turn sharply within a cell at a cone rim or crease.
    let reverse = dot(face, outward) < 0.;
    if reverse {
        vertices.swap(1, 2);
    }
    let fallback = if reverse {
        crate::map3(fallback, |value| -value)
    } else {
        fallback
    };
    let owner = owner(center) as f32;
    let required = output.len().checked_add(21)?;
    if required > max_floats {
        return None;
    }
    if output.capacity() < required {
        let capacity = output
            .capacity()
            .saturating_mul(2)
            .max(required)
            .min(max_floats);
        output.try_reserve_exact(capacity - output.len()).ok()?;
    }
    // One write of the 21 floats: position, normal and owner per corner.
    let corner = |vertex: &Vertex| {
        let n = if dot(vertex.normal, vertex.normal) > 0. {
            vertex.normal
        } else {
            fallback
        };
        let p = vertex.position;
        [p[0], p[1], p[2], n[0], n[1], n[2], owner]
    };
    let [a, b, c] = [
        corner(&vertices[0]),
        corner(&vertices[1]),
        corner(&vertices[2]),
    ];
    output.extend_from_slice(&[
        a[0], a[1], a[2], a[3], a[4], a[5], a[6], b[0], b[1], b[2], b[3], b[4], b[5], b[6], c[0],
        c[1], c[2], c[3], c[4], c[5], c[6],
    ]);
    Some(())
}

fn mesh(
    objects: &[Primitive],
    bounds: [f32; 6],
    step: f32,
    assemblies: &[crate::scope::Assembly],
) -> Option<Vec<f32>> {
    mesh_with(
        objects,
        bounds,
        step,
        SHARPEN.load(Ordering::Relaxed),
        assemblies,
    )
}

/// The assemblies set for this build, cleared whatever the build does next.
fn take_assemblies() -> Vec<crate::scope::Assembly> {
    ASSEMBLIES.with(|list| std::mem::take(&mut *list.borrow_mut()))
}

thread_local! {
    static ASSEMBLIES: std::cell::RefCell<Vec<crate::scope::Assembly>> = const { std::cell::RefCell::new(Vec::new()) };
}

/// Assemblies (groups of shapes that cut as one, see scope.rs) for the next
/// `sdf_build_shapes`: four floats each, bit, scope, operation and blend,
/// the blend in the group's units as its shapes' are (`src/sdf.ts` divides
/// it by the group's unit). Returns 0 when they are invalid, and then the
/// next build has none.
///
/// # Safety
/// `input` must point to `count * 4` floats (it may be null when `count` is 0).
#[no_mangle]
pub unsafe extern "C" fn sdf_set_assemblies(input: *const f32, count: usize) -> u32 {
    let list = if count == 0 || input.is_null() || count > crate::scope::MAX_SCOPES as usize {
        None
    } else {
        std::slice::from_raw_parts(input, count * 4)
            .chunks(4)
            .map(|row| {
                crate::scope::Assembly::read_normalized(
                    &row.iter().map(|&v| v as f64).collect::<Vec<_>>(),
                )
            })
            .collect::<Option<Vec<_>>>()
    };
    let ok = list.is_some() as u32;
    ASSEMBLIES.with(|assemblies| *assemblies.borrow_mut() = list.unwrap_or_default());
    ok
}

/// Turn crease sharpening on (nonzero) or off for the following meshing
/// calls; callers turn it back on when they are done.
#[no_mangle]
pub extern "C" fn sdf_set_sharpening(enabled: u32) {
    SHARPEN.store(enabled != 0, Ordering::Relaxed);
}

/// Mesh the following builds on this thread as triangles that leave Esper
/// (nonzero: Export STL, and Mesh Master, the Hollower and Bake SDF, which
/// start from what it writes; src/sdf-job.ts `SDFJob.outgoing`) or as the
/// meshes Esper works on inside (zero, the default: views, Slice, Panels,
/// Matrix). Only an outgoing build takes the care along the cut of a Slice
/// whose pieces are in place (`Build::minds_the_cut`). Callers turn it off
/// when they are done.
#[no_mangle]
pub extern "C" fn sdf_set_export(enabled: u32) {
    OUTGOING.with(|outgoing| outgoing.set(enabled != 0));
}

thread_local! {
    static OUTGOING: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

fn mesh_with(
    objects: &[Primitive],
    bounds: [f32; 6],
    step: f32,
    sharp: bool,
    assemblies: &[crate::scope::Assembly],
) -> Option<Vec<f32>> {
    let build = Build::new(objects, bounds, step, assemblies)?;
    if !build.solid() {
        return Some(Vec::new());
    }
    let mut samples = build.lattice()?;
    build.sample(0..build.blocks[2], &mut samples)?;
    let mut output = build.triangulate(&samples, [0, build.cells[2]])?;
    if sharp {
        build.sharpen(&mut output, &crate::sharp::Known::default());
    }
    Some(output)
}

/// Cell layers `layers` (z from..to) of `mesh_with`'s triangles, before
/// sharpening: the same triangles in the same order as the whole-lattice
/// build gives for those layers, so builds of consecutive layers, joined in
/// order, equal it (see `sdf_build_shapes_part`). With `ahead`, also what
/// sharpening them joined can read instead of working out (sharp.rs
/// `ahead`); otherwise none.
fn mesh_layers(
    objects: &[Primitive],
    bounds: [f32; 6],
    step: f32,
    assemblies: &[crate::scope::Assembly],
    layers: [usize; 2],
    ahead: bool,
) -> Option<(Vec<f32>, Vec<u32>)> {
    let build = Build::new(objects, bounds, step, assemblies)?;
    if layers[0] > layers[1] || layers[1] > build.cells[2] {
        return None;
    }
    if !build.solid() || layers[0] == layers[1] {
        return Some((Vec::new(), Vec::new()));
    }
    let mut samples = build.lattice()?;
    // The samples triangulation reads: its cells' corners and one sample
    // beyond (zero ties), in whole blocks so each takes the value the whole
    // build gives it.
    let first = layers[0].saturating_sub(1) / BLOCK;
    let last = (layers[1] + 1).min(build.dims[2] - 1) / BLOCK;
    build.sample(first..last + 1, &mut samples)?;
    let triangles = build.triangulate(&samples, layers)?;
    // Planned while sampling and triangulating, the cells here evaluate fast.
    let known = if ahead {
        build.ahead(&triangles, layers)
    } else {
        Vec::new()
    };
    Some((triangles, known))
}

/// The cells of a block of samples along each axis.
const BLOCK: usize = 4;

/// One primitive build: the lattice over `bounds` at `step`, the group tree,
/// how fast each shape's distance can change, and each block's plan of the
/// shapes that can change it (`plan_block`). The whole-lattice mesher and
/// every part of a parallel build set it up the same way, so a value is the
/// same bits wherever it is computed.
struct Build<'a, 'b> {
    objects: &'a [Primitive<'b>],
    tree: Option<crate::scope::Tree>,
    bounds: [f32; 6],
    cells: [usize; 3],
    dims: [usize; 3],
    spacing: [f32; 3],
    rates: Vec<f64>,
    lipschitz: f64,
    cell: f64,
    blocks: [usize; 3],
    words: usize,
    planned: bool,
    /// Each block's plan bits and state: 0 not planned yet, 1 keeps every
    /// shape, 2 leaves some out. Planned while sampling, or when first asked.
    plans: std::cell::RefCell<(Vec<u64>, Vec<u8>)>,
    /// Each cell's plan and state, as for blocks: its block's plan narrowed
    /// to the cell alone, where triangulation and sharpening evaluate most.
    /// Planned when first asked; empty when the lattice is too large.
    cell_plans: std::cell::RefCell<(Vec<u64>, Vec<u8>)>,
    /// The kept shapes' distances at a cell's centre, while planning it.
    centers: std::cell::RefCell<Vec<f32>>,
    /// `field_with`'s folds, without a group tree.
    folds: Vec<Fold>,
    /// Built to leave Esper (`sdf_set_export`): the mesher and sharpening
    /// take the care along a Slice's cut only then (`minds_the_cut`). A
    /// part of a spread build must be told too (src/sdf-layers.ts
    /// buildLayers): the care changes the mesher's own triangles.
    outgoing: bool,
}

/// Cell plans are kept while they need at most this many words (16 MiB).
const CELL_PLAN_WORDS: usize = 1 << 21;

impl<'a, 'b> Build<'a, 'b> {
    fn new(
        objects: &'a [Primitive<'b>],
        bounds: [f32; 6],
        step: f32,
        assemblies: &[crate::scope::Assembly],
    ) -> Option<Self> {
        if objects.is_empty()
            || objects.len() > MAX_OBJECTS
            || !step.is_finite()
            || step <= 0.
            || !bounds.iter().all(|value| value.is_finite())
        {
            return None;
        }
        let size = [0, 1, 2].map(|axis| bounds[axis + 3] - bounds[axis]);
        if size.iter().any(|value| !value.is_finite() || *value <= 0.) {
            return None;
        }
        let cells = size.map(|value| (value / step).ceil().max(1.) as usize);
        let cell_count = cells
            .iter()
            .try_fold(1usize, |n, axis| n.checked_mul(*axis))?;
        if cell_count > MAX_CELLS {
            return None;
        }
        // Grouped cutters evaluate through their group tree; otherwise `field`.
        let operands: Vec<(bool, u32)> = objects
            .iter()
            .map(|object| (object.operation == 0, object.scope))
            .collect();
        let tree = crate::scope::build(&operands, assemblies);
        let dims = cells.map(|value| value + 1);
        let spacing = [0, 1, 2].map(|axis| size[axis] / cells[axis] as f32);
        // The mesher reads exact values only at corners of cells the surface
        // crosses; elsewhere it needs signs. The field changes by at most
        // `lipschitz` per unit length (each primitive's distance by at most one in
        // its own space, times its scale and its inverse transform's stretch;
        // smooth min and max mix gradients with weights summing to one). So when a
        // block's middle sample exceeds that rate times the distance to every
        // sample of the block and one cell beyond, the block and its neighbouring
        // samples share one sign, no crossing cell touches it, and its samples can
        // take the middle value as a stand-in. The output is unchanged.
        let rates: Vec<f64> = objects
            .iter()
            .map(|object| {
                let m = &object.inverse;
                let stretch = [0, 1, 2, 4, 5, 6, 8, 9, 10]
                    .iter()
                    .map(|&i| m[i] as f64 * m[i] as f64)
                    .sum::<f64>()
                    .sqrt();
                object.scale as f64 * stretch
            })
            .collect();
        // Rounded cuts of shells (`round_max`) can change faster than their shapes.
        let rounded = tree
            .as_ref()
            .is_some_and(|tree| tree.groups.iter().any(|group| group.rim.is_some()));
        let lipschitz =
            rates.iter().copied().fold(0., f64::max) * if rounded { ROUNDED_RATE } else { 1. };
        let cell = spacing
            .iter()
            .map(|&s| s as f64 * s as f64)
            .sum::<f64>()
            .sqrt();
        // Each block's plan of the shapes that can change the field in it, and
        // one cell around it where triangulation and sharpening also look, from
        // the shapes' distances at its centre (`plan_block`): far shapes are not
        // evaluated there, and every value is exactly what all of them give.
        let blocks = [0, 1, 2].map(|a| dims[a].div_ceil(BLOCK));
        let words = objects.len().div_ceil(64);
        let planned = objects.len() >= PLAN_SHAPES;
        let (mut bits, mut states): (Vec<u64>, Vec<u8>) = (Vec::new(), Vec::new());
        let (mut cell_bits, mut cell_states): (Vec<u64>, Vec<u8>) = (Vec::new(), Vec::new());
        if planned {
            let count = blocks[0] * blocks[1] * blocks[2];
            bits.try_reserve_exact(count * words).ok()?;
            bits.resize(count * words, 0);
            states.try_reserve_exact(count).ok()?;
            states.resize(count, 0);
            // Without room for cell plans, cells use their blocks' plans.
            if cell_count * words <= CELL_PLAN_WORDS
                && cell_bits.try_reserve_exact(cell_count * words).is_ok()
                && cell_states.try_reserve_exact(cell_count).is_ok()
            {
                cell_bits.resize(cell_count * words, 0);
                cell_states.resize(cell_count, 0);
            }
        }
        Some(Self {
            objects,
            tree,
            bounds,
            cells,
            dims,
            spacing,
            rates,
            lipschitz,
            cell,
            blocks,
            words,
            planned,
            plans: std::cell::RefCell::new((bits, states)),
            cell_plans: std::cell::RefCell::new((cell_bits, cell_states)),
            centers: std::cell::RefCell::new(vec![0.; objects.len()]),
            folds: folds(objects),
            outgoing: OUTGOING.with(std::cell::Cell::get),
        })
    }

    /// The field from each shape's distance, under `plan`: grouped through
    /// the tree when there is one, otherwise from the folds.
    fn field(&self, plan: Option<&[u64]>, distance: &impl Fn(usize) -> f32) -> (f32, usize) {
        match self.tree.as_ref() {
            Some(tree) => scoped_field_with(self.objects, tree, plan, distance),
            None => folded_field(&self.folds, plan, distance),
        }
    }

    /// Whether anything is solid; otherwise there is nothing to mesh.
    fn solid(&self) -> bool {
        self.objects.iter().any(|object| object.operation == 0)
    }

    fn point(&self, x: usize, y: usize, z: usize) -> Point {
        let indices = [x, y, z];
        crate::axes(|axis| self.bounds[axis] + indices[axis] as f32 * self.spacing[axis])
    }

    fn index(&self, x: usize, y: usize, z: usize) -> usize {
        (z * self.dims[1] + y) * self.dims[0] + x
    }

    /// A zeroed sample for every lattice point.
    fn lattice(&self) -> Option<Vec<f32>> {
        let count = self
            .dims
            .iter()
            .try_fold(1usize, |n, axis| n.checked_mul(*axis))?;
        let mut samples = Vec::new();
        samples.try_reserve_exact(count).ok()?;
        samples.resize(count, 0.);
        Some(samples)
    }

    /// A block's first sample, its middle and its reach (the distance from
    /// the middle to its farthest sample).
    fn block_extent(&self, block: [usize; 3]) -> ([usize; 3], [usize; 3], [usize; 3], f64) {
        let start = block.map(|b| b * BLOCK);
        let end = [0, 1, 2].map(|a| (start[a] + BLOCK).min(self.dims[a]));
        let middle = [0, 1, 2].map(|a| (start[a] + end[a] - 1) / 2);
        let reach = [0, 1, 2]
            .map(|a| {
                (middle[a] - start[a]).max(end[a] - 1 - middle[a]) as f64 * self.spacing[a] as f64
            })
            .iter()
            .map(|d| d * d)
            .sum::<f64>()
            .sqrt();
        (start, end, middle, reach)
    }

    /// Plans a block from the shapes' distances at its middle (`centers`),
    /// unless it is planned already.
    fn plan(&self, block: usize, reach: f64, centers: &[f32]) {
        if !self.planned || self.plans.borrow().1[block] != 0 {
            return;
        }
        let mut plans = self.plans.borrow_mut();
        let (bits, states) = &mut *plans;
        let partial = plan_block(
            self.objects,
            self.tree.as_ref(),
            centers,
            &self.rates,
            reach + self.cell,
            &mut bits[block * self.words..(block + 1) * self.words],
            None,
        );
        states[block] = if partial { 2 } else { 1 };
    }

    /// A block's middle value, from every shape's distance there (written
    /// to `centers`), and whether all its samples may take it (`mesh_with`);
    /// plans the block from those distances.
    fn survey(&self, block: [usize; 3], centers: &mut [f32]) -> (f32, bool) {
        let (_, _, middle, reach) = self.block_extent(block);
        let center = self.point(middle[0], middle[1], middle[2]);
        for (i, object) in self.objects.iter().enumerate() {
            centers[i] = object.distance(center);
        }
        let value = self.field(None, &|i| centers[i]).0;
        self.plan(self.block_index(block), reach, centers);
        // A quarter more than the bound, plus room for f32 rounding.
        let margin = 1.25 * self.lipschitz * (reach + self.cell) + 1e-4 * (1. + value.abs() as f64);
        (value, value.is_finite() && (value.abs() as f64) > margin)
    }

    fn block_index(&self, block: [usize; 3]) -> usize {
        (block[2] * self.blocks[1] + block[1]) * self.blocks[0] + block[0]
    }

    /// Roughly how much work each layer of blocks along z takes to sample
    /// and triangulate, to split the lattice evenly: a block sampling skips
    /// adds nothing, any other one more than the shapes its plan keeps.
    fn layer_work(&self) -> Vec<f32> {
        let mut centers = vec![0f32; self.objects.len()];
        let mut work = vec![0f32; self.blocks[2]];
        for (bz, layer) in work.iter_mut().enumerate() {
            for by in 0..self.blocks[1] {
                for bx in 0..self.blocks[0] {
                    if self.survey([bx, by, bz], &mut centers).1 {
                        continue;
                    }
                    let block = self.block_index([bx, by, bz]);
                    let plans = self.plans.borrow();
                    let kept = if self.planned && plans.1[block] == 2 {
                        plans.0[block * self.words..(block + 1) * self.words]
                            .iter()
                            .map(|word| word.count_ones() as usize)
                            .sum()
                    } else {
                        self.objects.len()
                    };
                    *layer += 1. + kept as f32;
                }
            }
        }
        work
    }

    /// Samples (and plans) every block whose z index is in `layers`.
    fn sample(&self, layers: std::ops::Range<usize>, samples: &mut [f32]) -> Option<()> {
        let objects = self.objects;
        let mut centers = vec![0f32; objects.len()];
        for bz in layers {
            for by in 0..self.blocks[1] {
                for bx in 0..self.blocks[0] {
                    let (start, end, _, _) = self.block_extent([bx, by, bz]);
                    let (value, uniform) = self.survey([bx, by, bz], &mut centers);
                    let block = self.block_index([bx, by, bz]);
                    let plans = self.plans.borrow();
                    let plan = (self.planned && plans.1[block] == 2)
                        .then(|| &plans.0[block * self.words..(block + 1) * self.words]);
                    // Without grouped cutters, the block's plan by fold: its
                    // points visit only the folds it keeps (`plan_cell`).
                    let mut by_fold = [0u64; MAX_OBJECTS.div_ceil(64)];
                    let sparse = match (plan, &self.tree) {
                        (Some(plan), None) if !uniform => {
                            plan_by_fold(&self.folds, plan, &mut by_fold[..self.words]);
                            Some(&by_fold[..self.words])
                        }
                        _ => None,
                    };
                    for z in start[2]..end[2] {
                        for y in start[1]..end[1] {
                            for x in start[0]..end[0] {
                                samples[self.index(x, y, z)] = if uniform {
                                    value
                                } else {
                                    let p = self.point(x, y, z);
                                    let distance = |i: usize| objects[i].distance(p);
                                    let exact = match sparse {
                                        Some(mask) => {
                                            folded_field_sparse(&self.folds, mask, &distance).0
                                        }
                                        None => self.field(plan, &distance).0,
                                    };
                                    if !exact.is_finite() {
                                        return None;
                                    }
                                    exact
                                };
                            }
                        }
                    }
                }
            }
        }
        Some(())
    }

    /// The field at a point, with the plan of the cell holding it (or of
    /// its cell's block, without cell plans), planned now if it was not;
    /// outside the lattice, with every shape. Exactly what every shape gives
    /// either way.
    fn evaluate(&self, p: Point) -> (f32, usize) {
        let objects = self.objects;
        let distance = |i: usize| objects[i].distance(p);
        if !self.planned {
            return self.field(None, &distance);
        }
        let mut cell = [0usize; 3];
        for a in 0..3 {
            let t = ((p[a] - self.bounds[a]) / self.spacing[a]).floor();
            if !(t >= 0. && t < self.cells[a] as f32) {
                return self.field(None, &distance);
            }
            cell[a] = t as usize;
        }
        let block = crate::map3(cell, |c| c / BLOCK);
        let at = (block[2] * self.blocks[1] + block[1]) * self.blocks[0] + block[0];
        if self.plans.borrow().1[at] == 0 {
            let (_, _, middle, reach) = self.block_extent(block);
            let center = self.point(middle[0], middle[1], middle[2]);
            let centers: Vec<f32> = objects
                .iter()
                .map(|object| object.distance(center))
                .collect();
            self.plan(at, reach, &centers);
        }
        if !self.cell_plans.borrow().1.is_empty() {
            let index = (cell[2] * self.cells[1] + cell[1]) * self.cells[0] + cell[0];
            if self.cell_plans.borrow().1[index] == 0 {
                self.plan_cell(cell, index, at);
            }
            let plans = self.cell_plans.borrow();
            let plan = (plans.1[index] == 2)
                .then(|| &plans.0[index * self.words..(index + 1) * self.words]);
            return match (plan, &self.tree) {
                // Kept in fold order (see `plan_cell`).
                (Some(mask), None) => folded_field_sparse(&self.folds, mask, &distance),
                _ => self.field(plan, &distance),
            };
        }
        let plans = self.plans.borrow();
        // A block whose plan leaves nothing out evaluates as without one.
        let plan = (plans.1[at] == 2).then(|| &plans.0[at * self.words..(at + 1) * self.words]);
        self.field(plan, &distance)
    }

    /// Plans a cell (`index`) within its block's plan (`block`), from the
    /// kept shapes' distances at its centre: any point `evaluate` places in
    /// the cell lies within half its diagonal of the centre, and a hundredth
    /// of the diagonal more covers rounding where the point is placed.
    fn plan_cell(&self, cell: [usize; 3], index: usize, block: usize) {
        let plans = self.plans.borrow();
        let within =
            (plans.1[block] == 2).then(|| &plans.0[block * self.words..(block + 1) * self.words]);
        let center = crate::axes(|a| self.bounds[a] + (cell[a] as f32 + 0.5) * self.spacing[a]);
        let mut centers = self.centers.borrow_mut();
        for (i, object) in self.objects.iter().enumerate() {
            if evaluated(within, i) {
                centers[i] = object.distance(center);
            }
        }
        let mut cell_plans = self.cell_plans.borrow_mut();
        let (bits, states) = &mut *cell_plans;
        let mine = &mut bits[index * self.words..(index + 1) * self.words];
        let partial = plan_block(
            self.objects,
            self.tree.as_ref(),
            &centers,
            &self.rates,
            0.51 * self.cell,
            mine,
            within,
        );
        // Without grouped cutters the plan is read only by
        // `folded_field_sparse`: keep it by fold, so an evaluation visits
        // only the folds it keeps, in their order.
        if partial && self.tree.is_none() {
            let mut folded = [0u64; MAX_OBJECTS.div_ceil(64)];
            plan_by_fold(&self.folds, mine, &mut folded[..self.words]);
            mine.copy_from_slice(&folded[..self.words]);
        }
        states[index] = if partial { 2 } else { 1 };
    }

    /// Triangles of cell layers `layers` (z from..to) from `samples`.
    fn triangulate(&self, samples: &[f32], layers: [usize; 2]) -> Option<Vec<f32>> {
        // Each triangle is tagged with the positive object that owns it. With a
        // single positive object (cutters never own), that needs no evaluation.
        let mut additive = self
            .objects
            .iter()
            .enumerate()
            .filter(|(_, object)| object.operation == 0);
        let single = match (additive.next(), additive.next()) {
            (Some((index, _)), None) => Some(index),
            _ => None,
        };
        triangulate_held(
            &|point| self.evaluate(point),
            &|point| single.unwrap_or_else(|| self.evaluate(point).1),
            self.bounds,
            self.cells,
            samples,
            MAX_FLOATS,
            None,
            [[0, self.cells[0]], [0, self.cells[1]], layers],
            true,
            true,
            false,
            self.minds_the_cut(),
        )
    }

    /// Whether this form holds the pieces of a Slice joined with no blend
    /// (see `triangulate_held`).
    fn holds_pieces(&self) -> bool {
        self.tree
            .as_ref()
            .is_some_and(|tree| tree.groups.iter().any(|group| group.apart))
    }

    /// Whether this build takes the care along a Slice's cut: it holds the
    /// pieces of one and it leaves Esper (`outgoing`). The care costs time
    /// at every corner, and the mesh behind a view does not need it (the
    /// display draws the form from its distances), so every build Esper
    /// keeps inside is meshed as it was before the care.
    fn minds_the_cut(&self) -> bool {
        self.outgoing && self.holds_pieces()
    }

    /// The lattice as sharpening reads it.
    fn sharp_cells(&self) -> crate::sharp::Cells {
        crate::sharp::Cells {
            min: [
                self.bounds[0] as f64,
                self.bounds[1] as f64,
                self.bounds[2] as f64,
            ],
            step: self.spacing.map(|s| s as f64),
        }
    }

    /// How sharpening reads this field (never an estimate) and orders its
    /// decisions (slab by slab, so a spread build can split them).
    const SHARP: crate::sharp::Options<'static> = crate::sharp::Options {
        probe: false,
        pins: false,
        slabs: true,
        cut: None,
        // (The export's care is for stored volumes: sharp.rs `Options::export`.)
        export: false,
        apart: false,
    };

    /// `SHARP`, and whether this build takes the care along a Slice's cut.
    fn sharp_options(&self) -> crate::sharp::Options<'static> {
        crate::sharp::Options {
            apart: self.minds_the_cut(),
            ..Self::SHARP
        }
    }

    /// The exact field as sharpening reads it: never an estimate.
    fn sharp_field(&self, p: [f64; 3]) -> (f64, bool) {
        (
            self.evaluate([p[0] as f32, p[1] as f32, p[2] as f32]).0 as f64,
            false,
        )
    }

    /// Crisp rims, cuts and corners from the exact field (see sharp.rs),
    /// reading what was `known` ahead instead of working it out again.
    fn sharpen(&self, output: &mut Vec<f32>, known: &crate::sharp::Known) {
        crate::sharp::sharpen(
            output,
            &self.sharp_cells(),
            &|p| self.sharp_field(p),
            self.sharp_options(),
            known,
        );
    }

    /// `sharpen` from `input` into a new soup; None when nothing changes.
    fn sharpened(&self, input: &[f32], known: &crate::sharp::Known) -> Option<Vec<f32>> {
        crate::sharp::sharpened(
            input,
            &self.sharp_cells(),
            &|p| self.sharp_field(p),
            self.sharp_options(),
            known,
        )
    }

    /// What sharpening can read ahead for cell layers `layers`' triangles
    /// once joined with the others (sharp.rs `ahead`).
    fn ahead(&self, triangles: &[f32], layers: [usize; 2]) -> Vec<u32> {
        crate::sharp::ahead(
            triangles,
            &self.sharp_cells(),
            &|p| self.sharp_field(p),
            self.sharp_options(),
            layers,
        )
    }
}

struct SampledField<'a> {
    values: &'a [f32],
    dims: [usize; 3],
    bounds: [f32; 6],
}

impl SampledField<'_> {
    // Trilinear interpolation supplies both the mesher's field and its gradient.
    // Clamping outside the supplied domain is for finite differences only;
    // callers pad the domain with positive samples to obtain a closed surface.
    fn sample(&self, point: Point) -> (f32, usize) {
        let coordinate = [0, 1, 2].map(|axis| {
            ((point[axis] - self.bounds[axis]) / (self.bounds[axis + 3] - self.bounds[axis])
                * (self.dims[axis] - 1) as f32)
                .clamp(0., (self.dims[axis] - 1) as f32)
        });
        let base =
            [0, 1, 2].map(|axis| (coordinate[axis].floor() as usize).min(self.dims[axis] - 2));
        let fraction = [0, 1, 2].map(|axis| coordinate[axis] - base[axis] as f32);
        let at = |dx: usize, dy: usize, dz: usize| {
            self.values
                [((base[2] + dz) * self.dims[1] + base[1] + dy) * self.dims[0] + base[0] + dx]
        };
        let mix = |a: f32, b: f32, t: f32| a + (b - a) * t;
        let plane = |z| {
            mix(
                mix(at(0, 0, z), at(1, 0, z), fraction[0]),
                mix(at(0, 1, z), at(1, 1, z), fraction[0]),
                fraction[1],
            )
        };
        (mix(plane(0), plane(1), fraction[2]), 0)
    }
}

fn sampled_count(dims: [usize; 3], bounds: [f32; 6]) -> Option<usize> {
    if dims.iter().any(|size| *size < 2)
        || !bounds.iter().all(|value| value.is_finite())
        || (0..3).any(|axis| {
            let size = bounds[axis + 3] - bounds[axis];
            !size.is_finite() || size <= 0.
        })
    {
        return None;
    }
    let cells = dims
        .iter()
        .try_fold(1usize, |n, axis| n.checked_mul(axis - 1))?;
    let values = dims
        .iter()
        .try_fold(1usize, |n, axis| n.checked_mul(*axis))?;
    (cells <= MAX_SAMPLED_CELLS && values <= MAX_SAMPLED_FLOATS).then_some(values)
}

fn mesh_samples(values: &[f32], dims: [usize; 3], bounds: [f32; 6]) -> Option<Vec<f32>> {
    if sampled_count(dims, bounds)? != values.len() || !values.iter().all(|value| value.is_finite())
    {
        return None;
    }
    let field = SampledField {
        values,
        dims,
        bounds,
    };
    triangulate(
        &|point| field.sample(point),
        bounds,
        dims.map(|n| n - 1),
        values,
        MAX_SAMPLED_FLOATS,
        false,
    )
}

// A world sampling lattice: sample (x, y, z) of a grid sits at
// ((origin + index) + offset) * step on each axis. Coordinates come from global
// indices in f64, so grids that share samples place them on identical f32
// points, and their shared vertices and normals match bit for bit.
#[derive(Clone, Copy)]
pub(crate) struct Lattice {
    pub(crate) origin: [i64; 3],
    pub(crate) offset: [f64; 3],
    pub(crate) step: f64,
}

impl Lattice {
    fn point(&self, indices: [usize; 3]) -> Point {
        crate::axes(|axis| {
            (((self.origin[axis] + indices[axis] as i64) as f64 + self.offset[axis]) * self.step)
                as f32
        })
    }
}

struct LatticeField<'a> {
    values: &'a [f32],
    dims: [usize; 3],
    lattice: Lattice,
}

impl LatticeField<'_> {
    // The same trilinear interpolation as SampledField, located through global
    // lattice coordinates: equal points read equal corners with equal fractions
    // in every grid that contains them.
    fn sample(&self, point: Point) -> (f32, usize) {
        let mut base = [0usize; 3];
        let mut fraction = [0f32; 3];
        for axis in 0..3 {
            let global = point[axis] as f64 / self.lattice.step - self.lattice.offset[axis];
            let floor = global.floor();
            let local = floor - self.lattice.origin[axis] as f64;
            let last = (self.dims[axis] - 1) as f64;
            if local >= 0. && local < last {
                base[axis] = local as usize;
                fraction[axis] = (global - floor) as f32;
            } else {
                // Finite differences may step just outside the padded domain.
                let clamped = (global - self.lattice.origin[axis] as f64).clamp(0., last);
                base[axis] = (clamped.floor() as usize).min(self.dims[axis] - 2);
                fraction[axis] = (clamped - base[axis] as f64) as f32;
            }
        }
        let at = |dx: usize, dy: usize, dz: usize| {
            self.values
                [((base[2] + dz) * self.dims[1] + base[1] + dy) * self.dims[0] + base[0] + dx]
        };
        let mix = |a: f32, b: f32, t: f32| a + (b - a) * t;
        let plane = |z| {
            mix(
                mix(at(0, 0, z), at(1, 0, z), fraction[0]),
                mix(at(0, 1, z), at(1, 1, z), fraction[0]),
                fraction[1],
            )
        };
        (mix(plane(0), plane(1), fraction[2]), 0)
    }
}

/// Mesh only the cells `own` (local cell index ranges); the samples around
/// them serve gradient taps and zero ties. Every cell's triangles depend only
/// on its neighbourhood, so meshing disjoint cell ranges of one grid yields
/// exactly the triangles of meshing it whole.
pub(crate) fn mesh_lattice(
    values: &[f32],
    dims: [usize; 3],
    lattice: Lattice,
    own: [[usize; 2]; 3],
) -> Option<Vec<f32>> {
    mesh_lattice_with(values, dims, lattice, own, true, false)
}

/// `mesh_lattice` where a hard cut crosses a stored volume (field.rs
/// `Plan::cuts_volume`): see `triangulate_with`'s `cut`.
pub(crate) fn mesh_lattice_cut(
    values: &[f32],
    dims: [usize; 3],
    lattice: Lattice,
    own: [[usize; 2]; 3],
) -> Option<Vec<f32>> {
    mesh_lattice_with(values, dims, lattice, own, true, true)
}

/// `mesh_lattice` without the field's normals at the corners (each takes
/// six samples): every corner gets its face's normal, for a caller that
/// finds its own (the Hollower's, hollow.rs).
pub(crate) fn mesh_lattice_faces(
    values: &[f32],
    dims: [usize; 3],
    lattice: Lattice,
    own: [[usize; 2]; 3],
) -> Option<Vec<f32>> {
    mesh_lattice_with(values, dims, lattice, own, false, false)
}

fn mesh_lattice_with(
    values: &[f32],
    dims: [usize; 3],
    lattice: Lattice,
    own: [[usize; 2]; 3],
    normals: bool,
    cut: bool,
) -> Option<Vec<f32>> {
    if !lattice.step.is_finite()
        || lattice.step <= 0.
        || !lattice.offset.iter().all(|value| value.is_finite())
        || (0..3).any(|axis| own[axis][0] > own[axis][1] || own[axis][1] + 1 > dims[axis])
    {
        return None;
    }
    let low = lattice.point([0; 3]);
    let high = lattice.point(dims.map(|n| n.saturating_sub(1)));
    let bounds = [low[0], low[1], low[2], high[0], high[1], high[2]];
    if sampled_count(dims, bounds)? != values.len() || !values.iter().all(|value| value.is_finite())
    {
        return None;
    }
    let field = LatticeField {
        values,
        dims,
        lattice,
    };
    // Lattice samples carry no owner; owners are tagged after meshing.
    triangulate_with(
        &|point| field.sample(point),
        &|_| 0,
        bounds,
        dims.map(|n| n - 1),
        values,
        MAX_SAMPLED_FLOATS,
        Some(lattice),
        own,
        false,
        normals,
        cut,
    )
}

/// `exact` when `sample` is the true field (analytic primitives), not an
/// interpolation of samples: vertices then sit at its zeros.
fn triangulate(
    sample: &impl Fn(Point) -> (f32, usize),
    bounds: [f32; 6],
    cells: [usize; 3],
    samples: &[f32],
    max_floats: usize,
    exact: bool,
) -> Option<Vec<f32>> {
    let own = cells.map(|n| [0, n]);
    triangulate_with(
        sample,
        &|point| sample(point).1,
        bounds,
        cells,
        samples,
        max_floats,
        None,
        own,
        exact,
        true,
        false,
    )
}

// Both analytic primitives and imported volumes use this exact topology and
// edge cache. The latter supplies already evaluated CPU distance samples.
//
// `cut`: a hard cut crosses a stored volume, and its edge runs through cells
// whose corners the volume's estimate and the cut's exact plane decide.
// Two things the six tetrahedra do there leave triangles no clean-up can
// mend (Mesh Master's print check finds them as slivers and crossings):
// - A cell whose body diagonal's two ends lie on one side and its other six
//   corners on the other joins the two ends by a thin tube along the
//   diagonal, a tunnel through a thin wedge of wall. Where the cell's own
//   middle (the mean of its corners, the trilinear value there) lies with
//   the six, the cell is cut into twelve tetrahedra about its middle
//   instead: each face keeps its diagonal, so its neighbours still meet it.
// - A sample a hair from zero puts the vertices of every edge it ends on
//   almost onto it: specks too small to collapse. Such a sample is moved
//   out to a hundredth of a step (`CUT_NUDGE`), keeping its sign, so every
//   cell keeps its topology and a vertex moves a hundredth of a step at most.
//   A sample of exactly zero counts as outside, and is moved out the same
//   unless it lies in a plane of zeros (three or more of its six neighbours
//   zero): a grid-aligned cut face keeps its requested coordinates.
// Both hold across the whole field, not only beside the cut, as the
// specks come from the volume's samples anywhere (field.rs `meshes_cut`).
#[allow(clippy::too_many_arguments)]
fn triangulate_with(
    sample: &impl Fn(Point) -> (f32, usize),
    owner: &impl Fn(Point) -> usize,
    bounds: [f32; 6],
    cells: [usize; 3],
    samples: &[f32],
    max_floats: usize,
    lattice: Option<Lattice>,
    own: [[usize; 2]; 3],
    exact: bool,
    normals: bool,
    cut: bool,
) -> Option<Vec<f32>> {
    triangulate_held(
        sample, owner, bounds, cells, samples, max_floats, lattice, own, exact, normals, cut, false,
    )
}

/// How far to step past a sheet of nothing between two pieces of a Line slice
/// (see `triangulate_held`), in the form's own frame, where its size is about
/// one: ten times the widest such sheet (a Line slice's boxes are several
/// times the form's size, and each reads nothing over a slab a few steps of
/// single precision thick there).
pub(crate) const SHEET: f32 = 5e-5;

// `triangulate_with`, and with `pieces` the care a form needs that holds the
// pieces of a Slice (an exact field's only). Two pieces in place read nothing
// all over the face they share, inside the form: a sheet of zeros (just
// inside, `apart_min`) with small values either side of it. Outside the form
// and on its surface the field is the form's own, to the bit. Three things
// went wrong beside the cut line, and left dents along it up to a cell deep,
// or the mesh open:
// - The search for a vertex along a lattice edge stopped on the sheet, taking
//   its nothing for the surface, or ran out of turns beside it. With `pieces`
//   a vertex found is asked whether the field just outward of it along the
//   edge reads outside; if not, or if none was found, the edge is halved by
//   sign alone until the place where the field changes sign is known: only
//   the surface changes it. A Line slice's two boxes are each worked out in
//   their own frame and can leave a sheet of nothing between the pieces, a
//   millionth of the form's size thick or less: where the field just outward
//   of the place found (`SHEET` on, or a thousandth of the edge) reads
//   inside again, that sheet was found and not the surface, and the search
//   goes on beyond it. The mesher could never show so thin a gap; it only
//   left a dent where it met one. A sample or a place along an edge that
//   falls in the sheet counts as inside (see `in_a_sheet` below).
// - A normal read a sample inside, where the sheet is nearer than the
//   surface. With `pieces` each axis is read on its outward side.
// - A vertex keeps a hundred-thousandth of its edge away from the sample
//   inside (see below).
// Sharpening takes the same care (sharp.rs `Options::apart`). Everything
// else, and every form with no such pieces, is as it was.
#[allow(clippy::too_many_arguments)]
fn triangulate_held(
    sample: &impl Fn(Point) -> (f32, usize),
    owner: &impl Fn(Point) -> usize,
    bounds: [f32; 6],
    cells: [usize; 3],
    samples: &[f32],
    max_floats: usize,
    lattice: Option<Lattice>,
    own: [[usize; 2]; 3],
    exact: bool,
    normals: bool,
    cut: bool,
    pieces: bool,
) -> Option<Vec<f32>> {
    if samples.iter().all(|value| *value < 0.) || samples.iter().all(|value| *value >= 0.) {
        return Some(Vec::new());
    }
    let dims = cells.map(|value| value + 1);
    let spacing = match lattice {
        Some(lattice) => [lattice.step as f32; 3],
        None => [0, 1, 2].map(|axis| (bounds[axis + 3] - bounds[axis]) / cells[axis] as f32),
    };
    let point = |x: usize, y: usize, z: usize| -> Point {
        let indices = [x, y, z];
        match lattice {
            Some(lattice) => lattice.point(indices),
            None => crate::axes(|axis| bounds[axis] + indices[axis] as f32 * spacing[axis]),
        }
    };
    let index = |x: usize, y: usize, z: usize| (z * dims[1] + y) * dims[0] + x;
    // With `pieces`, whether a place that reads outside by next to nothing
    // lies in the sheet of nothing a Line slice's two boxes can leave between
    // its pieces (see above): the field reads inside a little way (`SHEET`,
    // or a thousandth of a step) to either side of it along an axis. Such a
    // place counts as inside, as a place on a Circle's or a Poly's cut does.
    let reach = SHEET.max(spacing.iter().copied().fold(f32::INFINITY, f32::min) * 1e-3);
    let in_a_sheet = |at: Point, value: f32| {
        (0. ..=reach).contains(&value)
            && (0..3).any(|axis| {
                [-reach, reach].iter().all(|&by| {
                    let mut beside = at;
                    beside[axis] += by;
                    let f = sample(beside).0;
                    f.is_finite() && f < 0.
                })
            })
    };
    // A sample in the sheet is given as just inside, or the mesher would
    // draw a pit down to it from the surface. The samples are copied only
    // when one is found.
    let mut mended: Vec<f32> = Vec::new();
    if exact && pieces {
        for (i, &value) in samples.iter().enumerate() {
            if !(0. ..=reach).contains(&value) {
                continue;
            }
            let at = point(
                i % dims[0],
                (i / dims[0]) % dims[1],
                i / (dims[0] * dims[1]),
            );
            if in_a_sheet(at, value) {
                if mended.is_empty() {
                    mended.try_reserve_exact(samples.len()).ok()?;
                    mended.extend_from_slice(samples);
                }
                mended[i] = -f32::MIN_POSITIVE;
            }
        }
    }
    let samples = if mended.is_empty() {
        samples
    } else {
        &mended[..]
    };
    // Six tetrahedra share the same body diagonal. Neighboring cube faces use
    // identical diagonals, avoiding the ambiguous cases of marching cubes.
    const CORNERS: [[usize; 3]; 8] = [
        [0, 0, 0],
        [1, 0, 0],
        [1, 1, 0],
        [0, 1, 0],
        [0, 0, 1],
        [1, 0, 1],
        [1, 1, 1],
        [0, 1, 1],
    ];
    const TETS: [[usize; 4]; 6] = [
        [0, 5, 1, 6],
        [0, 1, 2, 6],
        [0, 2, 3, 6],
        [0, 3, 7, 6],
        [0, 7, 4, 6],
        [0, 4, 5, 6],
    ];
    // A tunnel cell's twelve: each face's two triangles (on the diagonal
    // TETS give it) with the middle, 8.
    const SPLIT: [[usize; 4]; 12] = [
        [0, 1, 2, 8],
        [0, 2, 3, 8],
        [0, 3, 7, 8],
        [0, 7, 4, 8],
        [0, 5, 1, 8],
        [0, 4, 5, 8],
        [4, 5, 6, 8],
        [4, 6, 7, 8],
        [5, 1, 6, 8],
        [1, 2, 6, 8],
        [2, 3, 6, 8],
        [3, 7, 6, 8],
    ];
    // Match the shading footprint to the sampled surface. An infinitesimal
    // derivative switches abruptly across a cone rim inside one grid cell.
    // Normals by central differences. An exact field takes a short step, so a
    // vertex near a crease takes its own face's normal rather than a blend of
    // both faces' (a shading band along the edge); a sampled one needs the
    // wider step to smooth its trilinear cells.
    let epsilon =
        spacing.iter().copied().fold(f32::INFINITY, f32::min) * if exact { 0.02 } else { 0.25 };
    // An isolated zero line can collapse several tetrahedron faces onto one
    // edge. Resolve its tie below the sampling spacing; leave zero planes
    // exact so grid-aligned cut faces retain their requested coordinates.
    let zero_tie = spacing.iter().copied().fold(f32::INFINITY, f32::min) * 1e-5;
    let nudge = spacing.iter().copied().fold(f32::INFINITY, f32::min) * CUT_NUDGE;
    let tied_sample = |i: usize| {
        if samples[i] != 0. {
            return match samples[i] {
                value if cut && value.abs() < nudge => nudge.copysign(value),
                value => value,
            };
        }
        let strides = [1, dims[0], dims[0] * dims[1]];
        let coordinates = [
            i % dims[0],
            (i / dims[0]) % dims[1],
            i / (dims[0] * dims[1]),
        ];
        let mut zeros = 0;
        for axis in 0..3 {
            if coordinates[axis] > 0 && samples[i - strides[axis]] == 0. {
                zeros += 1;
            }
            if coordinates[axis] + 1 < dims[axis] && samples[i + strides[axis]] == 0. {
                zeros += 1;
            }
        }
        if cut && zeros <= 2 {
            nudge
        } else if (1..=2).contains(&zeros) {
            zero_tie
        } else {
            0.
        }
    };
    let mut output = Vec::new();
    // Every tetrahedron edge advances along one of seven positive grid
    // diagonals. A compact slot table shares interpolated vertices and exact
    // field normals between neighboring cells without hash-table overhead.
    // A vertex is kept under the lower sample of its edge, which lies in the
    // owned cells' layers of corners: slots for those layers only.
    let plane = dims[0] * dims[1];
    let base = own[2][0] * plane;
    let slot_count = (own[2][1] + 1 - own[2][0])
        .checked_mul(plane)?
        .checked_mul(7)?;
    let mut slots = Vec::new();
    slots.try_reserve_exact(slot_count).ok()?;
    slots.resize(slot_count, usize::MAX);
    let mut vertices: Vec<Vertex> = Vec::new();
    for z in own[2][0]..own[2][1] {
        for y in own[1][0]..own[1][1] {
            for x in own[0][0]..own[0][1] {
                let indices = crate::map8(CORNERS, |c| index(x + c[0], y + c[1], z + c[2]));
                // A tie only lifts an exact zero to zero or a positive
                // value, so raw samples already decide the signs.
                let negative = indices.iter().filter(|&&i| samples[i] < 0.).count();
                if negative == 0 || negative == 8 {
                    continue;
                }
                let distances = crate::map8(indices, tied_sample);
                // Empty cells need signs only; defer corner coordinates until a surface crosses.
                let positions = crate::map8(CORNERS, |c| point(x + c[0], y + c[1], z + c[2]));
                let mut edge = |mut a: usize, mut b: usize| -> Option<Vertex> {
                    // Always interpolate in global index order so both sides of a
                    // shared edge produce bit-identical coordinates.
                    if indices[a] > indices[b] {
                        std::mem::swap(&mut a, &mut b);
                    }
                    let diagonal = (CORNERS[b][0] - CORNERS[a][0])
                        + 2 * (CORNERS[b][1] - CORNERS[a][1])
                        + 4 * (CORNERS[b][2] - CORNERS[a][2]);
                    let slot = (indices[a] - base) * 7 + diagonal - 1;
                    if slots[slot] != usize::MAX {
                        return Some(vertices[slots[slot]]);
                    }
                    let mut t = (distances[a] / (distances[a] - distances[b])).clamp(0., 1.);
                    let along = |t: f32| {
                        crate::axes(|axis| {
                            positions[a][axis] + (positions[b][axis] - positions[a][axis]) * t
                        })
                    };
                    // The field's value at the vertex, when the search below
                    // ends on it.
                    let mut at_root: Option<f32> = None;
                    let (mut lo, mut hi) = (0f32, 1f32);
                    if exact {
                        // The true zero along the edge, by false position
                        // (Illinois): linear interpolation can put a vertex
                        // near a crease onto the wrong face entirely.
                        let (mut fa, mut fb) = (distances[a], distances[b]);
                        let tolerance =
                            spacing.iter().copied().fold(f32::INFINITY, f32::min) * 1e-5;
                        let mut side = 0;
                        for _ in 0..12 {
                            let f = sample(along(t)).0;
                            if f.is_finite() && (f.abs() <= tolerance || hi - lo < 1e-6) {
                                at_root = Some(f);
                            }
                            if !f.is_finite() || f.abs() <= tolerance || hi - lo < 1e-6 {
                                break;
                            }
                            if (f < 0.) == (fa < 0.) {
                                (lo, fa) = (t, f);
                                if side == -1 {
                                    fb /= 2.;
                                }
                                side = -1;
                            } else {
                                (hi, fb) = (t, f);
                                if side == 1 {
                                    fa /= 2.;
                                }
                                side = 1;
                            }
                            t = (lo + (hi - lo) * fa / (fa - fb)).clamp(lo, hi);
                            if !t.is_finite() {
                                t = (lo + hi) / 2.;
                            }
                        }
                    }
                    if exact && pieces {
                        // (See `triangulate_held`.) `lo` is on the first
                        // sample's side of the surface and `hi` on the
                        // other's, as the search above left them.
                        let inside = distances[a] < 0.;
                        // Inside the form: the field says so, or the place
                        // lies in a sheet of nothing between two pieces.
                        let within =
                            |at: Point, f: f32| f.is_finite() && (f < 0. || in_a_sheet(at, f));
                        let reads_inside = |t: f32| within(along(t), sample(along(t)).0);
                        // A little way on towards the outside sample: past
                        // any such sheet the edge crosses.
                        let length = (0..3)
                            .map(|axis| (positions[b][axis] - positions[a][axis]).powi(2))
                            .sum::<f32>()
                            .sqrt();
                        let hop = (SHEET / length).clamp(1e-3, 0.25);
                        let outward = |t: f32| {
                            if inside {
                                (t + hop).min(1.)
                            } else {
                                (t - hop).max(0.)
                            }
                        };
                        let found = at_root.is_some_and(|f| !(f >= 0. && in_a_sheet(along(t), f)))
                            && !reads_inside(outward(t));
                        if !found {
                            let here = sample(along(t)).0;
                            if here.is_finite() {
                                if within(along(t), here) == inside {
                                    lo = lo.max(t);
                                } else {
                                    hi = hi.min(t);
                                }
                            }
                            // Three times at most: see the sheet of nothing
                            // in `triangulate_held`.
                            for _ in 0..3 {
                                for _ in 0..24 {
                                    if hi - lo < 1e-6 {
                                        break;
                                    }
                                    let middle = (lo + hi) / 2.;
                                    let f = sample(along(middle)).0;
                                    if !f.is_finite() {
                                        break;
                                    }
                                    if within(along(middle), f) == inside {
                                        lo = middle;
                                    } else {
                                        hi = middle;
                                    }
                                }
                                // The outside end of what is left.
                                t = if inside { hi } else { lo };
                                let beyond = outward(t);
                                if beyond == t || !reads_inside(beyond) {
                                    break;
                                }
                                (lo, hi) = if inside { (beyond, 1.) } else { (0., beyond) };
                            }
                            let f = sample(along(t)).0;
                            at_root = f.is_finite().then_some(f);
                        }
                    }
                    // With `pieces`, a vertex keeps a hundred-thousandth of
                    // its edge away from the sample inside. A sample on the
                    // shared face that lies on the surface too reads just
                    // inside, not nothing, so no tie is settled for it (see
                    // `tied_sample`): the vertices of the edges it ends on
                    // would differ only in their last bits, the triangles
                    // between them have no area and are dropped, and the
                    // mesh is left open. (A vertex may still lie on the
                    // sample outside to the bit, as on a flat face laid on
                    // the samples.)
                    if exact && pieces {
                        let kept = if distances[a] < 0. {
                            t.max(1e-5)
                        } else {
                            t.min(1. - 1e-5)
                        };
                        if kept != t {
                            t = kept;
                            let f = sample(along(t)).0;
                            at_root = f.is_finite().then_some(f);
                        }
                    }
                    let position = along(t);
                    // An exact field's vertex sits on the surface with its
                    // value known: one-sided differences need three samples
                    // instead of six, for the same normal to a few thousandths
                    // of a degree at this short step.
                    let normal = match at_root {
                        // Left to the face's normal (see `corner`).
                        _ if !normals => [0.; 3],
                        // (See `triangulate_held`: the sample ahead where it
                        // lies outward, else the one behind where that does.)
                        Some(value) if pieces => crate::axes(|axis| {
                            let e = epsilon.max(position[axis].abs() * f32::EPSILON * 4.);
                            let outside = |at: Point, f: f32| !(f < 0. || in_a_sheet(at, f));
                            let mut ahead = position;
                            ahead[axis] += e;
                            let forward = sample(ahead).0;
                            if outside(ahead, forward) {
                                return (forward - value) / e;
                            }
                            let mut behind = position;
                            behind[axis] -= e;
                            let backward = sample(behind).0;
                            if outside(behind, backward) {
                                (value - backward) / e
                            } else {
                                (forward - value) / e
                            }
                        }),
                        Some(value) => crate::axes(|axis| {
                            let e = epsilon.max(position[axis].abs() * f32::EPSILON * 4.);
                            let mut ahead = position;
                            ahead[axis] += e;
                            (sample(ahead).0 - value) / e
                        }),
                        None => gradient(sample, position, epsilon),
                    };
                    let vertex = Vertex {
                        position,
                        normal: unit(normal).unwrap_or([0.; 3]),
                    };
                    if vertices.len() == vertices.capacity() {
                        vertices.try_reserve(1).ok()?;
                    }
                    slots[slot] = vertices.len();
                    vertices.push(vertex);
                    Some(vertex)
                };
                // A tunnel cell (see `cut` above) about its middle, corner 8.
                let middle = distances.iter().sum::<f32>() / 8.;
                let ends = distances[0] < 0.;
                let tunnel = cut
                    && (distances[6] < 0.) == ends
                    && [1, 2, 3, 4, 5, 7]
                        .iter()
                        .all(|&i| (distances[i] < 0.) != ends)
                    && (middle < 0.) != ends;
                let middle_at =
                    || crate::axes(|axis| (positions[0][axis] + positions[6][axis]) / 2.);
                let corner_at = |i: usize| if i == 8 { middle_at() } else { positions[i] };
                let value_at = |i: usize| if i == 8 { middle } else { distances[i] };
                // An edge to the middle lies in this cell alone: no slot.
                let mut edge = |a: usize, b: usize| -> Option<Vertex> {
                    if a != 8 && b != 8 {
                        return edge(a, b);
                    }
                    let a = a.min(b);
                    let t = (distances[a] / (distances[a] - middle)).clamp(0., 1.);
                    let to = middle_at();
                    let position = crate::axes(|axis| {
                        positions[a][axis] + (to[axis] - positions[a][axis]) * t
                    });
                    let normal = if normals {
                        gradient(sample, position, epsilon)
                    } else {
                        [0.; 3]
                    };
                    Some(Vertex {
                        position,
                        normal: unit(normal).unwrap_or([0.; 3]),
                    })
                };
                let tets: &[[usize; 4]] = if tunnel { &SPLIT } else { &TETS };
                for &tet in tets {
                    let mut inside = [0; 4];
                    let mut outside = [0; 4];
                    let mut ni = 0;
                    let mut no = 0;
                    for vertex in tet {
                        if value_at(vertex) < 0. {
                            inside[ni] = vertex;
                            ni += 1;
                        } else {
                            outside[no] = vertex;
                            no += 1;
                        }
                    }
                    let outward = crate::axes(|axis| {
                        outside[..no]
                            .iter()
                            .map(|&i| corner_at(i)[axis])
                            .sum::<f32>()
                            * ni as f32
                            - inside[..ni]
                                .iter()
                                .map(|&i| corner_at(i)[axis])
                                .sum::<f32>()
                                * no as f32
                    });
                    match ni {
                        1 => triangle(
                            &mut output,
                            owner,
                            [
                                edge(inside[0], outside[0])?,
                                edge(inside[0], outside[1])?,
                                edge(inside[0], outside[2])?,
                            ],
                            outward,
                            max_floats,
                        )?,
                        3 => triangle(
                            &mut output,
                            owner,
                            [
                                edge(outside[0], inside[0])?,
                                edge(outside[0], inside[1])?,
                                edge(outside[0], inside[2])?,
                            ],
                            outward,
                            max_floats,
                        )?,
                        2 => {
                            let a = edge(inside[0], outside[0])?;
                            let b = edge(inside[0], outside[1])?;
                            let c = edge(inside[1], outside[0])?;
                            let d = edge(inside[1], outside[1])?;
                            triangle(&mut output, owner, [a, c, b], outward, max_floats)?;
                            triangle(&mut output, owner, [c, d, b], outward, max_floats)?;
                        }
                        _ => {}
                    }
                }
            }
        }
    }
    Some(output)
}

static RESULT_COUNT: AtomicUsize = AtomicUsize::new(0);
static RESULT_STATUS: AtomicUsize = AtomicUsize::new(0);
/// Whether meshing sharpens creases and corners (see sharp.rs). A drag
/// preview may turn it off for speed; it is on otherwise.
static SHARPEN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(true);

/// Allocate initialized float storage for input records or bounds.
#[no_mangle]
pub extern "C" fn sdf_alloc(count: usize) -> *mut f32 {
    if count == 0 || count > MAX_SAMPLED_FLOATS {
        return std::ptr::null_mut();
    }
    let mut values = Vec::new();
    if values.try_reserve_exact(count).is_err() {
        return std::ptr::null_mut();
    }
    values.resize(count, 0.0_f32);
    Box::into_raw(values.into_boxed_slice()) as *mut f32
}

/// # Safety
/// Pass a live sdf_alloc pointer and its original float count, exactly once.
#[no_mangle]
pub unsafe extern "C" fn sdf_free(pointer: *mut f32, count: usize) {
    if !pointer.is_null() {
        drop(Box::from_raw(std::ptr::slice_from_raw_parts_mut(
            pointer, count,
        )));
    }
}

/// Each input record is shape+3*operation, blend, distance scale, inverse world
/// matrix (16 column-major floats). Shapes: sphere=0, cube=1, cone=2. Operations:
/// union=0, subtract=1, intersect=2, hard subtract=3, hard intersect=4.
/// Bounds are min XYZ then max XYZ. The returned buffer
/// has position XYZ, normal XYZ and owner index per vertex; copy before freeing.
/// Invalid/oversized inputs or an empty surface return null with count zero;
/// sdf_result_status distinguishes a valid empty surface from an error.
///
/// # Safety
/// Inputs must point to object_count*19 and 6 initialized floats respectively.
#[no_mangle]
pub unsafe extern "C" fn sdf_build(
    input: *const f32,
    object_count: usize,
    bounds: *const f32,
    step: f32,
) -> *mut f32 {
    // Legacy records have no groups: drop any assemblies set for a build.
    let _ = take_assemblies();
    RESULT_COUNT.store(0, Ordering::Relaxed);
    RESULT_STATUS.store(1, Ordering::Relaxed);
    if input.is_null() || bounds.is_null() || object_count == 0 || object_count > MAX_OBJECTS {
        return std::ptr::null_mut();
    }
    let input = std::slice::from_raw_parts(input, object_count * RECORD);
    let Some(objects) = input
        .as_chunks::<RECORD>()
        .0
        .iter()
        .map(|row| Primitive::read(row))
        .collect::<Option<Vec<_>>>()
    else {
        return std::ptr::null_mut();
    };
    let bounds: [f32; 6] = std::slice::from_raw_parts(bounds, 6).try_into().unwrap();
    let Some(output) = mesh(&objects, bounds, step, &[]) else {
        return std::ptr::null_mut();
    };
    RESULT_STATUS.store(0, Ordering::Relaxed);
    if output.is_empty() {
        return std::ptr::null_mut();
    }
    RESULT_COUNT.store(output.len(), Ordering::Relaxed);
    Box::into_raw(output.into_boxed_slice()) as *mut f32
}

/// Parameterized primitive records retain the legacy inverse/scale contract.
/// Shape+6*operation, blend, scale, inverse[16], radius, width, height, depth,
/// bottom radius, top radius, major radius, tube radius, bevel, sweep (radians),
/// contour offset/count in 2D points, and one reserved float. Contours are sampled
/// linear segments; the editable Bezier source remains in the scene document.
///
/// # Safety
/// `input` points to object_count*32 floats and `bounds` to six. `contours`
/// points to contour_count*2 floats, or may be null when contour_count is zero.
#[no_mangle]
pub unsafe extern "C" fn sdf_build_shapes(
    input: *const f32,
    object_count: usize,
    contours: *const f32,
    contour_count: usize,
    bounds: *const f32,
    step: f32,
) -> *mut f32 {
    let assemblies = take_assemblies();
    RESULT_COUNT.store(0, Ordering::Relaxed);
    RESULT_STATUS.store(1, Ordering::Relaxed);
    if input.is_null()
        || bounds.is_null()
        || object_count == 0
        || object_count > MAX_OBJECTS
        || contour_count > MAX_OBJECTS * MAX_CONTOUR_POINTS
        || contour_count > 0 && contours.is_null()
    {
        return std::ptr::null_mut();
    }
    let contours = if contour_count == 0 {
        &[][..]
    } else {
        std::slice::from_raw_parts(contours, contour_count * 2)
    };
    if contours
        .iter()
        .any(|value| !value.is_finite() || value.abs() > MAX_CONTOUR_REACH)
    {
        return std::ptr::null_mut();
    }
    let contours = contours.as_chunks::<2>().0;
    let input = std::slice::from_raw_parts(input, object_count * SHAPE_RECORD);
    let Some(objects) = input
        .as_chunks::<SHAPE_RECORD>()
        .0
        .iter()
        .map(|row| Primitive::read_shape(row, contours))
        .collect::<Option<Vec<_>>>()
    else {
        return std::ptr::null_mut();
    };
    let bounds: [f32; 6] = std::slice::from_raw_parts(bounds, 6).try_into().unwrap();
    finish(mesh(&objects, bounds, step, &assemblies))
}

/// Shapes records as `sdf_build_shapes` reads them, or None when invalid.
///
/// # Safety
/// As for `sdf_build_shapes`.
unsafe fn read_shapes<'a>(
    input: *const f32,
    object_count: usize,
    contours: *const f32,
    contour_count: usize,
) -> Option<Vec<Primitive<'a>>> {
    if input.is_null()
        || object_count == 0
        || object_count > MAX_OBJECTS
        || contour_count > MAX_OBJECTS * MAX_CONTOUR_POINTS
        || contour_count > 0 && contours.is_null()
    {
        return None;
    }
    let contours: &'a [f32] = if contour_count == 0 {
        &[]
    } else {
        std::slice::from_raw_parts(contours, contour_count * 2)
    };
    if contours
        .iter()
        .any(|value| !value.is_finite() || value.abs() > MAX_CONTOUR_REACH)
    {
        return None;
    }
    let contours = contours.as_chunks::<2>().0;
    std::slice::from_raw_parts(input, object_count * SHAPE_RECORD)
        .as_chunks::<SHAPE_RECORD>()
        .0
        .iter()
        .map(|row| Primitive::read_shape(row, contours))
        .collect()
}

/// A build's result for the caller (`sdf_result_count` floats, freed with
/// `sdf_result_free`): status 1 when it failed, null when empty.
fn finish(output: Option<Vec<f32>>) -> *mut f32 {
    let Some(output) = output else {
        return std::ptr::null_mut();
    };
    RESULT_STATUS.store(0, Ordering::Relaxed);
    if output.is_empty() {
        return std::ptr::null_mut();
    }
    RESULT_COUNT.store(output.len(), Ordering::Relaxed);
    Box::into_raw(output.into_boxed_slice()) as *mut f32
}

/// The lattice `sdf_build_shapes` samples over `bounds` at `step`: its cell
/// counts along x, y and z written to `out` (three floats). Returns 0 when
/// the lattice is invalid or too large to build.
///
/// # Safety
/// `bounds` must point to six floats and `out` to three.
#[no_mangle]
pub unsafe extern "C" fn sdf_shapes_cells(bounds: *const f32, step: f32, out: *mut f32) -> u32 {
    if bounds.is_null() || out.is_null() {
        return 0;
    }
    let bounds: [f32; 6] = std::slice::from_raw_parts(bounds, 6).try_into().unwrap();
    // Any solid shape: the lattice depends only on the bounds and the step.
    let probe = [Primitive::default_sphere()];
    let Some(build) = Build::new(&probe, bounds, step, &[]) else {
        return 0;
    };
    std::slice::from_raw_parts_mut(out, 3).copy_from_slice(&build.cells.map(|n| n as f32));
    1
}

/// One step of a preview program (`preview_program`): four floats.
const PREVIEW_OPEN: f32 = 0.;
const PREVIEW_OPERAND: f32 = 1.;
const PREVIEW_CLOSE: f32 = 2.;
const PREVIEW_CUT: f32 = 3.;
const PREVIEW_CLOSE_CUT: f32 = 4.;
const PREVIEW_SHELL: f32 = 5.;
const PREVIEW_CLOSE_APART: f32 = 6.;
/// Groups a preview program nests at most (the shader's stack).
const PREVIEW_DEPTH: usize = 8;

/// The field's evaluation as a program for the GPU drag preview's shader
/// (src/sdf-raymarch.ts), which runs it on a small stack of partial groups
/// (value, owner, blend, empty): `open` starts a group; `operand i` folds
/// shape i in by smooth union, with the larger of the group's blend and its
/// own; `close` ends a group and folds it into the one around it the same
/// way (an empty one changes nothing); `cut i op rim` cuts the open group
/// with shape i by operation op, with no blend for 3 and 4, otherwise the
/// larger of the group's blend and the shape's, rounded (`cut_value`) when
/// the rim is not 0; `close-cut rim op blend` ends an assembly and cuts the
/// group around it with its value; `shell wall` hollows the open group (v
/// becomes max(v, -v - wall)); `close with no blend` ends a group and joins
/// it to the one around it by the plain lesser (`apart_min`: just inside
/// where both read exactly nothing), the larger blend carried on. The pieces
/// of a Slice (scope.rs) are a group each of whose members closes so, a
/// shape among them in a group of its own. This is
/// `field_with` without a group tree and `scoped_group` with one, step for
/// step, so running it gives the same values and owners. None when the
/// groups nest deeper than the shader's stack.
fn preview_program(
    objects: &[Primitive],
    assemblies: &[crate::scope::Assembly],
) -> Option<Vec<[f32; 4]>> {
    let operands: Vec<(bool, u32)> = objects
        .iter()
        .map(|object| (object.operation == 0, object.scope))
        .collect();
    let mut program = vec![[PREVIEW_OPEN, 0., 0., 0.]];
    match crate::scope::build(&operands, assemblies) {
        None => {
            for (i, object) in objects.iter().enumerate() {
                if object.operation == 0 {
                    program.push([PREVIEW_OPERAND, i as f32, 0., 0.]);
                }
            }
            for operation in 1..=4 {
                for (i, object) in objects.iter().enumerate() {
                    if object.operation == operation {
                        program.push([PREVIEW_CUT, i as f32, operation as f32, 0.]);
                    }
                }
            }
        }
        Some(tree) => {
            fn emit(
                objects: &[Primitive],
                tree: &crate::scope::Tree,
                index: usize,
                depth: usize,
                program: &mut Vec<[f32; 4]>,
            ) -> Option<()> {
                if depth > PREVIEW_DEPTH {
                    return None;
                }
                let group = &tree.groups[index];
                // (The pieces of a Slice: each member closes with no blend.)
                let close = if group.apart {
                    PREVIEW_CLOSE_APART
                } else {
                    PREVIEW_CLOSE
                };
                for item in &group.items {
                    match *item {
                        crate::scope::Item::Operand(i) if group.apart => {
                            if depth + 1 > PREVIEW_DEPTH {
                                return None;
                            }
                            program.push([PREVIEW_OPEN, 0., 0., 0.]);
                            program.push([PREVIEW_OPERAND, i as f32, 0., 0.]);
                            program.push([close, 0., 0., 0.]);
                        }
                        crate::scope::Item::Operand(i) => {
                            program.push([PREVIEW_OPERAND, i as f32, 0., 0.])
                        }
                        crate::scope::Item::Group(inner) => {
                            program.push([PREVIEW_OPEN, 0., 0., 0.]);
                            emit(objects, tree, inner, depth + 1, program)?;
                            program.push([close, 0., 0., 0.]);
                        }
                    }
                }
                if let Some(wall) = group.shell {
                    program.push([PREVIEW_SHELL, 0., 0., wall]);
                }
                // A rim (scope.rs) rounds the group's smooth cuts: carried by
                // each cut step, 0 for none.
                let rim = group.rim.unwrap_or(0.);
                for operation in 1..=4 {
                    for &i in group
                        .operators
                        .iter()
                        .filter(|&&i| objects[i].operation == operation)
                    {
                        program.push([PREVIEW_CUT, i as f32, operation as f32, rim]);
                    }
                    for &inner in &group.assemblies {
                        let Some((kind, blend)) = tree.groups[inner].cut else {
                            continue;
                        };
                        if kind == operation {
                            program.push([PREVIEW_OPEN, 0., 0., 0.]);
                            emit(objects, tree, inner, depth + 1, program)?;
                            program.push([PREVIEW_CLOSE_CUT, rim, operation as f32, blend]);
                        }
                    }
                }
                Some(())
            }
            emit(objects, &tree, 0, 1, &mut program)?;
        }
    }
    Some(program)
}

/// The preview program (`preview_program`) for shape records as
/// `sdf_build_shapes` reads them, with the assemblies set for it: four floats
/// a step, as a build's result (`sdf_result_count`, `sdf_result_free`).
/// Null with status 1 when the records are invalid or nest too deep.
///
/// # Safety
/// As for `sdf_build_shapes`.
#[no_mangle]
pub unsafe extern "C" fn sdf_preview_program(
    input: *const f32,
    object_count: usize,
    contours: *const f32,
    contour_count: usize,
) -> *mut f32 {
    let assemblies = take_assemblies();
    RESULT_COUNT.store(0, Ordering::Relaxed);
    RESULT_STATUS.store(1, Ordering::Relaxed);
    let Some(objects) = read_shapes(input, object_count, contours, contour_count) else {
        return std::ptr::null_mut();
    };
    finish(preview_program(&objects, &assemblies).map(|program| program.concat()))
}

/// The most points `sdf_evaluate_points` takes in one call.
const MAX_EVALUATED_POINTS: usize = 1 << 22;

/// The field at points, as a build evaluates it (grouped, with the
/// assemblies set for it), for shape records as `sdf_build_shapes` reads
/// them: `count` points of three floats, in the records' frame, give one
/// value each, as a build's result (`sdf_result_count`, `sdf_result_free`).
/// Null with status 1 when the input is invalid. Panels use it to find where
/// a form's wall is, and which pieces hold material.
///
/// # Safety
/// As for `sdf_build_shapes`; `points` must point to count * 3 floats.
#[no_mangle]
pub unsafe extern "C" fn sdf_evaluate_points(
    input: *const f32,
    object_count: usize,
    contours: *const f32,
    contour_count: usize,
    points: *const f32,
    count: usize,
) -> *mut f32 {
    let assemblies = take_assemblies();
    RESULT_COUNT.store(0, Ordering::Relaxed);
    RESULT_STATUS.store(1, Ordering::Relaxed);
    if points.is_null() || count == 0 || count > MAX_EVALUATED_POINTS {
        return std::ptr::null_mut();
    }
    let Some(objects) = read_shapes(input, object_count, contours, contour_count) else {
        return std::ptr::null_mut();
    };
    let points = std::slice::from_raw_parts(points, count * 3);
    if points.iter().any(|value| !value.is_finite()) {
        return std::ptr::null_mut();
    }
    let operands: Vec<(bool, u32)> = objects
        .iter()
        .map(|object| (object.operation == 0, object.scope))
        .collect();
    // As a build evaluates it (`Build::field`).
    let tree = crate::scope::build(&operands, &assemblies);
    let flat = folds(&objects);
    let mut values = Vec::new();
    if values.try_reserve_exact(count).is_err() {
        return std::ptr::null_mut();
    }
    values.extend(points.as_chunks::<3>().0.iter().map(|&p| {
        let distance = |i: usize| objects[i].distance(p);
        match tree.as_ref() {
            Some(tree) => scoped_field_with(&objects, tree, None, &distance).0,
            None => folded_field(&flat, None, &distance).0,
        }
    }));
    finish(Some(values))
}

/// How much work each layer of blocks (four cell layers) along z of the
/// lattice `sdf_build_shapes` samples takes, roughly (`Build::layer_work`),
/// written to `out`: `layers` floats, which must be the lattice's
/// `ceil((cells along z + 1) / 4)`. Takes the assemblies set for it.
/// Returns 0 when the input is invalid.
///
/// # Safety
/// As for `sdf_build_shapes`; `out` must point to `layers` floats.
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn sdf_shapes_work(
    input: *const f32,
    object_count: usize,
    contours: *const f32,
    contour_count: usize,
    bounds: *const f32,
    step: f32,
    out: *mut f32,
    layers: usize,
) -> u32 {
    let assemblies = take_assemblies();
    let Some(objects) = read_shapes(input, object_count, contours, contour_count) else {
        return 0;
    };
    if bounds.is_null() || out.is_null() {
        return 0;
    }
    let bounds: [f32; 6] = std::slice::from_raw_parts(bounds, 6).try_into().unwrap();
    let Some(build) = Build::new(&objects, bounds, step, &assemblies) else {
        return 0;
    };
    if build.blocks[2] != layers {
        return 0;
    }
    std::slice::from_raw_parts_mut(out, layers).copy_from_slice(&build.layer_work());
    1
}

thread_local! {
    /// What the last `sdf_build_shapes_part` asked to look ahead found for
    /// sharpening (sharp.rs `ahead`), until taken.
    static KNOWN: std::cell::RefCell<Vec<u32>> = const { std::cell::RefCell::new(Vec::new()) };
}

/// Cell layers `from`..`to` along z of `sdf_build_shapes`'s triangles,
/// before sharpening, for a build spread over several workers: layers built
/// separately and joined in order are the whole build's triangles, which
/// `sdf_finish_shapes` then sharpens. With `ahead` nonzero, also works out
/// what that sharpening can read instead, kept for `sdf_known_take`. Takes
/// the assemblies set for it, as `sdf_build_shapes` does.
///
/// # Safety
/// As for `sdf_build_shapes`.
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn sdf_build_shapes_part(
    input: *const f32,
    object_count: usize,
    contours: *const f32,
    contour_count: usize,
    bounds: *const f32,
    step: f32,
    from: usize,
    to: usize,
    ahead: u32,
) -> *mut f32 {
    let assemblies = take_assemblies();
    KNOWN.with(|known| *known.borrow_mut() = Vec::new());
    RESULT_COUNT.store(0, Ordering::Relaxed);
    RESULT_STATUS.store(1, Ordering::Relaxed);
    let Some(objects) = read_shapes(input, object_count, contours, contour_count) else {
        return std::ptr::null_mut();
    };
    if bounds.is_null() {
        return std::ptr::null_mut();
    }
    let bounds: [f32; 6] = std::slice::from_raw_parts(bounds, 6).try_into().unwrap();
    let built = mesh_layers(&objects, bounds, step, &assemblies, [from, to], ahead != 0);
    finish(built.map(|(triangles, known)| {
        KNOWN.with(|kept| *kept.borrow_mut() = known);
        triangles
    }))
}

/// How many words the last `sdf_build_shapes_part` found ahead (0: none).
#[no_mangle]
pub extern "C" fn sdf_known_count() -> usize {
    KNOWN.with(|known| known.borrow().len())
}

/// Those words (`sdf_known_count` of them), handed to the caller to free
/// with `sdf_known_free`; null when there are none.
#[no_mangle]
pub extern "C" fn sdf_known_take() -> *mut u32 {
    let words = KNOWN.with(|known| std::mem::take(&mut *known.borrow_mut()));
    if words.is_empty() {
        return std::ptr::null_mut();
    }
    Box::into_raw(words.into_boxed_slice()) as *mut u32
}

/// # Safety
/// Pass a live `sdf_known_take` pointer and its count, exactly once.
#[no_mangle]
pub unsafe extern "C" fn sdf_known_free(pointer: *mut u32, count: usize) {
    if !pointer.is_null() {
        drop(Box::from_raw(std::ptr::slice_from_raw_parts_mut(
            pointer, count,
        )));
    }
}

/// A spread build's joined layers (`floats` floats at `triangles`), finished
/// as `sdf_build_shapes` finishes its own: refused above its output limit,
/// sharpened when `sharpen` is nonzero, reading what the parts found ahead
/// (`known_count` words at `known`, their `sdf_known_take` words one after
/// another; none when null) instead of working it out again. The same
/// bytes either way. Takes the assemblies set for it.
///
/// # Safety
/// As for `sdf_build_shapes`; `triangles` must point to `floats` floats and
/// `known`, when not null, to `known_count` words.
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn sdf_finish_shapes(
    input: *const f32,
    object_count: usize,
    contours: *const f32,
    contour_count: usize,
    bounds: *const f32,
    step: f32,
    triangles: *const f32,
    floats: usize,
    sharpen: u32,
    known: *const u32,
    known_count: usize,
) -> *mut f32 {
    let assemblies = take_assemblies();
    RESULT_COUNT.store(0, Ordering::Relaxed);
    RESULT_STATUS.store(1, Ordering::Relaxed);
    let Some(objects) = read_shapes(input, object_count, contours, contour_count) else {
        return std::ptr::null_mut();
    };
    if bounds.is_null()
        || floats > MAX_FLOATS
        || !floats.is_multiple_of(21)
        || floats > 0 && triangles.is_null()
    {
        return std::ptr::null_mut();
    }
    // Tables that do not parse are not read: the same bytes, just slower.
    let known = if known.is_null() || known_count == 0 {
        None
    } else {
        crate::sharp::Known::read(std::slice::from_raw_parts(known, known_count))
    }
    .unwrap_or_default();
    let bounds: [f32; 6] = std::slice::from_raw_parts(bounds, 6).try_into().unwrap();
    let Some(build) = Build::new(&objects, bounds, step, &assemblies) else {
        return std::ptr::null_mut();
    };
    let input: &[f32] = if floats > 0 {
        std::slice::from_raw_parts(triangles, floats)
    } else {
        &[]
    };
    // Sharpened straight from the input, without copying it first.
    if sharpen != 0 && !input.is_empty() {
        if let Some(sharpened) = build.sharpened(input, &known) {
            return finish(Some(sharpened));
        }
    }
    let mut output = Vec::new();
    if output.try_reserve_exact(floats).is_err() {
        return std::ptr::null_mut();
    }
    output.extend_from_slice(input);
    finish(Some(output))
}

/// Mesh a CPU-evaluated scalar field. Values are x-fastest vertex samples, not
/// cell samples; bounds are min XYZ followed by max XYZ. Output uses the same
/// position XYZ / normal XYZ / owner format as sdf_build (owner is always 0).
/// The original input stays untouched, so NanoVDB remains the editable source.
///
/// # Safety
/// `bounds` must point to six floats. `values` must point to nx*ny*nz floats;
/// the checked dimensions must describe the allocated input buffer exactly.
#[no_mangle]
pub unsafe extern "C" fn sdf_mesh_samples(
    values: *const f32,
    nx: usize,
    ny: usize,
    nz: usize,
    bounds: *const f32,
) -> *mut f32 {
    RESULT_COUNT.store(0, Ordering::Relaxed);
    RESULT_STATUS.store(1, Ordering::Relaxed);
    if values.is_null() || bounds.is_null() {
        return std::ptr::null_mut();
    }
    let bounds: [f32; 6] = std::slice::from_raw_parts(bounds, 6).try_into().unwrap();
    let dims = [nx, ny, nz];
    let Some(count) = sampled_count(dims, bounds) else {
        return std::ptr::null_mut();
    };
    let values = std::slice::from_raw_parts(values, count);
    let Some(output) = mesh_samples(values, dims, bounds) else {
        return std::ptr::null_mut();
    };
    RESULT_STATUS.store(0, Ordering::Relaxed);
    if output.is_empty() {
        return std::ptr::null_mut();
    }
    RESULT_COUNT.store(output.len(), Ordering::Relaxed);
    Box::into_raw(output.into_boxed_slice()) as *mut f32
}

/// Meshes samples on a world lattice; `frame` holds origin x/y/z (integral),
/// offset x/y/z and step. Output positions are world coordinates.
///
/// # Safety
/// `values` must hold nx * ny * nz floats and `frame` thirteen doubles:
/// lattice origin, offset and step, then the owned cell ranges (x0, y0, z0, x1, y1, z1).
#[no_mangle]
pub unsafe extern "C" fn sdf_mesh_lattice(
    values: *const f32,
    nx: usize,
    ny: usize,
    nz: usize,
    frame: *const f64,
) -> *mut f32 {
    RESULT_COUNT.store(0, Ordering::Relaxed);
    RESULT_STATUS.store(1, Ordering::Relaxed);
    if values.is_null() || frame.is_null() {
        return std::ptr::null_mut();
    }
    let frame = std::slice::from_raw_parts(frame, 13);
    if frame[..3]
        .iter()
        .chain(&frame[7..])
        .any(|value| value.fract() != 0. || value.abs() > 1e15)
    {
        return std::ptr::null_mut();
    }
    let lattice = Lattice {
        origin: [frame[0] as i64, frame[1] as i64, frame[2] as i64],
        offset: [frame[3], frame[4], frame[5]],
        step: frame[6],
    };
    let dims = [nx, ny, nz];
    if frame[7..].iter().any(|value| *value < 0. || *value > 1e9) {
        return std::ptr::null_mut();
    }
    let own = [0, 1, 2].map(|axis| [frame[7 + axis] as usize, frame[10 + axis] as usize]);
    let Some(count) = dims.iter().try_fold(1usize, |n, axis| n.checked_mul(*axis)) else {
        return std::ptr::null_mut();
    };
    if count > MAX_SAMPLED_FLOATS {
        return std::ptr::null_mut();
    }
    let values = std::slice::from_raw_parts(values, count);
    let Some(output) = mesh_lattice(values, dims, lattice, own) else {
        return std::ptr::null_mut();
    };
    RESULT_STATUS.store(0, Ordering::Relaxed);
    if output.is_empty() {
        return std::ptr::null_mut();
    }
    RESULT_COUNT.store(output.len(), Ordering::Relaxed);
    Box::into_raw(output.into_boxed_slice()) as *mut f32
}

#[no_mangle]
pub extern "C" fn sdf_result_count() -> usize {
    RESULT_COUNT.load(Ordering::Relaxed)
}

/// Zero means a successful result (including an empty surface); one indicates
/// invalid input or a sampling/output budget failure in the last meshing call.
#[no_mangle]
pub extern "C" fn sdf_result_status() -> usize {
    RESULT_STATUS.load(Ordering::Relaxed)
}

/// # Safety
/// Pass a live meshing result and its exact sdf_result_count, exactly once.
#[no_mangle]
pub unsafe extern "C" fn sdf_result_free(pointer: *mut f32, count: usize) {
    sdf_free(pointer, count);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    // Meshing disjoint cell ranges reproduces the whole grid's triangles bit for bit.
    #[test]
    fn owned_cell_ranges_partition_the_whole_mesh() {
        let lattice = Lattice {
            origin: [-10, -9, -11],
            offset: [0.173, 0.319, 0.437],
            step: 0.07,
        };
        let dims = [21, 19, 23];
        let mut values = Vec::new();
        for z in 0..dims[2] {
            for y in 0..dims[1] {
                for x in 0..dims[0] {
                    let p = lattice.point([x, y, z]);
                    values.push((p[0] * p[0] + 1.3 * p[1] * p[1] + p[2] * p[2]).sqrt() - 0.55);
                }
            }
        }
        let bits = |data: &[f32]| {
            let mut set: Vec<Vec<u32>> = data
                .chunks(21)
                .map(|t| t.iter().map(|v| v.to_bits()).collect())
                .collect();
            set.sort();
            set
        };
        let whole = mesh_lattice(&values, dims, lattice, dims.map(|n| [0, n - 1])).unwrap();
        let mut parts = Vec::new();
        for (z0, z1) in [(0, 9), (9, 22)] {
            for (y0, y1) in [(0, 7), (7, 18)] {
                for (x0, x1) in [(0, 13), (13, 20)] {
                    parts.extend(
                        mesh_lattice(&values, dims, lattice, [[x0, x1], [y0, y1], [z0, z1]])
                            .unwrap(),
                    );
                }
            }
        }
        assert!(!whole.is_empty());
        assert_eq!(bits(&parts), bits(&whole));
    }

    // Two grids on one lattice that share samples mesh their shared interior
    // identically: vertex positions and normals match bit for bit.
    #[test]
    fn overlapping_lattice_grids_share_identical_triangles() {
        let step = 0.07;
        let offset = [0.173, 0.319, 0.437];
        let sphere = |p: Point| (p[0] * p[0] + p[1] * p[1] + p[2] * p[2]).sqrt() - 0.6;
        let grid = |origin: [i64; 3], dims: [usize; 3]| {
            let lattice = Lattice {
                origin,
                offset,
                step,
            };
            let mut values = Vec::new();
            for z in 0..dims[2] {
                for y in 0..dims[1] {
                    for x in 0..dims[0] {
                        values.push(sphere(lattice.point([x, y, z])));
                    }
                }
            }
            mesh_lattice(&values, dims, lattice, dims.map(|n| [0, n - 1])).unwrap()
        };
        let a = grid([-12, -12, -12], [24, 24, 24]);
        let b = grid([-6, -13, -11], [22, 25, 23]);
        // The shared region, two cells inside both grids.
        let low = ((-6. + 2.) + offset[0]) * step;
        let high = ((11. - 2.) + offset[0]) * step;
        let inside = |triangle: &[f32]| {
            (0..3).all(|v| {
                let x = triangle[v * 7] as f64;
                x > low && x < high
            })
        };
        let keys = |data: &[f32]| {
            let mut set: Vec<Vec<u32>> = data
                .chunks(21)
                .filter(|t| inside(t))
                .map(|t| t.iter().map(|v| v.to_bits()).collect())
                .collect();
            set.sort();
            set
        };
        let (ka, kb) = (keys(&a), keys(&b));
        assert!(ka.len() > 100);
        assert_eq!(ka, kb);
    }

    // Timing breakdown of a settled mesh (run with --ignored --nocapture).
    #[test]
    #[ignore]
    fn profile_settled_meshing() {
        let cylinder = primitive(2);
        let tilted = placed(
            primitive(1),
            [[0.9, 0.3, -0.3], [-0.2, 0.9, 0.4], [0.37, -0.3, 0.88]],
            [0.; 3],
        );
        for (name, objects) in [("cylinder", vec![cylinder]), ("tilted cube", vec![tilted])] {
            for step in [0.045f32, 0.035, 0.028] {
                let bounds = [-1.3, -1.3, -1.3, 1.3, 1.3, 1.3];
                let time = |sharp: bool| {
                    let mut best = f64::INFINITY;
                    for _ in 0..5 {
                        let start = std::time::Instant::now();
                        let out = mesh_with(&objects, bounds, step, sharp, &[]).unwrap();
                        best = best.min(start.elapsed().as_secs_f64() * 1e3);
                        std::hint::black_box(out);
                    }
                    best
                };
                let (plain, sharp) = (time(false), time(true));
                println!("{name} step {step}: plain {plain:.1} ms, with sharpening {sharp:.1} ms ({:.0}% in sharpening)", 100. * (sharp - plain) / sharp);
            }
        }
    }

    fn primitive(kind: u32) -> Primitive<'static> {
        Primitive {
            kind: kind % 3,
            operation: kind / 3,
            blend: 0.,
            scale: 1.,
            inverse: [
                1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1.,
            ],
            parameters: {
                let mut p = default_parameters(kind % 3);
                if kind % 3 == 1 {
                    p[2] = p[1];
                }
                p
            },
            contour: &[],
            scope: 0,
        }
    }
    fn close(a: f32, b: f32) {
        assert!((a - b).abs() < 1e-5, "{a} != {b}");
    }

    fn point_triangle(p: Point, a: Point, b: Point, c: Point) -> f32 {
        // Ericson's closest point on a triangle.
        let (ab, ac, ap) = (sub(b, a), sub(c, a), sub(p, a));
        let (d1, d2) = (dot(ab, ap), dot(ac, ap));
        let at = |q: Point| dot(sub(p, q), sub(p, q)).sqrt();
        let lerp = |x: Point, y: Point, t: f32| [0, 1, 2].map(|i| x[i] + (y[i] - x[i]) * t);
        if d1 <= 0. && d2 <= 0. {
            return at(a);
        }
        let bp = sub(p, b);
        let (d3, d4) = (dot(ab, bp), dot(ac, bp));
        if d3 >= 0. && d4 <= d3 {
            return at(b);
        }
        let vc = d1 * d4 - d3 * d2;
        if vc <= 0. && d1 >= 0. && d3 <= 0. {
            return at(lerp(a, b, d1 / (d1 - d3)));
        }
        let cp = sub(p, c);
        let (d5, d6) = (dot(ab, cp), dot(ac, cp));
        if d6 >= 0. && d5 <= d6 {
            return at(c);
        }
        let vb = d5 * d2 - d1 * d6;
        if vb <= 0. && d2 >= 0. && d6 <= 0. {
            return at(lerp(a, c, d2 / (d2 - d6)));
        }
        let va = d3 * d6 - d5 * d4;
        if va <= 0. && d4 - d3 >= 0. && d5 - d6 >= 0. {
            return at(lerp(b, c, (d4 - d3) / ((d4 - d3) + (d5 - d6))));
        }
        let denom = 1. / (va + vb + vc);
        at([0, 1, 2].map(|i| a[i] + ab[i] * vb * denom + ac[i] * vc * denom))
    }

    fn to_mesh(data: &[f32], p: Point) -> f32 {
        data.as_chunks::<21>()
            .0
            .iter()
            .map(|t| {
                point_triangle(
                    p,
                    [t[0], t[1], t[2]],
                    [t[7], t[8], t[9]],
                    [t[14], t[15], t[16]],
                )
            })
            .fold(f32::INFINITY, f32::min)
    }

    /// Place `p` at world = r * local + t, for a rotation `r`: its inverse is
    /// r's transpose (column-major: row i, column j at j * 4 + i).
    fn placed(mut p: Primitive, r: [[f32; 3]; 3], t: [f32; 3]) -> Primitive {
        for (j, row) in r.iter().enumerate() {
            for (i, &value) in row.iter().enumerate() {
                p.inverse[j * 4 + i] = value;
            }
        }
        for (i, slot) in p.inverse[12..15].iter_mut().enumerate() {
            *slot = -r.iter().zip(t).map(|(row, tk)| row[i] * tk).sum::<f32>();
        }
        p
    }

    #[test]
    #[ignore = "writes meshes for viewing: SHARP_DUMP=dir cargo test -- --ignored dump"]
    fn dump_sharpening_examples() {
        let dir = std::env::var("SHARP_DUMP").unwrap();
        let bytes = |d: &[f32]| d.iter().flat_map(|v| v.to_le_bytes()).collect::<Vec<u8>>();
        let mut cylinder = primitive(2);
        cylinder.parameters[4] = 0.75;
        cylinder.parameters[5] = 0.75;
        let mut left = translated(primitive(0), -0.55, 1.);
        left.blend = 0.;
        let right = translated(primitive(0), 0.6, 0.95);
        // A hard cut: a large box, turned and lifted, removes the top.
        let (c, sn) = (0.35f32.cos(), 0.35f32.sin());
        let mut cut = primitive(3 * 3 + 1);
        cut.parameters[1] = 6.;
        cut.parameters[2] = 2.;
        cut.parameters[3] = 6.;
        let cut = placed(
            cut,
            [[c, -sn, 0.], [sn, c, 0.], [0., 0., 1.]],
            [0., 1.25, 0.],
        );
        let scenes: [(&str, Vec<Primitive>, [f32; 6], f32); 2] = [
            (
                "cylinder",
                vec![cylinder],
                [-0.9, -1.1, -0.9, 0.9, 1.1, 0.9],
                0.04,
            ),
            (
                "spheres",
                vec![left, right, cut],
                [-1.7, -1.2, -1.2, 1.7, 1.2, 1.2],
                0.04,
            ),
        ];
        for (name, objects, bounds, step) in scenes {
            let best = |sharp: bool| {
                (0..5)
                    .map(|_| {
                        let clock = std::time::Instant::now();
                        let _ = mesh_with(&objects, bounds, step, sharp, &[]).unwrap();
                        clock.elapsed()
                    })
                    .min()
                    .unwrap()
            };
            eprintln!(
                "{name}: plain {:?}, sharpened {:?}",
                best(false),
                best(true)
            );
            let plain = mesh_with(&objects, bounds, step, false, &[]).unwrap();
            let sharp = mesh(&objects, bounds, step, &[]).unwrap();
            verify_closed(&sharp);
            std::fs::write(format!("{dir}/{name}-plain.bin"), bytes(&plain)).unwrap();
            std::fs::write(format!("{dir}/{name}-sharp.bin"), bytes(&sharp)).unwrap();
        }
    }

    #[test]
    fn smooth_blends_are_not_sharpened() {
        let torus = |x: f32| {
            let mut t = translated(primitive(0), x, 1.);
            t.kind = 4;
            t.parameters = default_parameters(4);
            t.blend = 0.25;
            t
        };
        let objects = [torus(0.), torus(0.8)];
        let bounds = [-1.1, -0.4, -1.1, 1.9, 0.4, 1.1];
        let step = 0.03;
        let plain = mesh_with(&objects, bounds, step, false, &[]).unwrap();
        let sharp = mesh(&objects, bounds, step, &[]).unwrap();
        assert_eq!(
            plain, sharp,
            "a smooth union of tori has no crease to sharpen"
        );
    }

    #[test]
    #[ignore = "edge accuracy report: cargo test --release -- --ignored edge_report --nocapture"]
    fn edge_report() {
        let rotation = |a: f32, b: f32| {
            let (ca, sa, cb, sb) = (a.cos(), a.sin(), b.cos(), b.sin());
            [
                [ca, 0., sa],
                [sb * sa, cb, -sb * ca],
                [-cb * sa, sb, cb * ca],
            ]
        };
        let apply = |r: [[f32; 3]; 3], l: Point| -> Point {
            [0, 1, 2].map(|i| r[i][0] * l[0] + r[i][1] * l[1] + r[i][2] * l[2])
        };
        let mut cylinder = primitive(2);
        cylinder.parameters[4] = 0.75;
        cylinder.parameters[5] = 0.75;
        let mut cube = primitive(1);
        cube.parameters[1] = 1.;
        cube.parameters[2] = 1.;
        cube.parameters[3] = 1.;
        let rim = |n: usize| -> Vec<Point> {
            (0..n)
                .flat_map(|k| {
                    let t = k as f32 / n as f32 * std::f32::consts::TAU;
                    [
                        [0.75 * t.cos(), 1., 0.75 * t.sin()],
                        [0.75 * t.cos(), -1., 0.75 * t.sin()],
                    ]
                })
                .collect()
        };
        let edges = || -> Vec<Point> {
            let mut points = Vec::new();
            for axis in 0..3 {
                for (u, v) in [(-0.5, -0.5), (-0.5, 0.5), (0.5, -0.5), (0.5, 0.5)] {
                    for k in 0..=40 {
                        let mut l = [0.; 3];
                        l[axis] = -0.5 + k as f32 / 40.;
                        l[(axis + 1) % 3] = u;
                        l[(axis + 2) % 3] = v;
                        points.push(l);
                    }
                }
            }
            points
        };
        for (name, shape, local, bounds) in [
            ("cylinder", cylinder, rim(400), 1.3f32),
            ("cube", cube, edges(), 1.1),
        ] {
            for (a, b) in [(0., 0.), (0.5, 0.3), (0.2, 0.9)] {
                let r = rotation(a, b);
                let objects = [placed(shape, r, [0.013, -0.007, 0.004])];
                let points: Vec<Point> = local
                    .iter()
                    .map(|&l| add_point(apply(r, l), [0.013, -0.007, 0.004]))
                    .collect();
                for step in [0.03f32, 0.05, 0.08] {
                    let box_ = [-bounds, -bounds, -bounds, bounds, bounds, bounds];
                    let data = mesh(&objects, box_, step, &[]).unwrap();
                    verify_closed(&data);
                    let mut d: Vec<f32> =
                        points.iter().map(|&p| to_mesh(&data, p) / step).collect();
                    d.sort_by(f32::total_cmp);
                    let mean = d.iter().sum::<f32>() / d.len() as f32;
                    let nicks = d.iter().filter(|&&x| x > 0.1).count();
                    eprintln!(
                        "{name:9} tilt ({a},{b}) step {step}: mean {mean:.4} p99 {:.3} max {:.3} cells; {nicks} of {} points over 0.1",
                        d[d.len() * 99 / 100],
                        d[d.len() - 1],
                        d.len()
                    );
                }
            }
        }
    }

    fn add_point(a: Point, b: Point) -> Point {
        [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
    }

    #[test]
    fn sharpening_puts_cube_edges_and_corners_on_the_mesh() {
        // A unit cube turned off the grid axes, so its edges cross cells obliquely.
        let (a, b) = (0.5f32, 0.3f32);
        let (ca, sa, cb, sb) = (a.cos(), a.sin(), b.cos(), b.sin());
        // Rotation R = Rx(b) * Ry(a); world = R * local, so inverse = R^T.
        let r = [
            [ca, 0., sa],
            [sb * sa, cb, -sb * ca],
            [-cb * sa, sb, cb * ca],
        ];
        let mut cube = primitive(1);
        cube.parameters[1] = 1.;
        cube.parameters[2] = 1.;
        cube.parameters[3] = 1.;
        cube.parameters[8] = 0.;
        let objects = [placed(cube, r, [0.; 3])];
        let bounds = [-1.1, -1.1, -1.1, 1.1, 1.1, 1.1];
        let step = 0.07;
        let world = |l: Point| [0, 1, 2].map(|i| r[i][0] * l[0] + r[i][1] * l[1] + r[i][2] * l[2]);
        // Points along all twelve edges, corners included.
        let mut points = Vec::new();
        for axis in 0..3 {
            for (u, v) in [(-0.5, -0.5), (-0.5, 0.5), (0.5, -0.5), (0.5, 0.5)] {
                for k in 0..=20 {
                    let mut l = [0.; 3];
                    l[axis] = -0.5 + k as f32 / 20.;
                    l[(axis + 1) % 3] = u;
                    l[(axis + 2) % 3] = v;
                    points.push(world(l));
                }
            }
        }
        let worst = |data: &[f32]| {
            let d: Vec<f32> = points.iter().map(|&p| to_mesh(data, p)).collect();
            let mean = d.iter().sum::<f32>() / d.len() as f32;
            (mean / step, d.iter().copied().fold(0., f32::max) / step)
        };
        let plain = mesh_with(&objects, bounds, step, false, &[]).unwrap();
        let sharp = mesh(&objects, bounds, step, &[]).unwrap();
        verify_closed(&sharp);
        let (before, after) = (worst(&plain), worst(&sharp));
        eprintln!("cube edges, cells: mean/max before {before:?}, after {after:?}");
        // Mean error falls about tenfold; a crease that passes just beside
        // a cell's corner can still leave a notch (see sharp.rs `into_box`).
        assert!(after.0 < before.0 * 0.15, "{before:?} -> {after:?}");
        assert!(after.1 < 0.5, "{after:?}");
    }

    #[test]
    fn sdf_signs_and_distances_match_sphere_box_and_capped_cone() {
        let sphere = primitive(0);
        close(sphere.distance([0., 0., 0.]), -1.);
        close(sphere.distance([1., 0., 0.]), 0.);
        close(sphere.distance([0., 2., 0.]), 1.);
        let cube = primitive(1);
        let h = 1. / 3.0_f32.sqrt();
        close(cube.distance([0., 0., 0.]), -h);
        close(cube.distance([h, 0., 0.]), 0.);
        close(cube.distance([h + 1., h + 1., 0.]), 2.0_f32.sqrt());
        let cone = primitive(2);
        close(cone.distance([0., 1., 0.]), 0.);
        close(cone.distance([0., -1., 0.]), 0.);
        close(cone.distance([0., -2., 0.]), 1.);
        close(cone.distance([0.375, 0., 0.]), 0.);
        assert!(cone.distance([0., 0., 0.]) < 0.);
        assert!(cone.distance([1., 0., 0.]) > 0.);
        assert!(cone.distance([0., 1.1, 0.]) > 0.);
    }

    fn parameterized(kind: u32) -> Primitive<'static> {
        let mut p = primitive(0);
        p.kind = kind;
        p.parameters = default_parameters(kind);
        if kind == 1 {
            p.parameters[2] = p.parameters[1];
        }
        p
    }

    #[test]
    fn adjustable_dimensions_bevels_and_sweeps_have_expected_distances() {
        let mut sphere = parameterized(0);
        sphere.parameters[0] = 2.;
        close(sphere.distance([0., 0., 0.]), -2.);
        close(sphere.distance([2., 0., 0.]), 0.);
        let mut cube = parameterized(1);
        cube.parameters[1] = 4.;
        cube.parameters[2] = 2.;
        cube.parameters[3] = 6.;
        cube.parameters[8] = 0.2;
        close(cube.distance([2., 0., 0.]), 0.);
        close(cube.distance([0., 1., 0.]), 0.);
        close(cube.distance([2., 1., 0.]), 0.2 * (2.0_f32.sqrt() - 1.));

        let mut cylinder = parameterized(3);
        cylinder.parameters[2] = 4.;
        cylinder.parameters[4] = 1.;
        cylinder.parameters[5] = 0.5;
        close(cylinder.distance([0.75, 0., 0.]), 0.);
        assert!(cylinder.distance([0., 0., 0.]) < 0.);
        close(cylinder.distance([1., -2., 0.]), 0.);
        cylinder.parameters[9] = std::f32::consts::PI;
        assert!(cylinder.distance([0.5, 0., 0.]) < 0.);
        assert!(cylinder.distance([-0.5, 0., 0.]) > 0.);
        close(cylinder.distance([0., 0., 0.5]), 0.);
        cylinder.parameters[9] = std::f32::consts::PI * 1.5;
        assert!(cylinder.distance([0., 0., 0.5]) < 0.);
        assert!(cylinder.distance([-0.5, 0., 0.]) > 0.);
        cylinder.parameters[9] = std::f32::consts::TAU;
        cylinder.parameters[8] = 0.2;
        close(cylinder.distance([0., 2., 0.]), 0.);
        assert!(cylinder.distance([0.9, -2., 0.]) > 0.);

        let mut torus = parameterized(4);
        torus.parameters[6] = 2.;
        torus.parameters[7] = 0.5;
        close(torus.distance([2., 0., 0.]), -0.5);
        close(torus.distance([0., 0., 0.]), 1.5);
        close(torus.distance([2., 0.5, 0.]), 0.);
        torus.parameters[9] = std::f32::consts::PI;
        close(torus.distance([0., 0., 2.]), -0.5);
        close(torus.distance([-2., 0., 0.]), 8.0_f32.sqrt() - 0.5);
    }

    #[test]
    fn polygon_extrusion_preserves_concavity_and_rounds_only_its_edges() {
        let contour = [
            [-1., -1.],
            [1., -1.],
            [1., 0.],
            [0., 0.],
            [0., 1.],
            [-1., 1.],
        ];
        let mut polygon = parameterized(5);
        polygon.contour = &contour;
        close(polygon.distance([-0.5, 0., -0.5]), -0.5);
        assert!(polygon.distance([0.5, 0., 0.5]) > 0.);
        close(polygon.distance([-0.5, 1., -0.5]), 0.);
        close(polygon.distance([-0.5, 2., -0.5]), 1.);
        polygon.parameters[8] = 0.2;
        close(polygon.distance([-1., 0., -0.5]), 0.);
        assert!(polygon.distance([-1., 1., -0.5]) > 0.);
        let data = verify(&[polygon], [-1.3, -1.3, -1.3, 1.3, 1.3, 1.3], 0.13);
        assert!(!data.is_empty());
    }

    #[test]
    fn parameterized_shapes_mesh_to_closed_outward_surfaces() {
        for kind in 0..5 {
            let mut shape = parameterized(kind);
            if kind != 0 && kind != 4 {
                shape.parameters[8] = 0.1;
            }
            if kind >= 2 {
                shape.parameters[9] = 4.2;
            }
            let output = verify(&[shape], [-1.3, -1.3, -1.3, 1.3, 1.3, 1.3], 0.13);
            assert!(!output.is_empty());
        }
    }

    #[test]
    fn sdf_smooth_union_blends_locally_and_zero_is_exact_hard_union() {
        for a in [-2., 0., 1., 4.] {
            for b in [-1., 0., 2., 7.] {
                close(smooth_min(a, b, 0.).0, a.min(b));
                close(smooth_min(a, b, 0.5).0, smooth_min(b, a, 0.5).0);
            }
        }
        close(smooth_min(0., 0., 0.4).0, -0.1);
        close(smooth_min(0., 1., 0.4).0, 0.);
        let mut a = primitive(0);
        a.inverse[12] = 1.05;
        let mut b = primitive(0);
        b.inverse[12] = -1.05;
        assert!(
            field(&[a, b], [0., 0., 0.]).0 > 0.,
            "a small gap starts open"
        );
        b.blend = 0.4;
        assert!(field(&[a, b], [0., 0., 0.]).0 < 0., "blend bridges the gap");
        close(field(&[a, b], [-2.05, 0., 0.]).0, 0.);
        assert_eq!(field(&[a, b], [-1., 0., 0.]).1, 0);
        assert_eq!(field(&[a, b], [1., 0., 0.]).1, 1);
    }

    fn translated(mut p: Primitive, x: f32, scale: f32) -> Primitive {
        p.inverse[0] = 1. / scale;
        p.inverse[5] = 1. / scale;
        p.inverse[10] = 1. / scale;
        p.inverse[12] = -x / scale;
        p.scale = scale;
        p
    }

    #[test]
    fn sdf_subtraction_and_intersection_have_correct_signs_and_stable_operation_order() {
        let a = primitive(0);
        let cut = translated(primitive(3), 0.65, 0.5);
        assert!(
            field(&[a, cut], [0.65, 0., 0.]).0 > 0.,
            "cutter removes its interior"
        );
        assert!(
            field(&[a, cut], [-0.9, 0., 0.]).0 < 0.,
            "uncovered source stays solid"
        );
        close(field(&[a, cut], [0.15, 0., 0.]).0, 0.);
        assert_eq!(
            field(&[a, cut], [0.15, 0., 0.]).1,
            0,
            "cavity keeps its positive target's ownership"
        );
        let normal = unit(gradient(
            &|point| field(&[a, cut], point),
            [0.15, 0., 0.],
            0.0001,
        ))
        .unwrap();
        assert!(
            normal[0] > 0.99,
            "cavity normals point into the removed volume"
        );

        let clip = translated(primitive(6), 0.6, 1.);
        assert!(field(&[a, clip], [-0.8, 0., 0.]).0 > 0.);
        assert!(field(&[a, clip], [0.8, 0., 0.]).0 < 0.);
        close(field(&[a, clip], [-0.4, 0., 0.]).0, 0.);
        let b = translated(primitive(0), -0.8, 0.8);
        for point in [[0., 0., 0.], [-1., 0., 0.], [0.4, 0.2, 0.], [2., 0., 0.]] {
            close(
                field(&[a, b, cut, clip], point).0,
                field(&[clip, cut, a, b], point).0,
            );
        }
        close(smooth_max(0., 0., 0.4).0, 0.1);
        close(smooth_max(-0.5, 0.2, 0.).0, 0.2);
    }

    thread_local! {
        /// Plans keep every shape (tests compare against full evaluation).
        pub(super) static EVALUATE_ALL: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    }

    struct Rng(u64);
    impl Rng {
        fn next(&mut self) -> f32 {
            self.0 = self
                .0
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            (self.0 >> 40) as f32 / (1u64 << 24) as f32
        }
        fn range(&mut self, low: f32, high: f32) -> f32 {
            low + (high - low) * self.next()
        }
    }

    /// A shape at a random place, turn and size; `operation` as in the records.
    fn random_shape(rng: &mut Rng, operation: u32) -> Primitive<'static> {
        let mut p = primitive(rng.range(0., 3.) as u32 % 3);
        p.operation = operation;
        p.blend = if rng.next() < 0.3 {
            0.
        } else {
            rng.range(0.02, 0.4)
        };
        let (a, b) = (rng.range(0., 6.3), rng.range(0., 6.3));
        let r = [
            [a.cos() * b.cos(), -a.sin(), a.cos() * b.sin()],
            [a.sin() * b.cos(), a.cos(), a.sin() * b.sin()],
            [-b.sin(), 0., b.cos()],
        ];
        let size = rng.range(0.25, 1.1);
        let t = [
            rng.range(-1.6, 1.6),
            rng.range(-1.6, 1.6),
            rng.range(-1.6, 1.6),
        ];
        let mut p = placed(p, r, t);
        for i in [0, 1, 2, 4, 5, 6, 8, 9, 10, 12, 13, 14] {
            p.inverse[i] /= size;
        }
        p.scale = size;
        p
    }

    fn rates(objects: &[Primitive]) -> Vec<f64> {
        objects
            .iter()
            .map(|o| {
                let stretch = [0, 1, 2, 4, 5, 6, 8, 9, 10]
                    .iter()
                    .map(|&i| o.inverse[i] as f64 * o.inverse[i] as f64)
                    .sum::<f64>()
                    .sqrt();
                o.scale as f64 * stretch
            })
            .collect()
    }

    /// Planned evaluation equals full evaluation, bit for bit, at points all
    /// over each planned region, for plans and for plans made within them
    /// (as a cell's within its block's); returns how many shapes plans left
    /// out, and how many more the plans within them did.
    fn check_plans(
        objects: &[Primitive],
        tree: Option<&crate::scope::Tree>,
        rng: &mut Rng,
    ) -> (usize, usize) {
        let rates = rates(objects);
        let (mut skipped, mut narrowed) = (0, 0);
        let ball = |rng: &mut Rng, c: Point, radius: f32| {
            let d = [rng.range(-1., 1.), rng.range(-1., 1.), rng.range(-1., 1.)];
            let length = dot(d, d).sqrt().max(1e-6);
            let r = radius * rng.next().cbrt();
            [0, 1, 2].map(|a| c[a] + d[a] / length * r)
        };
        for _ in 0..40 {
            let c = [
                rng.range(-2.2, 2.2),
                rng.range(-2.2, 2.2),
                rng.range(-2.2, 2.2),
            ];
            let radius = rng.range(0.02, 0.7);
            let centers: Vec<f32> = objects.iter().map(|o| o.distance(c)).collect();
            let mut plan = vec![0u64; objects.len().div_ceil(64)];
            plan_block(
                objects,
                tree,
                &centers,
                &rates,
                radius as f64,
                &mut plan,
                None,
            );
            skipped += (0..objects.len())
                .filter(|&i| !evaluated(Some(&plan), i))
                .count();
            let folds = folds(objects);
            let mut sparse = vec![0u64; plan.len()];
            plan_by_fold(&folds, &plan, &mut sparse);
            for _ in 0..30 {
                // A point in the ball of the plan's radius around its centre.
                let p = ball(rng, c, radius);
                let full = evaluate_field(objects, tree, None, &|i| objects[i].distance(p));
                let planned =
                    evaluate_field(objects, tree, Some(&plan), &|i| objects[i].distance(p));
                assert_eq!(full.0.to_bits(), planned.0.to_bits(), "value at {p:?}");
                assert_eq!(full.1, planned.1, "owner at {p:?}");
                if tree.is_none() {
                    // The folds worked out once give the same bits.
                    for active in [None, Some(&plan[..])] {
                        let folded = folded_field(&folds, active, &|i| objects[i].distance(p));
                        assert_eq!(
                            folded.0.to_bits(),
                            full.0.to_bits(),
                            "folded value at {p:?}"
                        );
                        assert_eq!(folded.1, full.1, "folded owner at {p:?}");
                    }
                    // And kept by fold, as cells keep theirs.
                    let sparse = folded_field_sparse(&folds, &sparse, &|i| objects[i].distance(p));
                    assert_eq!(
                        sparse.0.to_bits(),
                        full.0.to_bits(),
                        "sparse folded value at {p:?}"
                    );
                    assert_eq!(sparse.1, full.1, "sparse folded owner at {p:?}");
                }
            }
            // A smaller ball inside, planned within the plan. The shapes it
            // left out must not be read: a distance far below every other
            // would clear shapes wrongly if they were.
            let inner_radius = radius * rng.range(0.05, 0.5);
            let inner_center = ball(rng, c, radius - inner_radius);
            let inner_centers: Vec<f32> = objects
                .iter()
                .enumerate()
                .map(|(i, o)| {
                    if evaluated(Some(&plan), i) {
                        o.distance(inner_center)
                    } else {
                        -1e6
                    }
                })
                .collect();
            let mut inner = vec![0u64; objects.len().div_ceil(64)];
            plan_block(
                objects,
                tree,
                &inner_centers,
                &rates,
                inner_radius as f64,
                &mut inner,
                Some(&plan),
            );
            for i in 0..objects.len() {
                assert!(evaluated(Some(&plan), i) || !evaluated(Some(&inner), i));
                if evaluated(Some(&plan), i) && !evaluated(Some(&inner), i) {
                    narrowed += 1;
                }
            }
            for _ in 0..30 {
                let p = ball(rng, inner_center, inner_radius);
                let full = evaluate_field(objects, tree, None, &|i| objects[i].distance(p));
                let planned =
                    evaluate_field(objects, tree, Some(&inner), &|i| objects[i].distance(p));
                assert_eq!(
                    full.0.to_bits(),
                    planned.0.to_bits(),
                    "value at {p:?} within"
                );
                assert_eq!(full.1, planned.1, "owner at {p:?} within");
            }
        }
        (skipped, narrowed)
    }

    #[test]
    fn block_plans_leave_out_only_shapes_that_change_nothing() {
        let mut rng = Rng(7);
        let (mut skipped, mut narrowed, mut scenes) = (0, 0, 0);
        // Flat scenes: blended solids, subtractions (soft and hard), intersections.
        for _ in 0..60 {
            let count = 2 + (rng.next() * 12.) as usize;
            let objects: Vec<Primitive> = (0..count)
                .map(|i| {
                    let roll = rng.next();
                    let operation = if i == 0 || roll < 0.55 {
                        0
                    } else if roll < 0.8 {
                        1
                    } else if roll < 0.9 {
                        3
                    } else {
                        2
                    };
                    random_shape(&mut rng, operation)
                })
                .collect();
            let (left, more) = check_plans(&objects, None, &mut rng);
            (skipped, narrowed, scenes) = (skipped + left, narrowed + more, scenes + 1);
        }
        // Grouped scenes: a group with its cutter, an assembly with a cutter
        // inside it, and ungrouped solids and cutters around them.
        for _ in 0..40 {
            let mut objects = Vec::new();
            for _ in 0..3 {
                objects.push(scoped(random_shape(&mut rng, 0), 1));
            }
            objects.push(scoped(random_shape(&mut rng, 1), 1));
            for _ in 0..3 {
                objects.push(scoped(random_shape(&mut rng, 0), 2));
            }
            objects.push(scoped(random_shape(&mut rng, 3), 2));
            for _ in 0..3 {
                objects.push(random_shape(&mut rng, 0));
            }
            objects.push(random_shape(&mut rng, 1));
            let operands: Vec<(bool, u32)> = objects
                .iter()
                .map(|o| (o.operation == 0, o.scope))
                .collect();
            let assembly = crate::scope::Assembly {
                bit: 2,
                scope: 0,
                operation: if rng.next() < 0.5 { 1 } else { 3 },
                blend: rng.range(0., 0.3),
            };
            let tree = crate::scope::build(&operands, &[assembly]).unwrap();
            let (left, more) = check_plans(&objects, Some(&tree), &mut rng);
            (skipped, narrowed, scenes) = (skipped + left, narrowed + more, scenes + 1);
        }
        assert_eq!(scenes, 100);
        assert!(
            skipped > 1000,
            "plans leave shapes out often enough to matter ({skipped})"
        );
        assert!(
            narrowed > 1000,
            "plans within plans leave more out often enough to matter ({narrowed})"
        );
    }

    /// The preview program run as the shader runs it (src/sdf-raymarch.ts).
    fn run_preview(program: &[[f32; 4]], objects: &[Primitive], p: Point) -> (f32, usize) {
        run_preview_with(program, objects, &|i| objects[i].distance(p))
    }

    // (`distance`: each shape's own, as `evaluate_field` takes them.)
    fn run_preview_with(
        program: &[[f32; 4]],
        objects: &[Primitive],
        distance: &impl Fn(usize) -> f32,
    ) -> (f32, usize) {
        // (value, owner, blend, empty)
        let mut stack: Vec<(f32, usize, f32, bool)> = Vec::new();
        let fold = |top: &mut (f32, usize, f32, bool), next: (f32, usize, f32)| {
            if top.3 {
                *top = (next.0, next.1, next.2, false);
            } else {
                let blend = top.2.max(next.2);
                let (value, previous_wins) = smooth_min(top.0, next.0, blend);
                *top = (
                    value,
                    if previous_wins { top.1 } else { next.1 },
                    blend,
                    false,
                );
            }
        };
        let cut =
            |top: &mut (f32, usize, f32, bool), other: f32, operation: u32, own: f32, rim: f32| {
                if top.3 {
                    return;
                }
                let k = if operation >= 3 { 0. } else { top.2.max(own) };
                let sign = if operation == 1 || operation == 3 {
                    -1.
                } else {
                    1.
                };
                top.0 = cut_value(top.0, other * sign, k, (rim > 0.).then_some(rim));
            };
        for step in program {
            let i = step[1] as usize;
            match step[0] {
                PREVIEW_OPEN => stack.push((0., 0, 0., true)),
                PREVIEW_OPERAND => {
                    let next = (distance(i), i, objects[i].blend);
                    fold(stack.last_mut().unwrap(), next);
                }
                PREVIEW_CLOSE => {
                    let inner = stack.pop().unwrap();
                    if !inner.3 {
                        fold(stack.last_mut().unwrap(), (inner.0, inner.1, inner.2));
                    }
                }
                PREVIEW_CUT => cut(
                    stack.last_mut().unwrap(),
                    distance(i),
                    step[2] as u32,
                    objects[i].blend,
                    step[3],
                ),
                PREVIEW_SHELL => {
                    let top = stack.last_mut().unwrap();
                    if !top.3 {
                        top.0 = top.0.max(-top.0 - step[3]);
                    }
                }
                PREVIEW_CLOSE_APART => {
                    let inner = stack.pop().unwrap();
                    let top = stack.last_mut().unwrap();
                    if inner.3 {
                    } else if top.3 {
                        *top = (inner.0, inner.1, inner.2, false);
                    } else {
                        let (value, previous_wins) = apart_min(top.0, inner.0);
                        let owner = if previous_wins { top.1 } else { inner.1 };
                        *top = (value, owner, top.2.max(inner.2), false);
                    }
                }
                _ => {
                    let inner = stack.pop().unwrap();
                    if !inner.3 {
                        cut(
                            stack.last_mut().unwrap(),
                            inner.0,
                            step[2] as u32,
                            step[3],
                            step[1],
                        );
                    }
                }
            }
        }
        let top = stack[0];
        if top.3 {
            (1., 0)
        } else {
            (top.0, top.1)
        }
    }

    #[test]
    fn preview_programs_give_the_fields_values_and_owners() {
        let mut rng = Rng(11);
        let mut checked = 0;
        let mut check =
            |objects: &[Primitive], assemblies: &[crate::scope::Assembly], rng: &mut Rng| {
                let program = preview_program(objects, assemblies).unwrap();
                let operands: Vec<(bool, u32)> = objects
                    .iter()
                    .map(|o| (o.operation == 0, o.scope))
                    .collect();
                let tree = crate::scope::build(&operands, assemblies);
                for _ in 0..200 {
                    let p = [
                        rng.range(-2.5, 2.5),
                        rng.range(-2.5, 2.5),
                        rng.range(-2.5, 2.5),
                    ];
                    let field =
                        evaluate_field(objects, tree.as_ref(), None, &|i| objects[i].distance(p));
                    let run = run_preview(&program, objects, p);
                    assert_eq!(field.0.to_bits(), run.0.to_bits(), "value at {p:?}");
                    assert_eq!(field.1, run.1, "owner at {p:?}");
                    checked += 1;
                }
            };
        // Flat scenes: blended solids, soft and hard cuts, intersections.
        for _ in 0..40 {
            let count = 2 + (rng.next() * 10.) as usize;
            let objects: Vec<Primitive> = (0..count)
                .map(|i| {
                    let roll = rng.next();
                    let operation = if i == 0 || roll < 0.55 {
                        0
                    } else if roll < 0.75 {
                        1
                    } else if roll < 0.85 {
                        3
                    } else if roll < 0.93 {
                        2
                    } else {
                        4
                    };
                    random_shape(&mut rng, operation)
                })
                .collect();
            check(&objects, &[], &mut rng);
        }
        // Grouped cutters and assemblies, as in the plan tests.
        for _ in 0..40 {
            let mut objects = Vec::new();
            for _ in 0..3 {
                objects.push(scoped(random_shape(&mut rng, 0), 1));
            }
            objects.push(scoped(random_shape(&mut rng, 1), 1));
            for _ in 0..3 {
                objects.push(scoped(random_shape(&mut rng, 0), 2));
            }
            objects.push(scoped(random_shape(&mut rng, 3), 2));
            for _ in 0..3 {
                objects.push(random_shape(&mut rng, 0));
            }
            objects.push(random_shape(&mut rng, 1));
            let assembly = crate::scope::Assembly {
                bit: 2,
                scope: 0,
                operation: if rng.next() < 0.5 { 1 } else { 3 },
                blend: rng.range(0., 0.3),
            };
            check(&objects, &[assembly], &mut rng);
            check(&objects, &[], &mut rng);
            // The second group as a shell, hollowed before its cutter.
            let shell = crate::scope::Assembly {
                bit: 2,
                scope: 0,
                operation: crate::scope::SHELL,
                blend: rng.range(0.05, 0.4),
            };
            check(&objects, &[shell], &mut rng);
        }
        assert_eq!(checked, 160 * 200);
        // No solid at all: outside everywhere, as the field says.
        let cutter = random_shape(&mut rng, 1);
        assert_eq!(
            run_preview(
                &preview_program(&[cutter], &[]).unwrap(),
                &[cutter],
                [0.; 3]
            ),
            (1., 0)
        );
    }

    #[test]
    fn meshes_are_the_same_with_and_without_block_plans() {
        let mesh_both = |objects: &[Primitive],
                         bounds: [f32; 6],
                         step: f32,
                         assemblies: &[crate::scope::Assembly]| {
            let planned = mesh_with(objects, bounds, step, true, assemblies).unwrap();
            EVALUATE_ALL.with(|all| all.set(true));
            let full = mesh_with(objects, bounds, step, true, assemblies).unwrap();
            EVALUATE_ALL.with(|all| all.set(false));
            assert!(!planned.is_empty());
            assert_eq!(planned.len(), full.len());
            assert!(planned
                .iter()
                .zip(&full)
                .all(|(a, b)| a.to_bits() == b.to_bits()));
        };
        // A slab with a grid of hole cutters.
        let mut slab = primitive(1);
        slab.parameters[1] = 3.;
        slab.parameters[2] = 0.5;
        slab.parameters[3] = 3.;
        let mut objects = vec![slab];
        for i in 0..12 {
            let mut hole = translated(primitive(5), -1.2 + (i % 4) as f32 * 0.8, 0.15);
            hole.inverse[14] = -(-0.8 + (i / 4) as f32 * 0.8) / 0.15;
            hole.blend = 0.;
            objects.push(hole);
        }
        mesh_both(&objects, [-1.7, -0.5, -1.7, 1.7, 0.5, 1.7], 0.04, &[]);
        // Blended spheres in a row, cut softly and hard.
        let mut row: Vec<Primitive> = (0..6)
            .map(|i| translated(primitive(0), -1.5 + i as f32 * 0.6, 0.45))
            .collect();
        row.push(translated(primitive(3), -0.9, 0.3));
        let mut hard = translated(primitive(3), 0.9, 0.3);
        hard.operation = 3;
        row.push(hard);
        mesh_both(&row, [-2.1, -0.6, -0.6, 2.1, 0.6, 0.6], 0.035, &[]);
        // A sphere cut by an assembly of three spheres, two of them blended.
        let solid = primitive(0);
        let mut left = scoped(translated(primitive(0), -0.35, 0.3), 1);
        let mut right = scoped(translated(primitive(0), 0.35, 0.3), 1);
        left.blend = 0.3;
        right.blend = 0.3;
        let mut below = scoped(translated(primitive(0), 0., 0.25), 1);
        below.inverse[13] = 0.8 / 0.25;
        let members = [solid, left, right, below];
        assert!(members.len() >= PLAN_SHAPES, "enough shapes to plan");
        let cut = crate::scope::Assembly {
            bit: 1,
            scope: 0,
            operation: 1,
            blend: 0.05,
        };
        mesh_both(&members, [-1.2, -1.2, -1.2, 1.2, 1.2, 1.2], 0.04, &[cut]);
        // The same shapes, all in a shell with two openings cut in it.
        let mut shelled: Vec<Primitive> = members.iter().map(|&m| scoped(m, 1)).collect();
        shelled.push(scoped(translated(primitive(3), 0.9, 0.35), 1));
        let mut hard = scoped(translated(primitive(3), -0.95, 0.3), 1);
        hard.operation = 3;
        shelled.push(hard);
        let shell = crate::scope::Assembly {
            bit: 1,
            scope: 0,
            operation: crate::scope::SHELL,
            blend: 0.15,
        };
        mesh_both(&shelled, [-1.2, -1.2, -1.2, 1.2, 1.2, 1.2], 0.04, &[shell]);
        // A blended ball sliced in two (each half the ball with a hard box
        // of its own, the two boxes either side of one plane), the halves
        // marked as one Slice's pieces, and two more balls blending into them.
        let mut ball = primitive(0);
        ball.blend = 0.3;
        // (A box four times the size, 2.31 from its middle to a face: its
        // near face at x = 0.03, from either side.)
        let half = 4. / 3.0_f32.sqrt();
        let mut one = translated(primitive(4), 0.03 + half, 4.);
        one.operation = 3;
        let mut other = translated(primitive(4), 0.03 - half, 4.);
        other.operation = 3;
        let mut near = translated(primitive(0), 0.7, 0.45);
        near.blend = 0.1;
        let mut far = translated(primitive(0), -0.8, 0.4);
        far.blend = 0.5;
        let sliced = [
            scoped(ball, 3),
            scoped(ball, 5),
            near,
            far,
            scoped(one, 2),
            scoped(other, 4),
        ];
        assert!(sliced.len() >= PLAN_SHAPES, "enough shapes to plan");
        let pieces = crate::scope::Assembly {
            bit: 1,
            scope: 0,
            operation: crate::scope::APART,
            blend: 0.,
        };
        mesh_both(&sliced, [-1.4, -1.2, -1.2, 1.4, 1.2, 1.2], 0.04, &[pieces]);
    }

    #[test]
    fn the_pieces_of_a_slice_join_with_no_blend_and_blend_with_every_other_shape_as_one() {
        // Piece one: shape 0 (blend 0.3) with its hard cutter 4. Piece two:
        // shape 1 (blend 0.2) with its hard cutter 5. Shapes 2 (blend 0.1)
        // and 3 (blend 0.5) are other shapes. The pieces are bit 1, each
        // piece's own group bits 2 and 4. Worked out here once more in plain
        // arithmetic, from distances given as numbers.
        let shape = |blend: f32, operation: u32, scope: u32| {
            let mut p = primitive(0);
            (p.blend, p.operation, p.scope) = (blend, operation, scope);
            p
        };
        let objects = [
            shape(0.3, 0, 3),
            shape(0.2, 0, 5),
            shape(0.1, 0, 0),
            shape(0.5, 0, 0),
            shape(0., 3, 2),
            shape(0., 3, 4),
        ];
        let pieces = crate::scope::Assembly {
            bit: 1,
            scope: 0,
            operation: crate::scope::APART,
            blend: 0.,
        };
        let operands: Vec<(bool, u32)> = objects
            .iter()
            .map(|o| (o.operation == 0, o.scope))
            .collect();
        let tree = crate::scope::build(&operands, &[pieces]).unwrap();
        let blended = |a: f32, b: f32, k: f32| -> f32 {
            if k <= 0. || (a - b).abs() >= k {
                return if a <= b { a } else { b };
            }
            let h = (0.5 + 0.5 * (b - a) / k).clamp(0., 1.);
            b + (a - b) * h - k * h * (1. - h)
        };
        let expected = |d: &[f32; 6]| -> f32 {
            // Each piece: its shape less its cutter, with no blend.
            let one = if d[0] >= -d[4] { d[0] } else { -d[4] };
            let two = if d[1] >= -d[5] { d[1] } else { -d[5] };
            // Joined with no blend; just inside where both read nothing.
            let joined = if one == 0. && two == 0. {
                -f32::MIN_POSITIVE
            } else if one <= two {
                one
            } else {
                two
            };
            // Then as one member, with the largest blend inside it (0.3),
            // where the first piece stands: before the two other shapes.
            let with_third = blended(joined, d[2], 0.3);
            blended(with_third, d[3], 0.5)
        };
        let mut rng = Rng(23);
        let (mut blends, mut joins, mut zeros) = (0, 0, 0);
        for round in 0..4000 {
            let mut d = [0f32; 6];
            for value in &mut d {
                *value = rng.range(-0.6, 0.6);
            }
            // Some samples on a cut face: both cutters read nothing there,
            // and inside the form both pieces do.
            if round % 5 == 0 {
                (d[4], d[5]) = (0., 0.);
                (d[0], d[1]) = (-d[0].abs(), -d[1].abs());
            }
            let (value, _) = scoped_field_with(&objects, &tree, None, &|i| d[i]);
            assert_eq!(value.to_bits(), expected(&d).to_bits(), "at {d:?}");
            let one = d[0].max(-d[4]);
            let two = d[1].max(-d[5]);
            if (one - two).abs() < 0.2 && one.min(two) < d[2] - 0.3 && one.min(two) < d[3] - 0.5 {
                // The two pieces within a blend of each other and nothing
                // else near: the plain lesser, where a blend would dip below.
                assert_eq!(
                    value,
                    one.min(two).min(if one == 0. && two == 0. {
                        -f32::MIN_POSITIVE
                    } else {
                        f32::INFINITY
                    })
                );
                joins += 1;
            }
            if one == 0. && two == 0. {
                zeros += 1;
            }
            if (value - one.min(two).min(d[2]).min(d[3])).abs() > 1e-4 {
                blends += 1;
            }
        }
        assert!(
            joins > 20,
            "pieces met within a blend of each other ({joins})"
        );
        assert!(zeros > 500, "samples lay on a cut face ({zeros})");
        assert!(blends > 500, "and the other shapes blended in ({blends})");
        // On the cut face inside the form the join is just inside, not 0.
        let (on_cut, _) =
            scoped_field_with(&objects, &tree, None, &|i| [-0.4, -0.4, 2., 2., 0., 0.][i]);
        assert_eq!(on_cut.to_bits(), (-f32::MIN_POSITIVE).to_bits());
        assert!(on_cut < 0.);
        // Without the mark the same shapes blend at the cut: a welt.
        let unmarked = crate::scope::build(&operands, &[]).unwrap();
        let (welt, _) = scoped_field_with(&objects, &unmarked, None, &|i| {
            [-0.4, -0.4, 2., 2., 0., 0.][i]
        });
        close(welt, -0.3 / 4.);
    }

    #[test]
    fn block_plans_hold_for_the_pieces_of_a_slice() {
        // As `block_plans_leave_out_only_shapes_that_change_nothing`, for
        // forms that hold a Slice's pieces: two pieces of several shapes with
        // a hard cutter each (bits 2 and 4) and a third of one shape alone,
        // all pieces of one Slice (bit 1), among other solids and cutters.
        let mut rng = Rng(31);
        let (mut skipped, mut narrowed) = (0, 0);
        for scene in 0..60 {
            let mut objects = Vec::new();
            for _ in 0..3 {
                objects.push(scoped(random_shape(&mut rng, 0), 3));
            }
            objects.push(scoped(random_shape(&mut rng, 3), 2));
            for _ in 0..3 {
                objects.push(scoped(random_shape(&mut rng, 0), 5));
            }
            objects.push(scoped(random_shape(&mut rng, 3), 4));
            objects.push(scoped(random_shape(&mut rng, 0), 1));
            for _ in 0..3 {
                objects.push(random_shape(&mut rng, 0));
            }
            objects.push(random_shape(&mut rng, 1));
            let operands: Vec<(bool, u32)> = objects
                .iter()
                .map(|o| (o.operation == 0, o.scope))
                .collect();
            let pieces = crate::scope::Assembly {
                bit: 1,
                scope: 0,
                operation: crate::scope::APART,
                blend: 0.,
            };
            // Every third scene: a shell round all the pieces. Of two groups
            // with the same shapes the lower bit is the outer (scope.rs), so
            // there the shell is bit 1 and the pieces are bit 8.
            let rows = if scene % 3 == 2 {
                for object in objects.iter_mut().filter(|o| o.scope & 1 != 0) {
                    object.scope |= 8;
                }
                vec![
                    crate::scope::Assembly { bit: 8, ..pieces },
                    crate::scope::Assembly {
                        bit: 1,
                        scope: 0,
                        operation: crate::scope::SHELL,
                        blend: rng.range(0.05, 0.3),
                    },
                ]
            } else {
                vec![pieces]
            };
            let operands = if scene % 3 == 2 {
                objects
                    .iter()
                    .map(|o| (o.operation == 0, o.scope))
                    .collect()
            } else {
                operands
            };
            let tree = crate::scope::build(&operands, &rows).unwrap();
            // The three pieces are the three members of their set.
            let set = tree.groups.iter().find(|group| group.apart).unwrap();
            assert_eq!(set.items.len(), 3);
            let (left, more) = check_plans(&objects, Some(&tree), &mut rng);
            (skipped, narrowed) = (skipped + left, narrowed + more);
        }
        assert!(
            skipped > 500,
            "plans leave shapes out often enough to matter ({skipped})"
        );
        assert!(
            narrowed > 500,
            "plans within plans leave more out often enough to matter ({narrowed})"
        );
    }

    #[test]
    fn preview_programs_hold_the_pieces_of_a_slice() {
        // The display's program for a form that holds a Slice's pieces gives
        // the field's values and owners, bit for bit. The scenes of
        // `block_plans_hold_for_the_pieces_of_a_slice`: two pieces of several
        // shapes with a hard cutter each (bits 2 and 4) and a third of one
        // shape alone, all pieces of one Slice (bit 1), among other solids
        // and cutters; every third with a shell round the pieces. The pieces
        // stand where none of them says, or where one of the three does. At
        // random points, and with distances given as numbers, many of them
        // exactly nothing (a cut face shared by two pieces).
        let mut rng = Rng(37);
        let (mut checked, mut zeros) = (0, 0);
        for scene in 0..60 {
            let mut objects = Vec::new();
            for _ in 0..3 {
                objects.push(scoped(random_shape(&mut rng, 0), 3));
            }
            objects.push(scoped(random_shape(&mut rng, 3), 2));
            for _ in 0..3 {
                objects.push(scoped(random_shape(&mut rng, 0), 5));
            }
            objects.push(scoped(random_shape(&mut rng, 3), 4));
            objects.push(scoped(random_shape(&mut rng, 0), 1));
            for _ in 0..3 {
                objects.push(random_shape(&mut rng, 0));
            }
            objects.push(random_shape(&mut rng, 1));
            // (Of two groups with the same shapes the lower bit is the outer:
            // a shell round the pieces is bit 1, and the pieces bit 8.)
            let shelled = scene % 3 == 2;
            let mut rows = vec![crate::scope::Assembly {
                bit: if shelled { 8 } else { 1 },
                scope: [0, 1, 5, 9][scene % 4],
                operation: crate::scope::APART,
                blend: 0.,
            }];
            if shelled {
                for object in objects.iter_mut().filter(|o| o.scope & 1 != 0) {
                    object.scope |= 8;
                }
                rows.push(crate::scope::Assembly {
                    bit: 1,
                    scope: 0,
                    operation: crate::scope::SHELL,
                    blend: rng.range(0.05, 0.3),
                });
            }
            let operands: Vec<(bool, u32)> = objects
                .iter()
                .map(|o| (o.operation == 0, o.scope))
                .collect();
            let tree = crate::scope::build(&operands, &rows).unwrap();
            assert!(tree.groups.iter().any(|group| group.apart));
            let program = preview_program(&objects, &rows).expect("a program for the pieces");
            // Three pieces: three closes with no blend.
            let closes = program
                .iter()
                .filter(|step| step[0] == PREVIEW_CLOSE_APART)
                .count();
            assert_eq!(closes, 3);
            for _ in 0..200 {
                let p = [
                    rng.range(-2.5, 2.5),
                    rng.range(-2.5, 2.5),
                    rng.range(-2.5, 2.5),
                ];
                let field =
                    evaluate_field(&objects, Some(&tree), None, &|i| objects[i].distance(p));
                let run = run_preview(&program, &objects, p);
                assert_eq!(field.0.to_bits(), run.0.to_bits(), "value at {p:?}");
                assert_eq!(field.1, run.1, "owner at {p:?}");
                let d: Vec<f32> = (0..objects.len())
                    .map(|_| {
                        if rng.next() < 0.4 {
                            0.
                        } else {
                            rng.range(-0.6, 0.6)
                        }
                    })
                    .collect();
                let field = evaluate_field(&objects, Some(&tree), None, &|i| d[i]);
                let run = run_preview_with(&program, &objects, &|i| d[i]);
                assert_eq!(field.0.to_bits(), run.0.to_bits(), "value with {d:?}");
                assert_eq!(field.1, run.1, "owner with {d:?}");
                checked += 2;
                // The pieces alone, each its shapes less its cutter: where two
                // of them read exactly nothing their join is just inside.
                let alone = crate::scope::build(&operands[..9], &rows[..1]).unwrap();
                let (joined, _) = scoped_field_with(&objects[..9], &alone, None, &|i| d[i]);
                if joined.to_bits() == (-f32::MIN_POSITIVE).to_bits() {
                    zeros += 1;
                }
            }
        }
        assert_eq!(checked, 60 * 200 * 2);
        assert!(zeros > 50, "pieces met at exactly nothing ({zeros})");
    }

    #[test]
    fn two_pieces_of_a_slice_run_as_the_lesser_of_them_whatever_their_blends() {
        // Two balls of blend 0.4 that are the pieces of one Slice, and a
        // third shape of blend 0.1: OPEN; the pieces (OPEN, each shape in a
        // group of its own closed with no blend, CLOSE); the third shape.
        let shape = |blend: f32, scope: u32| {
            let mut p = primitive(0);
            (p.blend, p.scope) = (blend, scope);
            p
        };
        let objects = [shape(0.4, 1), shape(0.4, 1), shape(0.1, 0)];
        let pieces = crate::scope::Assembly {
            bit: 1,
            scope: 0,
            operation: crate::scope::APART,
            blend: 0.,
        };
        let program = preview_program(&objects, &[pieces]).unwrap();
        let steps: Vec<f32> = program.iter().map(|step| step[0]).collect();
        assert_eq!(
            steps,
            [
                PREVIEW_OPEN,
                PREVIEW_OPEN,
                PREVIEW_OPEN,
                PREVIEW_OPERAND,
                PREVIEW_CLOSE_APART,
                PREVIEW_OPEN,
                PREVIEW_OPERAND,
                PREVIEW_CLOSE_APART,
                PREVIEW_CLOSE,
                PREVIEW_OPERAND
            ]
        );
        let run = |d: [f32; 3]| run_preview_with(&program, &objects, &|i| d[i]);
        // Well within their blend of each other: the plain lesser, and its owner.
        assert_eq!(run([0.05, 0.1, 9.]), (0.05, 0));
        assert_eq!(run([0.1, 0.05, 9.]), (0.05, 1));
        // Both exactly nothing: just inside. One of them: the lesser as it is.
        assert_eq!(
            run([0., 0., 9.]).0.to_bits(),
            (-f32::MIN_POSITIVE).to_bits()
        );
        assert_eq!(run([0., 0.2, 9.]), (0., 0));
        // The third shape blends with the pair as one, by the largest blend in it.
        let (blended, _) = smooth_min(0.05, 0.2, 0.4);
        assert_eq!(run([0.05, 0.1, 0.2]).0.to_bits(), blended.to_bits());
        // Unmarked, the same shapes run as they always did: no such step.
        let plain = preview_program(&objects, &[]).unwrap();
        assert!(plain.iter().all(|step| step[0] != PREVIEW_CLOSE_APART));
    }

    #[test]
    fn the_pieces_of_a_slice_take_one_more_level_of_the_displays_stack() {
        // Groups one inside the other, the innermost holding two shapes:
        // with seven of them and the scene's own, the eight levels a program
        // holds. As the pieces of a Slice each shape is a group of its own,
        // one level more: such a form is drawn from its mesh, as any form
        // nested too deep is.
        let deep = |groups: u32| {
            [
                scoped(primitive(0), (1 << groups) - 1),
                scoped(translated(primitive(0), 0.5, 1.), (1 << groups) - 1),
            ]
        };
        let rows = |groups: u32, pieces: bool| -> Vec<crate::scope::Assembly> {
            (0..groups)
                .map(|n| crate::scope::Assembly {
                    bit: 1 << n,
                    scope: 0,
                    operation: if pieces && n + 1 == groups {
                        crate::scope::APART
                    } else {
                        crate::scope::PLAIN
                    },
                    blend: 0.,
                })
                .collect()
        };
        assert!(preview_program(&deep(7), &rows(7, false)).is_some());
        assert!(preview_program(&deep(8), &rows(8, false)).is_none());
        assert!(preview_program(&deep(7), &rows(7, true)).is_none());
        assert!(preview_program(&deep(6), &rows(6, true)).is_some());
    }

    #[test]
    fn the_corner_screen_finds_its_exact_points_in_the_tables() {
        // A slab with round holes at a drag preview's coarse steps: across a
        // cell's neighbours a hole's wall turns enough to look like a third
        // face to the corner screen, which then reads the exact point of
        // every vertex around. A part works those out ahead as well, so
        // sharpening finds nearly all it reads in the part's table.
        let mut slab = primitive(1);
        slab.parameters[1] = 3.;
        slab.parameters[2] = 0.5;
        slab.parameters[3] = 3.;
        let mut holes = vec![slab];
        for i in 0..6 {
            let mut hole = translated(primitive(5), -1.2 + (i % 3) as f32 * 1.1, 0.15);
            hole.inverse[14] = -(-0.6 + (i / 3) as f32 * 1.2) / 0.15;
            hole.blend = 0.;
            holes.push(hole);
        }
        let bounds = [-1.7, -0.4, -1.7, 1.7, 0.4, 1.7];
        for step in [0.07, 0.09, 0.11] {
            let build = Build::new(&holes, bounds, step, &[]).unwrap();
            let all = [0, build.cells[2]];
            let (joined, table) = mesh_layers(&holes, bounds, step, &[], all, true).unwrap();
            let known = crate::sharp::Known::read(&table).unwrap();
            let mut finished = joined.clone();
            let field = |p: [f64; 3]| build.sharp_field(p);
            crate::sharp::sharpen(
                &mut finished,
                &build.sharp_cells(),
                &field,
                Build::SHARP,
                &known,
            );
            let [asked, missed] = known.asked.get();
            assert!(
                asked > 0 && missed * 20 <= asked,
                "step {step}: {missed} of the {asked} exact points read were not in the table"
            );
        }
    }

    /// A form cut in two by one box (the first piece keeps what is outside
    /// it, a hard Subtract; the other what is inside it, the same box set to
    /// Intersect with a hard edge), the two marked as the pieces of a Slice
    /// and left in place: `(the form alone, the two pieces, their set)`.
    /// The box's face lies at x = `face`, to the bit where that can be.
    fn sliced_in_place(
        form: Primitive<'static>,
        face: f32,
    ) -> ([Primitive<'static>; 4], crate::scope::Assembly) {
        let scoped = |mut p: Primitive<'static>, scope: u32| {
            p.scope = scope;
            p
        };
        let mut cutter = primitive(10);
        (
            cutter.parameters[1],
            cutter.parameters[2],
            cutter.parameters[3],
        ) = (1., 1., 1.);
        let cutter = translated(cutter, face + 2., 4.);
        let mut keeper = cutter;
        keeper.operation = 4;
        (
            [
                scoped(form, 3),
                scoped(form, 5),
                scoped(cutter, 2),
                scoped(keeper, 4),
            ],
            crate::scope::Assembly {
                bit: 1,
                scope: 1,
                operation: crate::scope::APART,
                blend: 0.,
            },
        )
    }

    /// What `make` gives while builds are made to leave Esper
    /// (`sdf_set_export`), as Export STL's are.
    fn leaving<T>(make: impl FnOnce() -> T) -> T {
        sdf_set_export(1);
        let made = make();
        sdf_set_export(0);
        made
    }

    /// What is wrong, if anything, with the mesh of two pieces in place
    /// (`objects`, `pieces` their set) set beside the mesh of the `form`
    /// they were, both made the same way (`sharp`: sharpened). Held: the
    /// mesh is closed; every corner is on the form's surface to a fiftieth
    /// of a step; every normal faces as the form does there (unless
    /// `turn_known`); the volume is the form's to five parts in ten
    /// thousand. Before the mesher took this care a dent along the cut was a
    /// third of a step deep and more, and some of these meshes were open.
    /// The pieces are meshed to leave Esper (`leaving`) when `outgoing`:
    /// only then is the care taken (`Build::minds_the_cut`).
    fn off_the_form(
        form: Primitive<'static>,
        objects: &[Primitive<'static>],
        pieces: crate::scope::Assembly,
        sharp: bool,
        turn_known: bool,
        outgoing: bool,
    ) -> Option<String> {
        let step = 0.0625;
        let bounds = [-1.25, -1.25, -1.25, 1.25, 1.25, 1.25];
        // How near its surface, and how true to its slope, a mesh's corners
        // are, and where the worst of each is.
        let off = |data: &[f32]| {
            let (mut widest, mut turned) = (0f32, 0f32);
            let mut worst = [[0f32; 7]; 2];
            for vertex in data.as_chunks::<7>().0 {
                let p = [vertex[0], vertex[1], vertex[2]];
                let away = field(&[form], p).0.abs();
                if away > widest {
                    (widest, worst[0]) = (away, *vertex);
                }
                // (The slope a little way out, where no corner or rim of
                // the form itself is within reach.)
                let n = [vertex[3], vertex[4], vertex[5]];
                let out = crate::axes(|a| p[a] + n[a] * step * 0.25);
                let turn = (field(&[form], out).0 - step * 0.25).abs();
                if turn > turned {
                    (turned, worst[1]) = (turn, *vertex);
                }
            }
            (widest, turned, worst)
        };
        let plain = mesh_with(&[form], bounds, step, sharp, &[]).unwrap();
        let whole = verify_closed(&plain);
        let (own, own_turned, _) = off(&plain);
        let made = || mesh_with(objects, bounds, step, sharp, &[pieces]).unwrap();
        let data = if outgoing { leaving(made) } else { made() };
        // (Caught, so that every case that fails is said, not the first.)
        let closed =
            std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| verify_closed(&data)));
        let (widest, turned, worst) = off(&data);
        let volume = closed.ok();
        let fine = widest <= (own * 4.).max(step * 2e-2)
            && (turn_known || turned <= (own_turned * 4.).max(step * 5e-3))
            && volume.is_some_and(|volume| (volume - whole).abs() <= whole * 5e-4);
        (!fine).then(|| {
            format!(
                "sharpened {sharp}: closed {}, a corner {widest:e} off the form (alone {own:e}) at {:?}, a slope {turned:e} off (alone {own_turned:e}) at {:?}, volume {volume:?} against {whole}",
                volume.is_some(),
                &worst[0][..3],
                &worst[1][..6],
            )
        })
    }

    #[test]
    fn two_pieces_in_place_are_meshed_as_the_form_they_were_with_no_dent_along_the_cut() {
        // Sliced and left in place, a form must come out of the mesher as it
        // went in, as the mesher leaves it and sharpened (`off_the_form`).
        // The cut is laid on the mesher's own samples (x = 0.125 and x = 0
        // are among them), a hair off them, and anywhere: the two pieces
        // read nothing all over the face they share, and corners must not
        // come to rest on it.
        //
        // What is left, and not cured here: where a cut that lies on the
        // mesher's samples crosses the cone's rim, the rim is left less
        // crisp for a few cells (corners a seventieth of a step off at
        // most, three parts in ten thousand of the volume: within what is
        // held); and, sharpened, the box cut at 0.11 has a corner on its
        // edge beside the cut whose normal is turned towards the cut face,
        // as it was before this care (the corner itself is on the form).
        let mut said = Vec::new();
        for (name, kind) in [("ball", 0), ("box", 1), ("cone", 2)] {
            let form = primitive(kind);
            for face in [0.125f32, 0.125 + 1e-6, 0.125 + 1e-4, 0.125 + 3e-3, 0.11, 0.] {
                let (objects, pieces) = sliced_in_place(form, face);
                for sharp in [false, true] {
                    let turn_known = name == "box" && sharp && face == 0.11;
                    if let Some(wrong) =
                        off_the_form(form, &objects, pieces, sharp, turn_known, true)
                    {
                        said.push(format!("{name} cut at {face}, {wrong}"));
                    }
                }
            }
        }
        assert!(said.is_empty(), "{}", said.join("\n"));
    }

    #[test]
    fn two_pieces_with_a_sheet_of_nothing_between_them_are_meshed_as_the_form_they_were() {
        // A Line slice cuts its two pieces with two boxes, one from either
        // side, each worked out in its own frame: they can overlap by a few
        // steps of single precision, and between the pieces there is then a
        // sheet of nothing, far thinner than the mesher can show. Here the
        // two boxes overlap by two millionths about x = `face`, on the
        // mesher's samples and off them. The mesh must be the form's: a
        // sample or a search that fell in the sheet used to leave a pit
        // down to it from the surface.
        let scoped = |mut p: Primitive<'static>, scope: u32| {
            p.scope = scope;
            p
        };
        let mut said = Vec::new();
        for (name, kind) in [("ball", 0), ("box", 1), ("cone", 2)] {
            let form = primitive(kind);
            for face in [0.125f32, 0.11, 0.] {
                let mut cutter = primitive(10);
                (
                    cutter.parameters[1],
                    cutter.parameters[2],
                    cutter.parameters[3],
                ) = (1., 1., 1.);
                let objects = [
                    scoped(form, 3),
                    scoped(form, 5),
                    scoped(translated(cutter, face + 2. - 1e-6, 4.), 2),
                    scoped(translated(cutter, face - 2. + 1e-6, 4.), 4),
                ];
                let pieces = crate::scope::Assembly {
                    bit: 1,
                    scope: 1,
                    operation: crate::scope::APART,
                    blend: 0.,
                };
                // (The sheet is there: on it, inside the form, the field
                // does not read inside.)
                let on = evaluate_with(&objects, &[pieces], [face, 0.05, 0.05]).0;
                assert!(on >= 0., "{name}, {face}: no sheet of nothing ({on})");
                for sharp in [false, true] {
                    // Known, and not cured: not sharpened (as a drag's
                    // preview is), the box with the sheet on the mesher's
                    // samples has a corner exactly on its edge, in the
                    // sheet, whose normal lies along the cut's. There each
                    // axis reads along a face, so the slope is nothing, and
                    // the millionth the sheet adds to the samples in it is
                    // all that is left. The corner itself is on the form;
                    // sharpened, its normal is right. (And the box cut at
                    // 0.11, sharpened: as with one box, see the test
                    // above.)
                    let turn_known = name == "box" && sharp == (face == 0.11);
                    if let Some(wrong) =
                        off_the_form(form, &objects, pieces, sharp, turn_known, true)
                    {
                        said.push(format!("{name} cut at {face}, {wrong}"));
                    }
                }
            }
        }
        assert!(said.is_empty(), "{}", said.join("\n"));
    }

    #[test]
    fn only_a_build_that_leaves_esper_takes_the_care_along_a_slices_cut() {
        // The care along the cut costs time at every corner, and the mesh
        // behind a view does not need it: only a build made to leave Esper
        // (`sdf_set_export`, turned off again after) takes it, and only for
        // a form that holds the pieces of a Slice.
        let bits = |data: &[f32]| data.iter().map(|v| v.to_bits()).collect::<Vec<u32>>();
        let step = 0.0625;
        let bounds = [-1.25, -1.25, -1.25, 1.25, 1.25, 1.25];
        let form = primitive(0);
        let (objects, pieces) = sliced_in_place(form, 0.125);
        let build = |objects: &[Primitive<'static>], sets: &[crate::scope::Assembly]| {
            let build = Build::new(objects, bounds, step, sets).unwrap();
            (build.outgoing, build.holds_pieces(), build.minds_the_cut())
        };
        assert_eq!(build(&objects, &[pieces]), (false, true, false));
        assert_eq!(leaving(|| build(&objects, &[pieces])), (true, true, true));
        assert_eq!(leaving(|| build(&[form], &[])), (true, false, false));
        assert_eq!(build(&objects, &[pieces]), (false, true, false));
        for sharp in [false, true] {
            // Kept inside Esper the mesh has the dent along the cut, as it
            // had before the care; made to leave, it is the form's.
            assert!(
                off_the_form(form, &objects, pieces, sharp, false, false).is_some(),
                "sharpened {sharp}: a build kept inside took the care"
            );
            assert_eq!(
                off_the_form(form, &objects, pieces, sharp, false, true),
                None
            );
        }
        // A build that leaves Esper made in parts, as helpers make it, is
        // the build made at once when every part is told; a part that is
        // not told gives the triangles of a build kept inside.
        let whole = |sharp| mesh_with(&objects, bounds, step, sharp, &[pieces]).unwrap();
        let layers = Build::new(&objects, bounds, step, &[pieces]).unwrap().cells[2];
        let parts = || {
            [[0, 16], [16, layers]]
                .map(|part| mesh_layers(&objects, bounds, step, &[pieces], part, true).unwrap())
        };
        let joined = |parts: &[(Vec<f32>, Vec<u32>); 2]| -> Vec<f32> {
            parts.iter().flat_map(|part| part.0.clone()).collect()
        };
        let (told, untold) = (leaving(parts), parts());
        assert_eq!(bits(&joined(&told)), bits(&leaving(|| whole(false))));
        assert_eq!(bits(&joined(&untold)), bits(&whole(false)));
        assert_ne!(bits(&joined(&told)), bits(&joined(&untold)));
        // And sharpened after joining, reading what the parts found ahead.
        let tables: Vec<u32> = told.iter().flat_map(|part| part.1.clone()).collect();
        let known = crate::sharp::Known::read(&tables).expect("the parts' tables read");
        let finished = leaving(|| {
            let mut finished = joined(&told);
            Build::new(&objects, bounds, step, &[pieces])
                .unwrap()
                .sharpen(&mut finished, &known);
            finished
        });
        assert_eq!(bits(&finished), bits(&leaving(|| whole(true))));
    }

    #[test]
    fn two_pieces_pulled_apart_still_mesh_closed_with_their_cut_faces() {
        // The care for pieces in place must leave pieces that are apart as
        // they were: two closed solids, each with its flat cut face, holding
        // the form's volume between them.
        let step = 0.0625;
        let form = primitive(0);
        let whole = verify_closed(
            &mesh_with(
                &[form],
                [-1.25, -1.25, -1.25, 1.25, 1.25, 1.25],
                step,
                true,
                &[],
            )
            .unwrap(),
        );
        for face in [0.125f32, 0.11] {
            let (mut objects, pieces) = sliced_in_place(form, face);
            // The other piece and its box, moved 0.5 along x together.
            objects[1] = translated(objects[1], 0.5, 1.);
            objects[3] = translated(objects[3], face + 2.5, 4.);
            let bounds = [-1.25, -1.25, -1.25, 1.75, 1.25, 1.25];
            let data = leaving(|| mesh_with(&objects, bounds, step, true, &[pieces]).unwrap());
            let volume = verify_closed(&data);
            assert!(
                (volume - whole).abs() <= whole * 2e-3,
                "cut at {face}: {volume} against {whole}"
            );
            // Every corner on one of the two pieces' own surfaces.
            for vertex in data.as_chunks::<7>().0 {
                let p = [vertex[0], vertex[1], vertex[2]];
                let one = field(&[form, objects[2]], p).0;
                let two = field(&[objects[1], objects[3]], p).0;
                assert!(
                    one.abs().min(two.abs()) < step * 0.02,
                    "cut at {face}: a corner at {p:?} is {one} and {two} from the pieces"
                );
            }
        }
    }

    #[test]
    fn layers_built_apart_and_joined_equal_the_whole_build() {
        let bits = |data: &[f32]| data.iter().map(|v| v.to_bits()).collect::<Vec<u32>>();
        // A slab with hole cutters (planned), blended spheres cut softly and
        // hard, an assembly, and two shapes (not planned).
        let mut slab = primitive(1);
        slab.parameters[1] = 3.;
        slab.parameters[2] = 0.5;
        slab.parameters[3] = 3.;
        let mut holes = vec![slab];
        for i in 0..6 {
            let mut hole = translated(primitive(5), -1.2 + (i % 3) as f32 * 1.1, 0.15);
            hole.inverse[14] = -(-0.6 + (i / 3) as f32 * 1.2) / 0.15;
            hole.blend = 0.;
            holes.push(hole);
        }
        let mut row: Vec<Primitive> = (0..5)
            .map(|i| translated(primitive(0), -1.2 + i as f32 * 0.6, 0.45))
            .collect();
        row.push(translated(primitive(3), -0.6, 0.3));
        let mut hard = translated(primitive(3), 0.6, 0.3);
        hard.operation = 3;
        row.push(hard);
        let solid = primitive(0);
        let mut left = scoped(translated(primitive(0), -0.35, 0.3), 1);
        let mut right = scoped(translated(primitive(0), 0.35, 0.3), 1);
        left.blend = 0.3;
        right.blend = 0.3;
        let below = scoped(translated(primitive(0), 0., 0.25), 1);
        let cut = crate::scope::Assembly {
            bit: 1,
            scope: 0,
            operation: 1,
            blend: 0.05,
        };
        let pair = [primitive(0), translated(primitive(1), 0.6, 0.6)];
        type Scene<'s> = (
            &'s [Primitive<'s>],
            [f32; 6],
            f32,
            &'s [crate::scope::Assembly],
        );
        let scenes: [Scene; 4] = [
            (&holes, [-1.7, -0.4, -1.7, 1.7, 0.4, 1.7], 0.05, &[]),
            (&row, [-1.8, -0.6, -0.6, 1.8, 0.6, 0.6], 0.04, &[]),
            (
                &[solid, left, right, below],
                [-1.2, -1.2, -1.2, 1.2, 1.2, 1.2],
                0.05,
                &[cut],
            ),
            (&pair, [-1.1, -1.1, -1.1, 1.3, 1.1, 1.1], 0.045, &[]),
        ];
        for (objects, bounds, step, assemblies) in scenes {
            let plain = mesh_with(objects, bounds, step, false, assemblies).unwrap();
            let sharp = mesh_with(objects, bounds, step, true, assemblies).unwrap();
            assert!(!plain.is_empty());
            let layers = Build::new(objects, bounds, step, assemblies).unwrap().cells[2];
            // Splits on whole blocks, as the app makes them, and anywhere.
            for cuts in [vec![8, 16], vec![4, 12, 20, 28], vec![5, 11, 23], vec![1]] {
                let mut edges = vec![0];
                edges.extend(cuts.into_iter().filter(|&c| c < layers));
                edges.push(layers);
                // Each part as a helper builds it: with what it found ahead.
                let parts: Vec<(Vec<f32>, Vec<u32>)> = edges
                    .windows(2)
                    .map(|w| {
                        mesh_layers(objects, bounds, step, assemblies, [w[0], w[1]], true).unwrap()
                    })
                    .collect();
                let joined: Vec<f32> = parts.iter().flat_map(|part| part.0.clone()).collect();
                let tables: Vec<u32> = parts.iter().flat_map(|part| part.1.clone()).collect();
                assert_eq!(bits(&joined), bits(&plain), "joined layers {edges:?}");
                // Without looking ahead, a part's triangles are the same.
                let alone = mesh_layers(
                    objects,
                    bounds,
                    step,
                    assemblies,
                    [edges[0], edges[1]],
                    false,
                )
                .unwrap();
                assert_eq!((bits(&alone.0), alone.1.len()), (bits(&parts[0].0), 0));
                let build = Build::new(objects, bounds, step, assemblies).unwrap();
                let known = crate::sharp::Known::read(&tables).expect("the parts' tables read");
                // Some of the tables (a helper failed and its part was built
                // here without looking ahead), or none, the same bytes.
                let some = crate::sharp::Known::read(&parts[0].1).unwrap();
                let evaluations = std::cell::Cell::new(0usize);
                let counted = |p: [f64; 3]| {
                    evaluations.set(evaluations.get() + 1);
                    build.sharp_field(p)
                };
                let mut spent = Vec::new();
                for (label, table) in [
                    ("none", &Default::default()),
                    ("all", &known),
                    ("the first", &some),
                ] {
                    let mut finished = joined.clone();
                    evaluations.set(0);
                    crate::sharp::sharpen(
                        &mut finished,
                        &build.sharp_cells(),
                        &counted,
                        Build::SHARP,
                        table,
                    );
                    spent.push(evaluations.get());
                    assert_eq!(
                        bits(&finished),
                        bits(&sharp),
                        "sharpened after joining {edges:?}, reading {label} of the tables"
                    );
                }
                // Reading them all, sharpening evaluates the field less: at
                // least the Hermite data's share (a fifth to half of it).
                assert!(
                    spent[0] == 0 || spent[1] * 5 < spent[0] * 4 && spent[1] <= spent[2],
                    "evaluations reading none, all and the first of the tables {edges:?}: {spent:?}"
                );
            }
        }
    }

    fn scoped(mut p: Primitive, scope: u32) -> Primitive {
        p.scope = scope;
        p
    }

    fn evaluate(objects: &[Primitive], point: Point) -> (f32, usize) {
        let operands: Vec<(bool, u32)> = objects
            .iter()
            .map(|o| (o.operation == 0, o.scope))
            .collect();
        match crate::scope::build(&operands, &[]) {
            Some(tree) => scoped_field(objects, &tree, point),
            None => field(objects, point),
        }
    }

    #[test]
    fn a_grouped_cutter_cuts_only_inside_its_group() {
        // A unit sphere and its cutter share group bit 1; a small sphere
        // outside the group sits in the hole the cutter makes.
        let target = scoped(primitive(0), 1);
        let cutter = scoped(translated(primitive(3), 0., 0.5), 1);
        let filler = translated(primitive(0), 0., 0.3);
        let origin = [0., 0., 0.];
        // Ungrouped, the cutter removes the filler too.
        assert!(field(&[target, cutter, filler], origin).0 > 0.);
        // Grouped, only the target is cut; the filler stays solid there.
        let (value, owner) = evaluate(&[target, cutter, filler], origin);
        close(value, -0.3);
        assert_eq!(owner, 2, "the filler owns its own surface");
        // Away from the filler the cut is the same as before.
        for point in [
            [0.4, 0., 0.],
            [0.7, 0., 0.],
            [0., -0.45, 0.],
            [0.9, 0.3, 0.],
        ] {
            close(
                evaluate(&[target, cutter, filler], point).0,
                field(&[target, cutter], point).0,
            );
        }
        // An ungrouped cutter still reaches into the group.
        let global = translated(primitive(3), 0.9, 0.3);
        assert!(evaluate(&[target, cutter, filler, global], [0.9, 0., 0.]).0 > 0.);
        // Order does not matter.
        for point in [[0., 0., 0.], [0.3, 0.1, 0.], [0.9, 0., 0.], [-1.2, 0., 0.]] {
            close(
                evaluate(&[target, cutter, filler, global], point).0,
                evaluate(&[global, filler, cutter, target], point).0,
            );
        }
    }

    fn evaluate_with(
        objects: &[Primitive],
        assemblies: &[crate::scope::Assembly],
        point: Point,
    ) -> (f32, usize) {
        let operands: Vec<(bool, u32)> = objects
            .iter()
            .map(|o| (o.operation == 0, o.scope))
            .collect();
        let tree = crate::scope::build(&operands, assemblies).unwrap();
        scoped_field(objects, &tree, point)
    }

    #[test]
    fn an_assembly_cuts_with_its_combined_shape_and_is_no_solid() {
        // A unit sphere, cut by an assembly (bit 1, everything in scope) of two
        // spheres of radius 0.3 at x = +-0.35 that blend into one shape.
        let solid = primitive(0);
        let mut left = scoped(translated(primitive(0), -0.35, 0.3), 1);
        let mut right = scoped(translated(primitive(0), 0.35, 0.3), 1);
        left.blend = 0.3;
        right.blend = 0.3;
        let cut = crate::scope::Assembly {
            bit: 1,
            scope: 0,
            operation: 1,
            blend: 0.,
        };
        let objects = [solid, left, right];
        // Inside a member: cut away.
        assert!(evaluate_with(&objects, &[cut], [0.35, 0., 0.]).0 > 0.);
        // Between the members the blend joined them: cut there too.
        assert!(evaluate_with(&objects, &[cut], [0., 0., 0.]).0 > 0.);
        // Elsewhere in the solid it is untouched, and it owns its surface.
        let (value, owner) = evaluate_with(&objects, &[cut], [0., 0.8, 0.]);
        close(value, -0.2);
        assert_eq!(owner, 0);
        // The members add nothing outside the solid.
        let outside = [solid, translated(scoped(primitive(0), 1), 3., 0.3)];
        close(evaluate_with(&outside, &[cut], [3., 0., 0.]).0, 2.);
        // Intersect keeps only what lies inside the assembly.
        let keep = crate::scope::Assembly {
            operation: 2,
            ..cut
        };
        assert!(evaluate_with(&objects, &[keep], [0., 0.8, 0.]).0 > 0.);
        assert!(evaluate_with(&objects, &[keep], [0.35, 0., 0.]).0 < 0.);
    }

    #[test]
    fn a_shell_hollows_its_group_and_its_cutters_open_the_wall() {
        // A unit sphere in a shell (bit 1) with a 0.2 wall.
        let shell = crate::scope::Assembly {
            bit: 1,
            scope: 0,
            operation: crate::scope::SHELL,
            blend: 0.2,
        };
        let ball = scoped(primitive(0), 1);
        // The wall: 0.1 deep at its middle; the cavity 0.8 across the middle.
        close(evaluate_with(&[ball], &[shell], [0., 0.9, 0.]).0, -0.1);
        close(evaluate_with(&[ball], &[shell], [0., 0., 0.]).0, 0.8);
        close(evaluate_with(&[ball], &[shell], [0., 0.7, 0.]).0, 0.1);
        // Outside it is the ball's distance, and the ball owns both surfaces.
        close(evaluate_with(&[ball], &[shell], [0., 1.5, 0.]).0, 0.5);
        assert_eq!(evaluate_with(&[ball], &[shell], [0., 0.75, 0.]).1, 0);
        // A cutter in the shell (a sphere of radius 0.3 at x = 0.9) opens the
        // wall where it meets it; the rest of the wall stays, the cavity a cavity.
        let opening = scoped(translated(primitive(3), 0.9, 0.3), 1);
        let objects = [ball, opening];
        assert!(evaluate_with(&objects, &[shell], [0.9, 0., 0.]).0 > 0.);
        assert!(evaluate_with(&objects, &[shell], [-0.9, 0., 0.]).0 < 0.);
        assert!(evaluate_with(&objects, &[shell], [0., 0.9, 0.]).0 < 0.);
        assert!(evaluate_with(&objects, &[shell], [0., 0., 0.]).0 > 0.);
    }

    #[test]
    fn evaluated_points_are_the_field_a_build_meshes() {
        // A unit ball in a shell (bit 1, wall 0.2) cut by a hard box at its
        // top, as records: the same values as the field, point by point.
        let mut ball = scoped(primitive(0), 1);
        ball.blend = 0.1;
        let mut lid = scoped(translated(primitive(4), 0., 1.), 1);
        lid.inverse[13] = -(0.5 + 1. / 3f32.sqrt());
        lid.operation = 3;
        let objects = [ball, lid];
        let shell = crate::scope::Assembly {
            bit: 1,
            scope: 0,
            operation: crate::scope::SHELL,
            blend: 0.2,
        };
        let record = |p: &Primitive| {
            let mut row = vec![0f32; SHAPE_RECORD];
            row[0] = (p.kind + 6 * p.operation) as f32;
            row[1] = p.blend;
            row[2] = p.scale;
            row[3..19].copy_from_slice(&p.inverse);
            row[19..29].copy_from_slice(&p.parameters);
            row[31] = p.scope as f32;
            row
        };
        let rows: Vec<f32> = objects.iter().flat_map(record).collect();
        let points: Vec<f32> = (0..50)
            .flat_map(|i| {
                let t = i as f32 / 49.;
                [t * 1.4 - 0.7, t * 2.2 - 1.1, 0.3 - t * 0.5]
            })
            .collect();
        let wall = [
            shell.bit as f32,
            shell.scope as f32,
            shell.operation as f32,
            shell.blend,
        ];
        let values = unsafe {
            assert_eq!(sdf_set_assemblies(wall.as_ptr(), 1), 1);
            let pointer =
                sdf_evaluate_points(rows.as_ptr(), 2, std::ptr::null(), 0, points.as_ptr(), 50);
            assert_eq!(sdf_result_count(), 50);
            let values = std::slice::from_raw_parts(pointer, 50).to_vec();
            sdf_result_free(pointer, 50);
            values
        };
        let tree = crate::scope::build(&[(true, 1), (false, 1)], &[shell]).unwrap();
        for (p, value) in points.as_chunks::<3>().0.iter().zip(values) {
            assert_eq!(
                value.to_bits(),
                scoped_field(&objects, &tree, *p).0.to_bits(),
                "at {p:?}"
            );
        }
        // No points, or a point that is not a number: refused.
        unsafe {
            assert!(
                sdf_evaluate_points(rows.as_ptr(), 2, std::ptr::null(), 0, points.as_ptr(), 0)
                    .is_null()
            );
            let bad = [0., f32::NAN, 0.];
            assert!(
                sdf_evaluate_points(rows.as_ptr(), 2, std::ptr::null(), 0, bad.as_ptr(), 1)
                    .is_null()
            );
            assert_eq!(sdf_result_status(), 1);
        }
    }

    #[test]
    fn a_shell_meshes_its_two_surfaces_a_wall_apart() {
        let shell = crate::scope::Assembly {
            bit: 1,
            scope: 0,
            operation: crate::scope::SHELL,
            blend: 0.25,
        };
        let ball = scoped(primitive(0), 1);
        let bounds = [-1.3, -1.3, -1.3, 1.3, 1.3, 1.3];
        let data = mesh_with(&[ball], bounds, 0.05, true, &[shell]).unwrap();
        let radii: Vec<f32> = data
            .chunks(7)
            .map(|v| (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt())
            .collect();
        let outer = radii.iter().filter(|&&r| (r - 1.).abs() < 0.01).count();
        let inner = radii.iter().filter(|&&r| (r - 0.75).abs() < 0.01).count();
        assert!(outer > 1000 && inner > 500, "outer {outer}, inner {inner}");
        assert_eq!(outer + inner, radii.len(), "every vertex on one surface");
        // The inner surface faces into the cavity: its normals point inward.
        for v in data
            .chunks(7)
            .filter(|v| (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt() < 0.9)
        {
            assert!(v[0] * v[3] + v[1] * v[4] + v[2] * v[5] < 0.);
        }
    }

    #[test]
    fn a_smooth_cut_rounds_a_shells_rim_to_half_its_wall() {
        // A unit sphere shelled to 0.2, everything beyond x = 0 cut away by
        // a box blended by 0.3: more than half the wall, so the rim is a full
        // half-round of radius 0.1 about the wall's middle (radius 0.9), its
        // tip just touching the cut.
        let shell = crate::scope::Assembly {
            bit: 1,
            scope: 0,
            operation: crate::scope::SHELL,
            blend: 0.2,
        };
        let ball = scoped(primitive(0), 1);
        let mut cut = scoped(translated(primitive(4), 3f32.sqrt(), 3.), 1);
        cut.blend = 0.3;
        let objects = [ball, cut];
        let round = |p: Point| {
            let t = dot(p, p).sqrt() - 0.9;
            ((p[0] + 0.1).powi(2) + t * t).sqrt() - 0.1
        };
        // The field there is that distance.
        let tree = crate::scope::build(&[(true, 1), (false, 1)], &[shell]).unwrap();
        for p in [[-0.05, 0.9, 0.], [-0.02, 0., 0.93], [-0.08, 0.6, 0.65]] {
            let value = scoped_field(&objects, &tree, p).0;
            assert!((value - round(p)).abs() < 1e-5, "{value} at {p:?}");
        }
        let data = mesh_with(
            &objects,
            [-1.2, -1.2, -1.2, 0.3, 1.2, 1.2],
            0.03,
            true,
            &[shell],
        )
        .unwrap();
        let mut rim = 0;
        for v in data.chunks(7) {
            let p = [v[0], v[1], v[2]];
            assert!(p[0] < 1e-3, "nothing beyond the cut: {p:?}");
            if p[0] > -0.1 {
                rim += 1;
                assert!(
                    round(p).abs() < 3e-3,
                    "on the half-round: {p:?} is {} off",
                    round(p)
                );
            }
        }
        assert!(rim > 300, "{rim} vertices on the rim");
        // A hard cut (no blend) leaves the wall's square end: its corner
        // stays, where the smooth cut rounded it away.
        let mut hard = cut;
        hard.operation = 3;
        let corner = [-0.02, 0.98, 0.];
        assert!(scoped_field(&[ball, hard], &tree, corner).0 < 0.);
        assert!(scoped_field(&objects, &tree, corner).0 > 0.01);
    }

    #[test]
    fn a_group_holding_everything_evaluates_like_the_flat_field() {
        let mut a = scoped(primitive(0), 1);
        a.blend = 0.2;
        let mut b = scoped(translated(primitive(0), 1.2, 0.7), 1);
        b.blend = 0.1;
        let cut = scoped(translated(primitive(3), 0.6, 0.4), 1);
        let clip = scoped(translated(primitive(6), 0.3, 1.5), 1);
        let hard = scoped(translated(primitive(9), -0.8, 0.3), 1);
        let objects = [a, b, cut, clip, hard];
        let flat: Vec<Primitive> = objects.iter().map(|&o| scoped(o, 0)).collect();
        for point in [
            [0., 0., 0.],
            [0.6, 0.2, 0.],
            [1.3, 0., 0.1],
            [-0.8, 0.1, 0.],
            [2., 2., 2.],
        ] {
            let (scoped, scoped_owner) = evaluate(&objects, point);
            let (expected, owner) = field(&flat, point);
            assert_eq!(scoped.to_bits(), expected.to_bits());
            assert_eq!(scoped_owner, owner);
        }
    }

    #[test]
    fn grouped_cutters_mesh_the_filled_hole() {
        // The filler inside a grouped hole meshes as its own closed surface.
        let target = scoped(primitive(0), 1);
        let cutter = scoped(translated(primitive(3), 0., 0.6), 1);
        let filler = translated(primitive(0), 0., 0.3);
        let bounds = [-1.3, -1.3, -1.3, 1.3, 1.3, 1.3];
        let grouped = mesh_with(&[target, cutter, filler], bounds, 0.05, true, &[]).unwrap();
        let flat = mesh_with(
            &[scoped(target, 0), scoped(cutter, 0), filler],
            bounds,
            0.05,
            true,
            &[],
        )
        .unwrap();
        let owned = |data: &[f32], owner: f32| data.chunks(7).filter(|v| v[6] == owner).count();
        assert!(owned(&grouped, 2.) > 100, "the filler has a surface");
        assert_eq!(
            owned(&flat, 2.),
            0,
            "an ungrouped cutter removes the filler"
        );
        assert!(
            to_mesh(&grouped, [0.3, 0., 0.]) < 0.005,
            "the filler keeps its radius"
        );
    }

    #[test]
    fn sdf_a_distant_negative_does_not_change_another_cutters_blend() {
        let solid = primitive(0);
        let mut cutter = primitive(0);
        cutter.operation = 1;
        cutter.inverse[12] = -0.8;
        let mut distant = primitive(0);
        distant.operation = 1;
        distant.inverse[12] = -100.;
        distant.blend = 20.;
        for point in [[0., 0., 0.], [0.8, 0., 0.], [0., 0.5, 0.]] {
            close(
                field(&[solid, cutter], point).0,
                field(&[solid, distant, cutter], point).0,
            );
        }
    }

    #[test]
    fn sdf_hard_slice_sides_are_complementary_without_changing_additive_blends() {
        let mut a = translated(primitive(0), -0.55, 1.);
        a.blend = 0.4;
        let mut b = translated(primitive(0), 0.55, 1.);
        b.blend = 0.3;
        let mut outside = translated(primitive(9), 0.35, 0.65);
        outside.blend = 100.; // Explicit hard operation ignores blend.
        let mut inside = outside;
        inside.operation = 4;
        for point in [
            [0., 0., 0.],
            [0.35, 0., 0.],
            [-0.9, 0.4, 0.],
            [1.3, 0., 0.],
            [3., 0., 0.],
        ] {
            let original = field(&[a, b], point).0;
            let negative = field(&[a, b, outside], point).0;
            let positive = field(&[a, b, inside], point).0;
            assert_eq!(negative.min(positive) < 0., original < 0.);
            if original < 0. && outside.distance(point).abs() > 1e-5 {
                assert_ne!(
                    negative < 0.,
                    positive < 0.,
                    "exactly one side keeps each original interior point"
                );
            }
        }
        let point = [-0.3, 0., 0.];
        close(outside.distance(point), 0.);
        close(field(&[a, b, outside], point).0, 0.);
        close(field(&[a, b, inside], point).0, 0.);
        assert!(
            field(&[a, b], point).0 < 0.,
            "the seam cuts through the original blended solid"
        );

        // A prior soft intersection must be completed before either hard cut.
        // At this cut boundary the clip lies only .05 inside its own surface;
        // applying it after the hard outside cut would round the seam away.
        let mut clip = translated(primitive(6), 0.8, 1.15);
        clip.blend = 0.25;
        assert!(field(&[a, b, clip], point).0 < 0.);
        close(field(&[a, b, clip, outside], point).0, 0.);
        close(field(&[a, b, clip, inside], point).0, 0.);
        for point in [
            [-0.31, 0., 0.],
            [-0.29, 0., 0.],
            [0., 0.3, 0.],
            [1.3, 0., 0.],
        ] {
            let original = field(&[a, b, clip], point).0;
            let negative = field(&[outside, a, clip, b], point).0;
            let positive = field(&[inside, a, clip, b], point).0;
            assert_eq!(negative.min(positive) < 0., original < 0.);
        }
    }

    #[test]
    fn sdf_inverse_world_frame_supports_rotation_nonuniform_scale_mirrors_and_shear() {
        let mut p = primitive(0);
        // World x radius2, y radius.5, z radius1, translated to (3,4,5).
        p.inverse = [
            0.5, 0., 0., 0., 0., 2., 0., 0., 0., 0., 1., 0., -1.5, -8., -5., 1.,
        ];
        p.scale = 0.5;
        close(p.distance([5., 4., 5.]), 0.);
        close(p.distance([3., 4.5, 5.]), 0.);
        close(p.distance([3., 4., 6.]), 0.);
        close(p.distance([3., 4., 5.]), -0.5);
        p.inverse = [
            0., 0., -1., 0., 0., 1., 0., 0., -1., 0., 0., 0., 0., 0., 0., 1.,
        ];
        close(p.distance([1., 0., 0.]), 0.);
        close(p.distance([0., 0., 1.]), 0.);
        p.inverse = [
            1., 0., 0., 0., -1., 1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1.,
        ];
        close(p.distance([1., 1., 0.]), 0.);
        assert!(p.distance([0., 1., 0.]) > 0.);
    }

    fn verify(objects: &[Primitive], bounds: [f32; 6], step: f32) -> Vec<f32> {
        let data = mesh(objects, bounds, step, &[]).unwrap();
        verify_closed(&data);
        for tri in data.as_chunks::<21>().0 {
            for vertex in tri.as_chunks::<7>().0 {
                assert!(field(objects, [vertex[0], vertex[1], vertex[2]]).0.abs() < step * 0.8);
                assert!(vertex[6] >= 0. && vertex[6] < objects.len() as f32);
                assert_eq!(vertex[6], tri[6], "one owner for the whole triangle");
            }
        }
        data
    }

    // The same checks prove closed, outward STL topology for both field sources.
    fn verify_closed(data: &[f32]) -> f32 {
        assert!(!data.is_empty());
        assert_eq!(data.len() % 21, 0);
        let key = |p: &[f32]| -> [u32; 3] {
            [0, 1, 2].map(|i| if p[i] == 0. { 0 } else { p[i].to_bits() })
        };
        let mut edges = BTreeMap::new();
        let mut volume6 = 0.;
        for tri in data.as_chunks::<21>().0 {
            let a = [tri[0], tri[1], tri[2]];
            let b = [tri[7], tri[8], tri[9]];
            let c = [tri[14], tri[15], tri[16]];
            let face = cross(sub(b, a), sub(c, a));
            assert!(dot(face, face) > 0.);
            volume6 += dot(a, cross(b, c));
            for vertex in tri.as_chunks::<7>().0 {
                assert!(vertex.iter().all(|v| v.is_finite()));
                close(
                    dot(
                        [vertex[3], vertex[4], vertex[5]],
                        [vertex[3], vertex[4], vertex[5]],
                    ),
                    1.,
                );
            }
            for (a, b) in [(key(&a), key(&b)), (key(&b), key(&c)), (key(&c), key(&a))] {
                assert_ne!(a, b);
                let edge = if a < b { (a, b) } else { (b, a) };
                let value = edges.entry(edge).or_insert((0, 0));
                value.0 += 1;
                value.1 += if a < b { 1 } else { -1 };
            }
        }
        let bad: Vec<_> = edges
            .iter()
            .filter(|(_, value)| **value != (2, 0))
            .take(5)
            .collect();
        assert!(
            bad.is_empty(),
            "mesh is not closed and consistently wound: {bad:?}"
        );
        // Consistent closed edges plus a positive signed volume establish
        // outward orientation, including the cells surrounding sharp creases.
        assert!(volume6 > 0., "inside-out surface");
        volume6 / 6.
    }

    /// Edges whose two triangles fold back onto each other: an edge of a
    /// hundredth of `step` or more whose opposite corners lie within a weld
    /// (a ten-thousandth of `step`) of each other, so the pair is a fin of
    /// no volume that any weld turns into a repeated triangle on an edge
    /// with four. (The mesher's specks beside a lattice node, all far
    /// smaller than that edge, are not counted.)
    fn fins(data: &[f32], step: f32) -> usize {
        let key = |p: &[f32]| -> [u32; 3] {
            [0, 1, 2].map(|i| if p[i] == 0. { 0 } else { p[i].to_bits() })
        };
        // Each edge's length and the corners opposite it.
        type Edge = ([u32; 3], [u32; 3]);
        let mut opposite: BTreeMap<Edge, (f32, Vec<Point>)> = BTreeMap::new();
        for tri in data.as_chunks::<21>().0 {
            let c = tri.as_chunks::<7>().0;
            for i in 0..3 {
                let (p, q, o) = (c[i], c[(i + 1) % 3], c[(i + 2) % 3]);
                let (a, b) = (key(&p), key(&q));
                let length = dot(
                    sub([p[0], p[1], p[2]], [q[0], q[1], q[2]]),
                    sub([p[0], p[1], p[2]], [q[0], q[1], q[2]]),
                )
                .sqrt();
                let edge = if a < b { (a, b) } else { (b, a) };
                let entry = opposite.entry(edge).or_insert((length, Vec::new()));
                entry.1.push([o[0], o[1], o[2]]);
            }
        }
        let apart = step * 1e-4;
        opposite
            .values()
            .filter(|(length, list)| {
                *length >= step * 0.01
                    && list.iter().enumerate().any(|(i, p)| {
                        list[i + 1..]
                            .iter()
                            .any(|q| dot(sub(*p, *q), sub(*p, *q)).sqrt() < apart)
                    })
            })
            .count()
    }

    #[test]
    fn neighbouring_crease_points_never_fold_back_on_each_other() {
        // Two cells beside one crease each put their crease point at the
        // same place (or a hair apart), and their fans met back to back
        // across the edge between them: a fin that left the mesh unclosed by
        // its positions, or, welded, an edge with four triangles. Found by a
        // random search: an L-shaped polygon hollowed by a shell and cut by
        // a cone, and a lone polygon.
        static CONTOUR: [[f32; 2]; 6] = [
            [-1., -1.],
            [1., -1.],
            [1., 0.],
            [0., 0.],
            [0., 1.],
            [-1., 1.],
        ];
        let polygon = |blend: f32, scale: f32, bevel: f32, inverse: [f32; 16]| {
            let mut p = parameterized(5);
            p.contour = &CONTOUR;
            p.blend = blend;
            p.scale = scale;
            p.parameters[8] = bevel;
            p.inverse = inverse;
            p
        };
        let mut shelled = polygon(
            0.3456269,
            0.90648466,
            0.,
            [
                -0.79308015,
                0.49195012,
                0.58819777,
                0.,
                0.39513576,
                0.987397,
                -0.29305735,
                0.,
                -0.65716,
                0.,
                -0.88606346,
                0.,
                -0.47105688,
                -0.12339912,
                1.0238242,
                1.,
            ],
        );
        shelled.scope = 1;
        let mut cone = parameterized(2);
        cone.operation = 1;
        cone.blend = 0.19787805;
        cone.scale = 0.3636809;
        cone.parameters[4] = 0.037888706;
        cone.parameters[5] = 0.7402583;
        cone.parameters[8] = 0.078093536;
        cone.inverse = [
            0.44497195, -2.6428673, 0.614736, 0., 1.5496523, 0.75888103, 2.14087, 0., -2.2273808,
            0., 1.6122725, 0., 0.32259345, -2.8060136, -1.4416549, 1.,
        ];
        let shell = crate::scope::Assembly {
            bit: 1,
            scope: 0,
            operation: crate::scope::SHELL,
            blend: 0.29734066,
        };
        let lone = polygon(
            0.25598538,
            0.5356334,
            0.12811391,
            [
                -1.4996227,
                -0.9184745,
                -0.62692386,
                0.,
                0.8474045,
                -1.6253928,
                0.35426122,
                0.,
                -0.7200934,
                0.,
                1.7224873,
                0.,
                -0.08548354,
                -1.396971,
                -0.78643036,
                1.,
            ],
        );
        let step = 0.09;
        let bounds = [
            -3. - 0.071 * step,
            -3. - 0.113 * step,
            -3. - 0.137 * step,
            3. - 0.071 * step,
            3. - 0.113 * step,
            3. - 0.137 * step,
        ];
        for (objects, assemblies) in [(vec![lone], vec![]), (vec![shelled, cone], vec![shell])] {
            let data = mesh_with(&objects, bounds, step, true, &assemblies).unwrap();
            assert_eq!(fins(&data, step), 0, "crease fans fold back on each other");
            verify_closed(&data);
        }
    }

    fn samples(dims: [usize; 3], bounds: [f32; 6], sample: impl Fn(Point) -> f32) -> Vec<f32> {
        let mut values = Vec::new();
        for z in 0..dims[2] {
            for y in 0..dims[1] {
                for x in 0..dims[0] {
                    let indices = [x, y, z];
                    let point = [0, 1, 2].map(|axis| {
                        bounds[axis]
                            + indices[axis] as f32 * (bounds[axis + 3] - bounds[axis])
                                / (dims[axis] - 1) as f32
                    });
                    values.push(sample(point));
                }
            }
        }
        values
    }

    #[test]
    fn sampled_field_trilinear_interpolation_preserves_affine_values_and_gradient() {
        let dims = [5, 7, 4];
        let bounds = [-2., -3., -1., 2., 3., 2.];
        let values = samples(dims, bounds, |p| p[0] + 2. * p[1] - 3. * p[2]);
        let field = SampledField {
            values: &values,
            dims,
            bounds,
        };
        let point = [0.25, -0.375, 0.75];
        close(field.sample(point).0, -2.75);
        assert_eq!(field.sample(point).1, 0);
        let normal = gradient(&|p| field.sample(p), point, 0.01);
        for (actual, expected) in normal.into_iter().zip([1., 2., -3.]) {
            assert!((actual - expected).abs() < 0.0001);
        }
    }

    #[test]
    fn sampled_sphere_and_box_are_closed_with_finite_normals_and_zero_owner() {
        let dims = [29; 3];
        let bounds = [-1.4, -1.4, -1.4, 1.4, 1.4, 1.4];
        for kind in [0, 1] {
            let shape = primitive(kind);
            let values = samples(dims, bounds, |p| shape.distance(p));
            let data = mesh_samples(&values, dims, bounds).unwrap();
            let volume = verify_closed(&data);
            assert!(data.as_chunks::<7>().0.iter().all(|p| p[6] == 0.));
            let expected = if kind == 0 {
                4. * std::f32::consts::PI / 3.
            } else {
                8. / 3.0_f32.sqrt().powi(3)
            };
            assert!((volume - expected).abs() < expected * 0.04);
        }
    }

    #[test]
    fn evaluated_field_scale_then_world_boolean_cut_preserves_dimensions_and_cut_plane() {
        // A 10 x 8 x 6 source after an existing Field scale of 0.5 has these
        // half extents. Then a world-space cutter removes everything at X > 1.5.
        let dims = [49, 41, 33];
        let bounds = [-3., -2.5, -2., 3., 2.5, 2.];
        let values = samples(dims, bounds, |p| {
            let q = [p[0].abs() - 2.5, p[1].abs() - 2., p[2].abs() - 1.5];
            let outside = q.map(|v| v.max(0.));
            let box_distance = dot(outside, outside).sqrt() + q[0].max(q[1]).max(q[2]).min(0.);
            box_distance.max(p[0] - 1.5)
        });
        let data = mesh_samples(&values, dims, bounds).unwrap();
        let volume = verify_closed(&data);
        // Linear cell interpolation slightly rounds sharp edges at this voxel
        // size, while the overall dimensions and cutter plane stay exact.
        assert!((volume - 48.).abs() < 48. * 0.01, "volume: {volume}");
        let mut actual = [f32::INFINITY; 6];
        actual[3..].fill(f32::NEG_INFINITY);
        let mut cut_area = 0.;
        for tri in data.as_chunks::<21>().0 {
            for vertex in tri.as_chunks::<7>().0 {
                for axis in 0..3 {
                    actual[axis] = actual[axis].min(vertex[axis]);
                    actual[axis + 3] = actual[axis + 3].max(vertex[axis]);
                }
            }
            if [tri[0], tri[7], tri[14]]
                .iter()
                .all(|x| (*x - 1.5).abs() < 1e-6)
            {
                let face = cross(
                    sub([tri[7], tri[8], tri[9]], [tri[0], tri[1], tri[2]]),
                    sub([tri[14], tri[15], tri[16]], [tri[0], tri[1], tri[2]]),
                );
                assert!(face[0] > 0., "cut cap faces the removed half-space");
                cut_area += face[0] * 0.5;
            }
        }
        for (actual, expected) in actual.into_iter().zip([-2.5, -2., -1.5, 1.5, 2., 1.5]) {
            close(actual, expected);
        }
        // The flat cap covers the cut apart from the <= one-voxel rim where
        // marching tetrahedra interpolate between the two intersecting planes.
        assert!(
            cut_area > 12. - 14. * 0.125 && cut_area <= 12.,
            "cut area: {cut_area}"
        );
    }

    #[test]
    fn sampled_field_rejects_bad_dimensions_values_and_memory_budgets() {
        let bounds = [-1., -1., -1., 1., 1., 1.];
        for dims in [[1, 2, 2], [2, 0, 2], [usize::MAX, 2, 2], [202; 3]] {
            assert!(sampled_count(dims, bounds).is_none());
        }
        assert!(sampled_count([2; 3], [0.; 6]).is_none());
        assert!(sampled_count([2; 3], [0., 0., 0., f32::INFINITY, 1., 1.]).is_none());
        assert!(mesh_samples(&[1.; 7], [2; 3], bounds).is_none());
        for bad in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
            let mut values = [1.; 8];
            values[4] = bad;
            assert!(mesh_samples(&values, [2; 3], bounds).is_none());
        }
        assert!(mesh_samples(&[1.; 8], [2; 3], bounds).unwrap().is_empty());
        assert!(mesh_samples(&[0.; 8], [2; 3], bounds).unwrap().is_empty());
    }

    #[test]
    fn sampled_fields_can_exceed_the_analytic_budget_without_changing_primitive_limits() {
        let dims = [169, 165, 149];
        let bounds = [0., 0., 0., 168., 164., 148.];
        let count = sampled_count(dims, bounds).unwrap();
        assert_eq!(count, 4_154_865);
        assert!(mesh(&[primitive(0)], bounds, 1., &[]).is_none());
        let values = vec![1.; count];
        assert!(mesh_samples(&values, dims, bounds).unwrap().is_empty());
        assert!(values.iter().all(|value| *value == 1.));
        // These checks reject before trying to allocate or dereference a grid.
        assert!(sampled_count([201; 3], bounds).is_some()); // Exactly eight million cells.
        assert!(sampled_count([202; 3], bounds).is_none());
        assert!(sampled_count([usize::MAX, usize::MAX, 2], bounds).is_none());
    }

    #[test]
    fn triangle_output_budget_is_checked_before_growing_the_result() {
        let vertices = [[0., 0., 0.], [1., 0., 0.], [0., 1., 0.]].map(|position| Vertex {
            position,
            normal: [0., 0., 1.],
        });
        let mut output = Vec::new();
        let owner = |_| 0;
        assert!(triangle(&mut output, &owner, vertices, [0., 0., 1.], 20).is_none());
        assert!(output.is_empty());
        assert!(triangle(&mut output, &owner, vertices, [0., 0., 1.], 21).is_some());
        let previous = output.clone();
        assert!(triangle(&mut output, &owner, vertices, [0., 0., 1.], 41).is_none());
        assert_eq!(output, previous);
    }

    #[test]
    fn sdf_meshes_are_closed_outward_and_have_finite_unit_gradient_normals() {
        for kind in 0..3 {
            verify(&[primitive(kind)], [-1.3, -1.3, -1.3, 1.3, 1.3, 1.3], 0.12);
        }
        let mut a = primitive(0);
        a.inverse[12] = 0.85;
        a.blend = 0.4;
        let mut b = primitive(0);
        b.inverse[12] = -0.85;
        b.blend = 0.4;
        let data = verify(&[a, b], [-2.2, -1.3, -1.3, 2.2, 1.3, 1.3], 0.13);
        assert!(data.as_chunks::<7>().0.iter().any(|v| v[6] == 0.));
        assert!(data.as_chunks::<7>().0.iter().any(|v| v[6] == 1.));
    }

    #[test]
    fn sdf_boolean_and_slice_meshes_are_closed_with_correct_cavity_orientation() {
        let source = primitive(0);
        for operation in [1, 2, 3, 4] {
            let cutter = translated(primitive(operation * 3), 0.6, 0.75);
            let data = verify(&[source, cutter], [-1.3, -1.3, -1.3, 1.4, 1.3, 1.3], 0.11);
            assert!(data.as_chunks::<7>().0.iter().all(|v| v[6] == 0.));
        }
        let mut source = source;
        source.blend = 0.2;
        for operation in [1, 2] {
            let cutter = translated(primitive(operation * 3), 0.6, 0.75);
            verify(&[source, cutter], [-1.3, -1.3, -1.3, 1.4, 1.3, 1.3], 0.11);
        }
    }

    #[test]
    fn sdf_empty_boolean_results_are_valid_empty_meshes() {
        let limits = [-1.3, -1.3, -1.3, 1.3, 1.3, 1.3];
        assert!(mesh(&[primitive(3)], limits, 0.2, &[]).unwrap().is_empty());
        assert!(mesh(&[primitive(6)], limits, 0.2, &[]).unwrap().is_empty());
        let cover = translated(primitive(3), 0., 2.);
        assert!(mesh(&[primitive(0), cover], limits, 0.2, &[])
            .unwrap()
            .is_empty());
        let disjoint = translated(primitive(6), 4., 1.);
        assert!(mesh(&[primitive(0), disjoint], limits, 0.2, &[])
            .unwrap()
            .is_empty());
    }

    #[test]
    fn sdf_zero_grid_nodes_and_tiny_large_scales_remain_finite() {
        verify(
            &[primitive(0)],
            [-1.25, -1.25, -1.25, 1.25, 1.25, 1.25],
            0.25,
        );
        for scale in [0.001, 1000.] {
            let mut p = primitive(2);
            p.scale = scale;
            p.inverse[0] = 1. / scale;
            p.inverse[5] = 1. / scale;
            p.inverse[10] = 1. / scale;
            let data = verify(
                &[p],
                [
                    -1.3 * scale,
                    -1.3 * scale,
                    -1.3 * scale,
                    1.3 * scale,
                    1.3 * scale,
                    1.3 * scale,
                ],
                0.15 * scale,
            );
            assert!(!data.is_empty());
        }
    }

    #[test]
    fn sdf_invalid_inputs_are_rejected_and_wasm_buffers_allocate_build_and_free() {
        assert!(mesh(&[], [-1.; 6], 0.1, &[]).is_none());
        assert!(
            mesh(&[primitive(0)], [-2., -2., -2., 2., 2., 2.], 0.001, &[]).is_none(),
            "budget guard"
        );
        assert!(mesh(&[primitive(0)], [0., 0., 0., 1., 1., 1.], 0., &[]).is_none());
        assert!(mesh(&[primitive(0)], [0., 0., 0., f32::NAN, 1., 1.], 0.1, &[]).is_none());
        assert!(sdf_alloc(0).is_null());
        assert!(sdf_alloc(MAX_SAMPLED_FLOATS + 1).is_null());
        let shape = parameterized(4);
        let mut row = [0.; SHAPE_RECORD];
        row[0] = 4.;
        row[2] = 1.;
        row[3..19].copy_from_slice(&shape.inverse);
        row[19..29].copy_from_slice(&shape.parameters);
        assert!(Primitive::read_shape(&row, &[]).is_some());
        row[30] = 3.;
        assert!(Primitive::read_shape(&row, &[]).is_none());
        row[30] = 0.;
        row[19] = f32::NAN;
        assert!(Primitive::read_shape(&row, &[]).is_none());
        row[19] = shape.parameters[0];
        unsafe {
            let bounds = [-1.3, -1.3, -1.3, 1.3, 1.3, 1.3];
            assert!(
                sdf_build_shapes(row.as_ptr(), 1, std::ptr::null(), 1, bounds.as_ptr(), 0.13)
                    .is_null()
            );
            assert_eq!(sdf_result_status(), 1);
            assert!(sdf_build_shapes(
                row.as_ptr(),
                1,
                std::ptr::null(),
                131073,
                bounds.as_ptr(),
                0.13
            )
            .is_null());
            let result =
                sdf_build_shapes(row.as_ptr(), 1, std::ptr::null(), 0, bounds.as_ptr(), 0.13);
            assert!(!result.is_null());
            assert_eq!(sdf_result_status(), 0);
            let count = sdf_result_count();
            assert!(count > 0 && count.is_multiple_of(21));
            sdf_result_free(result, count);
            row[0] = 5.;
            row[30] = 3.;
            assert!(
                sdf_build_shapes(row.as_ptr(), 1, std::ptr::null(), 0, bounds.as_ptr(), 0.13)
                    .is_null()
            );
            assert_eq!(sdf_result_status(), 1);
            let contour = [-1., -1., 1., -1., 0., 1.];
            let result =
                sdf_build_shapes(row.as_ptr(), 1, contour.as_ptr(), 3, bounds.as_ptr(), 0.13);
            assert!(!result.is_null());
            assert_eq!(sdf_result_status(), 0);
            sdf_result_free(result, sdf_result_count());
        }
        unsafe {
            assert!(sdf_build(std::ptr::null(), 1, std::ptr::null(), 0.1).is_null());
            assert_eq!(sdf_result_count(), 0);
            assert_eq!(sdf_result_status(), 1);
            let input = sdf_alloc(19);
            let bounds = sdf_alloc(6);
            let p = primitive(0);
            let row = std::slice::from_raw_parts_mut(input, 19);
            row[0] = 0.;
            row[1] = 0.25;
            row[2] = 1.;
            row[3..].copy_from_slice(&p.inverse);
            std::slice::from_raw_parts_mut(bounds, 6)
                .copy_from_slice(&[-1.3, -1.3, -1.3, 1.3, 1.3, 1.3]);
            let result = sdf_build(input, 1, bounds, 0.13);
            let count = sdf_result_count();
            assert!(!result.is_null());
            assert_eq!(sdf_result_status(), 0);
            assert!(count > 0);
            assert_eq!(count % 21, 0);
            assert!(std::slice::from_raw_parts(result, count)
                .iter()
                .all(|v| v.is_finite()));
            sdf_result_free(result, count);
            // No positive input is a valid empty result, not a failed build.
            *input = 3.;
            assert!(sdf_build(input, 1, bounds, 0.13).is_null());
            assert_eq!(sdf_result_count(), 0);
            assert_eq!(sdf_result_status(), 0);
            *input = 99.;
            assert!(sdf_build(input, 1, bounds, 0.13).is_null());
            assert_eq!(sdf_result_count(), 0);
            assert_eq!(sdf_result_status(), 1);
            sdf_free(input, 19);
            let values = samples([15; 3], [-1.3, -1.3, -1.3, 1.3, 1.3, 1.3], |p| {
                primitive(0).distance(p)
            });
            let sampled = sdf_mesh_samples(values.as_ptr(), 15, 15, 15, bounds);
            let count = sdf_result_count();
            assert!(!sampled.is_null());
            assert_eq!(sdf_result_status(), 0);
            verify_closed(std::slice::from_raw_parts(sampled, count));
            sdf_result_free(sampled, count);
            // Invalid dimensions fail before reading an oversized input slice.
            assert!(sdf_mesh_samples(values.as_ptr(), usize::MAX, 2, 2, bounds).is_null());
            assert_eq!(sdf_result_status(), 1);
            assert_eq!(sdf_result_count(), 0);
            assert!(sdf_mesh_samples(std::ptr::null(), 2, 2, 2, bounds).is_null());
            assert_eq!(sdf_result_status(), 1);
            let empty = [1.; 8];
            assert!(sdf_mesh_samples(empty.as_ptr(), 2, 2, 2, bounds).is_null());
            assert_eq!(sdf_result_status(), 0);
            assert_eq!(sdf_result_count(), 0);
            let invalid = [f32::NAN; 8];
            assert!(sdf_mesh_samples(invalid.as_ptr(), 2, 2, 2, bounds).is_null());
            assert_eq!(sdf_result_status(), 1);
            sdf_free(bounds, 6);
        }
    }

    // A polygon's points and handles lie within ±1000 of its origin
    // (src/sdf-primitives.ts validateContour), and its curve between two of
    // them reaches up to three quarters of a handle further out: from (900, 0)
    // with its handle out at (900, 0) to (900, 100) with its handle in at
    // (900, 0), the sampled outline reaches 1575. Its records take it; what
    // lies beyond any such outline, or is not a number, they still refuse.
    #[test]
    fn a_polygon_outline_is_read_as_far_as_its_handles_reach() {
        let mut row = [0f32; SHAPE_RECORD];
        row[0] = 5.;
        // Its own space is the records' frame a thousand times over.
        row[2] = 0.001;
        for i in 0..3 {
            row[3 + i * 5] = 1000.;
        }
        row[18] = 1.;
        row[19..29].copy_from_slice(&default_parameters(5));
        row[21] = 100.;
        row[30] = 4.;
        let outline = [900., 0., 1575., 50., 900., 100., -900., 50.];
        let bounds = [-0.95, -0.1, -0.05, 1.625, 0.1, 0.15];
        unsafe {
            let objects =
                read_shapes(row.as_ptr(), 1, outline.as_ptr(), 4).expect("the records are read");
            assert!(objects[0].distance([1.4, 0., 0.05]) < 0.);
            assert!(objects[0].distance([1.6, 0., 0.05]) > 0.);
            let expected = mesh(&objects, bounds, 0.025, &[]).expect("it meshes");
            let built =
                sdf_build_shapes(row.as_ptr(), 1, outline.as_ptr(), 4, bounds.as_ptr(), 0.025);
            assert!(!built.is_null());
            assert_eq!(std::slice::from_raw_parts(built, expected.len()), expected);
            sdf_result_free(built, expected.len());
            for far in [2000.5, f32::NAN, f32::INFINITY] {
                let mut beyond = outline;
                beyond[2] = far;
                assert!(read_shapes(row.as_ptr(), 1, beyond.as_ptr(), 4).is_none());
                assert!(sdf_build_shapes(
                    row.as_ptr(),
                    1,
                    beyond.as_ptr(),
                    4,
                    bounds.as_ptr(),
                    0.025
                )
                .is_null());
            }
        }
    }
}
