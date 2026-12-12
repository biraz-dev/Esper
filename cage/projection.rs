//! Project editable subdivision charts onto the actual fused zero set. A buried
//! chart that cannot reach an outward crossing stays unavailable for picking.
use super::{add, cross, dot, volume::Volume, V};

fn crossing(volume: &Volume, p: V, n: V, reach: f32, value: f32) -> Option<V> {
    let probe = |t| volume.sample(add(p, n, t));
    let eps = volume.h * 0.001;
    if value.abs() < eps && probe(volume.h * 0.1) > 0. && probe(-volume.h * 0.1) < 0. {
        return Some(p);
    }
    let sign = if value > 0. { -1. } else { 1. };
    let (mut prev_t, mut prev_d) = (0., value);
    let mut step = reach.min((volume.h * 0.15).max(value.abs() * 1.2));
    loop {
        let t = sign * step;
        let d = probe(t);
        if sign * d > 0. {
            let (mut a, mut b, mut da, mut db) = (prev_t, t, prev_d, d);
            for i in 0..12 {
                let factor = if i % 3 == 2 {
                    0.5
                } else {
                    (da / (da - db)).clamp(0.04, 0.96)
                };
                let mid = a + (b - a) * factor;
                let dm = probe(mid);
                if dm.abs() < eps || (b - a).abs() < eps {
                    return Some(add(p, n, mid));
                }
                if dm * sign > 0. {
                    b = mid;
                    db = dm;
                } else {
                    a = mid;
                    da = dm;
                }
            }
            return Some(add(p, n, 0.5 * (a + b)));
        }
        if step >= reach {
            return None;
        }
        prev_t = t;
        prev_d = d;
        step = reach.min(step * 1.7 + volume.h * 0.1);
    }
}

#[derive(Default)]
pub struct Charts {
    pub positions: Vec<V>,
    pub grids: Vec<u32>,
    normals: Vec<V>,
    result: Vec<V>,
    pub source_weights: Vec<f32>,
}
impl Charts {
    pub fn project(&mut self, volume: &Volume, n: usize, blend: f32) -> &[V] {
        self.project_sources::<false>(volume, n, blend)
    }
    pub fn project_sources<const CONTACT: bool>(
        &mut self,
        volume: &Volume,
        n: usize,
        blend: f32,
    ) -> &[V] {
        let stride = n + 1;
        self.normals.clear();
        self.normals.resize(self.positions.len(), [0.; 3]);
        let positions = &self.positions;
        for grid in self.grids.chunks_exact(stride * stride) {
            let at = |x: usize, y: usize| positions[grid[y * stride + x] as usize];
            for y in 0..stride {
                for x in 0..stride {
                    let i = grid[y * stride + x] as usize;
                    let u = add(at((x + 1).min(n), y), at(x.saturating_sub(1), y), -1.);
                    let v = add(at(x, (y + 1).min(n)), at(x, y.saturating_sub(1)), -1.);
                    self.normals[i] = add(self.normals[i], cross(u, v), 1.);
                }
            }
        }
        let reach = 2. * volume.h + blend * 0.4;
        self.result.clear();
        self.source_weights.clear();
        if CONTACT {
            self.source_weights.reserve_exact(positions.len());
        }
        self.result
            .extend(positions.iter().zip(&self.normals).map(|(&p, &n)| {
                let value = volume.sample(p);
                if CONTACT {
                    // At a union, a deeply buried sheet can project onto the
                    // opposite wall. Keep its influence anchored to its own
                    // controls as it crosses the subvoxel surface band.
                    let t = ((-value / volume.h - 0.25) / 0.75).clamp(0., 1.);
                    self.source_weights.push(t * t * (3. - 2. * t));
                }
                let length = dot(n, n).sqrt();
                if length > 0. {
                    if let Some(hit) = crossing(volume, p, n.map(|v| v / length), reach, value) {
                        return hit;
                    }
                }
                [f32::NAN; 3]
            }));
        &self.result
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn contact_material_stays_on_its_sheet_at_any_voxel_scale() {
        for h in [0.03125, 8.] {
            let volume = Volume {
                dims: [5, 5, 13],
                h,
                origin: [-2. * h, -2. * h, -6. * h],
                dist: (0..325).map(|i| (i / 25) as f32 * h - 6. * h).collect(),
                guide: vec![0; 325],
            };
            let mut charts = Charts::default();
            // All four source patches seat on the same plane at z=0. Their
            // material stays with the source only where it is below that plane.
            for depth in [-0.25, 0.125, 0.625, 1.25] {
                for (x, y) in [(-1., -1.), (1., -1.), (-1., 1.), (1., 1.)] {
                    charts.grids.push(charts.positions.len() as u32);
                    charts.positions.push([x * h, y * h, -depth * h]);
                }
            }
            let seated = charts.project(&volume, 1, 0.).to_vec();
            assert!(seated.iter().all(|p| p[2].abs() < h * 0.001));
            assert_eq!(charts.project_sources::<true>(&volume, 1, 0.), seated);
            for (face, weight) in [0., 0., 0.5, 1.].into_iter().enumerate() {
                assert_eq!(&charts.source_weights[face * 4..face * 4 + 4], &[weight; 4]);
            }
            assert_eq!(charts.project(&volume, 1, 0.), seated);
            assert!(charts.source_weights.is_empty());
        }
    }
}
