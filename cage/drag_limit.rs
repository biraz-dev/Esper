//! Find the local tangent of a hexahedron's admissible translations in the
//! artist's drag plane. This uses the same corner, support-plane and interior
//! tests as the edit itself, including on twisted or nonuniform cells.

// Drag Limits is a candidate for removal. Keep it off by default for now.
// See README.md for shared checks and file compatibility to preserve if removed.
use super::Point;
use crate::hexahedron::{cross, dot, sub};
use crate::validate_cell;

fn unit(p: Point) -> Option<Point> {
    let length = dot(p, p).sqrt();
    (length.is_finite() && length > 0.).then(|| p.map(|v| v / length))
}

/// Project the unconsumed part of a free translation along the first limit
/// of this cell. The eight positions are the last accepted pose. The caller
/// verifies the projected step against its full cage before accepting it.
pub fn slide_at_cell_limit(
    positions: &[Point; 8],
    weights: &[f64; 8],
    remaining: Point,
    plane: Point,
) -> Option<Point> {
    let plane = unit(plane)?;
    let planar: Point = std::array::from_fn(|k| remaining[k] - plane[k] * dot(remaining, plane));
    let forward = unit(planar)?;
    let side = cross(plane, forward);
    let scale = (0..8)
        .flat_map(|i| {
            [1, 2, 4].map(move |bit| {
                let edge = sub(positions[i], positions[i ^ bit]);
                dot(edge, edge)
            })
        })
        .fold(0_f64, f64::max)
        .sqrt();
    let w0 = weights.iter().copied().fold(f64::INFINITY, f64::min);
    let spread = weights.iter().copied().fold(f64::NEG_INFINITY, f64::max) - w0;
    if !scale.is_finite() || scale <= 0. || spread <= 0. {
        return None;
    }
    let rest = positions.map(|p| sub(p, positions[0]).map(|d| d / scale));
    let relative = weights.map(|w| (w - w0) / spread);
    let valid = |along: f64, across: f64| {
        let pose = std::array::from_fn(|i| {
            std::array::from_fn(|k| {
                rest[i][k] + relative[i] * (forward[k] * along + side[k] * across)
            })
        });
        validate_cell(&pose).is_ok()
    };
    // Refine locally even if the pointer sampler already stopped within a
    // fraction of a pixel. Its screen tolerance can span a thin cell.
    let reach = dot(planar, forward) * spread / scale;
    let mut high = reach.min(0.001);
    let mut low = 0.;
    if high <= 1e-12 || !valid(0., 0.) {
        return None;
    }
    while valid(high, 0.) {
        if high >= reach {
            return None;
        }
        low = high;
        high = (high * 2.).min(reach);
    }
    for _ in 0..15 {
        let mid = (high + low) * 0.5;
        if valid(mid, 0.) {
            low = mid;
        } else {
            high = mid;
        }
    }
    let mut radius = reach.min(0.001);
    while !valid(low - radius, 0.) {
        radius *= 0.25;
        if radius <= 1e-10 {
            return None;
        }
    }
    // Locate both boundary rays on a small circle in the drag plane.
    // The ray with a positive forward component retains the artist's
    // sideways travel. A head-on pull has no tangential component.
    let mut best: Option<Point> = None;
    let mut best_gain = 0.002;
    for sign in [-1., 1.] {
        let mut inside = std::f64::consts::PI;
        let mut outside = 0.;
        for _ in 0..12 {
            let angle = (inside + outside) * 0.5;
            if valid(low + radius * angle.cos(), sign * radius * angle.sin()) {
                inside = angle;
            } else {
                outside = angle;
            }
        }
        let (s, c) = inside.sin_cos();
        if c > best_gain {
            let length = dot(planar, forward) * c;
            best = Some(std::array::from_fn(|k| {
                length * (c * forward[k] + sign * s * side[k])
            }));
            best_gain = c;
        }
    }
    let tangent = best?;
    // A second limit can cut the tangent short, particularly on a skewed
    // corner. The editor can already correct a full-length step by up to
    // one quarter of its length. Only search for shorter steps if that fails.
    let length = dot(tangent, tangent).sqrt();
    let away = unit(sub(tangent, planar))?;
    let feasible = |delta: Point| {
        let pose = std::array::from_fn(|i| {
            std::array::from_fn(|k| positions[i][k] + weights[i] * delta[k])
        });
        validate_cell(&pose).is_ok()
    };
    let step = |slope: f64| std::array::from_fn(|k| tangent[k] + away[k] * (slope * length));
    // Match the full-span corrections in slideAtLimit (initial retreat
    // 0.06 of the 0.25 budget, tripled until the cap).
    if feasible(tangent)
        || [0.25, 0.135, 0.045, 0.015]
            .iter()
            .any(|&s| feasible(step(s)))
    {
        return Some(tangent);
    }

    // Among the shortened tangent and a few gently backed-off directions,
    // prefer the closest legal point to the pointer. This also prevents a
    // glancing drag from drifting backward along a second obstruction.
    let mut result = tangent;
    let mut best_error = dot(planar, planar);
    for slope in [0., 0.0625, 0.125, 0.25] {
        let direction: Point = step(slope);
        let projection = dot(planar, direction) / dot(direction, direction);
        if projection <= 0. {
            continue;
        }
        let mut lo = 0.;
        let mut hi = projection.min(1.);
        for _ in 0..12 {
            let mid = (lo + hi) * 0.5;
            if feasible(direction.map(|v| v * mid)) {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        let delta = direction.map(|v| v * lo);
        let error = sub(planar, delta);
        let squared = dot(error, error);
        if squared < best_error {
            best_error = squared;
            result = if slope == 0. { tangent } else { delta };
        }
    }
    // A warped cell can have disjoint intervals of legal motion. Keep the
    // original drag fallback if this route crosses another obstruction.
    if result != tangent && (1..8).any(|i| !feasible(result.map(|v| v * i as f64 / 8.))) {
        return Some(tangent);
    }
    Some(result)
}

#[cfg(target_arch = "wasm32")]
mod wasm {
    use super::*;
    use std::cell::RefCell;
    thread_local! { static INPUT: RefCell<[[f64; 4]; 8]> = const { RefCell::new([[0.; 4]; 8]) }; }
    #[no_mangle]
    pub extern "C" fn transform_slide_input() -> *mut f64 {
        INPUT.with_borrow_mut(|rows| rows.as_mut_ptr().cast())
    }
    #[no_mangle]
    pub extern "C" fn transform_slide(x: f64, y: f64, z: f64, nx: f64, ny: f64, nz: f64) -> bool {
        INPUT.with_borrow_mut(|rows| {
            let positions = rows.map(|[x, y, z, _]| [x, y, z]);
            let weights = rows.map(|p| p[3]);
            if let Some(step) = slide_at_cell_limit(&positions, &weights, [x, y, z], [nx, ny, nz]) {
                rows[0][..3].copy_from_slice(&step);
                true
            } else {
                false
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_diagonal_pull_keeps_its_tangent_beside_a_compressed_cell() {
        let weights = std::array::from_fn(|i| (i & 1) as f64);
        let corners = std::array::from_fn(|i| {
            [
                0.017 * weights[i],
                ((i >> 1) & 1) as f64,
                ((i >> 2) & 1) as f64,
            ]
        });
        for scale in [0.001, 1., 1_000.] {
            // Rotate the obstruction in the view; its normal need not be a
            // screen or world axis. Use an offset to exercise local coordinates.
            let place = |p: Point| {
                [
                    scale * (0.8 * p[0] - 0.6 * p[1]),
                    scale * (0.6 * p[0] + 0.8 * p[1]),
                    scale * p[2],
                ]
            };
            let p = corners.map(|p| place(p).map(|v| v + 1048576.));
            let step =
                slide_at_cell_limit(&p, &weights, place([-0.3, 0.4, 0.]), [0., 0., 1.]).unwrap();
            let expected = place([0., 0.4, 0.]);
            for k in 0..3 {
                assert!((step[k] - expected[k]).abs() < 0.002 * scale);
            }
            assert!(
                slide_at_cell_limit(&p, &weights, place([-0.2, 0., 0.]), [0., 0., 1.]).is_none()
            );
        }
    }

    #[test]
    fn a_fast_corner_pull_turns_with_a_second_obstruction() {
        // A thin box sheared along Y, stopped just shy of its first corner
        // limit. A straight tangent stops again after 0.012 units. The legal
        // path bends slightly in X and continues for another 0.16 along Y.
        let weights = std::array::from_fn(|i| f64::from(i == 7));
        let mut corners: [Point; 8] = std::array::from_fn(|i| {
            let x = (i & 1) as f64;
            [0.2 * x, ((i >> 1) & 1) as f64 + 0.25 * x, (i >> 2) as f64]
        });
        corners[7] = [0.0002, 1.012, 1.];
        for scale in [0.001, 1., 1_000.] {
            let points = corners.map(|p| p.map(|v| v * scale));
            let remaining = [-0.184 * scale, -0.218 * scale, 0.];
            let step = slide_at_cell_limit(&points, &weights, remaining, [0., 0., 1.]).unwrap();
            assert!(step[1] < -0.15 * scale && step[1] > -0.18 * scale);
            assert!(step[0] > 0. && step[0] <= -0.25 * step[1] + 0.001 * scale);
            assert_eq!(step[2], 0.);
            for i in 0..=32 {
                let mut pose = points;
                pose[7] = std::array::from_fn(|a| points[7][a] + step[a] * i as f64 / 32.);
                validate_cell(&pose).unwrap();
            }
        }
    }
}
