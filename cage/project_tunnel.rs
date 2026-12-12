//! Transfer existing exterior charts and carry their displacements across the bore.
use super::{
    add, bilinear, crease_json, mix, name, on_grid, sub, BoundaryFace, CageProject, Chart,
    ProjectError, D, HEX_FACES,
};
use crate::project::{cached, CutReference};
use crate::{native_cage::boundary_faces, Tunnel};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

type Neighbors = BTreeMap<usize, BTreeSet<usize>>;

fn fitted_offsets(project: &CageProject, tunnel: &Tunnel) -> Vec<D> {
    let original = &project.live.control_offsets;
    if original.is_empty() {
        return Vec::new();
    }
    let mut offsets = original.clone();
    let mut assigned = vec![false; tunnel.positions.len()];
    offsets.resize(assigned.len(), [0.; 3]);
    for (i, cell) in tunnel.cells.iter().enumerate() {
        let parent = project.cells[tunnel.parents[i]];
        for (slot, &id) in cell.iter().enumerate() {
            let id = id as usize;
            if id < original.len() || assigned[id] {
                continue;
            }
            let uvw = tunnel.parent_coordinates[i][slot];
            let mut value = [0.; 3];
            for (corner, &control) in parent.iter().enumerate() {
                let w = uvw
                    .iter()
                    .enumerate()
                    .map(|(k, &t)| if corner & (1 << k) == 0 { 1. - t } else { t })
                    .product();
                value = add(value, original[control as usize], w);
            }
            offsets[id] = value;
            assigned[id] = true;
        }
    }
    offsets
}

pub(super) enum CutChart {
    Source(usize, [D; 4]),
    Wall { along_v: bool },
}

fn wall_rails(grid: &[u32], n: usize, along_v: bool, rails: &mut Neighbors) {
    for i in 0..=n {
        for j in 0..n {
            let (k, step) = if along_v {
                (i + j * (n + 1), n + 1)
            } else {
                (j + i * (n + 1), 1)
            };
            let (a, b) = (grid[k] as usize, grid[k + step] as usize);
            rails.entry(a).or_default().insert(b);
            rails.entry(b).or_default().insert(a);
        }
    }
}

fn fill_rails(rails: &Neighbors, offsets: &mut [Option<D>]) -> Result<(), ProjectError> {
    let invalid = ProjectError::Invalid("tunnel wall rail");
    if rails.values().any(|r| r.len() > 2) {
        return Err(invalid);
    }
    for (&a, incidence) in rails {
        if incidence.len() != 1 {
            continue;
        }
        let mut chain = vec![a];
        let mut previous = a;
        let mut next = *incidence.first().unwrap();
        loop {
            chain.push(next);
            let Some(&b) = rails[&next].iter().find(|&&v| v != previous) else {
                break;
            };
            previous = next;
            next = b;
        }
        // Visit each undirected rail from one opening only.
        if a > next {
            continue;
        }
        let (Some(from), Some(to)) = (offsets[a], offsets[next]) else {
            return Err(invalid);
        };
        let span = (chain.len() - 1) as f64;
        for (j, &id) in chain.iter().enumerate().skip(1).take(chain.len() - 2) {
            offsets[id] = Some(mix(from, to, j as f64 / span));
        }
    }
    if rails.keys().any(|&id| offsets[id].is_none()) {
        return Err(invalid);
    }
    Ok(())
}

impl CageProject {
    pub(super) fn write_tunnel(
        &self,
        old: &[BoundaryFace],
        tunnel: &Tunnel,
    ) -> Result<String, ProjectError> {
        let faces = boundary_faces(tunnel.positions.len(), &tunnel.cells)?;
        let next = Chart::from_document(
            tunnel.positions.len(),
            faces.iter().map(|f| f.quad).collect(),
            None,
            self.live.freeform,
        )?;
        let detail = if self.live.has_detail {
            Some(self.tunnel_detail(old, tunnel, &faces, &next)?)
        } else if self.frozen.is_some() {
            return Err(ProjectError::BridgeDetail(
                "This frozen project has no editable surface charts to carry across a bridge.",
            ));
        } else {
            None
        };
        let selected = tunnel
            .walls
            .iter()
            .map(|q| q.quad.vertices.to_vec())
            .collect();
        let file = self.write_bridge(
            &tunnel.positions,
            &tunnel.cells,
            &next,
            &self.creases,
            detail,
            selected,
        )?;
        self.inherit_material_pins(
            file,
            &tunnel.cells,
            &tunnel.parents,
            &tunnel.parent_coordinates,
        )
    }

    fn tunnel_detail(
        &self,
        old: &[BoundaryFace],
        tunnel: &Tunnel,
        faces: &[BoundaryFace],
        next: &Chart,
    ) -> Result<Value, ProjectError> {
        let source_index: BTreeMap<_, _> = old
            .iter()
            .enumerate()
            .map(|(i, f)| ((f.quad.cell as usize, f.side as usize), i))
            .collect();
        let walls: BTreeSet<_> = tunnel.walls.iter().map(|w| (w.quad.cell, w.side)).collect();
        let mut charts = Vec::with_capacity(faces.len());
        for face in faces {
            let owner = face.quad.cell as usize;
            let coordinates =
                HEX_FACES[face.side as usize].map(|s| tunnel.parent_coordinates[owner][s]);
            if walls.contains(&(face.quad.cell, face.side)) {
                let axis = (0..3)
                    .find(|&k| coordinates.iter().all(|p| p[k] == 0. || p[k] == 1.))
                    .ok_or(ProjectError::Invalid("tunnel wall coordinates"))?;
                charts.push(CutChart::Wall {
                    along_v: coordinates[0][axis] == coordinates[1][axis],
                });
                continue;
            }
            let side = (0..6)
                .find(|&s| coordinates.iter().all(|p| p[s / 2] == (s % 2) as f64))
                .ok_or(ProjectError::Invalid("tunnel exterior chart"))?;
            let source = *source_index
                .get(&(tunnel.parents[owner], side))
                .ok_or(ProjectError::Invalid("tunnel parent chart"))?;
            let slots = HEX_FACES[side];
            let axes =
                [slots[0] ^ slots[1], slots[0] ^ slots[3]].map(|b| b.trailing_zeros() as usize);
            let corners = coordinates.map(|p| {
                let [u, v] = axes.map(|k| {
                    if slots[0] & (1 << k) == 0 {
                        p[k]
                    } else {
                        1. - p[k]
                    }
                });
                [u, v, 0.]
            });
            charts.push(CutChart::Source(source, corners));
        }
        self.cut_detail(
            &tunnel.positions,
            fitted_offsets(self, tunnel),
            next,
            faces,
            &charts,
            false,
        )
    }

    fn cut_reference(&self) -> Result<&CutReference, ProjectError> {
        cached(&self.cut_reference, || {
            let old_rest: Vec<_> = self
                .positions
                .iter()
                .enumerate()
                .map(|(i, &p)| {
                    self.live
                        .control_offsets
                        .get(i)
                        .map_or(p, |&d| add(p, d, 1.))
                })
                .collect();
            let baseline = self.live.plan.evaluate(&old_rest, &self.creases)?;
            let guide = self.live.points(&self.positions, &self.creases)?;
            let delta: Vec<_> = guide
                .iter()
                .zip(baseline)
                .map(|(&p, b)| sub(p, b))
                .collect();
            Ok(CutReference {
                guide,
                delta,
                authored: self.live.tangent_map(),
                transfer: Default::default(),
            })
        })
    }

    pub(super) fn cut_detail(
        &self,
        positions: &[D],
        offsets: Vec<D>,
        next: &Chart,
        faces: &[BoundaryFace],
        charts: &[CutChart],
        limit_pocket_rim: bool,
    ) -> Result<Value, ProjectError> {
        self.check_bridge_panels(next)?;
        let rest: Vec<_> = positions
            .iter()
            .enumerate()
            .map(|(i, &p)| offsets.get(i).map_or(p, |&d| add(p, d, 1.)))
            .collect();
        let source = self.cut_reference()?;
        let old_guide = &source.guide;
        let delta = &source.delta;
        let old_n = self.live.plan.chart_resolution();
        let n = next.plan.chart_resolution();
        let base = next.plan.evaluate(&rest, &self.creases)?;
        let mut displacement = vec![None; base.len()];
        let mut rails = Neighbors::new();
        let authored = &source.authored;
        let has_tangents = authored.as_object().is_some_and(|m| !m.is_empty());
        let mut reference = has_tangents.then(|| base.clone());
        let mut rebound = BTreeSet::new();
        let mut tangents = serde_json::Map::new();
        for (f, (face, chart)) in faces.iter().zip(charts).enumerate() {
            let grid = next.plan.face_chart(f).unwrap();
            let (source, corners) = match *chart {
                CutChart::Wall { along_v } => {
                    wall_rails(grid, n, along_v, &mut rails);
                    continue;
                }
                CutChart::Source(i, uv) => (i, uv),
            };
            let old_grid = self.live.plan.face_chart(source).unwrap();
            for (j, &id) in grid.iter().enumerate() {
                let [u, v, _] = bilinear(
                    corners,
                    (j % (n + 1)) as f64 / n as f64,
                    (j / (n + 1)) as f64 / n as f64,
                );
                let id = id as usize;
                displacement[id] = Some(on_grid(old_n, u, v, |k| delta[old_grid[k] as usize]));
                if let Some(guide) = reference.as_mut() {
                    guide[id] = on_grid(old_n, u, v, |k| old_guide[old_grid[k] as usize]);
                }
            }
            if let Some(words) = authored.get(name(self.live.faces[source].vertices)) {
                let key = name(face.quad.vertices);
                if n == old_n && face.quad.vertices == self.live.faces[source].vertices {
                    tangents.insert(key, words.clone());
                } else {
                    rebound.insert(key);
                }
            }
        }
        fill_rails(&rails, &mut displacement)?;
        let mut guide: Vec<_> = base
            .iter()
            .zip(displacement)
            .map(|(&p, d)| add(p, d.unwrap_or([0.; 3]), 1.))
            .collect();
        if limit_pocket_rim {
            preserve_rim_orientation(next, charts, &base, &mut guide);
        }
        next.unfold(&mut guide, &next.repair_faces(positions))?;
        if !rebound.is_empty() {
            let (frame, sampler) = cached(&source.transfer, || {
                let boundary = self.boundary()?;
                let codes = boundary
                    .tangents
                    .iter()
                    .map(|row| row.map(|v| v as f32))
                    .collect::<Vec<_>>();
                let sampler = crate::inherited::TangentTransfer::new(&boundary.rows(), &codes);
                Ok((boundary.frame, sampler))
            })?;
            let rows = next
                .boundary_in_frame(reference.as_ref().unwrap(), *frame)?
                .rows();
            let requested: Vec<_> = faces
                .iter()
                .map(|f| rebound.contains(&name(f.quad.vertices)))
                .collect();
            let triangles_per_face = 2 * n * n;
            let words = sampler
                .bind(&rows, |i| requested[i / triangles_per_face])
                .into_iter()
                .map(|r| r.map(|v| v as u32))
                .collect::<Vec<_>>();
            let bound = next.pack_words(&words);
            for key in rebound {
                if let Some(words) = bound.get(&key) {
                    tangents.insert(key, words.clone());
                }
            }
        }
        let mut detail = json!({"tangents":tangents});
        if !self.live.rest_vertices.is_empty() {
            detail["controlOffsets"] = json!(offsets);
            detail["restVertices"] = json!(rest);
            detail["restCreases"] = crease_json(&self.creases);
            detail["panels"] = json!(next.inherited_panels(&self.live.panels, &guide, positions));
        }
        for (f, face) in faces.iter().enumerate() {
            let residual: Vec<_> = next
                .plan
                .face_chart(f)
                .unwrap()
                .iter()
                .flat_map(|&id| sub(guide[id as usize], base[id as usize]))
                .collect();
            detail[name(face.quad.vertices)] = json!(residual);
        }
        Ok(detail)
    }
}

// The residual fitted to an uncut cap may turn its new lip back through a
// bore wall. Limit that residual at the wall, tapering to the full authored
// value across neighboring quads. All charts share the same weight at a seam.
fn preserve_rim_orientation(next: &Chart, charts: &[CutChart], base: &[D], guide: &mut [D]) {
    let mut corners = BTreeSet::new();
    for (chart, face) in charts.iter().zip(&next.faces) {
        if matches!(chart, CutChart::Wall { .. }) {
            corners.extend(face.vertices);
        }
    }
    let mut start = guide.to_vec();
    let n = next.plan.chart_resolution();
    for (i, face) in next.faces.iter().enumerate() {
        let weights = face
            .vertices
            .map(|v| [f64::from(corners.contains(&v)), 0., 0.]);
        for (j, &id) in next.plan.face_chart(i).unwrap().iter().enumerate() {
            let id = id as usize;
            let u = (j % (n + 1)) as f64 / n as f64;
            let v = (j / (n + 1)) as f64 / n as f64;
            start[id] = mix(guide[id], base[id], bilinear(weights, u, v)[0]);
        }
    }
    let mut rows = Vec::with_capacity(24 * next.plan.quads().len());
    for q in next.plan.quads() {
        let [a, b, c, d] = q.vertices.map(|v| v as usize);
        for [b, c] in [[b, c], [c, d]] {
            let ab = sub(start[b], start[a]);
            let ac = sub(start[c], start[a]);
            let db = sub(sub(guide[b], guide[a]), ab);
            let dc = sub(sub(guide[c], guide[a]), ac);
            rows.extend([ab, ac, db, dc].into_iter().flatten().map(|v| v as f32));
        }
    }
    let scale = f64::from(crate::extrusion::rim_scale(&rows));
    if scale < 1. {
        for (p, s) in guide.iter_mut().zip(start) {
            *p = mix(s, *p, scale);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn block() -> CageProject {
        let points: Vec<_> = (0..8)
            .map(|i| [1, 2, 4].map(|bit| if i & bit == 0 { -1. } else { 1. }))
            .collect();
        CageProject::from_cage(&points, &[std::array::from_fn(|i| i as u32)], &[], 0.18).unwrap()
    }

    #[test]
    fn pocket_rim_relief_preserves_a_single_closed_mesh() {
        let points: Vec<_> = (0..8)
            .map(|i| [1, 2, 4].map(|bit| if i & bit == 0 { -0.72 } else { 0.72 }))
            .collect();
        let block =
            CageProject::from_cage(&points, &[std::array::from_fn(|i| i as u32)], &[], 0.24)
                .unwrap();
        let inset = CageProject::read(&block.inset_faces(&[(0, 5)], 0, 0.26).unwrap()).unwrap();
        for (depth, chi) in [(-0.36, 2), (-2.0, 0)] {
            let (file, _, _) = inset.inward_extrude_face((0, 5), depth).unwrap();
            let mesh = CageProject::read(&file).unwrap().surface().unwrap().mesh();
            let mut edges = BTreeSet::new();
            for face in mesh
                .quads
                .iter()
                .map(|f| f.as_slice())
                .chain(mesh.triangles.iter().map(|f| f.as_slice()))
            {
                for (&a, &b) in face.iter().zip(face.iter().cycle().skip(1)) {
                    assert!(edges.insert((a, b)));
                }
            }
            assert!(edges.iter().all(|&(a, b)| edges.contains(&(b, a))));
            assert_eq!(
                mesh.positions.len() + mesh.quads.len() + mesh.triangles.len(),
                edges.len() / 2 + chi
            );
        }
    }

    #[test]
    fn opposite_faces_save_editable_bore_walls_and_a_watertight_through_hole() {
        let block = block();
        let source = block.document().to_owned();
        let saved = block.bridge_faces([(0, 4), (0, 5)]).unwrap();
        let opposite_order = block.bridge_face_islands(&[(0, 5), (0, 4)]).unwrap();
        assert_eq!(saved, opposite_order);
        assert_eq!(block.document(), source);
        let next = CageProject::read(&saved).unwrap();
        assert_eq!((next.cells().len(), next.positions().len()), (4, 16));
        let doc: Value = serde_json::from_str(&saved).unwrap();
        let selected: Vec<[u32; 4]> = serde_json::from_value(doc["selected"].clone()).unwrap();
        assert_eq!(selected.len(), 4);
        assert!(selected.iter().flatten().all(|&id| id >= 8));
        assert_eq!(doc["active"], 0);
        let solid = next.surface().unwrap();
        for z in [-1.1, -0.75, -0.5, 0., 0.5, 0.75, 1.1] {
            assert!(solid.distance_world([0., 0., z]) > solid.voxel_size());
        }
        assert!(solid.distance_world([0.66, 0., 0.]) < -solid.voxel_size());
        let mesh = solid.mesh();
        let mut directed = BTreeSet::new();
        for face in mesh
            .quads
            .iter()
            .map(|q| q.as_slice())
            .chain(mesh.triangles.iter().map(|q| q.as_slice()))
        {
            for j in 0..face.len() {
                assert!(directed.insert((face[j], face[(j + 1) % face.len()])));
            }
        }
        assert!(directed.iter().all(|&(a, b)| directed.contains(&(b, a))));
        assert_eq!(
            mesh.positions.len() + mesh.quads.len() + mesh.triangles.len(),
            directed.len() / 2
        );
    }

    #[test]
    fn tunnel_across_a_frozen_cut_transfers_authored_displacement_and_releases_the_guide() {
        let block = block();
        let split = CageProject::read(&block.cut_loop([0, 4], 0.35).unwrap()).unwrap();
        assert!(split.has_frozen_guide());
        let faces = boundary_faces(split.positions.len(), &split.cells).unwrap();
        let mut endpoints = Vec::new();
        for z in [-1., 1.] {
            let q = faces
                .iter()
                .find(|q| {
                    q.quad
                        .vertices
                        .iter()
                        .all(|&id| split.positions[id as usize][2] == z)
                })
                .unwrap();
            endpoints.push((q.quad.cell as usize, q.side));
        }
        let result = CageProject::read(&split.bridge_face_islands(&endpoints).unwrap()).unwrap();
        assert_eq!(result.cells.len(), 8);
        assert!(result.live.has_detail && !result.has_frozen_guide());
        let surface = result.surface().unwrap();
        for z in [-0.7, -0.3, 0., 0.4, 0.7] {
            assert!(surface.distance_world([0., 0., z]) > surface.voxel_size());
        }
        let doc: Value = serde_json::from_str(result.document()).unwrap();
        assert_eq!(doc["selected"].as_array().unwrap().len(), 8);
        assert!(doc["model"]["detail"]
            .as_object()
            .unwrap()
            .values()
            .filter_map(Value::as_array)
            .flatten()
            .filter_map(Value::as_f64)
            .any(|x| x.abs() > 0.001));
    }
}
