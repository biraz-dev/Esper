//! Move an existing surface path along the adjacent edges of its two face strips.
use crate::{validate_cell, BoundaryFace, CellError, HexCage, HEX_FACES};
use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

type Edge = [u32; 2];
type Face = [u32; 4];
type Sides = BTreeMap<u32, Edge>;
fn key(mut edge: Edge) -> Edge {
    edge.sort_unstable();
    edge
}
fn borders(face: Face) -> [Edge; 4] {
    std::array::from_fn(|i| [face[i], face[(i + 1) % 4]])
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EdgeSlideError {
    Edge,
    Branch,
    Disconnected,
    Turn,
    Layer,
    Fraction,
    Cell(CellError),
}
impl EdgeSlideError {
    fn message(self) -> &'static str {
        match self {
            Self::Edge => "Select an edge on the outside of the cage.",
            Self::Branch => "The selection branches. Select one continuous edge chain or loop.",
            Self::Disconnected => "The edges are disconnected. Select one connected chain or loop.",
            Self::Turn => "The side rails change at a corner or pole. End the selection there or choose a regular loop.",
            Self::Layer => "This loop has an ambiguous interior layer. Choose a regular cross-section or a shorter chain.",
            Self::Fraction => "Enter a slide greater than −100% and less than +100%.",
            Self::Cell(_) => "This slide would fold or flatten a cage cell. Reduce the amount or try the other direction.",
        }
    }
}
impl fmt::Display for EdgeSlideError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.message())
    }
}
impl std::error::Error for EdgeSlideError {}

/// Each rail is `[negative neighbor, moving control, positive neighbor]`.
/// Its orientation is independent of selection order and cell storage order.
#[derive(Debug)]
pub struct EdgeSlide {
    rails: Vec<[u32; 3]>,
    vertex_count: usize,
    cells: Vec<[u32; 8]>,
}
impl HexCage {
    pub fn plan_edge_slide(&self, selected: &[Edge]) -> Result<EdgeSlide, EdgeSlideError> {
        EdgeSlide::build(
            self.subdivision().control_vertex_count(),
            self.cells(),
            self.faces(),
            selected,
        )
    }
}
impl EdgeSlide {
    fn build(
        vertex_count: usize,
        cells: &[[u32; 8]],
        faces: &[BoundaryFace],
        selected: &[Edge],
    ) -> Result<Self, EdgeSlideError> {
        use EdgeSlideError::*;
        let mut neighbors: BTreeMap<u32, BTreeSet<u32>> = BTreeMap::new();
        let mut edges = BTreeSet::new();
        for &[a, b] in selected {
            if a == b || !edges.insert(key([a, b])) {
                return Err(Edge);
            }
            neighbors.entry(a).or_default().insert(b);
            neighbors.entry(b).or_default().insert(a);
        }
        if edges.is_empty() {
            return Err(Edge);
        }
        if neighbors.values().any(|n| n.len() > 2) {
            return Err(Branch);
        }
        let start = neighbors
            .iter()
            .find_map(|(&v, n)| (n.len() == 1).then_some(v));
        let closed = start.is_none();
        let mut a = start.unwrap_or(*neighbors.first_key_value().unwrap().0);
        let mut visited = BTreeSet::new();
        let mut chain = Vec::with_capacity(edges.len());
        while let Some(&b) = neighbors[&a]
            .iter()
            .find(|&&b| !visited.contains(&key([a, b])))
        {
            visited.insert(key([a, b]));
            chain.push([a, b]);
            a = b;
        }
        if visited != edges {
            return Err(Disconnected);
        }
        // Outward winding assigns each neighboring quad a consistent side,
        // including around a bent arm where a world-space sign would flip.
        let mut strips = BTreeMap::new();
        for face in faces {
            let q = face.quad.vertices;
            for (i, e) in borders(q).into_iter().enumerate() {
                if edges.contains(&key(e))
                    && strips.insert(e, [q[(i + 3) % 4], q[(i + 2) % 4]]).is_some()
                {
                    return Err(Turn);
                }
            }
        }
        let mut sides = Sides::new();
        for [a, b] in chain {
            let (&[mb, ma], &plus) = strips.get(&[b, a]).zip(strips.get(&[a, b])).ok_or(Edge)?;
            let minus = [ma, mb];
            for (i, id) in [a, b].into_iter().enumerate() {
                let rail = [minus[i], plus[i]];
                if rail[0] == rail[1]
                    || rail.iter().any(|v| neighbors.contains_key(v))
                    || sides.insert(id, rail).is_some_and(|old| old != rail)
                {
                    return Err(Turn);
                }
            }
        }
        if closed {
            complete_layer(&mut sides, &edges, cells, faces)?;
        }
        if sides.values().flatten().any(|v| sides.contains_key(v)) {
            return Err(Layer);
        }
        let cells = cells
            .iter()
            .filter(|c| c.iter().any(|v| sides.contains_key(v)))
            .copied()
            .collect();
        let rails = sides
            .into_iter()
            .map(|(v, [negative, positive])| [negative, v, positive])
            .collect();
        Ok(Self {
            rails,
            vertex_count,
            cells,
        })
    }
    pub fn rails(&self) -> &[[u32; 3]] {
        &self.rails
    }
    /// Fraction is signed, zero at the starting control and ±1 at a neighbor.
    pub fn at(&self, source: &[[f64; 3]], fraction: f64) -> Result<Vec<[f64; 3]>, EdgeSlideError> {
        self.position(source, fraction, false)
    }
    fn position(
        &self,
        source: &[[f64; 3]],
        fraction: f64,
        allow_crossing: bool,
    ) -> Result<Vec<[f64; 3]>, EdgeSlideError> {
        if source.len() != self.vertex_count {
            return Err(EdgeSlideError::Edge);
        }
        if !fraction.is_finite() || (!allow_crossing && fraction.abs() >= 1.) {
            return Err(EdgeSlideError::Fraction);
        }
        let mut next = source.to_vec();
        for &[minus, v, plus] in &self.rails {
            let p = source[v as usize];
            let q = source[if fraction < 0. { minus } else { plus } as usize];
            next[v as usize] = std::array::from_fn(|i| p[i] + fraction.abs() * (q[i] - p[i]));
        }
        for c in &self.cells {
            let points = c.map(|v| next[v as usize]);
            if allow_crossing {
                crate::hexahedron::inspect_coordinates(&points)
                    .map_err(|e| EdgeSlideError::Cell(e.error))?;
            } else {
                validate_cell(&points).map_err(EdgeSlideError::Cell)?;
            }
        }
        Ok(next)
    }
}

// Match internal quads by the transverse rails on BOTH sides of a shared
// edge. Propagation is restricted to this connected sheet. A complete patch
// must have precisely the selected perimeter before its inner controls move.
fn complete_layer(
    sides: &mut Sides,
    selected: &BTreeSet<Edge>,
    cells: &[[u32; 8]],
    boundary: &[BoundaryFace],
) -> Result<(), EdgeSlideError> {
    let mut faces: BTreeMap<Face, Vec<(Face, Face)>> = BTreeMap::new();
    for c in cells {
        for (fi, slots) in HEX_FACES.iter().enumerate() {
            let face = slots.map(|i| c[i]);
            let opposite = slots.map(|i| c[i ^ (1 << (fi / 2))]);
            let mut k = face;
            k.sort_unstable();
            faces.entry(k).or_default().push((face, opposite));
        }
    }
    let exterior: BTreeSet<_> = boundary.iter().flat_map(|f| f.quad.vertices).collect();
    let mut pending = Vec::new();
    for owners in faces.values() {
        let [(f, a), (g, b)] = owners.as_slice() else {
            continue;
        };
        let other = f.map(|v| b[g.iter().position(|&w| w == v).unwrap()]);
        pending.push((*f, *a, other));
    }
    let mut front = selected.clone();
    let mut incidence = BTreeMap::new();
    while !front.is_empty() {
        let mut next = BTreeSet::new();
        let mut remaining = Vec::new();
        for (f, a, b) in pending {
            let seed = (0..4).find_map(|i| {
                let j = (i + 1) % 4;
                if !front.contains(&key([f[i], f[j]])) {
                    return None;
                }
                [false, true].into_iter().find(|&flip| {
                    [i, j].iter().all(|&k| {
                        sides.get(&f[k]) == Some(&if flip { [b[k], a[k]] } else { [a[k], b[k]] })
                    })
                })
            });
            let Some(flip) = seed else {
                remaining.push((f, a, b));
                continue;
            };
            for (i, &v) in f.iter().enumerate() {
                let ends = if flip { [b[i], a[i]] } else { [a[i], b[i]] };
                if (!sides.contains_key(&v) && exterior.contains(&v))
                    || sides.insert(v, ends).is_some_and(|old| old != ends)
                {
                    return Err(EdgeSlideError::Layer);
                }
            }
            for e in borders(f).map(key) {
                let owners = incidence.entry(e).or_insert(0);
                *owners += 1;
                if *owners > 2 {
                    return Err(EdgeSlideError::Layer);
                }
                next.insert(e);
            }
        }
        front = next;
        pending = remaining;
    }
    let perimeter: BTreeSet<_> = incidence
        .iter()
        .filter_map(|(&e, &n)| (n == 1).then_some(e))
        .collect();
    if !incidence.is_empty() && &perimeter != selected {
        return Err(EdgeSlideError::Layer);
    }
    Ok(())
}

#[cfg(target_arch = "wasm32")]
mod bridge {
    use super::*;
    use std::cell::RefCell;
    #[derive(Default)]
    struct Buffer {
        data: Vec<f64>,
        plan: Option<(EdgeSlide, Vec<[f64; 3]>)>,
        error: &'static str,
    }
    thread_local! {static BUFFER:RefCell<Buffer>=RefCell::default();}
    #[no_mangle]
    pub extern "C" fn edge_slide_input(len: usize) -> *mut f64 {
        BUFFER.with_borrow_mut(|b| {
            b.plan = None;
            b.data.resize(len, 0.);
            b.data.as_mut_ptr()
        })
    }
    #[no_mangle]
    pub extern "C" fn edge_slide_error_ptr() -> *const u8 {
        BUFFER.with_borrow(|b| b.error.as_ptr())
    }
    #[no_mangle]
    pub extern "C" fn edge_slide_error_len() -> usize {
        BUFFER.with_borrow(|b| b.error.len())
    }
    fn plan(
        data: &[f64],
        n: usize,
        c: usize,
        s: usize,
    ) -> Result<(EdgeSlide, Vec<[f64; 3]>), EdgeSlideError> {
        if !(8..=512).contains(&n)
            || !(1..=64).contains(&c)
            || !(1..=768).contains(&s)
            || data.len() != 3 * n + 8 * c + 2 * s
        {
            return Err(EdgeSlideError::Edge);
        }
        let (positions, ids) = data.split_at(3 * n);
        if ids
            .iter()
            .any(|&v| v < 0. || v >= n as f64 || v.fract() != 0.)
        {
            return Err(EdgeSlideError::Edge);
        }
        let (cells, selected) = ids.split_at(8 * c);
        let cells: Vec<_> = cells
            .as_chunks::<8>()
            .0
            .iter()
            .map(|r| r.map(|v| v as u32))
            .collect();
        let selected: Vec<_> = selected
            .as_chunks::<2>()
            .0
            .iter()
            .map(|r| r.map(|v| v as u32))
            .collect();
        let boundary =
            crate::native_cage::boundary_faces(n, &cells).map_err(|_| EdgeSlideError::Edge)?;
        Ok((
            EdgeSlide::build(n, &cells, &boundary, &selected)?,
            positions.as_chunks::<3>().0.to_vec(),
        ))
    }
    #[no_mangle]
    pub extern "C" fn plan_edge_slide(n: usize, c: usize, s: usize) -> usize {
        BUFFER.with_borrow_mut(|b| {
            b.plan = None;
            match plan(&b.data, n, c, s) {
                Ok((plan, source)) => {
                    let count = plan.rails.len();
                    for (out, rail) in b.data.as_chunks_mut::<3>().0.iter_mut().zip(&plan.rails) {
                        *out = rail.map(f64::from);
                    }
                    b.plan = Some((plan, source));
                    count
                }
                Err(e) => {
                    b.error = e.message();
                    0
                }
            }
        })
    }
    #[no_mangle]
    pub extern "C" fn position_edge_slide(fraction: f64, allow_crossing: bool) -> bool {
        BUFFER.with_borrow_mut(|b| {
            let Some((plan, source)) = &b.plan else {
                return false;
            };
            match plan.position(source, fraction, allow_crossing) {
                Ok(positions) => {
                    b.data[..3 * positions.len()].copy_from_slice(positions.as_flattened());
                    true
                }
                Err(e) => {
                    b.error = e.message();
                    false
                }
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn block() -> (Vec<[f64; 3]>, Vec<[u32; 8]>, Vec<Edge>) {
        let points = (0..27)
            .map(|i| [(i % 3) as f64, ((i / 3) % 3) as f64, (i / 9) as f64])
            .collect();
        let mut cells = Vec::new();
        for z in 0..2 {
            for y in 0..2 {
                for x in 0..2 {
                    cells.push(std::array::from_fn(|k| {
                        x + 3 * y
                            + 9 * z
                            + (k as u32 & 1)
                            + 3 * ((k as u32 >> 1) & 1)
                            + 9 * (k as u32 >> 2)
                    }));
                }
            }
        }
        let loop_ids = [9, 10, 11, 14, 17, 16, 15, 12];
        let edges = (0..8)
            .map(|i| [loop_ids[i], loop_ids[(i + 1) % 8]])
            .collect();
        (points, cells, edges)
    }
    #[test]
    fn full_layer_moves_interior_and_order_is_invariant() {
        let (points, mut cells, mut edges) = block();
        let cage = HexCage::new(27, &cells).unwrap();
        let plan = cage.plan_edge_slide(&edges).unwrap();
        assert_eq!(plan.rails().len(), 9);
        for t in [-0.43, 0., 0.72] {
            let moved = plan.at(&points, t).unwrap();
            let shift = moved[13][2] - 1.;
            assert!((shift.abs() - t.abs()).abs() < 1e-12);
            for i in 0..27 {
                assert_eq!(
                    moved[i],
                    [
                        points[i][0],
                        points[i][1],
                        points[i][2] + if (9..18).contains(&i) { shift } else { 0. }
                    ]
                );
            }
        }
        cells.reverse();
        cells[2] = std::array::from_fn(|i| cells[2][i ^ 3]);
        edges.rotate_left(3);
        edges.reverse();
        edges[0].reverse();
        assert_eq!(
            HexCage::new(27, &cells)
                .unwrap()
                .plan_edge_slide(&edges)
                .unwrap()
                .rails(),
            plan.rails()
        );
        assert!(matches!(
            plan.at(&points, 1. - 1e-10),
            Err(EdgeSlideError::Cell(_))
        ));
        assert!(matches!(
            plan.at(&points, -1.),
            Err(EdgeSlideError::Fraction)
        ));
        for t in [-1.2, -1., 0.99999, 1., 1.2] {
            let result = plan.position(&points, t, true).unwrap();
            assert!(((result[13][2] - 1.).abs() - t.abs()).abs() < 1e-12);
        }
        assert!(plan.position(&points, f64::INFINITY, true).is_err());
        assert!(plan.position(&points, 1e50, true).is_err());
    }
    #[test]
    fn partial_chains_and_poles() {
        let (points, cells, edges) = block();
        let cage = HexCage::new(27, &cells).unwrap();
        for n in 1..8 {
            let p = cage.plan_edge_slide(&edges[..n]).unwrap();
            assert_eq!(p.rails.len(), n + 1);
            assert_eq!(p.at(&points, 0.2).unwrap()[13], points[13]);
        }
        assert!(matches!(
            cage.plan_edge_slide(&[[9, 10], [10, 11], [10, 1]]),
            Err(EdgeSlideError::Branch)
        ));
        assert!(matches!(
            cage.plan_edge_slide(&[edges[0], edges[3]]),
            Err(EdgeSlideError::Disconnected)
        ));
        assert!(matches!(
            cage.plan_edge_slide(&[[1, 0], [0, 3]]),
            Err(EdgeSlideError::Turn)
        ));
        // An endpoint at the pole has a well-defined rail in each incident face.
        assert_eq!(cage.plan_edge_slide(&[[1, 0]]).unwrap().rails.len(), 2);
    }
}
