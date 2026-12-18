//! Local brush relaxation on the exterior quad cage.
use crate::hexahedron::{cross, dot, sub, validate_cell};
use crate::{native_cage::boundary_faces, CageSymmetry};

/// Compute simultaneous offsets. Tangential motion evens out spacing, while
/// a smaller normal component softens bumps without rapidly thinning limbs.
/// The caller supplies a mask for pins, creases and the editing footprint.
pub fn relax_offsets(points: &[[f64; 3]], quads: &[[u32; 4]]) -> Option<Vec<[f64; 3]>> {
    surface_offsets(points, quads, false, false)
}

fn surface_offsets(
    points: &[[f64; 3]],
    quads: &[[u32; 4]],
    inflate: bool,
    allow_crossing: bool,
) -> Option<Vec<[f64; 3]>> {
    if points.len() > 512 || quads.len() > 384 || points.iter().flatten().any(|x| !x.is_finite()) {
        return None;
    }
    let mut offsets = vec![[0.; 3]; points.len()];
    let mut normals = offsets.clone();
    let mut count = vec![0; points.len()];
    let mut shortest = vec![f64::INFINITY; points.len()];
    let mut total = vec![0.; points.len()];
    for q in quads {
        if q.iter().any(|&i| i as usize >= points.len()) {
            return None;
        }
        let [a, b, c, d] = q.map(|i| points[i as usize]);
        let n = cross(sub(c, a), sub(d, b));
        // A closed, consistently wound quad shell visits each outgoing edge once.
        for j in 0..4 {
            let i = q[j] as usize;
            let edge = sub(points[q[(j + 1) % 4] as usize], points[i]);
            let length = dot(edge, edge).sqrt();
            shortest[i] = shortest[i].min(length);
            total[i] += length;
            count[i] += 1;
            for k in 0..3 {
                offsets[i][k] += edge[k];
                normals[i][k] += n[k];
            }
        }
    }
    for (i, d) in offsets.iter_mut().enumerate() {
        if count[i] == 0 {
            continue;
        }
        *d = d.map(|x| x / f64::from(count[i]));
        // A coincident neighbor would otherwise pin both controls forever.
        // Only a deliberate Relax stroke can soften this pinch. Scale the
        // recovery step by the other edges in the local ring.
        if allow_crossing && !inflate {
            shortest[i] = shortest[i].max(0.25 * total[i] / f64::from(count[i]));
        }
        let n = normals[i];
        let nn = dot(n, n);
        if nn <= 0. && (inflate || !allow_crossing) {
            *d = [0.; 3];
            continue;
        }
        if inflate {
            // Sum the oriented quad area vectors before normalization. Toward
            // a tunnel this points into the opening; on a limb it points out.
            let scale = 0.22 * shortest[i] / nn.sqrt();
            *d = n.map(|v| scale * v);
            continue;
        }
        if nn > 0. {
            let normal_part = dot(*d, n) / nn;
            for k in 0..3 {
                d[k] -= 0.75 * normal_part * n[k];
            }
        }
        let len = dot(*d, *d).sqrt();
        if len <= 32. * f64::EPSILON * shortest[i] {
            *d = [0.; 3];
        } else {
            let scale = (0.22 * shortest[i] / len).min(1.);
            *d = d.map(|x| x * scale);
        }
    }
    Some(offsets)
}

/// A stroke keeps one rest pose. Each surface dab accumulates a fraction of
/// the same bounded offset. Validation happens in dab order, independent of
/// when the UI presents a frame.
pub struct RelaxStroke {
    allow_crossing: bool,
    rest: Vec<[f64; 3]>,
    positions: Vec<[f64; 3]>,
    offsets: Vec<[f64; 3]>,
    cells: Vec<[u32; 8]>,
    incident: Vec<u64>,
    partners: Vec<usize>,
    weights: Vec<f64>,
    changes: Vec<(usize, f64)>,
}

#[derive(Default, Debug)]
pub struct RelaxDab {
    pub moved: bool,
    /// Index of the cell that limited this dab.
    pub limit: Option<usize>,
}

impl RelaxStroke {
    /// Mobility is in [0, 1]. Zero holds pinned or fully creased corners.
    pub fn new(
        rest: &[[f64; 3]],
        cells: &[[u32; 8]],
        mobility: &[f64],
        mirror: Option<(usize, f64)>,
    ) -> Option<Self> {
        Self::from_surface(rest, cells, mobility, mirror, false, false)
    }

    /// Inflate the exterior along its area-weighted cage normals, with the
    /// same bounded step, locks, mirror pairing and fold limits as Relax.
    pub fn new_inflate(
        rest: &[[f64; 3]],
        cells: &[[u32; 8]],
        mobility: &[f64],
        mirror: Option<(usize, f64)>,
    ) -> Option<Self> {
        Self::from_surface(rest, cells, mobility, mirror, true, false)
    }

    fn from_surface(
        rest: &[[f64; 3]],
        cells: &[[u32; 8]],
        mobility: &[f64],
        mirror: Option<(usize, f64)>,
        inflate: bool,
        allow_crossing: bool,
    ) -> Option<Self> {
        if mobility.len() != rest.len() || mobility.iter().any(|m| !(0.0..=1.0).contains(m)) {
            return None;
        }
        let faces = boundary_faces(rest.len(), cells).ok()?;
        let quads: Vec<_> = faces.iter().map(|f| f.quad.vertices).collect();
        let mut offsets = surface_offsets(rest, &quads, inflate, allow_crossing)?;
        let mut incident = vec![0; rest.len()];
        for (ci, cell) in cells.iter().enumerate() {
            let points = cell.map(|id| rest[id as usize]);
            if allow_crossing {
                crate::hexahedron::inspect_coordinates(&points).ok()?;
            } else {
                validate_cell(&points).ok()?;
            }
            for &id in cell {
                incident[id as usize] |= 1u64 << ci;
            }
        }
        let mut partners: Vec<_> = (0..rest.len()).collect();
        if let Some((axis, plane)) = mirror {
            let mirror = CageSymmetry::for_edit(rest, cells, axis, plane, allow_crossing).ok()?;
            partners.copy_from_slice(mirror.partners());
            for (i, &j) in partners.iter().enumerate() {
                if i == j {
                    offsets[i][axis] = 0.;
                } else if i < j {
                    #[allow(clippy::needless_range_loop)]
                    for k in 0..3 {
                        let sign = if k == axis { -1. } else { 1. };
                        let d = (offsets[i][k] + sign * offsets[j][k]) * 0.5;
                        offsets[i][k] = d;
                        offsets[j][k] = sign * d;
                    }
                }
            }
        }
        for (i, d) in offsets.iter_mut().enumerate() {
            let factor = mobility[i].min(mobility[partners[i]]);
            *d = d.map(|x| factor * x);
        }
        Some(Self {
            allow_crossing,
            rest: rest.to_vec(),
            positions: rest.to_vec(),
            offsets,
            cells: cells.to_vec(),
            incident,
            partners,
            weights: vec![0.; rest.len()],
            changes: Vec::with_capacity(rest.len()),
        })
    }

    pub fn positions(&self) -> &[[f64; 3]] {
        &self.positions
    }

    /// Re-evaluate an absolute amount against the same rest cage.
    pub fn reset(&mut self) {
        self.positions.copy_from_slice(&self.rest);
        self.weights.fill(0.);
        self.changes.clear();
    }

    fn point(&self, i: usize, weight: f64) -> [f64; 3] {
        std::array::from_fn(|k| self.rest[i][k] + weight * self.offsets[i][k])
    }

    fn position_dab(&mut self, fraction: f64) {
        for &(i, increment) in &self.changes {
            self.positions[i] = self.point(i, self.weights[i] + fraction * increment);
        }
    }

    fn first_fault(&self, mut cells: u64) -> Option<usize> {
        while cells != 0 {
            let ci = cells.trailing_zeros() as usize;
            let points = self.cells[ci].map(|id| self.positions[id as usize]);
            let fault = if self.allow_crossing {
                crate::hexahedron::inspect_coordinates(&points).is_err()
            } else {
                validate_cell(&points).is_err()
            };
            if fault {
                return Some(ci);
            }
            cells &= cells - 1;
        }
        None
    }

    /// Apply one dab with per-corner gains in [0, 1]. A fold only clips
    /// this increment. Earlier work stays in place when a later dab hits a limit.
    pub fn dab(&mut self, gains: &[f64]) -> Option<RelaxDab> {
        if gains.len() != self.rest.len() || gains.iter().any(|w| !(0.0..=1.0).contains(w)) {
            return None;
        }
        self.changes.clear();
        let mut cells = 0;
        for (i, &gain) in gains.iter().enumerate() {
            // Crossing the mirror seam must not apply the same dab twice.
            let gain = gain.max(gains[self.partners[i]]);
            if gain == 0. || self.offsets[i] == [0.; 3] {
                continue;
            }
            let increment = gain * (1. - self.weights[i]);
            if self.point(i, self.weights[i] + increment) == self.positions[i] {
                // Tiny dabs on a far-translated model can add up to a
                // representable movement even when this one rounded away.
                self.weights[i] += increment;
            } else {
                self.changes.push((i, increment));
                cells |= self.incident[i];
            }
        }
        if self.changes.is_empty() {
            return Some(RelaxDab::default());
        }
        self.position_dab(1.);
        let limit = self.first_fault(cells);
        let mut fraction = 1.;
        if limit.is_some() {
            let (mut lo, mut hi) = (0., 1.);
            for _ in 0..12 {
                let mid = (lo + hi) * 0.5;
                self.position_dab(mid);
                if self.first_fault(cells).is_some() {
                    hi = mid;
                } else {
                    lo = mid;
                }
            }
            fraction = lo;
            self.position_dab(fraction);
        }
        let mut moved = false;
        for &(i, increment) in &self.changes {
            moved |= self.positions[i] != self.point(i, self.weights[i]);
            self.weights[i] += fraction * increment;
        }
        Some(RelaxDab { moved, limit })
    }
}

#[cfg(target_arch = "wasm32")]
mod wasm {
    use super::RelaxStroke;
    use std::cell::RefCell;
    thread_local! {static BUFFER:RefCell<Vec<f64>> = const {RefCell::new(Vec::new())};}
    thread_local! {static STROKE_INPUT:RefCell<Vec<f64>> = const {RefCell::new(Vec::new())};}
    thread_local! {static STROKE:RefCell<Option<RelaxStroke>> = const {RefCell::new(None)};}
    #[no_mangle]
    pub extern "C" fn relax_input(n: usize, q: usize) -> *mut f64 {
        if !(8..=512).contains(&n) || !(1..=384).contains(&q) {
            return std::ptr::null_mut();
        }
        BUFFER.with_borrow_mut(|b| {
            b.resize(3 * n + 4 * q, 0.);
            b.as_mut_ptr()
        })
    }
    #[no_mangle]
    pub extern "C" fn relax_plan(n: usize, q: usize) -> bool {
        if n > 512 || q > 384 {
            return false;
        }
        BUFFER.with_borrow_mut(|b| {
            if b.len() != 3 * n + 4 * q {
                return false;
            }
            let (p, faces) = b.split_at(3 * n);
            let faces: Vec<_> = faces
                .as_chunks::<4>()
                .0
                .iter()
                .map(|f| f.map(|v| v as u32))
                .collect();
            let Some(result) = super::relax_offsets(p.as_chunks::<3>().0, &faces) else {
                return false;
            };
            b[..3 * n].copy_from_slice(result.as_flattened());
            true
        })
    }

    #[no_mangle]
    pub extern "C" fn relax_stroke_input(n: usize, cells: usize) -> *mut f64 {
        if !(8..=512).contains(&n) || !(1..=64).contains(&cells) {
            return std::ptr::null_mut();
        }
        STROKE_INPUT.with_borrow_mut(|b| {
            b.resize(4 * n + 8 * cells, 0.);
            b.as_mut_ptr()
        })
    }
    #[no_mangle]
    pub extern "C" fn relax_stroke_begin(n: usize, cells: usize, axis: i32, plane: f64) -> bool {
        sculpt_stroke_begin(n, cells, axis, plane, false, false)
    }
    #[no_mangle]
    pub extern "C" fn sculpt_stroke_begin(
        n: usize,
        cells: usize,
        axis: i32,
        plane: f64,
        inflate: bool,
        allow_crossing: bool,
    ) -> bool {
        let stroke = STROKE_INPUT.with_borrow(|b| {
            if !(8..=512).contains(&n) || !(1..=64).contains(&cells) || b.len() != 4 * n + 8 * cells
            {
                return None;
            }
            let (rest, tail) = b.split_at(3 * n);
            let (mobility, indices) = tail.split_at(n);
            let mut cells = Vec::with_capacity(cells);
            for q in indices.as_chunks::<8>().0 {
                if q.iter()
                    .any(|v| v.fract() != 0. || !(0.0..n as f64).contains(v))
                {
                    return None;
                }
                cells.push(q.map(|v| v as u32));
            }
            RelaxStroke::from_surface(
                rest.as_chunks::<3>().0,
                &cells,
                mobility,
                (axis != -1).then_some((axis as usize, plane)),
                inflate,
                allow_crossing,
            )
        });
        let valid = stroke.is_some();
        STROKE.set(stroke);
        valid
    }
    #[no_mangle]
    pub extern "C" fn sculpt_reset() -> bool {
        STROKE.with_borrow_mut(|s| {
            let Some(stroke) = s else { return false };
            stroke.reset();
            true
        })
    }
    #[no_mangle]
    pub extern "C" fn relax_dab() -> i32 {
        STROKE.with_borrow_mut(|s| {
            let Some(stroke) = s else { return -1 };
            STROKE_INPUT.with_borrow(|b| {
                b.get(..stroke.positions().len())
                    .and_then(|gains| stroke.dab(gains))
                    .map_or(-1, |d| {
                        i32::from(d.moved) | (d.limit.map_or(0, |ci| ci as i32 + 1) << 1)
                    })
            })
        })
    }
    #[no_mangle]
    pub extern "C" fn relax_positions() -> *const f64 {
        STROKE.with_borrow(|s| {
            s.as_ref().map_or(std::ptr::null(), |stroke| {
                stroke.positions().as_flattened().as_ptr()
            })
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const CUBE: [u32; 8] = [0, 1, 2, 3, 4, 5, 6, 7];
    fn box_points() -> [[f64; 3]; 8] {
        CUBE.map(|id| [1, 2, 4].map(|bit| if id & bit == 0 { -0.72 } else { 0.72 }))
    }

    #[test]
    fn relax_can_separate_coincident_edges_and_reach_across_a_fold() {
        let mut points = box_points();
        for gap in [0., -0.2] {
            for i in [3, 7] {
                points[i][0] = points[i - 1][0] + gap;
            }
            let mut mobility = [1.; 8];
            mobility[2] = 0.;
            assert!(RelaxStroke::new(&points, &[CUBE], &mobility, None).is_none());
            let mut brush =
                RelaxStroke::from_surface(&points, &[CUBE], &mobility, None, false, true).unwrap();
            let mut gains = [0.; 8];
            gains[2] = 1.;
            gains[3] = 1.;
            let dab = brush.dab(&gains).unwrap();
            assert!(dab.moved && dab.limit.is_none());
            assert_eq!(brush.positions()[2], points[2]);
            assert!(brush.positions()[3][0] > points[3][0]);
            brush.reset();
            assert_eq!(brush.positions(), points);
        }
    }

    #[test]
    fn relax_mirrors_a_dab_even_when_two_partners_coincide() {
        let mut points = box_points();
        for i in [2, 3, 6, 7] {
            points[i][0] = 0.;
        }
        let mut brush =
            RelaxStroke::from_surface(&points, &[CUBE], &[1.; 8], Some((0, 0.)), false, true)
                .unwrap();
        let mut gains = [0.; 8];
        gains[2] = 1.;
        assert!(brush.dab(&gains).unwrap().moved);
        let p = brush.positions();
        assert!(p[2][0] < 0.);
        assert_eq!(p[3], [-p[2][0], p[2][1], p[2][2]]);
    }

    #[test]
    fn inflate_follows_exterior_normals_and_leaves_interior_and_pins_fixed() {
        let points: Vec<_> = (0..27)
            .map(|id| [id % 3, id / 3 % 3, id / 9].map(|v| f64::from(v) - 1.))
            .collect();
        let cells = CUBE.map(|cell| {
            let origin = (cell & 1) + 3 * ((cell >> 1) & 1) + 9 * (cell >> 2);
            CUBE.map(|id| origin + (id & 1) + 3 * ((id >> 1) & 1) + 9 * (id >> 2))
        });
        let mut mobility = [1.; 27];
        mobility[4] = 0.;
        let mut brush = RelaxStroke::new_inflate(&points, &cells, &mobility, None).unwrap();
        let result = brush.dab(&[1.; 27]).unwrap();
        assert!(result.moved && result.limit.is_none());
        for (id, (&p, &q)) in points.iter().zip(brush.positions()).enumerate() {
            if id == 4 || id == 13 {
                assert_eq!(p, q);
            } else {
                let delta = sub(q, p);
                assert!(dot(delta, p) > 0.);
                assert!(dot(cross(delta, p), cross(delta, p)) < 1e-20);
                assert!((dot(delta, delta).sqrt() - 0.22).abs() < 1e-12);
            }
        }
    }

    #[test]
    fn whole_model_amount_always_restarts_from_rest() {
        let points = box_points();
        for inflate in [false, true] {
            let mut brush =
                RelaxStroke::from_surface(&points, &[CUBE], &[1.; 8], None, inflate, false)
                    .unwrap();
            brush.dab(&[0.4; 8]).unwrap();
            let reference = brush.positions().to_vec();
            for strength in [0.8, 0.25, 1.0] {
                brush.reset();
                assert_eq!(brush.positions(), &points);
                brush.dab(&[strength; 8]).unwrap();
                assert_ne!(brush.positions(), reference);
            }
            brush.reset();
            brush.dab(&[0.4; 8]).unwrap();
            assert_eq!(brush.positions(), reference);
        }
    }

    #[test]
    fn a_fold_only_limits_the_current_dab() {
        let cube = box_points();
        let inset = crate::HexInset::new(CUBE, &cube, 8, 5, 0.04).unwrap();
        let mut points = [cube, inset.positions].concat();
        points.extend(cube.map(|[x, y, z]| [x + 3., y, z]));
        let mut cells = inset.cells.to_vec();
        cells.push(CUBE.map(|id| id + 16));
        let mut brush = RelaxStroke::new(&points, &cells, &[1.; 24], None).unwrap();
        let mut dab = [0.; 24];
        dab[23] = 0.6;
        assert!(brush.dab(&dab).unwrap().moved);
        let prior = brush.positions()[23];
        dab[23] = 0.;
        dab[0] = 1.;
        let clipped = brush.dab(&dab).unwrap();
        assert!(clipped.moved && clipped.limit.is_some());
        assert_eq!(brush.positions()[23], prior);
        assert_ne!(brush.positions()[0], points[0]);
        for cell in &cells {
            validate_cell(&cell.map(|id| brush.positions()[id as usize])).unwrap();
        }
        let held = brush.positions()[0];
        dab[0] = 0.;
        dab[23] = 0.6;
        assert!(brush.dab(&dab).unwrap().limit.is_none());
        assert_ne!(brush.positions()[23], prior);
        assert_eq!(brush.positions()[0], held);
    }

    #[test]
    fn mirror_seam_uses_one_dose_and_respects_mobility() {
        let points = box_points();
        let mut mobility = [1.; 8];
        mobility[5] = 0.;
        mobility[7] = 0.5;
        let new_brush = || RelaxStroke::new(&points, &[CUBE], &mobility, Some((0, 0.))).unwrap();
        let mut left = new_brush();
        let mut both = new_brush();
        let dab = CUBE.map(|i| if i & 1 == 0 { 0.6 } else { 0. });
        left.dab(&dab).unwrap();
        both.dab(&[0.6; 8]).unwrap();
        assert_eq!(left.positions(), both.positions());
        assert_eq!(left.positions()[4..6], points[4..6]);
        let free = sub(left.positions()[2], points[2]);
        let creased = sub(left.positions()[6], points[6]);
        for k in 0..3 {
            assert!((creased[k].abs() - free[k].abs() * 0.5).abs() < 1e-14);
        }
        assert!(!left.dab(&[0.; 8]).unwrap().moved);
        assert!(left.dab(&[f64::NAN; 8]).is_none());
    }

    #[test]
    fn light_dabs_accumulate_below_world_coordinate_precision() {
        let points = box_points().map(|p| p.map(|x| x + 1.0e10));
        let make = || RelaxStroke::new(&points, &[CUBE], &[1.; 8], None).unwrap();
        let mut light = make();
        let mut dab = [0.; 8];
        dab[7] = 1.0e-6;
        assert!(!light.dab(&dab).unwrap().moved);
        for _ in 1..100 {
            light.dab(&dab).unwrap();
        }
        let mut combined = make();
        dab[7] = 1. - (1.0_f64 - dab[7]).powi(100);
        assert!(combined.dab(&dab).unwrap().moved);
        assert_eq!(light.positions(), combined.positions());
    }

    #[test]
    fn regular_flat_control_stays_and_displaced_control_recenters() {
        let quads = [[0, 1, 4, 3], [1, 2, 5, 4], [3, 4, 7, 6], [4, 5, 8, 7]];
        let mut points: Vec<_> = (0..9)
            .map(|i| [(i % 3) as f64, (i / 3) as f64, 0.])
            .collect();
        assert_eq!(relax_offsets(&points, &quads).unwrap()[4], [0.; 3]);
        points[4][0] += 0.35;
        points[4][2] += 0.2;
        let d = relax_offsets(&points, &quads).unwrap()[4];
        assert!(d[0] < 0. && d[2] < 0. && d[0].abs() > d[2].abs());
        assert!(dot(d, d).sqrt() <= 0.22);
    }
}
