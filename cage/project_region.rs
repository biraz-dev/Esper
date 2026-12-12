//! Deformation of connected inset faces in a saved project. Source distances
//! and area integration use the same inherited skin as the interactive editor.
use super::{add, dot, key, mean_ids, smoother, sub, Chart, Panel, ProjectError, D};
use crate::{region_shoulder, EdgeCrease};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, OnceLock};

type Edge = [u32; 2];

fn edge_key(a: u32, b: u32) -> Edge {
    [a.min(b), a.max(b)]
}

struct Edges {
    faces: Vec<[Edge; 4]>,
    owners: HashMap<Edge, Vec<usize>>,
    sharp: HashMap<Edge, f64>,
}

impl Edges {
    fn new(chart: &Chart, creases: &[EdgeCrease]) -> Self {
        let mut owners: HashMap<Edge, Vec<usize>> = HashMap::new();
        let faces = chart
            .faces
            .iter()
            .enumerate()
            .map(|(f, face)| {
                let q = face.vertices;
                std::array::from_fn(|j| {
                    let edge = edge_key(q[j], q[(j + 1) % 4]);
                    owners.entry(edge).or_default().push(f);
                    edge
                })
            })
            .collect();
        let sharp = creases
            .iter()
            .map(|c| (edge_key(c.vertices[0], c.vertices[1]), c.weight))
            .collect();
        Self {
            faces,
            owners,
            sharp,
        }
    }
    fn crease(&self, edge: Edge) -> f64 {
        self.sharp.get(&edge).copied().unwrap_or(0.)
    }
}

fn edge_sample(grid: &[u32], n: usize, side: usize, j: usize) -> usize {
    let index = match side {
        0 => j,
        1 => n + (n + 1) * j,
        2 => n * (n + 2) - j,
        _ => (n + 1) * (n - j),
    };
    grid[index] as usize
}

struct Boundary {
    faces: Vec<bool>,
    pinned: Vec<bool>,
    collar: Vec<f64>,
    segments: Vec<D>,
    interior_creases: Vec<(usize, usize, f64)>,
    width: f64,
}

impl Boundary {
    fn new<'a>(
        chart: &Chart,
        panels: impl Iterator<Item = &'a Panel>,
        edges: &Edges,
        guide: &[D],
    ) -> Self {
        let mut selected = HashSet::new();
        for panel in panels {
            if let Some(faces) = &panel.faces {
                selected.extend(faces.iter().copied().map(key));
            } else if let Ok(q) = panel.cap.as_slice().try_into() {
                selected.insert(key(q));
            }
        }
        let n = chart.plan.chart_resolution();
        let faces: Vec<_> = chart
            .faces
            .iter()
            .map(|q| selected.contains(&key(q.vertices)))
            .collect();
        let mut pinned = vec![false; guide.len()];
        let mut rim: HashMap<Edge, (usize, usize)> = HashMap::new();
        let mut interior_creases = Vec::new();
        for (f, _) in faces.iter().enumerate().filter(|(_, active)| **active) {
            let grid = chart.plan.face_chart(f).unwrap();
            for &id in grid {
                pinned[id as usize] = true;
            }
            for (j, &edge) in edges.faces[f].iter().enumerate() {
                if let Some((previous, side)) = rim.remove(&edge) {
                    let weight = edges.crease(edge);
                    if weight > 0. {
                        let line = chart.plan.face_chart(previous).unwrap();
                        for k in 0..n {
                            interior_creases.push((
                                edge_sample(line, n, side, k),
                                edge_sample(line, n, side, k + 1),
                                weight,
                            ));
                        }
                    }
                } else {
                    rim.insert(edge, (f, j));
                }
            }
        }
        let mut collar = vec![0.; guide.len()];
        let mut segments = Vec::new();
        let mut width = 0.;
        for (f, _) in faces.iter().enumerate().filter(|(_, active)| !**active) {
            let grid = chart.plan.face_chart(f).unwrap();
            for (j, &edge) in edges.faces[f].iter().enumerate() {
                let Some(&(inside, side)) = rim.get(&edge) else {
                    continue;
                };
                let inner = chart.plan.face_chart(inside).unwrap();
                let other = (j + 2) % 4;
                let weight = edges.crease(edge).max(edges.crease(edges.faces[f][other]));
                for k in 0..n {
                    let a = guide[edge_sample(grid, n, other, k)];
                    let b = guide[edge_sample(grid, n, other, k + 1)];
                    let d = sub(b, a);
                    width += dot(d, d).sqrt();
                    segments.push([
                        edge_sample(inner, n, side, k) as f64,
                        edge_sample(inner, n, side, k + 1) as f64,
                        weight,
                    ]);
                }
                for (i, &id) in grid.iter().enumerate() {
                    let u = (i % (n + 1)) as f64 / n as f64;
                    let v = (i / (n + 1)) as f64 / n as f64;
                    collar[id as usize] = [1. - v, u, v, 1. - u][j];
                }
            }
        }
        width /= rim.len().max(1) as f64;
        Self {
            faces,
            pinned,
            collar,
            segments,
            interior_creases,
            width,
        }
    }
    fn distances(
        &self,
        chart: &Chart,
        guide: &[D],
        width: f64,
    ) -> Result<Vec<[f64; 2]>, ProjectError> {
        let samples: Vec<_> = guide
            .iter()
            .zip(&self.pinned)
            .map(|(&[x, y, z], &p)| [x, y, z, u8::from(p) as f64])
            .collect();
        region_shoulder::weights(chart.plan.quads(), &samples, &self.segments, width)
            .ok_or(ProjectError::Invalid("Invalid inset shoulder"))
    }

    /// A hole, reentrant corner, or nearby independent cap needs support
    /// from the interior of each adjacent face, on both sides of its rim.
    fn cores(&self, chart: &Chart, panel_index: usize, edges: &Edges) -> Option<Vec<f64>> {
        let mut role: Vec<i8> = self.faces.iter().map(|&active| i8::from(active)).collect();
        let mut incidence = vec![0usize; chart.plan.control_vertex_count()];
        let mut rim: HashMap<u32, Vec<u32>> = HashMap::new();
        for (f, face) in chart.faces.iter().enumerate() {
            let q = face.vertices;
            if self.faces[f] {
                for v in q {
                    incidence[v as usize] += 1;
                }
            } else {
                for (j, edge) in edges.faces[f].iter().enumerate() {
                    if edges.owners[edge].iter().any(|&g| self.faces[g]) {
                        role[f] = -1;
                        let (a, b) = (q[j], q[(j + 1) % 4]);
                        rim.entry(a).or_default().push(b);
                        rim.entry(b).or_default().push(a);
                    }
                }
            }
        }
        let &first = rim.keys().next()?;
        if !rim.keys().any(|&v| incidence[v as usize] >= 3) {
            let mut seen = HashSet::from([first]);
            let mut todo = vec![first];
            while let Some(a) = todo.pop() {
                for &v in &rim[&a] {
                    if seen.insert(v) {
                        todo.push(v);
                    }
                }
            }
            if seen.len() == rim.len() {
                if chart.panels.len() == 1 {
                    return None;
                }
                let own: HashSet<_> = chart.panels[panel_index].border.iter().copied().collect();
                let other: HashSet<_> = chart
                    .panels
                    .iter()
                    .enumerate()
                    .filter(|(i, _)| *i != panel_index)
                    .flat_map(|(_, p)| p.border.iter().copied())
                    .collect();
                if !chart.faces.iter().any(|q| {
                    q.vertices.iter().any(|v| own.contains(v))
                        && q.vertices.iter().any(|v| other.contains(v))
                }) {
                    return None;
                }
            }
        }
        let collar: HashSet<_> = chart
            .faces
            .iter()
            .zip(&role)
            .filter(|(_, r)| **r == -1)
            .flat_map(|(q, _)| q.vertices)
            .collect();
        let n = chart.plan.chart_resolution();
        let mut cores = vec![-1.; chart.plan.sample_count()];
        for (f, &value) in role.iter().enumerate() {
            if value < 0 {
                continue;
            }
            let side = edges.faces[f].map(|edge| edges.owners[&edge].iter().any(|&g| role[g] < 0));
            let margin = if value == 1 { 3. / 8. } else { 5. / 8. };
            let mut widths = [0.; 4];
            let mut radii = [0.; 4];
            for j in 0..4 {
                if side[j] {
                    widths[j] = if side[(j + 2) % 4] { 0.25 } else { margin };
                }
                if collar.contains(&chart.faces[f].vertices[j]) {
                    radii[j] = if side[(j + 2) % 4] || side[(j + 1) % 4] {
                        0.25
                    } else {
                        margin
                    };
                }
            }
            for (i, &id) in chart.plan.face_chart(f).unwrap().iter().enumerate() {
                let u = (i % (n + 1)) as f64 / n as f64;
                let v = (i / (n + 1)) as f64 / n as f64;
                let d = [v, 1. - u, 1. - v, u];
                if (0..4).all(|j| d[j] >= widths[j] && d[j].hypot(d[(j + 3) % 4]) >= radii[j]) {
                    cores[id as usize] = f64::from(value);
                }
            }
        }
        Some(cores)
    }

    fn crown(
        &self,
        chart: &Chart,
        panel_index: usize,
        guide: &[D],
        edges: &Edges,
        own: &[[f64; 2]],
    ) -> Result<Option<Vec<f64>>, ProjectError> {
        if chart.panels[panel_index].faces.as_ref().map_or(0, Vec::len) < 2 {
            return Ok(None);
        }
        let sharp = self
            .faces
            .iter()
            .enumerate()
            .filter(|(_, v)| **v)
            .flat_map(|(f, _)| edges.faces[f].iter().map(|&edge| edges.crease(edge)))
            .chain(self.segments.iter().map(|s| s[2]))
            .fold(0., f64::max);
        let cores = self.cores(chart, panel_index, edges);
        let reentrant = cores.is_some();
        if !reentrant && sharp == 1. {
            return Ok(None);
        }
        let mask = cores.unwrap_or_else(|| {
            self.pinned
                .iter()
                .zip(&self.collar)
                .map(|(&p, &w)| if p { 1. } else { smoother(w) })
                .collect()
        });
        let components = surface_components(chart);
        let samples = guide
            .iter()
            .enumerate()
            .map(|(i, &[x, y, z])| {
                [
                    x,
                    y,
                    z,
                    mask[i],
                    own[i][0],
                    u8::from(self.pinned[i]) as f64,
                    components[i] as f64,
                ]
            })
            .collect::<Vec<_>>();
        let mut field = region_shoulder::crown(chart.plan.quads(), &samples, self.width, reentrant)
            .ok_or(ProjectError::Invalid("Invalid inset crown"))?;
        let wide = std::f64::consts::FRAC_PI_6.cos();
        let shallow = (std::f64::consts::PI / 12.).cos();
        let factor = if reentrant {
            1.
        } else {
            smoother(((field[0] - wide) / (shallow - wide)).clamp(0., 1.)) * (1. - smoother(sharp))
        };
        if factor == 0. {
            return Ok(None);
        }
        let threshold = self
            .faces
            .iter()
            .enumerate()
            .filter(|(_, v)| **v)
            .map(|(f, _)| {
                let q = chart.plan.face_chart(f).unwrap();
                field[1 + q[q.len() / 2] as usize]
            })
            .fold(f64::INFINITY, f64::min);
        if threshold <= 1e-8 {
            return Ok(None);
        }
        for (value, &[weight, hard]) in field[1..].iter_mut().zip(own) {
            let t = (*value / threshold).min(1.);
            let u = (4. * t - 3.).max(0.);
            let target = t + 0.25 * u * u * (1. - u);
            let roll = if reentrant {
                1. - smoother(hard)
            } else {
                factor
            };
            *value = weight + roll * (target - weight);
        }
        Ok(Some(field))
    }
}

fn surface_components(chart: &Chart) -> Vec<usize> {
    fn root(parent: &mut [usize], mut i: usize) -> usize {
        while parent[i] != i {
            parent[i] = parent[parent[i]];
            i = parent[i];
        }
        i
    }
    let mut parent = (0..chart.plan.control_vertex_count()).collect::<Vec<_>>();
    for q in &chart.faces {
        let label = root(&mut parent, q.vertices[0] as usize);
        for v in q.vertices {
            let p = root(&mut parent, v as usize);
            parent[p] = label;
        }
    }
    let mut components = vec![0; chart.plan.sample_count()];
    for (f, q) in chart.faces.iter().enumerate() {
        let label = root(&mut parent, q.vertices[0] as usize);
        for &id in chart.plan.face_chart(f).unwrap() {
            components[id as usize] = label;
        }
    }
    components
}

/// Express cap motion relative to its supporting border. A least-squares
/// affine fit removes whole-cage rotation and scale, including planar roots.
fn relative_motion(chart: &Chart, panel: &Panel, motion: &[D]) -> Vec<D> {
    let mean = mean_ids(motion, &panel.border);
    let border = panel
        .border
        .iter()
        .map(|&id| sub(motion[id as usize], mean))
        .collect::<Vec<_>>();
    let mut values = panel
        .cap
        .iter()
        .map(|&id| sub(motion[id as usize], mean))
        .collect::<Vec<_>>();
    if border.iter().all(|v| v.iter().all(|x| x.abs() < 1e-13)) {
        return values;
    }
    let rest = |&v: &u32| {
        sub(
            chart.rest_vertices[v as usize],
            chart.control_offsets[v as usize],
        )
    };
    let roots = panel.border.iter().map(rest).collect::<Vec<_>>();
    let inner = panel.cap.iter().map(rest).collect::<Vec<_>>();
    let center = roots
        .iter()
        .fold([0.; 3], |sum, &p| add(sum, p, 1.))
        .map(|v| v / roots.len() as f64);
    let spread = roots
        .iter()
        .map(|&v| sub(v, center))
        .map(|v| dot(v, v).sqrt())
        .fold(1e-12, f64::max);
    let mut basis: Vec<(Vec<f64>, Vec<f64>)> = Vec::new();
    for axis in 0..3 {
        let mut r = roots
            .iter()
            .map(|v| v[axis] - center[axis])
            .collect::<Vec<_>>();
        let mut c = inner
            .iter()
            .map(|v| v[axis] - center[axis])
            .collect::<Vec<_>>();
        for (rb, cb) in &basis {
            let k = r.iter().zip(rb).map(|(a, b)| a * b).sum::<f64>();
            for (v, b) in r.iter_mut().zip(rb) {
                *v -= k * b;
            }
            for (v, b) in c.iter_mut().zip(cb) {
                *v -= k * b;
            }
        }
        let length = r.iter().map(|x| x * x).sum::<f64>().sqrt();
        if length > 1e-9 * spread {
            for v in r.iter_mut().chain(&mut c) {
                *v /= length;
            }
            basis.push((r, c));
        }
    }
    for (rb, cb) in &basis {
        let gradient = border
            .iter()
            .zip(rb)
            .fold([0.; 3], |sum, (&v, &k)| add(sum, v, k));
        for (v, &k) in values.iter_mut().zip(cb) {
            *v = add(*v, gradient, -k);
        }
    }
    values
}

#[derive(Default)]
pub(super) struct RegionCache(Mutex<HashMap<usize, CachedShape>>);

struct CachedShape {
    creases: Vec<(Edge, u64)>,
    shape: Arc<Shape>,
}

struct SampleWeight {
    rigid: f64,
    ordinary: f64,
    soft: f64,
}

#[derive(Default)]
struct Shape {
    samples: Vec<SampleWeight>,
    width: f64,
    blends: OnceLock<ControlBlends>,
}

struct ControlBlends {
    offsets: Vec<usize>,
    weights: Vec<(usize, f64)>,
}

impl RegionCache {
    // The guide belongs to the immutable chart. Keep one crease state per
    // panel, including when independent previews use different crease values.
    fn get(
        &self,
        chart: &Chart,
        panel_index: usize,
        creases: &[EdgeCrease],
        guide: &[D],
    ) -> Result<Arc<Shape>, ProjectError> {
        let crease_key: Vec<_> = creases
            .iter()
            .map(|e| (edge_key(e.vertices[0], e.vertices[1]), e.weight.to_bits()))
            .collect();
        if let Some(entry) = self.0.lock().unwrap().get(&panel_index) {
            if entry.creases == crease_key {
                return Ok(Arc::clone(&entry.shape));
            }
        }
        let shape = Arc::new(Shape::build(chart, panel_index, creases, guide)?);
        self.0.lock().unwrap().insert(
            panel_index,
            CachedShape {
                creases: crease_key,
                shape: Arc::clone(&shape),
            },
        );
        Ok(shape)
    }
}

impl Shape {
    fn build(
        chart: &Chart,
        panel_index: usize,
        creases: &[EdgeCrease],
        guide: &[D],
    ) -> Result<Self, ProjectError> {
        let panel = &chart.panels[panel_index];
        let edges = Edges::new(chart, creases);
        let boundary = Boundary::new(chart, std::iter::once(panel), &edges, guide);
        if boundary.width <= 0. {
            return Ok(Self::default());
        }
        let own = boundary.distances(chart, guide, boundary.width)?;
        let crown = boundary.crown(chart, panel_index, guide, &edges, &own)?;
        let other = Boundary::new(
            chart,
            chart
                .panels
                .iter()
                .enumerate()
                .filter(|(i, _)| *i != panel_index)
                .map(|(_, p)| p),
            &edges,
            guide,
        );
        let fixed = if other.segments.is_empty() {
            None
        } else {
            Some(other.distances(chart, guide, boundary.width)?)
        };
        let mut basis = vec![[0.; 3]; chart.plan.control_vertex_count()];
        for &id in &panel.cap {
            basis[id as usize][0] = 1.;
        }
        let influence = chart.plan.evaluate(&basis, creases)?;
        let mut samples = Vec::with_capacity(guide.len());
        for (i, &[gain, _, _]) in influence.iter().enumerate() {
            let [weight, mut hard] = own[i];
            let w = crown.as_ref().map_or(weight, |c| c[i + 1]);
            let mut target = w;
            if !boundary.pinned[i] {
                if other.pinned[i] {
                    target = 0.;
                } else {
                    if hard > 0. {
                        target += hard * (gain + (1. - gain) * boundary.collar[i] - target);
                    }
                    if let Some(fixed) = &fixed {
                        let other = fixed[i][0];
                        if other > 0. {
                            target *= (1. - other) / (1. - w * other).max(1e-15);
                        }
                    }
                }
            }
            if target > 0. {
                for &(a, b, strength) in &boundary.interior_creases {
                    let axis = sub(guide[b], guide[a]);
                    let q = sub(guide[i], guide[a]);
                    let squared = dot(axis, axis);
                    let u = (dot(axis, q) / if squared == 0. { 1. } else { squared }).clamp(0., 1.);
                    let offset = add(q, axis, -u);
                    let d = dot(offset, offset).sqrt() / boundary.width;
                    if d < 1. {
                        hard = hard.max(strength * smoother(1. - d));
                    }
                }
            }
            let keep = if gain > 1e-12 {
                hard * target / gain
            } else {
                0.
            };
            samples.push(SampleWeight {
                rigid: target - gain,
                ordinary: keep - 1.,
                soft: target * if gain > 1e-12 { 1. - hard } else { 1. },
            });
        }
        Ok(Self {
            samples,
            width: boundary.width,
            blends: OnceLock::new(),
        })
    }

    fn blends(&self, panel: &Panel, guide: &[D]) -> ControlBlends {
        let mut offsets = Vec::with_capacity(guide.len() + 1);
        let mut weights = Vec::new();
        let mut squared = vec![0.; panel.cap.len()];
        let scale = 0.5 / (self.width * 0.46).powi(2);
        for (i, sample) in self.samples.iter().enumerate() {
            offsets.push(weights.len());
            if sample.soft == 0. {
                continue;
            }
            let mut nearest = f64::INFINITY;
            for (&id, d) in panel.cap.iter().zip(&mut squared) {
                let delta = sub(guide[i], guide[id as usize]);
                *d = dot(delta, delta);
                nearest = nearest.min(*d);
            }
            let mut sum = 0.;
            for d in &mut squared {
                let exponent = (*d - nearest) * scale;
                *d = if exponent > 16. {
                    0.
                } else {
                    (-exponent).exp()
                };
                sum += *d;
            }
            for (j, &w) in squared.iter().enumerate() {
                if w > 0. {
                    weights.push((j, sample.soft * (w / sum)));
                }
            }
        }
        offsets.push(weights.len());
        ControlBlends { offsets, weights }
    }
}

pub(super) fn apply(
    chart: &Chart,
    panel_index: usize,
    creases: &[EdgeCrease],
    guide: &[D],
    motion: &[D],
    vertices: &mut [D],
) -> Result<(), ProjectError> {
    let panel = &chart.panels[panel_index];
    let values = relative_motion(chart, panel, motion);
    if values.iter().all(|v| dot(*v, *v) < 1e-24) {
        return Ok(());
    }
    let shape = chart.region_cache.get(chart, panel_index, creases, guide)?;
    if shape.samples.is_empty() {
        return Ok(());
    }
    let constant = values[0];
    let rigid = values
        .iter()
        .all(|v| v.iter().zip(constant).all(|(x, y)| (x - y).abs() < 1e-13));
    if rigid {
        for (v, w) in vertices.iter_mut().zip(&shape.samples) {
            if w.rigid.abs() > 1e-12 {
                *v = add(*v, constant, w.rigid);
            }
        }
        return Ok(());
    }
    let mut unit = vec![[0.; 3]; chart.plan.control_vertex_count()];
    for (&id, &v) in panel.cap.iter().zip(&values) {
        unit[id as usize] = v;
    }
    let ordinary = chart.plan.evaluate(&unit, creases)?;
    let blends = shape.blends.get_or_init(|| shape.blends(panel, guide));
    for (i, v) in vertices.iter_mut().enumerate() {
        *v = add(*v, ordinary[i], shape.samples[i].ordinary);
        for &(j, w) in &blends.weights[blends.offsets[i]..blends.offsets[i + 1]] {
            *v = add(*v, values[j], w);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use crate::{CageProject, EdgeCrease};

    #[test]
    fn region_cache_tracks_the_crease_state_of_each_preview() {
        let source = include_str!("review/concave-inset-after.esper");
        let project = CageProject::read(source).unwrap();
        let panel = &project.live.panels[0];
        let face = panel.faces.as_ref().unwrap()[0];
        let mut positions = project.positions().to_vec();
        for id in face {
            positions[id as usize][2] += 0.03;
        }
        let mut sharp = project.creases().to_vec();
        let edge = super::edge_key(face[0], face[1]);
        sharp.retain(|e| super::edge_key(e.vertices[0], e.vertices[1]) != edge);
        sharp.push(EdgeCrease {
            vertices: edge,
            weight: 1.,
        });
        let smooth = project.creases();
        let expected = [smooth, &sharp].map(|creases| {
            CageProject::read(source)
                .unwrap()
                .evaluate_live(&positions, creases)
                .unwrap()
                .triangles
        });
        assert!(expected[0]
            .iter()
            .zip(&expected[1])
            .any(|(a, b)| a.points != b.points));
        // One immutable document can serve independent viewers painting
        // different crease weights while the same partial cap stays selected.
        std::thread::scope(|scope| {
            for (creases, triangles) in [(smooth, &expected[0]), (&sharp, &expected[1])] {
                let project = &project;
                let positions = &positions;
                scope.spawn(move || {
                    for _ in 0..3 {
                        let live = project.evaluate_live(positions, creases).unwrap();
                        assert_eq!(live.triangles.len(), triangles.len());
                        assert!(live
                            .triangles
                            .iter()
                            .zip(triangles)
                            .all(|(a, b)| a.points == b.points && a.cell == b.cell));
                    }
                });
            }
        });
    }
}
