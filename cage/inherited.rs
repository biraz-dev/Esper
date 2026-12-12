//! Tangent-plane transfer for a retessellated boundary. Bind once to the
//! displayed skin. During edits its two direction cosines are carried in
//! each corner's moving, crease-aware triangle frame.
use crate::{add, cross, dot, norm, GuideTriangle, V};
use std::collections::HashMap;

fn cosine(word: i32) -> f32 {
    ((word & 2047) - (word & 2048)) as f32 / 2047.
}

fn encode(normal: V, edge: V, target: V) -> f32 {
    if dot(normal, target) <= 0. {
        return 0.;
    }
    let b = norm(cross(normal, edge));
    let t = cross(b, normal);
    let quant = |v: f32| (2047. * v.clamp(-1., 1.)).round() as i32 & 4095;
    (quant(dot(t, target)) | (quant(dot(b, target)) << 12)) as f32
}

pub(crate) fn decoded(normal: V, edge: V, code: f32) -> V {
    if code == 0. {
        return normal;
    }
    let x = cosine(code as i32);
    let y = cosine(code as i32 >> 12);
    let z = (1. - x * x - y * y).max(0.).sqrt();
    let b = norm(cross(normal, edge));
    let t = cross(b, normal);
    norm(std::array::from_fn(|i| x * t[i] + y * b[i] + z * normal[i]))
}

pub(crate) fn transport(guides: &mut [GuideTriangle], rows: &[[f32; 10]], codes: &[[f32; 3]]) {
    for ((guide, row), corners) in guides.iter_mut().zip(rows).zip(codes) {
        let edge = add(row[4..7].try_into().unwrap(), guide.origin, -1.);
        for (normal, &code) in guide.normals.iter_mut().zip(corners) {
            if code == 0. {
                continue;
            }
            *normal = decoded(*normal, edge, code);
        }
    }
}

struct Triangle {
    points: [V; 3],
    uv: [V; 2],
    normal: V,
    edge: [V; 3],
    inverse_length: V,
}
impl Triangle {
    fn new(row: &[f32; 10], guide: &GuideTriangle) -> Self {
        let points: [V; 3] = std::array::from_fn(|j| row[1 + 3 * j..4 + 3 * j].try_into().unwrap());
        let edge: [V; 3] = std::array::from_fn(|j| add(points[(j + 1) % 3], points[j], -1.));
        Self {
            points,
            uv: [guide.du, guide.dv],
            normal: norm(cross(edge[0], edge[1])),
            edge,
            inverse_length: edge.map(|v| dot(v, v).max(1e-30).recip()),
        }
    }
    fn closest(&self, point: V) -> (f32, V) {
        let d = add(point, self.points[0], -1.);
        let u = dot(d, self.uv[0]);
        let v = dot(d, self.uv[1]);
        if u >= 0. && v >= 0. && u + v <= 1. {
            return (dot(d, self.normal).powi(2), [1. - u - v, u, v]);
        }
        let mut best = (f32::INFINITY, [0.; 3]);
        for i in 0..3 {
            let d = add(point, self.points[i], -1.);
            let t = (dot(d, self.edge[i]) * self.inverse_length[i]).clamp(0., 1.);
            let off = add(d, self.edge[i], -t);
            let distance = dot(off, off);
            if distance < best.0 {
                let mut weights = [0.; 3];
                weights[i] = 1. - t;
                weights[(i + 1) % 3] = t;
                best = (distance, weights);
            }
        }
        best
    }
}
struct Node {
    bounds: [V; 2],
    range: std::ops::Range<usize>,
    children: Option<[usize; 2]>,
}
struct Source {
    triangles: Vec<Triangle>,
    guides: Vec<GuideTriangle>,
    material: crate::guide_fans::material::Patches,
    indices: Vec<usize>,
    nodes: Vec<Node>,
}
impl Source {
    #[cfg(any(test, feature = "project"))]
    fn new(rows: &[[f32; 10]], codes: &[[f32; 3]]) -> Self {
        Self::build(rows, codes, false).unwrap()
    }
    fn build(rows: &[[f32; 10]], codes: &[[f32; 3]], require_patches: bool) -> Option<Self> {
        let (mut guides, material) =
            crate::guide_fans::GuideFans::fresh_material(rows, codes.as_flattened());
        if require_patches && material.is_empty() {
            return None;
        }
        transport(&mut guides, rows, codes);
        let mut s = Self {
            triangles: rows
                .iter()
                .zip(&guides)
                .map(|(row, g)| Triangle::new(row, g))
                .collect(),
            guides,
            material,
            indices: (0..rows.len()).collect(),
            nodes: Vec::new(),
        };
        s.branch(0, s.indices.len());
        Some(s)
    }
    fn branch(&mut self, lo: usize, hi: usize) -> usize {
        let mut bounds = [[f32::INFINITY; 3], [f32::NEG_INFINITY; 3]];
        for &i in &self.indices[lo..hi] {
            for p in self.triangles[i].points {
                for (k, &x) in p.iter().enumerate() {
                    bounds[0][k] = bounds[0][k].min(x);
                    bounds[1][k] = bounds[1][k].max(x);
                }
            }
        }
        let index = self.nodes.len();
        self.nodes.push(Node {
            bounds,
            range: lo..hi,
            children: None,
        });
        if hi - lo > 8 {
            let k = (0..3)
                .max_by(|&a, &b| {
                    (bounds[1][a] - bounds[0][a]).total_cmp(&(bounds[1][b] - bounds[0][b]))
                })
                .unwrap();
            let triangles = &self.triangles;
            let center = |i: usize| triangles[i].points.iter().map(|p| p[k]).sum::<f32>();
            let mid = (lo + hi) / 2;
            self.indices[lo..hi]
                .select_nth_unstable_by(mid - lo, |&a, &b| center(a).total_cmp(&center(b)));
            let children = [self.branch(lo, mid), self.branch(mid, hi)];
            self.nodes[index].children = Some(children);
        }
        index
    }
    fn bound(&self, point: V, node: usize) -> f32 {
        let [lo, hi] = self.nodes[node].bounds;
        let d = std::array::from_fn(|k| (lo[k] - point[k]).max(point[k] - hi[k]).max(0.));
        dot(d, d)
    }
    fn nearest(&self, point: V, normal: V) -> V {
        self.nearest_planes(point, normal).1
    }
    fn nearest_planes(&self, point: V, normal: V) -> (V, V) {
        let mut hit = (f32::INFINITY, -2., normal, usize::MAX);
        self.visit(0, point, normal, &mut hit);
        let base = hit.2;
        let corrected = self
            .guides
            .get(hit.3)
            .map_or(base, |g| self.material.correct(g, hit.3, point, base).0);
        (base, corrected)
    }
    // Only refresh a saved binding if every word is exactly what the older
    // sampler would have generated from this same frozen source and pose.
    fn restore(&self, rows: &[[f32; 10]], saved: &[[f32; 3]]) -> Option<Vec<[f32; 3]>> {
        if saved.is_empty() {
            return Some(bind(self, rows));
        }
        if self.material.is_empty() || saved.len() != rows.len() {
            return None;
        }
        let current = try_bind(
            rows,
            |_| true,
            |p, n| self.nearest_planes(p, n),
            |row, corner, n, edge, (old, new)| {
                (saved[row][corner] == encode(n, edge, old)).then(|| encode(n, edge, new))
            },
        )?;
        (saved != current).then_some(current)
    }
    fn visit(&self, node: usize, point: V, normal: V, best: &mut (f32, f32, V, usize)) {
        let node = &self.nodes[node];
        if let Some([a, b]) = node.children {
            let (da, db) = (self.bound(point, a), self.bound(point, b));
            for (d, i) in if da < db {
                [(da, a), (db, b)]
            } else {
                [(db, b), (da, a)]
            } {
                if d <= best.0 + 1e-15 {
                    self.visit(i, point, normal, best);
                }
            }
            return;
        }
        for &i in &self.indices[node.range.clone()] {
            let tri = &self.triangles[i];
            let (distance, weights) = tri.closest(point);
            let alignment = dot(normal, tri.normal);
            if distance > best.0 + 1e-15 || (distance >= best.0 - 1e-15 && alignment <= best.1) {
                continue;
            }
            let normals = self.guides[i].normals;
            let target = norm(std::array::from_fn(|a| dot(weights, normals.map(|n| n[a]))));
            *best = (distance, alignment, target, i);
        }
    }
}
fn bind(source: &Source, rows: &[[f32; 10]]) -> Vec<[f32; 3]> {
    bind_with(rows, |_| true, |p, n| source.nearest(p, n))
}
fn bind_with(
    rows: &[[f32; 10]],
    requested: impl Fn(usize) -> bool,
    nearest: impl FnMut(V, V) -> V,
) -> Vec<[f32; 3]> {
    try_bind(rows, requested, nearest, |_, _, normal, edge, target| {
        Some(encode(normal, edge, target))
    })
    .unwrap()
}
fn try_bind<T: Copy>(
    rows: &[[f32; 10]],
    requested: impl Fn(usize) -> bool,
    mut nearest: impl FnMut(V, V) -> T,
    mut encode_corner: impl FnMut(usize, usize, V, V, T) -> Option<f32>,
) -> Option<Vec<[f32; 3]>> {
    let guides = GuideTriangle::from_samples(rows.as_flattened());
    let mut cache = HashMap::new();
    let mut words = Vec::with_capacity(rows.len());
    for (i, (row, guide)) in rows.iter().zip(guides).enumerate() {
        let requested = requested(i);
        let edge = add(row[4..7].try_into().unwrap(), guide.origin, -1.);
        let mut corners = [0.; 3];
        for (j, word) in corners.iter_mut().enumerate() {
            let normal = guide.normals[j];
            let point: V = row[1 + 3 * j..4 + 3 * j].try_into().unwrap();
            let key = point.map(|x| if x == 0. { 0 } else { x.to_bits() });
            // Every triangle participates in this fan, even when its tangent
            // word will be copied or discarded. Query only requested corners.
            let previous = cache.entry(key).or_insert((point, normal, None));
            if dot(previous.1, normal) < 0.999999 {
                *previous = (point, normal, None);
            }
            if requested {
                let target = previous
                    .2
                    .get_or_insert_with(|| nearest(previous.0, previous.1));
                *word = encode_corner(i, j, normal, edge, *target)?;
            }
        }
        words.push(corners);
    }
    Some(words)
}

// A signed cut carries the same authored normals through many nearby
// depths. A match must have the identical point and target normal, even
// where two sides of a crease occupy the same position. Keeping just the
// previous frame bounds the number of retained queries.
#[cfg(feature = "project")]
pub(crate) struct TangentTransfer {
    source: Source,
    previous: std::sync::Mutex<HashMap<[u32; 6], V>>,
}
#[cfg(feature = "project")]
impl TangentTransfer {
    pub(crate) fn new(rows: &[[f32; 10]], codes: &[[f32; 3]]) -> Self {
        Self {
            source: Source::new(rows, codes),
            previous: Default::default(),
        }
    }
    pub(crate) fn bind(
        &self,
        rows: &[[f32; 10]],
        requested: impl Fn(usize) -> bool,
    ) -> Vec<[f32; 3]> {
        let mut last = self.previous.lock().unwrap();
        let mut current = HashMap::with_capacity(last.len());
        let result = bind_with(rows, requested, |point, normal| {
            let [a, b, c] = point.map(f32::to_bits);
            let [x, y, z] = normal.map(f32::to_bits);
            let key = [a, b, c, x, y, z];
            let target = last
                .get(&key)
                .copied()
                .unwrap_or_else(|| self.source.nearest(point, normal));
            current.insert(key, target);
            target
        });
        *last = current;
        result
    }
}

#[cfg(feature = "project")]
pub(crate) fn bind_rows(
    source: &[[f32; 10]],
    codes: &[[f32; 3]],
    target: &[[f32; 10]],
) -> Vec<[f32; 3]> {
    bind(&Source::new(source, codes), target)
}

#[cfg(feature = "project")]
pub(crate) fn restore_rows(
    source: &[[f32; 10]],
    codes: &[[f32; 3]],
    target: &[[f32; 10]],
    saved: &[[f32; 3]],
) -> Option<Vec<[f32; 3]>> {
    Source::build(source, codes, !saved.is_empty())?.restore(target, saved)
}

thread_local! {
    static SOURCE:std::cell::RefCell<Option<Source>>=const { std::cell::RefCell::new(None) };
}
/// The host retains one source across successive slider proposals. The source
/// always contains triangle rows followed by optional established tangent codes.
#[no_mangle]
pub extern "C" fn inherited_source(count: usize) -> bool {
    cache_source(count, false)
}
/// Prepare a legacy comparison only when the source has a corrected material.
#[no_mangle]
pub extern "C" fn inherited_restore_source(count: usize) -> bool {
    cache_source(count, true)
}
fn cache_source(count: usize, require_patches: bool) -> bool {
    crate::INPUT.with_borrow(|data| {
        if count == 0 || ![10 * count, 13 * count].contains(&data.len()) {
            return false;
        }
        let (rows, codes) = data.split_at(10 * count);
        let Some(source) = Source::build(rows.as_chunks().0, codes.as_chunks().0, require_patches)
        else {
            return false;
        };
        SOURCE.with_borrow_mut(|s| *s = Some(source));
        true
    })
}
#[no_mangle]
pub extern "C" fn inherited_bind() -> *const f32 {
    SOURCE.with_borrow(|s| {
        crate::INPUT.with_borrow_mut(|data| {
            let (rows, extra) = data.as_chunks::<10>();
            let Some(source) = s else {
                return std::ptr::null();
            };
            if rows.is_empty() || !extra.is_empty() {
                return std::ptr::null();
            }
            let result = bind(source, rows);
            data[..result.len() * 3].copy_from_slice(result.as_flattened());
            data.as_ptr()
        })
    })
}

/// Compare the saved tangent words after the target rows to a legacy binding.
#[no_mangle]
pub extern "C" fn inherited_restore(count: usize) -> *const f32 {
    SOURCE.with_borrow_mut(|cached| {
        // A file-open comparison is a single query. Release its source tree
        // after this call, including when a custom word stops the comparison.
        let source = cached.take();
        crate::INPUT.with_borrow_mut(|data| {
            if count == 0 || count.checked_mul(13) != Some(data.len()) {
                return std::ptr::null();
            }
            let (rows, saved) = data.split_at(10 * count);
            let Some(words) = source
                .as_ref()
                .and_then(|s| s.restore(rows.as_chunks().0, saved.as_chunks().0))
            else {
                return std::ptr::null();
            };
            data[..3 * count].copy_from_slice(words.as_flattened());
            data.as_ptr()
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{CageQuad, CageSurface, SubdivisionPlan, SurfaceTriangle, HEX_FACES};

    #[cfg(feature = "project")]
    #[test]
    fn selected_tangent_rows_match_a_full_transfer_at_shared_corners() {
        let source = [
            [0., 0., 0., 0., 1., 0., 0.18, 0., 1., -0.23],
            [1., 1., 0., 0.18, 1., 1., -0.12, 0., 1., -0.23],
        ];
        let sampler = TangentTransfer::new(&source, &[]);
        for z in [0.02, 0.024, 0.02] {
            let target = [
                [0., 0., 0., 0., 1., 0., 0., 0., 1., 0.],
                [1., 1., 0., 0., 1., 1., z, 0., 1., 0.],
            ];
            let full = bind_rows(&source, &[], &target);
            for i in [1, 0] {
                let result = sampler.bind(&target, |row| row == i);
                assert_eq!(result[i], full[i]);
                assert_eq!(result[1 - i], [0.; 3]);
            }
        }
    }

    #[test]
    fn inherited_tangent_rotates_with_the_edited_triangle() {
        let source_row = [0., 0., 0., 0., 1., 0., 0.18, 0., 1., -0.23];
        let flat = [0., 0., 0., 0., 1., 0., 0., 0., 1., 0.];
        let source = Source::new(&[source_row], &[]);
        let codes = bind(&source, &[flat]);
        let rotation = |p: V| [-p[2], p[1], p[0]];
        let mut rotated = flat;
        for (dst, p) in rotated[1..]
            .as_chunks_mut::<3>()
            .0
            .iter_mut()
            .zip(flat[1..].as_chunks::<3>().0)
        {
            *dst = rotation(*p);
        }
        let mut guides = GuideTriangle::from_samples(&rotated);
        transport(&mut guides, &[rotated], &codes);
        let intended = rotation(source.guides[0].normals[0]);
        for n in guides[0].normals {
            assert!(dot(n, intended) > 0.999999);
        }
    }

    #[test]
    fn native_export_preserves_distance_and_transports_obj_normals() {
        let controls: Vec<_> = (0..8)
            .map(|i| std::array::from_fn(|k| if i & (1 << k) == 0 { -0.72 } else { 0.72 }))
            .collect();
        let quads = HEX_FACES.map(|face| CageQuad {
            cell: 0,
            vertices: face.map(|i| i as u32),
        });
        let plan = SubdivisionPlan::new(8, &quads).unwrap();
        let vertices = plan.evaluate(&controls, &[]).unwrap();
        let triangles: Vec<_> = plan
            .quads()
            .iter()
            .flat_map(|q| {
                [[0, 1, 2], [0, 2, 3]].map(|ids| SurfaceTriangle {
                    points: ids.map(|j| vertices[q.vertices[j] as usize].map(|x| x as f32)),
                    cell: 0,
                })
            })
            .collect();
        let plain = CageSurface::from_boundary_auto(&triangles, 0.24).unwrap();
        let codes = vec![[96_u32; 3]; triangles.len()];
        let edited = CageSurface::from_boundary_with_tangents(&triangles, &codes, 0.24).unwrap();
        let nrrd = |s: &CageSurface| {
            let mut bytes = Vec::new();
            s.grid().write_nrrd(&mut bytes).unwrap();
            bytes
        };
        assert_eq!(nrrd(&plain), nrrd(&edited));
        let a = plain.to_obj();
        let b = edited.to_obj();
        assert!(a
            .lines()
            .filter(|s| !s.starts_with("vn "))
            .eq(b.lines().filter(|s| !s.starts_with("vn "))));
        assert!(a
            .lines()
            .zip(b.lines())
            .any(|(a, b)| a.starts_with("vn ") && a != b));
    }
}
