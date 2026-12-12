//! Sweep a selected quad patch along a drawn spine. Frame slots use the
//! same source/cap convention as RegionExtrusion, including shared interior
//! rails. A rotation-minimizing frame transports the exact source profile.
use crate::hexahedron::{cross, dot, sub};
use crate::{validate_cell, HEX_FACES};
use std::collections::BTreeMap;
use std::fmt;

type Point = [f64; 3];
fn add(a: Point, b: Point, gain: f64) -> Point {
    std::array::from_fn(|k| a[k] + b[k] * gain)
}
fn length(v: Point) -> f64 {
    dot(v, v).sqrt()
}
fn unit(v: Point) -> Option<Point> {
    let l = length(v);
    (l > 0. && l.is_finite()).then(|| v.map(|x| x / l))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum StrokeError {
    Patch = 1,
    Path,
    Fold,
    Budget,
    Profile,
}
impl fmt::Display for StrokeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Patch => "Select one connected patch with a usable outward direction.",
            Self::Path => "Draw a longer stroke outward from the selected patch.",
            Self::Fold => "The stroke would fold a cell. Draw a wider turn or reduce the twist.",
            Self::Budget => {
                "This stroke needs more rings than the cage can hold. Shorten or straighten it."
            }
            Self::Profile => "Enter a positive tip size and a finite twist.",
        })
    }
}
impl std::error::Error for StrokeError {}

pub struct StrokeSweep {
    /// Consecutive rings in the same corner order as the input extrusion frame.
    pub rings: Vec<Vec<Point>>,
}
impl StrokeSweep {
    /// Find one unambiguous, oppositely wound receiver for every cap. The
    /// exact weld and its chart/pin transfer belong to the normal stitch tool.
    pub fn matching_receivers(
        positions: &[Point],
        tips: &[[u32; 4]],
        receivers: &[[u32; 4]],
    ) -> Option<Vec<usize>> {
        if tips.is_empty()
            || tips
                .iter()
                .chain(receivers)
                .flatten()
                .any(|&i| i as usize >= positions.len())
        {
            return None;
        }
        let mut used = vec![false; receivers.len()];
        let mut result = Vec::with_capacity(tips.len());
        for &cap in tips {
            let mut hits = receivers
                .iter()
                .enumerate()
                .filter(|(_, q)| crate::bridge::flush_corners(positions, cap, **q).is_some());
            let (i, _) = hits.next()?;
            if used[i] || hits.next().is_some() {
                return None;
            }
            used[i] = true;
            result.push(i);
        }
        Some(result)
    }
}
pub struct StrokeProfile {
    center: Point,
    normal: Point,
    scale: f64,
    section: Vec<Point>,
    cells: Vec<[usize; 8]>,
}
impl StrokeProfile {
    /// One point per sweep rail; 2*i is its source and 2*i+1 is its cap.
    pub fn new(points: &[Point], cells: &[[usize; 8]]) -> Result<Self, StrokeError> {
        let error = StrokeError::Patch;
        if !(4..=512).contains(&points.len())
            || !(1..=64).contains(&cells.len())
            || !points.iter().flatten().all(|x| x.is_finite())
        {
            return Err(error);
        }
        let relative: Vec<_> = points.iter().map(|&p| sub(p, points[0])).collect();
        let middle =
            std::array::from_fn(|k| relative.iter().map(|p| p[k] / points.len() as f64).sum());
        let mut edges = BTreeMap::<[usize; 2], Vec<usize>>::new();
        let mut area = [0.; 3];
        for (i, cell) in cells.iter().enumerate() {
            if cell.iter().any(|&id| id / 2 >= points.len()) {
                return Err(error);
            }
            let side = HEX_FACES
                .iter()
                .position(|slots| slots.iter().all(|&j| cell[j] % 2 == 1))
                .ok_or(error)?;
            let mask = 1 << (side / 2);
            if HEX_FACES[side]
                .iter()
                .any(|&j| cell[j ^ mask] + 1 != cell[j])
            {
                return Err(error);
            }
            let ids = HEX_FACES[side].map(|j| cell[j] / 2);
            let p = ids.map(|j| relative[j]);
            area = add(area, cross(sub(p[2], p[0]), sub(p[3], p[1])), 1.);
            for k in 0..4 {
                let (a, b) = (ids[k], ids[(k + 1) % 4]);
                if a == b {
                    return Err(error);
                }
                edges.entry([a.min(b), a.max(b)]).or_default().push(i);
            }
        }
        let mut neighbors = vec![Vec::new(); cells.len()];
        let mut sizes = Vec::with_capacity(edges.len());
        let mut boundary = false;
        for ([a, b], owners) in edges {
            match owners.as_slice() {
                [i, j] => {
                    neighbors[*i].push(*j);
                    neighbors[*j].push(*i);
                }
                [_] => boundary = true,
                _ => return Err(error),
            }
            sizes.push(length(sub(relative[b], relative[a])));
        }
        let mut seen = vec![false; cells.len()];
        let mut queue = vec![0];
        seen[0] = true;
        while let Some(i) = queue.pop() {
            for &j in &neighbors[i] {
                if !seen[j] {
                    seen[j] = true;
                    queue.push(j);
                }
            }
        }
        if !boundary || seen.contains(&false) {
            return Err(error);
        }
        let n = sizes.len() / 2;
        let scale = *sizes.select_nth_unstable_by(n, f64::total_cmp).1;
        if !(scale.is_finite() && scale > 0.) {
            return Err(error);
        }
        Ok(Self {
            center: add(points[0], middle, 1.),
            normal: unit(area).ok_or(error)?,
            scale,
            section: relative
                .iter()
                .map(|&p| sub(p, middle).map(|x| x / scale))
                .collect(),
            cells: cells.to_vec(),
        })
    }

    /// The stroke is expressed as world-space offsets from the selected patch.
    /// The first offset is the start of the stroke. Tip size is a positive
    /// factor relative to the source profile and twist is measured in degrees.
    pub fn sweep(
        &self,
        path: &[Point],
        tip_size: f64,
        twist: f64,
        max_rings: usize,
    ) -> Result<StrokeSweep, StrokeError> {
        if max_rings == 0 {
            return Err(StrokeError::Budget);
        }
        if !tip_size.is_finite() || tip_size <= 0. || !twist.is_finite() {
            return Err(StrokeError::Profile);
        }
        if !(2..=1024).contains(&path.len()) || !path.iter().flatten().all(|x| x.is_finite()) {
            return Err(StrokeError::Path);
        }
        // Normalize lengths before fitting. Unevenly spaced pointer events and
        // duplicate samples must not bunch up the rings or change their count.
        let mut stroke = vec![[0.; 3]];
        let mut arc = vec![0.];
        let mut total = 0.;
        for &p in &path[1..] {
            let q = sub(p, path[0]).map(|v| v / self.scale);
            let step = length(sub(q, *stroke.last().unwrap()));
            if step > 1e-7 {
                total += step;
                stroke.push(q);
                arc.push(total);
            }
        }
        if !total.is_finite() || total < 0.045 {
            return Err(StrokeError::Path);
        }
        let available = max_rings.min(64);
        if twist.abs() > 65. * available as f64 {
            return Err(StrokeError::Budget);
        }
        let wanted = ((total / 0.73).ceil() as usize)
            .max((twist.abs() / 32.).ceil() as usize)
            .max(1);
        let count = wanted.min(available);
        let at = |s: f64| {
            let j = arc.partition_point(|&t| t < s).clamp(1, arc.len() - 1);
            let t = ((s - arc[j - 1]) / (arc[j] - arc[j - 1])).clamp(0., 1.);
            add(stroke[j - 1], sub(stroke[j], stroke[j - 1]), t)
        };
        let mut spine = vec![[0.; 3]];
        for i in 1..count {
            let s = total * i as f64 / count as f64;
            // A symmetric arclength filter rounds hard mouse corners. Taper
            // the window at either endpoint so a straight stroke stays exact.
            let span = 0.82_f64.min(s).min(total - s);
            let p = at(s);
            let a = add(p, sub(at(s - span), p), 0.25);
            spine.push(add(a, sub(at(s + span), p), 0.25));
        }
        spine.push(*stroke.last().unwrap());
        if wanted > available {
            // A straight stroke can span a long distance with one cell. A
            // full cage must not quietly replace a drawn hook with a chord.
            for (&p, &s) in stroke.iter().zip(&arc) {
                let f = s / total * count as f64;
                let j = (f as usize).min(count - 1);
                let on_segment = add(spine[j], sub(spine[j + 1], spine[j]), f - j as f64);
                if length(sub(p, on_segment)) > 0.36 {
                    return Err(StrokeError::Budget);
                }
            }
        }
        let tangents: Vec<_> = spine
            .windows(2)
            .map(|ab| unit(sub(ab[1], ab[0])).ok_or(StrokeError::Fold))
            .collect::<Result<_, _>>()?;
        let mut old = self.normal;
        let mut profile = self.section.clone();
        let mut last = self.section.clone();
        let mut rings = Vec::with_capacity(count);
        for i in 1..=count {
            let axis = if i < count {
                unit(add(tangents[i - 1], tangents[i], 1.)).ok_or(StrokeError::Fold)?
            } else {
                tangents[i - 1]
            };
            if dot(old, axis) < -1. + 1e-8 {
                return Err(StrokeError::Fold);
            }
            let t = i as f64 / count as f64;
            let (sin, cos) = (twist * t).to_radians().sin_cos();
            let size = 1. + (tip_size - 1.) * t;
            let heading = axis;
            let retreat = sub(spine[i - 1], spine[i]).map(|x| 0.1 * x);
            let trial = |fraction: f64| {
                let axis = unit(add(old, sub(heading, old), fraction))?;
                let v = cross(old, axis);
                let d = 1. + dot(old, axis).clamp(-1., 1.);
                let transported: Vec<_> = profile
                    .iter()
                    .map(|&p| {
                        let perp = cross(v, p);
                        add(add(p, perp, 1.), cross(v, perp), 1. / d)
                    })
                    .collect();
                let ring: Vec<_> = transported
                    .iter()
                    .map(|&p| {
                        let along = dot(axis, p);
                        let radial = add(p, axis, -along);
                        let spun = add(radial.map(|x| x * cos), cross(axis, radial), sin);
                        add(add(spine[i], axis, along), spun, size)
                    })
                    .collect();
                for slots in &self.cells {
                    let p = slots.map(|s| if s % 2 == 0 { last[s / 2] } else { ring[s / 2] });
                    validate_cell(&p).ok()?;
                    // Preserve a little travel at the inside of the turn.
                    // A mathematically valid, almost flat cell looks pinched.
                    let margin = std::array::from_fn(|k| {
                        if slots[k] % 2 == 0 {
                            p[k]
                        } else {
                            add(p[k], retreat, 1.)
                        }
                    });
                    validate_cell(&margin).ok()?;
                }
                Some((axis, transported, ring))
            };
            // A wide patch needs extra room to turn. Keep the artist's spine
            // and the section width, letting the ring lag the local tangent
            // until its inner rail clears the previous section.
            let (axis, next, ring) = if let Some(pose) = trial(1.) {
                pose
            } else {
                let (mut low, mut best) = (0..8)
                    .rev()
                    .find_map(|k| {
                        let f = k as f64 / 8.;
                        trial(f).map(|p| (f, p))
                    })
                    .ok_or(StrokeError::Fold)?;
                let mut high = low + 0.125;
                for _ in 0..8 {
                    let mid = (low + high) * 0.5;
                    if let Some(p) = trial(mid) {
                        low = mid;
                        best = p;
                    } else {
                        high = mid;
                    }
                }
                best
            };
            profile = next;
            rings.push(
                ring.iter()
                    .map(|&p| add(self.center, p, self.scale))
                    .collect(),
            );
            last = ring;
            old = axis;
        }
        Ok(StrokeSweep { rings })
    }
}

#[cfg(target_arch = "wasm32")]
mod wasm {
    use super::*;
    use std::cell::RefCell;
    thread_local! {static DATA:RefCell<Vec<f64>>=const {RefCell::new(Vec::new())};}
    #[no_mangle]
    pub extern "C" fn stroke_input(len: usize) -> *mut f64 {
        if len > 3 * 512 + 8 * 64 + 3 * 1024 {
            return std::ptr::null_mut();
        }
        DATA.with_borrow_mut(|b| {
            b.resize(len, 0.);
            b.as_mut_ptr()
        })
    }
    #[no_mangle]
    pub extern "C" fn stroke_result() -> *const f64 {
        DATA.with_borrow(|b| b.as_ptr())
    }
    #[no_mangle]
    pub extern "C" fn stroke_receivers(n: usize, tips: usize, targets: usize) -> bool {
        DATA.with_borrow_mut(|b| {
            if !(8..=512).contains(&n)
                || !(1..=64).contains(&tips)
                || !(1..=448).contains(&targets)
                || b.len() != 3 * n + 4 * (tips + targets)
            {
                return false;
            }
            let (positions, ids) = b.split_at(3 * n);
            if ids
                .iter()
                .any(|&i| i < 0. || i.fract() != 0. || i >= n as f64)
            {
                return false;
            }
            let quads: Vec<_> = ids
                .as_chunks::<4>()
                .0
                .iter()
                .map(|q| q.map(|i| i as u32))
                .collect();
            let (caps, receivers) = quads.split_at(tips);
            let Some(matched) =
                StrokeSweep::matching_receivers(positions.as_chunks::<3>().0, caps, receivers)
            else {
                return false;
            };
            for (out, i) in b.iter_mut().zip(matched) {
                *out = i as f64;
            }
            true
        })
    }
    fn read_profile(data: &[f64], n: usize, c: usize) -> Result<StrokeProfile, StrokeError> {
        if !(4..=512).contains(&n) || !(1..=64).contains(&c) || data.len() != 3 * n + 8 * c {
            return Err(StrokeError::Patch);
        }
        let (points, slots) = data.split_at(3 * n);
        if slots
            .iter()
            .any(|&v| v < 0. || v.fract() != 0. || v >= 2. * n as f64)
        {
            return Err(StrokeError::Patch);
        }
        let cells: Vec<_> = slots
            .as_chunks::<8>()
            .0
            .iter()
            .map(|c| c.map(|i| i as usize))
            .collect();
        StrokeProfile::new(points.as_chunks::<3>().0, &cells)
    }
    #[no_mangle]
    pub extern "C" fn stroke_profile(n: usize, c: usize) -> u32 {
        DATA.with_borrow_mut(|b| match read_profile(b, n, c) {
            Err(error) => error as u32,
            Ok(p) => {
                b.clear();
                b.extend(p.center);
                b.extend(p.normal);
                b.push(p.scale);
                0
            }
        })
    }
    #[no_mangle]
    pub extern "C" fn stroke_sweep(
        n: usize,
        c: usize,
        s: usize,
        max_rings: usize,
        tip_size: f64,
        twist: f64,
    ) -> u32 {
        DATA.with_borrow_mut(|b| {
            let result = (|| {
                if !(4..=512).contains(&n)
                    || !(1..=64).contains(&c)
                    || !(2..=1024).contains(&s)
                    || b.len() != 3 * n + 8 * c + 3 * s
                {
                    return Err(StrokeError::Path);
                }
                let (data, path) = b.split_at(3 * n + 8 * c);
                let profile = read_profile(data, n, c)?;
                profile.sweep(path.as_chunks::<3>().0, tip_size, twist, max_rings)
            })();
            match result {
                Err(e) => e as u32,
                Ok(out) => {
                    b.clear();
                    b.push(out.rings.len() as f64);
                    for r in out.rings {
                        b.extend_from_slice(r.as_flattened());
                    }
                    0
                }
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn patch(scale: f64, base: Point) -> StrokeProfile {
        let p =
            [[0., 0., 0.], [1., 0., 0.], [0., 1., 0.], [1., 1., 0.]].map(|v| add(base, v, scale));
        StrokeProfile::new(&p, &[[0, 2, 4, 6, 1, 3, 5, 7]]).unwrap()
    }
    #[test]
    fn a_straight_stroke_preserves_the_spine_taper_and_authored_twist() {
        let profile = patch(1., [0.; 3]);
        let sparse = [[0.; 3], [0., 0., 3.]];
        let dense = [
            [0.; 3],
            [0., 0., 0.1],
            [0., 0., 0.1],
            [0., 0., 1.2],
            [0., 0., 3.],
        ];
        let a = profile.sweep(&sparse, 0.5, 90., 63).unwrap();
        let b = profile.sweep(&dense, 0.5, 90., 63).unwrap();
        assert_eq!(a.rings.len(), 5);
        for (ra, rb) in a.rings.iter().zip(&b.rings) {
            assert!(ra.iter().zip(rb).all(|(&p, &q)| length(sub(p, q)) < 1e-12));
        }
        assert!(length(sub(a.rings.last().unwrap()[0], [0.75, 0.25, 3.])) < 1e-12);
    }
    #[test]
    fn a_curving_centerline_keeps_its_section_and_works_in_different_units() {
        let path = [
            [0.; 3],
            [0., 0., 1.],
            [0.3, 0., 2.],
            [1.1, 0., 2.9],
            [2., 0.25, 3.3],
        ];
        let out = patch(1., [0.; 3]).sweep(&path, 1., 0., 12).unwrap();
        let base = [2e6, -6e6, 3e6];
        let other = patch(4., base)
            .sweep(&path.map(|p| p.map(|x| 4. * x)), 1., 0., 12)
            .unwrap();
        for (i, r) in out.rings.iter().enumerate() {
            assert!((length(sub(r[1], r[0])) - 1.).abs() < 1e-10);
            assert!(r
                .iter()
                .zip(&other.rings[i])
                .all(|(&p, &q)| length(sub(add(base, p, 4.), q)) < 1e-8));
        }
        let tip = out.rings.last().unwrap();
        assert!(length(sub(add(tip[0], sub(tip[3], tip[0]), 0.5), [2.5, 0.75, 3.3])) < 1e-10);
    }
    #[test]
    fn a_sweep_requires_a_connected_patch_and_a_valid_first_layer() {
        let profile = patch(1., [0.; 3]);
        assert!(matches!(
            profile.sweep(&[[0.; 3], [0., 0., -3.]], 1., 0., 4),
            Err(StrokeError::Fold)
        ));
        assert!(matches!(
            profile.sweep(&[[0.; 3], [0.; 3]], 1., 0., 4),
            Err(StrokeError::Path)
        ));
        assert!(matches!(
            profile.sweep(&[[0.; 3], [0., 0., 3.]], 1., 0., 0),
            Err(StrokeError::Budget)
        ));
        let points = [
            [0., 0., 0.],
            [1., 0., 0.],
            [0., 1., 0.],
            [1., 1., 0.],
            [3., 0., 0.],
            [4., 0., 0.],
            [3., 1., 0.],
            [4., 1., 0.],
        ];
        assert!(matches!(
            StrokeProfile::new(
                &points,
                &[[0, 2, 4, 6, 1, 3, 5, 7], [8, 10, 12, 14, 9, 11, 13, 15]]
            ),
            Err(StrokeError::Patch)
        ));
    }
    #[test]
    fn limited_capacity_preserves_streamed_endpoints_or_rejects_a_lost_bend() {
        let p = patch(1., [0.; 3]);
        let straight = p.sweep(&[[0.; 3], [0., 0., 4.]], 1., 0., 1).unwrap();
        assert_eq!(straight.rings.len(), 1);
        assert_eq!(straight.rings[0][0], [0., 0., 4.]);
        assert!(matches!(
            p.sweep(&[[0.; 3], [0., 0., 2.], [2., 0., 2.]], 1., 0., 1),
            Err(StrokeError::Budget)
        ));
    }
    #[test]
    fn terminal_weld_requires_one_unique_flush_receiver_per_quad() {
        let cap = [0, 1, 3, 2];
        let target = [6, 7, 5, 4];
        let mut points = [[0., 0., 1.], [1., 0., 1.], [0., 1., 1.], [1., 1., 1.]].repeat(2);
        assert_eq!(
            StrokeSweep::matching_receivers(&points, &[cap], &[cap, target]),
            Some(vec![1])
        );
        assert_eq!(
            StrokeSweep::matching_receivers(&points, &[cap], &[target, target]),
            None
        );
        assert_eq!(
            StrokeSweep::matching_receivers(&points, &[cap, cap], &[target]),
            None
        );
        points[4][2] += 0.08;
        assert_eq!(
            StrokeSweep::matching_receivers(&points, &[cap], &[target]),
            None
        );
    }
}
