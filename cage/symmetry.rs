//! Reflection correspondences for the editable hexahedral lattice.
#[cfg(target_arch = "wasm32")]
use crate::transform::inspect_drag_cell;
use crate::HEX_FACES;
use std::collections::BTreeMap;

type Point = [f64; 3];
type Cell = [u32; 8];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum SymmetryError {
    Input = 1,
    Missing,
    Ambiguous,
    Topology,
}

#[derive(Clone, Debug)]
pub struct CageSymmetry {
    partners: Vec<usize>,
    axis: usize,
    offset: f64,
}

fn tolerance(points: &[Point]) -> f64 {
    let mut span: f64 = 0.;
    let mut magnitude: f64 = 0.;
    for axis in 0..3 {
        let mut bounds = [f64::INFINITY, f64::NEG_INFINITY];
        for p in points {
            bounds[0] = bounds[0].min(p[axis]);
            bounds[1] = bounds[1].max(p[axis]);
        }
        span = span.max(bounds[1] - bounds[0]);
        magnitude = magnitude.max(bounds[0].abs()).max(bounds[1].abs());
    }
    (span * 2e-7).max(magnitude * 6. * f64::EPSILON)
}

impl CageSymmetry {
    pub fn partners(&self) -> &[usize] {
        &self.partners
    }

    /// Every reflected corner must belong to the same mirrored hex and face fan.
    /// Coincident unconnected controls are never welded by proximity.
    pub fn new(
        points: &[Point],
        cells: &[Cell],
        axis: usize,
        offset: f64,
    ) -> Result<Self, SymmetryError> {
        Self::match_controls(points, cells, axis, offset, false)
    }

    pub(crate) fn for_edit(
        points: &[Point],
        cells: &[Cell],
        axis: usize,
        offset: f64,
        freeform: bool,
    ) -> Result<Self, SymmetryError> {
        match Self::new(points, cells, axis, offset) {
            Err(SymmetryError::Topology) if freeform => {
                Self::match_controls(points, cells, axis, offset, true)
            }
            other => other,
        }
    }

    fn match_controls(
        points: &[Point],
        cells: &[Cell],
        axis: usize,
        offset: f64,
        pair_on_plane: bool,
    ) -> Result<Self, SymmetryError> {
        if axis > 2
            || !offset.is_finite()
            || !(8..=512).contains(&points.len())
            || !(1..=64).contains(&cells.len())
            || points.iter().flatten().any(|x| !x.is_finite())
        {
            return Err(SymmetryError::Input);
        }
        let eps = tolerance(points);
        let mut partners = Vec::with_capacity(points.len());
        for (i, &p) in points.iter().enumerate() {
            if (p[axis] - offset).abs() <= eps {
                // A free drag can bring two distinct mirror partners exactly
                // together. Try this only when keeping center controls fixed
                // failed connectivity, and recheck every cell and face below.
                let mut partner = i;
                if pair_on_plane {
                    for (j, q) in points.iter().enumerate() {
                        if i != j
                            && (q[axis] - offset).abs() <= eps
                            && (0..3).all(|k| k == axis || (p[k] - q[k]).abs() <= eps)
                        {
                            if partner != i {
                                return Err(SymmetryError::Ambiguous);
                            }
                            partner = j;
                        }
                    }
                }
                partners.push(partner);
                continue;
            }
            let mut reflected = p;
            reflected[axis] = offset - (p[axis] - offset);
            let mut nearby = points
                .iter()
                .enumerate()
                .filter(|(_, q)| (0..3).all(|k| (q[k] - reflected[k]).abs() <= eps));
            let (id, _) = nearby.next().ok_or(SymmetryError::Missing)?;
            if nearby.next().is_some() {
                return Err(SymmetryError::Ambiguous);
            }
            partners.push(id);
        }
        if partners.iter().enumerate().any(|(i, &j)| partners[j] != i) {
            return Err(SymmetryError::Ambiguous);
        }
        let mut by_corners = BTreeMap::new();
        for (i, cell) in cells.iter().enumerate() {
            let mut key = *cell;
            key.sort_unstable();
            if key[7] as usize >= points.len()
                || key.windows(2).any(|v| v[0] == v[1])
                || by_corners.insert(key, i).is_some()
            {
                return Err(SymmetryError::Topology);
            }
        }
        for cell in cells {
            let reflected = cell.map(|id| partners[id as usize] as u32);
            let mut key = reflected;
            key.sort_unstable();
            let other = cells[*by_corners.get(&key).ok_or(SymmetryError::Topology)?];
            for side in HEX_FACES {
                let face = side.map(|i| reflected[i]);
                if !HEX_FACES.iter().any(|other_side| {
                    let q = other_side.map(|i| other[i]);
                    (0..4).any(|r| (0..4).all(|i| face[i] == q[(r + 4 - i) % 4]))
                }) {
                    return Err(SymmetryError::Topology);
                }
            }
        }
        Ok(Self {
            partners,
            axis,
            offset,
        })
    }

    /// Combine the authored displacements once per matched pair. A selection
    /// spanning the plane keeps its symmetric component. Explicit pins win on
    /// both sides and existing centerline vertices stay on their plane.
    pub fn reflected_pose(
        &self,
        rest: &[Point],
        proposed: &[Point],
        weights: &[f64],
        selected: &[bool],
        pins: &[bool],
    ) -> Result<Vec<Point>, SymmetryError> {
        let n = rest.len();
        if self.axis > 2
            || !self.offset.is_finite()
            || [
                proposed.len(),
                weights.len(),
                selected.len(),
                pins.len(),
                self.partners.len(),
            ]
            .iter()
            .any(|&size| size != n)
            || self
                .partners
                .iter()
                .enumerate()
                .any(|(i, &j)| self.partners.get(j) != Some(&i))
            || weights.iter().any(|w| !(0.0..=1.0).contains(w))
            || rest
                .iter()
                .chain(proposed)
                .flatten()
                .any(|x| !x.is_finite())
        {
            return Err(SymmetryError::Input);
        }
        let mut sides = 0;
        for (i, p) in rest.iter().enumerate() {
            if selected[i] && self.partners[i] != i {
                sides |= if p[self.axis] > self.offset { 1 } else { 2 };
            }
        }
        let mut out = rest.to_vec();
        for (i, &j) in self.partners.iter().enumerate() {
            if j < i || pins[i] || pins[j] || (weights[i] == 0. && weights[j] == 0.) {
                continue;
            }
            if i == j {
                out[i] = proposed[i];
                out[i][self.axis] = rest[i][self.axis];
                continue;
            }
            let mix = if selected[i] != selected[j] {
                f64::from(selected[i])
            } else if sides == 1 || sides == 2 {
                f64::from((rest[i][self.axis] > self.offset) == (sides == 1))
            } else {
                weights[i] / (weights[i] + weights[j])
            };
            for k in 0..3 {
                let sign = if k == self.axis { -1. } else { 1. };
                let d = mix * (proposed[i][k] - rest[i][k])
                    + (1. - mix) * sign * (proposed[j][k] - rest[j][k]);
                out[i][k] += d;
                out[j][k] += sign * d;
            }
        }
        Ok(out)
    }
}

#[cfg(target_arch = "wasm32")]
mod wasm {
    use super::*;
    use std::cell::RefCell;
    thread_local! {static DATA:RefCell<Vec<f64>>=const{RefCell::new(Vec::new())};}
    #[no_mangle]
    pub extern "C" fn symmetry_input(len: usize) -> *mut f64 {
        if len > 10 * 512 + 8 * 64 {
            return std::ptr::null_mut();
        }
        DATA.with_borrow_mut(|buf| {
            buf.resize(len, 0.);
            buf.as_mut_ptr()
        })
    }
    fn cells(data: &[f64], n: usize) -> Option<Vec<Cell>> {
        if data
            .iter()
            .any(|&v| v.fract() != 0. || v < 0. || v >= n as f64)
        {
            return None;
        }
        Some(
            data.as_chunks::<8>()
                .0
                .iter()
                .map(|row| row.map(|v| v as u32))
                .collect(),
        )
    }
    #[no_mangle]
    pub extern "C" fn symmetry_plan(
        n: usize,
        c: usize,
        axis: usize,
        offset: f64,
        freeform: u32,
    ) -> u32 {
        DATA.with_borrow_mut(|buf| {
            if !(8..=512).contains(&n) || !(1..=64).contains(&c) || buf.len() != 3 * n + 8 * c {
                return 1;
            }
            let Some(cells) = cells(&buf[3 * n..], n) else {
                return 1;
            };
            let points = buf[..3 * n].as_chunks::<3>().0;
            let plan = CageSymmetry::for_edit(points, &cells, axis, offset, freeform == 1);
            match plan {
                Ok(plan) => {
                    for (v, id) in buf.iter_mut().zip(plan.partners) {
                        *v = id as f64;
                    }
                    0
                }
                Err(error) => error as u32,
            }
        })
    }
    #[allow(clippy::too_many_arguments)]
    #[no_mangle]
    pub extern "C" fn symmetry_pose(
        n: usize,
        c: usize,
        axis: usize,
        offset: f64,
        op: u32,
        amount: f64,
        ax: f64,
        ay: f64,
        az: f64,
        px: f64,
        py: f64,
        pz: f64,
        allow_crossing: u32,
        freeform: u32,
    ) -> u32 {
        DATA.with_borrow_mut(|buf| {
            if !(8..=512).contains(&n)
                || !(1..=64).contains(&c)
                || buf.len() != 10 * n + 8 * c
                || axis > 2
            {
                return 1;
            }
            let Some(cells) = cells(&buf[10 * n..], n) else {
                return 1;
            };
            let rows = buf[..10 * n].as_chunks::<10>().0;
            if rows
                .iter()
                .any(|r| r[6].fract() != 0. || !(0.0..n as f64).contains(&r[6]))
            {
                return 1;
            }
            let rest: Vec<Point> = rows.iter().map(|r| [r[0], r[1], r[2]]).collect();
            let weights: Vec<_> = rows.iter().map(|r| r[7]).collect();
            let proposed = if op == 4 {
                rows.iter().map(|r| [r[3], r[4], r[5]]).collect()
            } else {
                let Some(transform) = crate::transform::decode(op, amount, [ax, ay, az])
                    .and_then(|t| t.normalized().ok())
                else {
                    return 1;
                };
                rest.iter()
                    .zip(&weights)
                    .map(|(&p, &w)| transform.point(p, [px, py, pz], w))
                    .collect::<Vec<_>>()
            };
            let plan = CageSymmetry {
                axis,
                offset,
                partners: rows.iter().map(|r| r[6] as usize).collect(),
            };
            let selected = rows.iter().map(|r| r[8] != 0.).collect::<Vec<_>>();
            let pins = rows.iter().map(|r| r[9] != 0.).collect::<Vec<_>>();
            let Ok(out) = plan.reflected_pose(&rest, &proposed, &weights, &selected, &pins) else {
                return 1;
            };
            for (i, cell) in cells.iter().enumerate() {
                // Re-enabling limits guards future edits. A pre-existing
                // crossing elsewhere cannot hold back the mirrored selection.
                let unchanged =
                    freeform == 1 && cell.iter().all(|&id| out[id as usize] == rest[id as usize]);
                if let Err(fault) = inspect_drag_cell(
                    cell,
                    &cell.map(|id| out[id as usize]),
                    allow_crossing == 1 || unchanged,
                ) {
                    if matches!(
                        fault.error,
                        crate::CellError::Coordinates | crate::CellError::Index
                    ) {
                        return 1;
                    }
                    return ((i as u32 + 1) << 3) | fault.face.map_or(0, |f| f as u32 + 1);
                }
            }
            for (row, p) in buf.as_chunks_mut::<3>().0.iter_mut().zip(out) {
                *row = p;
            }
            0
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn box_points() -> Vec<Point> {
        (0..8)
            .map(|i| std::array::from_fn(|a| if i & (1 << a) == 0 { -1. } else { 1. }))
            .collect()
    }
    #[test]
    fn closed_box_pairs_axes_and_constrains_shared_edits() {
        let p = box_points();
        let cell = std::array::from_fn(|i| i as u32);
        let mirror = CageSymmetry::new(&p, &[cell], 0, 0.).unwrap();
        let selected: Vec<_> = (0..8).map(|i| i & 1 == 1).collect();
        let w: Vec<_> = selected.iter().map(|&s| f64::from(s)).collect();
        let q = p
            .iter()
            .zip(&selected)
            .map(|(&v, &s)| if s { [v[0] + 0.2, v[1] + 0.4, v[2]] } else { v })
            .collect::<Vec<_>>();
        let mut pins = [false; 8];
        pins[0] = true;
        let next = mirror.reflected_pose(&p, &q, &w, &selected, &pins).unwrap();
        assert_eq!(next[1], p[1]);
        assert_eq!(next[2], [-1.2, 1.4, -1.]);
        assert_eq!(next[3], [1.2, 1.4, -1.]);
        assert!(CageSymmetry::new(&next, &[cell], 0, 0.).is_ok());
    }
    #[test]
    fn coincident_unshared_mates_and_asymmetric_hexahedra_fail() {
        let mut p = box_points();
        let cell = std::array::from_fn(|i| i as u32);
        p[0][0] += 0.001;
        assert_eq!(
            CageSymmetry::new(&p, &[cell], 0, 0.).unwrap_err(),
            SymmetryError::Missing
        );
        p = box_points();
        p.extend(box_points());
        assert_eq!(
            CageSymmetry::new(&p, &[cell, cell.map(|i| i + 8)], 0, 0.).unwrap_err(),
            SymmetryError::Ambiguous
        );
        let mut folded = cell;
        folded.swap(0, 2);
        assert_eq!(
            CageSymmetry::new(&box_points(), &[folded], 0, 0.).unwrap_err(),
            SymmetryError::Topology
        );
    }
    #[test]
    fn coincident_mirror_partners_can_separate_after_a_free_drag() {
        let mut points = box_points();
        let cell = std::array::from_fn(|i| i as u32);
        for id in [2, 3, 6, 7] {
            points[id][0] = 0.;
        }
        assert_eq!(
            CageSymmetry::new(&points, &[cell], 0, 0.).unwrap_err(),
            SymmetryError::Topology
        );
        let mirror = CageSymmetry::match_controls(&points, &[cell], 0, 0., true).unwrap();
        assert_eq!(mirror.partners(), &[1, 0, 3, 2, 5, 4, 7, 6]);
        let weights = [0., 0., 0., 1., 0., 0., 0., 1.];
        let restored = mirror
            .reflected_pose(
                &points,
                &box_points(),
                &weights,
                &weights.map(|w| w == 1.),
                &[false; 8],
            )
            .unwrap();
        assert_eq!(restored, box_points());
        points[2] = points[6];
        assert_eq!(
            CageSymmetry::match_controls(&points, &[cell], 0, 0., true).unwrap_err(),
            SymmetryError::Ambiguous
        );
    }
    #[test]
    fn a_translated_plane_keeps_shared_controls_on_the_center_sheet() {
        let p: Vec<Point> = (0..12)
            .map(|i| [7. + (i % 3) as f64, ((i / 3) % 2) as f64, (i / 6) as f64])
            .collect();
        let cells: Vec<Cell> = (0..2)
            .map(|x| {
                std::array::from_fn(|s| x + ((s & 1) + 3 * ((s >> 1) & 1) + 6 * (s >> 2)) as u32)
            })
            .collect();
        let symmetry = CageSymmetry::new(&p, &cells, 0, 8.).unwrap();
        for i in (1..12).step_by(3) {
            assert_eq!(symmetry.partners()[i], i);
        }
        let mut q = p.clone();
        q[1] = [8.4, 0.2, 0.];
        let mut weights = [0.; 12];
        weights[1] = 1.;
        let selected = weights.map(|w| w > 0.);
        let out = symmetry
            .reflected_pose(&p, &q, &weights, &selected, &[false; 12])
            .unwrap();
        assert_eq!(out[1], [8., 0.2, 0.]);
        assert!(CageSymmetry::new(&out, &cells, 0, 8.).is_ok());
    }
}
