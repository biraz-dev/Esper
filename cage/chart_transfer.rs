//! Resample a changed boundary through its oriented parent charts. Both the
//! native project editor and the browser keep one immutable source per gesture.
use super::{key, CageQuad, SubdivisionPlan, D};
use std::collections::HashMap;

fn mix<const N: usize>(a: [f64; N], b: [f64; N], t: f64) -> [f64; N] {
    std::array::from_fn(|i| a[i] + (b[i] - a[i]) * t)
}
pub(crate) struct ChartSource {
    n: usize,
    points: Vec<D>,
    grids: Vec<u32>,
    neighbors: Vec<[(usize, usize); 4]>,
}
impl ChartSource {
    pub(crate) fn new(plan: &SubdivisionPlan, points: Vec<D>) -> Option<Self> {
        if points.len() != plan.sample_count() {
            return None;
        }
        let faces = &plan.layers[0].quads;
        let mut neighbors = vec![[(usize::MAX, 0); 4]; faces.len()];
        let mut edges = HashMap::new();
        for (f, &CageQuad { vertices, .. }) in faces.iter().enumerate() {
            for j in 0..4 {
                let edge = key(vertices[j], vertices[(j + 1) % 4]);
                if let Some((g, k)) = edges.insert(edge, (f, j)) {
                    neighbors[f][j] = (g, k);
                    neighbors[g][k] = (f, j);
                }
            }
        }
        Some(Self {
            n: plan.chart_resolution(),
            points,
            grids: plan.charts.clone(),
            neighbors,
        })
    }
    pub(crate) fn resolution(&self) -> usize {
        self.n
    }
    fn sample(&self, mut face: usize, mut u: f64, mut v: f64) -> Option<D> {
        let n = self.resolution();
        for _ in 0..3 {
            let side = if v < 0. {
                0
            } else if u > 1. {
                1
            } else if v > 1. {
                2
            } else if u < 0. {
                3
            } else {
                let x = u * n as f64;
                let y = v * n as f64;
                let i = (x.floor() as usize).min(n - 1);
                let j = (y.floor() as usize).min(n - 1);
                let start = face * (n + 1).pow(2) + j * (n + 1) + i;
                let at = |offset: usize| self.points[self.grids[start + offset] as usize];
                let s = x - i as f64;
                let t = y - j as f64;
                return Some(mix(mix(at(0), at(1), s), mix(at(n + 1), at(n + 2), s), t));
            };
            // Unfold across the common edge using its orientation in the neighbor.
            let t = [1. - u, 1. - v, u, v][side];
            let d = [-v, u - 1., v - 1., -u][side];
            let (next, side) = self.neighbors[face][side];
            if next == usize::MAX {
                return None;
            }
            face = next;
            [u, v] = [[t, d], [1. - d, t], [1. - t, 1. - d], [d, 1. - t]][side];
        }
        None
    }
    pub(crate) fn transfer_face(
        &self,
        parent: usize,
        uv: [[f64; 2]; 4],
        grid: &[u32],
        n: usize,
        targets: &mut [D],
        mut visited: Option<&mut [bool]>,
    ) -> Option<()> {
        if parent >= self.neighbors.len() || !uv.as_flattened().iter().all(|x| x.is_finite()) {
            return None;
        }
        for (j, &id) in grid.iter().enumerate() {
            let (u, v) = (
                (j % (n + 1)) as f64 / n as f64,
                (j / (n + 1)) as f64 / n as f64,
            );
            let [x, y] = mix(mix(uv[0], uv[1], u), mix(uv[3], uv[2], u), v);
            let p = self.sample(parent, x, y)?;
            let id = id as usize;
            if let Some(marked) = visited.as_deref_mut() {
                if marked[id]
                    && p.iter()
                        .zip(targets[id])
                        .any(|(&a, b)| (a - b).abs() > 1e-10 * 1_f64.max(a.abs()).max(b.abs()))
                {
                    return None;
                }
                marked[id] = true;
            }
            targets[id] = p;
        }
        Some(())
    }
}
