//! Limit-surface shading around smooth extraordinary vertices of a subdivided
//! quad cage. Distances, scalar crease reconstruction and ray hits continue
//! to use the original triangles.
use super::{position, GuideFans, Row};
use crate::{add, dot, norm, GuideTriangle, V};
#[path = "subd_material_masks.rs"]
mod masks;
#[path = "subd_material_plan.rs"]
mod topology;

type Id = usize;
const INVALID: Id = usize::MAX;
#[derive(Clone, Copy, Default, PartialEq)]
struct LimitPoint {
    p: V,
    n: V,
}
fn mean(points: [V; 4]) -> V {
    std::array::from_fn(|i| (points[0][i] + points[1][i] + points[2][i] + points[3][i]) * 0.25)
}
fn smooth(x: f32) -> f32 {
    let t = x.clamp(0., 1.);
    t * t * (3. - 2. * t)
}

enum RefinementPoint {
    Sample(Id),
    Mean([Id; 4]),
    Smooth {
        p: Id,
        neighbors: std::ops::Range<usize>,
        scale: f32,
    },
}
enum LimitSample {
    Regular {
        p: Id,
        e: [Id; 4],
        d: [Id; 4],
    },
    Extraordinary {
        p: Id,
        basis: Box<[(Id, Id, [f32; 4])]>,
        scale: f32,
    },
}
enum ParentVertex {
    Solve {
        p: Id,
        terms: std::ops::Range<usize>,
        scale: f64,
    },
    Borrow {
        other: Id,
        mid: Id,
        centers: [Id; 2],
    },
}
struct SmoothMask {
    old: [Id; 4],
    mid: [Id; 4],
    center: Id,
    neighbor: [Id; 4],
}
struct PatchVertex {
    parents: std::ops::Range<usize>,
    fan: Id,
}
struct PatchLayout {
    face: Id,
    parent: Id,
    samples: [Id; 9],
    weights: [Id; 4],
}
#[derive(Default)]
pub(super) struct Plan {
    smooth_neighbors: Vec<[Id; 2]>,
    previous_terms: Vec<[Id; 2]>,
    vertex_parents: Vec<Id>,
    positions: Vec<RefinementPoint>,
    limits: Vec<LimitSample>,
    old: Vec<ParentVertex>,
    certificates: Vec<SmoothMask>,
    vertices: Vec<PatchVertex>,
    neighborhoods: Vec<Vec<(Id, f32)>>,
    patches: Vec<PatchLayout>,
}

#[derive(Clone, Copy, Default)]
struct InheritedPlane {
    normal: V,
    confidence: f32,
    authored: bool,
}

impl Plan {
    // A retessellated chart can disagree with the ordinary subdivision masks.
    // A consistent transported tangent at the same welded vertex identifies
    // the shared smooth plane, including at an artificially split triangle fan.
    fn inherited_planes(
        &self,
        fans: &GuideFans,
        rows: &[Row],
        tangents: &[f32],
    ) -> (Vec<InheritedPlane>, Vec<V>) {
        if tangents.is_empty() {
            return (Vec::new(), Vec::new());
        }
        let mut planes = Vec::with_capacity(self.vertices.len());
        let mut inherited_sharp = Vec::new();
        for v in &self.vertices {
            let corners = &fans.corners[v.fan];
            let authored = corners.iter().any(|&c| tangents[c] != 0.);
            let mut first = None;
            let mut sum = [0.; 3];
            let mut agree = 1f32;
            for &c in corners {
                if fans.guides[c / 3].folded {
                    agree = 0.;
                    break;
                }
                let row = &rows[c / 3];
                let edge = add(position(row, 1), position(row, 0), -1.);
                let n =
                    crate::inherited::decoded(fans.guides[c / 3].normals[c % 3], edge, tangents[c]);
                let base = *first.get_or_insert(n);
                agree = agree.min(dot(base, n));
                sum = add(sum, n, 1.);
            }
            let confidence = 1. - smooth((1. - agree - 0.000007) / 0.00015);
            planes.push(InheritedPlane {
                normal: norm(sum),
                confidence,
                authored,
            });
            if authored && confidence > 0. {
                for &c in corners {
                    if fans.guides[c / 3].sharp[c % 3] > 0. {
                        if inherited_sharp.is_empty() {
                            inherited_sharp.extend(fans.guides.iter().map(|guide| guide.sharp));
                        }
                        inherited_sharp[c / 3][c % 3] *= 1. - confidence;
                    }
                }
            }
        }
        (planes, inherited_sharp)
    }

    fn evaluate(&self, fans: &GuideFans, rows: &[Row], tangents: &[f32]) -> Patches {
        if self.patches.is_empty() {
            return Patches::default();
        }
        let mut points = Vec::with_capacity(self.positions.len());
        for op in &self.positions {
            points.push(op.point(rows, &points, &self.smooth_neighbors));
        }
        let mut old = Vec::with_capacity(self.old.len());
        for op in &self.old {
            old.push(op.eval(&points, &old, &self.previous_terms));
        }
        let certified: Vec<_> = self
            .certificates
            .iter()
            .map(|c| c.confidence(&points, &old))
            .collect();
        let mut weights = vec![0f32; self.vertices.len()];
        let (planes, inherited_sharp) = self.inherited_planes(fans, rows, tangents);
        for neighborhood in &self.neighborhoods {
            let bind = planes.get(neighborhood[0].0).map_or(0., |p| {
                if p.authored {
                    p.confidence
                } else {
                    0.
                }
            });
            let seed = &self.vertices[neighborhood[0].0];
            let confidence = self.vertex_parents[seed.parents.clone()]
                .iter()
                .map(|&p| certified[p])
                .fold(1., f32::min)
                .max(bind);
            if confidence == 0. {
                continue;
            }
            let corners = &fans.corners[seed.fan];
            let cos = corners.iter().enumerate().fold(1f32, |v, (i, a)| {
                corners[..i].iter().fold(v, |v, b| {
                    v.min(dot(fans.facets[a / 3].normal, fans.facets[b / 3].normal))
                })
            });
            // Blend in across the angular threshold used by GuideFans::smooth.
            let amount = confidence * smooth((0.985 - cos) / (0.985 - 0.93));
            for &(v, w) in neighborhood {
                weights[v] = weights[v].max(w * amount);
            }
        }
        for (i, (v, w)) in self.vertices.iter().zip(&mut weights).enumerate() {
            let geom = self.vertex_parents[v.parents.clone()]
                .iter()
                .map(|&i| certified.get(i).copied().unwrap_or(0.))
                .fold(1., f32::min);
            let bind = planes.get(i).map_or(0., |plane| plane.confidence);
            *w *= geom.max(bind);
        }
        if weights.iter().all(|&w| w == 0.) {
            return Patches {
                inherited_sharp,
                ..Default::default()
            };
        }
        let limits: Vec<_> = self.limits.iter().map(|op| op.eval(&points)).collect();
        let mut out = Patches {
            inherited_sharp,
            slots: vec![0; rows.len() / 2],
            patches: Vec::with_capacity(self.patches.len()),
        };
        for op in &self.patches {
            let weight = op.weights.map(|i| weights.get(i).copied().unwrap_or(0.));
            if weight == [0.; 4] {
                continue;
            }
            let bound = op
                .weights
                .map(|v| planes.get(v).copied().unwrap_or_default());
            let any = bound.iter().any(|p| p.authored);
            let bind_conf = if any {
                bound.iter().map(|p| p.confidence).fold(1., f32::min)
            } else {
                0.
            };
            if certified[op.parent].max(bind_conf) == 0. {
                continue;
            }
            let sample = op.samples.map(|i| limits[i]);
            let origin = sample[0].p;
            let mut normals = sample.map(|s| s.n);
            if any {
                // Preserve the saved tangent at each of the four corners while
                // retaining the curvature of the limit patch between them.
                let delta: [V; 4] = std::array::from_fn(|j| {
                    let g = normals[[0, 2, 8, 6][j]];
                    let InheritedPlane {
                        normal: n,
                        confidence: c,
                        ..
                    } = bound[j];
                    add(
                        [0.; 3],
                        add(n, g, -1.),
                        c * smooth((dot(g, n) - 0.5) / 0.25),
                    )
                });
                for (i, n) in normals.iter_mut().enumerate() {
                    let u = (i % 3) as f32 * 0.5;
                    let v = (i / 3) as f32 * 0.5;
                    let low = add(delta[0], add(delta[1], delta[0], -1.), u);
                    let high = add(delta[3], add(delta[2], delta[3], -1.), u);
                    *n = norm(add(*n, add(low, add(high, low, -1.), v), 1.));
                }
            }
            out.patches.push(Patch {
                origin,
                p: polynomial(sample.map(|s| add(s.p, origin, -1.))),
                n: polynomial(normals),
                weight,
            });
            out.slots[op.face] = out.patches.len() as u32;
        }
        out
    }
}
fn polynomial(points: [V; 9]) -> [V; 9] {
    let basis = |a: V, b: V, c: V| {
        [
            a,
            std::array::from_fn(|k| 4. * b[k] - 3. * a[k] - c[k]),
            std::array::from_fn(|k| 2. * (a[k] - 2. * b[k] + c[k])),
        ]
    };
    let rows: [[_; 3]; 3] =
        std::array::from_fn(|j| basis(points[3 * j], points[3 * j + 1], points[3 * j + 2]));
    let cols: [[_; 3]; 3] = std::array::from_fn(|k| basis(rows[0][k], rows[1][k], rows[2][k]));
    std::array::from_fn(|i| cols[i % 3][i / 3])
}

#[derive(PartialEq)]
struct Patch {
    origin: V,
    p: [V; 9],
    n: [V; 9],
    weight: [f32; 4],
}
fn row(p: &[V], u: f32) -> V {
    add(p[0], add(p[1], p[2], u), u)
}
impl Patch {
    fn correct(&self, g: &GuideTriangle, id: usize, w: V, base: V) -> (V, f32) {
        let d = add(w, g.origin, -1.);
        let x = dot(d, g.du);
        let y = dot(d, g.dv);
        let (u, v) = if id.is_multiple_of(2) {
            (x + y, y)
        } else {
            (x, x + y)
        };
        let mut u = u.clamp(0., 1.);
        let mut v = v.clamp(0., 1.);
        let [a, b, c, d] = self.weight;
        let low = a + (b - a) * u;
        let high = d + (c - d) * u;
        let weight = low + (high - low) * v;
        if weight <= 0. {
            return (base, 0.);
        }
        let pt = add(w, self.origin, -1.);
        // Project in the local chart so material normals vary across a voxel
        // even when the closest original triangle corner stays the same.
        for _ in 0..2 {
            let r: [V; 3] = std::array::from_fn(|k| row(&self.p[3 * k..3 * k + 3], u));
            let ru: [V; 3] =
                std::array::from_fn(|k| add(self.p[3 * k + 1], self.p[3 * k + 2], 2. * u));
            let gap = add(pt, row(&r, v), -1.);
            let du = row(&ru, v);
            let dv = add(r[1], r[2], 2. * v);
            let aa = dot(du, du);
            let ab = dot(du, dv);
            let bb = dot(dv, dv);
            let det = aa * bb - ab * ab;
            if det <= 1e-7 * aa * bb || !det.is_finite() {
                return (base, 0.);
            }
            let e = dot(du, gap);
            let f = dot(dv, gap);
            u = (u + (bb * e - ab * f) / det).clamp(0., 1.);
            v = (v + (aa * f - ab * e) / det).clamp(0., 1.);
        }
        let r: [V; 3] = std::array::from_fn(|k| row(&self.n[3 * k..3 * k + 3], u));
        let target = norm(row(&r, v));
        let weight = weight * smooth((dot(base, target) - 0.5) / 0.25);
        if weight <= 0. {
            return (base, 0.);
        }
        if weight >= 1. {
            (target, 1.)
        } else {
            (norm(add(base, add(target, base, -1.), weight)), weight)
        }
    }
}

#[derive(Default)]
pub(crate) struct Patches {
    slots: Vec<u32>,
    patches: Vec<Patch>,
    inherited_sharp: Vec<V>,
}
impl Patches {
    pub(super) fn build(fans: &GuideFans, rows: &[Row], tangents: &[f32]) -> Self {
        if fans.extraordinary.is_empty() {
            return Self::default();
        }
        let plan = fans
            .material_plan
            .get_or_init(|| topology::compile(fans, rows));
        plan.evaluate(fans, rows, tangents)
    }
    pub(crate) fn is_empty(&self) -> bool {
        self.patches.is_empty() && self.inherited_sharp.is_empty()
    }
    pub(crate) fn sharp(&self, row: usize, original: V) -> V {
        self.inherited_sharp.get(row).copied().unwrap_or(original)
    }
    fn get(&self, face: usize) -> Option<&Patch> {
        let &slot = self.slots.get(face)?;
        slot.checked_sub(1).map(|i| &self.patches[i as usize])
    }
    pub(crate) fn correct(&self, g: &GuideTriangle, id: usize, p: V, base: V) -> (V, f32) {
        if g.folded {
            return (base, 0.);
        }
        self.get(id / 2)
            .map_or((base, 0.), |q| q.correct(g, id, p, base))
    }
    pub(crate) fn changed(&self, old: &Self, flags: &mut [bool]) {
        if !(self.inherited_sharp.is_empty() && old.inherited_sharp.is_empty()) {
            for (i, dirty) in flags[1..].iter_mut().enumerate() {
                *dirty |= self.inherited_sharp.get(i) != old.inherited_sharp.get(i);
            }
        }
        if self.slots.is_empty() && old.slots.is_empty() {
            return;
        }
        for (face, rows) in flags[1..].as_chunks_mut::<2>().0.iter_mut().enumerate() {
            if !rows.iter().all(|v| *v) && self.get(face) != old.get(face) {
                rows.fill(true);
            }
        }
    }
}

#[cfg(all(test, feature = "project"))]
#[path = "subd_material_tests.rs"]
mod tests;
