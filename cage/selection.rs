//! Selection neighborhoods on the authored boundary, independent of SDF fusion.
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ComponentMode {
    Vertex,
    Edge,
    Face,
}

/// Vertex IDs and edge endpoint pairs are sorted. Face indices preserve the
/// order of the supplied quads. Interior cage edges never enter the graph.
pub struct SelectionTopology {
    pub vertices: Vec<u32>,
    pub edges: Vec<[u32; 2]>,
    vertex_links: Vec<Vec<usize>>,
    edge_links: Vec<Vec<usize>>,
    face_links: Vec<Vec<usize>>,
}

impl SelectionTopology {
    pub fn new(quads: &[[u32; 4]]) -> Self {
        let mut edge_faces = BTreeMap::<[u32; 2], Vec<usize>>::new();
        for (face, ids) in quads.iter().enumerate() {
            for i in 0..4 {
                let (a, b) = (ids[i], ids[(i + 1) % 4]);
                edge_faces
                    .entry([a.min(b), a.max(b)])
                    .or_default()
                    .push(face);
            }
        }
        let edges: Vec<_> = edge_faces.keys().copied().collect();
        let vertices: Vec<_> = edges
            .iter()
            .flatten()
            .copied()
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect();
        let mut vertex_links = vec![Vec::new(); vertices.len()];
        let mut vertex_edges = vec![Vec::new(); vertices.len()];
        for (edge, ids) in edges.iter().enumerate() {
            let [a, b] = ids.map(|id| vertices.binary_search(&id).unwrap());
            vertex_links[a].push(b);
            vertex_links[b].push(a);
            vertex_edges[a].push(edge);
            vertex_edges[b].push(edge);
        }
        fn neighbors(
            count: usize,
            groups: impl IntoIterator<Item = Vec<usize>>,
        ) -> Vec<Vec<usize>> {
            let mut links = vec![Vec::new(); count];
            for group in groups {
                for &i in &group {
                    links[i].extend(group.iter().copied().filter(|&j| j != i));
                }
            }
            links
        }
        let edge_links = neighbors(edges.len(), vertex_edges);
        let face_links = neighbors(quads.len(), edge_faces.into_values());
        Self {
            vertices,
            edges,
            vertex_links,
            edge_links,
            face_links,
        }
    }
    /// Add one adjacent ring or remove its boundary. Disconnected components
    /// remain independent, including sheets that cross at the SDF level.
    pub fn resize_selection(
        &self,
        mode: ComponentMode,
        selected: &[bool],
        grow: bool,
    ) -> Option<Vec<bool>> {
        let links = match mode {
            ComponentMode::Vertex => &self.vertex_links,
            ComponentMode::Edge => &self.edge_links,
            ComponentMode::Face => &self.face_links,
        };
        (selected.len() == links.len()).then(|| {
            links
                .iter()
                .enumerate()
                .map(|(i, adjacent)| {
                    if grow {
                        selected[i] || adjacent.iter().any(|&j| selected[j])
                    } else {
                        selected[i] && adjacent.iter().all(|&j| selected[j])
                    }
                })
                .collect()
        })
    }
}

#[no_mangle]
pub extern "C" fn resize_selection(faces: usize, mode: u32, grow: bool) -> bool {
    let mode = match mode {
        0 => ComponentMode::Vertex,
        1 => ComponentMode::Edge,
        2 => ComponentMode::Face,
        _ => return false,
    };
    crate::INPUT.with_borrow_mut(|buf| {
        let Some((quads, flags)) = buf.split_at_mut_checked(faces.saturating_mul(4)) else {
            return false;
        };
        let quads: Vec<_> = quads
            .as_chunks::<4>()
            .0
            .iter()
            .map(|q| q.map(|id| id as u32))
            .collect();
        let selected: Vec<_> = flags.iter().map(|v| *v != 0.).collect();
        let Some(next) = SelectionTopology::new(&quads).resize_selection(mode, &selected, grow)
        else {
            return false;
        };
        for (dst, yes) in flags.iter_mut().zip(next) {
            *dst = f32::from(yes);
        }
        true
    })
}
