//! Join two compatible exterior face islands by reusing their controls.
use crate::hexahedron::{dot, sub};
use crate::{native_cage::boundary_faces, validate_cell, BoundaryFace, HexCage, SubdivisionPlan};
use std::fmt;
#[path = "bridge_overlap.rs"]
mod overlap;
#[path = "region_bridge.rs"]
mod region;
pub(crate) use region::plan_region;
#[cfg(feature = "project")]
pub(crate) use region::stitch_islands;
#[cfg(any(feature = "project", target_arch = "wasm32"))]
pub(crate) use region::{plan_span, side_contacts};
pub use region::{AutoBridgePlan, AutoBridgeSearch, BridgeDrop};

/// Match the two perimeter windings at a flush interface. Each corner must be
/// within one percent of the shortest edge on either patch. An internal face
/// with all four controls already shared requires no weld.
pub(crate) fn flush_corners(positions: &[[f64; 3]], a: [u32; 4], b: [u32; 4]) -> Option<[u32; 4]> {
    if a.iter().all(|v| b.contains(v)) {
        return None;
    }
    let dist2 = |v: u32, w: u32| {
        let d = sub(positions[v as usize], positions[w as usize]);
        dot(d, d)
    };
    let edge2 = [a, b]
        .iter()
        .flat_map(|q| (0..4).map(move |i| dist2(q[i], q[(i + 1) % 4])))
        .fold(f64::INFINITY, f64::min);
    let limit = edge2 * 0.0001;
    (0..4)
        .map(|k| std::array::from_fn(|i| b[(k + 4 - i) % 4]))
        .find(|mapped: &[u32; 4]| a.iter().zip(mapped).all(|(&v, &w)| dist2(v, w) <= limit))
}

#[repr(u32)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BridgeError {
    Selection = 1,
    Touching,
    Limit,
    Geometry,
    Topology,
    Source,
    Islands,
    FaceCount,
    Layout,
    Occupied,
}
impl fmt::Display for BridgeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Selection => "Select distinct exterior faces to bridge.",
            Self::Touching => "The two bridge islands must have separate cells and corners.",
            Self::Limit => "A bridge would exceed the 64-cell limit.",
            Self::Geometry => {
                "These faces cannot form a bridge without folding or flattening a cell."
            }
            Self::Topology => "This bridge would create a pinched or misoriented boundary.",
            Self::Source => "The source cage has invalid cells or control positions.",
            Self::Islands => "Bridge needs exactly two edge-connected face islands.",
            Self::FaceCount => "Both bridge islands must have the same number of faces.",
            Self::Occupied => "Another cell occupies the gap between these faces.",
            Self::Layout => "The two face islands have incompatible quad layouts.",
        })
    }
}
impl std::error::Error for BridgeError {}

impl HexCage {
    /// Return the cell to append, in the usual bit-indexed corner order. The
    /// input addresses are (cell, local side); reversing them gives the same
    /// result. All source controls and cells retain their IDs.
    pub fn plan_bridge(
        &self,
        positions: &[[f64; 3]],
        selection: [(usize, u8); 2],
    ) -> Result<[u32; 8], BridgeError> {
        let added = self.plan_region_bridge(positions, &selection)?;
        Ok(added[0])
    }

    /// Bridge two edge-connected face islands in one validated layer. Input
    /// order is free; returned cells follow source (cell, side) order.
    pub fn plan_region_bridge(
        &self,
        positions: &[[f64; 3]],
        selection: &[(usize, u8)],
    ) -> Result<Vec<[u32; 8]>, BridgeError> {
        if positions.len() != self.subdivision().control_vertex_count() {
            return Err(BridgeError::Source);
        }
        plan_region(positions, self.cells(), self.faces(), selection, false)
    }
}

#[cfg(target_arch = "wasm32")]
mod wasm {
    use super::*;
    use std::cell::RefCell;
    thread_local! { static BUFFER: RefCell<Vec<f64>> = const { RefCell::new(Vec::new()) }; }
    thread_local! { static SIDE_PAIRS: RefCell<Vec<u32>> = const { RefCell::new(Vec::new()) }; }
    #[no_mangle]
    pub extern "C" fn bridge_side_pairs() -> *const u32 {
        SIDE_PAIRS.with_borrow(|pairs| pairs.as_ptr())
    }
    #[no_mangle]
    pub extern "C" fn bridge_side_pair_count() -> usize {
        SIDE_PAIRS.with_borrow(|pairs| pairs.len() / 4)
    }
    #[no_mangle]
    pub extern "C" fn bridge_input(len: usize) -> *mut f64 {
        BUFFER.with_borrow_mut(|buffer| {
            // Input and output share this allocation. Keep the input pointer
            // stable even when the joined cell rows need extra space.
            buffer.resize(len.max(8 * 64), 0.);
            buffer.truncate(len);
            buffer.as_mut_ptr()
        })
    }
    fn read_plan(
        data: &[f64],
        n: usize,
        c: usize,
        selection: &[(usize, u8)],
        freeform: bool,
    ) -> Result<Vec<[u32; 8]>, BridgeError> {
        if !(8..=512).contains(&n) || !(1..=64).contains(&c) || data.len() != 3 * n + 8 * c {
            return Err(BridgeError::Source);
        }
        let (positions, ids) = data.split_at(3 * n);
        if ids
            .iter()
            .any(|v| *v < 0. || *v >= n as f64 || v.fract() != 0.)
        {
            return Err(BridgeError::Source);
        }
        let cells: Vec<_> = ids
            .as_chunks::<8>()
            .0
            .iter()
            .map(|c| c.map(|v| v as u32))
            .collect();
        let faces = boundary_faces(n, &cells).map_err(|_| BridgeError::Source)?;
        SubdivisionPlan::validate_boundary(n, faces.iter().map(|f| f.quad).collect())
            .map_err(|_| BridgeError::Source)?;
        let positions = positions.as_chunks::<3>().0;
        let span = plan_span(positions, &cells, &faces, selection, freeform)?;
        SIDE_PAIRS.with_borrow_mut(|out| {
            out.clear();
            for [(a, sa), (b, sb)] in side_contacts(positions, &span.boundary, c) {
                out.extend([a as u32, sa.into(), b as u32, sb.into()]);
            }
        });
        Ok(span.layer)
    }
    #[no_mangle]
    pub extern "C" fn plan_bridge(
        n: usize,
        c: usize,
        first: usize,
        side_a: usize,
        second: usize,
        side_b: usize,
    ) -> u32 {
        if side_a >= 6 || side_b >= 6 {
            return BridgeError::Selection as u32;
        }
        BUFFER.with_borrow_mut(|data| {
            match read_plan(
                data,
                n,
                c,
                &[(first, side_a as u8), (second, side_b as u8)],
                false,
            ) {
                Ok(cell) => {
                    data[..8].copy_from_slice(&cell[0].map(f64::from));
                    0
                }
                Err(e) => e as u32,
            }
        })
    }
    /// The coordinates and face IDs are still in the input buffer after the
    /// span validator rejects a proposal. Skip parsing a fitted project when
    /// none of its selected faces can form a flush weld.
    #[no_mangle]
    pub extern "C" fn bridge_has_flush_pair(n: usize, c: usize, s: usize) -> bool {
        BUFFER.with_borrow(|data| {
            if !(8..=512).contains(&n)
                || !(1..=64).contains(&c)
                || !(2..=384).contains(&s)
                || !s.is_multiple_of(2)
                || data.len() != 3 * n + 8 * c + 2 * s
            {
                return false;
            }
            let (points, rest) = data.split_at(3 * n);
            let (cells, selection) = rest.split_at(8 * c);
            let mut faces = Vec::with_capacity(s);
            for &[c, f] in selection.as_chunks::<2>().0 {
                if c.fract() != 0. || f.fract() != 0. {
                    return false;
                }
                let Some(cell) = cells.as_chunks::<8>().0.get(c as usize) else {
                    return false;
                };
                let Some(slots) = crate::HEX_FACES.get(f as usize) else {
                    return false;
                };
                let q = slots.map(|i| cell[i] as u32);
                if q.iter().any(|&id| id as usize >= n) {
                    return false;
                }
                faces.push(q);
            }
            // Every selected quad needs an opposed partner. A third island
            // or an unmatched residual quad is handled by the span diagnostic.
            faces.iter().all(|&a| {
                faces
                    .iter()
                    .any(|&b| flush_corners(points.as_chunks::<3>().0, a, b).is_some())
            })
        })
    }
    #[no_mangle]
    pub extern "C" fn plan_bridge_islands(n: usize, c: usize, s: usize, freeform: bool) -> u32 {
        if !(8..=512).contains(&n) || !(1..=64).contains(&c) || s > 384 {
            return BridgeError::Source as u32;
        }
        BUFFER.with_borrow_mut(|data| {
            let len = 3 * n + 8 * c;
            if data.len() != len + 2 * s {
                return BridgeError::Source as u32;
            }
            let mut selection = Vec::with_capacity(s);
            for &[cell, side] in data[len..].as_chunks::<2>().0 {
                if cell.fract() != 0.
                    || side.fract() != 0.
                    || !(0. ..c as f64).contains(&cell)
                    || !(0. ..6.).contains(&side)
                {
                    return BridgeError::Selection as u32;
                }
                selection.push((cell as usize, side as u8));
            }
            match read_plan(&data[..len], n, c, &selection, freeform) {
                Ok(layer) => {
                    data.resize(layer.len() * 8, 0.);
                    for (slots, cell) in data.as_chunks_mut::<8>().0.iter_mut().zip(layer) {
                        *slots = cell.map(f64::from);
                    }
                    0
                }
                Err(e) => e as u32,
            }
        })
    }
}

#[cfg(test)]
#[path = "bridge_tests.rs"]
mod tests;
