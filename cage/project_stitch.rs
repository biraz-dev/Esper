//! Replace a flush pair of boundary charts with shared lattice controls.
use super::{
    add, crease_json, key, name, on_grid, sub, BoundaryFace, CageProject, Chart, ProjectError, D,
};
use crate::{
    bridge::flush_corners, native_cage::boundary_faces, validate_cell, BridgeError, EdgeCrease,
};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

type Side = (usize, u8);

/// Unlike a span, a stitch does not add any volume. The stable cell/side
/// addresses let the caller retain a selection even as control IDs compact.
struct Stitch {
    ids: Vec<u32>,
    seam: BTreeSet<u32>,
    groups: Vec<Vec<usize>>,
}

impl Stitch {
    fn new(
        project: &CageProject,
        boundary: &[BoundaryFace],
        pairs: &[[Side; 2]],
    ) -> Result<Self, ProjectError> {
        let exterior: BTreeMap<_, _> = boundary
            .iter()
            .map(|f| ((f.quad.cell as usize, f.side), f.quad.vertices))
            .collect();
        let n = project.positions.len();
        let mut roots: Vec<_> = (0..n).collect();
        let root = |map: &[usize], mut i: usize| {
            while i != map[i] {
                i = map[i];
            }
            i
        };
        let mut corners = BTreeSet::new();
        let mut chosen = BTreeSet::new();
        if pairs.is_empty() {
            return Err(ProjectError::Bridge(BridgeError::Selection));
        }
        for &[a, b] in pairs {
            if a.0 == b.0 || !chosen.insert(a) || !chosen.insert(b) {
                return Err(ProjectError::Bridge(BridgeError::Selection));
            }
            let get = |side| {
                exterior
                    .get(&side)
                    .copied()
                    .ok_or(ProjectError::Bridge(BridgeError::Selection))
            };
            let qa = get(a)?;
            let qb = flush_corners(&project.positions, qa, get(b)?)
                .ok_or(ProjectError::Bridge(BridgeError::Geometry))?;
            for (i, j) in qa.into_iter().zip(qb) {
                corners.insert(i);
                let (i, j) = (root(&roots, i as usize), root(&roots, j as usize));
                roots[i.max(j)] = i.min(j);
            }
        }
        let mut groups = Vec::<Vec<usize>>::new();
        let mut ids = vec![0u32; n];
        for i in 0..n {
            let r = root(&roots, i);
            ids[i] = if r == i {
                groups.push(vec![]);
                (groups.len() - 1) as u32
            } else {
                ids[r]
            };
            groups[ids[i] as usize].push(i);
        }
        let seam = corners.into_iter().map(|v| ids[v as usize]).collect();
        Ok(Self { ids, seam, groups })
    }
    fn controls(&self, points: &[D]) -> Vec<D> {
        self.groups
            .iter()
            .map(|group| {
                let p = points[group[0]];
                group.iter().skip(1).fold(p, |mean, &i| {
                    add(mean, sub(points[i], p), 1. / group.len() as f64)
                })
            })
            .collect()
    }
    fn quad(&self, old: [u32; 4]) -> [u32; 4] {
        old.map(|id| self.ids[id as usize])
    }
    fn creases(&self, old: &[EdgeCrease]) -> Vec<EdgeCrease> {
        let mut merged = BTreeMap::<_, f64>::new();
        for e in old {
            let mut ids = e.vertices.map(|id| self.ids[id as usize]);
            ids.sort_unstable();
            if ids[0] != ids[1] {
                let w = merged.entry(ids).or_default();
                *w = w.max(e.weight);
            }
        }
        merged
            .into_iter()
            .map(|(vertices, weight)| EdgeCrease { vertices, weight })
            .collect()
    }
}

impl CageProject {
    pub(super) fn tunnel_across_flush_interfaces(
        &self,
        endpoints: [Side; 2],
        pairs: &[[Side; 2]],
    ) -> Result<String, ProjectError> {
        let joined = Self::read(&self.stitch_face_pairs(pairs, None)?)?;
        let old = boundary_faces(joined.positions.len(), &joined.cells)?;
        let bore = crate::tunnel::plan_for_pose(
            &joined.positions,
            &joined.cells,
            endpoints,
            0.5,
            joined.live.freeform,
        )
        .map_err(ProjectError::Tunnel)?;
        joined.write_tunnel(&old, &bore)
    }

    /// Weld already touching patches without adding a zero-thickness cell.
    pub fn stitch_faces(&self, selection: &[Side]) -> Result<String, ProjectError> {
        let boundary = boundary_faces(self.positions.len(), &self.cells)?;
        let pairs = crate::bridge::stitch_islands(&self.positions, &boundary, selection)
            .map_err(ProjectError::Bridge)?;
        self.stitch_boundary(&boundary, &pairs, None)
    }

    pub(crate) fn stitch_face_pairs(
        &self,
        pairs: &[[Side; 2]],
        select_from_cell: Option<usize>,
    ) -> Result<String, ProjectError> {
        let old = boundary_faces(self.positions.len(), &self.cells)?;
        self.stitch_boundary(&old, pairs, select_from_cell)
    }

    fn stitch_boundary(
        &self,
        old: &[BoundaryFace],
        pairs: &[[Side; 2]],
        select_from_cell: Option<usize>,
    ) -> Result<String, ProjectError> {
        let stitch = Stitch::new(self, old, pairs)?;
        let mut positions = stitch.controls(&self.positions);
        let mut pins = BTreeMap::new();
        for &id in self.pinned_controls() {
            let joined = stitch.ids[id as usize];
            let position = self.positions[id as usize];
            if pins.insert(joined, position).is_some_and(|p| p != position) {
                return Err(ProjectError::BridgeDetail(
                    "Unpin one side of the weld to join these distinct pinned points.",
                ));
            }
            positions[joined as usize] = position;
        }
        let cells: Vec<_> = self
            .cells
            .iter()
            .map(|c| c.map(|id| stitch.ids[id as usize]))
            .collect();
        for (ci, c) in cells.iter().enumerate() {
            // Compacting a control ID elsewhere leaves its position untouched.
            // Every cell incident on a weld must be sound before and after it.
            if self.live.freeform {
                if !c.iter().any(|id| stitch.seam.contains(id)) {
                    continue;
                }
                validate_cell(&self.cells[ci].map(|id| self.positions[id as usize]))
                    .map_err(|_| ProjectError::Bridge(BridgeError::Source))?;
            }
            validate_cell(&c.map(|i| positions[i as usize])).map_err(|_| {
                ProjectError::BridgeDetail("Welding these corners would flatten or invert a cell.")
            })?;
        }
        let faces = boundary_faces(positions.len(), &cells).map_err(|_| {
            ProjectError::BridgeDetail("The weld would create a nonmanifold interface.")
        })?;
        let chart = Chart::from_document(
            positions.len(),
            faces.iter().map(|f| f.quad).collect(),
            None,
            self.live.freeform,
        )?;
        let creases = stitch.creases(&self.creases);
        let selected = faces
            .iter()
            .filter(|f| {
                select_from_cell.map_or_else(
                    || {
                        (0..4).any(|i| {
                            stitch.seam.contains(&f.quad.vertices[i])
                                && stitch.seam.contains(&f.quad.vertices[(i + 1) % 4])
                        })
                    },
                    |start| f.quad.cell as usize >= start,
                )
            })
            .map(|f| f.quad.vertices.to_vec())
            .collect();
        let detail = if self.live.has_detail {
            Some(self.stitch_detail(old, &faces, &stitch, &chart, &positions, &creases)?)
        } else if self.frozen.is_some() {
            return Err(ProjectError::BridgeDetail(
                "This frozen project has no editable surface charts to carry across a weld.",
            ));
        } else {
            None
        };
        let file = self.write_bridge(&positions, &cells, &chart, &creases, detail, selected)?;
        let mut doc: Value = serde_json::from_str(&file).map_err(ProjectError::Json)?;
        if !pins.is_empty() {
            doc["model"]["pins"] = json!(pins.into_keys().collect::<Vec<_>>());
        }
        let joined = crate::project::finish_file(&doc)?;
        let attachments: Vec<_> = pairs
            .iter()
            .map(|&[a, _]| crate::HEX_FACES[a.1 as usize].map(|i| cells[a.0][i]))
            .collect();
        crate::project::junction_settings::mark_attachments(
            &joined,
            &attachments,
            positions.len(),
            &cells,
        )
    }

    fn stitch_detail(
        &self,
        old: &[BoundaryFace],
        faces: &[BoundaryFace],
        stitch: &Stitch,
        chart: &Chart,
        positions: &[D],
        creases: &[EdgeCrease],
    ) -> Result<Value, ProjectError> {
        let source: BTreeMap<_, _> = old
            .iter()
            .enumerate()
            .map(|(i, f)| ((f.quad.cell, f.side), i))
            .collect();
        let original = self.live.points(&self.positions, &self.creases)?;
        let mut offsets = Vec::new();
        if !self.live.control_offsets.is_empty() {
            offsets = stitch.controls(&self.live.control_offsets);
            for &id in &stitch.seam {
                offsets[id as usize] = [0.; 3];
            }
        }
        let rest: Vec<_> = positions
            .iter()
            .enumerate()
            .map(|(i, &p)| offsets.get(i).map_or(p, |&v| add(p, v, 1.)))
            .collect();
        let old_rest: Vec<_> = self
            .positions
            .iter()
            .enumerate()
            .map(|(i, &p)| {
                self.live
                    .control_offsets
                    .get(i)
                    .map_or(p, |&v| add(p, v, 1.))
            })
            .collect();
        let old_base = self.live.plan.evaluate(&old_rest, &self.creases)?;
        let delta: Vec<_> = original
            .iter()
            .zip(old_base)
            .map(|(&p, b)| sub(p, b))
            .collect();
        let base = chart.plan.evaluate(&rest, creases)?;
        let mut guide = base.clone();
        let n = chart.plan.chart_resolution();
        let old_n = self.live.plan.chart_resolution();
        let mut retained = BTreeSet::new();
        let mut rebind = BTreeSet::new();
        let mut reference = (old_n != n && self.live.tangents.iter().flatten().any(|&v| v != 0))
            .then(|| base.clone());
        let mut detail = json!({"tangents":{}});
        for (i, f) in faces.iter().enumerate() {
            let source_index = source[&(f.quad.cell, f.side)];
            let old_grid = self.live.plan.face_chart(source_index).unwrap();
            retained.insert(key(self.live.faces[source_index].vertices));
            let w = f
                .quad
                .vertices
                .map(|v| f64::from(!stitch.seam.contains(&v)));
            for (j, &id) in chart.plan.face_chart(i).unwrap().iter().enumerate() {
                let u = (j % (n + 1)) as f64 / n as f64;
                let v = (j / (n + 1)) as f64 / n as f64;
                let t = (1. - v) * ((1. - u) * w[0] + u * w[1]) + v * ((1. - u) * w[3] + u * w[2]);
                if let Some(reference) = &mut reference {
                    reference[id as usize] =
                        on_grid(old_n, u, v, |k| original[old_grid[k] as usize]);
                }
                let d = on_grid(old_n, u, v, |k| delta[old_grid[k] as usize]);
                guide[id as usize] = add(base[id as usize], d, t * t * (3. - 2. * t));
            }
            // Old normals at the consumed caps have no physical support on
            // the joined surface. Retain authored normals farther away.
            if w.iter().all(|v| *v == 1.) && !self.live.tangents.is_empty() {
                let size = 2 * old_n * old_n;
                let words = &self.live.tangents[size * source_index..size * (source_index + 1)];
                if words.iter().flatten().any(|&v| v != 0) {
                    if n == old_n {
                        detail["tangents"][name(f.quad.vertices)] = json!(words.as_flattened());
                    } else {
                        rebind.insert(name(f.quad.vertices));
                    }
                }
            }
        }
        chart.unfold(&mut guide, &chart.repair_faces(positions))?;
        if !rebind.is_empty() {
            let mut tangents = chart.bound_tangents(&self.boundary()?, &reference.unwrap())?;
            tangents
                .as_object_mut()
                .unwrap()
                .retain(|name, _| rebind.contains(name));
            detail["tangents"] = tangents;
        }
        if !offsets.is_empty() {
            let mut panels = Vec::new();
            for p in &self.live.panels {
                if let Some(caps) = &p.faces {
                    let survivors = caps.iter().filter(|q| retained.contains(&key(**q))).count();
                    if survivors != 0 && survivors != caps.len() {
                        return Err(ProjectError::BridgeDetail(
                            "The weld would consume part of a connected inset panel.",
                        ));
                    }
                }
                let mut panel = p.clone();
                for id in panel.cap.iter_mut().chain(panel.border.iter_mut()) {
                    *id = stitch.ids[*id as usize];
                }
                if let Some(caps) = &mut panel.faces {
                    for cap in caps {
                        *cap = stitch.quad(*cap);
                    }
                }
                panels.push(panel);
            }
            detail["controlOffsets"] = json!(offsets);
            detail["restVertices"] = json!(rest);
            detail["restCreases"] = crease_json(creases);
            detail["panels"] = json!(chart.inherited_panels(&panels, &guide, positions));
        }
        for (i, f) in faces.iter().enumerate() {
            let residual: Vec<_> = chart
                .plan
                .face_chart(i)
                .unwrap()
                .iter()
                .flat_map(|&v| sub(guide[v as usize], base[v as usize]))
                .collect();
            detail[name(f.quad.vertices)] = json!(residual);
        }
        Ok(detail)
    }
}

#[cfg(target_arch = "wasm32")]
mod wasm {
    use super::*;
    use std::cell::RefCell;
    thread_local! { static BUFFER:RefCell<Vec<u8>>=const {RefCell::new(Vec::new())}; }
    #[no_mangle]
    pub extern "C" fn stitch_input(bytes: usize) -> *mut u8 {
        BUFFER.with_borrow_mut(|b| {
            if bytes > 24 * 1024 * 1024 + 768 {
                return std::ptr::null_mut();
            }
            b.resize(bytes, 0);
            b.as_mut_ptr()
        })
    }
    #[no_mangle]
    pub extern "C" fn stitch_apply(sides: usize, mode: u32, first_cell: i32) -> usize {
        BUFFER.with_borrow_mut(|b| {
            let result = (|| {
                if !(2..=384).contains(&sides) || !sides.is_multiple_of(2) || 2 * sides > b.len() {
                    return Err(ProjectError::Bridge(BridgeError::Selection));
                }
                let (ids, json) = b.split_at(2 * sides);
                let selection: Vec<_> = ids
                    .as_chunks::<2>()
                    .0
                    .iter()
                    .map(|&[c, f]| (usize::from(c), f))
                    .collect();
                let project = CageProject::read(
                    std::str::from_utf8(json).map_err(|_| ProjectError::Invalid("UTF-8"))?,
                )?;
                if mode == 2 {
                    let ends: [Side; 2] = selection
                        .try_into()
                        .map_err(|_| ProjectError::Bridge(BridgeError::Selection))?;
                    let old = boundary_faces(project.positions.len(), &project.cells)?;
                    let pairs =
                        crate::tunnel::flush_route(&project.positions, &project.cells, &old, ends)
                            .map_err(ProjectError::Tunnel)?
                            .ok_or(ProjectError::Tunnel(crate::TunnelError::Column))?;
                    project.tunnel_across_flush_interfaces(ends, &pairs)
                } else if mode == 1 {
                    project.stitch_face_pairs(
                        selection.as_chunks::<2>().0,
                        usize::try_from(first_cell).ok(),
                    )
                } else {
                    project.stitch_faces(&selection)
                }
            })();
            match result {
                Ok(doc) => {
                    *b = doc.into_bytes();
                    b.len()
                }
                Err(error) => {
                    *b = error.to_string().into_bytes();
                    0
                }
            }
        })
    }
    #[no_mangle]
    pub extern "C" fn stitch_result() -> *const u8 {
        BUFFER.with_borrow(|b| b.as_ptr())
    }
    #[no_mangle]
    pub extern "C" fn stitch_result_len() -> usize {
        BUFFER.with_borrow(|b| b.len())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn blocks(gap: f64, ny: usize) -> CageProject {
        let mut points = Vec::new();
        let mut cells = Vec::new();
        for x0 in [0., 1. + gap] {
            let base = points.len();
            let id = |x, y, z| (base + x + 2 * (y + (ny + 1) * z)) as u32;
            for z in 0..2 {
                for y in 0..=ny {
                    for x in 0..2 {
                        points.push([x0 + x as f64, y as f64, z as f64]);
                    }
                }
            }
            for y in 0..ny {
                cells.push(std::array::from_fn(|i| {
                    id(i & 1, y + ((i >> 1) & 1), i >> 2)
                }));
            }
        }
        CageProject::from_cage(&points, &cells, &[], 0.18).unwrap()
    }

    #[test]
    fn pins_remain_at_their_material_points_when_a_weld_compacts_controls() {
        let source = blocks(0., 1);
        let mut doc: Value = serde_json::from_str(source.document()).unwrap();
        doc["model"]["pins"] = json!([1, 8, 15]);
        let input = CageProject::read(&doc.to_string()).unwrap();
        let joined = CageProject::read(&input.stitch_faces(&[(0, 1), (1, 0)]).unwrap()).unwrap();
        let points = joined
            .pinned_controls()
            .iter()
            .map(|&i| joined.positions()[i as usize])
            .collect::<Vec<_>>();
        assert_eq!(points, vec![source.positions()[1], source.positions()[15]]);
        let mut moved = joined.positions().to_vec();
        moved[joined.pinned_controls()[0] as usize][2] += 0.01;
        assert!(joined
            .write_live(&moved, joined.creases(), joined.blend())
            .is_err());
        for invalid in [json!([0, 0]), json!([16])] {
            doc["model"]["pins"] = invalid;
            assert!(CageProject::read(&doc.to_string()).is_err());
        }
    }

    #[test]
    fn flush_bridge_unifies_the_interface_and_opposed_ends_can_open_a_tunnel() {
        let p = blocks(0., 1);
        let doc = p.bridge_faces([(1, 0), (0, 1)]).unwrap();
        let joined = CageProject::read(&doc).unwrap();
        assert_eq!(joined.positions.len(), 12);
        assert_eq!(joined.cells.len(), 2);
        assert_eq!(joined.live.faces.len(), 10);
        assert_eq!(joined.cells[0][1], joined.cells[1][0]);
        let surface = joined.surface().unwrap();
        for x in [0.8, 1., 1.2] {
            assert!(surface.distance_world([x, 0.5, 0.5]) < -surface.voxel_size());
        }
        let mesh = surface.mesh();
        let mut edges = BTreeSet::new();
        for q in mesh
            .quads
            .iter()
            .map(|q| q.as_slice())
            .chain(mesh.triangles.iter().map(|q| q.as_slice()))
        {
            for (&a, &b) in q.iter().zip(q.iter().cycle().skip(1)) {
                assert!(edges.insert((a, b)));
            }
        }
        assert!(edges.iter().all(|&(a, b)| edges.contains(&(b, a))));
        assert_eq!(
            mesh.positions.len() + mesh.quads.len() + mesh.triangles.len(),
            edges.len() / 2 + 2
        );
        let bored = CageProject::read(&joined.bridge_faces([(1, 1), (0, 0)]).unwrap()).unwrap();
        let sdf = bored.surface().unwrap();
        for x in [0.25, 0.75, 1., 1.25, 1.75] {
            assert!(sdf.distance_world([x, 0.5, 0.5]) > sdf.voxel_size());
        }
        assert_eq!(bored.cells.len(), 8);
    }

    #[test]
    fn old_weld_bridges_through_the_split_interface_and_preserves_unrelated_fields() {
        let mut doc: Value =
            serde_json::from_str(include_str!("test-fixtures/post-weld-interface.esper"))
                .unwrap();
        doc["model"]["studio"] = json!({"scale":123});
        let p = CageProject::read(&doc.to_string()).unwrap();
        let original = p.document().to_string();
        let cut = p.bridge_faces([(2, 3), (3, 0)]).unwrap();
        let other_order = p.bridge_faces([(3, 0), (2, 3)]).unwrap();
        assert_eq!(cut, other_order);
        let saved: Value = serde_json::from_str(&cut).unwrap();
        assert_eq!(saved["model"]["studio"], doc["model"]["studio"]);
        assert_eq!(saved["workspace"], doc["workspace"]);
        assert_eq!(saved["selected"].as_array().unwrap().len(), 8);
        let bore = CageProject::read(&cut).unwrap();
        assert_eq!(bore.positions.len(), 32);
        assert_eq!(bore.cells.len(), 10);
        let sdf = bore.surface().unwrap();
        for y in [0.1, 0.5, 0.99, 1., 1.01, 1.5, 1.9] {
            assert!(sdf.distance_world([0.5, y, 0.]) > sdf.voxel_size());
        }
        assert_eq!(p.document(), original);
        assert!(p.bridge_faces([(2, 3), (3, 2)]).is_err());

        // An unrelated pair of flush faces must remain independent.
        for x0 in [8., 9.] {
            let verts = doc["model"]["verts"].as_array_mut().unwrap();
            let base = verts.len();
            verts.extend((0..8).map(|i| json!([x0 + (i & 1) as f64, (i >> 1) & 1, (i >> 2) & 1])));
            doc["model"]["cells"]
                .as_array_mut()
                .unwrap()
                .push(json!(std::array::from_fn::<_, 8, _>(|i| base + i)));
        }
        let extended = CageProject::read(&doc.to_string()).unwrap();
        let repaired =
            CageProject::read(&extended.bridge_faces([(2, 3), (3, 0)]).unwrap()).unwrap();
        let detached = boundary_faces(repaired.positions.len(), &repaired.cells).unwrap();
        assert_eq!(
            detached
                .iter()
                .filter(|f| f.quad.cell == 4 && f.side == 1 || f.quad.cell == 5 && f.side == 0)
                .count(),
            2
        );
    }

    #[test]
    fn ambiguous_and_crooked_flush_paths_are_rejected_without_mutation() {
        let mut p = blocks(0., 1);
        let attach = |p: &mut CageProject, x: f64, offset_y: f64| {
            let start = p.positions.len() as u32;
            p.positions.extend((0..8).map(|i| {
                [
                    x + (i & 1) as f64,
                    offset_y + ((i >> 1) & 1) as f64,
                    ((i >> 2) & 1) as f64,
                ]
            }));
            p.cells.push(std::array::from_fn(|i| start + i as u32));
        };
        attach(&mut p, 1., 0.);
        let old = boundary_faces(p.positions.len(), &p.cells).unwrap();
        assert!(matches!(
            crate::tunnel::flush_route(&p.positions, &p.cells, &old, [(0, 0), (1, 1)]),
            Err(crate::TunnelError::AmbiguousInterface)
        ));
        let mut p = blocks(0., 1);
        attach(&mut p, 2., 0.);
        for position in &mut p.positions {
            if position[0] == 1. {
                position[1] += 2.;
            }
        }
        let old = boundary_faces(p.positions.len(), &p.cells).unwrap();
        assert!(
            crate::tunnel::flush_route(&p.positions, &p.cells, &old, [(0, 0), (2, 1)])
                .unwrap()
                .is_none()
        );
    }

    #[test]
    fn close_flush_patches_in_one_operation_and_preserve_surviving_panel_creases() {
        let blocks = blocks(0.006, 2);
        let left: Vec<_> = blocks
            .live
            .faces
            .iter()
            .filter(|f| f.cell == 0)
            .map(|f| f.vertices)
            .collect();
        assert_eq!(left.len(), 5);
        let inset = CageProject::read(&blocks.inset_faces(&[(0, 0)], 0, 0.26).unwrap()).unwrap();
        let boundary = boundary_faces(inset.positions.len(), &inset.cells).unwrap();
        let selected: Vec<_> = boundary
            .iter()
            .filter(|f| {
                f.quad.vertices.iter().all(|&id| {
                    let p = inset.positions[id as usize];
                    (p[0] - 1.).abs() < 0.01
                })
            })
            .map(|f| (f.quad.cell as usize, f.side))
            .collect();
        assert_eq!(selected.len(), 4);
        let mut authored: Value = serde_json::from_str(inset.document()).unwrap();
        let mid = [(1, 0), (1, 1)].map(|(y, z)| (1 + 2 * (y + 3 * z)) as u32);
        let right = mid.map(|v| v + 11);
        authored["model"]["creases"][format!("{}/{}", mid[0], mid[1])] = json!(0.25);
        authored["model"]["creases"][format!("{}/{}", right[0], right[1])] = json!(0.8);
        let p = CageProject::read(&authored.to_string()).unwrap();
        let file = p.bridge_face_islands(&selected).unwrap();
        let joined = CageProject::read(&file).unwrap();
        assert_eq!(joined.cells.len(), inset.cells.len());
        assert_eq!(joined.positions.len(), inset.positions.len() - 6);
        assert_eq!(joined.live.panels.len(), 1);
        assert_eq!(joined.creases.len(), 1);
        assert_eq!(joined.creases[0].weight, 0.8);
        assert!(joined.live.has_detail);
        assert!(joined.surface().unwrap().distance_world([1., 0.5, 0.5]) < 0.);
    }
    #[test]
    fn explicit_stitch_accepts_an_edge_already_shared_but_never_matches_distant_faces() {
        let blocks = blocks(0., 1);
        let mut cells = blocks.cells.clone();
        cells[1][0] = cells[0][1];
        cells[1][2] = cells[0][3];
        // Two touching cells share a single edge, producing a nonmanifold
        // intermediate boundary. Construct the matching map before any
        // subdivision of that intermediate topology.
        let old = boundary_faces(blocks.positions.len(), &cells).unwrap();
        let stitch = Stitch::new(&blocks, &old, &[[(0, 1), (1, 0)]]).unwrap();
        assert_eq!(stitch.groups.len(), 14);
        assert!(Stitch::new(&blocks, &old, &[[(0, 0), (1, 1)]]).is_err());
    }
}
