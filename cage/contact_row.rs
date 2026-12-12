//! Four independent copies of the scalar closest-facet search along a grid row.
//! Keep its dot-product order, first interior edge and original facet tie order.
use super::{OwnerFacets, Triangle};
use std::arch::wasm32::*;
#[inline(always)]
fn dot4(a: [v128; 3], b: [v128; 3]) -> v128 {
    f32x4_add(
        f32x4_add(f32x4_mul(a[0], b[0]), f32x4_mul(a[1], b[1])),
        f32x4_mul(a[2], b[2]),
    )
}
#[inline(always)]
fn squared_distances(triangle: &Triangle, p: [v128; 3]) -> v128 {
    let splat = f32x4_splat;
    let mul = f32x4_mul;
    let add = f32x4_add;
    let sub = f32x4_sub;
    let select = v128_bitselect;
    let mut best = splat(f32::MAX);
    let mut searching = i32x4_splat(-1);
    let first = std::array::from_fn(|k| sub(p[k], splat(triangle.p[0][k])));
    for j in 0..3 {
        let d = if j == 0 {
            first
        } else {
            std::array::from_fn(|k| sub(p[k], splat(triangle.p[j][k])))
        };
        let edge = triangle.edge[j].map(|v| splat(v));
        let violated = v128_andnot(
            searching,
            f32x4_ge(dot4(d, triangle.inward[j].map(|v| splat(v))), splat(0.)),
        );
        if !v128_any_true(violated) {
            continue;
        }
        let u = mul(dot4(edge, d), splat(triangle.inv_len[j]));
        let before = f32x4_le(u, splat(0.));
        let after = f32x4_ge(u, splat(1.));
        let middle = v128_andnot(violated, v128_or(before, after));
        let segment = select(splat(1.), u, after);
        let offset = std::array::from_fn(|k| {
            select(d[k], add(d[k], mul(edge[k], f32x4_neg(segment))), before)
        });
        let squared = dot4(offset, offset);
        best = select(
            squared,
            best,
            v128_and(violated, v128_or(middle, f32x4_lt(squared, best))),
        );
        searching = v128_andnot(searching, middle);
        if !v128_any_true(searching) {
            return best;
        }
    }
    let height = dot4(first, triangle.n.map(|v| splat(v)));
    select(
        mul(height, height),
        best,
        v128_and(searching, f32x4_eq(best, splat(f32::MAX))),
    )
}
impl OwnerFacets {
    pub(super) fn closest_row(
        &self,
        tris: &[Triangle],
        xs: [f32; 4],
        y: f32,
        z: f32,
        limits: [f32; 4],
        pair_bounds: &[[super::V; 2]],
    ) -> [usize; 4] {
        let px = f32x4(xs[0], xs[1], xs[2], xs[3]);
        let point = [px, f32x4_splat(y), f32x4_splat(z)];
        let mut best = f32x4(limits[0], limits[1], limits[2], limits[3]);
        let mut nearest = i32x4_splat(-1);
        let lower_bound = |[lo, hi]: [super::V; 2]| {
            let dx = f32x4_pmax(
                f32x4_pmax(
                    f32x4_sub(f32x4_splat(lo[0]), px),
                    f32x4_sub(px, f32x4_splat(hi[0])),
                ),
                f32x4_splat(0.),
            );
            let dy = (lo[1] - y).max(y - hi[1]).max(0.);
            let dz = (lo[2] - z).max(z - hi[2]).max(0.);
            f32x4_add(
                f32x4_add(f32x4_mul(dx, dx), f32x4_splat(dy * dy)),
                f32x4_splat(dz * dz),
            )
        };
        for (&group, blocks) in self.groups.iter().zip(self.blocks.chunks(8)) {
            if !v128_any_true(f32x4_le(lower_bound(group), best)) {
                continue;
            }
            for block in blocks {
                let viable = f32x4_le(lower_bound(block.bounds), best);
                if !v128_any_true(viable) {
                    continue;
                }
                for (pair, ids) in self.ids[block.start..block.end].chunks(2).enumerate() {
                    // Preserve the parent block mask, facet order and equal-distance
                    // ties. Skip both tests only if every active lane can reject them.
                    let lower = lower_bound(pair_bounds[block.start / 2 + pair]);
                    if !v128_any_true(v128_and(viable, f32x4_le(lower, best))) {
                        continue;
                    }
                    for &i in ids {
                        let d = squared_distances(&tris[i], point);
                        let win = v128_and(
                            viable,
                            v128_or(
                                f32x4_lt(d, best),
                                v128_and(f32x4_eq(d, best), i32x4_eq(nearest, i32x4_splat(-1))),
                            ),
                        );
                        best = v128_bitselect(d, best, win);
                        nearest = v128_bitselect(i32x4_splat(i as i32), nearest, win);
                    }
                }
            }
        }
        [
            u32x4_extract_lane::<0>(nearest) as usize,
            u32x4_extract_lane::<1>(nearest) as usize,
            u32x4_extract_lane::<2>(nearest) as usize,
            u32x4_extract_lane::<3>(nearest) as usize,
        ]
    }
}
