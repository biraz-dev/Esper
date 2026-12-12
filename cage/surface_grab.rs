//! A surface handle lives on a triangle of the *unfused* evaluated skin.
//! Picking returns the nearest material point per chart, including hidden ones.
//! Distances travel along shared sample indices, never by welding spatially
//! coincident samples. This keeps the two walls of a self-contact separable.
use crate::falloff::nearest_triangle;
use crate::hexahedron::{dot, sub};
use std::cmp::Reverse;
use std::collections::BinaryHeap;

type Point = [f64; 3];
fn distance(a: Point, b: Point) -> f64 {
    let d = sub(a, b);
    dot(d, d).sqrt()
}

#[derive(Clone, Copy)]
struct Hit {
    distance: f64,
    indices: [usize; 3],
    bary: Point,
    uv: [f64; 2],
}

struct Membership {
    first: Vec<usize>,
    next: Vec<usize>,
}

#[derive(Default)]
struct Skin {
    membership: std::cell::OnceCell<Membership>,
    points: Vec<Point>,
    stride: usize,
    grids: Vec<usize>,
    bounds: Vec<[Point; 2]>,
}

impl Skin {
    fn read(data: &[f64], count: usize, stride: usize) -> Option<Self> {
        if !(2..=33).contains(&stride) || count == 0 || count > data.len() / 3 {
            return None;
        }
        let (xyz, raw) = data.split_at(3 * count);
        if raw.is_empty()
            || !raw.len().is_multiple_of(stride * stride)
            || data.iter().any(|v| !v.is_finite())
        {
            return None;
        }
        let points = xyz.as_chunks::<3>().0.to_vec();
        let grids: Vec<_> = raw.iter().map(|i| *i as usize).collect();
        if grids.iter().any(|i| *i >= count) {
            return None;
        }
        let bounds = grids
            .chunks_exact(stride * stride)
            .map(|grid| {
                let mut lo = points[grid[0]];
                let mut hi = lo;
                for &id in grid {
                    for k in 0..3 {
                        lo[k] = lo[k].min(points[id][k]);
                        hi[k] = hi[k].max(points[id][k]);
                    }
                }
                [lo, hi]
            })
            .collect();
        Some(Self {
            membership: Default::default(),
            points,
            stride,
            grids,
            bounds,
        })
    }

    // Prune whole patches against the best distance so far, expanded by
    // the blend reach. Only the winning candidate needs a geodesic solve.
    fn hits(&self, point: Point, reach: f64) -> Vec<(usize, Hit)> {
        let s = self.stride;
        let mut limit = f64::INFINITY;
        let mut hits = Vec::new();
        for (face, grid) in self.grids.chunks_exact(s * s).enumerate() {
            let [lo, hi] = self.bounds[face];
            let near = std::array::from_fn(|k| point[k].clamp(lo[k], hi[k]));
            if distance(near, point) > limit {
                continue;
            }
            let mut best = Hit {
                distance: f64::INFINITY,
                indices: [0; 3],
                bary: [0.; 3],
                uv: [0.; 2],
            };
            for y in 0..s - 1 {
                for x in 0..s - 1 {
                    let a = y * s + x;
                    for ids in [[a, a + 1, a + s + 1], [a, a + s + 1, a + s]] {
                        let indices = ids.map(|i| grid[i]);
                        let (d2, bary) =
                            nearest_triangle(indices.map(|i| sub(self.points[i], point)));
                        if d2 >= best.distance * best.distance {
                            continue;
                        }
                        let uv = [ids.map(|i| (i % s) as f64), ids.map(|i| (i / s) as f64)]
                            .map(|p| dot(p, bary) / (s - 1) as f64);
                        best = Hit {
                            distance: d2.sqrt(),
                            indices,
                            bary,
                            uv,
                        };
                    }
                }
            }
            if best.distance <= limit {
                limit = limit.min(best.distance + reach);
                hits.push((face, best));
            }
        }
        hits.retain(|(_, hit)| hit.distance <= limit);
        hits.sort_by(|a, b| a.1.distance.total_cmp(&b.1.distance));
        hits
    }

    // A point can be on several chart boundaries. Link its chart occurrences
    // once, then walk just the neighboring samples of the visited points.
    // The same connectivity can be reused when a pose changes.
    fn membership(&self) -> &Membership {
        self.membership.get_or_init(|| {
            let mut first = vec![usize::MAX; self.points.len()];
            let next = self
                .grids
                .iter()
                .enumerate()
                .map(|(i, &id)| std::mem::replace(&mut first[id], i))
                .collect();
            Membership { first, next }
        })
    }

    fn paths(&self, hit: Hit, radius: f64, result: &mut Vec<f64>) {
        let s = self.stride;
        let membership = self.membership();
        // The three triangle corners are pairwise adjacent in the graph.
        // Their distances to any destination differ by at most the longest
        // edge. A destination with interpolated distance <= radius is thus
        // reached by all three searches within this bound.
        let [a, b, c] = hit.indices.map(|i| self.points[i]);
        let diameter = distance(a, b).max(distance(b, c)).max(distance(c, a));
        let limit = (radius + diameter) * (1. + 1e-12);
        result.resize(self.points.len(), 0.);
        result.fill(0.);
        let mut distances = vec![f64::INFINITY; self.points.len()];
        let mut queue = BinaryHeap::new();
        // Interpolate shortest paths to keep weights continuous even across
        // an internal triangle seam. Never multiply a disconnected path by 0.
        for (seed, factor) in hit.indices.into_iter().zip(hit.bary) {
            if factor <= 0. {
                continue;
            }
            distances.fill(f64::INFINITY);
            distances[seed] = 0.;
            queue.push(Reverse((0, seed)));
            while let Some(Reverse((key, i))) = queue.pop() {
                let current = distances[i];
                if key != current.to_bits() {
                    continue;
                }
                let mut slot = membership.first[i];
                while slot != usize::MAX {
                    let col = slot % s;
                    let row = slot / s % s;
                    let mut start = if row > 0 { slot - s } else { slot };
                    let end = if row + 1 < s { slot + s } else { slot };
                    while start <= end {
                        for k in start - usize::from(col > 0)..=start + usize::from(col + 1 < s) {
                            let j = self.grids[k];
                            if distances[j] <= current {
                                continue;
                            }
                            let next = current + distance(self.points[i], self.points[j]);
                            if next <= limit && next < distances[j] {
                                distances[j] = next;
                                // Nonnegative finite distances sort in the same order as their bits.
                                queue.push(Reverse((next.to_bits(), j)));
                            }
                        }
                        start += s;
                    }
                    slot = membership.next[slot];
                }
            }
            for (sum, d) in result.iter_mut().zip(&distances) {
                *sum += factor * d;
            }
        }
    }

    #[cfg(test)]
    fn all_paths(&self, hit: Hit) -> Vec<f64> {
        let mut result = Vec::new();
        self.paths(hit, f64::INFINITY, &mut result);
        result
    }
}

#[cfg(target_arch = "wasm32")]
mod wasm {
    use super::*;
    use std::cell::RefCell;
    #[derive(Default)]
    struct State {
        skin: Skin,
        hits: Vec<(usize, Hit)>,
        buffer: Vec<f64>,
    }
    thread_local! {static STATE:RefCell<State>=RefCell::new(State::default());}
    #[no_mangle]
    pub extern "C" fn grab_input(len: usize) -> *mut f64 {
        if len > 2_000_000 {
            return std::ptr::null_mut();
        }
        STATE.with_borrow_mut(|s| {
            s.buffer.resize(len, 0.);
            s.buffer.as_mut_ptr()
        })
    }
    #[no_mangle]
    pub extern "C" fn grab_prepare(count: usize, stride: usize) -> bool {
        STATE.with_borrow_mut(|s| {
            let Some(mut skin) = Skin::read(&s.buffer, count, stride) else {
                return false;
            };
            if s.skin.points.len() == skin.points.len() && s.skin.grids == skin.grids {
                skin.membership = std::mem::take(&mut s.skin.membership);
            }
            s.skin = skin;
            s.hits.clear();
            true
        })
    }
    #[no_mangle]
    pub extern "C" fn grab_hits(x: f64, y: f64, z: f64, reach: f64) -> usize {
        STATE.with_borrow_mut(|s| {
            if s.skin.stride == 0 || ![x, y, z, reach].iter().all(|v| v.is_finite()) {
                return 0;
            }
            s.hits = s.skin.hits([x, y, z], reach.max(0.));
            s.buffer.clear();
            for &(face, h) in &s.hits {
                s.buffer.extend([face as f64, h.distance]);
                s.buffer.extend(h.indices.map(|i| i as f64));
                s.buffer.extend(h.bary);
                s.buffer.extend(h.uv);
            }
            s.hits.len()
        })
    }
    #[no_mangle]
    pub extern "C" fn grab_result() -> *const f64 {
        STATE.with_borrow(|s| s.buffer.as_ptr())
    }
    #[no_mangle]
    pub extern "C" fn grab_paths(index: usize) -> *const f64 {
        grab_paths_near(index, f64::INFINITY)
    }
    #[no_mangle]
    pub extern "C" fn grab_paths_near(index: usize, radius: f64) -> *const f64 {
        if radius.is_nan() || radius < 0. {
            return std::ptr::null();
        }
        STATE.with_borrow_mut(|s| {
            let Some(&(_, hit)) = s.hits.get(index) else {
                return std::ptr::null();
            };
            s.skin.paths(hit, radius, &mut s.buffer);
            s.buffer.as_ptr()
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn nearby_disjoint_skin_is_pickable_but_never_a_shortcut() {
        let mut data = Vec::new();
        for z in [0., 0.02, 2.] {
            for y in [0., 1.] {
                for x in [0., 1.] {
                    data.extend([x, y, z]);
                }
            }
        }
        data.extend((0..12).map(f64::from));
        let skin = Skin::read(&data, 12, 2).unwrap();
        let hits = skin.hits([0.25, 0.5, 0.019], 0.05);
        assert_eq!(hits.len(), 2);
        assert_eq!(hits[0].0, 1);
        assert_eq!(hits[0].1.uv, [0.25, 0.5]);
        let path = skin.all_paths(hits[0].1);
        assert!((path[4] - 0.25 * (1. + 2f64.sqrt())).abs() < 1e-10);
        let left = skin.all_paths(skin.hits([0.5 - 1e-8, 0.5, 0.02], 0.)[0].1);
        let right = skin.all_paths(skin.hits([0.5 + 1e-8, 0.5, 0.02], 0.)[0].1);
        for i in 4..8 {
            assert!((left[i] - right[i]).abs() < 3e-8);
        }
        assert!(left[0].is_infinite() && right[0].is_infinite());
        assert!(path[0].is_infinite());
        assert!(skin.all_paths(hits[1].1)[4].is_infinite());
    }
    #[test]
    fn path_crosses_a_shared_edge_and_survives_a_pinched_triangle() {
        let mut data = vec![
            0., 0., 0., 1., 0., 0., 0., 1., 0., 1., 1., 0., 1., 0., 0., 2., 1., 0.,
        ];
        data.extend([0., 1., 2., 3., 1., 4., 3., 5.]);
        let skin = Skin::read(&data, 6, 2).unwrap();
        let hit = skin.hits([0., 0., 0.], 0.)[0].1;
        let d = skin.all_paths(hit);
        assert_eq!(d[4], 1.);
        assert_eq!(d[5], 1. + 2f64.sqrt());
        assert!(Skin::read(&data, 6, 3).is_none());
    }
}
