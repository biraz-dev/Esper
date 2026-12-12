//! Restore a bent limb's two material diameters using sections of its fitted
//! surface. Each rail runs lengthwise through the middle of an outside chart.
use super::preserve_volume::measure;
use super::Point;
use crate::hexahedron::{cross, dot, sub};
use crate::{validate_cell, CellError, HEX_FACES};

pub struct BendSection {
    pub cell: usize,
    pub length_axis: usize,
    /// Negative and positive sides of each of the two transverse cage axes.
    pub rest: [Vec<[f64; 3]>; 4],
    pub posed: [Vec<[f64; 3]>; 4],
}

fn add(p: Point, v: Point, t: f64) -> Point {
    std::array::from_fn(|k| p[k] + v[k] * t)
}
fn length(v: Point) -> f64 {
    dot(v, v).sqrt()
}
fn unit(v: Point) -> Option<Point> {
    let len = length(v);
    (len > 0. && len.is_finite()).then(|| v.map(|x| x / len))
}
fn ease(x: f64) -> f64 {
    let t = x.clamp(0., 1.);
    t * t * (3. - 2. * t)
}
struct Slice {
    spans: [Point; 2],
    confidence: f64,
}
fn slice(rails: &[Vec<Point>; 4]) -> Option<Slice> {
    let n = rails[0].len().checked_sub(1)?;
    if n < 4 || !rails.iter().all(|r| r.len() == n + 1) {
        return None;
    }
    let origin = rails[0][n / 2];
    let mid = |i: usize| -> Point {
        std::array::from_fn(|k| rails.iter().map(|r| (r[i][k] - origin[k]) * 0.25).sum())
    };
    let normal = unit(sub(mid(3 * n / 4), mid(n / 4)))?;
    let center = mid(n / 2);
    let mut hits = [[0.; 3]; 4];
    let mut confidence = 1_f64;
    for (side, rail) in rails.iter().enumerate() {
        let mut best = f64::INFINITY;
        let mut fraction = 0.;
        for (j, ends) in rail.windows(2).enumerate() {
            let a = sub(ends[0], origin);
            let edge = sub(ends[1], ends[0]);
            let den = dot(edge, normal);
            if den == 0. {
                continue;
            }
            let t = dot(sub(center, a), normal) / den;
            if !(0. ..=1.).contains(&t) {
                continue;
            }
            let u = (j as f64 + t) / n as f64;
            if (u - 0.5).abs() < best {
                best = (u - 0.5).abs();
                fraction = u;
                hits[side] = add(a, edge, t);
            }
        }
        if !best.is_finite() {
            return None;
        }
        // A side leaving the slicing plane loses influence continuously.
        confidence = confidence.min(ease(fraction.min(1. - fraction) / 0.12));
    }
    Some(Slice {
        spans: [sub(hits[1], hits[0]), sub(hits[3], hits[2])],
        confidence,
    })
}

// A non-neighboring strand entering the control hull can already be part of
// the same SDF union. Cross-sectional pressure fades out before contact.
fn clearance(a: &[Point; 8], b: &[Point; 8], margin: f64) -> f64 {
    let gap = |axis: Point| {
        let interval = |c: &[Point; 8]| {
            c.iter()
                .map(|&p| dot(sub(p, a[0]), axis))
                .fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), v| {
                    (lo.min(v), hi.max(v))
                })
        };
        let (lo, hi) = interval(a);
        let (other_lo, other_hi) = interval(b);
        (other_lo - hi).max(lo - other_hi)
    };
    let mut separation = 0_f64;
    for axis in [[1., 0., 0.], [0., 1., 0.], [0., 0., 1.]] {
        separation = separation.max(gap(axis));
        if separation >= margin {
            return 1.;
        }
    }
    for c in [a, b] {
        for [i, j, k, l] in HEX_FACES {
            if let Some(axis) = unit(cross(sub(c[k], c[i]), sub(c[l], c[j]))) {
                separation = separation.max(gap(axis));
                if separation >= margin {
                    return 1.;
                }
            }
        }
    }
    ease(separation / margin)
}

/// `rest` and `posed` share the original hexahedral topology. Hard pins and
/// fully selected controls are exact. The caller supplies measured surface
/// rails only for cells with four exposed longitudinal sides.
pub fn fit_bend_sections(
    rest: &[Point],
    posed: &[Point],
    cells: &[[u32; 8]],
    weights: &[f64],
    sections: &[BendSection],
    strength: f64,
) -> Result<Vec<Point>, CellError> {
    let n = rest.len();
    if n != posed.len()
        || n != weights.len()
        || !(8..=512).contains(&n)
        || cells.is_empty()
        || cells.len() > 64
        || cells.iter().flatten().any(|&i| i as usize >= n)
        || sections.len() > cells.len()
    {
        return Err(CellError::Index);
    }
    if !(0. ..=1.).contains(&strength)
        || weights.iter().any(|w| !(0. ..=1.).contains(w))
        || !rest.iter().chain(posed).flatten().all(|v| v.is_finite())
    {
        return Err(CellError::Coordinates);
    }
    let corners = cells
        .iter()
        .map(|cell| cell.map(|i| posed[i as usize]))
        .collect::<Vec<_>>();
    let mut delta = vec![[0.; 3]; n];
    let mut counts = vec![0_u8; n];
    let mut clear = vec![1_f64; n];
    let mut seen = vec![false; cells.len()];
    for section in sections {
        let c = section.cell;
        if c >= cells.len() || section.length_axis > 2 || seen[c] {
            return Err(CellError::Index);
        }
        let samples = section.rest[0].len();
        if !(5..=65).contains(&samples)
            || section
                .rest
                .iter()
                .chain(&section.posed)
                .any(|r| r.len() != samples || !r.iter().flatten().all(|x| x.is_finite()))
        {
            return Err(CellError::Coordinates);
        }
        seen[c] = true;
        let ids = cells[c].map(|v| v as usize);
        if !ids.iter().any(|&id| weights[id] > 0. && weights[id] < 1.) {
            continue;
        }
        let (Some(before), Some(after)) = (slice(&section.rest), slice(&section.posed)) else {
            continue;
        };
        let smallest = before
            .spans
            .map(length)
            .into_iter()
            .fold(f64::INFINITY, f64::min);
        if smallest <= 0. {
            continue;
        }
        let mut space = 1_f64;
        for (j, other) in cells.iter().enumerate() {
            if j != c && !other.iter().any(|v| cells[c].contains(v)) {
                space = space.min(clearance(&corners[c], &corners[j], smallest * 0.12));
                if space <= 0. {
                    break;
                }
            }
        }
        for &id in &ids {
            clear[id] = clear[id].min(space);
            counts[id] += 1;
        }
        let axes = (0..3).filter(|&k| k != section.length_axis);
        for (side, k) in axes.enumerate() {
            let Some(across) = unit(after.spans[side]) else {
                continue;
            };
            let want = length(before.spans[side]);
            let have = length(after.spans[side]);
            // Preserve each material diameter independently, including its
            // taper. Give an individual side at most 12% of its rest width.
            let change = (want - have).clamp(-0.24 * want, 0.24 * want)
                * 0.5
                * after.confidence.min(before.confidence);
            for (slot, &id) in ids.iter().enumerate() {
                let sign = if slot & (1 << k) == 0 { -1. } else { 1. };
                delta[id] = add(delta[id], across, sign * change);
            }
        }
    }
    for (i, d) in delta.iter_mut().enumerate() {
        let w = weights[i];
        *d = d.map(|x| x * strength * clear[i] * 4. * w * (1. - w) / f64::from(counts[i].max(1)));
    }
    // Restrict excess expansion or compression at the offending section.
    // A tight shoulder must not switch off thickness recovery along the tip.
    let mut allowances = vec![1_f64; n];
    for (cell, p) in cells.iter().zip(&corners) {
        let original = measure::<false>(&cell.map(|i| rest[i as usize])).0;
        let current = measure::<false>(p).0;
        let inside = |t: f64| {
            let q = std::array::from_fn(|k| add(p[k], delta[cell[k] as usize], t));
            let v = measure::<false>(&q).0;
            v >= (0.88 * original).min(current) && v <= (1.12 * original).max(current)
        };
        if inside(1.) {
            continue;
        }
        let (mut lo, mut hi) = (0., 1.);
        for _ in 0..9 {
            let t = (lo + hi) * 0.5;
            if inside(t) {
                lo = t;
            } else {
                hi = t;
            }
        }
        for &id in cell {
            allowances[id as usize] = allowances[id as usize].min(lo);
        }
    }
    for (d, a) in delta.iter_mut().zip(allowances) {
        *d = d.map(|x| x * a);
    }
    let at = |t: f64| {
        posed
            .iter()
            .zip(&delta)
            .map(|(&p, &d)| add(p, d, t))
            .collect::<Vec<_>>()
    };
    let admissible = |p: &[Point]| {
        cells
            .iter()
            .all(|cell| validate_cell(&cell.map(|id| p[id as usize])).is_ok())
    };
    let full = at(1.);
    if admissible(&full) {
        return Ok(full);
    }
    // The lower end of the search must itself be an admissible pose.
    for cell in &corners {
        validate_cell(cell)?;
    }
    let (mut lo, mut hi) = (0., 1.);
    for _ in 0..10 {
        let t = (lo + hi) * 0.5;
        if admissible(&at(t)) {
            lo = t;
        } else {
            hi = t;
        }
    }
    Ok(at(lo))
}

#[cfg(target_arch = "wasm32")]
mod wasm {
    use super::*;
    use std::cell::RefCell;
    thread_local! {static BUFFER:RefCell<Vec<f64>>=const{RefCell::new(Vec::new())};}
    #[no_mangle]
    pub extern "C" fn bend_section_input(len: usize) -> *mut f64 {
        if len > 7 * 512 + 8 * 64 + 64 * (2 + 24 * 17) {
            return std::ptr::null_mut();
        }
        BUFFER.with_borrow_mut(|b| {
            b.resize(len, 0.);
            b.as_mut_ptr()
        })
    }
    #[no_mangle]
    pub extern "C" fn fit_surface_sections(
        n: usize,
        c: usize,
        s: usize,
        m: usize,
        strength: f64,
    ) -> bool {
        if !(8..=512).contains(&n) || !(1..=64).contains(&c) || s > c || !(5..=17).contains(&m) {
            return false;
        }
        BUFFER.with_borrow_mut(|b| {
            let size = 2 + 24 * m;
            if b.len() != 7 * n + 8 * c + size * s {
                return false;
            }
            let mut rest = Vec::with_capacity(n);
            let mut posed = Vec::with_capacity(n);
            let mut weights = Vec::with_capacity(n);
            for &[x, y, z, u, v, w, pin] in b[..7 * n].as_chunks::<7>().0 {
                rest.push([x, y, z]);
                posed.push([u, v, w]);
                weights.push(pin);
            }
            let mut cells = Vec::with_capacity(c);
            for row in b[7 * n..7 * n + 8 * c].as_chunks::<8>().0 {
                if row
                    .iter()
                    .any(|&x| x.fract() != 0. || x < 0. || x >= n as f64)
                {
                    return false;
                }
                cells.push(row.map(|x| x as u32));
            }
            if b[7 * n + 8 * c..].chunks_exact(size).any(|r| {
                r[0].fract() != 0.
                    || r[0] < 0.
                    || r[0] >= c as f64
                    || r[1].fract() != 0.
                    || !(0. ..3.).contains(&r[1])
            }) {
                return false;
            }
            let sections = b[7 * n + 8 * c..]
                .chunks_exact(size)
                .map(|row| {
                    let rails = |start: usize| {
                        std::array::from_fn(|i| {
                            let k = start + 3 * m * i;
                            row[k..k + 3 * m].as_chunks::<3>().0.to_vec()
                        })
                    };
                    BendSection {
                        cell: row[0] as usize,
                        length_axis: row[1] as usize,
                        rest: rails(2),
                        posed: rails(2 + 12 * m),
                    }
                })
                .collect::<Vec<_>>();
            let Ok(result) =
                fit_bend_sections(&rest, &posed, &cells, &weights, &sections, strength)
            else {
                return false;
            };
            b[..3 * n].copy_from_slice(result.as_flattened());
            true
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn rails(x: f64) -> [Vec<Point>; 4] {
        [[-x, 0.], [x, 0.], [0., -1.], [0., 1.]]
            .map(|[a, b]| (0..=8).map(|i| [a, b, i as f64 / 8.]).collect())
    }
    #[test]
    fn measured_oval_recovers_its_compressed_diameter_and_respects_pins_and_contact() {
        let cell = std::array::from_fn(|i| i as u32);
        let rest = cell.map(|i| {
            [
                if i & 1 == 0 { -2. } else { 2. },
                if i & 2 == 0 { -1. } else { 1. },
                f64::from(i & 4 != 0),
            ]
        });
        let pose = rest.map(|[x, y, z]| [x * 0.7, y, z]);
        let section = BendSection {
            cell: 0,
            length_axis: 2,
            rest: rails(2.),
            posed: rails(1.4),
        };
        let mut weights = vec![0.5; 8];
        weights[0] = 0.;
        weights[7] = 1.;
        let fit = fit_bend_sections(
            &rest,
            &pose,
            &[cell],
            &weights,
            std::slice::from_ref(&section),
            1.,
        )
        .unwrap();
        assert_eq!(fit[0], pose[0]);
        assert_eq!(fit[7], pose[7]);
        assert!(fit[3][0] - fit[2][0] > pose[3][0] - pose[2][0] + 0.4);
        for (p, q) in pose.iter().zip(fit) {
            assert_eq!(p[1..], q[1..]);
        }
        let other = cell.map(|id| id + 8);
        let touching = pose.repeat(2);
        let fit = fit_bend_sections(
            &rest.repeat(2),
            &touching,
            &[cell, other],
            &weights.repeat(2),
            &[section],
            1.,
        )
        .unwrap();
        assert_eq!(fit, touching);
        let flat = rest.map(|[x, y, _]| [x, y, 0.]);
        assert!(fit_bend_sections(&rest, &flat, &[cell], &weights, &[], 1.).is_err());
    }
}
