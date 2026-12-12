//! Catmull–Clark boundary evaluation for the native Esper host. Coarse
//! vertex and cell IDs survive refinement. The same plan can be reused while
//! moving points, changing crease weights, or evaluating displacement bases.
#[path = "chart_transfer.rs"]
pub(crate) mod chart_transfer;
use crate::SurfaceTriangle;
use chart_transfer::ChartSource;
use std::collections::{HashMap, HashSet};
use std::fmt;

/// Four boundary vertices in outward winding order and the owning cage cell.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(C)]
pub struct CageQuad {
    pub vertices: [u32; 4],
    pub cell: u32,
}
#[derive(Clone, Copy, Debug)]
pub struct EdgeCrease {
    pub vertices: [u32; 2],
    pub weight: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SubdivisionError {
    Empty,
    VertexCount,
    InvalidQuad,
    InvalidBoundary,
    InvalidCrease,
    Position,
}
impl fmt::Display for SubdivisionError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Empty => "the cage has no boundary faces",
            Self::VertexCount => "unsupported number of control vertices",
            Self::InvalidQuad => "a boundary quad has invalid or repeated corners",
            Self::InvalidBoundary => "the control cage boundary is open, misoriented or pinched",
            Self::InvalidCrease => "invalid crease edge or weight",
            Self::Position => "control positions must match the plan and be finite",
        })
    }
}
impl std::error::Error for SubdivisionError {}

type D = [f64; 3];
fn key(a: u32, b: u32) -> [u32; 2] {
    [a.min(b), a.max(b)]
}
fn mix(a: D, b: D, t: f64) -> D {
    std::array::from_fn(|i| a[i] + (b[i] - a[i]) * t)
}
fn child_weight(s: f64, depth: usize) -> f64 {
    if depth == 2 && s > 0.25 && s <= 1. {
        let t = (s - 0.25) / 0.75;
        s * t * t * (3. - 2. * t)
    } else {
        s - 1.
    }
}

#[derive(Clone)]
struct Edge {
    ends: [u32; 2],
    faces: [usize; 2],
}
#[derive(Default, Clone)]
struct Ring {
    neighbors: Vec<u32>,
    faces: Vec<usize>,
}
struct Layer {
    count: usize,
    quads: Vec<CageQuad>,
    edges: Vec<Edge>,
    lookup: HashMap<[u32; 2], usize>,
    rings: Vec<Ring>,
}
impl Layer {
    fn new(
        count: usize,
        quads: Vec<CageQuad>,
        check_fans: bool,
    ) -> Result<(Self, Vec<CageQuad>), SubdivisionError> {
        let mut edges = Vec::<Edge>::new();
        let mut lookup = HashMap::new();
        let mut rings = vec![Ring::default(); count];
        let mut borders = Vec::with_capacity(quads.len());
        for (fi, q) in quads.iter().enumerate() {
            let mut seen = [u32::MAX; 4];
            let mut mids = [0; 4];
            for i in 0..4 {
                let a = q.vertices[i];
                let b = q.vertices[(i + 1) % 4];
                if a as usize >= count || b as usize >= count || seen[..i].contains(&a) {
                    return Err(SubdivisionError::InvalidQuad);
                }
                seen[i] = a;
                let id = *lookup.entry(key(a, b)).or_insert_with(|| {
                    let id = edges.len();
                    rings[a as usize].neighbors.push(b);
                    rings[b as usize].neighbors.push(a);
                    edges.push(Edge {
                        ends: [a, b],
                        faces: [fi, usize::MAX],
                    });
                    id
                });
                if edges[id].faces[0] != fi {
                    if edges[id].faces[1] != usize::MAX || edges[id].ends != [b, a] {
                        return Err(SubdivisionError::InvalidBoundary);
                    }
                    edges[id].faces[1] = fi;
                }
                mids[i] = (count + id) as u32;
                rings[a as usize].faces.push(fi);
            }
            borders.push(mids);
        }
        if edges.iter().any(|e| e.faces[1] == usize::MAX) {
            return Err(SubdivisionError::InvalidBoundary);
        }
        if check_fans {
            for (id, ring) in rings
                .iter()
                .enumerate()
                .filter(|(_, r)| !r.faces.is_empty())
            {
                let id = id as u32;
                let mut face = ring.faces[0];
                let start = face;
                for visited in 1..=ring.faces.len() {
                    let q = &quads[face].vertices;
                    let j = q
                        .iter()
                        .position(|&v| v == id)
                        .ok_or(SubdivisionError::InvalidBoundary)?;
                    let edge = &edges[lookup[&key(id, q[(j + 1) % 4])]];
                    face = if edge.faces[0] == face {
                        edge.faces[1]
                    } else {
                        edge.faces[0]
                    };
                    if (face == start) != (visited == ring.faces.len()) {
                        return Err(SubdivisionError::InvalidBoundary);
                    }
                }
            }
        }
        let face_start = count + edges.len();
        let mut children = Vec::with_capacity(quads.len() * 4);
        for (fi, (q, edge)) in quads.iter().zip(borders).enumerate() {
            for j in 0..4 {
                children.push(CageQuad {
                    cell: q.cell,
                    vertices: [
                        q.vertices[j],
                        edge[j],
                        (face_start + fi) as u32,
                        edge[(j + 3) % 4],
                    ],
                });
            }
        }
        Ok((
            Self {
                count,
                quads,
                edges,
                lookup,
                rings,
            },
            children,
        ))
    }
    fn evaluate(
        &self,
        p: &[D],
        creases: &[([u32; 2], f64)],
        depth: usize,
    ) -> (Vec<D>, Vec<([u32; 2], f64)>) {
        let face_start = self.count + self.edges.len();
        let mut out = vec![[0.; 3]; face_start + self.quads.len()];
        for (i, q) in self.quads.iter().enumerate() {
            let [a, b, c, d] = q.vertices.map(|id| p[id as usize]);
            out[face_start + i] = std::array::from_fn(|k| (a[k] + b[k] + c[k] + d[k]) * 0.25);
        }
        for (i, e) in self.edges.iter().enumerate() {
            let [a, b] = e.ends.map(|id| p[id as usize]);
            let [c, d] = e.faces.map(|fi| out[face_start + fi]);
            out[self.count + i] = std::array::from_fn(|k| (a[k] + b[k] + c[k] + d[k]) * 0.25);
        }
        for (i, ring) in self.rings.iter().enumerate() {
            if ring.neighbors.is_empty() {
                out[i] = p[i];
                continue;
            }
            let n = ring.neighbors.len() as f64;
            let mut sum = [0.; 3];
            for (&f, &neighbor) in ring.faces.iter().zip(&ring.neighbors) {
                let end = p[neighbor as usize];
                let face = out[face_start + f];
                for k in 0..3 {
                    sum[k] += end[k] + face[k];
                }
            }
            out[i] = std::array::from_fn(|k| p[i][k] * ((n - 2.) / n) + sum[k] * (1. / (n * n)));
        }
        let mut next = Vec::with_capacity(2 * creases.len());
        let mut touched = HashMap::<u32, Vec<(u32, f64)>>::new();
        for &(edge, s) in creases {
            let Some(&id) = self.lookup.get(&edge) else {
                continue;
            };
            let [a, b] = self.edges[id].ends;
            let mid = self.count + id;
            out[mid] = mix(out[mid], mix(p[a as usize], p[b as usize], 0.5), s.min(1.));
            touched.entry(a).or_default().push((b, s));
            touched.entry(b).or_default().push((a, s));
            let child = child_weight(s, depth);
            if child > 0. {
                next.push((key(a, mid as u32), child));
                next.push((key(b, mid as u32), child));
            }
        }
        for (id, mut neighbors) in touched {
            if neighbors.len() < 2 {
                continue;
            }
            neighbors.sort_by(|a, b| b.1.total_cmp(&a.1));
            let i = id as usize;
            let [(a, _), (b, weight)] = [neighbors[0], neighbors[1]];
            let ridge =
                std::array::from_fn(|k| (6. * p[i][k] + p[a as usize][k] + p[b as usize][k]) / 8.);
            let corner = neighbors.get(2).map_or(0., |u| u.1.min(1.));
            out[i] = mix(mix(out[i], ridge, weight.min(1.)), p[i], corner);
        }
        (out, next)
    }
}

/// Cached connectivity for the closed, quad boundary of a hexahedral cage.
/// Small cages use four subdivision passes and larger cages use three, as in
/// the editor. Positions use f64 until sampling the implicit field.
pub struct SubdivisionPlan {
    layers: Vec<Layer>,
    quads: Vec<CageQuad>,
    charts: Vec<u32>,
}
// Descending through a quad rotates its four children around the parent
// corners. Walk the same refinement order to find their (u, v) grid slots.
fn chart_order(corners: [usize; 4], levels: usize, slots: &mut Vec<[usize; 4]>) {
    if levels == 0 {
        slots.push(corners);
        return;
    }
    let mids: [usize; 4] = std::array::from_fn(|k| (corners[k] + corners[(k + 1) % 4]) / 2);
    let center = (corners[0] + corners[2]) / 2;
    for k in 0..4 {
        chart_order(
            [corners[k], mids[k], center, mids[(k + 3) % 4]],
            levels - 1,
            slots,
        );
    }
}
impl SubdivisionPlan {
    /// Check oriented edge incidence and connected vertex fans without
    /// constructing every refinement level during a topology proposal.
    pub(crate) fn validate_boundary(
        count: usize,
        quads: Vec<CageQuad>,
    ) -> Result<(), SubdivisionError> {
        if quads.is_empty() {
            return Err(SubdivisionError::Empty);
        }
        Layer::new(count, quads, true).map(|_| ())
    }

    pub fn new(
        control_vertex_count: usize,
        boundary: &[CageQuad],
    ) -> Result<Self, SubdivisionError> {
        if boundary.is_empty() {
            return Err(SubdivisionError::Empty);
        }
        if control_vertex_count == 0 || control_vertex_count > 512 || boundary.len() > 384 {
            return Err(SubdivisionError::VertexCount);
        }
        let levels = if boundary.len() <= 12 { 4 } else { 3 };
        let mut layers = Vec::with_capacity(levels);
        let mut count = control_vertex_count;
        let mut quads = boundary.to_vec();
        for depth in 0..levels {
            let (layer, next) = Layer::new(count, quads, depth == 0)?;
            count = layer.count + layer.edges.len() + layer.quads.len();
            quads = next;
            layers.push(layer);
        }
        let n = 1 << levels;
        let len = (n + 1) * (n + 1);
        let mut slots = Vec::with_capacity(n * n);
        chart_order([0, n, len - 1, n * (n + 1)], levels, &mut slots);
        let mut charts = vec![0; boundary.len() * len];
        for (grid, children) in charts.chunks_exact_mut(len).zip(quads.chunks_exact(n * n)) {
            for (quad, indices) in children.iter().zip(&slots) {
                for (&id, &slot) in quad.vertices.iter().zip(indices) {
                    grid[slot] = id;
                }
            }
        }
        Ok(Self {
            layers,
            quads,
            charts,
        })
    }
    pub fn control_vertex_count(&self) -> usize {
        self.layers[0].count
    }
    pub fn quads(&self) -> &[CageQuad] {
        &self.quads
    }
    /// Number of fine quad intervals along either axis of a coarse face.
    pub fn chart_resolution(&self) -> usize {
        1 << self.layers.len()
    }
    /// Row-major sample indices for an original boundary face. Corners
    /// follow the face winding. Adjacent charts share their edge indices.
    pub fn face_chart(&self, coarse_face: usize) -> Option<&[u32]> {
        let stride = self.chart_resolution() + 1;
        self.charts.chunks_exact(stride * stride).nth(coarse_face)
    }
    pub fn sample_count(&self) -> usize {
        let last = self.layers.last().unwrap();
        last.count + last.edges.len() + last.quads.len()
    }
    pub fn first_refinement_count(&self) -> usize {
        self.layers[1].count
    }
    pub fn evaluate(
        &self,
        positions: &[[f64; 3]],
        creases: &[EdgeCrease],
    ) -> Result<Vec<[f64; 3]>, SubdivisionError> {
        self.evaluate_at(positions, creases, 0)
    }
    /// Subdivide an already-fitted first control net. Used to round the rim
    /// of an extrusion while preserving the inherited source chart.
    pub fn evaluate_from_first_refinement(
        &self,
        positions: &[[f64; 3]],
        creases: &[EdgeCrease],
    ) -> Result<Vec<[f64; 3]>, SubdivisionError> {
        self.evaluate_at(positions, creases, 1)
    }
    fn evaluate_at(
        &self,
        positions: &[D],
        creases: &[EdgeCrease],
        start: usize,
    ) -> Result<Vec<D>, SubdivisionError> {
        let first = &self.layers[0];
        if positions.len() != self.layers[start].count
            || positions.iter().flatten().any(|v| !v.is_finite())
        {
            return Err(SubdivisionError::Position);
        }
        let mut seen = HashSet::new();
        let mut sharp = Vec::with_capacity(creases.len());
        for crease in creases {
            let [a, b] = crease.vertices;
            let k = key(a, b);
            if !crease.weight.is_finite()
                || !(0.0..=1.0).contains(&crease.weight)
                || !seen.insert(k)
            {
                return Err(SubdivisionError::InvalidCrease);
            }
            let Some(&edge) = first.lookup.get(&k) else {
                continue;
            }; // Interior cage edges carry no boundary crease.
            if crease.weight > 0. {
                let s = if crease.weight == 1. {
                    f64::INFINITY
                } else {
                    3. * crease.weight
                };
                if start == 0 {
                    sharp.push((k, s));
                } else {
                    let w = child_weight(s, 0);
                    if w > 0. {
                        let mid = (first.count + edge) as u32;
                        sharp.extend(first.edges[edge].ends.map(|v| (key(v, mid), w)));
                    }
                }
            }
        }
        let frame = crate::SurfaceFrame::for_positions(positions);
        let mut result = positions.to_vec();
        if frame != Default::default() {
            for p in &mut result {
                for (x, o) in p.iter_mut().zip(frame.origin) {
                    *x -= o;
                }
            }
        }
        for (depth, layer) in self.layers.iter().enumerate().skip(start) {
            (result, sharp) = layer.evaluate(&result, &sharp, depth);
        }
        if frame != Default::default() {
            for p in &mut result {
                for (x, o) in p.iter_mut().zip(frame.origin) {
                    *x += o;
                }
            }
        }
        Ok(result)
    }
    /// Legacy raw world-space float32 triangles. Use framed_triangles for
    /// distant controls so the returned vertices retain surface detail.
    pub fn triangles(
        &self,
        positions: &[[f64; 3]],
        creases: &[EdgeCrease],
    ) -> Result<Vec<SurfaceTriangle>, SubdivisionError> {
        self.triangles_in_frame(positions, creases, Default::default())
    }
    pub fn framed_triangles(
        &self,
        positions: &[D],
        creases: &[EdgeCrease],
    ) -> Result<(crate::SurfaceFrame, Vec<SurfaceTriangle>), SubdivisionError> {
        let frame = crate::SurfaceFrame::for_positions(positions);
        Ok((frame, self.triangles_in_frame(positions, creases, frame)?))
    }
    fn triangles_in_frame(
        &self,
        positions: &[D],
        creases: &[EdgeCrease],
        frame: crate::SurfaceFrame,
    ) -> Result<Vec<SurfaceTriangle>, SubdivisionError> {
        let p = self.evaluate(positions, creases)?;
        let mut out = Vec::with_capacity(2 * self.quads.len());
        for quad in &self.quads {
            let v = quad.vertices.map(|i| frame.to_local(p[i as usize]));
            for [a, b, c] in [[0, 1, 2], [0, 2, 3]] {
                out.push(SurfaceTriangle {
                    cell: quad.cell,
                    points: [v[a], v[b], v[c]],
                });
            }
        }
        Ok(out)
    }
    /// Evaluate the cage and construct the final implicit surface in one call.
    pub fn surface(
        &self,
        positions: &[[f64; 3]],
        creases: &[EdgeCrease],
        contacts: &[[u32; 2]],
        blend: f32,
    ) -> Result<crate::CageSurface, crate::SurfaceError> {
        let (frame, t) = self
            .framed_triangles(positions, creases)
            .map_err(crate::SurfaceError::Subdivision)?;
        Ok(crate::CageSurface::from_boundary(&t, contacts, blend)?.with_frame(frame))
    }
    /// Build the settled SDF with contact detection on the evaluated boundary.
    pub fn surface_auto(
        &self,
        positions: &[[f64; 3]],
        creases: &[EdgeCrease],
        blend: f32,
    ) -> Result<crate::CageSurface, crate::SurfaceError> {
        let (frame, t) = self
            .framed_triangles(positions, creases)
            .map_err(crate::SurfaceError::Subdivision)?;
        Ok(crate::CageSurface::from_boundary_auto(&t, blend)?.with_frame(frame))
    }
}

// The browser keeps the coarse editor and surface charts. Reuse native plans
// and f64 evaluation for the browser and for Esper's native host.
#[derive(Default)]
struct Evaluator {
    input: Vec<f64>,
    plans: Vec<(u32, SubdivisionPlan)>,
    next: u32,
    output: Vec<D>,
    transfer_source: Option<ChartSource>,
    transfer_generation: u32,
}
thread_local! {static EVALUATOR:std::cell::RefCell<Evaluator>=std::cell::RefCell::new(Evaluator::default());}

#[no_mangle]
pub extern "C" fn subdivision_input(count: usize) -> *mut f64 {
    EVALUATOR.with_borrow_mut(|e| {
        e.input.resize(count, 0.);
        e.input.as_mut_ptr()
    })
}
#[no_mangle]
pub extern "C" fn subdivision_plan(vertex_count: usize) -> u32 {
    EVALUATOR.with_borrow_mut(|e| {
        let (rows, rest) = e.input.as_chunks::<5>();
        if !rest.is_empty() {
            return 0;
        }
        let quads: Vec<_> = rows
            .iter()
            .map(|a| CageQuad {
                cell: a[0] as u32,
                vertices: std::array::from_fn(|i| a[i + 1] as u32),
            })
            .collect();
        let Ok(plan) = SubdivisionPlan::new(vertex_count, &quads) else {
            return 0;
        };
        e.next = e.next.wrapping_add(1).max(1);
        if e.plans.len() >= 3 {
            e.plans.remove(0);
        }
        e.plans.push((e.next, plan));
        e.next
    })
}
#[no_mangle]
pub extern "C" fn subdivision_charts(id: u32) -> *const u32 {
    EVALUATOR.with_borrow(|e| {
        e.plans
            .iter()
            .find(|(k, _)| *k == id)
            .map_or(std::ptr::null(), |(_, p)| p.charts.as_ptr())
    })
}
#[no_mangle]
pub extern "C" fn subdivision_quads(id: u32) -> *const u32 {
    EVALUATOR.with_borrow(|e| {
        e.plans
            .iter()
            .find(|(k, _)| *k == id)
            .map_or(std::ptr::null(), |(_, p)| p.quads.as_ptr().cast())
    })
}
#[no_mangle]
pub extern "C" fn subdivision_sample_count(id: u32) -> usize {
    EVALUATOR.with_borrow(|e| {
        e.plans
            .iter()
            .find(|(k, _)| *k == id)
            .map_or(0, |(_, p)| p.sample_count())
    })
}
#[no_mangle]
pub extern "C" fn subdivision_first_count(id: u32) -> usize {
    EVALUATOR.with_borrow(|e| {
        e.plans
            .iter()
            .find(|(k, _)| *k == id)
            .map_or(0, |(_, p)| p.first_refinement_count())
    })
}
#[no_mangle]
pub extern "C" fn subdivision_evaluate(id: u32, vertex_count: usize) -> *const f64 {
    run_evaluation(id, vertex_count, 0)
}
#[no_mangle]
pub extern "C" fn subdivision_evaluate_first(id: u32, vertex_count: usize) -> *const f64 {
    run_evaluation(id, vertex_count, 1)
}
fn run_evaluation(id: u32, vertex_count: usize, start: usize) -> *const f64 {
    EVALUATOR.with_borrow_mut(|e| {
        let Some((_, plan)) = e.plans.iter().find(|(k, _)| *k == id) else {
            return std::ptr::null();
        };
        let (rows, rest) = e.input.as_chunks::<3>();
        if !rest.is_empty() || vertex_count > rows.len() {
            return std::ptr::null();
        }
        let (positions, sharp) = rows.split_at(vertex_count);
        let creases: Vec<_> = sharp
            .iter()
            .map(|&[a, b, w]| EdgeCrease {
                vertices: [a as u32, b as u32],
                weight: w,
            })
            .collect();
        let Ok(values) = plan.evaluate_at(positions, &creases, start) else {
            return std::ptr::null();
        };
        e.output = values;
        e.output.as_ptr().cast()
    })
}

/// Load a sampled parent in world-space f64 coordinates. Its generation is
/// independent of the bounded plan cache and of other topology edits.
#[no_mangle]
pub extern "C" fn subdivision_transfer_source(id: u32) -> u32 {
    EVALUATOR.with_borrow_mut(|e| {
        let Some((_, plan)) = e.plans.iter().find(|(k, _)| *k == id) else {
            return 0;
        };
        let (points, rest) = e.input.as_chunks::<3>();
        if !rest.is_empty() {
            return 0;
        }
        let Some(source) = ChartSource::new(plan, points.to_vec()) else {
            return 0;
        };
        e.transfer_source = Some(source);
        e.transfer_generation = e.transfer_generation.wrapping_add(1).max(1);
        e.transfer_generation
    })
}
#[no_mangle]
pub extern "C" fn subdivision_transfer_generation() -> u32 {
    EVALUATOR.with_borrow(|e| e.transfer_generation)
}
/// Each child face carries its parent index and four oriented parent UVs.
#[no_mangle]
pub extern "C" fn subdivision_transfer(source: u32, id: u32, crosses: bool) -> *const f64 {
    EVALUATOR.with_borrow_mut(|e| {
        let Some(old) = e
            .transfer_source
            .as_ref()
            .filter(|_| source == e.transfer_generation)
        else {
            return std::ptr::null();
        };
        let Some((_, plan)) = e.plans.iter().find(|(k, _)| *k == id) else {
            return std::ptr::null();
        };
        let (rows, extra) = e.input.as_chunks::<9>();
        if !extra.is_empty() || rows.len() != plan.layers[0].quads.len() {
            return std::ptr::null();
        }
        e.output.clear();
        e.output.resize(plan.sample_count(), [0.; 3]);
        let mut marked = crosses.then(|| vec![false; e.output.len()]);
        for (f, row) in rows.iter().enumerate() {
            let uv = std::array::from_fn(|i| [row[1 + 2 * i], row[2 + 2 * i]]);
            if old
                .transfer_face(
                    row[0] as usize,
                    uv,
                    plan.face_chart(f).unwrap(),
                    plan.chart_resolution(),
                    &mut e.output,
                    marked.as_deref_mut(),
                )
                .is_none()
            {
                return std::ptr::null();
            }
        }
        e.output.as_ptr().cast()
    })
}
/// Input rows carry [x, y, z, mask, outer influence, on cap, component]. The output
/// contains the normal-cone cosine followed by the integrated region weights.
#[no_mangle]
pub extern "C" fn subdivision_region_crown(id: u32, width: f64, reentrant: u32) -> *const f64 {
    EVALUATOR.with_borrow_mut(|e| {
        let Some((_, plan)) = e.plans.iter().find(|(k, _)| *k == id) else {
            return std::ptr::null();
        };
        let (rows, rest) = e.input.as_chunks::<7>();
        if !rest.is_empty() || rows.len() != plan.sample_count() {
            return std::ptr::null();
        }
        let Some(result) = crate::region_shoulder::crown(plan.quads(), rows, width, reentrant != 0)
        else {
            return std::ptr::null();
        };
        e.input[..result.len()].copy_from_slice(&result);
        e.input.as_ptr()
    })
}

/// Sample the region's translation field on the inherited skin. Input holds
/// one [x, y, z, pinned] row per chart vertex, then perimeter segment triples.
#[no_mangle]
pub extern "C" fn subdivision_region_distances(id: u32, width: f64) -> *const f64 {
    EVALUATOR.with_borrow_mut(|e| {
        let Some((_, plan)) = e.plans.iter().find(|(k, _)| *k == id) else {
            return std::ptr::null();
        };
        let Some((samples, rim)) = e.input.split_at_checked(4 * plan.sample_count()) else {
            return std::ptr::null();
        };
        let (segments, extra) = rim.as_chunks::<3>();
        if !extra.is_empty() {
            return std::ptr::null();
        }
        let Some(weights) = crate::region_shoulder::weights(
            plan.quads(),
            samples.as_chunks::<4>().0,
            segments,
            width,
        ) else {
            return std::ptr::null();
        };
        let output = weights.as_flattened();
        e.input[..output.len()].copy_from_slice(output);
        e.input.as_ptr()
    })
}

/// Input contains final f64 positions (including transferred rest detail),
/// then a list of coarse face indices. Compact the folded faces in place.
#[no_mangle]
pub extern "C" fn subdivision_folded(id: u32, vertices: usize) -> i32 {
    EVALUATOR.with_borrow_mut(|e| {
        let Some((_, plan)) = e.plans.iter().find(|(k, _)| *k == id) else {
            return -1;
        };
        if vertices != plan.sample_count() || e.input.len() < 3 * vertices {
            return -1;
        }
        let (data, faces) = e.input.split_at_mut(3 * vertices);
        let points = data.as_chunks::<3>().0;
        let size = plan.quads.len() / plan.layers[0].quads.len();
        let mut count = 0;
        for i in 0..faces.len() {
            let f = faces[i] as usize;
            if f >= plan.layers[0].quads.len() {
                return -1;
            }
            if crate::contact::chart_folded(
                &plan.layers[0].quads[f],
                &plan.quads[f * size..(f + 1) * size],
                points,
            ) {
                faces[count] = f as f64;
                count += 1;
            }
        }
        count as i32
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn cube() -> (Vec<D>, Vec<CageQuad>) {
        let vertices = (0..8)
            .map(|i| std::array::from_fn(|axis| if i & (1 << axis) != 0 { 0.72 } else { -0.72 }))
            .collect();
        let quads = [
            [0, 4, 6, 2],
            [1, 3, 7, 5],
            [0, 1, 5, 4],
            [2, 6, 7, 3],
            [0, 2, 3, 1],
            [4, 5, 7, 6],
        ]
        .map(|vertices| CageQuad { cell: 0, vertices })
        .to_vec();
        (vertices, quads)
    }
    #[test]
    fn box_rounds_and_hard_edges_retain_their_shape() {
        let (vertices, quads) = cube();
        let plan = SubdivisionPlan::new(vertices.len(), &quads).unwrap();
        let round = plan.evaluate(&vertices, &[]).unwrap();
        assert!((round[0][0] + 0.36).abs() < 0.002);
        let mut sharp = Vec::new();
        for &v in &quads[5].vertices {
            let i = quads[5].vertices.iter().position(|&j| j == v).unwrap();
            sharp.push(EdgeCrease {
                vertices: [v, quads[5].vertices[(i + 1) % 4]],
                weight: 1.,
            });
        }
        let creased = plan.evaluate(&vertices, &sharp).unwrap();
        for &v in &quads[5].vertices {
            assert!((creased[v as usize][2] - 0.72).abs() < 1e-9);
        }
        let surface = plan.surface(&vertices, &[], &[], 0.24).unwrap();
        assert!(surface.distance([0.0; 3]) < 0.);
        assert!(surface.distance([2., 0., 0.]) > 0.);
    }
    #[test]
    fn open_and_pinched_cages_are_rejected() {
        let (_, mut quads) = cube();
        let mut joined = quads.clone();
        joined.extend(quads.iter().map(|q| CageQuad {
            cell: 1,
            vertices: q.vertices.map(|v| if v == 0 { 0 } else { v + 7 }),
        }));
        assert!(matches!(
            SubdivisionPlan::new(15, &joined),
            Err(SubdivisionError::InvalidBoundary)
        ));
        quads.pop();
        assert!(matches!(
            SubdivisionPlan::new(8, &quads),
            Err(SubdivisionError::InvalidBoundary)
        ));
    }
}
