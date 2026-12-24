//! Narrow-band voxelization of Catmull–Clark surface samples. Oriented scan
//! crossings determine the union interior, including regions with winding > 1.
use super::{add, dot, FAR, V};

#[path = "adaptive_resolution.rs"]
mod adaptive_resolution;
#[path = "bent.rs"]
pub(crate) mod bent;

#[derive(Default)]
pub(super) struct Refinement {
    pub cells: usize,
    pub risks: Vec<V>,
    pub thin_owners: std::collections::BTreeSet<usize>,
}

fn cross(a: V, b: V) -> V {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}
fn sub(a: V, b: V) -> V {
    add(a, b, -1.)
}
fn sq(v: V) -> f32 {
    dot(v, v)
}
/// The turn from `l` to `r` to `p`, seen from above: more than nothing where `p` lies left of the
/// line from `l` to `r`, less to its right, and nothing on it; its sign is always exact. Summed in
/// float64 alone it can come to nothing, or to the wrong sign, where a corner lies a rounding's
/// width off the axis among corners far out: so the column up the axis of census pose 157 (a
/// Needle with a cell squeezed) met two of the facets round the pole of its base, where one
/// should meet it. There the six products of float32 values, each exact in float64, are added
/// without rounding, as a sum of parts that do not overlap (Shewchuk's expansions).
fn turn(l: [f32; 2], r: [f32; 2], p: [f32; 2]) -> f64 {
    let [lx, ly, rx, ry, x, y] = [l[0], l[1], r[0], r[1], p[0], p[1]].map(f64::from);
    let (dx, dy, up, across) = (rx - lx, ry - ly, y - ly, x - lx);
    let sum = dx * up - dy * across;
    // The four differences, two products and the sum each round a little: together by less
    // than twice EPSILON times the two products, so beyond twice that the sign is sure.
    if sum.abs() > 4. * f64::EPSILON * ((dx * up).abs() + (dy * across).abs()) {
        return sum;
    }
    // The parts grow in size: the largest that is not nothing carries the sign.
    turn_parts(l, r, p)
        .into_iter()
        .rev()
        .find(|&part| part != 0.)
        .unwrap_or(0.)
}
/// The turn as near as float64 holds it: its exact parts added up, smallest first.
fn turn_whole(l: [f32; 2], r: [f32; 2], p: [f32; 2]) -> f64 {
    turn_parts(l, r, p).into_iter().sum()
}
/// The turn's six products, each exact in float64, added without rounding: parts that do not
/// overlap, growing in size, whose sum is the turn exactly.
fn turn_parts(l: [f32; 2], r: [f32; 2], p: [f32; 2]) -> [f64; 6] {
    let [lx, ly, rx, ry, x, y] = [l[0], l[1], r[0], r[1], p[0], p[1]].map(f64::from);
    let mut parts = [0.; 6];
    let terms = [rx * y, -(rx * ly), -(lx * y), -(ry * x), ry * lx, ly * x];
    for (n, term) in terms.into_iter().enumerate() {
        let mut carried = term;
        for part in &mut parts[..n] {
            let total = carried + *part;
            let back = total - carried;
            *part = (carried - (total - back)) + (*part - back);
            carried = total;
        }
        parts[n] = carried;
    }
    parts
}
#[derive(Clone, Copy)]
pub(crate) struct Triangle {
    p: [V; 3],
    edge: [V; 3],
    inv_len: [f32; 3],
    inward: [V; 3],
    n: V,
    owner: usize,
    // The facet's normal summed in float64 from the first corner: the slope a column's crossing
    // height is read from. Its upright part is set to nothing where, as float64 sums it from any
    // of the facet's corners, it comes to all but nothing.
    scan_normal: [f64; 3],
    // Which way the facet faces, seen from above (turn, so its sign is exact): more than nothing
    // where it faces up, less where it faces down, nothing where it stands upright. Summed in
    // float64, as scan_normal[2] is, it comes to nothing (or, more rarely, to the wrong sign) for a
    // facet all but upright: a corner a rounding's width off the line through the other two.
    facing: f64,
}
impl Triangle {
    fn new(row: &[f32; 10]) -> Self {
        let p: [V; 3] = std::array::from_fn(|i| row[1 + 3 * i..4 + 3 * i].try_into().unwrap());
        let edge = [sub(p[1], p[0]), sub(p[2], p[1]), sub(p[0], p[2])];
        let normal = cross(edge[0], edge[1]);
        let inv_len = edge.map(|e| 1. / sq(e).max(f32::MIN_POSITIVE));
        let n = normal.map(|x| x / sq(normal).sqrt().max(f32::MIN_POSITIVE));
        let a = p[0].map(f64::from);
        let u: [f64; 3] = std::array::from_fn(|k| f64::from(p[1][k]) - a[k]);
        let v: [f64; 3] = std::array::from_fn(|k| f64::from(p[2][k]) - a[k]);
        let mut scan_normal = [
            u[1] * v[2] - u[2] * v[1],
            u[2] * v[0] - u[0] * v[2],
            u[0] * v[1] - u[1] * v[0],
        ];
        let facing = turn([p[0][0], p[0][1]], [p[1][0], p[1][1]], [p[2][0], p[2][1]]);
        // The slope is kept only where its upright part, summed from each of the facet's corners
        // in turn as turn() first sums the facing from the first, is more than 2^20 times the
        // margin turn() needs to trust that sum's sign. Nearer nothing the slope can face the
        // other way: a height read from it was out by up to 7e-2 of the facet's height just past
        // turn()'s margin, by up to 6e-4 of it past 2^8 times that margin, and by 9e-5 of it past
        // 2^10 times (the two column tests below). There the part is set to nothing, and
        // crossing() weighs the facet's corners instead. From each corner, and taken where any
        // says so: the upright part of a needle (two corners all but together, the third far
        // off) comes to all but nothing only as summed from its far corner. Judged from the first
        // corner alone, as it was, a needle whose first corner was at its short end kept its
        // slope, and a height read from it was out by up to the needle's whole height (the needle
        // test below).
        let band_from = |r: usize| {
            let a = p[r].map(f64::from);
            let (b, c) = (p[(r + 1) % 3], p[(r + 2) % 3]);
            let u = [f64::from(b[0]) - a[0], f64::from(b[1]) - a[1]];
            let v = [f64::from(c[0]) - a[0], f64::from(c[1]) - a[1]];
            let sum = u[0] * v[1] - u[1] * v[0];
            sum.abs() <= 2f64.powi(-30) * ((u[0] * v[1]).abs() + (u[1] * v[0]).abs())
        };
        if (0..3).any(band_from) {
            scan_normal[2] = 0.;
        }
        Self {
            facing,
            scan_normal,
            p,
            edge,
            inv_len,
            inward: edge.map(|e| cross(n, e)),
            n,
            owner: row[0] as usize,
        }
    }
    fn distance2(&self, p: V) -> f32 {
        // An interior projection onto a violated edge is the closest point
        // on the triangle. Outside its endpoints, compare candidate corners.
        let mut edge_dist = f32::MAX;
        for i in 0..3 {
            let d = sub(p, self.p[i]);
            let e = self.edge[i];
            if dot(d, self.inward[i]) >= 0. {
                continue;
            }
            let t = dot(e, d) * self.inv_len[i];
            let dist = if t <= 0. {
                sq(d)
            } else if t >= 1. {
                sq(add(d, e, -1.))
            } else {
                return sq(add(d, e, -t));
            };
            if dist < edge_dist {
                edge_dist = dist;
            }
        }
        if edge_dist < f32::MAX {
            edge_dist
        } else {
            dot(sub(p, self.p[0]), self.n).powi(2)
        }
    }
    // A sample beyond a sharp edge has a unique nearest point, although two
    // incident triangle planes can tie. Its distance gradient follows the
    // displacement from that point and varies continuously around the edge.
    fn distance_and_normal(&self, p: V, outside: bool) -> (f32, V) {
        let height = dot(sub(p, self.p[0]), self.n);
        let mut offset = self.n.map(|n| n * height);
        let mut best = f32::MAX;
        for k in 0..3 {
            let d = sub(p, self.p[k]);
            if dot(d, self.inward[k]) < 0. {
                let u = (dot(d, self.edge[k]) * self.inv_len[k]).clamp(0., 1.);
                let candidate = add(d, self.edge[k], -u);
                let d2 = sq(candidate);
                if d2 < best {
                    best = d2;
                    offset = candidate;
                }
            }
        }
        let distance = if best == f32::MAX {
            height.abs()
        } else {
            best.sqrt()
        };
        if distance * distance * self.inv_len[0] <= f32::EPSILON * f32::EPSILON {
            return (distance, self.n);
        }
        let sign = if !outside && dot(offset, self.n) < 0. {
            -1.
        } else {
            1.
        };
        (distance, offset.map(|u| u * (sign / distance)))
    }
    fn extent(&self) -> [V; 2] {
        [
            std::array::from_fn(|i| self.p[0][i].min(self.p[1][i]).min(self.p[2][i])),
            std::array::from_fn(|i| self.p[0][i].max(self.p[1][i]).max(self.p[2][i])),
        ]
    }
    // Half-open projected edges count a shared edge once on the scanline.
    fn crossing(&self, x: f32, y: f32) -> Option<f32> {
        // The projected determinant of a float32 edge can cancel differently
        // from each incident facet in float32. Its sign is taken exactly (turn),
        // so a shared edge has the same coverage from either side, and a corner
        // shared by many facets is met by one of them. So is the facet's own
        // facing, which orders its edges and gives the crossing its step: from
        // float64, a facet all but upright was passed over (its facing nothing)
        // or covered no column (turned over), and the column was crossed once
        // less, from there to the grid's end.
        if self.facing == 0. {
            return None;
        }
        for i in 0..3 {
            let edge = [self.p[i], self.p[(i + 1) % 3]];
            let [a, b] = if self.facing > 0. {
                edge
            } else {
                [edge[1], edge[0]]
            };
            // Always evaluate the determinant from the same endpoint. Adjacent
            // facets reverse only the half-open comparison, never its arithmetic.
            let forward = b[1] > a[1] || (b[1] == a[1] && b[0] < a[0]);
            let [l, r] = if forward { [a, b] } else { [b, a] };
            if (turn([l[0], l[1]], [r[0], r[1]], [x, y]) >= 0.) != forward {
                return None;
            }
        }
        // The height from the float64 normal, kept within the facet's own heights (with max and
        // min: clamp would panic on a facet whose heights are not numbers). Where Triangle::new
        // set the normal's upright part to nothing, the corners' heights instead, each
        // weighed by the turn from the other two corners to the column: where the column meets
        // the facet, to a rounding. So a column along an edge that two such facets share meets
        // both at one height, and their steps cancel. Each turn is its exact parts added up:
        // turn()'s own value, float64's sum wherever its sign is sure, put crossings up to a
        // twelfth of the facet's height out (the column test below).
        let z = self.p.map(|p| p[2]);
        let (low, high) = (z[0].min(z[1]).min(z[2]), z[0].max(z[1]).max(z[2]));
        let [nx, ny, nz] = self.scan_normal;
        let height = if nz == 0. {
            let [a, b, c] = self.p.map(|p| [p[0], p[1]]);
            let q = [x, y];
            let w = [
                turn_whole(b, c, q),
                turn_whole(c, a, q),
                turn_whole(a, b, q),
            ];
            let sum = w[0] * f64::from(z[0]) + w[1] * f64::from(z[1]) + w[2] * f64::from(z[2]);
            (sum / (w[0] + w[1] + w[2])) as f32
        } else {
            let (x, y) = (f64::from(x), f64::from(y));
            let [ax, ay, az] = self.p[0].map(f64::from);
            (az - (nx * (x - ax) + ny * (y - ay)) / nz) as f32
        };
        Some(height.max(low).min(high))
    }
    // The step a column's winding takes where it crosses the facet (crossing): one going in,
    // where the facet faces down, and back coming out. Its sign is the facet's exact facing.
    fn winding_step(&self) -> i16 {
        if self.facing < 0. {
            1
        } else {
            -1
        }
    }
}

#[derive(Default)]
pub struct Volume {
    pub origin: V,
    pub h: f32,
    pub dims: [usize; 3],
    pub(super) dist: Vec<f32>,
    // Low 24 bits name the closest guide triangle (1-based). The high byte
    // records how strongly contact blending modifies the field at this node.
    pub(super) guide: Vec<u32>,
}
impl Volume {
    // The field-normal stencil can straddle an unrelated sheet just before
    // it joins two caps. Their two signed depths alone cannot describe it.
    fn signed_pair_weight(
        &self,
        pos: [usize; 3],
        point: V,
        component: usize,
        pair_distance: f32,
        tris: &[Triangle],
        guides: &[super::GuideTriangle],
    ) -> f32 {
        let i = self.idx(pos[0], pos[1], pos[2]);
        let radius = 2. * self.h;
        let limit = (pair_distance + radius).powi(2);
        let mut nearest = limit;
        let mut inspect = |j: usize| {
            let guide = (self.guide[j] & 0x00ff_ffff) as usize;
            if guide != 0 && guides[guide - 1].component != component {
                nearest = nearest.min(tris[guide - 1].distance2(point));
            }
        };
        inspect(i);
        for (axis, stride) in [1, self.dims[0], self.dims[0] * self.dims[1]]
            .into_iter()
            .enumerate()
        {
            if pos[axis] > 0 {
                inspect(i - stride);
            }
            if pos[axis] + 1 < self.dims[axis] {
                inspect(i + stride);
            }
        }
        if nearest == limit {
            return 1.;
        }
        let t = ((nearest.sqrt() - pair_distance) / radius).clamp(0., 1.);
        t * t * (3. - 2. * t)
    }

    fn new(origin: V, h: f32, dims: [usize; 3]) -> Self {
        Self {
            origin,
            h,
            dims,
            dist: vec![FAR; dims.iter().product()],
            guide: vec![0; dims.iter().product()],
        }
    }
    fn idx(&self, x: usize, y: usize, z: usize) -> usize {
        (z * self.dims[1] + y) * self.dims[0] + x
    }
    fn world(&self, x: usize, y: usize, z: usize) -> V {
        let i = [x, y, z];
        std::array::from_fn(|a| self.origin[a] + i[a] as f32 * self.h)
    }
    fn region(&self, ext: [V; 2], padding: f32) -> [[usize; 3]; 2] {
        self.tile_region(ext, padding, self.origin, [0; 3])
    }
    fn tile_region(
        &self,
        ext: [V; 2],
        padding: f32,
        origin: V,
        offset: [usize; 3],
    ) -> [[usize; 3]; 2] {
        std::array::from_fn(|j| {
            std::array::from_fn(|i| {
                let v = (ext[j][i] + if j == 0 { -padding } else { padding } - origin[i]) / self.h;
                ((if j == 0 { v.floor() } else { v.ceil() } as isize) - offset[i] as isize)
                    .clamp(0, self.dims[i] as isize - 1) as usize
            })
        })
    }
    fn seed(&mut self, triangle: &Triangle, id: u32) {
        self.seed_in_rows(triangle, id, None);
    }
    fn seed_in_rows(&mut self, triangle: &Triangle, id: u32, dirty: Option<&DirtyRows>) {
        self.seed_tile(triangle, id, dirty, self.origin, [0; 3]);
    }
    // A contact tile can grow when its other join widens. Every shared voxel
    // must still be seeded at exactly the same float32 world coordinate.
    fn seed_tile(
        &mut self,
        triangle: &Triangle,
        id: u32,
        dirty: Option<&DirtyRows>,
        origin: V,
        offset: [usize; 3],
    ) {
        #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
        self.seed_simd(triangle, id, dirty, origin, offset);
        #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
        self.seed_scalar(triangle, id, dirty, origin, offset);
    }
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    // The triangle plane and its three oriented edges are affine in X.
    // Reuse the Y/Z terms along a row and measure four points together.
    fn seed_simd(
        &mut self,
        triangle: &Triangle,
        triangle_id: u32,
        dirty: Option<&DirtyRows>,
        origin: V,
        offset: [usize; 3],
    ) {
        use std::arch::wasm32::*;
        let ext = triangle.extent();
        let [lo, hi] = self.tile_region(ext, 2. * self.h, origin, offset);
        let splat = f32x4_splat;
        let mul = f32x4_mul;
        let sum = f32x4_add;
        let diff = f32x4_sub;
        let select = v128_bitselect;
        let min = f32x4_pmin;
        let zero = splat(0.);
        let infinity = splat(f32::MAX);
        let width = hi[0] - lo[0] + 1;
        if width < 4 {
            return self.seed_scalar(triangle, triangle_id, dirty, origin, offset);
        }
        struct Column {
            offset: usize,
            bound: v128,
            plane: v128,
            side: [v128; 3],
            along: [v128; 3],
            corner: [v128; 3],
        }
        struct AxisTerms {
            bound: f32,
            side_and_plane: v128,
            along: v128,
            corner: v128,
        }
        // The workspace holds a strip along each axis, independent of the number
        // of facets. Reuse it through the thousands of facets in one field.
        thread_local! {
            static SEED_TABLES: std::cell::Cell<(Vec<Column>, Vec<AxisTerms>)> = const {
                std::cell::Cell::new((Vec::new(), Vec::new()))
            };
        }
        let (mut columns, mut terms) = SEED_TABLES.take();
        columns.clear();
        terms.clear();
        for first in (lo[0]..=hi[0]).step_by(4) {
            let x = first.min(hi[0] - 3);
            let gx = x + offset[0];
            let px = sum(
                splat(origin[0]),
                mul(
                    splat(self.h),
                    f32x4(gx as f32, (gx + 1) as f32, (gx + 2) as f32, (gx + 3) as f32),
                ),
            );
            let bx = f32x4_pmax(
                zero,
                f32x4_pmax(diff(splat(ext[0][0]), px), diff(px, splat(ext[1][0]))),
            );
            let dx = triangle.p.map(|p| diff(px, splat(p[0])));
            let height_x = mul(dx[0], splat(triangle.n[0]));
            let side_x: [v128; 3] =
                std::array::from_fn(|i| mul(dx[i], splat(triangle.inward[i][0])));
            let edge_x: [v128; 3] = std::array::from_fn(|i| mul(dx[i], splat(triangle.edge[i][0])));
            columns.push(Column {
                offset: x - lo[0],
                bound: mul(bx, bx),
                plane: height_x,
                side: side_x,
                along: edge_x,
                corner: dx.map(|d| mul(d, d)),
            });
        }

        // Here the first three SIMD lanes represent the three triangle edges,
        // and the fourth stores the triangle plane. Combine Y and Z before X
        // to retain the scalar kernel's exact nearest-facet tie decisions.
        let ny = hi[1] - lo[1] + 1;
        for a in 1..3 {
            let start = f32x4(
                triangle.p[0][a],
                triangle.p[1][a],
                triangle.p[2][a],
                triangle.p[0][a],
            );
            let sides = f32x4(
                triangle.inward[0][a],
                triangle.inward[1][a],
                triangle.inward[2][a],
                triangle.n[a],
            );
            let along = f32x4(
                triangle.edge[0][a],
                triangle.edge[1][a],
                triangle.edge[2][a],
                0.,
            );
            for k in lo[a]..=hi[a] {
                let val = origin[a] + (offset[a] + k) as f32 * self.h;
                let delta = diff(splat(val), start);
                terms.push(AxisTerms {
                    bound: (ext[0][a] - val).max(val - ext[1][a]).max(0.).powi(2),
                    side_and_plane: mul(delta, sides),
                    along: mul(delta, along),
                    corner: mul(delta, delta),
                });
            }
        }
        let (y_terms, z_terms) = terms.split_at(ny);
        let columns_mask = dirty.map_or(0, |r| r.mask(lo[0], hi[0]));
        for (z, z_term) in (lo[2]..).zip(z_terms) {
            for (y, y_term) in (lo[1]..).zip(y_terms) {
                if let Some(rows) = dirty {
                    if rows.bits[z * self.dims[1] + y] & columns_mask == 0 {
                        continue;
                    }
                }
                let byz = z_term.bound + y_term.bound;
                let sides = sum(y_term.side_and_plane, z_term.side_and_plane);
                let along = sum(y_term.along, z_term.along);
                let corner = sum(y_term.corner, z_term.corner);
                let spread = |v| {
                    [
                        i32x4_shuffle::<0, 0, 0, 0>(v, v),
                        i32x4_shuffle::<1, 1, 1, 1>(v, v),
                        i32x4_shuffle::<2, 2, 2, 2>(v, v),
                    ]
                };
                let half_plane_offset = spread(sides);
                let plane_offset = i32x4_shuffle::<3, 3, 3, 3>(sides, sides);
                let edge_offset = spread(along);
                let corner_distance_yz = spread(corner);
                let first = self.idx(lo[0], y, z);
                for col in &columns {
                    let id = first + col.offset;
                    // Every group of four lies inside the row. The last group
                    // may overlap its predecessor, preserving the valid lane count.
                    let old = unsafe { v128_load(self.dist.as_ptr().add(id).cast()) };
                    let height = sum(col.plane, plane_offset);
                    let plane_sq = mul(height, height);
                    let can_improve =
                        f32x4_lt(f32x4_pmax(sum(col.bound, splat(byz)), plane_sq), old);
                    if !v128_any_true(can_improve) {
                        continue;
                    }
                    let mut best = infinity;
                    let mut outside = i32x4_splat(0);
                    for i in 0..3 {
                        let side = sum(col.side[i], half_plane_offset[i]);
                        let mask = f32x4_lt(side, zero);
                        outside = v128_or(outside, mask);
                        let u = mul(
                            sum(col.along[i], edge_offset[i]),
                            splat(triangle.inv_len[i]),
                        );
                        let k = (i + 1) % 3;
                        let edge = sum(plane_sq, mul(mul(side, side), splat(triangle.inv_len[i])));
                        let p0 = sum(col.corner[i], corner_distance_yz[i]);
                        let p1 = sum(col.corner[k], corner_distance_yz[k]);
                        let segment = select(
                            p0,
                            select(p1, edge, f32x4_ge(u, splat(1.))),
                            f32x4_le(u, zero),
                        );
                        best = min(best, select(segment, infinity, mask));
                    }
                    let d = select(best, plane_sq, outside);
                    let update = v128_and(f32x4_lt(d, old), can_improve);
                    // Preserve losing lanes directly with bitselect. An extra
                    // horizontal test per edge or store stalls broad edits.
                    unsafe {
                        let guide = self.guide.as_mut_ptr().add(id).cast();
                        v128_store(
                            guide,
                            select(i32x4_splat(triangle_id as i32), v128_load(guide), update),
                        );
                        v128_store(
                            self.dist.as_mut_ptr().add(id).cast(),
                            select(d, old, update),
                        );
                    }
                }
            }
        }
        SEED_TABLES.set((columns, terms));
    }
    // Initialize exact point-to-triangle distance in a two-voxel band.
    fn seed_scalar(
        &mut self,
        t: &Triangle,
        triangle_id: u32,
        dirty: Option<&DirtyRows>,
        origin: V,
        offset: [usize; 3],
    ) {
        let ext = t.extent();
        let [lo, hi] = self.tile_region(ext, 2. * self.h, origin, offset);
        // Match seed_simd's operation order, including endpoint distances. Rounding
        // can otherwise select a different facet at a tie and change slit repair.
        struct AxisTerms {
            bound: f32,
            plane: f32,
            side: [f32; 3],
            along: [f32; 3],
            corner: [f32; 3],
        }
        // Each triangle crosses several rows. Compute the coordinate products
        // once per axis, then combine Y and Z once for the entire X row.
        let widths: [usize; 3] = std::array::from_fn(|a| hi[a] - lo[a] + 1);
        let mut axes = Vec::with_capacity(widths.iter().sum());
        for a in 0..3 {
            for i in lo[a]..=hi[a] {
                let value = origin[a] + (offset[a] + i) as f32 * self.h;
                let d = t.p.map(|p| value - p[a]);
                axes.push(AxisTerms {
                    bound: (ext[0][a] - value).max(value - ext[1][a]).max(0.).powi(2),
                    plane: d[0] * t.n[a],
                    side: std::array::from_fn(|j| d[j] * t.inward[j][a]),
                    along: std::array::from_fn(|j| d[j] * t.edge[j][a]),
                    corner: d.map(|v| v * v),
                });
            }
        }
        let (columns, yz) = axes.split_at(widths[0]);
        let (y_terms, z_terms) = yz.split_at(widths[1]);
        let columns_mask = dirty.map_or(0, |r| r.mask(lo[0], hi[0]));
        for (z, z_term) in (lo[2]..).zip(z_terms) {
            for (y, y_term) in (lo[1]..).zip(y_terms) {
                if let Some(rows) = dirty {
                    if rows.bits[z * self.dims[1] + y] & columns_mask == 0 {
                        continue;
                    }
                }
                let byz = z_term.bound + y_term.bound;
                let plane_yz = y_term.plane + z_term.plane;
                let side_yz: [f32; 3] = std::array::from_fn(|i| y_term.side[i] + z_term.side[i]);
                let along_yz: [f32; 3] = std::array::from_fn(|i| y_term.along[i] + z_term.along[i]);
                let corner_yz: [f32; 3] =
                    std::array::from_fn(|i| y_term.corner[i] + z_term.corner[i]);
                let first = self.idx(lo[0], y, z);
                for (x, (col, old)) in columns
                    .iter()
                    .zip(&mut self.dist[first..first + columns.len()])
                    .enumerate()
                {
                    if col.bound + byz >= *old {
                        continue;
                    }
                    let height = col.plane + plane_yz;
                    let plane_sq = height * height;
                    if plane_sq >= *old {
                        continue;
                    }
                    let mut best = f32::MAX;
                    let mut outside = false;
                    for i in 0..3 {
                        let side = col.side[i] + side_yz[i];
                        if side < 0. {
                            outside = true;
                            let u = (col.along[i] + along_yz[i]) * t.inv_len[i];
                            let d = if u <= 0. {
                                col.corner[i] + corner_yz[i]
                            } else if u >= 1. {
                                let k = (i + 1) % 3;
                                col.corner[k] + corner_yz[k]
                            } else {
                                plane_sq + side * side * t.inv_len[i]
                            };
                            if d < best {
                                best = d;
                            }
                        }
                    }
                    let d = if outside { best } else { plane_sq };
                    if d < *old {
                        *old = d;
                        self.guide[first + x] = triangle_id;
                    }
                }
            }
        }
    }
    fn mark_crossings(&self, t: &Triangle, events: &mut [i16], sign: i16) {
        let ext = t.extent();
        let [lo, hi] = self.region(ext, 0.);
        for y in lo[1]..=hi[1] {
            for x in lo[0]..=hi[0] {
                let p = self.world(x, y, 0);
                if let Some(z) = t.crossing(p[0], p[1]) {
                    let zi = ((z - self.origin[2]) / self.h).ceil() as usize;
                    if zi < self.dims[2] {
                        events[self.idx(x, y, zi)] += t.winding_step() * sign;
                    }
                }
            }
        }
    }
    fn extend(&mut self) {
        for d in &mut self.dist {
            *d = d.sqrt();
        }
        Self::sweep_distances(&mut self.dist, self.dims, self.h);
    }
    fn sweep_distances(values: &mut [f32], dims: [usize; 3], h: f32) {
        let [nx, ny, _] = dims;
        // Sweep each axis both ways. Off-band distances are Manhattan estimates.
        for line in values.chunks_exact_mut(nx) {
            let mut last = f32::INFINITY;
            for d in line.iter_mut() {
                let limit = last + h;
                if limit < *d {
                    *d = limit
                };
                last = *d;
            }
            last = f32::INFINITY;
            for d in line.iter_mut().rev() {
                let limit = last + h;
                if limit < *d {
                    *d = limit
                };
                last = *d;
            }
        }
        fn sweep(rows: &mut [f32], stride: usize, h: f32) {
            fn across<'a>(mut rows: impl Iterator<Item = &'a mut [f32]>, h: f32) {
                let Some(mut previous) = rows.next() else {
                    return;
                };
                for row in rows {
                    for (value, &last) in row.iter_mut().zip(previous.iter()) {
                        let limit = last + h;
                        if limit < *value {
                            *value = limit;
                        }
                    }
                    previous = row;
                }
            }
            across(rows.chunks_exact_mut(stride), h);
            across(rows.rchunks_exact_mut(stride), h);
        }
        for slice in values.chunks_exact_mut(nx * ny) {
            sweep(slice, nx, h);
        }
        sweep(values, nx * ny, h);
    }
    pub fn sample(&self, p: V) -> f32 {
        let mut t = [0.; 3];
        let mut base = [0; 3];
        let mut outside = [0.; 3];
        for i in 0..3 {
            let u = (p[i] - self.origin[i]) / self.h;
            let end = (self.dims[i] - 1) as f32;
            outside[i] = (u - u.clamp(0., end)) * self.h;
            base[i] = (u as usize).min(self.dims[i] - 2);
            t[i] = (u - base[i] as f32).clamp(0., 1.);
        }
        let i = self.idx(base[0], base[1], base[2]);
        let dy = self.dims[0];
        let dz = dy * self.dims[1];
        let line = |i: usize| self.dist[i] + (self.dist[i + 1] - self.dist[i]) * t[0];
        let plane = |i: usize| line(i) + (line(i + dy) - line(i)) * t[1];
        let d = plane(i) + (plane(i + dz) - plane(i)) * t[2];
        d + sq(outside).sqrt()
    }
}

type SeedBounds = [[usize; 3]; 2];
// Keep separate X intervals when a brush, mirrored edit, or selection moves
// distant controls. Each bit covers a power-of-two group of neighboring nodes.
struct DirtyRows {
    shift: u32,
    bits: Vec<u64>,
    columns: u64,
}
impl DirtyRows {
    fn new([nx, ny, nz]: [usize; 3]) -> Self {
        Self {
            shift: nx
                .div_ceil(u64::BITS as usize)
                .next_power_of_two()
                .trailing_zeros(),
            bits: vec![0; ny * nz],
            columns: 0,
        }
    }
    fn mask(&self, lo: usize, hi: usize) -> u64 {
        (u64::MAX << (lo >> self.shift)) & (u64::MAX >> (63 - (hi >> self.shift)))
    }
    fn mark(&mut self, [lo, hi]: SeedBounds, ny: usize) {
        let mask = self.mask(lo[0], hi[0]);
        self.columns |= mask;
        for z in lo[2]..=hi[2] {
            for row in &mut self.bits[z * ny + lo[1]..=z * ny + hi[1]] {
                *row |= mask;
            }
        }
    }
    fn spans(
        &self,
        row: usize,
        lo: usize,
        hi: usize,
    ) -> impl Iterator<Item = std::ops::Range<usize>> + '_ {
        let mut bits = self.bits[row];
        std::iter::from_fn(move || {
            if bits == 0 {
                return None;
            }
            let first = bits.trailing_zeros();
            let end = first + (bits >> first).trailing_ones();
            bits &= u64::MAX.checked_shl(end).unwrap_or(0);
            Some(
                ((first as usize) << self.shift).max(lo)
                    ..((end as usize) << self.shift).min(hi + 1),
            )
        })
    }
}

// Keep just the preceding edit's unsigned seeds, before distance extension,
// winding signs, creases or blending. Final preparation uses its own lattice.
#[derive(Default)]
struct SeedCache {
    crossings: Vec<i16>,
    seeds: Volume,
    samples: Vec<[f32; 10]>,
    bounds: Vec<SeedBounds>,
}

impl SeedCache {
    // All old nodes are about to be overwritten. Release a too-small buffer
    // first, so growing the lattice by one cell does not temporarily copy and
    // double a multi-megabyte allocation.
    fn clear_grid_buffer<T>(buffer: &mut Vec<T>, size: usize) {
        if buffer.capacity() < size {
            *buffer = Vec::new();
        } else {
            buffer.clear();
        }
    }
    fn same_grid(&self, vol: &Volume, count: usize) -> bool {
        self.samples.len() == count
            && self.seeds.dims == vol.dims
            && self.seeds.h == vol.h
            && self.seeds.origin.map(f32::to_bits) == vol.origin.map(f32::to_bits)
    }
    fn crossings(&mut self, vol: &Volume, tris: &[Triangle], rows: &[[f32; 10]]) -> Vec<i16> {
        // Crossings add as integers. Remove the previous facet's events and
        // add its replacement before integrating winding along each column.
        let nodes = vol.dims.into_iter().product();
        let same = self.same_grid(vol, rows.len()) && self.crossings.len() == nodes;
        // Replacing an event requires two rasterizations. When most facets
        // move together, forming the same integer sum afresh takes less work.
        let incremental = same
            && self
                .samples
                .iter()
                .zip(rows)
                .filter(|(old, new)| old.map(f32::to_bits) != new.map(f32::to_bits))
                .take(rows.len() / 2 + 1)
                .count()
                <= rows.len() / 2;
        if incremental {
            for ((old, new), tri) in self.samples.iter().zip(rows).zip(tris) {
                if old.map(f32::to_bits) != new.map(f32::to_bits) {
                    vol.mark_crossings(&Triangle::new(old), &mut self.crossings, -1);
                    vol.mark_crossings(tri, &mut self.crossings, 1);
                }
            }
        } else {
            Self::clear_grid_buffer(&mut self.crossings, nodes);
            self.crossings.resize(nodes, 0);
            for tri in tris {
                vol.mark_crossings(tri, &mut self.crossings, 1);
            }
        }
        self.crossings.clone()
    }
    fn update(
        &mut self,
        vol: &mut Volume,
        tris: &[Triangle],
        rows: &[[f32; 10]],
        include: impl Fn(usize) -> bool,
    ) {
        // Active contact owners keep their seeds on separate patches. An empty
        // bound lets owners enter or leave that set between consecutive edits.
        let omitted = [[usize::MAX; 3], [0; 3]];
        if self.same_grid(vol, rows.len()) {
            // Every seed affected by a changed triangle lies in its old or new
            // padded bounds. Replay all contributors there in their original
            // order, including unchanged triangles tied for nearest distance.
            let mut dirty = [vol.dims, [0; 3]];
            let ny = vol.dims[1];
            let mut dirty_rows = DirtyRows::new(vol.dims);
            for (i, (old, new)) in self.samples.iter().zip(rows).enumerate() {
                let old_bounds = self.bounds[i];
                let keep = include(i);
                if (old_bounds != omitted) == keep
                    && (!keep || old.map(f32::to_bits) == new.map(f32::to_bits))
                {
                    continue;
                }
                let new_bounds = if keep {
                    vol.region(tris[i].extent(), 2. * vol.h)
                } else {
                    omitted
                };
                self.bounds[i] = new_bounds;
                // Invalidate both the vacated region and the new position.
                for [lo, hi] in [old_bounds, new_bounds] {
                    if lo[0] > hi[0] {
                        continue;
                    }
                    dirty_rows.mark([lo, hi], ny);
                }
                for axis in 0..3 {
                    dirty[0][axis] = dirty[0][axis]
                        .min(old_bounds[0][axis])
                        .min(new_bounds[0][axis]);
                    dirty[1][axis] = dirty[1][axis]
                        .max(old_bounds[1][axis])
                        .max(new_bounds[1][axis]);
                }
            }
            std::mem::swap(&mut self.seeds.dist, &mut vol.dist);
            std::mem::swap(&mut self.seeds.guide, &mut vol.guide);
            if dirty[0][0] <= dirty[1][0] {
                for z in dirty[0][2]..=dirty[1][2] {
                    for y in dirty[0][1]..=dirty[1][1] {
                        let row = z * ny + y;
                        let base = row * vol.dims[0];
                        for span in dirty_rows.spans(row, dirty[0][0], dirty[1][0]) {
                            let nodes = base + span.start..base + span.end;
                            vol.dist[nodes.clone()].fill(FAR);
                            vol.guide[nodes].fill(0);
                        }
                    }
                }
                for (i, bounds) in self.bounds.iter().enumerate() {
                    if (0..3).all(|a| bounds[0][a] <= dirty[1][a] && dirty[0][a] <= bounds[1][a])
                        && dirty_rows.mask(bounds[0][0], bounds[1][0]) & dirty_rows.columns != 0
                    {
                        vol.seed_in_rows(&tris[i], i as u32 + 1, Some(&dirty_rows));
                    }
                }
            }
        } else {
            let nodes = vol.dims.into_iter().product();
            vol.dist.resize(nodes, FAR);
            vol.guide.resize(nodes, 0);
            self.bounds.clear();
            for (i, tri) in tris.iter().enumerate() {
                if include(i) {
                    self.bounds.push(vol.region(tri.extent(), 2. * vol.h));
                    vol.seed(tri, i as u32 + 1);
                } else {
                    self.bounds.push(omitted);
                }
            }
        }
        self.seeds.origin = vol.origin;
        self.seeds.h = vol.h;
        self.seeds.dims = vol.dims;
        Self::clear_grid_buffer(&mut self.seeds.dist, vol.dist.len());
        Self::clear_grid_buffer(&mut self.seeds.guide, vol.guide.len());
        self.seeds.dist.extend_from_slice(&vol.dist);
        self.seeds.guide.extend_from_slice(&vol.guide);
        self.samples.clear();
        self.samples.extend_from_slice(rows);
    }
}
thread_local! {
    static EDIT_SEEDS: std::cell::RefCell<SeedCache> = Default::default();
}

#[path = "contact_patch.rs"]
mod contact_patch;
#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
#[path = "contact_row.rs"]
mod contact_row;
use contact_patch::{ContactPatch, CONTACT_PATCHES};
fn bounds(tris: impl Iterator<Item = Triangle>) -> [V; 2] {
    let mut ext = [[FAR; 3], [-FAR; 3]];
    for t in tris {
        let b = t.extent();
        for i in 0..3 {
            ext[0][i] = ext[0][i].min(b[0][i]);
            ext[1][i] = ext[1][i].max(b[1][i]);
        }
    }
    ext
}
// Subdivision children are adjacent in the input. Group them into dyadic
// bounds so exact nearest-facet ties can be resolved in a stable order.
struct FacetBlock {
    bounds: [V; 2],
    start: usize,
    end: usize,
}
struct OwnerFacets {
    ids: Vec<usize>,
    blocks: Vec<FacetBlock>,
    groups: Vec<[V; 2]>,
}
impl OwnerFacets {
    fn new(tris: &[Triangle], owner: usize) -> Self {
        let ids: Vec<_> = tris
            .iter()
            .enumerate()
            .filter_map(|(i, t)| (t.owner == owner).then_some(i))
            .collect();
        let blocks: Vec<_> = ids
            .chunks(8)
            .enumerate()
            .map(|(j, ids)| FacetBlock {
                bounds: bounds(ids.iter().map(|&i| tris[i])),
                start: 8 * j,
                end: 8 * j + ids.len(),
            })
            .collect();
        // A group encloses its existing facet blocks. Reject it only when
        // all those blocks would also fail their original distance bound.
        let groups = blocks
            .chunks(8)
            .map(|group| {
                let mut bounds = group[0].bounds;
                for block in &group[1..] {
                    #[allow(clippy::needless_range_loop)]
                    for a in 0..3 {
                        bounds[0][a] = bounds[0][a].min(block.bounds[0][a]);
                        bounds[1][a] = bounds[1][a].max(block.bounds[1][a]);
                    }
                }
                bounds
            })
            .collect();
        Self {
            ids,
            blocks,
            groups,
        }
    }
    #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
    fn closest(&self, tris: &[Triangle], p: V, limit: f32) -> usize {
        let mut best = limit * limit;
        let mut index = usize::MAX;
        let bound = |[lo, hi]: [V; 2]| {
            let delta: V = std::array::from_fn(|a| (lo[a] - p[a]).max(p[a] - hi[a]).max(0.));
            sq(delta)
        };
        for (&group, blocks) in self.groups.iter().zip(self.blocks.chunks(8)) {
            if bound(group) > best {
                continue;
            }
            for block in blocks {
                if bound(block.bounds) > best {
                    continue;
                }
                for &i in &self.ids[block.start..block.end] {
                    let distance = tris[i].distance2(p);
                    if distance < best || (distance == best && i < index) {
                        best = distance;
                        index = i;
                    }
                }
            }
        }
        index
    }
}

// A fillet can round the reentrant corner of two skins while their common
// exterior roof stays level. Keep the planar supporting halfspaces that
// enclose all vertices of both participating patches.
fn support_planes(
    a: &OwnerFacets,
    b: &OwnerFacets,
    tris: &[Triangle],
    guides: &[crate::GuideTriangle],
    h: f32,
) -> Vec<(V, V)> {
    let mut planes = Vec::<(V, V)>::new();
    let tolerance = 0.002 * h;
    for &i in a.ids.iter().chain(&b.ids) {
        if !guides[i].planar {
            continue;
        }
        let t = &tris[i];
        if !planes
            .iter()
            .any(|&(q, n)| dot(n, t.n) > 0.99999 && dot(n, sub(t.p[0], q)).abs() < tolerance)
        {
            planes.push((t.p[0], t.n));
        }
    }
    planes.retain(|&(q, n)| {
        a.ids
            .iter()
            .chain(&b.ids)
            .all(|&i| tris[i].p.iter().all(|&p| dot(n, sub(p, q)) <= tolerance))
    });
    planes
}

// Keep exact winding probes local in XY. The same half-open ray rule is
// used by voxel scan conversion and by the sub-voxel junction certificate.
// Several slit probes often lie on one vertical ray. Retain its exact
// half-open crossings for this surface, including the signed step at each Z.
#[derive(Default)]
struct ScanRay {
    crossings: [(f32, i32); 4],
    len: usize,
}

struct ScanBins {
    rays: std::collections::HashMap<[u32; 2], ScanRay>,
    bins: Vec<Vec<usize>>,
    nx: usize,
}
impl ScanBins {
    fn new(vol: &Volume, tris: &[Triangle]) -> Self {
        let nx = vol.dims[0].div_ceil(8);
        let mut bins = vec![Vec::new(); nx * vol.dims[1].div_ceil(8)];
        for (i, t) in tris.iter().enumerate() {
            let [lo, hi] = vol.region(t.extent(), 0.);
            for y in lo[1] / 8..=hi[1] / 8 {
                for x in lo[0] / 8..=hi[0] / 8 {
                    bins[y * nx + x].push(i);
                }
            }
        }
        Self {
            bins,
            nx,
            rays: Default::default(),
        }
    }
    fn winding(&mut self, vol: &Volume, tris: &[Triangle], at: V) -> i32 {
        let key = [at[0].to_bits(), at[1].to_bits()];
        if let Some(ray) = self.rays.get(&key) {
            return ray.crossings[..ray.len]
                .iter()
                .filter(|(z, _)| *z < at[2])
                .map(|(_, s)| *s)
                .sum();
        }
        let [lo, _] = vol.region([at, at], 0.);
        let mut ray = ScanRay::default();
        let mut level = 0;
        for &id in &self.bins[(lo[1] / 8) * self.nx + lo[0] / 8] {
            let t = &tris[id];
            let Some(z) = t.crossing(at[0], at[1]) else {
                continue;
            };
            let sign = i32::from(t.winding_step());
            if z < at[2] {
                level += sign;
            }
            if let Some(entry) = ray.crossings.get_mut(ray.len) {
                *entry = (z, sign);
            }
            ray.len += 1;
        }
        // Complicated rays keep their full result above. The small cache
        // holds only complete rays and stays bounded on oblique surfaces.
        if ray.len <= ray.crossings.len() {
            if self.rays.len() == 1024 {
                self.rays.clear();
            }
            self.rays.insert(key, ray);
        }
        level
    }
    fn depth(&mut self, vol: &Volume, tris: &[Triangle], p: V, inward: V) -> f32 {
        let mut d = vol.h * 0.5;
        for _ in 0..12 {
            let inside = add(p, inward, d);
            let w = self.winding(vol, tris, inside);
            if w >= 2 && w - self.winding(vol, tris, add(p, inward, -d)) >= 2 {
                // Distance to the nearest boundary controls the shoulder
                // continuously as a penetration becomes thinner than a voxel.
                let [lo, hi] = vol.region([inside, inside], d);
                let mut dist = d * d;
                for y in lo[1] / 8..=hi[1] / 8 {
                    for x in lo[0] / 8..=hi[0] / 8 {
                        for &id in &self.bins[y * self.nx + x] {
                            dist = dist.min(tris[id].distance2(inside));
                        }
                    }
                }
                return dist.sqrt();
            }
            d *= 0.5;
        }
        0.
    }
}
struct Slit {
    center: V,
    normal: V,
    reach: f32,
    half_width: f32,
    tangent: V,
    distance_to_seam: f32,
}

// The distance to two opposing, separated faces has a positive maximum in
// the empty slit. Linear interpolation loses it if both lattice nodes fall in
// the solid. Keep a single cell of exterior support there after checking the
// winding on both sides. All consumers use the same corrected lattice.
fn preserve_slits(
    vol: &mut Volume,
    tris: &[Triangle],
    seams: &crate::contact::Seams,
    guides: &[crate::GuideTriangle],
    ext: [V; 2],
    mut bins: Option<ScanBins>,
    refinement: &Refinement,
) {
    // A slit is only formed by two distinct owners.
    if tris
        .first()
        .is_none_or(|first| tris.iter().all(|t| t.owner == first.owner))
    {
        return;
    }
    let [nx, ny, nz] = vol.dims;
    // Every candidate needs a nearest guide. Guides are installed only
    // inside their facet's two-voxel seeding bounds.
    let [lo, hi] = vol.region(ext, 2. * vol.h);
    let strides = [1, nx, nx * ny];
    // Neighbours are of one owner nearly everywhere, which their guides tell
    // without a look at the facets.
    let owners: Vec<_> = std::iter::once(usize::MAX)
        .chain(tris.iter().map(|t| t.owner))
        .collect();
    // The probes below read the flat skins, and so does this: beside a facet
    // that is bent, the distance held may be a little over a step or under.
    let near = |i: usize, p: V| match vol.guide[i] as usize {
        0 => false,
        id if guides[id - 1].flat => vol.dist[i].abs() < vol.h,
        id => tris[id - 1].distance2(p) < vol.h * vol.h,
    };
    let mut slits = Vec::new();
    let mut bridges = Vec::new();
    let mut segments_to_bridge = std::collections::BTreeSet::new();
    for z in lo[2].max(1)..=hi[2].min(nz - 2) {
        for y in lo[1].max(1)..=hi[1].min(ny - 2) {
            let row = vol.idx(0, y, z);
            // Most of a long thin shape's bounding box is empty. Skip
            // complete runs outside the candidate band before guide lookup.
            let start = lo[0].max(1);
            let end = hi[0].min(nx - 2) + 1;
            if start >= end {
                continue;
            }
            let runs = vol.guide[row + start..row + end].chunks(8).enumerate();
            for x in runs
                .filter(|(_, run)| run.iter().any(|&id| id != 0))
                .flat_map(|(i, run)| {
                    let first = start + i * 8;
                    first..first + run.len()
                })
            {
                let i = row + x;
                let id = vol.guide[i] as usize;
                if id == 0 {
                    continue;
                }
                for (axis, stride) in strides.iter().enumerate() {
                    let j = i + stride;
                    let other = vol.guide[j] as usize;
                    if other == 0 || owners[id] == owners[other] {
                        continue;
                    }
                    let (a, b) = (&tris[id - 1], &tris[other - 1]);
                    if a.n[axis] <= 0.15 || b.n[axis] >= -0.15 || dot(a.n, b.n) > -0.65 {
                        continue;
                    }
                    let p = vol.world(x, y, z);
                    let mut next = p;
                    next[axis] += vol.h;
                    if !near(i, p) || !near(j, next) {
                        continue;
                    }
                    let exit = dot(a.n, sub(a.p[0], p)) / a.n[axis];
                    let enter = dot(b.n, sub(b.p[0], p)) / b.n[axis];
                    let mid = (exit + enter) * 0.5;
                    if enter <= exit || enter - exit >= 2. * vol.h || !(0. ..=vol.h).contains(&mid)
                    {
                        continue;
                    }
                    let mut at = p;
                    at[axis] += mid;
                    let normal = crate::norm(sub(a.n, b.n));
                    let bins = bins.get_or_insert_with(|| ScanBins::new(vol, tris));
                    let narrow = refinement.thin_owners.contains(&a.owner)
                        || refinement.thin_owners.contains(&b.owner);
                    if bins.winding(vol, tris, at) == 0
                        && [-vol.h, vol.h].into_iter().all(|side| {
                            bins.winding(vol, tris, add(at, normal, side)) > 0
                                || narrow
                                    && bins.winding(vol, tris, add(at, normal, side * 0.5)) > 0
                        })
                    {
                        let flat = guides[vol.guide[i] as usize - 1].planar
                            && guides[vol.guide[j] as usize - 1].planar;
                        // Distinct closed skins have no shared cage seam. Their measured
                        // crossings can bound a local slit even across a rounded edge.
                        let separate = guides[vol.guide[i] as usize - 1].component
                            != guides[vol.guide[j] as usize - 1].component;
                        let fit_wedge = flat || separate;
                        let pair = (a.owner.max(b.owner), a.owner.min(b.owner));
                        if let Some(segments) = seams.get(&pair) {
                            // A curved contact uses its local winding witness. On flat faces
                            // the two planes also identify which measured seam segments
                            // close this wedge, even when another wall crosses the same owner.
                            if !fit_wedge
                                && !segments
                                    .iter()
                                    .all(|seg| seg.facing <= -std::f32::consts::FRAC_1_SQRT_2)
                            {
                                continue;
                            }
                            for (id, segment) in segments.iter().enumerate() {
                                if fit_wedge
                                    && (segment.facing > -std::f32::consts::FRAC_1_SQRT_2
                                        || flat
                                            && segment.ends.iter().any(|&p| {
                                                dot(a.n, sub(p, a.p[0]))
                                                    .abs()
                                                    .max(dot(b.n, sub(p, b.p[0])).abs())
                                                    > 0.01 * vol.h
                                            }))
                                {
                                    continue;
                                }
                                let edge = sub(segment.ends[1], segment.ends[0]);
                                let t = (dot(sub(at, segment.ends[0]), edge) / sq(edge).max(1e-20))
                                    .clamp(0., 1.);
                                let closest = add(segment.ends[0], edge, t);
                                if sq(sub(closest, at)) < (4. * vol.h).powi(2)
                                    && bins.winding(vol, tris, add(closest, normal, vol.h)) > 0
                                    && bins.winding(vol, tris, add(closest, normal, -vol.h)) > 0
                                {
                                    if fit_wedge {
                                        segments_to_bridge.insert((pair, id));
                                    } else {
                                        bridges.push([closest, closest]);
                                    }
                                }
                            }
                        }
                        // For planes with outward signed distances da and db,
                        // (da-db)/|na-nb| is height above their angle bisector.
                        // Along that bisector (da+db)/|na+nb| measures distance
                        // to the line where the air wedge closes.
                        let mut slit = Slit {
                            center: at,
                            normal,
                            reach: vol.h,
                            half_width: 0.55 * vol.h,
                            tangent: [0.; 3],
                            distance_to_seam: FAR,
                        };
                        if fit_wedge {
                            let da = dot(a.n, sub(at, a.p[0]));
                            let db = dot(b.n, sub(at, b.p[0]));
                            slit.center = add(at, normal, -(da - db) / sq(sub(a.n, b.n)).sqrt());
                            slit.reach = 2.5 * vol.h;
                            // Under trilinear interpolation the RMS distance
                            // from a plane at its center is at most half a step.
                            // Reserve only that much air when a nearby wall is
                            // itself too thin to spare a full shoulder.
                            let thin = narrow
                                && separate
                                && normal.iter().all(|n| n.abs() < 0.999)
                                && [-2., 2.]
                                    .iter()
                                    .any(|&side| vol.sample(add(at, normal, side * vol.h)) >= 0.);
                            slit.half_width = if thin { 0.52 } else { 0.65 } * vol.h;
                            if seams.contains_key(&pair) {
                                let sum = add(a.n, b.n, 1.);
                                let slope = sq(sum).sqrt().max(1e-7);
                                slit.tangent = sum.map(|v| v / slope);
                                slit.distance_to_seam = (da + db) / slope;
                            }
                        }
                        slits.push(slit);
                    }
                }
            }
        }
    }
    // A flat gap needs more than half a voxel of exterior support on its
    // bisector to survive trilinear interpolation. Extend the support past
    // the last witness at the rim, tapering across one more cell. Curved
    // patches use a smaller neighborhood because their normals vary.
    for slit in slits {
        let [lo, hi] = vol.region([slit.center, slit.center], slit.reach + vol.h);
        for z in lo[2]..=hi[2] {
            for y in lo[1]..=hi[1] {
                for x in lo[0]..=hi[0] {
                    let delta = sub(vol.world(x, y, z), slit.center);
                    let height = dot(delta, slit.normal).abs();
                    let lateral = (sq(delta) - height * height).max(0.).sqrt();
                    if lateral <= slit.reach + vol.h {
                        let width =
                            (slit.distance_to_seam + dot(delta, slit.tangent)).min(slit.half_width);
                        let exterior = width - height - (lateral - slit.reach).max(0.);
                        let i = vol.idx(x, y, z);
                        vol.dist[i] = vol.dist[i].max(exterior);
                    }
                }
            }
        }
    }
    // Preserve material at the measured crossing of those same sheets.
    // A little over one face diagonal represents its connection even when
    // the entire lens fits between two grid planes.
    bridges.extend(
        segments_to_bridge
            .into_iter()
            .map(|(pair, id)| seams[&pair][id].ends),
    );
    for [start, end] in bridges {
        let edge = sub(end, start);
        let inv = 1. / sq(edge).max(1e-20);
        let ext = [
            std::array::from_fn(|k| start[k].min(end[k])),
            std::array::from_fn(|k| start[k].max(end[k])),
        ];
        let radius = 1.45 * vol.h;
        let [lo, hi] = vol.region(ext, radius + vol.h);
        for z in lo[2]..=hi[2] {
            for y in lo[1]..=hi[1] {
                for x in lo[0]..=hi[0] {
                    let offset = sub(vol.world(x, y, z), start);
                    let t = (dot(offset, edge) * inv).clamp(0., 1.);
                    let d = sq(add(offset, edge, -t)).sqrt() - radius;
                    let i = vol.idx(x, y, z);
                    vol.dist[i] = vol.dist[i].min(d);
                }
            }
        }
    }
}

// Winding is sparse. Preserve positive zero at empty samples and flip
// just the sign bit where positive winding puts a sample inside the solid.
fn sign_distances(dist: &mut [f32], events: &[i16]) -> bool {
    debug_assert_eq!(dist.len(), events.len());
    #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
    let (mut inverted, start) = (false, 0);
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    let (mut inverted, start) = {
        use std::arch::wasm32::*;
        let mut neg = i16x8_splat(0);
        for (dist, signs) in dist
            .as_chunks_mut::<8>()
            .0
            .iter_mut()
            .zip(events.as_chunks::<8>().0)
        {
            // Each group has eight i16 winding values and two complete
            // four-float distance vectors. The remainder is scalar below.
            let v = unsafe { v128_load(signs.as_ptr().cast()) };
            if !v128_any_true(v) {
                continue;
            }
            neg = v128_or(neg, v);
            let mask = i16x8_gt(v, i16x8_splat(0));
            for (chunk, bits) in dist
                .as_chunks_mut::<4>()
                .0
                .iter_mut()
                .zip([i32x4_extend_low_i16x8(mask), i32x4_extend_high_i16x8(mask)])
            {
                let p = chunk.as_mut_ptr().cast();
                unsafe {
                    v128_store(
                        p,
                        v128_xor(v128_load(p), v128_and(bits, i32x4_splat(i32::MIN))),
                    );
                }
            }
        }
        (i16x8_bitmask(neg) != 0, dist.len() / 8 * 8)
    };
    for (dist, levels) in dist[start..].chunks_mut(16).zip(events[start..].chunks(16)) {
        if levels.iter().all(|&level| level == 0) {
            continue;
        }
        for (d, &winding) in dist.iter_mut().zip(levels) {
            inverted |= winding < 0;
            if winding > 0 {
                *d = -*d;
            }
        }
    }
    inverted
}

thread_local! {
    /// How many times finer than the lab's own rule a grid is made (`set_detail`): 1, the lab's
    /// rule to the bit, unless a host sets another. The lab's own page never sets it.
    static DETAIL: std::cell::Cell<f32> = const { std::cell::Cell::new(1.) };
}
/// Makes every later grid `factor` times finer than the lab's rule (`lab_step`) before the finer
/// spacing for thin parts is worked out, as a host's Detail setting asks (Esper's Cage). Anything
/// but a finite factor above zero is taken as 1, the lab's own rule.
pub fn set_detail(factor: f32) {
    DETAIL.with(|detail| detail.set(finite_factor(factor)));
}
fn finite_factor(factor: f32) -> f32 {
    if factor.is_finite() && factor > 0. {
        factor
    } else {
        1.
    }
}

/// The lab's grid step for samples spanning `ext` (the longest side over 136, or the cube root of
/// the box's volume over 76 where that is coarser), divided by the Detail factor: by 1, the lab's
/// own, exactly.
fn lab_step(ext: [V; 2], factor: f32) -> f32 {
    let size = sub(ext[1], ext[0]);
    (size.iter().copied().fold(0., f32::max) / 136.).max((size[0] * size[1] * size[2]).cbrt() / 76.)
        / factor
}

/// Where a build's grid lies and how fine it is: its spacing, its first node and its nodes along
/// each axis.
pub struct Layout {
    pub h: f32,
    pub origin: V,
    pub dims: [usize; 3],
}
/// The grid of samples that span nothing (all on one point): an empty field that can still be read.
const EMPTY: Layout = Layout {
    h: 1.,
    origin: [0.; 3],
    dims: [5; 3],
};

/// The layout of a build's grid from its samples alone, given the step `h` (`lab_step`): the finer
/// spacing thin parts ask for, the drag's coarser pitch, the margin, the first node and the nodes
/// along each axis. `build` makes its grid on exactly this, and `settled_layout` reports it
/// without building anything.
fn layout(
    tris: &[Triangle],
    ext: [V; 2],
    h: f32,
    unpaired: bool,
    pass: crate::FieldPass,
    seams: &crate::contact::Seams,
) -> (Layout, adaptive_resolution::Detail) {
    let size = sub(ext[1], ext[0]);
    let detail = adaptive_resolution::Detail::inspect(tris, h, seams);
    let h = detail.spacing(h);
    // During a control edit, honor the display's world-space pixel size.
    // Potential contacts retain the final lattice so a narrow gap or a new
    // junction cannot appear or disappear when the editor settles.
    let display_pixel = match pass {
        crate::FieldPass::Preview(pixel) if unpaired && detail.cells == 0 => Some(pixel),
        _ => None,
    };
    let h = if let Some(display_pixel) = display_pixel {
        let pitch = h.max((display_pixel * 2.4).min(h * 1.45));
        // Round the preview spacing down by at most 1/512 so small changes
        // to the cage bounds keep sharing a lattice of at least this density.
        f32::from_bits(pitch.to_bits() & !0x3fff)
    } else {
        h
    };
    // Leave room for the ten-voxel occlusion probe and the two-node
    // normal stencil. Padding is independent of both world units and blend.
    let margin = 13.7 * h;
    let mut origin = detail.register(ext[0].map(|v| v - margin), h);
    let dims = if display_pixel.is_some() {
        let step = h * 0.25;
        origin = origin.map(|v| (v / step).floor() * step);
        std::array::from_fn(|a| ((ext[1][a] + margin - origin[a]) / h).ceil() as usize + 1)
    } else {
        size.map(|d| ((d + 2. * margin) / h).ceil() as usize + 1)
    };
    (Layout { h, origin, dims }, detail)
}

/// The grid a settled build of these samples (`data`, as `build` takes it) would have at Detail
/// `factor`, worked out by the very code that builds, without building: its layout, and the box
/// of the samples. `detected`: the samples' contacts where they are known, as `build` takes them.
pub fn settled_layout(
    data: &[f32],
    count: usize,
    detected: Option<&crate::contact::Seams>,
    factor: f32,
) -> (Layout, [V; 2]) {
    let (samples, pairs) = data.split_at(count * 10);
    let tris: Vec<_> = samples
        .as_chunks::<10>()
        .0
        .iter()
        .map(Triangle::new)
        .collect();
    let ext = bounds(tris.iter().copied());
    let h = lab_step(ext, finite_factor(factor));
    if !h.is_finite() || h <= 0. {
        return (EMPTY, ext);
    }
    let computed;
    let seams = if let Some(known) = detected {
        known
    } else {
        computed = if !pairs.is_empty() {
            crate::contact::find(samples, Some(pairs))
        } else {
            Default::default()
        };
        &computed
    };
    let (layout, _) = layout(
        &tris,
        ext,
        h,
        pairs.is_empty(),
        crate::FieldPass::Settled,
        seams,
    );
    (layout, ext)
}

// Return the existing winding buffer only when an inverted pocket needs a
// grazing-ray check. Ordinary edits retain no extra volume-sized storage.
pub fn build(
    data: &[f32],
    count: usize,
    blend: f32,
    pass: crate::FieldPass,
    detected: Option<&crate::contact::Seams>,
    guides: &[crate::GuideTriangle],
    bindings: &[crate::junction::Binding],
) -> (Volume, Vec<i16>, Refinement) {
    let mut previous = CONTACT_PATCHES.take();
    if !pass.editing() {
        previous.clear();
    }
    // Limit cached patch grids to 32 MiB across participating owners. Each
    // voxel stores a seed, guide ID, extended distance and nearest facet ID.
    let mut patch_budget = if pass.editing() { 2 * 1024 * 1024 } else { 0 };
    let (samples, pairs) = data.split_at(count * 10);
    let tris: Vec<_> = samples
        .as_chunks::<10>()
        .0
        .iter()
        .map(Triangle::new)
        .collect();
    let ext = bounds(tris.iter().copied());
    let h = lab_step(ext, DETAIL.with(std::cell::Cell::get));
    if !h.is_finite() || h <= 0. {
        // All sampled coordinates can coincide after transport to float32.
        // Preserve a queryable empty field for the preview in that case.
        return (
            Volume::new(EMPTY.origin, EMPTY.h, EMPTY.dims),
            Vec::new(),
            Refinement::default(),
        );
    }
    let computed;
    let seams = if let Some(known) = detected {
        known
    } else {
        computed = if !pairs.is_empty() {
            crate::contact::find(samples, Some(pairs))
        } else {
            Default::default()
        };
        &computed
    };
    let (Layout { h, origin, dims }, detail) = layout(&tris, ext, h, pairs.is_empty(), pass, seams);
    let cache_seeds = pass.editing();
    if !cache_seeds {
        EDIT_SEEDS.with_borrow_mut(|cache| *cache = SeedCache::default());
    }
    // Crossings and contact bounds only need the grid coordinates. Wait
    // until SeedCache::update to allocate storage. On a matching grid it
    // swaps in the previous seeds, avoiding a full grid of discarded fills.
    let mut vol = if cache_seeds {
        Volume {
            origin,
            h,
            dims,
            ..Volume::default()
        }
    } else {
        Volume::new(origin, h, dims)
    };
    let mut events = if cache_seeds {
        EDIT_SEEDS
            .with_borrow_mut(|cache| cache.crossings(&vol, &tris, samples.as_chunks::<10>().0))
    } else {
        let mut events = vec![0i16; vol.dist.len()];
        for t in &tris {
            vol.mark_crossings(t, &mut events, 1);
        }
        events
    };
    let [nx, ny, _] = dims;
    let plane = nx * ny;
    let mut winding = vec![0i16; plane];
    for slice in events.chunks_exact_mut(plane) {
        for (level, event) in winding.iter_mut().zip(slice) {
            *level += *event;
            *event = *level;
        }
    }
    let mut bins = (!seams.is_empty()).then(|| ScanBins::new(&vol, &tris));
    let mut patches = std::collections::BTreeMap::new();
    let mut active_pairs = Vec::new();
    let widths = if bindings.is_empty() {
        Default::default()
    } else {
        crate::junction::Curves::new(seams, bindings).widths(bindings, blend)
    };
    let mut owner_widths = std::collections::BTreeMap::<usize, f32>::new();
    for (&pair, profile) in &widths {
        for id in [pair.0, pair.1] {
            let w = owner_widths.entry(id).or_default();
            *w = w.max(profile.max);
        }
    }
    for (&(a, b), segments) in seams {
        let profile = widths.get(&(a, b));
        let width = profile.map_or(blend, |p| p.max);
        if width == 0. {
            continue;
        }
        let mut certified = Vec::new();
        for seg in segments {
            let edge = sub(seg.ends[1], seg.ends[0]);
            let count = (sq(edge).sqrt() / h).ceil().max(1.) as usize;
            for j in 0..count {
                let point = add(seg.ends[0], edge, (j as f32 + 0.5) / count as f32);
                let depth = bins.as_mut().unwrap().depth(&vol, &tris, point, seg.inward);
                if depth > 0. {
                    certified.push((point, depth));
                }
            }
        }
        if certified.is_empty() {
            continue;
        }
        active_pairs.push((a, b, certified, profile, width));
        for owner in [a, b] {
            patches.entry(owner).or_insert_with(|| {
                let facets = OwnerFacets::new(&tris, owner);
                let region = vol.region(
                    bounds(facets.ids.iter().map(|&i| tris[i])),
                    owner_widths.get(&owner).copied().unwrap_or(blend) + 3. * h,
                );
                ContactPatch::prepare(
                    &vol,
                    &tris,
                    samples.as_chunks::<10>().0,
                    facets,
                    region,
                    previous.remove(&owner),
                    &mut patch_budget,
                )
            });
        }
    }
    drop(previous);
    if cache_seeds {
        EDIT_SEEDS.with_borrow_mut(|cache| {
            cache.update(&mut vol, &tris, samples.as_chunks::<10>().0, |i| {
                !patches.contains_key(&tris[i].owner)
            })
        });
    } else {
        for (i, t) in tris.iter().enumerate() {
            let triangle_id = i as u32 + 1;
            if !patches.contains_key(&t.owner) {
                vol.seed(t, triangle_id);
            }
        }
    }
    // The globally aligned contact tiles already contain squared distances to
    // their owner's skin. Merge the seeds before either distance extension.
    // A patch outside the persistent cache may still participate in several
    // contacts during this build. Keep up to 16 MiB of its existing guide
    // buffers as temporary nearest-facet tables until all pairs are evaluated.
    let mut scratch_nodes = 4 * 1024 * 1024;
    for (owner, patch) in &mut patches {
        let shared = active_pairs
            .iter()
            .filter(|(a, b, ..)| a == owner || b == owner)
            .nth(1)
            .is_some();
        patch.merge(&mut vol, shared, &mut scratch_nodes);
    }
    bent::bend(&mut vol, &mut events, &tris, guides, &mut bins);
    vol.extend();
    let inverted = sign_distances(&mut vol.dist, &events);
    detail.resolve(&mut vol, &tris, &mut bins);
    let refinement = detail.into_report(h);
    preserve_slits(&mut vol, &tris, seams, guides, ext, bins, &refinement);
    let finish = |volume, winding: Vec<i16>| {
        let folded = if inverted { winding } else { Vec::new() };
        (volume, folded, refinement)
    };
    if active_pairs.is_empty() {
        return finish(vol, events);
    }
    // For a contact pair, measure distance only to each owner's exterior patches.
    // This excludes internal cage caps and prevents collars at ordinary rings.
    let signed = vol.dist.clone();
    let multiple_sheets = guides.iter().any(|g| g.component != guides[0].component);
    // Keep the nearest-facet IDs available to every spatial stencil.
    // Apply the optional shading substitutions after the last spatial query.
    struct GuideChoice {
        voxel: usize,
        facet: u32,
        depth: f32,
        field: f32,
    }
    let mut deferred_guides = Vec::new();
    // Limit guide arbitration to the neighborhood of a certified contact
    // between separate sheets. A distant island must not change another join.
    let mut choices = Vec::new();
    let blocks = vol.dims.map(|n| n.div_ceil(4));
    let mut mixed_contact = Vec::new();
    let component = |owner: &usize| guides[patches[owner].facets.ids[0]].component;
    if multiple_sheets
        && active_pairs.len() > 1
        && active_pairs
            .iter()
            .any(|(a, b, ..)| component(a) != component(b))
    {
        mixed_contact.resize(blocks.iter().product(), 0u32);
        let mut boxes = std::collections::HashSet::new();
        for (pair, (a, b, certified, _, width)) in active_pairs.iter().enumerate() {
            boxes.clear();
            // The low bits mark an independent sheet and a second distinct pair.
            // The upper bits identify repeat samples from this same seam.
            let stamp = ((pair + 1) as u32) << 2;
            let separate = u32::from(component(a) != component(b));
            for &(point, _) in certified {
                // Pair reach extends up to two blend widths from its seeds.
                let [lo, hi] = vol.region([point, point], 2. * width + 3. * h);
                let lo = lo.map(|n| n / 4);
                let hi = hi.map(|n| n / 4);
                if !boxes.insert([lo, hi]) {
                    continue;
                }
                for z in lo[2]..=hi[2] {
                    for y in lo[1]..=hi[1] {
                        let row = (z * blocks[1] + y) * blocks[0];
                        for block in &mut mixed_contact[row + lo[0]..=row + hi[0]] {
                            if *block & !3 != stamp {
                                let overlaps = u32::from(*block != 0) << 1;
                                *block = stamp | (*block & 3) | separate | overlaps;
                            }
                        }
                    }
                }
            }
        }
    }
    // Stay within the accurate part of the sampled exterior distance band.
    let mut fillet_sites = std::collections::HashMap::new();
    for (first, second, certified, profile, blend) in active_pairs {
        let (first_patch, second_patch) = (&patches[&first], &patches[&second]);
        let (al, ah, a) = (&first_patch.lo, &first_patch.hi, &first_patch.field);
        let (bl, bh, b) = (&second_patch.lo, &second_patch.hi, &second_patch.field);
        let (first_facets, second_facets) = (&first_patch.facets, &second_patch.facets);
        let envelope = support_planes(first_facets, second_facets, &tris, guides, h);
        // Two joins may share a long owner. Its cached tile must cover both
        // widths, but the reach solve for each join keeps its own domain.
        let span = |owner, facets: &OwnerFacets, low, high| {
            if owner_widths.get(&owner).is_some_and(|&w| w > blend) {
                vol.region(bounds(facets.ids.iter().map(|&i| tris[i])), blend + 3. * h)
            } else {
                [low, high]
            }
        };
        let [amin, amax] = span(first, first_facets, *al, *ah);
        let [bmin, bmax] = span(second, second_facets, *bl, *bh);
        let lo: [usize; 3] = std::array::from_fn(|i| amin[i].max(bmin[i]));
        let hi: [usize; 3] = std::array::from_fn(|i| amax[i].min(bmax[i]));
        if (0..3).any(|i| hi[i] < lo[i]) {
            continue;
        }
        let size: [usize; 3] = std::array::from_fn(|i| hi[i] - lo[i] + 1);
        let local = |x: usize, y: usize, z: usize| {
            ((z - lo[2]) * size[1] + y - lo[1]) * size[0] + x - lo[0]
        };

        // Only seed around this pair's actual seam. An overlapping third
        // sheet elsewhere cannot activate a collar at an ordinary cage joint.
        let mut reach = vec![0_f32; size.iter().product()];
        let mut visited = vec![false; reach.len()];
        let mut pending = Vec::new();
        for (point, depth) in certified {
            let [start, end] = vol.region([point, point], 3. * h);
            for z in start[2].max(lo[2])..=end[2].min(hi[2]) {
                for y in start[1].max(lo[1])..=end[1].min(hi[1]) {
                    for x in start[0].max(lo[0])..=end[0].min(hi[0]) {
                        let delta = sq(sub(vol.world(x, y, z), point)).sqrt();
                        if delta > 3. * h {
                            continue;
                        }
                        let j = local(x, y, z);
                        // Sample the small physical shoulder at surrounding
                        // nodes even if their centers miss both interior layers.
                        let width = (4. * depth).min(blend) * (1. - delta / (2. * h)).max(0.);
                        reach[j] = reach[j].min(-2. * width);
                        if events[vol.idx(x, y, z)] >= 2 && !visited[j] {
                            visited[j] = true;
                            pending.push([x, y, z]);
                        }
                    }
                }
            }
        }
        // Follow the double interior connected to this certified contact.
        // This preserves wide shoulders while excluding another overlap in
        // the same owner bounds, including contacts between other branches.
        let mut overlap_depth = 0.0_f32;
        while let Some(pos) = pending.pop() {
            let [x, y, z] = pos;
            let i = vol.idx(x, y, z);
            let da = a.dist[a.idx(x - al[0], y - al[1], z - al[2])];
            let db = b.dist[b.idx(x - bl[0], y - bl[1], z - bl[2])];
            if da.max(db) > blend + 2. * h || da.min(db) > signed[i].abs() + 2. * h {
                continue;
            }
            let j = local(x, y, z);
            // Local clearance restoration can deepen the union field before
            // either cap has crossed a grid cell. Only their measured
            // penetration may activate a shoulder of this contact.
            let depth = signed[i].abs().min(da).min(db);
            overlap_depth = overlap_depth.max(depth);
            reach[j] = reach[j].min(-2. * blend.min(4. * depth));
            for axis in 0..3 {
                for offset in [-1_isize, 1] {
                    let mut next = pos;
                    next[axis] = pos[axis].wrapping_add_signed(offset);
                    if next[axis] < lo[axis] || next[axis] > hi[axis] {
                        continue;
                    }
                    let [u, v, w] = next;
                    let k = local(u, v, w);
                    if !visited[k] && events[vol.idx(u, v, w)] >= 2 {
                        visited[k] = true;
                        pending.push(next);
                    }
                }
            }
        }
        Volume::sweep_distances(&mut reach, size, h);
        let fillet_radius = (0.27 * blend / h).min(2.5);
        let fillet = crate::contact_fillet::influence(overlap_depth / h, fillet_radius);
        for z in lo[2]..=hi[2] {
            for y in lo[1]..=hi[1] {
                for x in lo[0]..=hi[0] {
                    let reach_width = -reach[local(x, y, z)];
                    if reach_width <= 0. {
                        continue;
                    }
                    let local_width = profile.map_or(blend, |p| p.at(vol.world(x, y, z)));
                    let width = local_width.min(reach_width);
                    if width <= 0. {
                        continue;
                    }
                    let i = vol.idx(x, y, z);
                    let da = a.dist[a.idx(x - al[0], y - al[1], z - al[2])];
                    let db = b.dist[b.idx(x - bl[0], y - bl[1], z - bl[2])];
                    let margin = width - (da - db).abs();
                    if margin <= 0. {
                        continue;
                    }
                    let p = vol.world(x, y, z);
                    let ai = first_patch.closest(&tris, &vol, [x, y, z]);
                    let bi = second_patch.closest(&tris, &vol, [x, y, z]);
                    if ai == usize::MAX || bi == usize::MAX {
                        continue;
                    }
                    let ta = &tris[ai];
                    let tb = &tris[bi];
                    // Joined curved charts use their outward facet normals for
                    // continuity across the cage. Distinct shells and flat contact
                    // features use their exact closest-point gradients.
                    let feature_blend = guides[ai].component != guides[bi].component
                        || (guides[ai].planar && guides[bi].planar);
                    let (da, na) = if feature_blend {
                        ta.distance_and_normal(p, events[i] == 0)
                    } else {
                        (da, ta.n)
                    };
                    let (db, nb) = if feature_blend {
                        tb.distance_and_normal(p, events[i] == 0)
                    } else {
                        (db, tb.n)
                    };
                    let competing = !mixed_contact.is_empty()
                        && mixed_contact[(z / 4 * blocks[1] + y / 4) * blocks[0] + x / 4] & 3 == 3;
                    let pair_width = width;
                    let mut replacement = None;
                    let mut width = width;
                    // Coplanar, equally oriented skins already meet smoothly.
                    // A full smooth-min width there grows a cuff of blend/4.
                    let t = (1. - dot(na, nb)).clamp(0., 1.);
                    let weight = t * t * (3. - 2. * t);
                    width *= weight;
                    if weight < 0.5 && events[i] > 0 {
                        // Under two nearly parallel skins, use the outer skin's
                        // normal even if the node is nearer the buried one.
                        let inside_a = dot(sub(p, ta.p[0]), ta.n) < 0.;
                        let inside_b = dot(sub(p, tb.p[0]), tb.n) < 0.;
                        if inside_a && (!inside_b || da > db) && da >= -signed[i] {
                            replacement = Some((ai as u32 + 1, da));
                        } else if inside_b
                            && db >= -signed[i]
                            && !(competing && inside_a && da == db)
                        {
                            replacement = Some((bi as u32 + 1, db));
                        }
                    }
                    // Clearance reconstruction can explicitly open air at an
                    // interior-winding node. Signed cap depth is unreliable
                    // there, especially with a third sheet approaching the pair.
                    let restored_air = events[i] > 0 && signed[i] > 0.;
                    let signed_weight = if feature_blend || restored_air {
                        0.
                    } else if multiple_sheets {
                        vol.signed_pair_weight(
                            [x, y, z],
                            p,
                            guides[ai].component,
                            da.min(db),
                            &tris,
                            guides,
                        )
                    } else {
                        1.
                    };
                    let unsigned_shift = || {
                        let k = (width - (da - db).abs()).max(0.);
                        if k > 0. {
                            (k * k / (4. * width) - (da.min(db) - signed[i].abs()).max(0.)).max(0.)
                        } else {
                            0.
                        }
                    };
                    let (correction, normal_mix) = if signed_weight == 0. {
                        (unsigned_shift(), 0.)
                    } else {
                        // The nearest triangle of the union can be a buried cap.
                        // Combine the two signed patches to recover exterior depth.
                        // A patch ends at its owner boundary, so its unsigned
                        // distance to a rim is not a valid interior depth.
                        let local_distance = |d: f32, tri: &Triangle| {
                            let plane = dot(sub(p, tri.p[0]), tri.n);
                            if events[i] >= 2 || (events[i] != 0 && plane < 0.) {
                                plane.min(0.).max(-d)
                            } else {
                                d
                            }
                        };
                        let sa = local_distance(da, ta);
                        let sb = local_distance(db, tb);
                        let separation = (sa - sb).abs();
                        let k = (width - separation).max(0.);
                        let rounding = if k > 0. { k * k / (4. * width) } else { 0. };
                        let shift = (signed[i] - (sa.min(sb) - rounding)).clamp(0., reach_width);
                        // Around the crossing, either buried chart can win the
                        // nearest-guide test. Use the resolved field normal over
                        // the support of its central-difference stencil.
                        let u = (1. - separation / (0.5 * width + 2. * h)).clamp(0., 1.);
                        let mix = u * u * (3. - 2. * u) * (reach_width / h).min(1.);
                        // The finite pair tile ends where the unsigned-distance
                        // margin vanishes. Fade the signed repair through its last
                        // voxel so a drifting cap cannot pop across that boundary.
                        let v = (margin / pair_width.min(h)).min(1.);
                        let taper = v * v * (3. - 2. * v);
                        let mut shift = shift * taper;
                        if signed_weight < 1. {
                            let base = unsigned_shift();
                            shift = base + signed_weight * (shift - base);
                        }
                        (shift, mix * taper * signed_weight)
                    };
                    let outside = envelope
                        .iter()
                        .map(|&(q, n)| dot(n, sub(p, q)))
                        .fold(-FAR, f32::max);
                    let proposed = (signed[i] - correction).max(outside.min(signed[i]));
                    let previous = vol.dist[i];
                    let accepted =
                        proposed < previous || (proposed == previous && correction == 0.);
                    if accepted {
                        vol.dist[i] = proposed;
                        let (fillet, fillet_radius) = if local_width == blend {
                            (fillet, fillet_radius)
                        } else {
                            let r = (0.27 * local_width / h).min(2.5);
                            (crate::contact_fillet::influence(overlap_depth / h, r), r)
                        };
                        if !feature_blend
                            && fillet > 0.
                            && correction > 0.
                            && signed[i].abs() < 2. * h
                        {
                            fillet_sites.insert(
                                i,
                                (
                                    fillet * (correction / (0.15 * h)).min(1.),
                                    outside.min(signed[i]),
                                    fillet_radius,
                                ),
                            );
                        } else if !fillet_sites.is_empty() {
                            fillet_sites.remove(&i);
                        }
                    }
                    // Several contacts can produce the same minimum. Give each
                    // winning contact its say in shading, including a positive
                    // correction that ties a previous contact's rounded field.
                    if accepted || (competing && proposed == previous && proposed < signed[i]) {
                        let altered =
                            ((correction * (4. / h)).max(normal_mix).min(1.) * 255.) as u32;
                        let mut guide = vol.guide[i] & 0x00ff_ffff;
                        let altered = if competing && proposed == previous {
                            altered.max(vol.guide[i] >> 24)
                        } else {
                            altered
                        };
                        if let Some((id, depth)) = replacement {
                            if competing {
                                choices.push(GuideChoice {
                                    voxel: i,
                                    facet: id,
                                    depth,
                                    field: proposed,
                                });
                            } else if multiple_sheets {
                                deferred_guides.push((i, id));
                            } else {
                                guide = id;
                            }
                        }
                        vol.guide[i] = guide | (altered << 24);
                    }
                }
            }
        }
    }
    // A sole pair writes each voxel at most once. At a multi-contact node,
    // choose the outermost guide among contacts owning the final field value.
    // If two distinct facets are exactly as far out, keep the original guide.
    for (i, id) in deferred_guides {
        vol.guide[i] = id | (vol.guide[i] & 0xff00_0000);
    }
    choices.sort_unstable_by_key(|choice| choice.voxel);
    for group in choices.chunk_by(|a, b| a.voxel == b.voxel) {
        let i = group[0].voxel;
        let mut depth = -1.;
        let mut facet = 0;
        for choice in group {
            if choice.field != vol.dist[i] {
                continue;
            }
            if choice.depth > depth {
                depth = choice.depth;
                facet = choice.facet;
            } else if choice.depth == depth && facet != choice.facet {
                facet = 0;
            }
        }
        if facet != 0 {
            vol.guide[i] = facet | (vol.guide[i] & 0xff00_0000);
        }
    }
    let mut by_radius =
        std::collections::BTreeMap::<u32, std::collections::HashMap<usize, (f32, f32)>>::new();
    for (index, (strength, floor, radius)) in fillet_sites {
        by_radius
            .entry(radius.to_bits())
            .or_default()
            .insert(index, (strength, floor));
    }
    for (bits, sites) in by_radius {
        crate::contact_fillet::apply(&mut vol, &signed, sites, f32::from_bits(bits));
    }
    if pass.editing() {
        patches.retain(|_, p| p.persistent());
        CONTACT_PATCHES.set(patches);
    }
    finish(vol, events)
}

#[cfg(test)]
mod seed_tests {
    use super::*;

    #[test]
    fn contact_owners_leave_and_rejoin_the_global_seeds() {
        // Coplanar triangles on different owners tie at every shared sample.
        let mut rows = [[0., 0., 0., 0., 1., 0., 0., 0., 1., 0.]; 3];
        rows[1][0] = 1.;
        rows[2][0] = 2.;
        let mut cache = SeedCache::default();
        for (excluded, shift) in [(3, 0.), (0, 0.), (1, 0.), (1, 0.12), (2, 0.12), (3, 0.)] {
            rows[1][3] = shift;
            let tris: Vec<_> = rows.iter().map(Triangle::new).collect();
            let mut reference = Volume::new([-0.2; 3], 0.1, [16; 3]);
            let mut edited = Volume::new(reference.origin, reference.h, reference.dims);
            for (i, t) in tris.iter().enumerate().filter(|(_, t)| t.owner != excluded) {
                reference.seed(t, i as u32 + 1);
            }
            cache.update(&mut edited, &tris, &rows, |i| tris[i].owner != excluded);
            assert_eq!(edited.guide, reference.guide);
            assert_eq!(edited.dist, reference.dist);
        }
    }

    #[test]
    fn winding_reuses_exact_crossings_at_different_depths() {
        let vol = Volume::new([-1.; 3], 0.1, [36, 36, 90]);
        let mut tris = Vec::new();
        for layer in 1..=6 {
            let z = layer as f32;
            for mut p in [
                [[0., 0., z], [1., 0., z], [1., 1., z]],
                [[0., 0., z], [1., 1., z], [0., 1., z]],
            ] {
                if layer % 2 == 0 {
                    p.swap(1, 2);
                }
                let mut row = [0.; 10];
                row[1..].copy_from_slice(p.as_flattened());
                tris.push(Triangle::new(&row));
            }
        }
        // Four crossings fit in the ray cache. Six need the full scan.
        for count in [8, 12] {
            let tris = &tris[..count];
            let mut bins = ScanBins::new(&vol, tris);
            for x in [0., 0.5, 0.5_f32.next_up(), 1.] {
                for z in [5.9, 1., 1_f32.next_up(), 3.5, 2., 0.9] {
                    let at = [x, 0.5, z];
                    let expected = tris
                        .iter()
                        .filter_map(|t| {
                            (t.crossing(x, 0.5)? < z).then_some(i32::from(t.winding_step()))
                        })
                        .sum::<i32>();
                    assert_eq!(bins.winding(&vol, tris, at), expected);
                }
            }
        }
    }

    // What the two column tests below share: closed surfaces made of facets, the turn worked
    // out on its own, and columns crossed one at a time.
    fn facet(p: [V; 3]) -> Triangle {
        let mut row = [0.; 10];
        row[1..].copy_from_slice(p.as_flattened());
        Triangle::new(&row)
    }
    // Two fans, from `low` below and `high` above, round the same `ring`: closed, outward.
    fn closed(low: V, ring: &[V], high: V) -> Vec<Triangle> {
        (0..ring.len())
            .flat_map(|i| {
                let (a, b) = (ring[i], ring[(i + 1) % ring.len()]);
                [facet([low, b, a]), facet([high, a, b])]
            })
            .collect()
    }
    // The turn from `l` to `r` to `p` as near as float64 holds it, worked out here on its own:
    // its six products of float32 values, each exact in float64, added with every rounding
    // kept as a further part, and the parts then added smallest first.
    fn true_turn(l: [f32; 2], r: [f32; 2], p: [f32; 2]) -> f64 {
        let [lx, ly, rx, ry, x, y] = [l[0], l[1], r[0], r[1], p[0], p[1]].map(f64::from);
        let terms = [rx * y, -(rx * ly), -(lx * y), -(ry * x), ry * lx, ly * x];
        let mut parts = [0.; 6];
        for (n, term) in terms.into_iter().enumerate() {
            let mut carried = term;
            for part in &mut parts[..n] {
                let total = carried + *part;
                let back = total - carried;
                *part = (carried - (total - back)) + (*part - back);
                carried = total;
            }
            parts[n] = carried;
        }
        parts.into_iter().sum()
    }
    // The facing as float64 sums it from the first corner, and the size of its two products.
    fn summed(c: [[f32; 2]; 3]) -> (f64, f64) {
        let [a, b, c] = c.map(|p| p.map(f64::from));
        let (u, v) = ([b[0] - a[0], b[1] - a[1]], [c[0] - a[0], c[1] - a[1]]);
        (
            u[0] * v[1] - u[1] * v[0],
            (u[0] * v[1]).abs() + (u[1] * v[0]).abs(),
        )
    }
    // Columns crossed one at a time, each through a grid one column wide moved to it (so every
    // facet lies in the one bin of a fan's ScanBins): what is amiss, by kind, and the first.
    struct Columns {
        vol: Volume,
        events: Vec<i16>,
        // The steps of the column's true crossings, node by node, as mark_crossings places them.
        truth: Vec<i32>,
        crossed: usize,
        // Crossings on facets whose facing float64 sums to nothing (unread) or the other way
        // (against); the right way, but within its rounding of nothing (unsure); and past
        // that, but within 2^20 times its rounding (rough).
        unread: usize,
        against: usize,
        unsure: usize,
        rough: usize,
        // The furthest a crossing lies from where the column truly meets its facet, in facet
        // heights.
        worst: f64,
        faults: std::collections::BTreeMap<&'static str, usize>,
        first: Option<String>,
    }
    impl Columns {
        // A column of 65 nodes 1/16 apart, from 2 below nothing to 2 above.
        fn new() -> Self {
            Self {
                vol: Volume::new([0., 0., -2.], 1. / 16., [1, 1, 65]),
                events: vec![0; 65],
                truth: vec![0; 65],
                crossed: 0,
                unread: 0,
                against: 0,
                unsure: 0,
                rough: 0,
                worst: 0.,
                faults: Default::default(),
                first: None,
            }
        }
        fn fan(&mut self, tris: &[Triangle], at: &[[f32; 2]], case: (&str, usize)) {
            let mut bins = ScanBins::new(&self.vol, tris);
            for &q in at {
                self.cross(tris, &mut bins, q, case);
            }
        }
        fn cross(
            &mut self,
            tris: &[Triangle],
            bins: &mut ScanBins,
            q: [f32; 2],
            case: (&str, usize),
        ) {
            self.crossed += 1;
            if let Some(fault) = self.amiss(tris, bins, q) {
                *self.faults.entry(fault).or_default() += 1;
                self.first
                    .get_or_insert_with(|| format!("{fault}: {} {}, at {q:?}", case.0, case.1));
            }
        }
        fn amiss(
            &mut self,
            tris: &[Triangle],
            bins: &mut ScanBins,
            q: [f32; 2],
        ) -> Option<&'static str> {
            let vol = &mut self.vol;
            vol.origin = [q[0], q[1], vol.origin[2]];
            self.events.fill(0);
            self.truth.fill(0);
            let (mut low, mut high, mut placed) = (f32::MAX, f32::MIN, None);
            for t in tris {
                vol.mark_crossings(t, &mut self.events, 1);
                let z = t.p.map(|p| p[2]);
                let (bottom, top) = (z[0].min(z[1]).min(z[2]), z[0].max(z[1]).max(z[2]));
                (low, high) = (low.min(bottom), high.max(top));
                let Some(height) = t.crossing(q[0], q[1]) else {
                    continue;
                };
                if !(bottom..=top).contains(&height) {
                    placed = placed.or(Some("a crossing beyond its facet's heights"));
                }
                let c = t.p.map(|p| [p[0], p[1]]);
                let facing = turn(c[0], c[1], c[2]);
                // Where the column truly meets the facet: its corners' heights, each weighed by
                // the turn from the other two corners to the column.
                let w = [
                    true_turn(c[1], c[2], q),
                    true_turn(c[2], c[0], q),
                    true_turn(c[0], c[1], q),
                ];
                let truth =
                    (0..3).map(|i| w[i] * f64::from(z[i])).sum::<f64>() / w.iter().sum::<f64>();
                let out = (f64::from(height) - truth).abs();
                self.worst = self.worst.max(out / f64::from(top - bottom));
                if out > 1e-4 * f64::from(top - bottom) + 1e-6 {
                    placed = placed.or(Some("a crossing away from where it meets its facet"));
                }
                // In going up through a facet that faces down, out through one facing up.
                let k = ((truth as f32 - vol.origin[2]) / vol.h).ceil() as usize;
                if k < self.truth.len() {
                    self.truth[k] += if facing < 0. { 1 } else { -1 };
                }
                // The facet's facing as float64 sums it, against the margin turn() needs.
                let (nz, size) = summed(c);
                let margin = 4. * f64::EPSILON * size;
                if nz == 0. {
                    self.unread += 1;
                } else if (nz > 0.) != (facing > 0.) {
                    self.against += 1;
                } else if nz.abs() <= margin {
                    self.unsure += 1;
                } else if nz.abs() <= margin * 2f64.powi(20) {
                    self.rough += 1;
                }
            }
            let (mut level, mut exact, mut beyond, mut far) = (0, 0, false, false);
            for (k, &event) in self.events.iter().enumerate() {
                level += i32::from(event);
                exact += self.truth[k];
                let p = vol.world(0, 0, k);
                beyond |= level != 0 && (p[2] < low - vol.h || p[2] > high + vol.h);
                if (level > 0) != (exact > 0) && !far {
                    let near = tris.iter().map(|t| t.distance2(p)).fold(f32::MAX, f32::min);
                    far = near >= (0.1 * vol.h).powi(2);
                }
            }
            let above = bins.winding(vol, tris, [q[0], q[1], high + 0.25]);
            if level != 0 {
                Some("uneven as build adds it up")
            } else if beyond {
                Some("inside off the surface")
            } else if above != 0 {
                Some("uneven as the contact search adds it up")
            } else if far {
                Some("a node on the wrong side a tenth of a step or more from the surface")
            } else {
                placed
            }
        }
    }

    // A closed surface is crossed going in as often as coming out up any column, so its crossings
    // there add to nothing. Census pose 157 (scripts/cage-census.mjs: a Needle with a cell
    // squeezed) puts the pole of the Needle's base a rounding's width off the axis (x = -2^-58),
    // among corners a tenth of a unit out; the column up the axis met two of the base's facets,
    // in twice and out once, so it stayed inside up to the grid's end, the surface the page
    // exports was open there, and the export stopped ("Mesh must be closed") at every Detail.
    // Here that base, closed by a pole above it, then random double fans whose poles lie off the
    // axis by from 2^-30 to 2^-79, crossed up the axis, up their poles, and up columns on their
    // edges, or a rounding's width beside them. Then double fans with two neighbouring corners of
    // the ring in line with the axis (the second the first times -1/2, -2, -1/4 or -1) and poles
    // from 2^-30 to 2^-90 off it, crossed up the axis and the poles and a float32 step to either
    // side: a facet from a pole to that pair stands all but upright, and its facing summed in
    // float64 comes to nothing, or near it, where turn() finds which way it faces. Then such
    // fans with the pair on the diagonal, crossed up it 1/32 apart in x and y (half a step): a
    // column there runs along the edge that two of those facets share, one from each pole, and
    // must meet both at one height. Then facets from a far corner to two near the axis, from
    // 2^-56 to 2^-49 out (the shape of the one the final review met): the first 500 whose facing
    // float64 sums the other way, each closed by an apex into a tetrahedron and crossed up its
    // corners and the middle of its near pair.
    // Each column is crossed as build crosses it (mark_crossings, then added up from the bottom)
    // and as the contact search does (ScanBins::winding). Each crossing must lie within its
    // facet's own heights, and within a ten-thousandth of that height of where the column truly
    // meets the facet (its corners' heights weighed by turns worked out here on their own); and
    // no node may lie on the wrong side of the surface those true crossings make, a tenth of a
    // step or more from it.
    // Seen failing (counting crossing() itself): with the determinant summed in float64 from the
    // edge's lower end, as it was (the Needle's axis adds to 1, and 742 of 322,050 other columns
    // do not add to nothing). Summed in float64 from the column it passes here: the test of the
    // turn below fails it.
    // Seen failing with the facing summed in float64, as it was: of 495,551 columns, 21,799
    // uneven as build adds them up, 16 inside off the surface, 177 with a node on the wrong side,
    // 613 with a crossing beyond its facet's heights and 7,617 with one away from where it meets
    // its facet (each column counted once, under the first of those it shows). With the facing
    // from turn() and the middle of the facet's heights where float64 sums its facing to nothing
    // or the other way, as first cured: 2,231 with a node on the wrong side and 30,317 with a
    // crossing away, by up to all but the facet's whole height. And on the wrong cures, each made
    // on the band as it is now, judged from each of a facet's corners (the needle test below):
    // the corners' weights only where float64 sums the facing to nothing or the other way (161
    // with a node on the wrong side, 10,596 with a crossing away), or within turn()'s own margin
    // (6,777 away, by up to 7e-2 of the facet's height), or within 2^8 times that margin (191
    // away, by up to 4e-4); the weights from turn()'s values, float64's sum wherever its sign is
    // sure (5,280 away); the middle of the facet's heights where the corners are weighed (4,547
    // and 46,531); each corner weighed by the turn of an edge from it, not of the edge across
    // (6,078 and 45,129); facets float64 sums the other way still read from float64 (81 and
    // 378); a facet whose upright part is set to nothing passed over, as one whose facing
    // float64 summed to nothing was (38,446 uneven as build adds them up); the step still from
    // float64, in both places or in mark_crossings alone (31,244 uneven as build adds them up),
    // or ScanBins::winding left on float64 (31,244 uneven as the contact search adds them up).
    // The fans alone meet no facet whose facing float64 sums the other way (0 crossings without
    // the tetrahedra), so on them the wrong cure that still reads such facets from float64
    // passes: the tetrahedra are what catch it, and the count of their crossings asked for
    // below keeps them reaching it.
    // Not seen failing here: the corners' weights only within 2^10 times turn()'s margin (the
    // furthest crossing lies 9e-5 of its facet's height out, within the ten-thousandth allowed;
    // while the band was judged from the first corner alone it failed, 55 away by up to 3e-4,
    // and the needle test below fails it by the slopes kept); and the height with no bound to
    // the facet's heights (no crossing here strays beyond them without it; in the needle test
    // below 4 do).
    #[test]
    fn a_closed_surface_is_crossed_evenly_up_columns_by_a_corner_off_the_axis() {
        let mut columns = Columns::new();

        let (r, d) = (0.099_562_295, 0.096_912_53);
        let (side, corner) = (-0.599_306_7, -0.588_853);
        let base = [
            [r, 0., side],
            [d, d, corner],
            [0., r, side],
            [-d, d, corner],
            [-r, 0., side],
            [-d, -d, corner],
            [0., -r, side],
            [d, -d, corner],
        ];
        let low = [-(2f32.powi(-58)), 0., -0.609_918_8];
        let needle = closed(low, &base, [0., 0., 1.384_721_2]);
        columns.fan(&needle, &[[0., 0.]], ("the Needle's base", 0));

        let mut state = 0x9e37_79b9_7f4a_7c15_u64;
        let mut random = move || {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            (state >> 11) as f64 / (1u64 << 53) as f64
        };
        for case in 0..3000 {
            let off = |random: &mut dyn FnMut() -> f64| {
                if random() < 0.25 {
                    return 0.;
                }
                let sign = if random() < 0.5 { -1. } else { 1. };
                (sign * 2f64.powi(-30 - (random() * 50.) as i32)) as f32
            };
            let low = [off(&mut random), off(&mut random), -1.];
            let high = [off(&mut random), off(&mut random), 1.];
            // Half the rings even, as a symmetric cage's are (exact zeros, equal coordinates),
            // half uneven.
            let even = case % 2 == 0;
            let count = if even {
                4 << (case / 2 % 2)
            } else {
                3 + (random() * 6.) as usize
            };
            let ring: Vec<V> = (0..count)
                .map(|k| {
                    let reach = 0.01 + random();
                    let angle = if even {
                        k as f64 / count as f64
                    } else {
                        (k as f64 + 0.8 * random()) / count as f64
                    };
                    let (sin, cos) = (std::f64::consts::TAU * angle).sin_cos();
                    let exact = |v: f64| {
                        if v.abs() < 1e-9 {
                            0.
                        } else {
                            (reach * v) as f32
                        }
                    };
                    [exact(cos), exact(sin), (random() - 0.5) as f32]
                })
                .collect();
            let tris = closed(low, &ring, high);
            let mut at = vec![[0., 0.], [low[0], low[1]], [high[0], high[1]], [low[0], 0.]];
            for pole in [low, high] {
                for c in &ring {
                    for t in [0.5, 0.25, 1e-3] {
                        let on = |a: usize| {
                            (f64::from(pole[a]) + t * (f64::from(c[a]) - f64::from(pole[a]))) as f32
                        };
                        let (x, y) = (on(0), on(1));
                        at.extend([[x, y], [x.next_up(), y], [x.next_down(), y]]);
                    }
                }
            }
            columns.fan(&tris, &at, ("random fan", case));
        }

        let mut state = 0x2f69_3b1c_8a1d_e5c3_u64;
        let mut random = move || {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            (state >> 11) as f64 / (1u64 << 53) as f64
        };
        for case in 0..3000 {
            let mut off = || {
                if random() < 0.25 {
                    return 0.;
                }
                let sign = if random() < 0.5 { -1. } else { 1. };
                (sign * 2f64.powi(-30 - (random() * 61.) as i32)) as f32
            };
            let low = [off(), off(), -1.];
            let high = [off(), off(), 1.];
            let count = 3 + (random() * 6.) as usize;
            let mut ring: Vec<V> = (0..count)
                .map(|k| {
                    let reach = 0.01 + random();
                    let angle = (k as f64 + 0.8 * random()) / count as f64;
                    let (sin, cos) = (std::f64::consts::TAU * angle).sin_cos();
                    [
                        (reach * cos) as f32,
                        (reach * sin) as f32,
                        (random() - 0.5) as f32,
                    ]
                })
                .collect();
            let k = (random() * count as f64) as usize;
            let times = [-0.5, -2., -0.25, -1.][(random() * 4.) as usize];
            let next = (k + 1) % count;
            ring[next] = [ring[k][0] * times, ring[k][1] * times, ring[next][2]];
            let tris = closed(low, &ring, high);
            let at: Vec<[f32; 2]> = [[0., 0.], [low[0], low[1]], [high[0], high[1]]]
                .into_iter()
                .flat_map(|[x, y]| {
                    [
                        [x, y],
                        [x.next_up(), y],
                        [x.next_down(), y],
                        [x, y.next_up()],
                        [x, y.next_down()],
                    ]
                })
                .collect();
            columns.fan(&tris, &at, ("fan with a pair in line", case));
        }

        let mut state = 0x6a09_e667_f3bc_c908_u64;
        let mut random = move || {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            (state >> 11) as f64 / (1u64 << 53) as f64
        };
        for case in 0..2000 {
            let mut off = || {
                if random() < 0.25 {
                    return 0.;
                }
                let size = 2f64.powi(-30 - (random() * 61.) as i32);
                (if random() < 0.5 { -size } else { size }) as f32
            };
            let low = [off(), off(), -1.];
            let high = [off(), off(), 1.];
            let count = 3 + (random() * 6.) as usize;
            let mut ring: Vec<V> = (0..count)
                .map(|k| {
                    let reach = 0.01 + random();
                    let angle = (k as f64 + 0.8 * random()) / count as f64;
                    let (sin, cos) = (std::f64::consts::TAU * angle).sin_cos();
                    [
                        (reach * cos) as f32,
                        (reach * sin) as f32,
                        (random() - 0.5) as f32,
                    ]
                })
                .collect();
            let k = (random() * count as f64) as usize;
            let reach = (0.05 + 0.4 * random()) as f32;
            let s = if random() < 0.5 { reach } else { -reach };
            let times = [-0.5, -2., -0.25, -1.][(random() * 4.) as usize];
            let next = (k + 1) % count;
            ring[k] = [s, s, ring[k][2]];
            ring[next] = [s * times, s * times, ring[next][2]];
            let tris = closed(low, &ring, high);
            let at: Vec<[f32; 2]> = (-31..=31).map(|i| [i as f32 / 32.; 2]).collect();
            columns.fan(&tris, &at, ("fan with a pair on the diagonal", case));
        }

        let mut state = 0x510e_527f_ade6_82d1_u64;
        let mut random = move || {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            (state >> 11) as f64 / (1u64 << 53) as f64
        };
        let (mut tried, mut found) = (0, 0);
        while found < 500 && tried < 1_000_000 {
            tried += 1;
            let mut far = || {
                let size = 10f64.powf(-random());
                (if random() < 0.5 { -size } else { size }) as f32
            };
            let (a, d) = ([far(), far()], [far(), far()]);
            let mut near = || {
                let size = 2f64.powi(-50 - (random() * 7.) as i32) * (1. + random());
                (if random() < 0.5 { -size } else { size }) as f32
            };
            let (b, c) = ([near(), near()], [near(), near()]);
            let (nz, _) = summed([a, b, c]);
            if nz == 0. || (nz > 0.) == (turn(a, b, c) > 0.) {
                continue;
            }
            found += 1;
            let mut z = || (random() - 0.5) as f32;
            let [a, b, c, d] = [a, b, c, d].map(|p| [p[0], p[1], z()]);
            let tetrahedron = [
                facet([a, b, c]),
                facet([a, c, d]),
                facet([a, d, b]),
                facet([b, d, c]),
            ];
            let middle = |k: usize| ((f64::from(b[k]) + f64::from(c[k])) / 2.) as f32;
            let at = [a, b, c, d].map(|p| [p[0], p[1]]);
            let at = [at[0], at[1], at[2], at[3], [middle(0), middle(1)]];
            columns.fan(
                &tetrahedron,
                &at,
                ("facet float64 sums the other way", found),
            );
        }
        assert_eq!(
            found, 500,
            "facets float64 sums the other way, in {tried} tried"
        );
        let Columns {
            crossed,
            unread,
            against,
            unsure,
            rough,
            worst,
            faults,
            first,
            ..
        } = columns;
        // Nothing amiss, and the columns met many facets of each kind whose facing float64 sums to
        // all but nothing (as now: 26,123, 528, 3,693 and 30,480 crossings).
        assert!(
            faults.is_empty()
                && unread > 20_000
                && against > 400
                && unsure > 3_000
                && rough > 25_000,
            "{faults:?} in {crossed} columns; the first: {first:?}; crossings on facets whose \
             facing float64 sums to nothing {unread}, the other way {against}, the right way \
             within its rounding {unsure}, within 2^20 times its rounding {rough}; the furthest a \
             crossing lies from where it meets its facet {worst:.3e} of the facet's height"
        );
    }

    // A needle: a facet with two corners all but together and the third far off, here out along
    // the grid's diagonal, where columns of nodes run up through it. Seen from its far corner,
    // the upright part of its normal comes to all but nothing as float64 sums it. Seen from a
    // corner at its short end it does not, yet the slope summed from there is no better: a
    // height read from it was out by up to the needle's whole height. The band was judged from
    // the first corner alone, so a needle was read right or wrong by the order of its corners
    // (seen in made-up shapes only). It is judged from each corner in turn now (Triangle::new).
    // Here 600 needles from by the axis out along the diagonal, their near corners from 2^-20 to
    // 2^-70 out on either side of it, half of them only a few float32 steps off it, each closed
    // into a tetrahedron by a corner well off the diagonal and wound outward. Each is crossed
    // three times, the needle's far corner coming first, second and last, up the diagonal 1/32
    // apart in x and y, and every column is held to all that the column test above asks of its
    // own. And each facet must keep the slope float64 sums from its first corner, to the bit,
    // its upright part set to nothing just where the sum from one of its corners is all but
    // nothing (worked out here on its own): the band may take in no facet it should not, and
    // miss none.
    // Seen failing with the band judged from the first corner alone, as it was: of 55,800
    // columns, 2,471 with a crossing away from where it meets its facet, by up to all but the
    // needle's whole height, and 478 with a node on the wrong side.
    // And on wrong cures. The band judged from the first two corners only (1,243 with a crossing
    // away and 234 with a node on the wrong side), from the first and the last (1,228 and 244),
    // or from the second and the last (900 and 32; the column test above fails it too, 378 and
    // 81); taken only where every corner says so (3,371 and 510; the column test too); each
    // corner's sum held against the first corner's products (1,498 and 86); the band within
    // turn()'s own margin (1,468 and 1), within 2^5 times it (651 away) or 2^8 times it (32
    // away). Failing only by the slopes kept, every height read right: the band within 2^10
    // times that margin or 2^15 times (6,411 and 6,720 of the 7,200 slopes as they must be), or
    // 2^30 times (5,844); the band's differences taken in float32 (6,567); every facet's corners
    // weighed, or the corners not turned as the band is judged, which comes to the same
    // (1,767); the slope summed from the last corner (2,286).
    // The column test's own wrong cures fail here too, all but the one that reads a facet
    // float64 sums the other way from float64. And the one that test cannot catch fails here:
    // without the height's bound to the facet's heights, 4 crossings lie beyond them.
    // Not caught, by either test: the band judged from the one corner whose two products are
    // largest (a needle's far corner), which picks out the same facets here.
    #[test]
    fn a_needle_is_crossed_alike_whichever_of_its_corners_comes_first() {
        // Whether the facet's upright part is all but nothing as float64 sums it from corner `r`:
        // the band as Triangle::new judges it from one corner, worked out here on its own.
        fn all_but_nothing(t: &Triangle, r: usize) -> bool {
            let (sum, size) = summed([0, 1, 2].map(|k| {
                let p = t.p[(r + k) % 3];
                [p[0], p[1]]
            }));
            sum.abs() <= 2f64.powi(-30) * size
        }
        // The facet's normal as float64 sums it from the first corner.
        fn slope(t: &Triangle) -> [f64; 3] {
            let a = t.p[0].map(f64::from);
            let u: [f64; 3] = std::array::from_fn(|k| f64::from(t.p[1][k]) - a[k]);
            let v: [f64; 3] = std::array::from_fn(|k| f64::from(t.p[2][k]) - a[k]);
            [
                u[1] * v[2] - u[2] * v[1],
                u[2] * v[0] - u[0] * v[2],
                u[0] * v[1] - u[1] * v[0],
            ]
        }
        // From 2^-20 to 2^-70 off nothing, either way.
        fn tiny(random: &mut dyn FnMut() -> f64) -> f32 {
            let size = 2f64.powi(-20 - (random() * 51.) as i32) * (1. + random());
            (if random() < 0.5 { -size } else { size }) as f32
        }
        // A corner by the axis: half the time only a few float32 steps off the diagonal.
        fn near(random: &mut dyn FnMut() -> f64) -> [f32; 2] {
            let x = tiny(random);
            if random() < 0.5 {
                return [x, tiny(random)];
            }
            let mut y = x;
            for _ in 0..1 + (random() * 3.) as usize {
                y = if random() < 0.5 {
                    y.next_up()
                } else {
                    y.next_down()
                };
            }
            [x, y]
        }
        const NEEDLES: usize = 600;
        let mut columns = Columns::new();
        let mut state = 0xcbbb_9d5d_c105_9ed8_u64;
        let mut random = move || {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            (state >> 11) as f64 / (1u64 << 53) as f64
        };
        // How far a corner lies off the diagonal.
        let across = |p: [f32; 2]| f64::from(p[1]) - f64::from(p[0]);
        let at: Vec<[f32; 2]> = (-15..=15).map(|i| [i as f32 / 32.; 2]).collect();
        // Crossings on needles whose upright part is all but nothing seen from their first corner
        // (first), only from a later one (later) and from none (clear); and the facets whose
        // slope is kept, or set aside, as it must be.
        let (mut first_corner, mut later, mut clear, mut kept) = (0, 0, 0, 0);
        for case in 0..NEEDLES {
            let (b, c) = loop {
                let (b, c) = (near(&mut random), near(&mut random));
                if across(b) * across(c) < 0. {
                    break (b, c);
                }
            };
            let reach = (0.05 + 0.4 * random()) as f32;
            let s = if random() < 0.5 { reach } else { -reach };
            let a = loop {
                let a = [
                    (random() * 0.9 - 0.45) as f32,
                    (random() * 0.9 - 0.45) as f32,
                ];
                if across(a).abs() > 0.05 {
                    break a;
                }
            };
            let mut z = || (random() - 0.5) as f32;
            let [a, mut b, mut c, d] = [a, b, c, [s, s]].map(|p| [p[0], p[1], z()]);
            // Wound outward, so that a column's count is above nothing between its crossings,
            // and a node on the wrong side shows.
            let [u, v, w] = [b, c, d].map(|p| [0, 1, 2].map(|k| f64::from(p[k]) - f64::from(a[k])));
            let inward = u[0] * (v[1] * w[2] - v[2] * w[1])
                + u[1] * (v[2] * w[0] - v[0] * w[2])
                + u[2] * (v[0] * w[1] - v[1] * w[0]);
            if inward > 0. {
                std::mem::swap(&mut b, &mut c);
            }
            for turned in 0..3 {
                let mut needle = [b, d, c];
                needle.rotate_left(turned);
                let tris = [
                    facet([a, b, c]),
                    facet([a, c, d]),
                    facet([a, d, b]),
                    facet(needle),
                ];
                let order = ["second", "first", "last"][turned];
                columns.fan(&tris, &at, (order, case));
                let needle = &tris[3];
                let met = at
                    .iter()
                    .filter(|q| needle.crossing(q[0], q[1]).is_some())
                    .count();
                if all_but_nothing(needle, 0) {
                    first_corner += met;
                } else if all_but_nothing(needle, 1) || all_but_nothing(needle, 2) {
                    later += met;
                } else {
                    clear += met;
                }
                // Each facet's slope must be float64's sum from its first corner, to the bit, its
                // upright part nothing just where the sum from one of its corners is all but
                // nothing.
                kept += tris
                    .iter()
                    .filter(|t| {
                        let mut due = slope(t);
                        if (0..3).any(|r| all_but_nothing(t, r)) {
                            due[2] = 0.;
                        }
                        t.scan_normal.map(f64::to_bits) == due.map(f64::to_bits)
                    })
                    .count();
            }
        }
        let Columns {
            crossed,
            worst,
            faults,
            first,
            ..
        } = columns;
        // Nothing amiss, every facet's slope as it must be, and the columns met many needles of
        // each kind (as now: 2,849, 5,698 and 5,964 crossings).
        assert!(
            faults.is_empty()
                && kept == 12 * NEEDLES
                && first_corner > 2_000
                && later > 4_000
                && clear > 4_000,
            "{faults:?} in {crossed} columns; the first, by where the needle's far corner comes \
             and the needle's number: {first:?}; crossings on needles whose upright part is all \
             but nothing seen from their first corner {first_corner}, only from a later one \
             {later}, from none {clear}; facets whose slope is as it must be {kept} of {}; the \
             furthest a crossing lies from where it meets its facet {worst:.3e} of the facet's \
             height",
            12 * NEEDLES
        );
    }

    // The sign of a turn is exact: the same from whichever corner it starts, and reversed with
    // its corners. Random corners a rounding's width off the axis, on the axis, far out, and on
    // the line through two others to within a rounding.
    // Seen failing: on the sum in float64 from the first corner (as the column count had it) and
    // on the sum in float64 from the last (the column's place): 291 of 20,000 turns each.
    #[test]
    fn a_turn_has_the_same_sign_from_each_of_its_corners() {
        let mut state = 0x2545_f491_4f6c_dd1d_u64;
        let mut random = move || {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            (state >> 11) as f64 / (1u64 << 53) as f64
        };
        let sign = |v: f64| (v > 0.) as i32 - (v < 0.) as i32;
        let (mut wrong, mut first) = (0, None);
        // Nothing, or a rounding's width either side of it.
        fn small(random: &mut dyn FnMut() -> f64) -> f32 {
            let k = random();
            if k < 0.3 {
                return 0.;
            }
            let size = 2f64.powi(-30 - (random() * 60.) as i32);
            (if k < 0.65 { size } else { -size }) as f32
        }
        fn corner(random: &mut dyn FnMut() -> f64) -> [f32; 2] {
            let far = (random() * 2. - 1.) as f32;
            match (random() * 4.) as usize {
                0 => [small(random), small(random)],
                1 => [far, far],
                2 => [far, small(random)],
                _ => [(random() * 2. - 1.) as f32, far],
            }
        }
        for _ in 0..20000 {
            let a = corner(&mut random);
            let b = corner(&mut random);
            // The third on the line from the first to the second, as near as float32 allows,
            // or a corner of its own.
            let t = random();
            let c = if t < 0.6 {
                let on =
                    |k: usize| (f64::from(a[k]) + t * (f64::from(b[k]) - f64::from(a[k]))) as f32;
                [on(0), on(1)]
            } else {
                corner(&mut random)
            };
            let s = sign(turn(a, b, c));
            let all = [turn(b, c, a), turn(c, a, b), -turn(b, a, c), -turn(a, c, b)];
            if all.iter().any(|&v| sign(v) != s) {
                wrong += 1;
                first.get_or_insert((a, b, c));
            }
        }
        assert_eq!(
            wrong, 0,
            "{wrong} turns change sign with their first corner: {first:?}"
        );
    }

    // A turn's sign is the exact one where its float64 sum cancels: a corner a little off the
    // origin and two far out on a line through it, the small offsets chosen so that the exact
    // turn is a few units of the last place of its products, in every order of the three; and
    // eight such turns that a filter at half EPSILON got wrong in a search of 300,000. The exact
    // sign comes from whole numbers. Summed in float64, the turn of three float32 corners is not
    // only nothing where it should not be: it can have the wrong sign (about one in two hundred
    // of these), so the exact sum is needed wherever the float64 sum lies within its rounding of
    // nothing, not only at nothing.
    // Seen failing, where the two tests above pass: the exact sum taken only where the float64
    // sum is nothing (659 of 120,024 turns wrong); and the float64 sum trusted beyond half
    // EPSILON of its products rather than four times (20 wrong).
    #[test]
    fn a_turn_has_the_exact_sign_where_its_float64_sum_cancels() {
        // The sign of the turn, exactly: each float32 a whole number of 2^-k, k the same for all.
        fn exact(l: [f32; 2], r: [f32; 2], p: [f32; 2]) -> i32 {
            let values = [l[0], l[1], r[0], r[1], p[0], p[1]];
            let parts = values.map(|v| {
                let (field, fraction) = ((v.to_bits() >> 23) & 0xff, v.to_bits() & 0x7f_ffff);
                let (whole, power) = if field == 0 {
                    (i128::from(fraction), -149)
                } else {
                    (i128::from(fraction | 0x80_0000), field as i32 - 150)
                };
                (if v < 0. { -whole } else { whole }, power)
            });
            let low = parts
                .iter()
                .filter(|p| p.0 != 0)
                .map(|p| p.1)
                .min()
                .unwrap_or(0);
            let high = parts
                .iter()
                .filter(|p| p.0 != 0)
                .map(|p| p.1)
                .max()
                .unwrap_or(0);
            assert!(
                high - low <= 36,
                "corners too far apart in size to sum here: {values:?}"
            );
            let [lx, ly, rx, ry, x, y] = parts.map(|(whole, power)| whole << (power - low));
            let sum = (rx - lx) * (y - ly) - (ry - ly) * (x - lx);
            (sum > 0) as i32 - (sum < 0) as i32
        }
        let sign = |v: f64| (v > 0.) as i32 - (v < 0.) as i32;
        // The float64 sum alone, as the column count had it.
        let plain = |l: [f32; 2], r: [f32; 2], p: [f32; 2]| {
            let [lx, ly, rx, ry, x, y] = [l[0], l[1], r[0], r[1], p[0], p[1]].map(f64::from);
            sign((rx - lx) * (y - ly) - (ry - ly) * (x - lx))
        };
        let mut state = 0x1b87_3593_cc9e_2d51_u64;
        let mut random = move || {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            (state >> 11) as f64 / (1u64 << 53) as f64
        };
        let mut cases: Vec<[[f32; 2]; 3]> = [
            [
                0x318e_f593,
                0x3177_c9d9,
                0x4081_3288,
                0x405f_ef6d,
                0x4181_3288,
                0x415f_ef6d,
            ],
            [
                0x3191_39c3,
                0x30b7_c413,
                0x404d_153e,
                0x3f81_c111,
                0x414d_153e,
                0x4081_c111,
            ],
            [
                0x319d_ec3f,
                0x313e_dda1,
                0x4013_4bfc,
                0x3fb2_05eb,
                0x4093_4bfc,
                0x4032_05eb,
            ],
            [
                0x4100_cc6d,
                0x408d_a90b,
                0x3216_4881,
                0x31a5_4a5b,
                0x40ab_bb3c,
                0x403c_e164,
            ],
            [
                0x31a6_0f23,
                0x315c_2305,
                0x408f_dc7d,
                0x403e_b5cc,
                0x418f_dc7d,
                0x413e_b5cc,
            ],
            [
                0x4113_cfb5,
                0x4138_ecef,
                0x3204_f045,
                0x3226_517b,
                0x4093_cfb5,
                0x40b8_ecef,
            ],
            [
                0x31e8_00b6,
                0x318e_388a,
                0x40d2_7cb2,
                0x4081_080d,
                0x4152_7cb2,
                0x4101_080d,
            ],
            [
                0x31db_43ae,
                0x3121_071b,
                0x40d0_a80d,
                0x4019_3cc0,
                0x41d0_a80d,
                0x4119_3cc0,
            ],
        ]
        .map(|b: [u32; 6]| {
            let v = b.map(f32::from_bits);
            [[v[0], v[1]], [v[2], v[3]], [v[4], v[5]]]
        })
        .to_vec();
        for _ in 0..40000 {
            let e1 = ((1. + random()) * 2f64.powi(-20 - (random() * 9.) as i32)) as f32;
            let (a, b) = ((1. + random() * 7.) as f32, (1. + random() * 7.) as f32);
            let q = [2., 0.5, 4., 3., 1.5, 0.25, 0.75][(random() * 7.) as usize];
            let (c, d) = ((f64::from(a) * q) as f32, (f64::from(b) * q) as f32);
            // The second offset that cancels the first, nudged by a unit of its last place or so.
            let [e1w, aw, bw, cw, dw] = [e1, a, b, c, d].map(f64::from);
            let mut e2 = if c != a {
                (-e1w * (bw - dw) / (cw - aw)) as f32
            } else {
                e1
            };
            for _ in 0..(random() * 4.) as usize {
                let step: i32 = if random() < 0.5 { -1 } else { 1 };
                e2 = f32::from_bits((e2.to_bits() as i32 + step) as u32);
            }
            cases.push([[e1, e2], [a, b], [c, d]]);
        }
        let (mut sums, mut wrong, mut misled, mut first) = (0, 0, 0, None);
        for [l, r, p] in cases {
            for [u, v, w] in [[l, r, p], [r, p, l], [p, l, r]] {
                sums += 1;
                let truth = exact(u, v, w);
                if plain(u, v, w) != truth && plain(u, v, w) != 0 {
                    misled += 1;
                }
                if sign(turn(u, v, w)) != truth {
                    wrong += 1;
                    first.get_or_insert((u, v, w, truth));
                }
            }
        }
        // (The float64 sum alone is misled here, to the wrong sign and not to nothing, or these
        // turns would test nothing.)
        assert!(
            misled > 100,
            "only {misled} of {sums} turns mislead a float64 sum"
        );
        assert_eq!(
            wrong, 0,
            "{wrong} of {sums} turns have the wrong sign: {first:?}"
        );
    }

    #[test]
    fn dirty_rows_keep_distant_ends_separate_at_word_boundaries() {
        for width in [63usize, 64, 65, 127, 128, 165] {
            let mut dirty = DirtyRows::new([width, 2, 1]);
            dirty.mark([[1, 0, 0], [3, 0, 0]], 2);
            dirty.mark([[width - 5, 0, 0], [width - 2, 0, 0]], 2);
            let spans: Vec<_> = dirty.spans(0, 1, width - 2).collect();
            assert_eq!(spans.len(), 2);
            assert!(spans[0].contains(&1) && spans[0].contains(&3));
            assert!(spans[1].contains(&(width - 5)) && spans[1].contains(&(width - 2)));
            assert!(spans[0].end < width / 2 && spans[1].start > width / 2);
            assert_eq!(spans[0].start, 1);
            assert_eq!(spans[1].end, width - 1);
            assert_eq!(dirty.spans(1, 0, width - 1).count(), 0);
            dirty.mark([[0, 1, 0], [width - 1, 1, 0]], 2);
            assert_eq!(
                dirty.spans(1, 0, width - 1).collect::<Vec<_>>(),
                vec![0..width]
            );
        }
    }

    #[test]
    fn sign_pass_handles_sparse_winding_and_partial_vectors() {
        for len in 1..39 {
            for level in [-1, 0, 1, 2] {
                let mut events = vec![0; len];
                events[len - 1] = level;
                for i in (2..len.saturating_sub(1)).step_by(5) {
                    events[i] = 2;
                }
                let mut data: Vec<_> = (0..len).map(|i| (i % 3) as f32).collect();
                let expected: Vec<_> = data
                    .iter()
                    .zip(&events)
                    .map(|(&v, &w)| if w > 0 { -v } else { v })
                    .collect();
                assert_eq!(sign_distances(&mut data, &events), level < 0);
                assert!(data
                    .iter()
                    .zip(expected)
                    .all(|(a, b)| a.to_bits() == b.to_bits()));
            }
        }
    }

    #[test]
    fn local_edits_preserve_every_seed_and_tied_guide() {
        let mut cache = SeedCache::default();
        let mut rows: Vec<_> = (0..25)
            .map(|i| {
                let x = (i % 5) as f32 * 0.12;
                let y = (i / 5) as f32 * 0.12;
                [0., x, y, 0., x + 0.12, y, 0.02, x, y + 0.12, 0.01]
            })
            .collect();
        rows.push(rows[12]); // An exact distance tie with a different guide ID.
        let mut check = |rows: &[[f32; 10]], origin: V, spacing: f32, dims: [usize; 3]| {
            let tris: Vec<_> = rows.iter().map(Triangle::new).collect();
            let mut cold = Volume::new(origin, spacing, dims);
            let mut cached = Volume {
                origin,
                h: spacing,
                dims,
                ..Default::default()
            };
            let mut crossings = vec![0; cold.dist.len()];
            for (i, tri) in tris.iter().enumerate() {
                cold.seed(tri, i as u32 + 1);
                cold.mark_crossings(tri, &mut crossings, 1);
            }
            assert_eq!(cache.crossings(&cached, &tris, rows), crossings);
            cache.update(&mut cached, &tris, rows, |_| true);
            assert_eq!(cached.dist, cold.dist);
            assert_eq!(cached.guide, cold.guide);
        };
        let origin = [-0.2; 3];
        for raise in [0., 0.04, 0.06, 0., -0.03, -0.03] {
            rows[12][3] = raise;
            check(&rows, origin, 0.035, [30, 30, 17]);
        }
        rows.swap(0, 24);
        check(&rows, origin, 0.035, [30, 30, 17]);
        check(&rows, [-0.21; 3], 0.035, [30, 30, 17]);
        check(&rows, [-0.21; 3], 0.04, [30, 30, 17]);
        check(&rows, [-0.21; 3], 0.04, [32, 28, 18]);
        rows.pop();
        check(&rows, [-0.21; 3], 0.04, [32, 28, 18]);
    }
}
#[cfg(test)]
mod detail_tests {
    use super::*;

    /// A closed rod along x, `length` long, its section a 16-sided polygon of `radius`: its
    /// facets as `build` takes them (ten numbers each: the owner, then three corners), outward.
    fn rod(length: f32, radius: f32) -> Vec<f32> {
        const SIDES: usize = 16;
        const SEGMENTS: usize = 8;
        let ring = |k: usize| {
            let a = std::f32::consts::TAU * (k % SIDES) as f32 / SIDES as f32;
            (radius * a.cos(), radius * a.sin())
        };
        let mut data = Vec::new();
        let mut facet = |p: [V; 3]| {
            data.push(0.);
            data.extend(p.into_iter().flatten());
        };
        for s in 0..SEGMENTS {
            let (x0, x1) = (
                length * s as f32 / SEGMENTS as f32,
                length * (s + 1) as f32 / SEGMENTS as f32,
            );
            for k in 0..SIDES {
                let ((y0, z0), (y1, z1)) = (ring(k), ring(k + 1));
                facet([[x0, y0, z0], [x1, y1, z1], [x1, y0, z0]]);
                facet([[x0, y0, z0], [x0, y1, z1], [x1, y1, z1]]);
            }
        }
        for k in 0..SIDES {
            let ((y0, z0), (y1, z1)) = (ring(k), ring(k + 1));
            facet([[0., 0., 0.], [0., y1, z1], [0., y0, z0]]);
            facet([[length, 0., 0.], [length, y0, z0], [length, y1, z1]]);
        }
        data
    }

    /// The spacing a settled grid of `data` takes at Detail `factor`.
    fn step_at(data: &[f32], factor: f32) -> f32 {
        settled_layout(data, data.len() / 10, None, factor).0.h
    }

    #[test]
    fn the_detail_factor_divides_the_step_before_the_thin_part_rule() {
        let seams = Default::default();
        // A rod 2 long, whose radius lies between 1.11 and 1.5 steps once the lab's step is divided
        // by 4/3 (Fine): there the thin-part rule on the divided step (the radius over 1.5) and the
        // rule on the lab's own step divided afterwards (that step over 1.35, divided) differ.
        let data = rod(2., 0.0155);
        let tris: Vec<_> = data.as_chunks::<10>().0.iter().map(Triangle::new).collect();
        let ext = bounds(tris.iter().copied());
        let lab = lab_step(ext, 1.);
        let fine = 4. / 3.;
        let divided = lab_step(ext, fine);
        let before = adaptive_resolution::Detail::inspect(&tris, divided, &seams).spacing(divided);
        let after = adaptive_resolution::Detail::inspect(&tris, lab, &seams).spacing(lab) / fine;
        assert!(
            (before - after).abs() > 0.1 * before,
            "this rod does not tell the two orders apart: {before} and {after}"
        );
        assert_eq!(step_at(&data, fine).to_bits(), before.to_bits());
        // At 1, the lab's own step and its own thin-part rule, to the bit.
        let own = adaptive_resolution::Detail::inspect(&tris, lab, &seams).spacing(lab);
        assert_eq!(step_at(&data, 1.).to_bits(), own.to_bits());
    }

    #[test]
    fn no_level_is_coarser_than_the_one_below_it() {
        // Rods from a fifth of the lab's step across to twice it: thin parts found at one level
        // and not at the next, and in between.
        for i in 0..60 {
            let radius = 0.003 + 0.0005 * i as f32;
            let data = rod(2., radius);
            let [balanced, fine, extra_fine] = [1., 4. / 3., 2.].map(|f| step_at(&data, f));
            assert!(
                fine <= balanced && extra_fine <= fine,
                "radius {radius}: {balanced}, {fine}, {extra_fine}"
            );
            assert!(extra_fine < balanced, "radius {radius}: no finer at all");
        }
    }
}
