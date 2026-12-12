use crate::{dot, CageProject, CageSurface, EdgeCrease, V};

const BRANCH: &str = include_str!("test-fixtures/subdivision-saddle.esper");
// World positions on the actual Fine mesh and the smooth normals of the
// closest triangle on the same control cage after five Catmull–Clark levels.
const PROBES: [(V, V); 6] = [
    (
        [0.60321, 0.162295, 0.4279985],
        [0.7438173, 0.1672301, 0.6471244],
    ),
    (
        [-0.3182939, 0.0812792, 0.4259136],
        [-0.6880166, -0.1343921, 0.7131423],
    ),
    (
        [-0.4053591, 0.0662823, 0.3481042],
        [-0.6547478, 0.3217381, 0.6839517],
    ),
    (
        [0.5779285, 0.0544429, 0.4474376],
        [0.3918923, -0.0602868, 0.9180338],
    ),
    (
        [0.5333121, 0.1656308, 0.5220022],
        [0.7326206, -0.4161787, 0.5385744],
    ),
    (
        [0.6026065, 0.2603028, 0.3614759],
        [0.9114396, 0.2696588, 0.3107443],
    ),
];

fn normals(surface: &CageSurface) -> [V; PROBES.len()] {
    PROBES.map(|(p, _)| surface.normal(p).unwrap())
}

fn within(a: V, b: V, degrees: f32) {
    let cosine = dot(a, b);
    assert!(
        cosine > degrees.to_radians().cos(),
        "{a:?} and {b:?} differ by {:.2} degrees",
        cosine.clamp(-1., 1.).acos().to_degrees()
    );
}

#[test]
fn smooth_saddles_follow_the_subdivision_tangent_plane() {
    let project = CageProject::read(BRANCH).unwrap();
    let surface = project.surface().unwrap();
    for (actual, (_, reference)) in normals(&surface).into_iter().zip(PROBES) {
        within(actual, reference, 2.5);
    }
}

#[test]
fn a_fractional_crease_enters_its_last_subdivision_step_continuously() {
    let project = CageProject::read(BRANCH).unwrap();
    let shading = |weight| {
        let crease = EdgeCrease {
            vertices: [7, 11],
            weight,
        };
        let boundary = project
            .evaluate_live(project.positions(), &[crease])
            .unwrap();
        normals(&boundary.surface(project.blend()).unwrap())
    };
    let before = shading(0.666_668);
    let after = shading(0.666_670);
    for (a, b) in before.into_iter().zip(after) {
        within(a, b, 0.5);
    }
    let hard = shading(1.);
    assert!(hard.into_iter().zip(after).any(|(a, b)| dot(a, b) < 0.98));
}

#[test]
fn a_remote_contact_does_not_switch_a_smooth_saddle_to_another_material() {
    let project = CageProject::read(BRANCH).unwrap();
    let mut cells = project.cells().to_vec();
    let first = project.positions().len() as u32;
    cells.push(std::array::from_fn(|i| first + i as u32));
    let pose = |travel| {
        let mut points = project.positions().to_vec();
        let surface_point = [0.119267578125, -0.373896484375, 0.406549072265625];
        let normal = [
            -0.0025871414289266492,
            -0.2805064291596585,
            0.9598486598934879,
        ];
        for i in 0..8 {
            points.push(std::array::from_fn(|k| {
                surface_point[k] + travel * normal[k] + if (i >> k) & 1 == 0 { -0.16 } else { 0.16 }
            }));
        }
        CageProject::from_cage(&points, &cells, &[], 0.)
            .unwrap()
            .surface()
            .unwrap()
    };
    let apart = pose(0.13638925416564937);
    let touching = pose(0.13638699667358395);
    assert_eq!(normals(&apart), normals(&touching));
}

#[test]
fn a_distant_inset_keeps_the_branch_reflection_on_its_first_live_frame() {
    let project = CageProject::read(BRANCH).unwrap();
    let result = CageProject::read(&project.inset_faces(&[(4, 3)], 0, 0.3).unwrap()).unwrap();
    let frozen = result.surface().unwrap();
    let live = result
        .evaluate_live(result.positions(), result.creases())
        .unwrap()
        .surface(result.blend())
        .unwrap();
    for (a, b) in normals(&frozen).into_iter().zip(normals(&live)) {
        within(a, b, 1.);
    }
}

#[test]
fn a_settled_plan_requires_the_same_corner_fans_and_paired_owners() {
    use crate::guide_fans::GuideFans;
    let boundary = CageProject::read(BRANCH).unwrap().boundary().unwrap();
    let rows: Vec<_> = boundary
        .triangles
        .iter()
        .map(|t| {
            let mut row = [0.; 10];
            row[0] = t.cell as f32;
            row[1..].copy_from_slice(t.points.as_flattened());
            row
        })
        .collect();
    let from_settled = || {
        let mut cache = GuideFans::default();
        let (_, patches) = cache.for_field(&rows, false, &[]);
        assert!(!patches.is_empty());
        assert!(cache.settled_plan.is_some());
        cache
    };
    // A moved cage with the same connectivity can reuse the full layout.
    let mut moved = rows.clone();
    for row in &mut moved {
        for v in &mut row[1..] {
            *v *= 1.01;
        }
    }
    assert!(from_settled()
        .rebuild_for_field(&moved)
        .material_plan
        .get()
        .is_some());
    // Owner changes can invalidate a quad even if every corner still welds.
    let mut broken = rows.clone();
    broken[0][0] = broken[1][0] + 1.;
    assert!(from_settled()
        .rebuild_for_field(&broken)
        .material_plan
        .get()
        .is_none());
    // A torn or reordered fan must discard all previous patch indices.
    broken = rows.clone();
    broken[0][1] += 0.01;
    assert!(from_settled()
        .rebuild_for_field(&broken)
        .material_plan
        .get()
        .is_none());
}
