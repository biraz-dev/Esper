//! The smooth surface that the flat facets stand for. A facet's three corners
//! carry the surface's own normals; bent by them (Phong tessellation at one
//! half, exact for a parabola) the facet follows the surface between its
//! corners to a few thousandths of a grid step, where flat it stands off by a
//! tenth of one and turns by some fourteen degrees at the next facet.
use super::{add, dot, sq, sub, ScanBins, Triangle, Volume, V};
use crate::GuideTriangle;

pub(crate) struct Bent {
    /// From the bent facet, more than nothing on the side it faces.
    pub distance: f32,
    /// The smooth surface's normal there, one long.
    pub normal: V,
    /// The point of the bent facet that the flat facet's nearest point became.
    pub point: V,
}

/// The distance from `p` to the smooth surface that `triangle` stands for, by
/// the normals of its corners (`guide`). A flat facet, whose corners' normals
/// are its own, keeps its own distance to the bit.
pub(crate) fn bent(p: V, triangle: &Triangle, guide: &GuideTriangle) -> Bent {
    let sheet = Sheet::new(triangle, guide);
    let at = sheet.at(p);
    let flat = sub(p, at.offset.first());
    if sheet.flat || at.length == 0. {
        let height = dot(at.offset.first(), triangle.n);
        return Bent {
            distance: triangle.distance2(p).sqrt().copysign(height),
            normal: triangle.n,
            point: flat,
        };
    }
    Bent {
        distance: at.square.sqrt().copysign(at.distance),
        normal: at.normal.first().map(|n| n / at.length),
        point: add(flat, at.lift.first(), 1.),
    }
}

/// Four numbers that each step of a Sheet treats alike: one vector in the SIMD
/// build, and the same sums one by one in the other, so both agree to the bit.
#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
mod four {
    use std::arch::wasm32::*;
    #[derive(Clone, Copy)]
    pub(super) struct Four(v128);
    impl Four {
        #[inline(always)]
        pub fn new([a, b, c, d]: [f32; 4]) -> Self {
            Self(f32x4(a, b, c, d))
        }
        #[inline(always)]
        pub fn all(v: f32) -> Self {
            Self(f32x4_splat(v))
        }
        /// Its first three, each repeated.
        #[inline(always)]
        pub fn spread(self) -> [Self; 3] {
            [
                Self(i32x4_shuffle::<0, 0, 0, 0>(self.0, self.0)),
                Self(i32x4_shuffle::<1, 1, 1, 1>(self.0, self.0)),
                Self(i32x4_shuffle::<2, 2, 2, 2>(self.0, self.0)),
            ]
        }
        #[inline(always)]
        pub fn array(self) -> [f32; 4] {
            [
                f32x4_extract_lane::<0>(self.0),
                f32x4_extract_lane::<1>(self.0),
                f32x4_extract_lane::<2>(self.0),
                f32x4_extract_lane::<3>(self.0),
            ]
        }
        #[inline(always)]
        pub fn plus(self, o: Self) -> Self {
            Self(f32x4_add(self.0, o.0))
        }
        #[inline(always)]
        pub fn less(self, o: Self) -> Self {
            Self(f32x4_sub(self.0, o.0))
        }
        #[inline(always)]
        pub fn times(self, o: Self) -> Self {
            Self(f32x4_mul(self.0, o.0))
        }
        #[inline(always)]
        pub fn over(self, o: Self) -> Self {
            Self(f32x4_div(self.0, o.0))
        }
        /// Each kept from 0 to 1.
        #[inline(always)]
        pub fn held(self) -> Self {
            Self(f32x4_pmin(
                f32x4_splat(1.),
                f32x4_pmax(f32x4_splat(0.), self.0),
            ))
        }
        /// Whether any of the first three is less than nothing.
        #[inline(always)]
        pub fn any_below(self) -> bool {
            i32x4_bitmask(f32x4_lt(self.0, f32x4_splat(0.))) & 7 != 0
        }
        /// The sums of the first three of each.
        #[inline(always)]
        pub fn sums(of: [Self; 4]) -> Self {
            let [a, b, c, d] = of.map(|v| v.0);
            let low = [
                i32x4_shuffle::<0, 4, 1, 5>(a, b),
                i32x4_shuffle::<0, 4, 1, 5>(c, d),
            ];
            let high = [
                i32x4_shuffle::<2, 6, 3, 7>(a, b),
                i32x4_shuffle::<2, 6, 3, 7>(c, d),
            ];
            let x = i32x4_shuffle::<0, 1, 4, 5>(low[0], low[1]);
            let y = i32x4_shuffle::<2, 3, 6, 7>(low[0], low[1]);
            let z = i32x4_shuffle::<0, 1, 4, 5>(high[0], high[1]);
            Self(f32x4_add(f32x4_add(x, y), z))
        }
    }
}
#[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
mod four {
    #[derive(Clone, Copy)]
    pub(super) struct Four([f32; 4]);
    impl Four {
        pub fn new(v: [f32; 4]) -> Self {
            Self(v)
        }
        pub fn all(v: f32) -> Self {
            Self([v; 4])
        }
        /// Its first three, each repeated.
        pub fn spread(self) -> [Self; 3] {
            [0, 1, 2].map(|k| Self([self.0[k]; 4]))
        }
        pub fn array(self) -> [f32; 4] {
            self.0
        }
        fn with(self, o: Self, f: impl Fn(f32, f32) -> f32) -> Self {
            Self(std::array::from_fn(|k| f(self.0[k], o.0[k])))
        }
        pub fn plus(self, o: Self) -> Self {
            self.with(o, |a, b| a + b)
        }
        pub fn less(self, o: Self) -> Self {
            self.with(o, |a, b| a - b)
        }
        pub fn times(self, o: Self) -> Self {
            self.with(o, |a, b| a * b)
        }
        pub fn over(self, o: Self) -> Self {
            self.with(o, |a, b| a / b)
        }
        /// Each kept from 0 to 1.
        pub fn held(self) -> Self {
            let above = |v| if v > 0. { v } else { 0. };
            let below = |v| if v < 1. { v } else { 1. };
            Self(self.0.map(|v| below(above(v))))
        }
        /// Whether any of the first three is less than nothing.
        pub fn any_below(self) -> bool {
            self.0[..3].iter().any(|&v| v < 0.)
        }
        /// The sums of the first three of each.
        pub fn sums(of: [Self; 4]) -> Self {
            Self(of.map(|v| v.0[0] + v.0[1] + v.0[2]))
        }
    }
}
use four::Four;
impl Four {
    fn of(v: V) -> Self {
        Self::new([v[0], v[1], v[2], 0.])
    }
    fn first(self) -> V {
        let v = self.array();
        [v[0], v[1], v[2]]
    }
}
#[inline(always)]
fn mix(of: &[Four; 3], by: [Four; 3]) -> Four {
    let sum = of[0].times(by[0]).plus(of[1].times(by[1]));
    sum.plus(of[2].times(by[2]))
}

/// A facet, and the smooth surface over it. A place is measured from its first corner.
struct Sheet {
    flat: bool,
    start: V,
    // From the first corner to the second and to the third.
    sides: [Four; 2],
    // By x, y and z: a place's share of each corner, were it over the facet.
    over: [Four; 3],
    // By x, y and z, and from the first corner: how far along the edge opposite
    // each corner a place lies, from 0 to 1.
    along: [Four; 3],
    along_start: Four,
    // Squared: how far each corner stands from the edge opposite, and how long that is.
    tall: Four,
    long: Four,
    // The surface's normal at each corner.
    normals: [Four; 3],
    // How far each corner's own tangent plane carries the surface off the facet
    // at each corner (the plane's half height there, less its corner's inset);
    // then how sharp an edge meets there.
    rise: [Four; 3],
}

struct Place {
    /// From `p`'s nearest point on the flat facet to `p`.
    offset: Four,
    /// From that point to the bent facet's.
    lift: Four,
    normal: Four,
    /// How long `normal` is; nothing for a collapsed facet, whose corners have none to bend it by.
    length: f32,
    /// How far `p` stands from the flat facet, and from the bent one, along `normal`.
    height: f32,
    distance: f32,
    /// How far it is to the bent facet, squared: more than `distance`'s where
    /// the way there leads round the rim.
    square: f32,
    /// Whether `p` lies beside the facet, over it or its smooth edges.
    beside: bool,
}

impl Sheet {
    fn new(t: &Triangle, guide: &GuideTriangle) -> Self {
        let whole = 1. / dot(sub(t.p[2], t.p[0]), t.inward[0]).max(f32::MIN_POSITIVE);
        // The edge opposite each corner. A corner's share is as great as a place is far in from it.
        let opposite = [1, 2, 0];
        let shares = opposite.map(|i| t.inward[i].map(|n| n * whole));
        let along = opposite.map(|i| t.edge[i].map(|e| e * t.inv_len[i]));
        let four = |v: V, last: f32| Four::new([v[0], v[1], v[2], last]);
        let by_axis =
            |v: [V; 3]| std::array::from_fn(|a| Four::new([v[0][a], v[1][a], v[2][a], 0.]));
        Self {
            flat: guide.planar,
            start: t.p[0],
            sides: [Four::of(t.edge[0]), Four::of(sub(t.p[2], t.p[0]))],
            over: by_axis(shares),
            along: by_axis(along),
            along_start: Four::new([dot(sub(t.p[0], t.p[1]), along[0]), 1., 0., 0.]),
            tall: Four::of(shares.map(|n| 1. / sq(n).max(f32::MIN_POSITIVE))),
            long: Four::of(opposite.map(|i| sq(t.edge[i]))),
            normals: guide.bend.map(Four::of),
            rise: std::array::from_fn(|c| four(sub(guide.rise[c], guide.inset), guide.crisp[c])),
        }
    }

    /// The share of each corner at the point of the facet's rim nearest to a place not over it.
    #[inline(always)]
    fn rim(&self, d: [Four; 3], over: Four) -> Four {
        let along = mix(&self.along, d).plus(self.along_start);
        let held = along.held();
        let past = along.less(held);
        let far = over.times(over).times(self.tall);
        let far = far.plus(past.times(past).times(self.long)).array();
        let over = over.array();
        // Past which edges the place lies, and of those the nearest. (Which it
        // is follows no pattern from place to place: chosen without branches.)
        let far = [0, 1, 2].map(|c| if over[c] < 0. { far[c] } else { f32::INFINITY });
        let low = far[0].min(far[1]).min(far[2]);
        let corner = usize::from(far[0] != low) << usize::from(far[1] != low);
        let t = held.array()[corner];
        Four::new(match corner {
            0 => [0., 1. - t, t, 0.],
            1 => [t, 0., 1. - t, 0.],
            _ => [1. - t, t, 0., 0.],
        })
    }

    #[inline(always)]
    fn at(&self, p: V) -> Place {
        let d = Four::of(sub(p, self.start));
        let by = d.spread();
        let over = mix(&self.over, by).plus(Four::new([1., 0., 0., 0.]));
        let shares = if over.any_below() {
            self.rim(by, over)
        } else {
            over
        };
        let by = shares.spread();
        let [u, v] = self.sides;
        let offset = d.less(u.times(by[1])).less(v.times(by[2]));
        let normal = mix(&self.normals, by);
        let rise = mix(&self.rise, by);
        // The lift dies away towards a sharp edge, whose own line stays where it is.
        let crisp = rise.array()[3].min(1.);
        let lifts = shares.times(rise).times(Four::all(1. - crisp));
        let lift = mix(&self.normals, lifts.spread());
        let rest = offset.less(lift);
        let sums = Four::sums([
            normal.times(normal),
            offset.times(normal),
            rest.times(normal),
            rest.times(rest),
        ]);
        let sums = sums.array();
        let length = sums[0].sqrt();
        let (height, distance) = (sums[1] / length, sums[2] / length);
        // How far `p` lies to the side of the normal there, squared. The facet's
        // nearest point is not quite the surface's, so that beside the facet it
        // lies off by a part of the lift, and by up to half its distance. What is
        // more is a way round the facet's rim, and counts; as all of it does past
        // a sharp edge.
        let along = distance * distance;
        let aside = (sums[3] - along).max(0.);
        let own = 0.5 * distance.abs() + (height - distance).abs();
        let round = aside - own * own;
        Place {
            offset,
            lift,
            normal,
            length: if length > 0.5 { length } else { 0. },
            height,
            distance,
            square: along + round.max(aside * crisp * crisp).max(0.),
            beside: round <= 0.,
        }
    }
}

/// Turns the squared flat distances of the seeds into bent ones, before they
/// are carried on past the band. A place that lies between a facet and the
/// surface it stands for changes sides: its winding takes the facet's step.
pub(super) fn bend(
    vol: &mut Volume,
    winding: &mut [i16],
    tris: &[Triangle],
    guides: &[GuideTriangle],
    bins: &mut Option<ScanBins>,
) {
    if guides.iter().all(|guide| guide.planar) {
        return;
    }
    let sheets: Vec<Sheet> = tris
        .iter()
        .zip(guides)
        .map(|(t, guide)| Sheet::new(t, guide))
        .collect();
    // Nearer than this the scan and the facet may put a place on different sides.
    let tie = 1e-4 * vol.h;
    let [nx, ny, nz] = vol.dims;
    for z in 0..nz {
        for y in 0..ny {
            let row = vol.idx(0, y, z);
            let start = vol.world(0, y, z);
            for first in (0..nx).step_by(8) {
                let last = (first + 8).min(nx);
                // Most of the grid lies past the band and has no facet.
                let ids = &vol.guide[row + first..row + last];
                if ids.iter().fold(0, |any, id| any | id) == 0 {
                    continue;
                }
                for x in first..last {
                    let i = row + x;
                    let id = vol.guide[i] as usize;
                    if id == 0 || sheets[id - 1].flat {
                        continue;
                    }
                    let p = [vol.origin[0] + x as f32 * vol.h, start[1], start[2]];
                    let to = sheets[id - 1].at(p);
                    if to.length == 0. {
                        continue;
                    }
                    vol.dist[i] = to.square;
                    let (side, bent) = (to.height > 0., to.distance > 0.);
                    if (side == bent) & (to.height.abs() > tie) | !to.beside {
                        continue;
                    }
                    if to.height.abs() <= tie {
                        // As far from the flat surface as `p` is from the bent one.
                        let step = (to.distance - to.height) / to.length;
                        let at = add(p, to.normal.first(), step);
                        let bins = bins.get_or_insert_with(|| ScanBins::new(vol, tris));
                        winding[i] = bins.winding(vol, tris, at) as i16;
                    } else if side {
                        winding[i] += 1;
                    } else if winding[i] > 0 {
                        winding[i] -= 1;
                    }
                }
            }
        }
    }
}
