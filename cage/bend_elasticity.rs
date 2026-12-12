//! An off-center rotate can sweep the cap past several cells in one gesture.
//! Fit the free material between the moving cap and the stationary controls.
//! A compressible neo-Hookean energy at every hex corner opposes shear and
//! local inversion. Its rest state includes the cage's existing curvature.
use super::{ComponentTransform, Point};
use crate::hexahedron::{cross, dot, sub};
use std::cell::RefCell;
use std::collections::VecDeque;

type Matrix = [Point; 3]; // columns
const STEP: f64 = 20.;
const MAX_KNOT: usize = 36;
const MEMORY: usize = 5;

fn add(a: Point, b: Point, amount: f64) -> Point {
    std::array::from_fn(|i| a[i] + amount * b[i])
}
fn multiply(m: Matrix, v: Point) -> Point {
    std::array::from_fn(|i| m[0][i] * v[0] + m[1][i] * v[1] + m[2][i] * v[2])
}
fn cofactors(m: Matrix) -> Matrix {
    [cross(m[1], m[2]), cross(m[2], m[0]), cross(m[0], m[1])]
}
fn inner(a: &[Point], b: &[Point]) -> f64 {
    a.iter().zip(b).map(|(&x, &y)| dot(x, y)).sum()
}
fn smooth(lo: f64, hi: f64, value: f64) -> f64 {
    let t = ((value - lo) / (hi - lo)).clamp(0., 1.);
    t * t * (3. - 2. * t)
}

struct Corner {
    ids: [usize; 4],
    reciprocal: Matrix,
    stiffness: f64,
}
struct Material {
    corners: Vec<Corner>,
    tether: Vec<f64>,
    inverse_diagonal: Vec<f64>,
}
impl Material {
    fn new(rest: &[Point], cells: &[[u32; 8]], weights: &[f64], axis: Point) -> Option<Self> {
        let mut corners = Vec::new();
        let mut diagonal = vec![0.; rest.len()];
        let mut tether = vec![0.; rest.len()];
        for cell in cells {
            if !cell
                .iter()
                .any(|&id| weights[id as usize] > 0. && weights[id as usize] < 1.)
            {
                continue;
            }
            for k in 0..8 {
                let ids = [k, k ^ 1, k ^ 2, k ^ 4].map(|j| cell[j] as usize);
                let edges = [1, 2, 3].map(|j| sub(rest[ids[j]], rest[ids[0]]));
                let dual = cofactors(edges);
                let det = dot(edges[0], dual[0]);
                if !det.is_finite() || det == 0. {
                    return None;
                }
                let reciprocal = dual.map(|v| v.map(|x| x / det));
                let stiffness = det.abs().cbrt().powi(2) / 8.;
                // Scale the tether and preconditioner by the local material.
                let diagonal_term =
                    stiffness * reciprocal.iter().map(|&v| dot(v, v)).sum::<f64>() / 3.;
                // If the rotation axis follows the material falloff, this
                // corner is twisting. Tether it more closely to its authored
                // angle so that torsion spreads along the limb instead of
                // concentrating at the terminal cell.
                let falloff = multiply(
                    reciprocal,
                    [1, 2, 3].map(|j| weights[ids[j]] - weights[ids[0]]),
                );
                let twist = dot(falloff, axis).powi(2) / (dot(falloff, falloff) + 1e-12);
                for i in ids {
                    diagonal[i] += diagonal_term;
                    tether[i] += diagonal_term * (0.015 + 0.25 * twist);
                }
                corners.push(Corner {
                    ids,
                    reciprocal,
                    stiffness,
                });
            }
        }
        // Approach a hard pin continuously as the radius crosses a control.
        for (k, &w) in tether.iter_mut().zip(weights) {
            *k /= (4. * w * (1. - w)).max(1e-12);
        }
        let inverse_diagonal = diagonal
            .iter()
            .zip(&tether)
            .map(|(d, s)| if *d > 0. { 1. / (d + s) } else { 0. })
            .collect();
        Some(Self {
            corners,
            tether,
            inverse_diagonal,
        })
    }

    fn evaluate(
        &self,
        pose: &[Point],
        authored: &[Point],
        free: &[bool],
        gradient: &mut [Point],
    ) -> f64 {
        const BULK: f64 = 5.;
        const MIN_J: f64 = 0.3;
        let mut energy = 0.;
        gradient.fill([0.; 3]);
        for corner in &self.corners {
            let ids = corner.ids;
            let edges = [1, 2, 3].map(|j| sub(pose[ids[j]], pose[ids[0]]));
            let f = [0, 1, 2].map(|j| multiply(edges, corner.reciprocal.map(|p| p[j])));
            let dual = cofactors(f);
            let j = dot(f[0], dual[0]);
            // A quadratic continuation below MIN_J keeps the stress restoring
            // even when a large cap displacement initially inverts a corner.
            let limit = j.max(MIN_J);
            let log = limit.ln();
            let difference = j - limit;
            let slope = (BULK * log - 1.) / limit;
            let curvature = (1. + BULK * (1. - log)) / (limit * limit);
            let volume_energy =
                -log + 0.5 * BULK * log * log + difference * (slope + 0.5 * curvature * difference);
            let stress = slope + curvature * difference;
            let shear = 0.5 * (f.iter().map(|&v| dot(v, v)).sum::<f64>() - 3.);
            energy += corner.stiffness * (shear + volume_energy);
            let piola = [0, 1, 2].map(|k| add(f[k], dual[k], stress));
            for (k, &arm) in corner.reciprocal.iter().enumerate() {
                let force = multiply(piola, arm);
                gradient[ids[k + 1]] = add(gradient[ids[k + 1]], force, corner.stiffness);
                gradient[ids[0]] = add(gradient[ids[0]], force, -corner.stiffness);
            }
        }
        for i in 0..pose.len() {
            if free[i] {
                let difference = sub(pose[i], authored[i]);
                let k = self.tether[i];
                energy += 0.5 * k * dot(difference, difference);
                gradient[i] = add(gradient[i], difference, k);
            } else {
                gradient[i] = [0.; 3];
            }
        }
        energy
    }

    fn relax(&self, authored: &[Point], previous_offset: &[Point], free: &[bool]) -> Vec<Point> {
        let mut pose: Vec<_> = authored
            .iter()
            .zip(previous_offset)
            .map(|(&p, &d)| add(p, d, 1.))
            .collect();
        let mut gradient = vec![[0.; 3]; pose.len()];
        let mut energy = self.evaluate(&pose, authored, free, &mut gradient);
        let mut trial = pose.clone();
        let mut next_gradient = gradient.clone();
        let mut direction = gradient.clone();
        // Only new angular knots run this bounded L-BFGS solve. Drag events
        // between previously sampled angles interpolate the same fitted path.
        let mut history: VecDeque<(Vec<Point>, Vec<Point>, f64)> = VecDeque::with_capacity(MEMORY);
        for _ in 0..32 {
            direction.copy_from_slice(&gradient);
            let mut coefficients = [0.; MEMORY];
            for (k, (s, y, sy)) in history.iter().enumerate().rev() {
                coefficients[k] = inner(&direction, s) / sy;
                for (d, &v) in direction.iter_mut().zip(y) {
                    *d = add(*d, v, -coefficients[k]);
                }
            }
            for (d, &inv) in direction.iter_mut().zip(&self.inverse_diagonal) {
                *d = d.map(|x| x * inv);
            }
            for (k, (s, y, sy)) in history.iter().enumerate() {
                let gain = coefficients[k] - inner(&direction, y) / sy;
                for (d, &v) in direction.iter_mut().zip(s) {
                    *d = add(*d, v, gain);
                }
            }
            let descent = inner(&gradient, &direction);
            if !descent.is_finite() || descent <= 1e-15 {
                break;
            }
            let mut step = 1.;
            let mut accepted = None;
            for _ in 0..16 {
                for ((out, &p), &d) in trial.iter_mut().zip(&pose).zip(&direction) {
                    *out = add(p, d, -step);
                }
                let next = self.evaluate(&trial, authored, free, &mut next_gradient);
                if next <= energy - 0.0001 * step * descent {
                    accepted = Some(next);
                    break;
                }
                step *= 0.5;
            }
            let Some(next) = accepted else {
                break;
            };
            let s: Vec<_> = direction.iter().map(|d| d.map(|v| -step * v)).collect();
            let y: Vec<_> = next_gradient
                .iter()
                .zip(&gradient)
                .map(|(&a, &b)| sub(a, b))
                .collect();
            let sy = inner(&s, &y);
            if sy > 1e-15 {
                if history.len() == MEMORY {
                    history.pop_front();
                }
                history.push_back((s, y, sy));
            }
            std::mem::swap(&mut pose, &mut trial);
            std::mem::swap(&mut gradient, &mut next_gradient);
            energy = next;
        }
        pose.iter()
            .zip(authored)
            .map(|(&p, &a)| sub(p, a))
            .collect()
    }
}

struct Bend {
    source: Vec<Point>,
    cells: Vec<[u32; 8]>,
    weights: Vec<f64>,
    pivot: Point,
    axis: Point,
    scale: f64,
    lever: f64,
    rest: Vec<Point>,
    local_pivot: Point,
    free: Vec<bool>,
    material: Material,
    offsets: [Vec<Vec<Point>>; 2],
}
impl Bend {
    fn new(
        source: &[Point],
        cells: &[[u32; 8]],
        weights: &[f64],
        pivot: Point,
        axis: Point,
    ) -> Option<Self> {
        let reference = *source.get(weights.iter().position(|&w| w == 1.)?)?;
        if !weights.iter().any(|&w| w > 0. && w < 1.) {
            return None;
        }
        let mut count = 0.;
        let mut arm = [0.; 3];
        for (&p, &w) in source.iter().zip(weights) {
            if w == 1. {
                arm = add(arm, sub(p, pivot), 1.);
                count += 1.;
            }
        }
        let perpendicular = cross(arm.map(|v| v / count), axis);
        let lever_length = dot(perpendicular, perpendicular).sqrt();
        let mut edge_length = 0.;
        let mut edges = 0.;
        for cell in cells {
            if cell.iter().any(|&i| i as usize >= source.len()) {
                return None;
            }
            for (k, &id) in cell.iter().enumerate() {
                let i = id as usize;
                if weights[i] == 1. {
                    for bit in [1, 2, 4] {
                        let edge = sub(source[cell[k ^ bit] as usize], source[i]);
                        edge_length += dot(edge, edge).sqrt();
                        edges += 1.;
                    }
                }
            }
        }
        let scale = edge_length / edges;
        if !scale.is_finite() || scale <= 0. {
            return None;
        }
        let lever = smooth(0.1, 1., lever_length / scale);
        if lever == 0. {
            return None;
        }
        let rest: Vec<_> = source
            .iter()
            .map(|&p| sub(p, reference).map(|x| x / scale))
            .collect();
        let material = Material::new(&rest, cells, weights, axis)?;
        let zero = vec![[0.; 3]; rest.len()];
        Some(Self {
            source: source.to_vec(),
            cells: cells.to_vec(),
            weights: weights.to_vec(),
            pivot,
            axis,
            scale,
            lever,
            rest,
            local_pivot: sub(pivot, reference).map(|x| x / scale),
            free: weights.iter().map(|&w| w > 0. && w < 1.).collect(),
            material,
            offsets: [vec![zero.clone()], vec![zero]],
        })
    }

    fn apply(&mut self, degrees: f64, authored: &mut [Point]) -> f64 {
        let sign = degrees.signum();
        let side = usize::from(degrees < 0.);
        let position = (degrees.abs() / STEP).min(MAX_KNOT as f64);
        let lo = position.floor() as usize;
        let hi = position.ceil() as usize;
        while self.offsets[side].len() <= hi {
            let op = ComponentTransform::Rotate {
                axis: self.axis,
                degrees: sign * self.offsets[side].len() as f64 * STEP,
            };
            let target: Vec<_> = self
                .rest
                .iter()
                .zip(&self.weights)
                .map(|(&p, &w)| op.point(p, self.local_pivot, w))
                .collect();
            let prior = self.offsets[side].last().unwrap();
            let next = self.material.relax(&target, prior, &self.free);
            self.offsets[side].push(next);
        }
        let blend = smooth(6., 32., degrees.abs()) * self.lever;
        let remainder = degrees - sign * STEP * position;
        for (i, p) in authored.iter_mut().enumerate() {
            if !self.free[i] {
                continue;
            }
            let a = self.offsets[side][lo][i];
            let b = self.offsets[side][hi][i];
            let mut d = add(a, sub(b, a), position - lo as f64);
            // The cached continuation covers two complete turns in each
            // direction. Further winding transports its final displacement.
            if remainder != 0. {
                d = ComponentTransform::Rotate {
                    axis: self.axis,
                    degrees: remainder,
                }
                .point(d, [0.; 3], self.weights[i]);
            }
            *p = add(*p, d, blend * self.scale);
        }
        blend
    }
}

thread_local! {static LAST: RefCell<Option<Bend>> = const { RefCell::new(None) };}

pub(super) fn fit(
    source: &[Point],
    cells: &[[u32; 8]],
    weights: &[f64],
    pivot: Point,
    axis: Point,
    degrees: f64,
    authored: &mut [Point],
) -> f64 {
    if degrees.abs() <= 6. {
        return 0.;
    }
    LAST.with_borrow_mut(|last| {
        if !last.as_ref().is_some_and(|b| {
            b.pivot == pivot
                && b.axis == axis
                && b.source == source
                && b.weights == weights
                && b.cells == cells
        }) {
            *last = Bend::new(source, cells, weights, pivot, axis);
        }
        last.as_mut()
            .map_or(0., |bend| bend.apply(degrees, authored))
    })
}

#[cfg(test)]
#[path = "bend_elasticity_tests.rs"]
mod tests;
