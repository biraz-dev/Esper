use crate::{BridgeError, HexCage, HEX_FACES};
use std::collections::HashSet;

type Lattice = (Vec<[f64; 3]>, Vec<[u32; 8]>);

// The Curled tentacle starting form from cage.js.
fn curl() -> Lattice {
    let path: [[f64; 2]; 10] = [
        [-1.72, -0.78],
        [-0.77, -0.78],
        [0.29, -0.78],
        [1.12, -0.51],
        [1.46, 0.20],
        [1.21, 0.96],
        [0.52, 1.36],
        [-0.24, 1.30],
        [-0.75, 0.84],
        [-0.78, 0.16],
    ];
    let mut vertices = Vec::new();
    let mut cells = Vec::new();
    for (i, [x, y]) in path.iter().copied().enumerate() {
        let a = path[i.saturating_sub(1)];
        let b = path[(i + 1).min(path.len() - 1)];
        let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
        let length = dx.hypot(dy);
        let r = 0.41 - 0.18 * i as f64 / (path.len() - 1) as f64;
        for z in [-r, r] {
            for u in [-r, r] {
                vertices.push([x - dy / length * u, y + dx / length * u, z]);
            }
        }
        if i > 0 {
            cells.push(std::array::from_fn(|j| (4 * (i - 1) + j) as u32));
        }
    }
    (vertices, cells)
}

fn grid([nx, ny, nz]: [u32; 3], include: impl Fn(u32, u32, u32) -> bool) -> Lattice {
    let mut points = Vec::new();
    let mut cells = Vec::new();
    for z in 0..=nz {
        for y in 0..=ny {
            for x in 0..=nx {
                points.push([x, y, z].map(f64::from));
                if x < nx && y < ny && z < nz && include(x, y, z) {
                    cells.push(std::array::from_fn(|i| {
                        let i = i as u32;
                        x + (i & 1) + (nx + 1) * (y + (i >> 1 & 1) + (ny + 1) * (z + (i >> 2)))
                    }));
                }
            }
        }
    }
    (points, cells)
}

#[test]
fn curled_tip_bridges_the_lower_arm_and_leaves_an_open_tunnel() {
    let (points, mut cells) = curl();
    let cage = HexCage::new(points.len(), &cells).unwrap();
    let tip = (8, 5);
    let arm = (1, 1);
    let cell = cage.plan_bridge(&points, [tip, arm]).unwrap();
    assert_eq!(cell, [5, 7, 9, 11, 36, 38, 37, 39]);
    assert_eq!(cage.plan_bridge(&points, [arm, tip]).unwrap(), cell);
    cells.push(cell);
    let result = HexCage::new(points.len(), &cells).unwrap();
    assert_eq!(result.faces().len(), cage.faces().len() + 2);
    assert!(result
        .faces()
        .iter()
        .all(|f| { ![tip, arm].contains(&(f.quad.cell as usize, f.side)) }));
    let center = |ids: &[u32]| -> [f64; 3] {
        std::array::from_fn(|k| {
            ids.iter().map(|&i| points[i as usize][k]).sum::<f64>() / ids.len() as f64
        })
    };
    let gap = center(&cell);
    let before = cage.surface(&points, &[], 0.24).unwrap();
    #[cfg(not(feature = "project"))]
    let after = result.surface(&points, &[], 0.24).unwrap();
    #[cfg(feature = "project")]
    let after = {
        let source = crate::CageProject::from_cage(&points, cage.cells(), &[], 0.24).unwrap();
        let saved = source.bridge_faces([tip, arm]).unwrap();
        let document: serde_json::Value = serde_json::from_str(&saved).unwrap();
        let sides: Vec<_> = HEX_FACES[..4].iter().map(|q| q.map(|i| cell[i])).collect();
        assert_eq!(document["selected"], serde_json::json!(sides));
        assert_eq!(document["active"], 0);
        assert_eq!(document["mode"], "face");
        let reopened = crate::CageProject::read(&saved).unwrap();
        assert_eq!(reopened.cells(), &cells);
        assert_eq!(reopened.positions(), &points);
        assert_eq!(source.cells().len() + 1, reopened.cells().len());
        assert!(!reopened.has_frozen_guide());
        reopened.surface().unwrap()
    };
    assert!(before.distance_world(gap) > before.voxel_size());
    assert!(after.distance_world(gap) < -after.voxel_size());
    for side in [4, 5] {
        let seam = HEX_FACES[side].map(|i| cell[i]);
        assert!(after.distance_world(center(&seam)) < -after.voxel_size());
    }
    assert!(after.distance_world([0.3, 0.25, 0.]) > after.voxel_size());

    let mesh = after.mesh();
    let mut directed = HashSet::new();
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
    assert!(!directed.is_empty());
    assert!(directed.iter().all(|&(a, b)| directed.contains(&(b, a))));
    // A closed surface with one through-hole has Euler characteristic zero.
    assert_eq!(
        mesh.positions.len() + mesh.quads.len() + mesh.triangles.len(),
        directed.len() / 2
    );
}

#[test]
fn a_floor_beside_the_gap_pairs_the_additional_shared_side() {
    let (points, mut cells) = grid([3, 2, 1], |x, y, _| !(x == 1 && y == 1));
    let cage = HexCage::new(points.len(), &cells).unwrap();
    let cell = cage.plan_bridge(&points, [(3, 1), (4, 0)]).unwrap();
    cells.push(cell);
    let result = HexCage::new(points.len(), &cells).unwrap();
    assert_eq!(
        result.faces().iter().filter(|f| f.quad.cell == 5).count(),
        3
    );
    assert_eq!(result.faces().len(), 22);
    assert!(result
        .faces()
        .iter()
        .all(|f| !(f.quad.cell == 1 && f.side == 3)));
}

#[test]
fn pinched_shortest_pairing_uses_the_next_valid_corner_match() {
    // The diagonal strand already uses the longitudinal upper-back edge.
    // The straight bit-indexed cell would give that edge four exterior faces.
    let (points, mut cells) = grid([3, 2, 2], |x, y, z| x != 1 || y == 1 && z == 1);
    let cage = HexCage::new(points.len(), &cells).unwrap();
    let straight = [1, 5, 13, 17, 2, 6, 14, 18];
    cells.push(straight);
    assert!(crate::validate_cell(&straight.map(|i| points[i as usize])).is_ok());
    assert!(HexCage::new(points.len(), &cells).is_err());
    let cell = cage.plan_bridge(&points, [(0, 1), (1, 0)]).unwrap();
    assert_eq!(cell, [1, 5, 13, 17, 14, 2, 18, 6]);
    *cells.last_mut().unwrap() = cell;
    assert!(HexCage::new(points.len(), &cells).is_ok());
}

#[cfg(feature = "project")]
#[test]
fn filling_an_enclosed_cavity_saves_an_empty_face_selection() {
    let (points, cells) = grid([3, 3, 3], |x, y, z| [x, y, z] != [1, 1, 1]);
    let source = crate::CageProject::from_cage(&points, &cells, &[], 0.24).unwrap();
    let saved = source.bridge_faces([(12, 1), (13, 0)]).unwrap();
    let document: serde_json::Value = serde_json::from_str(&saved).unwrap();
    assert_eq!(document["selected"], serde_json::json!([]));
    assert_eq!(document["active"], -1);
    let reopened = crate::CageProject::read(&saved).unwrap();
    let result = HexCage::new(points.len(), reopened.cells()).unwrap();
    assert_eq!(result.cells().len(), 27);
    assert_eq!(result.faces().len(), 54);
    assert!(result.faces().iter().all(|f| f.quad.cell != 26));
}

#[test]
fn rejects_buried_touching_backwards_and_over_capacity_selections() {
    let (points, cells) = grid([2, 2, 1], |_, _, _| true);
    let cage = HexCage::new(points.len(), &cells).unwrap();
    for pair in [
        [(0, 5), (0, 5)], // identical
        [(0, 4), (0, 5)], // opposite sides of one occupied cell
        [(0, 5), (1, 5)], // common edge
        [(0, 5), (3, 5)], // single common corner
        [(0, 1), (2, 5)], // internal face
        [(0, 5), (4, 0)], // invalid owner
        [(0, 5), (3, 6)], // invalid side
    ] {
        assert!(cage.plan_bridge(&points, pair).is_err(), "{pair:?}");
    }
    let (points, cells) = grid([3, 1, 1], |x, _, _| x != 1);
    let cage = HexCage::new(points.len(), &cells).unwrap();
    assert_eq!(
        cage.plan_bridge(&points, [(0, 0), (1, 1)]),
        Err(BridgeError::Geometry)
    );
    let cell = cage.plan_bridge(&points, [(0, 1), (1, 0)]).unwrap();
    assert_eq!(cage.cells(), cells);
    assert_eq!(cell, [1, 5, 9, 13, 2, 6, 10, 14]);

    let (points, cells) = grid([65, 1, 1], |x, _, _| x != 32);
    let cage = HexCage::new(points.len(), &cells).unwrap();
    assert_eq!(
        cage.plan_bridge(&points, [(31, 1), (32, 0)]),
        Err(BridgeError::Limit)
    );
}

#[test]
fn two_square_islands_join_with_four_conforming_cells_after_reordering() {
    let (points, mut cells) = grid([3, 2, 2], |x, _, _| x != 1);
    // Independently cycle local XYZ on several cells on both banks.
    for (i, cell) in cells.iter_mut().enumerate() {
        if [0, 3, 5, 6].contains(&i) {
            let old = *cell;
            *cell = std::array::from_fn(|k| old[((k & 3) << 1) | (k >> 2)]);
        }
    }
    let cage = HexCage::new(points.len(), &cells).unwrap();
    let mut selected: Vec<_> = cage
        .faces()
        .iter()
        .filter_map(|face| {
            let xs = face.quad.vertices.map(|i| points[i as usize][0]);
            (xs == [1.; 4] || xs == [2.; 4]).then_some((face.quad.cell as usize, face.side))
        })
        .collect();
    assert_eq!(selected.len(), 8);
    let added = cage.plan_region_bridge(&points, &selected).unwrap();
    #[cfg(feature = "project")]
    let ordered = selected.clone();
    selected.rotate_left(3);
    selected.reverse();
    assert_eq!(added, cage.plan_region_bridge(&points, &selected).unwrap());
    assert_eq!(added.len(), 4);
    // Each pair contributes four straight unit rails along X; the shared center
    // control and edge midpoints must be matched consistently in all four cells.
    for cell in &added {
        for j in 0..4 {
            let [a, b] = [cell[j], cell[j + 4]].map(|id| points[id as usize]);
            assert_eq!(a[1..], b[1..]);
            assert_eq!((a[0] - b[0]).abs(), 1.);
        }
    }
    let first = cells.len() as u32;
    cells.extend_from_slice(&added);
    let result = HexCage::new(points.len(), &cells).unwrap();
    assert_eq!(result.faces().len(), 32);
    assert!(result
        .faces()
        .iter()
        .all(|q| !selected.contains(&(q.quad.cell as usize, q.side))));
    let walls: Vec<_> = result
        .faces()
        .iter()
        .filter(|q| q.quad.cell >= first)
        .map(|q| q.quad.vertices)
        .collect();
    assert_eq!(walls.len(), 8);
    assert!(walls.iter().all(|q| (1..3).any(|axis| {
        let coordinates = q.map(|id| points[id as usize][axis]);
        coordinates == [0.; 4] || coordinates == [2.; 4]
    })));
    #[cfg(feature = "project")]
    let surface = {
        let source = crate::CageProject::from_cage(&points, cage.cells(), &[], 0.24).unwrap();
        let saved = source.bridge_face_islands(&selected).unwrap();
        assert_eq!(source.bridge_face_islands(&ordered).unwrap(), saved);
        let document: serde_json::Value = serde_json::from_str(&saved).unwrap();
        assert_eq!(document["selected"], serde_json::json!(walls));
        let reopened = crate::CageProject::read(&saved).unwrap();
        assert_eq!(reopened.positions(), &points);
        assert_eq!(reopened.cells(), &cells);
        reopened.surface().unwrap()
    };
    #[cfg(not(feature = "project"))]
    let surface = result.surface(&points, &[], 0.24).unwrap();
    for y in [0.5, 1., 1.5] {
        for z in [0.5, 1., 1.5] {
            assert!(surface.distance_world([1.5, y, z]) < -surface.voxel_size());
        }
    }
}

#[test]
fn region_errors_distinguish_island_count_face_count_and_incompatible_layout() {
    let (points, cells) = grid([3, 4, 2], |x, _, _| x != 1);
    let cage = HexCage::new(points.len(), &cells).unwrap();
    for (selection, error) in [
        (vec![(0, 1), (2, 1)], BridgeError::Islands),
        (vec![(0, 1), (1, 0), (7, 0)], BridgeError::Islands),
        (vec![(0, 1), (1, 0), (2, 1)], BridgeError::FaceCount),
        // Both face graphs are chains of three, but the L's middle quad
        // shares neighboring edges while the straight strip shares opposite edges.
        (
            vec![(0, 1), (2, 1), (4, 1), (1, 0), (3, 0), (11, 0)],
            BridgeError::Layout,
        ),
        // Four quads in a line cannot match a two-by-two square with a closed interior fan.
        (
            vec![
                (0, 1),
                (2, 1),
                (4, 1),
                (6, 1),
                (1, 0),
                (3, 0),
                (9, 0),
                (11, 0),
            ],
            BridgeError::Layout,
        ),
    ] {
        assert_eq!(cage.plan_region_bridge(&points, &selection), Err(error));
    }
    assert_eq!(cage.cells(), &cells);
    assert_eq!(
        cage.plan_region_bridge(&points, &[(0, 1), (1, 0), (2, 1), (3, 0)])
            .unwrap()
            .len(),
        2
    );
}

#[test]
fn matching_annuli_keep_both_boundary_loops_and_the_unselected_caps() {
    let (points, mut cells) = grid([3, 3, 3], |x, _, _| x != 1);
    let cage = HexCage::new(points.len(), &cells).unwrap();
    let mut selection = Vec::new();
    for yz in 0..9 {
        if yz != 4 {
            selection.extend([(2 * yz, 1), (2 * yz + 1, 0)]);
        }
    }
    let added = cage.plan_region_bridge(&points, &selection).unwrap();
    assert_eq!(added.len(), 8);
    cells.extend(added);
    let result = HexCage::new(points.len(), &cells).unwrap();
    // The nine-voxel cross section has a 12-edge perimeter and four inner
    // rim edges. All other lateral bridge walls are shared by neighboring cells.
    assert_eq!(
        result.faces().iter().filter(|q| q.quad.cell >= 18).count(),
        16
    );
    let visible: HashSet<_> = result
        .faces()
        .iter()
        .map(|q| (q.quad.cell, q.side))
        .collect();
    assert!(visible.contains(&(8, 1)));
    assert!(visible.contains(&(9, 0)));
}

#[test]
fn region_capacity_is_checked_for_the_whole_operation() {
    let (points, cells) = grid([3, 4, 8], |x, y, z| x != 1 && [x, y, z] != [2, 3, 7]);
    let cage = HexCage::new(points.len(), &cells).unwrap();
    assert_eq!(cage.cells().len(), 63);
    let selection = [(0, 1), (1, 0), (2, 1), (3, 0)];
    assert_eq!(
        cage.plan_region_bridge(&points, &selection),
        Err(BridgeError::Limit)
    );
    assert_eq!(cage.cells(), &cells);
    assert_eq!(
        cage.plan_region_bridge(&points, &selection[..2])
            .unwrap()
            .len(),
        1
    );
    #[cfg(feature = "project")]
    {
        let source = crate::CageProject::from_cage(&points, &cells, &[], 0.24).unwrap();
        let original = source.document().to_owned();
        assert!(source.bridge_face_islands(&selection).is_err());
        assert_eq!(source.document(), original);
        assert_eq!(source.cells(), &cells);
    }
}

#[cfg(feature = "project")]
#[test]
fn collapsed_or_reversed_fitted_walls_reject_an_otherwise_valid_control_layer() {
    use crate::{CageProject, EdgeCrease, ProjectError};
    use serde_json::{json, Value};
    let (points, cells) = grid([3, 1, 1], |x, _, _| x != 1);
    let mut creases = Vec::new();
    for cell in &cells {
        for (slot, &id) in cell.iter().enumerate() {
            for bit in [1, 2, 4] {
                if slot & bit == 0 {
                    creases.push(EdgeCrease {
                        vertices: [id, cell[slot | bit]],
                        weight: 1.,
                    });
                }
            }
        }
    }
    // These crease entries become active when the four new rails appear.
    for id in [1, 5, 9, 13] {
        creases.push(EdgeCrease {
            vertices: [id, id + 1],
            weight: 1.,
        });
    }
    let plain = CageProject::from_cage(&points, &cells, &creases, 0.).unwrap();
    let selection = [(0, 1), (1, 0)];
    assert!(plain.bridge_face_islands(&selection).is_ok());
    let mut doc: Value = serde_json::from_str(plain.document()).unwrap();
    for (shift, reason) in [(-1., "triangle"), (-5., "volume")] {
        let offsets: Vec<_> = points
            .iter()
            .map(|p| [if p[0] >= 2. { shift } else { 0. }, 0., 0.])
            .collect();
        let rest: Vec<_> = points
            .iter()
            .zip(&offsets)
            .map(|(p, d)| [p[0] + d[0], p[1], p[2]])
            .collect();
        doc["model"]["detail"] = json!({
            "controlOffsets": offsets, "restVertices": rest, "restCreases": doc["model"]["creases"],
            "tangents": {}, "panels": []
        });
        let source = CageProject::read(&doc.to_string()).unwrap();
        assert!(source.surface().unwrap().distance_world([0.5, 0.5, 0.5]) < 0.);
        let error = source.bridge_face_islands(&selection).unwrap_err();
        assert!(matches!(error, ProjectError::BridgeDetail(_)));
        assert!(error.to_string().contains(reason), "{error}");
        assert_eq!(source.cells(), &cells);
    }
}

#[test]
fn spanning_a_gap_rejects_a_cell_blocking_the_middle() {
    // An isolated box lies entirely inside the proposed connector. It has
    // no matching faces or common vertex IDs with the selected end boxes.
    let mut positions = Vec::new();
    let mut cells = Vec::new();
    for (x, scale) in [(-2., 1.), (2., 1.), (0., 0.3)] {
        let base = positions.len() as u32;
        for i in 0..8 {
            positions.push([
                x + scale * ((i & 1) as f64 - 0.5),
                scale * (((i >> 1) & 1) as f64 - 0.5),
                scale * ((i >> 2) as f64 - 0.5),
            ]);
        }
        cells.push(std::array::from_fn(|i| base + i as u32));
    }
    let cage = HexCage::new(positions.len(), &cells).unwrap();
    let ends = [(0, 1), (1, 0)];
    assert_eq!(
        cage.plan_bridge(&positions, ends),
        Err(BridgeError::Occupied)
    );
    for p in &mut positions[16..] {
        p[1] += 1.;
    }
    assert!(cage.plan_bridge(&positions, ends).is_ok());
}
