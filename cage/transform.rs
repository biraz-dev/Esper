//! Transform cage controls from one immutable rest state. The editable lattice
//! retains f64 precision; sampling the field is a separate f32 operation.
use crate::hexahedron::{cross, dot, inspect_cell, inspect_coordinates, sub, CellFault};
use crate::{CellError, HexCage};
#[path = "bend_elasticity.rs"]
mod bend_elasticity;
#[path = "drag_limit.rs"]
mod drag_limit;
pub use drag_limit::slide_at_cell_limit;
#[path = "preserve_volume.rs"]
mod preserve_volume;
#[path = "section_fit.rs"]
mod section_fit;
pub use section_fit::{fit_bend_sections, BendSection};
type Point = [f64; 3];

/// Geometry that rejected a transform. Cell indices address the input cage
/// and face indices use HEX_FACES order. A corner or interior fold has no
/// unique blocking face.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TransformFault {
    pub error: CellError,
    pub cell: Option<usize>,
    pub face: Option<usize>,
}
impl From<CellError> for TransformFault {
    fn from(error: CellError) -> Self {
        Self {
            error,
            cell: None,
            face: None,
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub enum ComponentTransform {
    Translate(Point),
    Rotate {
        axis: Point,
        degrees: f64,
    },
    /// A missing axis scales uniformly around the pivot.
    Scale {
        axis: Option<Point>,
        factor: f64,
    },
    /// Scale both directions tangent to a plane, preserving its normal coordinate.
    ScaleInPlane {
        normal: Point,
        factor: f64,
    },
}
impl ComponentTransform {
    pub(crate) fn normalized(self) -> Result<Self, CellError> {
        let unit = |v: Point| {
            let l = dot(v, v).sqrt();
            if l > 0. && l.is_finite() {
                Ok(v.map(|x| x / l))
            } else {
                Err(CellError::Coordinates)
            }
        };
        match self {
            Self::Translate(v) if v.iter().all(|x| x.is_finite()) => Ok(self),
            Self::Rotate { axis, degrees } if degrees.is_finite() => Ok(Self::Rotate {
                axis: unit(axis)?,
                degrees,
            }),
            Self::Scale { axis, factor } if factor.is_finite() => Ok(Self::Scale {
                axis: axis.map(unit).transpose()?,
                factor,
            }),
            Self::ScaleInPlane { normal, factor } if factor.is_finite() => Ok(Self::ScaleInPlane {
                normal: unit(normal)?,
                factor,
            }),
            _ => Err(CellError::Coordinates),
        }
    }
    pub(crate) fn point(self, p: Point, pivot: Point, w: f64) -> Point {
        if w == 0. {
            return p;
        }
        match self {
            Self::Translate(delta) => std::array::from_fn(|i| p[i] + w * delta[i]),
            Self::Rotate { axis, degrees } => {
                let d = sub(p, pivot);
                let (s, c) = (w * degrees).to_radians().sin_cos();
                let perp = cross(axis, d);
                let along = dot(axis, d);
                // The incremental form keeps the incoming coordinate exact
                // along an invariant axis and through a zero-degree rotation.
                std::array::from_fn(|i| p[i] + (axis[i] * along - d[i]) * (1. - c) + s * perp[i])
            }
            Self::Scale { axis, factor } => {
                let d = sub(p, pivot);
                let delta = axis.map_or(d, |a| a.map(|x| x * dot(d, a)));
                std::array::from_fn(|i| p[i] + w * (factor - 1.) * delta[i])
            }
            Self::ScaleInPlane { normal, factor } => {
                let d = sub(p, pivot);
                let height = dot(d, normal);
                std::array::from_fn(|i| p[i] + w * (factor - 1.) * (d[i] - normal[i] * height))
            }
        }
    }
}
#[derive(Clone, Copy)]
enum Precision {
    Authoring,
    PreserveVolume,
    LegacyF32,
}
/// A per-proposal choice, shared with the mirrored transform. The guarded
/// topology tools keep using inspect_cell regardless of the editor setting.
pub(crate) fn inspect_drag_cell(
    ids: &[u32; 8],
    points: &[Point; 8],
    allow_crossing: bool,
) -> Result<(), CellFault> {
    if allow_crossing {
        // Two controls can occupy the same position, but each corner still
        // has to reference a distinct control.
        if ids.iter().enumerate().any(|(k, id)| ids[..k].contains(id)) {
            return Err(CellError::Index.into());
        }
        inspect_coordinates(points)
    } else {
        inspect_cell(points)
    }
}

fn propose(
    source: &[Point],
    cells: &[[u32; 8]],
    weights: &[f64],
    pivot: Point,
    op: ComponentTransform,
    precision: Precision,
    allow_crossing: bool,
) -> Result<Vec<Point>, TransformFault> {
    if source.len() != weights.len() || !pivot.iter().all(|v| v.is_finite()) {
        return Err(CellError::Coordinates.into());
    }
    let op = op.normalized()?;
    let mut positions = Vec::with_capacity(source.len());
    for (&p, &w) in source.iter().zip(weights) {
        if !(0.0..=1.0).contains(&w) {
            return Err(CellError::Coordinates.into());
        }
        let next = op.point(p, pivot, w);
        let next = match precision {
            Precision::Authoring | Precision::PreserveVolume => next,
            Precision::LegacyF32 => next.map(|x| f64::from(x as f32)),
        };
        if next.iter().any(|c| !c.is_finite())
            || (matches!(precision, Precision::LegacyF32)
                && next
                    .iter()
                    .any(|c| c.abs() >= 0.25 * f64::from(f32::MAX).powf(0.25)))
        {
            return Err(CellError::Coordinates.into());
        }
        positions.push(next);
    }
    if matches!(precision, Precision::PreserveVolume) {
        let local_frame = if let ComponentTransform::Rotate { axis, degrees } = op {
            let elastic =
                bend_elasticity::fit(source, cells, weights, pivot, axis, degrees, &mut positions);
            #[cfg(target_arch = "wasm32")]
            wasm::record_rotation(&positions);
            1. - elastic
        } else {
            0.
        };
        return preserve_volume::correct(
            source,
            cells,
            weights,
            op,
            positions,
            local_frame,
            allow_crossing,
        );
    }
    validate_positions(&positions, cells, precision, allow_crossing)?;
    Ok(positions)
}

fn validate_positions(
    positions: &[Point],
    cells: &[[u32; 8]],
    precision: Precision,
    allow_crossing: bool,
) -> Result<(), TransformFault> {
    for (index, cell) in cells.iter().enumerate() {
        let mut p = [[0.; 3]; 8];
        for (&i, v) in cell.iter().zip(&mut p) {
            *v = *positions.get(i as usize).ok_or(CellError::Index)?;
        }
        match precision {
            Precision::Authoring | Precision::PreserveVolume => {
                inspect_drag_cell(cell, &p, allow_crossing).map_err(|fault| TransformFault {
                    cell: Some(index),
                    face: fault.face,
                    error: fault.error,
                })?
            }
            Precision::LegacyF32 if !crate::extrusion::oriented(&p) => {
                return Err(CellError::Interior.into())
            }
            Precision::LegacyF32 => {}
        }
    }
    Ok(())
}
impl HexCage {
    /// Propose a transform while retaining the owner of a rejected constraint.
    pub fn transform_with_feedback(
        &self,
        source: &[Point],
        weights: &[f64],
        pivot: Point,
        op: ComponentTransform,
        preserve_volume: bool,
    ) -> Result<Vec<Point>, TransformFault> {
        if source.len() != self.subdivision().control_vertex_count() {
            return Err(CellError::Index.into());
        }
        let precision = if preserve_volume {
            Precision::PreserveVolume
        } else {
            Precision::Authoring
        };
        propose(source, self.cells(), weights, pivot, op, precision, false)
    }
    /// Returns a validated, complete set of f64 controls. Influences are in
    /// 0..=1. Rotation interpolates angle; translation and scale interpolate
    /// displacement. A failed proposal leaves all caller-owned data intact.
    pub fn transform_components(
        &self,
        source: &[Point],
        weights: &[f64],
        pivot: Point,
        op: ComponentTransform,
    ) -> Result<Vec<Point>, CellError> {
        self.transform_with_feedback(source, weights, pivot, op, false)
            .map_err(|fault| fault.error)
    }
    /// Pull partially weighted controls toward their original cell volumes after
    /// a weighted transform. The selected and unaffected controls remain pinned.
    /// Uniform scale keeps its authored change in volume.
    pub fn transform_preserving_volume(
        &self,
        source: &[Point],
        weights: &[f64],
        pivot: Point,
        op: ComponentTransform,
    ) -> Result<Vec<Point>, CellError> {
        self.transform_with_feedback(source, weights, pivot, op, true)
            .map_err(|fault| fault.error)
    }
}

pub(crate) fn decode(kind: u32, amount: f64, axis: Point) -> Option<ComponentTransform> {
    match kind {
        0 => Some(ComponentTransform::Translate(axis.map(|v| v * amount))),
        1 => Some(ComponentTransform::Rotate {
            axis,
            degrees: amount,
        }),
        2 => Some(ComponentTransform::Scale {
            axis: (axis != [0.; 3]).then_some(axis),
            factor: amount,
        }),
        3 => Some(ComponentTransform::ScaleInPlane {
            normal: axis,
            factor: amount,
        }),
        _ => None,
    }
}
fn apply_buffer(
    data: &mut [f64],
    n: usize,
    c: usize,
    op: ComponentTransform,
    pivot: Point,
    precision: Precision,
    allow_crossing: bool,
) -> Result<(), TransformFault> {
    if !(1..=512).contains(&n) || !(1..=64).contains(&c) || data.len() != 4 * n + 8 * c {
        return Err(CellError::Index.into());
    }
    let (rows, tail) = data.split_at_mut(4 * n);
    let mut positions = Vec::with_capacity(n);
    let mut weights = Vec::with_capacity(n);
    for &[x, y, z, w] in rows.as_chunks::<4>().0 {
        positions.push([x, y, z]);
        weights.push(w);
    }
    let mut cells = Vec::with_capacity(c);
    for row in tail.as_chunks::<8>().0 {
        if row
            .iter()
            .any(|&v| v < 0. || v.fract() != 0. || v >= n as f64)
        {
            return Err(CellError::Index.into());
        }
        cells.push(row.map(|v| v as u32));
    }
    let next = propose(
        &positions,
        &cells,
        &weights,
        pivot,
        op,
        precision,
        allow_crossing,
    )?;
    for (row, p) in rows.as_chunks_mut::<4>().0.iter_mut().zip(next) {
        row[..3].copy_from_slice(&p);
    }
    Ok(())
}
/// Original binary-mask f32 ABI. Preserve the boolean selection interpretation.
pub fn apply(
    input: &mut [f32],
    vertices: usize,
    cells: usize,
    kind: u32,
    amount: f32,
    axis: crate::V,
    pivot: crate::V,
) -> bool {
    let Some(op) = decode(kind, amount.into(), axis.map(f64::from)) else {
        return false;
    };
    if vertices > 512 || cells > 64 || input.len() != 4 * vertices + 8 * cells {
        return false;
    }
    let mut data = input.iter().map(|&x| f64::from(x)).collect::<Vec<_>>();
    for row in data[..4 * vertices].as_chunks_mut::<4>().0 {
        row[3] = f64::from(row[3] != 0.);
    }
    if apply_buffer(
        &mut data,
        vertices,
        cells,
        op,
        pivot.map(f64::from),
        Precision::LegacyF32,
        false,
    )
    .is_err()
    {
        return false;
    }
    for (dst, src) in input[..4 * vertices]
        .as_chunks_mut::<4>()
        .0
        .iter_mut()
        .zip(data.as_chunks::<4>().0)
    {
        for i in 0..3 {
            dst[i] = src[i] as f32;
        }
    }
    true
}

#[cfg(target_arch = "wasm32")]
mod wasm {
    use super::*;
    use std::cell::{Cell, RefCell};
    // Zero means no witness. Bits 3+ hold the one-based index into the
    // supplied cell list; the low bits hold the one-based supporting face.
    thread_local! {static LAST_FAULT:Cell<u32>=const{Cell::new(0)};}
    fn finish(result: Result<(), TransformFault>) -> bool {
        LAST_FAULT.set(
            result
                .as_ref()
                .err()
                .and_then(|f| {
                    f.cell
                        .map(|i| ((i as u32 + 1) << 3) | f.face.map_or(0, |s| s as u32 + 1))
                })
                .unwrap_or(0),
        );
        result.is_ok()
    }
    #[no_mangle]
    pub extern "C" fn transform_fault() -> u32 {
        LAST_FAULT.get()
    }
    thread_local! {static CONTROL:RefCell<Vec<f64>>=const{RefCell::new(Vec::new())};}
    thread_local! {static ROTATION_REFERENCE:RefCell<Vec<Point>>=const{RefCell::new(Vec::new())};}
    pub(super) fn record_rotation(positions: &[Point]) {
        ROTATION_REFERENCE.with_borrow_mut(|reference| {
            reference.clear();
            reference.extend_from_slice(positions);
        });
    }
    /// Weighted rotational pose before volume projection, from the last preserved
    /// turn. The editor uses both poses to evaluate the authored surface charts.
    #[no_mangle]
    pub extern "C" fn rotation_reference_ptr() -> *const f64 {
        ROTATION_REFERENCE.with_borrow(|v| v.as_ptr().cast())
    }
    #[no_mangle]
    pub extern "C" fn transform_input(n: usize) -> *mut f64 {
        if n > 4 * 512 + 8 * 64 {
            return std::ptr::null_mut();
        }
        CONTROL.with_borrow_mut(|buf| {
            buf.resize(n, 0.);
            buf.as_mut_ptr()
        })
    }
    // A trailing i32 is zero for existing JavaScript callers. Only an explicit
    // one allows a crossing and the choice never leaks across gestures.
    #[no_mangle]
    pub extern "C" fn transform_weighted(
        n: usize,
        c: usize,
        kind: u32,
        amount: f64,
        ax: f64,
        ay: f64,
        az: f64,
        px: f64,
        py: f64,
        pz: f64,
        allow_crossing: u32,
    ) -> bool {
        let Some(op) = decode(kind, amount, [ax, ay, az]) else {
            return finish(Err(CellError::Coordinates.into()));
        };
        finish(CONTROL.with_borrow_mut(|buf| {
            apply_buffer(
                buf,
                n,
                c,
                op,
                [px, py, pz],
                Precision::Authoring,
                allow_crossing == 1,
            )
        }))
    }
    #[no_mangle]
    pub extern "C" fn transform_preserve_volume(
        n: usize,
        c: usize,
        kind: u32,
        amount: f64,
        ax: f64,
        ay: f64,
        az: f64,
        px: f64,
        py: f64,
        pz: f64,
        allow_crossing: u32,
    ) -> bool {
        let Some(op) = decode(kind, amount, [ax, ay, az]) else {
            return finish(Err(CellError::Coordinates.into()));
        };
        finish(CONTROL.with_borrow_mut(|buf| {
            apply_buffer(
                buf,
                n,
                c,
                op,
                [px, py, pz],
                Precision::PreserveVolume,
                allow_crossing == 1,
            )
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const BOX: [[u32; 8]; 1] = [[0, 1, 2, 3, 4, 5, 6, 7]];
    fn cube() -> [Point; 8] {
        std::array::from_fn(|i| [1, 2, 4].map(|bit| f64::from(i & bit != 0)))
    }

    #[test]
    fn free_drag_allows_contact_and_crossing_without_weakening_other_proposals() {
        let source = cube();
        let edge = source.map(|p| p[0] * p[2]);
        for precision in [Precision::Authoring, Precision::PreserveVolume] {
            for op in [
                ComponentTransform::Translate([-1., 0., 0.]),
                ComponentTransform::Translate([-1.25, 0., 0.]),
                ComponentTransform::Scale {
                    axis: None,
                    factor: 0.,
                },
                ComponentTransform::Scale {
                    axis: Some([1., 0., 0.]),
                    factor: -0.5,
                },
                ComponentTransform::ScaleInPlane {
                    normal: [0., 0., 1.],
                    factor: -1.,
                },
                ComponentTransform::Rotate {
                    axis: [0., 0., 1.],
                    degrees: 180.,
                },
            ] {
                let drag = |free| propose(&source, &BOX, &edge, [0.; 3], op, precision, free);
                let result = drag(true).unwrap();
                for i in 0..8 {
                    assert_eq!(result[i], op.point(source[i], [0.; 3], edge[i]));
                }
                assert_eq!(drag(false).unwrap_err().cell, Some(0));
            }
        }
    }

    #[test]
    fn preserved_transform_can_resume_and_repair_an_inverted_or_flat_rest_cell() {
        for width in [-0.25, 0.] {
            let source = cube().map(|[x, y, z]| [x * width, y, z]);
            let weights = cube().map(|[x, y, _]| x + (1. - x) * y * 0.5);
            let move_back = ComponentTransform::Translate([2., 0., 0.]);
            let pose = propose(
                &source,
                &BOX,
                &weights,
                [0.; 3],
                move_back,
                Precision::PreserveVolume,
                true,
            )
            .unwrap();
            for i in 0..8 {
                assert_eq!(pose[i], move_back.point(source[i], [0.; 3], weights[i]));
            }
            inspect_cell(pose.as_slice().try_into().unwrap()).unwrap();
        }
    }

    #[test]
    fn free_buffer_rejects_invalid_coordinates_and_indices_atomically() {
        let mut input = [0.; 40];
        for (i, p) in cube().into_iter().enumerate() {
            input[4 * i..4 * i + 3].copy_from_slice(&p);
            input[4 * i + 3] = p[0];
            input[32 + i] = i as f64;
        }
        for (at, bad) in [
            (0, f64::NAN),
            (0, 1e20),
            (3, -0.2),
            (32, 8.),
            (32, 0.5),
            (32, 1.),
        ] {
            let mut data = input;
            data[at] = bad;
            let before = data.map(f64::to_bits);
            let op = ComponentTransform::Translate([-2., 0., 0.]);
            let result = apply_buffer(&mut data, 8, 1, op, [0.; 3], Precision::Authoring, true);
            assert!(result.is_err());
            assert_eq!(data.map(f64::to_bits), before);
        }
    }

    #[test]
    fn a_fold_on_a_remote_cell_reports_its_original_owner_and_support_face() {
        let cells = [[0, 1, 2, 3, 4, 5, 6, 7], [8, 9, 10, 11, 12, 13, 14, 15]];
        let cage = HexCage::new(16, &cells).unwrap();
        let positions: Vec<_> = (0..16)
            .map(|i| {
                [
                    (i & 1) as f64,
                    ((i >> 1) & 1) as f64 + if i >= 8 { 3. } else { 0. },
                    ((i >> 2) & 1) as f64,
                ]
            })
            .collect();
        let weights: Vec<_> = (0..16)
            .map(|i| if i < 8 { 1. } else { (i & 1) as f64 })
            .collect();
        for preserve in [false, true] {
            let fault = cage
                .transform_with_feedback(
                    &positions,
                    &weights,
                    [0.; 3],
                    ComponentTransform::Translate([-0.99, 0., 0.]),
                    preserve,
                )
                .unwrap_err();
            assert_eq!(
                fault,
                TransformFault {
                    error: CellError::Fold,
                    cell: Some(1),
                    face: Some(0)
                }
            );
        }
    }
    #[test]
    fn weighted_arc_and_precision_survive_proposals() {
        let cage = HexCage::new(8, &[[0, 1, 2, 3, 4, 5, 6, 7]]).unwrap();
        let p: Vec<_> = (0..8)
            .map(|s| {
                [1, 2, 4].map(|k| {
                    if s & k != 0 {
                        1.01357924681
                    } else {
                        -0.952638147
                    }
                })
            })
            .collect();
        let weights = [0., 0., 0., 0., 0.25, 0.5, 0.75, 1.];
        let q = cage
            .transform_components(
                &p,
                &weights,
                [0.; 3],
                ComponentTransform::Translate([0., 0., 0.000000021]),
            )
            .unwrap();
        for i in 0..8 {
            assert_eq!(q[i][..2], p[i][..2]);
            assert_eq!(q[i][2], p[i][2] + 0.000000021 * weights[i]);
        }
        let r = cage
            .transform_components(
                &p,
                &weights,
                [0.; 3],
                ComponentTransform::Rotate {
                    axis: [0., 0., 2.],
                    degrees: 20.,
                },
            )
            .unwrap();
        for i in 0..8 {
            assert_eq!(r[i][2], p[i][2]);
            assert!((r[i][0].hypot(r[i][1]) - p[i][0].hypot(p[i][1])).abs() < 1e-12);
            let expected = (20. * weights[i]).to_radians();
            assert!(
                (r[i][0] - (p[i][0] * expected.cos() - p[i][1] * expected.sin())).abs() < 1e-12
            );
        }
        assert!(cage
            .transform_components(
                &p,
                &weights,
                [0.; 3],
                ComponentTransform::Translate([0., 0., -12.])
            )
            .is_err());
    }
}
