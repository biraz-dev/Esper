use super::*;
use crate::{HexCage, ProportionalMode};

fn stock_curl() -> (Vec<Point>, HexCage) {
    let spine: [[f64; 2]; 10] = [
        [-1.72, -0.78],
        [-0.77, -0.78],
        [0.29, -0.78],
        [1.12, -0.51],
        [1.46, 0.20],
        [1.21, 0.96],
        [0.52, 1.36],
        [-0.24, 1.30],
        [-0.75, 0.84],
        [-0.78, 0.16],
    ];
    let mut positions = Vec::new();
    for (i, &center) in spine.iter().enumerate() {
        let lo = spine[i.saturating_sub(1)];
        let hi = spine[(i + 1).min(spine.len() - 1)];
        let [x, y] = [hi[0] - lo[0], hi[1] - lo[1]];
        let len = x.hypot(y);
        let r = 0.41 - 0.18 * i as f64 / 9.;
        for k in 0..4 {
            let u = if k & 1 != 0 { r } else { -r };
            positions.push([
                center[0] - y * u / len,
                center[1] + x * u / len,
                if k & 2 != 0 { r } else { -r },
            ]);
        }
    }
    let cells: Vec<_> = (0..9)
        .map(|i| std::array::from_fn(|k| 4 * i + k as u32))
        .collect();
    let cage = HexCage::new(positions.len(), &cells).unwrap();
    (positions, cage)
}
fn max_distance(a: &[Point], b: &[Point]) -> f64 {
    a.iter()
        .zip(b)
        .map(|(&p, &q)| {
            let d = sub(p, q);
            dot(d, d).sqrt()
        })
        .fold(0., f64::max)
}
fn sample(
    cage: &HexCage,
    source: &[Point],
    w: &[f64],
    pivot: Point,
    axis: Point,
    degrees: f64,
) -> Result<Vec<Point>, super::super::TransformFault> {
    cage.transform_with_feedback(
        source,
        w,
        pivot,
        ComponentTransform::Rotate { axis, degrees },
        true,
    )
}
const TIP: [u32; 4] = [36, 37, 38, 39];

#[test]
fn extreme_bends_and_axial_twists_keep_endpoints_exact_and_the_shoulder_full() {
    let (source, cage) = stock_curl();
    let plan = cage
        .proportional_distances(&source, &TIP, ProportionalMode::Surface)
        .unwrap();
    let width = |points: &[Point; 4]| {
        // Relative equivalent diameter of a tilted quad section.
        let area = cross(sub(points[3], points[0]), sub(points[2], points[1]));
        dot(area, area).sqrt().sqrt()
    };
    for (pivot, radius) in [([-1.28, -0.76, 0.38], 3.3), ([-1.7, -0.78, 0.22], 2.4)] {
        let weights = plan.weights(radius).unwrap();
        for axis in [[0., 0., 1.], [0., 1., 0.]] {
            for angle in [-180., -120., -60., 60., 120., 180.] {
                let pose = sample(&cage, &source, &weights, pivot, axis, angle).unwrap();
                let op = ComponentTransform::Rotate {
                    axis,
                    degrees: angle,
                };
                for i in 0..source.len() {
                    if weights[i] == 0. || weights[i] == 1. {
                        assert_eq!(pose[i], op.point(source[i], pivot, weights[i]));
                    }
                }
                if radius == 3.3 && axis[2] == 1. && angle == -60. {
                    for (rest, ring) in source
                        .as_chunks::<4>()
                        .0
                        .iter()
                        .zip(pose.as_chunks::<4>().0)
                    {
                        let ratio = width(ring) / width(rest);
                        assert!(
                            (0.94..1.18).contains(&ratio),
                            "shoulder diameter ratio {ratio}"
                        );
                    }
                }
            }
        }
    }
}

#[test]
fn oblique_drag_follows_one_continuous_path_into_the_first_cell_limit() {
    let (source, cage) = stock_curl();
    let weights = cage
        .proportional_distances(&source, &TIP, ProportionalMode::Surface)
        .unwrap()
        .weights(3.3)
        .unwrap();
    let pivot = [-1.28, -0.76, 0.38];
    let axis = [0.39, 0.58, 0.71];
    let mut before = sample(&cage, &source, &weights, pivot, axis, -135.).unwrap();
    let mut last_angle = -135.;
    for k in 1..=200 {
        let degrees = -135. - 0.25 * f64::from(k);
        match sample(&cage, &source, &weights, pivot, axis, degrees) {
            Ok(next) => {
                let jump = max_distance(&before, &next);
                assert!(
                    jump < 0.025,
                    "quarter-degree drag jumped {jump} at {degrees}°"
                );
                before = next;
                last_angle = degrees;
            }
            Err(fault) => {
                assert!(
                    fault.cell.is_some(),
                    "artist needs the cell that stopped the drag"
                );
                break;
            }
        }
    }
    assert!(last_angle <= -145.);
    // Reversing direction and rebuilding the cached continuation give the same pose.
    let _ = sample(&cage, &source, &weights, pivot, [1., 0., 0.], 45.).unwrap();
    assert_eq!(
        before,
        sample(&cage, &source, &weights, pivot, axis, last_angle).unwrap()
    );
}

#[test]
fn an_influence_entering_the_bend_starts_at_its_stationary_position() {
    let (source, cage) = stock_curl();
    let plan = cage
        .proportional_distances(&source, &TIP, ProportionalMode::Surface)
        .unwrap();
    let control = 16;
    let radius = plan.distances()[control];
    let before = plan.weights(radius).unwrap();
    let after = plan.weights(radius * (1. + 1e-6)).unwrap();
    assert_eq!(before[control], 0.);
    assert!(after[control] > 0.);
    let pivot = [-1.28, -0.76, 0.38];
    let a = sample(&cage, &source, &before, pivot, [0., 0., 1.], -72.).unwrap();
    let b = sample(&cage, &source, &after, pivot, [0., 0., 1.], -72.).unwrap();
    assert_eq!(a[control], source[control]);
    let ab = sub(a[control], b[control]);
    assert!(dot(ab, ab).sqrt() < 1e-7);
    assert!(
        max_distance(&a, &b) < 0.005,
        "other controls jumped on the influence boundary"
    );
}

#[test]
fn corner_stress_matches_energy_gradient_including_inverted_trial_corners() {
    let rest = std::array::from_fn::<_, 8, _>(|i| [1, 2, 4].map(|b| f64::from(i & b != 0)));
    let cells = [std::array::from_fn(|i| i as u32)];
    let material = Material::new(&rest, &cells, &[0.4; 8], [0., 0., 1.]).unwrap();
    let free = [true; 8];
    let mut gradient = [[0.; 3]; 8];
    for tip in [[1.3, 0.8, 1.1], [-0.2, 0.3, 0.5]] {
        let mut pose = rest;
        pose[7] = tip;
        let mut scratch = gradient;
        material.evaluate(&pose, &rest, &free, &mut gradient);
        for i in [0, 3, 7] {
            for j in 0..3 {
                let mut plus = pose;
                plus[i][j] += 1e-6;
                let mut minus = pose;
                minus[i][j] -= 1e-6;
                let numeric = (material.evaluate(&plus, &rest, &free, &mut scratch)
                    - material.evaluate(&minus, &rest, &free, &mut scratch))
                    / 2e-6;
                assert!((numeric - gradient[i][j]).abs() < 1e-7);
            }
        }
    }
}

#[test]
fn off_center_bends_follow_model_units_and_bound_the_work_for_large_angles() {
    let (source, cage) = stock_curl();
    let weights = cage
        .proportional_distances(&source, &TIP, ProportionalMode::Surface)
        .unwrap()
        .weights(3.3)
        .unwrap();
    let pivot = [-1.28, -0.76, 0.38];
    let axis = [0., 0., 1.];
    let base = sample(&cage, &source, &weights, pivot, axis, -120.).unwrap();
    for (scale, origin) in [(0.0001, [-14., 21., 0.02]), (1000., [1e6, -1e6, 3e7])] {
        let world = |p: Point| add(origin, p, scale);
        let points: Vec<_> = source.iter().copied().map(world).collect();
        let expected: Vec<_> = base.iter().copied().map(world).collect();
        let measured = sample(&cage, &points, &weights, world(pivot), axis, -120.).unwrap();
        assert!(max_distance(&measured, &expected) < 1e-6 * scale);
    }
    // An exact numeric entry must never turn its magnitude into a loop count.
    let mut bend = Bend::new(&source, cage.cells(), &weights, pivot, axis).unwrap();
    for (side, angle) in [1e308, -1e308].into_iter().enumerate() {
        let op = ComponentTransform::Rotate {
            axis,
            degrees: angle,
        };
        let mut raw: Vec<_> = source
            .iter()
            .zip(&weights)
            .map(|(&p, &w)| op.point(p, pivot, w))
            .collect();
        bend.apply(angle, &mut raw);
        assert_eq!(bend.offsets[side].len(), MAX_KNOT + 1);
        assert!(raw.iter().flatten().all(|x| x.is_finite()));
    }
}
