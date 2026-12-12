//! A contact owner contributes its own unsigned field. An edit on a different
//! owner can reuse its seeds, distance extension and exact nearest-facet IDs.
use super::{OwnerFacets, Triangle, Volume, V};
use std::cell::Cell;
use std::collections::BTreeMap;

thread_local! {
    pub(super) static CONTACT_PATCHES: Cell<BTreeMap<usize, ContactPatch>> = const { Cell::new(BTreeMap::new()) };
}

pub(super) struct ContactPatch {
    pub(super) lo: [usize; 3],
    pub(super) hi: [usize; 3],
    pub(super) field: Volume,
    pub(super) facets: OwnerFacets,
    seeds: Volume,
    global_origin: V,
    // Only patches retained across edits carry the source geometry.
    samples: Vec<[u32; 10]>,
    // MAX means unqueried, zero means a completed search found no facet.
    nearest: Vec<Cell<u32>>,
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    pair_bounds: Vec<[V; 2]>,
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    last_row: Cell<(usize, [usize; 4])>,
}

// Subdivision emits neighboring triangles together. A pair is usually much
// smaller than its eight-triangle block, especially on a curved patch.
// Keep thin or collapsed triangles on the original block-only search. Their
// projected half-space tests can disagree with a tighter geometric bound.
#[cfg(any(test, all(target_arch = "wasm32", target_feature = "simd128")))]
fn pair_bounds(tris: &[Triangle], ids: &[usize], h: f32) -> [V; 2] {
    use super::{cross, sq};
    for &i in ids {
        let edges = tris[i].edge;
        let longest = edges.map(sq).into_iter().fold(0., f32::max);
        let area_sq = sq(cross(edges[0], edges[1]));
        if !area_sq.is_normal() || area_sq <= 0.0025 * longest * longest {
            return [[-f32::MAX; 3], [f32::MAX; 3]];
        }
    }
    // Leave room for float32 endpoint rounding, including translated cages.
    let [mut lo, mut hi] = super::bounds(ids.iter().map(|&i| tris[i]));
    for a in 0..3 {
        let pad = h * 0.04 + 8. * f32::EPSILON * lo[a].abs().max(hi[a].abs());
        lo[a] -= pad;
        hi[a] += pad;
    }
    [lo, hi]
}

impl ContactPatch {
    pub(super) fn prepare(
        grid: &Volume,
        tris: &[Triangle],
        rows: &[[f32; 10]],
        facets: OwnerFacets,
        [lo, hi]: [[usize; 3]; 2],
        old: Option<Self>,
        budget: &mut usize,
    ) -> Self {
        let dims: [usize; 3] = std::array::from_fn(|k| hi[k] - lo[k] + 1);
        let nodes = dims.iter().product();
        let cache = nodes <= *budget;
        if cache {
            *budget -= nodes;
            if let Some(previous) = old {
                if previous.lo == lo
                    && previous.hi == hi
                    && previous.field.h == grid.h
                    && previous.global_origin.map(f32::to_bits) == grid.origin.map(f32::to_bits)
                    && previous.facets.ids == facets.ids
                    && facets
                        .ids
                        .iter()
                        .zip(&previous.samples)
                        .all(|(&i, row)| rows[i].map(f32::to_bits) == *row)
                {
                    return previous;
                }
            }
        }
        let origin = grid.world(lo[0], lo[1], lo[2]);
        let mut seeds = Volume::new(origin, grid.h, dims);
        for &i in &facets.ids {
            seeds.seed_tile(&tris[i], i as u32 + 1, None, grid.origin, lo);
        }
        let field = Volume {
            origin,
            h: grid.h,
            dims,
            ..Volume::default()
        };
        let (samples, nearest) = if cache {
            (
                facets
                    .ids
                    .iter()
                    .map(|&i| rows[i].map(f32::to_bits))
                    .collect(),
                vec![Cell::new(u32::MAX); nodes],
            )
        } else {
            (Vec::new(), Vec::new())
        };
        Self {
            lo,
            hi,
            field,
            #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
            pair_bounds: facets
                .ids
                .chunks(2)
                .map(|ids| pair_bounds(tris, ids, grid.h))
                .collect(),
            facets,
            seeds,
            global_origin: grid.origin,
            samples,
            nearest,
            #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
            last_row: Cell::new((usize::MAX, [usize::MAX; 4])),
        }
    }

    pub(super) fn persistent(&self) -> bool {
        !self.samples.is_empty()
    }

    pub(super) fn merge(&mut self, grid: &mut Volume, shared: bool, scratch_nodes: &mut usize) {
        let patch = &self.seeds;
        let width = patch.dims[0];
        for z in 0..patch.dims[2] {
            for y in 0..patch.dims[1] {
                let dst = grid.idx(self.lo[0], self.lo[1] + y, self.lo[2] + z);
                let src = patch.idx(0, y, z);
                let local = &patch.dist[src..src + width];
                for (x, (global, &d)) in grid.dist[dst..dst + width]
                    .iter_mut()
                    .zip(local)
                    .enumerate()
                {
                    if d < *global {
                        *global = d;
                        grid.guide[dst + x] = patch.guide[src + x];
                    }
                }
            }
        }
        if self.field.dist.is_empty() {
            self.field.dist = if self.persistent() {
                self.seeds.dist.clone()
            } else {
                let guides = std::mem::take(&mut self.seeds.guide);
                if shared && guides.len() <= *scratch_nodes {
                    *scratch_nodes -= guides.len();
                    // The guide IDs served their last purpose in the global
                    // merge. Reuse this allocation, never the seed IDs, since
                    // the closest-facet search has different rounding at ties.
                    self.nearest = guides.into_iter().map(|_| Cell::new(u32::MAX)).collect();
                }
                std::mem::take(&mut self.seeds.dist)
            };
            self.field.extend();
        }
    }

    pub(super) fn closest(&self, tris: &[Triangle], grid: &Volume, pos: [usize; 3]) -> usize {
        let [x, y, z] = std::array::from_fn(|k| pos[k] - self.lo[k]);
        let id = self.field.idx(x, y, z);
        let point = grid.world(pos[0], pos[1], pos[2]);
        let padding = 0.001 * grid.h;
        #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
        if self.nearest.is_empty() {
            return self
                .facets
                .closest(tris, point, self.field.dist[id] + padding);
        }
        if !self.nearest.is_empty() {
            let found = self.nearest[id].get();
            if found != u32::MAX {
                return (found as usize).wrapping_sub(1);
            }
        }
        #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
        {
            // The two contact partners visit overlapping spans of each row.
            // Fill four adjacent entries together using the global lattice,
            // whose float32 coordinates can differ from local patch arithmetic.
            let start = x & !3;
            let count = (self.field.dims[0] - start).min(4);
            let src = id - (x - start);
            // While editing or exporting without a full tile cache, the
            // following x coordinates still reuse this exact four-node batch.
            if self.nearest.is_empty() {
                let (last, ids) = self.last_row.get();
                if last == src {
                    return ids[x - start];
                }
            }
            let xs = std::array::from_fn(|lane| {
                grid.origin[0] + (self.lo[0] + start + lane) as f32 * grid.h
            });
            let limits = std::array::from_fn(|lane| {
                if lane < count {
                    (self.field.dist[src + lane] + padding).powi(2)
                } else {
                    -1.
                }
            });
            let found =
                self.facets
                    .closest_row(tris, xs, point[1], point[2], limits, &self.pair_bounds);
            if !self.nearest.is_empty() {
                for (target, &facet) in self.nearest[src..src + count].iter().zip(&found) {
                    target.set((facet as u32).wrapping_add(1));
                }
            } else {
                self.last_row.set((src, found));
            }
            found[x - start]
        }
        #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
        {
            let found = self
                .facets
                .closest(tris, point, self.field.dist[id] + padding);
            self.nearest[id].set((found as u32).wrapping_add(1));
            found
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn row_bounds_pad_ties_and_keep_collapsed_facets_searchable() {
        let mut row = [0., 0., 0., 0., 1., 0., 0., 0., 1., 0.];
        let triangle = Triangle::new(&row);
        let [lo, hi] = pair_bounds(&[triangle], &[0], 0.1);
        assert!(lo.iter().all(|&x| x < 0.));
        assert!(hi[0] > 1. && hi[1] > 1. && hi[2] > 0. && hi[2] < 0.1);
        for height in [0., 0.00001] {
            row[8] = height;
            let tris = [triangle, Triangle::new(&row)];
            assert_eq!(
                pair_bounds(&tris, &[0, 1], 0.1),
                [[-f32::MAX; 3], [f32::MAX; 3]]
            );
        }
    }

    #[test]
    fn shared_patch_scratch_has_a_hard_cap_and_never_persists() {
        let rows = [
            [0., 0., 0., 0., 1., 0., 0., 0., 1., 0.],
            [0., 1., 1., 0., 0., 1., 0., 1., 0., 0.],
        ];
        let tris = rows.map(|r| Triangle::new(&r));
        let mut grid = Volume::new([-0.5; 3], 0.25, [9; 3]);
        let make = || {
            ContactPatch::prepare(
                &grid,
                &tris,
                &rows,
                OwnerFacets::new(&tris, 0),
                [[0; 3], [8; 3]],
                None,
                &mut 0,
            )
        };
        let (mut single, mut shared, mut declined) = (make(), make(), make());
        let mut budget = grid.dist.len();
        single.merge(&mut grid, false, &mut budget);
        assert!(single.nearest.is_empty());
        shared.merge(&mut grid, true, &mut budget);
        assert_eq!(budget, 0);
        assert_eq!(shared.nearest.len(), grid.dist.len());
        assert!(!shared.persistent());
        declined.merge(&mut grid, true, &mut budget);
        assert!(declined.nearest.is_empty());
        for point in [[0, 8, 4], [6, 7, 4], [4, 4, 3], [8, 8, 0]] {
            let facet = single.closest(&tris, &grid, point);
            assert_eq!(shared.closest(&tris, &grid, point), facet);
            assert_eq!(shared.closest(&tris, &grid, point), facet);
            assert_eq!(declined.closest(&tris, &grid, point), facet);
        }
    }
}
