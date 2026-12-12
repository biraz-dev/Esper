//! Verify an added hexahedral layer occupies clear space.
use crate::hexahedron::{cross, dot, sub};
use crate::HEX_FACES;

type Point = [f64; 3];
type Cell = [u32; 8];

pub(super) fn clear(positions: &[Point], cells: &[Cell], layer: &[Cell]) -> bool {
    clear_sweep(positions, cells, layer, true)
}

/// Docking joins just the selected pair of patches. A separate cell inside
/// the last sliver of the gap must never be mistaken for another flush join.
pub(super) fn clear_dock(positions: &[Point], cells: &[Cell], layer: &[Cell]) -> bool {
    clear_sweep(positions, cells, layer, false)
}

fn clear_sweep(
    positions: &[Point],
    cells: &[Cell],
    layer: &[Cell],
    join_flush_sides: bool,
) -> bool {
    for (i, cell) in layer.iter().enumerate() {
        let shape = cell.map(|id| positions[id as usize]);
        // A fully seated chart has no sweep. Its four warped control points
        // can still enclose a finite convex volume.
        if !join_flush_sides && shape[..4] == shape[4..] {
            continue;
        }
        let sides = HEX_FACES.map(|q| q.map(|s| cell[s]));
        for old in cells.iter().chain(&layer[..i]) {
            let other = old.map(|id| positions[id as usize]);
            if !join_flush_sides && other[..4] == other[4..] {
                continue;
            }
            // Most pairs are separated or just touching on a world axis.
            if (0..3).any(|axis| {
                let bounds = |c: &[Point; 8]| {
                    c.iter()
                        .fold([f64::INFINITY, f64::NEG_INFINITY], |[lo, hi], p| {
                            [lo.min(p[axis]), hi.max(p[axis])]
                        })
                };
                let [a, b] = bounds(&shape);
                let [x, y] = bounds(&other);
                b <= x || y <= a
            }) {
                continue;
            }
            if !occupies_gap(&shape, &other) {
                continue;
            }
            // Warped conforming faces can have overlapping convex envelopes.
            // Full matching interfaces also permit the small snap that will
            // join their controls. A partial intersection is an obstruction.
            if !HEX_FACES.iter().any(|q| {
                let face = q.map(|s| old[s]);
                sides.iter().any(|&side| {
                    side.iter().all(|v| face.contains(v))
                        || (join_flush_sides
                            && super::flush_corners(positions, side, face).is_some())
                })
            }) {
                return false;
            }
        }
    }
    true
}

// Test whether the convex envelopes have an interior overlap. Normals of
// vertex triples include every hull facet, and cross products of corner
// segments include every pair of hull edges. Shared edges and tangencies
// leave the open gap clear.
fn occupies_gap(a: &[Point; 8], b: &[Point; 8]) -> bool {
    let anchor = a[0];
    let (a, b) = (a.map(|p| sub(p, anchor)), b.map(|p| sub(p, anchor)));
    let scale = [&a, &b]
        .into_iter()
        .map(|c| {
            (0..8)
                .flat_map(|i| {
                    [1, 2, 4].map(move |bit| {
                        let d = sub(c[i], c[i ^ bit]);
                        dot(d, d).sqrt()
                    })
                })
                .fold(f64::INFINITY, f64::min)
        })
        .fold(f64::INFINITY, f64::min);
    let sep = |axis: Point| {
        let magnitude = dot(axis, axis).sqrt();
        if magnitude == 0. {
            return false;
        }
        let interval = |c: &[Point; 8]| {
            c.iter()
                .map(|&p| dot(axis, p))
                .fold([f64::INFINITY, f64::NEG_INFINITY], |[lo, hi], v| {
                    [lo.min(v), hi.max(v)]
                })
        };
        let (x, y) = (interval(&a), interval(&b));
        x[1].min(y[1]) - x[0].max(y[0]) <= 1e-9 * scale * magnitude
    };
    if [[1., 0., 0.], [0., 1., 0.], [0., 0., 1.]]
        .into_iter()
        .any(sep)
    {
        return false;
    }
    for c in [&a, &b] {
        for i in 0..8 {
            for j in i + 1..8 {
                for k in j + 1..8 {
                    if sep(cross(sub(c[j], c[i]), sub(c[k], c[i]))) {
                        return false;
                    }
                }
            }
        }
    }
    let segments = |c: &[Point; 8]| {
        (0..8)
            .flat_map(|i| (i + 1..8).map(move |j| sub(c[j], c[i])))
            .collect::<Vec<_>>()
    };
    let other = segments(&b);
    !segments(&a)
        .into_iter()
        .any(|u| other.iter().any(|&v| sep(cross(u, v))))
}
