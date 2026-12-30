//! Hexahedral cage conventions shared by native topology edits and the editor.
use std::cell::{Cell, RefCell};
use std::fmt;

type Point = [f64; 3];
/// Local corner indices are bits X + 2Y + 4Z, with faces in −X, +X, −Y,
/// +Y, −Z, +Z order. Each face winds outwards.
pub const HEX_FACES: [[usize; 4]; 6] = [
    [0, 4, 6, 2],
    [1, 3, 7, 5],
    [0, 1, 5, 4],
    [2, 6, 7, 3],
    [0, 2, 3, 1],
    [4, 5, 7, 6],
];
fn corner(i: usize) -> Point {
    [1, 2, 4].map(|b| f64::from(i & b != 0))
}
pub(crate) fn sub(a: Point, b: Point) -> Point {
    std::array::from_fn(|i| a[i] - b[i])
}
pub(crate) fn dot(a: Point, b: Point) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
pub(crate) fn cross(a: Point, b: Point) -> Point {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}
fn mean<const N: usize>(p: &[Point; N]) -> Point {
    std::array::from_fn(|a| p.iter().map(|v| v[a] / N as f64).sum())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum CellError {
    Coordinates = 1,
    Fold,
    Corner,
    Flat,
    Collapse,
    Interior,
    InsetWidth,
    Index,
}
impl fmt::Display for CellError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Coordinates => "A cage cell contains an invalid coordinate.",
            Self::Fold => "This cell would fold over.",
            Self::Corner => "This move would invert a cage corner.",
            Self::Flat => "This cell would flatten.",
            Self::Collapse => "This cell would collapse.",
            Self::Interior => "This move would fold the interior of a cage cell.",
            Self::InsetWidth => "Choose an inset width between zero and one.",
            Self::Index => "Invalid cage cell indices.",
        })
    }
}
impl std::error::Error for CellError {}

#[derive(Clone, Copy, Debug)]
pub(crate) struct CellFault {
    pub error: CellError,
    pub face: Option<usize>,
}
impl From<CellError> for CellFault {
    fn from(error: CellError) -> Self {
        Self { error, face: None }
    }
}

/// Validate support-plane separation, corner orientation and the trilinear
/// map throughout the cell. Distances and determinants are measured in
/// units of the longest of this cell's twelve edges.
///
/// While a host allows folds (`set_folds_allowed`), only the coordinates are judged, as of a freeform pose.
pub fn validate_cell(points: &[Point; 8]) -> Result<(), CellError> {
    if FOLDS_ALLOWED.get() {
        inspect_coordinates(points)
    } else {
        inspect_cell(points)
    }
    .map_err(|fault| fault.error)
}

thread_local! {
    /// Whether an edit may be made of cells that are folded: no, unless a host says so.
    static FOLDS_ALLOWED: Cell<bool> = const { Cell::new(false) };
}
/// From here on, until told otherwise, the edits that ask for sound cells (Extrude, Inset, Loop cut and the rest)
/// take folded ones too. Where the cells lie is no matter to what they make: every new control is a weighted mean of
/// the old, and the joins go by the controls' numbers alone. For a host whose drags fold cells freely (Esper, once an
/// edit has been refused); the lab's own page never asks for it.
#[no_mangle]
pub extern "C" fn set_folds_allowed(allowed: bool) {
    FOLDS_ALLOWED.set(allowed);
}

/// Only an unchanged part of a freeform pose may keep a pre-existing fold.
/// Selected parents, new cells and their seams still use the full test.
pub(crate) fn validate_pose_cell(
    points: &[Point; 8],
    allow_crossing: bool,
) -> Result<(), CellError> {
    if allow_crossing {
        inspect_coordinates(points).map_err(|fault| fault.error)
    } else {
        validate_cell(points)
    }
}

/// Even a fully crossed or collapsed cage must fit the field's numeric range.
pub(crate) fn inspect_coordinates(points: &[Point; 8]) -> Result<(), CellFault> {
    let frame = crate::SurfaceFrame::for_positions(points);
    if points.iter().any(|p| {
        p.iter().zip(frame.origin).any(|(&v, o)| {
            !(v - o).is_finite() || (v - o).abs() >= 0.25 * f64::from(f32::MAX).powf(0.25)
        })
    }) {
        return Err(CellError::Coordinates.into());
    }
    Ok(())
}

pub(crate) fn inspect_cell(points: &[Point; 8]) -> Result<(), CellFault> {
    inspect_coordinates(points)?;
    let mut edge_squared = 0_f64;
    for (i, &p) in points.iter().enumerate() {
        for bit in [1, 2, 4] {
            if i & bit == 0 {
                let edge = sub(points[i | bit], p);
                edge_squared = edge_squared.max(dot(edge, edge));
            }
        }
    }
    let scale = edge_squared.sqrt();
    if scale == 0. {
        return Err(CellError::Flat.into());
    }
    let p = points.map(|v| sub(v, points[0]).map(|d| d / scale));
    let center = mean(&p);
    let mut planes = [([0.; 3], 0.); 6];
    for (face, (target, slots)) in planes.iter_mut().zip(HEX_FACES).enumerate() {
        let f = slots.map(|i| p[i]);
        let n = cross(sub(f[2], f[0]), sub(f[3], f[1]));
        let len = dot(n, n).sqrt();
        if len == 0. {
            return Err(CellFault {
                error: CellError::Flat,
                face: Some(face),
            });
        }
        let n = n.map(|v| v / len);
        let d = dot(n, mean(&f));
        if d - dot(n, center) < 1. / 128. {
            return Err(CellFault {
                error: CellError::Fold,
                face: Some(face),
            });
        }
        *target = (n, d);
    }
    for i in 0usize..8 {
        let [a, b, c] = [1, 2, 4].map(|bit| sub(p[i ^ bit], p[i]));
        let sign = if i.count_ones().is_multiple_of(2) {
            1.
        } else {
            -1.
        };
        if sign * dot(a, cross(b, c)) < 0.00017 {
            return Err(CellError::Corner.into());
        }
        let [(a, u), (b, v), (c, w)] = [i & 1, 2 + ((i >> 1) & 1), 4 + (i >> 2)].map(|j| planes[j]);
        let [bc, ca, ab] = [cross(b, c), cross(c, a), cross(a, b)];
        let det = dot(a, bc);
        if det.abs() < 1e-5 {
            return Err(CellError::Flat.into());
        }
        let q = std::array::from_fn(|j| (bc[j] * u + ca[j] * v + ab[j] * w) / det);
        if let Some(face) = planes.iter().position(|&(n, d)| dot(n, q) - d > 0.00007) {
            return Err(CellFault {
                error: CellError::Collapse,
                face: Some(face),
            });
        }
    }
    if !crate::extrusion::oriented(&p) {
        return Err(CellError::Interior.into());
    }
    Ok(())
}

/// A one-sided inset replaces one hexahedron with a core and five shells.
/// Parent coordinates let the host transfer its surface charts exactly.
pub struct HexInset {
    pub positions: [Point; 8],
    pub cells: [[u32; 8]; 6],
    pub parent_coordinates: [[Point; 8]; 6],
    pub cap: [u32; 4],
}
impl HexInset {
    pub fn new(
        ids: [u32; 8],
        points: &[Point; 8],
        first_new: u32,
        face: usize,
        width: f64,
    ) -> Result<Self, CellError> {
        if !(0. < width && width < 1.) {
            return Err(CellError::InsetWidth);
        }
        if face >= 6
            || first_new > u32::MAX - 7
            || ids
                .iter()
                .enumerate()
                .any(|(i, id)| *id >= first_new || ids[..i].contains(id))
        {
            return Err(CellError::Index);
        }
        validate_cell(points)?;
        let grid: [Point; 8] = std::array::from_fn(corner);
        let core_uv = grid.map(|p| {
            std::array::from_fn(|i| {
                if i == face / 2 {
                    if p[i] as usize == face % 2 {
                        p[i]
                    } else {
                        0.5
                    }
                } else {
                    p[i] * (1. - width) + width / 2.
                }
            })
        });
        let positions = core_uv.map(|uvw| {
            let mut p = [0.; 3];
            for (i, src) in points.iter().enumerate() {
                let weight = (0..3)
                    .map(|j| {
                        if grid[i][j] == 1. {
                            uvw[j]
                        } else {
                            1. - uvw[j]
                        }
                    })
                    .product::<f64>();
                for j in 0..3 {
                    p[j] += weight * src[j];
                }
            }
            p
        });
        let core = std::array::from_fn(|i| first_new + i as u32);
        let mut cells = [core; 6];
        let mut parent_coordinates = [core_uv; 6];
        let mut child = 1;
        for (side, slots) in HEX_FACES.iter().enumerate() {
            if face == side {
                continue;
            }
            for &s in slots {
                let other = s ^ (1 << (side / 2));
                cells[child][s] = ids[s];
                cells[child][other] = core[s];
                parent_coordinates[child][s] = grid[s];
                parent_coordinates[child][other] = core_uv[s];
            }
            child += 1;
        }
        for cell in &cells {
            let geometry = cell.map(|id| {
                if id >= first_new {
                    positions[(id - first_new) as usize]
                } else {
                    points[ids.iter().position(|&x| x == id).unwrap()]
                }
            });
            validate_cell(&geometry)?;
        }
        Ok(Self {
            positions,
            cells,
            parent_coordinates,
            cap: HEX_FACES[face].map(|i| core[i]),
        })
    }
}

thread_local! {static BUFFER:RefCell<Vec<f64>>=const{RefCell::new(Vec::new())};}
#[no_mangle]
pub extern "C" fn cage_input(len: usize) -> *mut f64 {
    BUFFER.with_borrow_mut(|b| {
        b.resize(len, 0.);
        b.as_mut_ptr()
    })
}
#[no_mangle]
pub extern "C" fn validate_cells(allow_crossing: bool) -> u32 {
    BUFFER.with_borrow(|buf| {
        let (cells, tail) = buf.as_chunks::<24>();
        if !tail.is_empty() || cells.is_empty() {
            return CellError::Index as u32;
        }
        for cell in cells {
            let p = std::array::from_fn(|i| std::array::from_fn(|a| cell[3 * i + a]));
            if let Err(error) = validate_pose_cell(&p, allow_crossing) {
                return error as u32;
            }
        }
        0
    })
}
#[no_mangle]
pub extern "C" fn inset_cell(first_new: u32, face: usize, width: f64) -> u32 {
    BUFFER.with_borrow_mut(|buf| {
        if buf.len() != 216 {
            return CellError::Index as u32;
        }
        let ids = std::array::from_fn(|i| buf[4 * i] as u32);
        let p = std::array::from_fn(|i| std::array::from_fn(|a| buf[4 * i + 1 + a]));
        let inset = match HexInset::new(ids, &p, first_new, face, width) {
            Ok(v) => v,
            Err(e) => return e as u32,
        };
        buf[..24].copy_from_slice(inset.positions.as_flattened());
        for (i, cell) in inset.cells.iter().enumerate() {
            for (j, &id) in cell.iter().enumerate() {
                let k = 24 + 32 * i + 4 * j;
                buf[k] = f64::from(id);
                buf[k + 1..k + 4].copy_from_slice(&inset.parent_coordinates[i][j]);
            }
        }
        0
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    #[test]
    fn a_change_of_units_preserves_valid_and_collapsed_cells() {
        let mut shape = std::array::from_fn(corner);
        shape[7] = [1.15, 0.91, 1.22];
        let mut flat = shape;
        for p in &mut flat {
            p[2] *= 0.00001;
        }
        let mut reversed = shape;
        reversed.swap(0, 1);
        for (cell, valid) in [(shape, true), (flat, false), (reversed, false)] {
            for size in [0.0001, 1., 10000.] {
                for origin in [[0.; 3], [249., -130., 26.]] {
                    let transformed =
                        cell.map(|p| std::array::from_fn(|i| (p[i] + origin[i]) * size));
                    assert_eq!(validate_cell(&transformed).is_ok(), valid);
                }
            }
        }
    }

    #[test]
    fn one_sided_inset_partitions_each_oriented_face_and_preserves_other_boundaries() {
        let ids = [10, 12, 13, 17, 20, 21, 22, 25];
        let p = std::array::from_fn(corner);
        for (face, slots) in HEX_FACES.iter().enumerate() {
            let layer = HexInset::new(ids, &p, 30, face, 0.35).unwrap();
            assert_eq!(layer.cap, slots.map(|i| 30 + i as u32));
            let mut count = BTreeMap::new();
            for cell in layer.cells {
                for f in HEX_FACES {
                    let mut k = f.map(|i| cell[i]);
                    k.sort_unstable();
                    *count.entry(k).or_insert(0) += 1;
                }
            }
            assert!(count.values().all(|&n| n == 1 || n == 2));
            assert_eq!(count.values().filter(|&&n| n == 1).count(), 10);
            for (i, f) in HEX_FACES.iter().enumerate() {
                let mut k = f.map(|j| ids[j]);
                k.sort_unstable();
                assert_eq!(count.get(&k), if i == face { None } else { Some(&1) });
            }
            for (actual, expected) in layer.positions.iter().zip(layer.parent_coordinates[0]) {
                assert!(actual
                    .iter()
                    .zip(expected)
                    .all(|(&a, b)| (a - b).abs() < 1e-14));
            }
        }
        assert!(HexInset::new(ids, &p, 30, 5, 0.001).is_err());
    }

    #[test]
    fn a_folded_cell_is_sound_to_an_edit_only_while_folds_are_allowed() {
        let ids = [10, 12, 13, 17, 20, 21, 22, 25];
        let sound = std::array::from_fn(corner);
        let mut folded: [Point; 8] = sound;
        folded.swap(4, 7);
        assert!(HexInset::new(ids, &folded, 30, 5, 0.35).is_err());
        set_folds_allowed(true);
        let made = HexInset::new(ids, &folded, 30, 5, 0.35).unwrap();
        let mut lost = folded;
        lost[3][1] = f64::NAN;
        assert_eq!(validate_cell(&lost), Err(CellError::Coordinates));
        set_folds_allowed(false);
        assert!(HexInset::new(ids, &folded, 30, 5, 0.35).is_err());
        // The same cells as of the sound cell, each new control the same mean of the eight.
        let plain = HexInset::new(ids, &sound, 30, 5, 0.35).unwrap();
        assert_eq!(made.cells, plain.cells);
        assert_eq!(made.parent_coordinates, plain.parent_coordinates);
        for (at, uvw) in made.positions.iter().zip(made.parent_coordinates[0]) {
            for a in 0..3 {
                let expected: f64 = (0..8)
                    .map(|i| {
                        let share = (0..3).map(|k| match corner(i)[k] {
                            1. => uvw[k],
                            _ => 1. - uvw[k],
                        });
                        share.product::<f64>() * folded[i][a]
                    })
                    .sum();
                assert!((at[a] - expected).abs() < 1e-12);
            }
        }
    }
}
