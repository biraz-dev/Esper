//! Reconstruct the sampled guide from saved residuals and fitted controls.
use super::{
    distinct, parse_key, read_creases, valid_positions, EvaluatedBoundary, ProjectError, D,
};
use crate::hexahedron::{cross, dot, sub};
use crate::{CageQuad, EdgeCrease, SubdivisionPlan, SurfaceTriangle};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
#[path = "project_bridge.rs"]
mod bridge;
#[path = "project_extrude.rs"]
mod extrude;
pub use extrude::ProjectExtrusionPlan;
#[path = "project_freeform.rs"]
mod freeform;
#[path = "project_region.rs"]
mod region;
#[path = "project_topology.rs"]
mod topology;
pub use topology::{ProjectTopologyPlan, ProjectTopologyPreview};

fn key(mut ids: [u32; 4]) -> [u32; 4] {
    ids.sort_unstable();
    ids
}
fn add(a: D, b: D, k: f64) -> D {
    std::array::from_fn(|i| a[i] + k * b[i])
}
fn mix(a: D, b: D, t: f64) -> D {
    add(a, sub(b, a), t)
}
fn length(v: D) -> f64 {
    dot(v, v).sqrt()
}
fn unit(v: D) -> D {
    let norm = length(v);
    if norm == 0. {
        v
    } else {
        v.map(|x| x / norm)
    }
}
fn mean_ids(points: &[D], ids: &[u32]) -> D {
    ids.iter().fold([0.; 3], |p, &id| {
        add(p, points[id as usize], 1. / ids.len() as f64)
    })
}
fn smoother(t: f64) -> f64 {
    t * t * t * (t * (t * 6. - 15.) + 10.)
}
fn on_grid(n: usize, u: f64, v: f64, at: impl Fn(usize) -> D) -> D {
    let x = u * n as f64;
    let y = v * n as f64;
    let i = (x.floor() as usize).min(n - 1);
    let j = (y.floor() as usize).min(n - 1);
    let k = j * (n + 1) + i;
    let s = x - i as f64;
    let t = y - j as f64;
    mix(
        mix(at(k), at(k + 1), s),
        mix(at(k + n + 1), at(k + n + 2), s),
        t,
    )
}
#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub(super) struct Detail {
    control_offsets: Option<Vec<D>>,
    rest_vertices: Option<Vec<D>>,
    rest_creases: Option<BTreeMap<String, f64>>,
    panels: Option<Vec<Panel>>,
    pub(super) tangents: Option<BTreeMap<String, Vec<u32>>>,
    #[serde(flatten)]
    samples: BTreeMap<String, Vec<f64>>,
}
#[derive(Deserialize, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Panel {
    cap: Vec<u32>,
    border: Vec<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    faces: Option<Vec<[u32; 4]>>,
    border_weight: f64,
    rest: D,
    frame: Option<Frame>,
}
#[derive(Deserialize, Serialize, Clone, Copy)]
struct Frame {
    center: D,
    axes: [D; 3],
    radius: f64,
}
impl Frame {
    fn distance(&self, p: D) -> f64 {
        let d = sub(p, self.center);
        length(self.axes.map(|a| dot(a, d)))
    }
    fn from_guide(guide: &[D], grid: &[u32], n: usize) -> Option<Self> {
        let at = |u, v| guide[grid[v * (n + 1) + u] as usize];
        let half = n / 2;
        let u = sub(at(n, half), at(0, half)).map(|x| 0.5 * x);
        let v = sub(at(half, n), at(half, 0)).map(|x| 0.5 * x);
        let normal = cross(u, v);
        let area = length(normal);
        if area < 1e-12 {
            return None;
        }
        let normal = unit(normal);
        let axes = [
            cross(v, normal).map(|x| x / area),
            cross(normal, u).map(|x| x / area),
            normal.map(|x| x / length(u).min(length(v))),
        ];
        let mut frame = Self {
            axes,
            center: at(half, half),
            radius: 0.,
        };
        frame.radius = grid
            .iter()
            .map(|&id| frame.distance(guide[id as usize]))
            .fold(0., f64::max);
        Some(frame)
    }
}
impl Panel {
    fn validate(&self, count: usize) -> bool {
        let valid_ids = |ids: &[u32]| distinct(ids, count);
        let valid_v = |p: D| p.iter().all(|&x| (x as f32).is_finite());
        if !valid_v(self.rest)
            || !(self.border_weight as f32).is_finite()
            || !valid_ids(&self.cap)
            || !valid_ids(&self.border)
            || self.frame.is_some_and(|f| {
                !valid_v(f.center)
                    || !f.axes.into_iter().all(valid_v)
                    || !(f.radius > 0. && (f.radius as f32).is_finite())
            })
        {
            return false;
        }
        if let Some(faces) = &self.faces {
            let union: HashSet<_> = faces.iter().flatten().copied().collect();
            !faces.is_empty()
                && faces.len() <= 384
                && faces.iter().all(|f| valid_ids(f))
                && self.cap.len() == union.len()
                && self.cap.iter().all(|id| union.contains(id))
                && self.border.len() >= 3
        } else {
            self.cap.len() == 4 && self.border.len() == 4
        }
    }
}

pub(super) struct Chart {
    pub(super) freeform: bool,
    shells: Vec<freeform::Shell>,
    has_detail: bool,
    region_cache: region::RegionCache,
    faces: Vec<CageQuad>,
    plan: std::sync::Arc<SubdivisionPlan>,
    panels: Vec<Panel>,
    control_offsets: Vec<D>,
    rest_vertices: Vec<D>,
    rest_creases: Vec<EdgeCrease>,
    residuals: Vec<Option<D>>,
    rest_guide: Vec<D>,
    pub(super) tangents: Vec<[u32; 3]>,
}
impl Chart {
    pub(super) fn from_document(
        count: usize,
        faces: Vec<CageQuad>,
        detail: Option<Detail>,
        freeform: bool,
    ) -> Result<Self, ProjectError> {
        let plan = std::sync::Arc::new(SubdivisionPlan::new(count, &faces)?);
        Self::build(plan, faces, detail, freeform)
    }
    fn build(
        plan: std::sync::Arc<SubdivisionPlan>,
        faces: Vec<CageQuad>,
        detail: Option<Detail>,
        freeform: bool,
    ) -> Result<Self, ProjectError> {
        let has_detail = detail.is_some();
        let count = plan.control_vertex_count();
        let n = plan.chart_resolution();
        let Detail {
            control_offsets,
            rest_vertices,
            rest_creases,
            panels,
            tangents,
            samples,
        } = detail.unwrap_or_default();
        let has_rest = rest_vertices.is_some();
        if [
            control_offsets.is_some(),
            rest_creases.is_some(),
            panels.is_some(),
        ]
        .iter()
        .any(|&v| v != has_rest)
        {
            return Err(ProjectError::Invalid("rest cage"));
        }
        let rest_vertices = rest_vertices.unwrap_or_default();
        let control_offsets = control_offsets.unwrap_or_default();
        let panels = panels.unwrap_or_default();
        if has_rest
            && (!valid_positions(&rest_vertices, count)
                || !valid_positions(&control_offsets, count)
                || panels.len() > 64
                || !panels.iter().all(|p| p.validate(count)))
        {
            return Err(ProjectError::Invalid("rest cage or panels"));
        }
        let rest_creases = read_creases(rest_creases.unwrap_or_default(), count)?;
        let by_face: BTreeMap<_, _> = faces
            .iter()
            .enumerate()
            .map(|(i, f)| (key(f.vertices), i))
            .collect();
        let mut sums = vec![[0.; 3]; plan.sample_count()];
        let mut counts = vec![0; plan.sample_count()];
        let mut grids = vec![None; faces.len()];
        for (name, data) in samples {
            let old_n = match data.len() {
                243 => 8,
                867 => 16,
                _ => return Err(ProjectError::Invalid("patch sample count")),
            };
            if data.iter().any(|&x| !(x as f32).is_finite()) {
                return Err(ProjectError::Invalid("patch samples"));
            }
            if let Some(&f) = by_face.get(&parse_key(&name, count)?) {
                grids[f] = Some((old_n, data));
            }
        }
        // Accumulate in topology order to match shared seam rounding.
        for (f, source) in grids.into_iter().enumerate() {
            let Some((old_n, data)) = source else {
                continue;
            };
            let old = data.as_chunks::<3>().0;
            for (j, &id) in plan.face_chart(f).unwrap().iter().enumerate() {
                let d = if old_n == n {
                    old[j]
                } else {
                    on_grid(
                        old_n,
                        (j % (n + 1)) as f64 / n as f64,
                        (j / (n + 1)) as f64 / n as f64,
                        |k| old[k],
                    )
                };
                let id = id as usize;
                sums[id] = add(sums[id], d, 1.);
                counts[id] += 1;
            }
        }
        let residuals = sums
            .into_iter()
            .zip(counts)
            .map(|(s, c)| (c > 0).then(|| s.map(|x| x / c as f64)))
            .collect();
        let mut words = Vec::new();
        if let Some(tangents) = tangents {
            words.resize(2 * plan.quads().len(), [0; 3]);
            for (name, data) in tangents {
                let face = parse_key(&name, count)?;
                if ![384, 1536].contains(&data.len()) || data.iter().any(|&v| v > 0x00ff_ffff) {
                    return Err(ProjectError::Invalid("tangents"));
                }
                if let Some(&f) = by_face.get(&face) {
                    let len = 2 * n * n;
                    if data.len() == 3 * len {
                        words[f * len..(f + 1) * len].copy_from_slice(data.as_chunks::<3>().0);
                    }
                }
            }
        }
        let mut chart = Self {
            freeform,
            shells: if freeform {
                freeform::Shell::collect(&faces, count)
            } else {
                Vec::new()
            },
            has_detail,
            region_cache: region::RegionCache::default(),
            faces,
            plan,
            panels,
            control_offsets,
            rest_vertices,
            rest_creases,
            residuals,
            rest_guide: Vec::new(),
            tangents: words,
        };
        if has_rest {
            let mut guide = chart
                .plan
                .evaluate(&chart.rest_vertices, &chart.rest_creases)?;
            chart.add_residuals(&mut guide);
            let reference = guide.clone();
            let faces = if freeform {
                let controls: Vec<_> = chart
                    .rest_vertices
                    .iter()
                    .zip(&chart.control_offsets)
                    .map(|(&p, &d)| sub(p, d))
                    .collect();
                chart.repair_faces(&controls)
            } else {
                chart.all_faces()
            };
            chart.unfold_or(&mut guide, &faces, None, None, freeform)?;
            for (i, (&p, old)) in guide.iter().zip(reference).enumerate() {
                if p != old {
                    chart.residuals[i] =
                        Some(add(chart.residuals[i].unwrap_or([0.; 3]), sub(p, old), 1.));
                }
            }
            chart.rest_guide = guide;
        }
        Ok(chart)
    }
    pub(super) fn tangent_map(&self) -> serde_json::Value {
        self.pack_words(&self.tangents)
    }
    fn pack_words(&self, tangents: &[[u32; 3]]) -> serde_json::Value {
        let mut result = serde_json::Map::new();
        let per_face = 2 * self.plan.chart_resolution().pow(2);
        for (face, words) in self.faces.iter().zip(tangents.chunks_exact(per_face)) {
            let words = words.as_flattened();
            if words.iter().any(|&v| v != 0) {
                let [a, b, c, d] = key(face.vertices);
                result.insert(format!("{a}/{b}/{c}/{d}"), serde_json::json!(words));
            }
        }
        result.into()
    }
    fn bound_tangents(
        &self,
        source: &EvaluatedBoundary,
        points: &[D],
    ) -> Result<serde_json::Value, ProjectError> {
        Ok(self.pack_words(&self.bind_words(source, points)?))
    }
    fn bind_words(
        &self,
        source: &EvaluatedBoundary,
        points: &[D],
    ) -> Result<Vec<[u32; 3]>, ProjectError> {
        let rows = self.boundary_in_frame(points, source.frame)?.rows();
        let codes = source
            .tangents
            .iter()
            .map(|row| row.map(|v| v as f32))
            .collect::<Vec<_>>();
        Ok(crate::inherited::bind_rows(&source.rows(), &codes, &rows)
            .into_iter()
            .map(|r| r.map(|v| v as u32))
            .collect())
    }
    fn inherited_panels(&self, panels: &[Panel], points: &[D], controls: &[D]) -> Vec<Panel> {
        let by_key: BTreeMap<_, _> = self
            .faces
            .iter()
            .enumerate()
            .map(|(i, q)| (key(q.vertices), i))
            .collect();
        panels
            .iter()
            .filter_map(|p| {
                let frame = if let Some(faces) = &p.faces {
                    if faces.iter().any(|ids| !by_key.contains_key(&key(*ids))) {
                        return None;
                    }
                    None
                } else {
                    let f = *by_key.get(&key(p.cap.as_slice().try_into().ok()?))?;
                    Frame::from_guide(
                        points,
                        self.plan.face_chart(f)?,
                        self.plan.chart_resolution(),
                    )
                };
                Some(Panel {
                    frame,
                    rest: sub(mean_ids(controls, &p.cap), mean_ids(controls, &p.border)),
                    ..p.clone()
                })
            })
            .collect()
    }
    fn all_faces(&self) -> Vec<usize> {
        (0..self.faces.len()).collect()
    }
    fn add_residuals(&self, points: &mut [D]) {
        for (p, d) in points.iter_mut().zip(&self.residuals) {
            if let Some(d) = d {
                *p = add(*p, *d, 1.);
            }
        }
    }
    fn folded(&self, p: &[D], faces: &[usize]) -> Vec<usize> {
        let size = self.plan.chart_resolution().pow(2);
        faces
            .iter()
            .copied()
            .filter(|&f| {
                crate::contact::chart_folded(
                    &self.faces[f],
                    &self.plan.quads()[f * size..(f + 1) * size],
                    p,
                )
            })
            .collect()
    }
    fn neighbors(&self, controls: &HashSet<u32>) -> Vec<usize> {
        self.faces
            .iter()
            .enumerate()
            .filter_map(|(f, q)| {
                q.vertices
                    .iter()
                    .any(|id| controls.contains(id))
                    .then_some(f)
            })
            .collect()
    }
    fn coarsen(&self, original: &[D], folded: &[usize], step: usize) -> Vec<Option<D>> {
        let n = self.plan.chart_resolution();
        let m = n / step;
        let mut coarse = vec![None; original.len()];
        for &f in folded {
            let grid = self.plan.face_chart(f).unwrap();
            let value = |j: usize| {
                original[grid[(j / (m + 1) * step) * (n + 1) + (j % (m + 1)) * step] as usize]
            };
            for (j, &id) in grid.iter().enumerate() {
                let (x, y) = (j % (n + 1), j / (n + 1));
                if x % step != 0 || y % step != 0 {
                    coarse[id as usize] =
                        Some(on_grid(m, x as f64 / n as f64, y as f64 / n as f64, value));
                }
            }
        }
        coarse
    }
    fn unfold(&self, points: &mut [D], changed: &[usize]) -> Result<(), ProjectError> {
        // Newly generated charts must pass the strict surface test.
        self.unfold_or(points, changed, None, None, false)
    }
    fn unfold_or(
        &self,
        points: &mut [D],
        changed: &[usize],
        proposal: Option<&[D]>,
        positions: Option<&[D]>,
        allow_crossing: bool,
    ) -> Result<(), ProjectError> {
        let folded = self.folded(points, changed);
        if folded.is_empty() || positions.is_some_and(|p| self.soften_crossing(p, points, &folded))
        {
            return Ok(());
        }
        let n = self.plan.chart_resolution();
        let touching = folded
            .iter()
            .flat_map(|&f| self.faces[f].vertices)
            .collect();
        let nearby = self.neighbors(&touching);
        let original = points.to_vec();
        let mut step = 2;
        while step <= n {
            let coarse = self.coarsen(&original, &folded, step);
            for w in [0.0625, 0.125, 0.25, 0.5, 1.] {
                for (i, &target) in coarse.iter().enumerate() {
                    if let Some(v) = target {
                        points[i] = mix(original[i], v, w);
                    }
                }
                if self.folded(points, &nearby).is_empty() {
                    return Ok(());
                }
            }
            step *= 2;
        }
        // A failed repair must never become the authored shape. A freeform
        // edit can still be saved and pulled apart after a surface crossing.
        if allow_crossing {
            points.copy_from_slice(proposal.unwrap_or(&original));
            Ok(())
        } else {
            Err(ProjectError::Fold)
        }
    }
    fn limit_motion(&self, points: &mut [D], positions: &[D]) -> Result<(), ProjectError> {
        let rest = &self.rest_guide;
        let n = self.plan.chart_resolution();
        let changed: Vec<_> = (0..self.faces.len())
            .filter(|&f| {
                let grid = self.plan.face_chart(f).unwrap();
                let origin = grid[0] as usize;
                let shift = sub(points[origin], rest[origin]);
                grid.iter().any(|&id| {
                    sub(sub(points[id as usize], rest[id as usize]), shift)
                        .iter()
                        .any(|x| x.abs() > 1e-12)
                })
            })
            .collect();
        let mut folded = self.folded(points, &changed);
        if folded.is_empty() || self.soften_crossing(positions, points, &folded) {
            return Ok(());
        }
        let proposal = points.to_vec();
        let mut corners = HashSet::new();
        let mut strength = 1.;
        loop {
            let previous = corners.len();
            corners.extend(folded.iter().flat_map(|&f| self.faces[f].vertices));
            let nearby = self.neighbors(&corners);
            let mut edited = vec![false; points.len()];
            for &f in &nearby {
                let ids = self.faces[f].vertices;
                let delta = ids.map(|i| sub(proposal[i as usize], rest[i as usize]));
                let mask = ids.map(|i| u8::from(corners.contains(&i)) as f64);
                for (j, &id) in self.plan.face_chart(f).unwrap().iter().enumerate() {
                    let u = (j % (n + 1)) as f64 / n as f64;
                    let v = (j / (n + 1)) as f64 / n as f64;
                    let w = (1. - v) * ((1. - u) * mask[0] + u * mask[1])
                        + v * ((1. - u) * mask[3] + u * mask[2]);
                    if w == 0. {
                        continue;
                    }
                    let id = id as usize;
                    let bilinear = mix(mix(delta[0], delta[1], u), mix(delta[3], delta[2], u), v);
                    points[id] = mix(
                        proposal[id],
                        add(rest[id], bilinear, strength),
                        w * w * (3. - 2. * w),
                    );
                    edited[id] = true;
                }
            }
            folded = self.folded(points, &nearby);
            if folded.is_empty() {
                let corrected = points.to_vec();
                let blend = |p: &mut [D], t: f64| {
                    for (i, &b) in edited.iter().enumerate() {
                        if b {
                            p[i] = mix(proposal[i], corrected[i], t);
                        }
                    }
                };
                let (mut lo, mut hi) = (0., 1.);
                for _ in 0..6 {
                    let mid = (lo + hi) / 2.;
                    blend(points, mid);
                    if self.folded(points, &nearby).is_empty() {
                        hi = mid;
                    } else {
                        lo = mid;
                    }
                }
                blend(points, (2. * hi).min(1.));
                if !self.folded(points, &nearby).is_empty() {
                    blend(points, hi);
                }
                return Ok(());
            }
            if strength == 0. && previous == corners.len() {
                return self.unfold_or(points, &nearby, Some(&proposal), None, self.freeform);
            }
            strength = if strength > 0.0625 {
                strength * 0.5
            } else {
                0.
            };
        }
    }
    fn correct_creases(
        &self,
        points: &mut [D],
        creases: &[EdgeCrease],
    ) -> Result<(), ProjectError> {
        let original = self
            .plan
            .evaluate(&self.rest_vertices, &self.rest_creases)?;
        let sharp = self.plan.evaluate(&self.rest_vertices, creases)?;
        let mut normals = vec![[0.; 3]; points.len()];
        for q in self.plan.quads() {
            let [a, b, c, d] = q.vertices.map(|id| self.rest_guide[id as usize]);
            let n = cross(sub(c, a), sub(d, b));
            for id in q.vertices {
                normals[id as usize] = add(normals[id as usize], n, 1.);
            }
        }
        for (i, p) in points.iter_mut().enumerate() {
            if self.residuals[i].is_none() {
                continue;
            }
            let d = sub(sharp[i], original[i]);
            if dot(d, d) < 1e-20 {
                continue;
            }
            let n = unit(normals[i]);
            let corr = sub(n.map(|x| x * dot(n, d)), d);
            *p = add(*p, corr, 1.);
        }
        Ok(())
    }
    fn single_panel(
        &self,
        panel: &Panel,
        positions: &[D],
        creases: &[EdgeCrease],
        points: &mut [D],
    ) -> Result<(), ProjectError> {
        let delta = sub(
            sub(
                mean_ids(positions, &panel.cap),
                mean_ids(positions, &panel.border),
            ),
            panel.rest,
        );
        if dot(delta, delta) < 1e-22 {
            return Ok(());
        }
        let cap: HashSet<_> = panel.cap.iter().copied().collect();
        let support: HashSet<_> = cap.iter().chain(&panel.border).copied().collect();
        let unit = (0..positions.len())
            .map(|i| {
                [
                    u8::from(cap.contains(&(i as u32))) as f64,
                    u8::from(support.contains(&(i as u32))) as f64,
                    0.,
                ]
            })
            .collect::<Vec<_>>();
        let smooth = self.plan.evaluate(&unit, creases)?;
        let cap_key = key(panel.cap[..].try_into().unwrap());
        let grid = self
            .faces
            .iter()
            .position(|q| key(q.vertices) == cap_key)
            .and_then(|i| self.plan.face_chart(i))
            .unwrap_or(&[]);
        let n = self.plan.chart_resolution();
        let frame = panel.frame.or_else(|| {
            if grid.is_empty() {
                None
            } else {
                Frame::from_guide(&self.rest_guide, grid, n)
            }
        });
        if let Some(frame) = frame {
            let pinned: HashSet<_> = grid.iter().copied().collect();
            let width = frame.radius * (1. + 0.5 * panel.border_weight);
            for (i, &[influence, support, _]) in smooth.iter().enumerate() {
                if influence == 0. && support == 0. {
                    continue;
                }
                let radial = 1.
                    - ((frame.distance(self.rest_guide[i]) - frame.radius) / width).clamp(0., 1.);
                let target = if pinned.contains(&(i as u32)) {
                    1.
                } else {
                    smoother(radial) * smoother((2. * support).min(1.))
                };
                let gain = target - influence;
                if gain.abs() > 1e-12 {
                    points[i] = add(points[i], delta, gain);
                }
            }
        }
        Ok(())
    }
    pub(super) fn evaluate(
        &self,
        positions: &[D],
        creases: &[EdgeCrease],
    ) -> Result<EvaluatedBoundary, ProjectError> {
        let points = self.points(positions, creases)?;
        let mut boundary =
            self.boundary_in_frame(&points, crate::SurfaceFrame::for_positions(positions))?;
        if self.freeform {
            self.orient_shells(positions, &points, &mut boundary);
        }
        Ok(boundary)
    }
    pub(super) fn points(
        &self,
        positions: &[D],
        creases: &[EdgeCrease],
    ) -> Result<Vec<D>, ProjectError> {
        let controls = if self.control_offsets.is_empty() {
            positions.to_vec()
        } else {
            positions
                .iter()
                .zip(&self.control_offsets)
                .map(|(&p, &d)| add(p, d, 1.))
                .collect()
        };
        let mut points = self.plan.evaluate(&controls, creases)?;
        if self.has_detail {
            self.add_residuals(&mut points);
        }
        if self.rest_vertices.is_empty() {
            self.unfold_or(
                &mut points,
                &self.all_faces(),
                None,
                Some(positions),
                self.freeform,
            )?;
        } else {
            let canon = |c: &[EdgeCrease]| {
                c.iter()
                    .filter(|e| e.weight > 0.)
                    .map(|e| {
                        let mut ids = e.vertices;
                        ids.sort_unstable();
                        (ids, e.weight.to_bits())
                    })
                    .collect::<BTreeMap<_, _>>()
            };
            let same_creases = canon(creases) == canon(&self.rest_creases);
            if !same_creases {
                self.correct_creases(&mut points, creases)?;
            }
            let motion: Vec<_> = controls
                .iter()
                .zip(&self.rest_vertices)
                .map(|(&p, &r)| sub(p, r))
                .collect();
            for (i, p) in self.panels.iter().enumerate() {
                if p.faces.is_some() {
                    region::apply(self, i, creases, &self.rest_guide, &motion, &mut points)?;
                } else {
                    self.single_panel(p, positions, creases, &mut points)?;
                }
            }
            if !same_creases || motion.iter().flatten().any(|v| v.abs() >= 1e-12) {
                self.limit_motion(&mut points, positions)?;
            }
        }
        Ok(points)
    }
    pub(super) fn boundary_in_frame(
        &self,
        points: &[D],
        frame: crate::SurfaceFrame,
    ) -> Result<EvaluatedBoundary, ProjectError> {
        let mut triangles = Vec::with_capacity(2 * self.plan.quads().len());
        for q in self.plan.quads() {
            let [a, b, c, d] = q.vertices.map(|id| frame.to_local(points[id as usize]));
            for points in [[a, b, c], [a, c, d]] {
                if !points.iter().flatten().all(|v| v.is_finite()) {
                    return Err(ProjectError::Invalid("evaluated positions"));
                }
                triangles.push(SurfaceTriangle {
                    cell: q.cell,
                    points,
                });
            }
        }
        Ok(EvaluatedBoundary {
            junctions: Vec::new(),
            frame,
            triangles,
            tangents: self.tangents.clone(),
        })
    }
}
