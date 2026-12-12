//! Local volume constraints for proportionally transformed hexahedra.
use super::{validate_positions, CellError, ComponentTransform, Point, Precision, TransformFault};
use crate::hexahedron::{cross, dot, sub, HEX_FACES};

/// The divergence integral of x/3 over each bilinear face is exactly its
/// midpoint times its oriented area vector divided by three. The integrand
/// is bilinear, even for a nonplanar face. Subtract a common origin before
/// doing arithmetic so volumes and derivatives also work far from world zero.
pub(super) fn measure<const DERIVATIVES: bool>(p: &[Point; 8]) -> (f64, [Point; 8]) {
    let p = p.map(|q| sub(q, p[0]));
    let mut six_volume = 0.;
    let mut gradient = [[0.; 3]; 8];
    for [a, b, c, d] in HEX_FACES {
        let center: Point = std::array::from_fn(|i| 0.25 * (p[a][i] + p[b][i] + p[c][i] + p[d][i]));
        let ac = sub(p[c], p[a]);
        let bd = sub(p[d], p[b]);
        let area = cross(ac, bd);
        six_volume += dot(center, area);
        if DERIVATIVES {
            let gac = cross(bd, center);
            let gbd = cross(center, ac);
            for i in 0..3 {
                let g = area[i] / 24.;
                gradient[a][i] += g - gac[i] / 6.;
                gradient[c][i] += g + gac[i] / 6.;
                gradient[b][i] += g - gbd[i] / 6.;
                gradient[d][i] += g + gbd[i] / 6.;
            }
        }
    }
    (six_volume / 6., gradient)
}

#[path = "rotation_frame.rs"]
mod rotation_frame;

enum CorrectionSpace {
    Spatial,
    Along(Point),
    Across(Point),
}
impl CorrectionSpace {
    fn for_op(op: ComponentTransform) -> Option<Self> {
        match op {
            ComponentTransform::Translate(d) => {
                let len = dot(d, d).sqrt();
                (len > 0.).then(|| Self::Across(d.map(|v| v / len)))
            }
            ComponentTransform::Rotate { degrees, .. } => (degrees != 0.).then_some(Self::Spatial),
            ComponentTransform::Scale {
                axis: Some(a),
                factor,
            } => (factor != 1.).then_some(Self::Across(a)),
            ComponentTransform::ScaleInPlane { normal, factor } => {
                (factor != 1.).then_some(Self::Along(normal))
            }
            ComponentTransform::Scale { axis: None, .. } => None,
        }
    }
    fn project(&self, gradient: Point) -> Point {
        match *self {
            Self::Spatial => gradient,
            Self::Along(a) => a.map(|x| x * dot(gradient, a)),
            Self::Across(a) => {
                let t = dot(gradient, a);
                std::array::from_fn(|i| gradient[i] - t * a[i])
            }
        }
    }
}

struct Constraint {
    ids: [usize; 8],
    rest: f64,
}
/// Squared local relative errors and signed total error measure different
/// things when some cells expand while others compress.
fn errors(cells: &[Constraint], points: &[Point]) -> (f64, f64) {
    let mut local = 0.;
    let mut net = 0.;
    for c in cells {
        let delta = measure::<false>(&c.ids.map(|i| points[i])).0 - c.rest;
        local += (delta / c.rest).powi(2);
        net += delta;
    }
    (local, net.abs())
}

pub(super) fn correct(
    source: &[Point],
    cells: &[[u32; 8]],
    weights: &[f64],
    op: ComponentTransform,
    authored: Vec<Point>,
    local_frame: f64,
    allow_crossing: bool,
) -> Result<Vec<Point>, TransformFault> {
    let fit_rotation = local_frame > 0.;
    let valid = |p: &[Point]| validate_positions(p, cells, Precision::Authoring, allow_crossing);
    let Some(space) = CorrectionSpace::for_op(op) else {
        valid(&authored)?;
        return Ok(authored);
    };
    let mobility: Vec<_> = weights.iter().map(|&w| 4. * w * (1. - w)).collect();
    let mut constraints = Vec::new();
    let mut shortest = vec![f64::INFINITY; source.len()];
    let mut incidence = vec![0u32; source.len()];
    for cell in cells {
        let ids = cell.map(|i| i as usize);
        if ids.iter().any(|&i| i >= source.len()) {
            return Err(CellError::Index.into());
        }
        if ids.iter().all(|&i| mobility[i] == 0.) {
            continue;
        }
        let p = ids.map(|i| source[i]);
        let rest = measure::<false>(&p).0;
        // A previous free drag can leave a nonpositive rest volume. It has
        // no useful target for this correction. Keep the artist's motion and
        // continue fitting all other cells, including their shared controls.
        if allow_crossing && rest.is_finite() && rest <= 0. {
            continue;
        }
        if !(rest.is_finite() && rest > 0.) {
            return Err(CellError::Interior.into());
        }
        for (k, &id) in ids.iter().enumerate() {
            incidence[id] += 1;
            for bit in [1, 2, 4] {
                let edge = sub(p[k ^ bit], p[k]);
                shortest[id] = shortest[id].min(dot(edge, edge));
            }
        }
        constraints.push(Constraint { ids, rest });
    }
    let (initial, initial_drift) = errors(&constraints, &authored);
    // With a normal-only correction between pinned ends, shortening one cell
    // lengthens its neighbor. Decline a redistribution that worsens total
    // volume. Mixed stretch/compression can already have zero net error.
    let rest_volume: f64 = constraints.iter().map(|c| c.rest).sum();
    let limit_drift =
        matches!(space, CorrectionSpace::Along(_)) && initial_drift > rest_volume * 1e-6;
    let improves_drift = |v: f64| !limit_drift || v <= initial_drift + rest_volume * 1e-12;
    let tolerance = constraints.len() as f64 * 1e-14;
    if initial <= tolerance {
        valid(&authored)?;
        return Ok(authored);
    }
    // A local displacement budget prevents nearly pinned handles on thin or
    // highly compressed cells from producing a distant bulge.
    let budget: Vec<_> = shortest
        .iter()
        .zip(&mobility)
        .map(|(s, m)| 0.65 * s.sqrt() * m)
        .collect();
    let mut current = if fit_rotation {
        let mut aligned =
            rotation_frame::align(source, &constraints, &mobility, &authored, &budget);
        if local_frame < 1. {
            for (p, &a) in aligned.iter_mut().zip(&authored) {
                *p = std::array::from_fn(|k| a[k] + local_frame * (p[k] - a[k]));
            }
        }
        aligned
    } else {
        authored.clone()
    };
    let mut trial = authored.clone();
    let mut delta = vec![[0.; 3]; source.len()];
    let mut energy = if fit_rotation {
        errors(&constraints, &current).0
    } else {
        initial
    };
    for _ in 0..20 {
        delta.fill([0.; 3]);
        for c in &constraints {
            let (v, g) = measure::<true>(&c.ids.map(|i| current[i]));
            let g = g.map(|v| space.project(v));
            let denom: f64 = c
                .ids
                .iter()
                .zip(&g)
                .map(|(&i, &dir)| mobility[i] * dot(dir, dir))
                .sum();
            if denom <= 0. {
                continue;
            }
            let step = (c.rest - v) / denom;
            for (&id, dir) in c.ids.iter().zip(g) {
                for (dst, d) in delta[id].iter_mut().zip(dir) {
                    *dst += mobility[id] * step * d;
                }
            }
        }
        // Simultaneous projection keeps a symmetric limb symmetric and is
        // independent of cell visitation order up to floating point precision.
        let mut gain = 1.;
        let mut improved = false;
        for _ in 0..5 {
            for i in 0..source.len() {
                if mobility[i] == 0. || incidence[i] == 0 {
                    continue;
                }
                let offset: Point = std::array::from_fn(|k| {
                    current[i][k] - authored[i][k] + gain * delta[i][k] / f64::from(incidence[i])
                });
                let length = dot(offset, offset).sqrt();
                let limit = if length > budget[i] {
                    budget[i] / length
                } else {
                    1.
                };
                trial[i] = std::array::from_fn(|k| authored[i][k] + offset[k] * limit);
            }
            let (next, drift) = errors(&constraints, &trial);
            if next < energy * (1. - 1e-9) && improves_drift(drift) {
                std::mem::swap(&mut trial, &mut current);
                energy = next;
                improved = true;
                break;
            }
            gain *= 0.5;
        }
        if !improved || energy <= tolerance {
            break;
        }
    }
    if energy < initial && valid(&current).is_ok() {
        return Ok(current);
    }
    // Follow the same authored-to-fitted line on either side of a fold
    // threshold. Its middle can be valid even if both ends are inadmissible.
    let backtrack = |anchor: &[Point], out: &mut [Point]| {
        if energy >= initial {
            return false;
        }
        let blend = |out: &mut [Point], gain: f64| {
            for ((p, &a), &c) in out.iter_mut().zip(anchor).zip(&current) {
                *p = std::array::from_fn(|k| a[k] + gain * (c[k] - a[k]));
            }
        };
        let acceptable = |p: &[Point]| {
            let (next, drift) = errors(&constraints, p);
            next < initial && improves_drift(drift) && valid(p).is_ok()
        };
        let rotation = matches!(op, ComponentTransform::Rotate { .. });
        let mut high = 1.;
        let mut low = None;
        for _ in 0..7 {
            let gain = high * 0.5;
            blend(out, gain);
            if acceptable(out) {
                if !rotation {
                    return true;
                }
                low = Some(gain);
                break;
            }
            high = gain;
        }
        if !rotation || (low.is_none() && valid(anchor).is_err()) {
            return false;
        }
        // A quarter-degree drag can cross a validity boundary. Recover the
        // largest feasible correction inside the bracket, avoiding half steps.
        let mut low = low.unwrap_or(0.);
        for _ in 0..12 {
            let mid = 0.5 * (low + high);
            blend(out, mid);
            if acceptable(out) {
                low = mid;
            } else {
                high = mid;
            }
        }
        if low > 0. {
            blend(out, low);
            true
        } else {
            false
        }
    };
    if backtrack(&authored, &mut trial) {
        return Ok(trial);
    }
    // Some very tight turns have no feasible point on this line. The older
    // volume-only solve can still be valid; use it as a rescue in that case.
    if fit_rotation {
        if let Ok(ordinary) = correct(
            source,
            cells,
            weights,
            op,
            authored.clone(),
            0.,
            allow_crossing,
        ) {
            if backtrack(&ordinary, &mut trial) {
                return Ok(trial);
            }
            return Ok(ordinary);
        }
    }
    valid(&authored)?;
    Ok(authored)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::HexCage;

    fn quadrature(p: &[Point; 8]) -> f64 {
        // Independently integrate the trilinear Jacobian at eight Gauss points.
        let mut volume = 0.;
        for k in 0..8 {
            let uvw =
                [1, 2, 4].map(|b| 0.5 + (if k & b == 0 { -1. } else { 1. }) * 0.5 / (3f64).sqrt());
            let j: [Point; 3] = std::array::from_fn(|axis| {
                let mut derivative = [0.; 3];
                for i in (0..8).filter(|i| i & (1 << axis) == 0) {
                    let mut w = 1.;
                    for (a, &u) in uvw.iter().enumerate() {
                        if a != axis {
                            w *= if i & (1 << a) == 0 { 1. - u } else { u };
                        }
                    }
                    for (d, e) in derivative.iter_mut().zip(sub(p[i | (1 << axis)], p[i])) {
                        *d += w * e;
                    }
                }
                derivative
            });
            volume += dot(j[0], cross(j[1], j[2])) / 8.;
        }
        volume
    }

    #[test]
    fn warped_hex_volume_and_gradient_match_gauss_and_central_differences() {
        let p: [Point; 8] = std::array::from_fn(|i| {
            let [x, y, z] = [1, 2, 4].map(|b| f64::from(i & b != 0));
            [
                x + 0.32 * y * z,
                1.63 * y - 0.14 * x * z,
                0.45 * z + 0.07 * x * y,
            ]
        });
        let (v, g) = measure::<true>(&p);
        assert!((v - quadrature(&p)).abs() < 1e-14);
        for i in 0..8 {
            for k in 0..3 {
                let mut hi = p;
                let mut lo = p;
                hi[i][k] += 0.00001;
                lo[i][k] -= 0.00001;
                let expected = (quadrature(&hi) - quadrature(&lo)) / 0.00002;
                assert!((g[i][k] - expected).abs() < 2e-10);
            }
        }
    }

    fn limb() -> (Vec<Point>, Vec<[u32; 8]>, Vec<f64>) {
        let positions = (0..20u32)
            .map(|i| {
                [
                    f64::from(i % 2) - 0.5,
                    f64::from(i / 2 % 2) - 0.5,
                    f64::from(i / 4),
                ]
            })
            .collect();
        let cells = (0..4)
            .map(|ring| std::array::from_fn(|v| ring * 4 + v as u32))
            .collect();
        let weights = (0..20).map(|i| [0., 0.09, 0.42, 0.84, 1.][i / 4]).collect();
        (positions, cells, weights)
    }
    fn volumes(cells: &[[u32; 8]], p: &[Point]) -> Vec<f64> {
        cells
            .iter()
            .map(|cell| quadrature(&cell.map(|id| p[id as usize])))
            .collect()
    }
    #[test]
    fn local_bends_and_stretches_recover_volume_with_fixed_endpoints() {
        let (source, cells, weights) = limb();
        let cage = HexCage::new(source.len(), &cells).unwrap();
        for op in [
            ComponentTransform::Rotate {
                axis: [0., 0., 1.],
                degrees: 150.,
            },
            ComponentTransform::Rotate {
                axis: [0., 1., 0.],
                degrees: 46.,
            },
            ComponentTransform::Translate([0.13, 0.17, -0.8]),
            ComponentTransform::Scale {
                axis: Some([0., 0., 1.]),
                factor: 1.35,
            },
            ComponentTransform::ScaleInPlane {
                normal: [0., 1., 0.],
                factor: 0.83,
            },
        ] {
            let pivot = [0., 0., 4.];
            let raw = cage
                .transform_components(&source, &weights, pivot, op)
                .unwrap();
            let kept = cage
                .transform_preserving_volume(&source, &weights, pivot, op)
                .unwrap();
            let errors = |p: &[Point]| {
                volumes(&cells, p)
                    .iter()
                    .map(|v| (v - 1.).abs())
                    .fold(0., f64::max)
            };
            eprintln!(
                "{op:?} worst cell volume error {:.4}% to {:.4}%",
                100. * errors(&raw),
                100. * errors(&kept)
            );
            assert!(errors(&raw) > 0.002);
            let remaining_fraction = match op {
                ComponentTransform::Rotate { .. } => 0.01,
                ComponentTransform::Translate(_) => 0.05,
                ComponentTransform::Scale { .. } => 0.2,
                ComponentTransform::ScaleInPlane { .. } => 0.42,
            };
            assert!(errors(&kept) < errors(&raw) * remaining_fraction);
            for (i, &w) in weights.iter().enumerate() {
                if w == 0. || w == 1. {
                    assert_eq!(kept[i], raw[i]);
                }
                let d = sub(kept[i], raw[i]);
                match op {
                    ComponentTransform::Translate(delta) => assert!(dot(d, delta).abs() < 1e-13),
                    ComponentTransform::Scale { axis: Some(a), .. } => {
                        assert!(dot(d, a).abs() < 1e-13)
                    }
                    ComponentTransform::ScaleInPlane { normal, .. } => {
                        assert!(dot(cross(d, normal), cross(d, normal)) < 1e-20)
                    }
                    _ => (),
                }
            }
        }
        // Scaling the cross section while pinning both ends leaves no spare
        // length to compensate on this normal. An accordion is a worse edit.
        let trapped = ComponentTransform::ScaleInPlane {
            normal: [0., 0., 1.],
            factor: 0.83,
        };
        let plain = cage
            .transform_components(&source, &weights, [0., 0., 4.], trapped)
            .unwrap();
        let kept = cage
            .transform_preserving_volume(&source, &weights, [0., 0., 4.], trapped)
            .unwrap();
        assert_eq!(plain, kept);
        let uniform = ComponentTransform::Scale {
            axis: None,
            factor: 0.83,
        };
        assert_eq!(
            cage.transform_components(&source, &weights, [0.; 3], uniform),
            cage.transform_preserving_volume(&source, &weights, [0.; 3], uniform)
        );
        let fully_pinned = weights
            .iter()
            .map(|w| f64::from(*w > 0.5))
            .collect::<Vec<_>>();
        assert!(cage
            .transform_preserving_volume(
                &source,
                &fully_pinned,
                [0.; 3],
                ComponentTransform::Translate([0., 0., -10.])
            )
            .is_err());
    }
}
