//! Preserve authored junctions across control motions, loop cuts and welds.
use super::{ProjectError, D};
use crate::hexahedron::{cross, dot, sub};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

#[derive(Clone, Debug, Deserialize, Serialize)]
pub(super) struct Width {
    cells: [usize; 2],
    uvw: [D; 2],
    width: f32,
}
#[derive(Clone, Debug, Default, Deserialize, Serialize)]
pub(super) struct LocalJunctions {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    widths: Vec<Width>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub welds: Vec<Vec<[u32; 2]>>,
}
fn map(cell: &[D; 8], uvw: D) -> D {
    let mut p = cell[0];
    for (i, &q) in cell.iter().enumerate().skip(1) {
        let w = (0..3)
            .map(|k| {
                if i & (1 << k) == 0 {
                    1. - uvw[k]
                } else {
                    uvw[k]
                }
            })
            .product::<f64>();
        for k in 0..3 {
            p[k] += w * (q[k] - cell[0][k]);
        }
    }
    p
}
fn inverse(cell: &[D; 8], p: D) -> Option<D> {
    let mut uv = [0.5; 3];
    for _ in 0..12 {
        let r = sub(p, map(cell, uv));
        let mut axes = [[0.; 3]; 3];
        for k in 0..3 {
            let mut lo = uv;
            let mut hi = uv;
            lo[k] = 0.;
            hi[k] = 1.;
            axes[k] = sub(map(cell, hi), map(cell, lo));
        }
        let dual = [
            cross(axes[1], axes[2]),
            cross(axes[2], axes[0]),
            cross(axes[0], axes[1]),
        ];
        let d = dot(axes[0], dual[0]);
        if !d.is_finite() || d.abs() < f64::MIN_POSITIVE {
            return None;
        }
        let delta = dual.map(|v| dot(v, r) / d);
        if delta.iter().any(|v| !v.is_finite() || v.abs() > 10.) {
            return None;
        }
        for k in 0..3 {
            uv[k] += delta[k];
        }
        if delta.iter().all(|v| v.abs() < 1e-10) {
            return Some(uv);
        }
    }
    None
}
fn excess(uv: D) -> f64 {
    uv.iter().fold(0f64, |s, &x| s.max((-x).max(x - 1.)))
}
fn ordered(mut a: [u32; 2]) -> [u32; 2] {
    a.sort_unstable();
    a
}
fn exterior_edges(n: usize, cells: &[[u32; 8]]) -> BTreeSet<[u32; 2]> {
    crate::native_cage::boundary_faces(n, cells)
        .unwrap_or_default()
        .iter()
        .flat_map(|face| {
            let q = face.quad.vertices;
            (0..4).map(move |i| ordered([q[i], q[(i + 1) % 4]]))
        })
        .collect()
}
// Selected quads on either side of a span form distinct face islands. Their
// exposed perimeters are the actual material attachments of the connector.
fn attachment_rims(patches: &[[u32; 4]], exterior: &BTreeSet<[u32; 2]>) -> Vec<Vec<[u32; 2]>> {
    let loops: Vec<_> = patches
        .iter()
        .map(|q| std::array::from_fn::<_, 4, _>(|i| ordered([q[i], q[(i + 1) % 4]])))
        .collect();
    let mut seen = vec![false; loops.len()];
    let mut result = Vec::new();
    for i in 0..loops.len() {
        if seen[i] {
            continue;
        }
        seen[i] = true;
        let mut pending = vec![i];
        let mut rim = BTreeSet::new();
        while let Some(f) = pending.pop() {
            for &edge in &loops[f] {
                if !rim.insert(edge) {
                    rim.remove(&edge);
                }
            }
            for (g, other) in loops.iter().enumerate() {
                if !seen[g] && loops[f].iter().any(|e| other.contains(e)) {
                    seen[g] = true;
                    pending.push(g);
                }
            }
        }
        rim.retain(|e| exterior.contains(e));
        if !rim.is_empty() {
            result.push(rim.into_iter().collect());
        }
    }
    result
}
pub(crate) fn mark_attachments(
    file: &str,
    patches: &[[u32; 4]],
    verts: usize,
    cells: &[[u32; 8]],
) -> Result<String, ProjectError> {
    let rims = attachment_rims(patches, &exterior_edges(verts, cells));
    let mut doc: serde_json::Value = serde_json::from_str(file).map_err(ProjectError::Json)?;
    if !rims.is_empty() {
        let arr = &mut doc["model"]["junctions"]["welds"];
        if arr.is_null() {
            *arr = serde_json::json!([]);
        }
        arr.as_array_mut()
            .ok_or(ProjectError::Invalid("weld rims"))?
            .extend(rims.into_iter().map(|r| serde_json::json!(r)));
    }
    super::finish_file(&doc)
}
impl LocalJunctions {
    pub fn empty(&self) -> bool {
        self.widths.is_empty() && self.welds.is_empty()
    }
    pub fn validate(&self, verts: &[D], cells: &[[u32; 8]]) -> Result<(), ProjectError> {
        if self.widths.len() > 512
            || self.widths.iter().any(|r| {
                r.cells[0] == r.cells[1]
                    || r.cells.iter().any(|&i| i >= cells.len())
                    || r.uvw
                        .iter()
                        .flatten()
                        .any(|x| !x.is_finite() || x.abs() > 8.)
                    || !(0. ..=0.65).contains(&r.width)
            })
        {
            return Err(ProjectError::Invalid("junction width"));
        }
        if !self.welds.is_empty() {
            let edges = exterior_edges(verts.len(), cells);
            if self.welds.len() > 192
                || self.welds.iter().any(|rim| {
                    rim.is_empty()
                        || rim.len() > 768
                        || rim.iter().any(|e| !edges.contains(&ordered(*e)))
                })
            {
                return Err(ProjectError::Invalid("weld rim"));
            }
        }
        Ok(())
    }
    pub fn resolved(
        &self,
        verts: &[D],
        cells: &[[u32; 8]],
        frame: crate::SurfaceFrame,
        frozen: bool,
    ) -> Vec<crate::junction::Binding> {
        self.widths
            .iter()
            .map(|r| {
                let corners = r.cells.map(|c| cells[c].map(|id| verts[id as usize]));
                let points = std::array::from_fn(|i| frame.to_local(map(&corners[i], r.uvw[i])));
                let reach = corners
                    .iter()
                    .map(|cell| {
                        cell.iter()
                            .flat_map(|&a| {
                                cell.iter().map(move |&b| {
                                    let d = sub(a, b);
                                    dot(d, d)
                                })
                            })
                            .fold(0f64, f64::max)
                            .sqrt()
                    })
                    .fold(f64::INFINITY, f64::min) as f32
                    * 0.55;
                crate::junction::Binding {
                    owners: r.cells,
                    points,
                    reach,
                    width: r.width,
                    frozen,
                }
            })
            .collect()
    }
    pub fn transferred(
        &self,
        old: &[D],
        before: &[[u32; 8]],
        new: &[D],
        after: &[[u32; 8]],
    ) -> Self {
        let corners: Vec<_> = after
            .iter()
            .map(|cell| cell.map(|id| new[id as usize]))
            .collect();
        let bind = |owner: usize, uvw: D| {
            let parent = before[owner].map(|id| old[id as usize]);
            let point = map(&parent, uvw);
            if corners.get(owner) == Some(&parent) {
                return Some((owner, uvw));
            }
            if let Some(index) = corners.iter().position(|q| q == &parent) {
                return Some((index, uvw));
            }
            // A split or an inset partitions its parent in material space. Only
            // accept children whose eight corners belong to that same cell.
            corners
                .iter()
                .enumerate()
                .filter_map(|(i, c)| {
                    if !c
                        .iter()
                        .all(|&p| inverse(&parent, p).is_some_and(|v| excess(v) < 1e-4))
                    {
                        return None;
                    }
                    let v = inverse(c, point)?;
                    let e = excess(v);
                    (e < 0.45).then_some((e, i, v))
                })
                .min_by(|a, b| a.0.total_cmp(&b.0))
                .map(|(_, i, p)| (i, p))
        };
        let widths = self
            .widths
            .iter()
            .filter_map(|r| {
                let (a, u) = bind(r.cells[0], r.uvw[0])?;
                let (b, v) = bind(r.cells[1], r.uvw[1])?;
                (a != b).then_some(Width {
                    cells: [a, b],
                    uvw: [u, v],
                    width: r.width,
                })
            })
            .collect();
        let mut welds = Vec::new();
        if !self.welds.is_empty() {
            let edges = exterior_edges(new.len(), after);
            for rim in &self.welds {
                let mut next = BTreeSet::new();
                for &[i, j] in rim {
                    let a = old[i as usize];
                    let e = sub(old[j as usize], a);
                    let n = dot(e, e);
                    if n == 0. {
                        continue;
                    }
                    for &edge in &edges {
                        if edge.iter().all(|&v| {
                            let d = sub(new[v as usize], a);
                            let t = dot(d, e) / n;
                            if !(-1e-5..=1.00001).contains(&t) {
                                return false;
                            }
                            let delta = std::array::from_fn(|k| d[k] - e[k] * t);
                            dot(delta, delta) <= n * 1e-10
                        }) {
                            next.insert(edge);
                        }
                    }
                }
                if !next.is_empty() {
                    welds.push(next.into_iter().collect());
                }
            }
        }
        Self { widths, welds }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::{CageProject, EdgeCrease};

    fn twin_fixture() -> (serde_json::Value, Width) {
        let mut verts = Vec::new();
        let mut cells = Vec::new();
        let mut creases = Vec::new();
        for (lo, hi) in [
            ([-2.5, -0.4, -0.43], [2.5, 0.4, 0.43]),
            ([-1.6, 0.04, -0.36], [-0.84, 1.5, 0.36]),
            ([0.84, 0.04, -0.36], [1.6, 1.5, 0.36]),
        ] {
            let start = verts.len() as u32;
            let cell = std::array::from_fn::<_, 8, _>(|i| {
                verts.push(std::array::from_fn(|k| {
                    if i & (1 << k) == 0 {
                        lo[k]
                    } else {
                        hi[k]
                    }
                }));
                start + i as u32
            });
            for i in 0..8 {
                for bit in [1, 2, 4] {
                    if i & bit == 0 {
                        creases.push(EdgeCrease {
                            vertices: [cell[i], cell[i | bit]],
                            weight: 1.,
                        });
                    }
                }
            }
            cells.push(cell);
        }
        let file = CageProject::from_cage(&verts, &cells, &creases, 0.18).unwrap();
        let point = [-1.15, 0.4, 0.36];
        let owners = [0, 1];
        let uvw = owners.map(|o| inverse(&cells[o].map(|id| verts[id as usize]), point).unwrap());
        (
            serde_json::from_str(file.document()).unwrap(),
            Width {
                cells: owners,
                uvw,
                width: 0.63,
            },
        )
    }
    #[test]
    fn native_surface_and_live_evaluation_apply_only_the_authored_join() {
        let (mut file, rule) = twin_fixture();
        let plain = CageProject::read(&file.to_string())
            .unwrap()
            .surface()
            .unwrap();
        file["model"]["junctions"] = serde_json::json!({"widths":[rule]});
        let doc = CageProject::read(&file.to_string()).unwrap();
        let edited = doc.surface().unwrap();
        let near = [-0.7, 0.53, 0.17];
        let far = [0.70, 0.53, 0.17];
        assert!(edited.distance_world(near) < plain.distance_world(near) - 0.08);
        assert!((edited.distance_world(far) - plain.distance_world(far)).abs() < 1e-5);
        let live = doc
            .evaluate_live(doc.positions(), doc.creases())
            .unwrap()
            .surface(doc.blend())
            .unwrap();
        assert_eq!(live.grid().distances, edited.grid().distances);
    }
    #[test]
    fn splitting_an_authored_owner_moves_its_binding_to_the_correct_child() {
        let (mut file, rule) = twin_fixture();
        let original = serde_json::json!({"widths":[rule]});
        file["model"]["junctions"] = original.clone();
        let doc = CageProject::read(&file.to_string()).unwrap();
        let mut anchor = [0.; 3];
        let previous = &doc.junctions.widths[0];
        for (&cell, uv) in previous.cells.iter().zip(previous.uvw) {
            anchor = map(
                &doc.cells()[cell].map(|id| doc.positions()[id as usize]),
                uv,
            );
        }
        let cut = CageProject::read(&doc.cut_loop([0, 1], 0.12).unwrap()).unwrap();
        assert!(cut.has_frozen_guide());
        let next = &cut.junctions.widths[0];
        assert_eq!(next.width, previous.width);
        assert_ne!(next.cells[0], previous.cells[0]);
        for (&cell, uv) in next.cells.iter().zip(next.uvw) {
            let p = map(
                &cut.cells()[cell].map(|id| cut.positions()[id as usize]),
                uv,
            );
            assert!(p.into_iter().zip(anchor).all(|(a, b)| (a - b).abs() < 1e-9));
        }
        // The crossing's join is as wide as before the cut. (Were its width gone with the wrong
        // child it would have the form's own, and this place be 0.09 further off.)
        let near = |file: &CageProject| file.surface().unwrap().distance_world([-0.7, 0.53, 0.17]);
        assert!((near(&cut) - near(&doc)).abs() < 1e-5);
        assert!(near(&cut) < 0.03);
        file["model"]["junctions"]["widths"][0]["cells"][0] = serde_json::json!(27);
        assert!(CageProject::read(&file.to_string()).is_err());
    }
}
#[cfg(target_arch = "wasm32")]
mod wasm {
    use super::*;
    use std::cell::RefCell;
    thread_local! {static DATA:RefCell<Vec<u8>>=const{RefCell::new(Vec::new())};static CELL:RefCell<[f64;27]>=const{RefCell::new([0.;27])};}
    #[no_mangle]
    pub extern "C" fn junction_cell_input() -> *mut f64 {
        CELL.with_borrow_mut(|p| p.as_mut_ptr())
    }
    #[no_mangle]
    pub extern "C" fn junction_bind_point() -> bool {
        CELL.with_borrow_mut(|b| {
            let cell = std::array::from_fn(|i| std::array::from_fn(|k| b[3 * i + k]));
            let p = [b[24], b[25], b[26]];
            if let Some(uvw) = inverse(&cell, p).filter(|v| v.iter().all(|x| x.abs() <= 8.)) {
                b[..3].copy_from_slice(&uvw);
                true
            } else {
                false
            }
        })
    }
    #[derive(Deserialize)]
    struct Transfer {
        before: Mesh,
        after: Mesh,
        junctions: LocalJunctions,
    }
    #[derive(Deserialize)]
    struct Mesh {
        verts: Vec<D>,
        cells: Vec<[u32; 8]>,
    }
    #[no_mangle]
    pub extern "C" fn junction_transfer_input(n: usize) -> *mut u8 {
        DATA.with_borrow_mut(|b| {
            if n > 1024 * 1024 {
                return std::ptr::null_mut();
            }
            b.resize(n, 0);
            b.as_mut_ptr()
        })
    }
    #[no_mangle]
    pub extern "C" fn transfer_junctions() -> usize {
        DATA.with_borrow_mut(|buf| {
            let Ok(doc) = serde_json::from_slice::<Transfer>(buf) else {
                return 0;
            };
            let a = doc.before;
            let b = doc.after;
            if [&a, &b].iter().any(|m| {
                m.verts.len() > 512
                    || m.cells.len() > 64
                    || m.cells
                        .iter()
                        .flatten()
                        .any(|&v| v as usize >= m.verts.len())
            }) || doc.junctions.validate(&a.verts, &a.cells).is_err()
            {
                return 0;
            }
            let out = doc
                .junctions
                .transferred(&a.verts, &a.cells, &b.verts, &b.cells);
            *buf = serde_json::to_vec(&out).unwrap_or_default();
            buf.len()
        })
    }
    #[no_mangle]
    pub extern "C" fn junction_transfer_result() -> *const u8 {
        DATA.with_borrow(|b| b.as_ptr())
    }
}
