//! The smooth surface that the flat facets stand for. A facet's three corners
//! carry the surface's own normals; bent by them (Phong tessellation at one
//! half, exact for a parabola) the facet follows the surface between its
//! corners to a few thousandths of a grid step, where flat it stands off by a
//! tenth of one and turns by some fourteen degrees at the next facet.
use super::{add, dot, sq, sub, ScanBins, Triangle, Volume, V};
use crate::GuideTriangle;

// For the joins: a grid's own nodes are bent by bend() below.
#[cfg_attr(test, derive(Debug))]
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
/// are its own, keeps its own distance to the bit. One with no area is a line or
/// a point of the surface, bent by the normals that the facets round it lend its
/// corners; where they lend none it has no sides, and its distance is the way
/// there, never less than 0. So is one with next to no area (LINE).
pub(crate) fn bent(p: V, triangle: &Triangle, guide: &GuideTriangle) -> Bent {
    let sheet = Sheet::new(triangle, guide);
    let at = sheet.at(p);
    let offset = at.offset.first();
    let point = sub(p, offset);
    if sheet.flat {
        return Bent {
            distance: (triangle.distance2(p).sqrt()).copysign(dot(offset, triangle.n)),
            normal: triangle.n,
            point,
        };
    }
    if at.length == 0. {
        return Bent {
            distance: sq(offset).sqrt(),
            normal: crate::norm(offset),
            point,
        };
    }
    Bent {
        distance: at.square.sqrt().copysign(at.distance),
        normal: at.normal.first().map(|n| n / at.length),
        point: add(point, at.lift.first(), 1.),
    }
}

/// A facet no taller than this part of its length is a line: how tall rounding
/// alone can make one, some ten times over.
const LINE: f32 = 1e-5;

impl Triangle {
    /// Whether it has no area, or so little that its inside and the way it faces are rounding's,
    /// as where points of a cage are drawn into one. Nothing may be measured from its plane then:
    /// every place would seem to lie on it.
    pub(crate) fn is_line(&self) -> bool {
        let longest = self.edge.iter().map(|&e| sq(e)).fold(0., f32::max);
        dot(sub(self.p[2], self.p[0]), self.inward[0]) <= LINE * longest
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
    // By x, y and z, and from the first corner: a place's share of each corner,
    // were it over the facet.
    over: [Four; 3],
    over_start: Four,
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
    /// How long `normal` is; nothing for a facet with no area whose corners were
    /// lent no normals, as beside a sharp edge or alone.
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
        // The edge opposite each corner. A corner's share is as great as a place is far in from it.
        let opposite = [1, 2, 0];
        let along = opposite.map(|i| t.edge[i].map(|e| e * t.inv_len[i]));
        let long = opposite.map(|i| sq(t.edge[i]));
        let longest = long[0].max(long[1]).max(long[2]);
        // No place is over a facet with no area: it is its longest edge, and
        // all places are past that.
        let twice = dot(sub(t.p[2], t.p[0]), t.inward[0]);
        let line = t.is_line();
        let whole = if line { 0. } else { 1. / twice };
        let shares = opposite.map(|i| t.inward[i].map(|n| n * whole));
        let over_start = if line {
            long.map(|l| if l == longest { -1. } else { 0. })
        } else {
            [1., 0., 0.]
        };
        let four = |v: V, last: f32| Four::new([v[0], v[1], v[2], last]);
        let by_axis =
            |v: [V; 3]| std::array::from_fn(|a| Four::new([v[0][a], v[1][a], v[2][a], 0.]));
        Self {
            flat: guide.flat && !line,
            start: t.p[0],
            sides: [Four::of(t.edge[0]), Four::of(sub(t.p[2], t.p[0]))],
            over: by_axis(shares),
            over_start: Four::of(over_start),
            along: by_axis(along),
            along_start: Four::new([dot(sub(t.p[0], t.p[1]), along[0]), 1., 0., 0.]),
            tall: Four::of(shares.map(|n| if sq(n) > 0. { 1. / sq(n) } else { 0. })),
            long: Four::of(long),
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
        let over = mix(&self.over, by).plus(self.over_start);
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
    if guides.iter().all(|guide| guide.flat) {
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::guide_fans::GuideFans;
    use crate::FieldPass;

    type Row = [f32; 10];

    fn row(owner: usize, [a, b, c]: [V; 3]) -> Row {
        [
            owner as f32,
            a[0],
            a[1],
            a[2],
            b[0],
            b[1],
            b[2],
            c[0],
            c[1],
            c[2],
        ]
    }
    fn turn(k: usize, of: usize) -> (f32, f32) {
        let a = std::f32::consts::TAU * (k % of) as f32 / of as f32;
        (a.cos(), a.sin())
    }
    /// A closed ring round the z axis, 1 from it to the middle of a round tube of
    /// radius `tube`: hollow on the inside, curved both ways all over.
    fn ring(owner: usize, around: usize, across: usize, tube: f32, middle: V) -> Vec<Row> {
        let at = |i, j| {
            let ((c, s), (u, z)) = (turn(i, around), turn(j, across));
            let r = 1. + tube * u;
            add(middle, [r * c, r * s, tube * z], 1.)
        };
        let mut rows = Vec::new();
        for i in 0..around {
            for j in 0..across {
                let [a, b, c, d] = [at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)];
                rows.push(row(owner, [a, b, c]));
                rows.push(row(owner, [a, c, d]));
            }
        }
        rows
    }
    fn from_ring(p: V, tube: f32) -> f32 {
        (p[0].hypot(p[1]) - 1.).hypot(p[2]) - tube
    }
    /// A drum 1 across its half and 1 high, its lids flat, its rims sharp.
    fn drum(sides: usize) -> Vec<Row> {
        let mut rows = Vec::new();
        for k in 0..sides {
            let ((a, b), (c, d)) = (turn(k, sides), turn(k + 1, sides));
            for (low, high) in [(0., 0.5), (0.5, 1.)] {
                rows.push(row(0, [[a, b, low], [c, d, low], [c, d, high]]));
                rows.push(row(0, [[a, b, low], [c, d, high], [a, b, high]]));
            }
            rows.push(row(0, [[0., 0., 1.], [a, b, 1.], [c, d, 1.]]));
            rows.push(row(0, [[0., 0., 0.], [c, d, 0.], [a, b, 0.]]));
        }
        rows
    }
    fn facets(rows: &[Row]) -> Vec<(Triangle, GuideTriangle)> {
        let tris = rows.iter().map(Triangle::new);
        tris.zip(GuideFans::fresh(rows)).collect()
    }
    fn over(t: &Triangle, [u, v, w]: V) -> V {
        std::array::from_fn(|a| u * t.p[0][a] + v * t.p[1][a] + w * t.p[2][a])
    }
    /// How far apart the least and the most of `values` are.
    fn spread(values: &[f32]) -> f32 {
        let (lo, hi) = values
            .iter()
            .fold((f32::MAX, f32::MIN), |(lo, hi), &v| (lo.min(v), hi.max(v)));
        hi - lo
    }
    fn mean(values: &[f32]) -> f32 {
        values.iter().sum::<f32>() / values.len() as f32
    }

    // Places over a facet: its middle, near its corners, and beside its edges.
    const PLACES: [V; 7] = [
        [0.34, 0.33, 0.33],
        [0.8, 0.1, 0.1],
        [0.1, 0.8, 0.1],
        [0.1, 0.1, 0.8],
        [0.48, 0.48, 0.04],
        [0.04, 0.48, 0.48],
        [0.48, 0.04, 0.48],
    ];

    #[test]
    fn bent_facets_follow_the_surface_they_were_sampled_from() {
        let tube = 0.3;
        let (mut flat, mut smooth, mut rough, mut left) = (vec![], vec![], 0f32, 0f32);
        for (t, guide) in facets(&ring(0, 48, 24, tube, [0.; 3])) {
            for height in [-0.02, 0., 0.02] {
                // How far off the ring's own distance each place of the facet is.
                let off = PLACES.map(|place| {
                    let p = add(over(&t, place), t.n, height);
                    let (to, own) = (bent(p, &t, &guide), from_ring(p, tube));
                    assert!((sq(to.normal) - 1.).abs() < 1e-5);
                    // The point lies on the bent facet.
                    let there = bent(to.point, &t, &guide).distance.abs();
                    assert!(there < 3e-4, "{there} off its own surface");
                    [height - own, to.distance - own]
                });
                rough = rough.max(spread(&off.map(|o| o[0])));
                left = left.max(spread(&off.map(|o| o[1])));
                flat.extend(off.map(|o| o[0]));
                smooth.extend(off.map(|o| o[1]));
            }
        }
        // Flat, a facet stands off by what a chord of 15 degrees sags. Bent it
        // keeps to one surface, which stands where the flat ones do on the
        // whole: forms neither swell nor shrink.
        assert!(rough > 0.002, "flat, a facet is off by only {rough}");
        assert!(left < 0.2 * rough, "bent, off by {left}; flat, by {rough}");
        let moved = mean(&smooth) - mean(&flat);
        assert!(moved.abs() < 0.1 * rough, "moved by {moved} of {rough}");
    }

    #[test]
    fn facets_meet_along_a_smooth_edge_however_tight_the_bend() {
        // Neighbours turn by 36 degrees across the tube, past where the guide
        // the lab shades by takes an edge for sharp, and short of where this does.
        let facets = facets(&ring(0, 24, 10, 0.3, [0.; 3]));
        let (mut lifted, mut looked) = (0f32, 0);
        for (i, (a, first)) in facets.iter().enumerate() {
            for (b, second) in &facets[i + 1..] {
                let shared: Vec<V> = a.p.into_iter().filter(|p| b.p.contains(p)).collect();
                let &[from, to] = shared.as_slice() else {
                    continue;
                };
                let out = crate::norm(add(a.n, b.n, 1.));
                for along in [0.2, 0.5] {
                    for height in [-0.02, 0., 0.02] {
                        let line = add(from, sub(to, from), along);
                        let p = add(line, out, height);
                        // Where the edge is what both have nearest.
                        if [a, b]
                            .iter()
                            .any(|t| (t.distance2(p) - height * height).abs() > 1e-8)
                        {
                            continue;
                        }
                        let [here, there] =
                            [(a, first), (b, second)].map(|(t, guide)| bent(p, t, guide));
                        let apart = (here.distance - there.distance).abs();
                        assert!(apart < 1e-5, "the two sides of an edge are {apart} apart");
                        lifted = lifted.max((height - here.distance).abs());
                        looked += 1;
                    }
                }
            }
        }
        assert!(looked > 2000, "only {looked} places");
        assert!(lifted > 0.005, "no edge stands off the flat one: {lifted}");
    }

    #[test]
    fn a_sharp_edge_keeps_its_line_and_the_way_past_it() {
        let facets = facets(&drum(24));
        let (mut rims, mut bulge) = (0, 0f32);
        for (t, guide) in &facets {
            if t.n[2].abs() > 0.5 {
                assert!(guide.flat, "a flat lid");
                continue;
            }
            // Between the rims the side is round.
            for place in PLACES {
                bulge = bulge.max(-bent(over(t, place), t, guide).distance);
            }
            for k in 0..3 {
                let (from, to) = (t.p[k], t.p[(k + 1) % 3]);
                if from[2] != to[2] || from[2] == 0.5 {
                    continue;
                }
                rims += 1;
                let out = if from[2] == 1. { 1. } else { -1. };
                for along in [0.1, 0.5, 0.8] {
                    let line = add(from, sub(to, from), along);
                    let on = bent(line, t, guide).distance;
                    assert!(on.abs() < 1e-6, "the rim's line moved by {on}");
                    let away = add(t.n, [0., 0., out], 1.);
                    let past = bent(add(line, away, 0.05), t, guide).distance;
                    let whole = 0.05 * sq(away).sqrt();
                    assert!((past - whole).abs() < 1e-5, "{past} past it, not {whole}");
                }
            }
        }
        assert_eq!(rims, 48);
        assert!(bulge > 0.002, "the side was never bent: {bulge}");
    }

    #[test]
    fn a_flat_facet_keeps_its_own_distance_to_the_bit() {
        for (t, guide) in facets(&drum(12)) {
            if !guide.flat {
                continue;
            }
            for k in 0..60 {
                let spot: V = [0.37, 0.61, 0.83].map(|step| (k as f32 * step).fract());
                let p = sub(spot.map(|x| 3. * x), [1.5, 1.5, 1.]);
                let to = bent(p, &t, &guide);
                let own = t.distance2(p).sqrt();
                assert_eq!(to.distance.abs().to_bits(), own.to_bits());
                assert_eq!(to.distance > 0., dot(sub(p, t.p[0]), t.n) > 0.);
                assert_eq!(to.normal, t.n);
                assert!((sq(sub(p, to.point)).sqrt() - own).abs() < 1e-6);
            }
        }
    }

    #[test]
    fn a_cones_point_and_a_place_past_the_rim_keep_the_flat_distance() {
        // Each facet turns by 26 degrees from the next, as a smooth curl's may,
        // but at the point no normal is near them all.
        let sides = 12;
        let mut rows = Vec::new();
        for k in 0..sides {
            let ((a, b), (c, d)) = (turn(k, sides), turn(k + 1, sides));
            rows.push(row(0, [[0., 0., 2.], [a, b, 0.], [c, d, 0.]]));
        }
        for (t, guide) in facets(&rows) {
            let near = over(&t, [0.96, 0.02, 0.02]);
            let off = bent(near, &t, &guide).distance;
            assert!(
                off.abs() < 0.002,
                "the skin beside the point moved by {off}"
            );
        }
        // Beside a facet that is bent, but far from it: as far as it is.
        let (t, guide) = &facets(&ring(0, 40, 24, 0.3, [0.; 3]))[0];
        let p = add(t.p[0], sub(t.p[0], t.p[1]), 5.);
        let (own, to) = (t.distance2(p).sqrt(), bent(p, t, guide).distance.abs());
        assert!((to / own - 1.).abs() < 0.1, "{to} for {own}");
    }

    #[test]
    fn a_facet_with_no_area_has_the_distance_of_its_line_or_point() {
        let [a, b, c]: [V; 3] = [[0.; 3], [1., 0., 0.], [0.5, 0., 0.]];
        let p = [0.6, 0.3, 0.4];
        for (corners, own) in [
            ([a, b, b], 0.5),
            ([a, a, b], 0.5),
            ([b, a, b], 0.5),
            ([a, c, b], 0.5),
            ([a, a, a], sq(p).sqrt()),
        ] {
            // Alone, and beside a facet that lends it the normals of its corners.
            for beside in [[a; 3], [a, b, [0.5, 1., 0.]]] {
                let (t, guide) = &facets(&[row(0, corners), row(0, beside)])[0];
                let to = bent(p, t, guide);
                assert!(to.point.iter().chain(&to.normal).all(|x| x.is_finite()));
                assert!(
                    (to.distance.abs() - own).abs() < 0.11,
                    "{corners:?}: {to:?}"
                );
            }
        }
    }

    // Seen failing with no such rule (a nearest point 0.59 of the facet's length astray), on one for
    // facets a ten-millionth as tall as they are long (0.03), on one that takes any edge for the
    // rim (a needle's short one: a whole length), and on one that leaves such a facet flat, where a
    // normal of nothing reads as no distance at all (2 lengths off). And on one for facets a
    // hundredth as tall as they are long, which have a side like any (at sharp folds, where there are
    // many, the surface moved by up to 2.7 steps).
    #[test]
    fn a_facet_with_next_to_no_area_is_read_as_its_longest_edge() {
        let mut seed = 7u32;
        let mut some = || {
            for (left, by) in [(true, 13), (false, 17), (true, 5)] {
                seed ^= if left { seed << by } else { seed >> by };
            }
            seed as f32 / u32::MAX as f32
        };
        let (mut read, mut off, mut astray) = (0, 0f64, 0f64);
        for patch in 0..40000 {
            // Nine points of a surface, bent or flat, in three rows. A row, a corner or the middle one is
            // drawn all but onto its neighbours.
            let (size, thin) = (0.02 + 0.2 * some(), 10f32.powf(-9. * some()));
            let bow = [0; 3].map(|_| (patch % 3) as f32 * (some() - 0.5) / size);
            let (middle, (c, s)) = ([0; 3].map(|_| 2. * some() - 1.), turn(patch, 97));
            let mut at: [V; 9] = std::array::from_fn(|k| {
                let [x, y] = [k % 3, k / 3].map(|i| size * (i as f32 - 1. + 0.4 * (some() - 0.5)));
                let z = bow[0] * x * x + bow[1] * x * y + bow[2] * y * y;
                [x, c * y - s * z, s * y + c * z]
            });
            let half = add(at[3], sub(at[5], at[3]), some());
            let draw = |from: V, to: V| add(to, sub(from, to), thin);
            match patch % 4 {
                0 => at[4] = draw(at[4], half),
                1 => at[0] = draw(at[0], at[4]),
                2 => (0..3).for_each(|k| at[k] = draw(at[k], half)),
                _ => (0..3).for_each(|k| at[k] = draw(at[k], at[k + 3])),
            }
            let at = at.map(|p| add(middle, p, 1.));
            let mut rows = Vec::new();
            for k in [0, 1, 3, 4] {
                rows.push(row(0, [at[k], at[k + 1], at[k + 4]]));
                rows.push(row(0, [at[k], at[k + 4], at[k + 3]]));
            }
            for (t, guide) in facets(&rows) {
                let far = |a: V, b: V| (0..3).map(|k| f64::from(a[k] - b[k]).powi(2)).sum::<f64>();
                let k = (0..3).fold(0, |k, i| if sq(t.edge[i]) > sq(t.edge[k]) { i } else { k });
                let (from, to) = (t.p[k], t.p[(k + 1) % 3]);
                let long = far(from, to).sqrt();
                let tall = sq(crate::cross(t.edge[0], t.edge[1])).sqrt() / sq(t.edge[k]);
                if long == 0. || tall > 1e-5 {
                    continue;
                }
                for _ in 0..4 {
                    let p =
                        [0, 1, 2].map(|a| from[a] + (to[a] - from[a]) * 0.5 + 0.1 * (some() - 0.5));
                    // The way to the longest edge, in float64.
                    let [d, e] =
                        [p, to].map(|q| [0, 1, 2].map(|a| f64::from(q[a]) - f64::from(from[a])));
                    let dot = |a: [f64; 3], b: [f64; 3]| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
                    let held = (dot(d, e) / dot(e, e)).clamp(0., 1.);
                    let way = [0, 1, 2].map(|a| d[a] - held * e[a]);
                    let own = dot(way, way).sqrt();
                    let bent = f64::from(bent(p, &t, &guide).distance.abs());
                    let nearest = Sheet::new(&t, &guide).at(p).offset.first();
                    // By how far a smooth surface may stand off it: its length, and its neighbours'.
                    let inset = guide
                        .inset
                        .into_iter()
                        .fold(0f32, |most, i| most.max(i.abs()));
                    let room = long + f64::from(inset);
                    off = off.max(((bent - own).abs() - 0.12 * own) / room);
                    astray = astray.max((f64::from(sq(nearest)).sqrt() - own).abs() / long);
                    read += 1;
                }
            }
        }
        println!("{read} readings: off by {off:.3} lengths, the nearest point by {astray:.5}");
        assert!(read > 50000);
        assert!(
            astray < 0.01,
            "the nearest point is {astray} lengths astray"
        );
        assert!(off < 0.5, "a reading is {off} lengths off");
        let line = |tall: f32| {
            let corners = [[0.; 3], [1., 0., 0.], [0.4, tall, 0.]];
            facets(&[row(0, corners)])[0].0.is_line()
        };
        assert_eq!(
            [1e-7, 1e-6, 1e-4, 1e-3].map(line),
            [true, true, false, false]
        );
    }

    /// The grid `build` makes of `rows`, with their own guides or with all taken for flat.
    fn grid(rows: &[Row], pass: FieldPass, flat: bool) -> Volume {
        let mut guides = GuideFans::fresh(rows);
        for guide in &mut guides {
            guide.flat |= flat;
        }
        let data: Vec<f32> = rows.iter().flatten().copied().collect();
        super::super::build(&data, rows.len(), 0., pass, None, &guides, &[]).0
    }
    fn nodes(vol: &Volume) -> impl Iterator<Item = (usize, V)> + '_ {
        let [nx, ny, _] = vol.dims;
        (0..vol.dist.len()).map(move |i| {
            let at = [i % nx, i / nx % ny, i / (nx * ny)];
            (i, vol.world(at[0], at[1], at[2]))
        })
    }

    #[test]
    fn a_grid_follows_the_bent_facets_inside_outside_and_past_its_band() {
        // Two rings through each other, each other's skins buried in them.
        let tube = 0.3;
        let far = [0.4, 0., 0.];
        let mut rows = ring(0, 120, 24, tube, [0.; 3]);
        rows.extend(ring(1, 120, 24, tube, far));
        let truth = |p: V| [from_ring(p, tube), from_ring(sub(p, far), tube)];
        let [flat, smooth] = [true, false].map(|flat| grid(&rows, FieldPass::Settled, flat));
        let h = smooth.h;
        let mut off = [Vec::new(), Vec::new()];
        for (i, p) in nodes(&smooth) {
            let [a, b] = truth(p);
            // Where only one skin is near.
            if a.abs() < 1.5 * h && b > 3. * h || b.abs() < 1.5 * h && a > 3. * h {
                off[0].push(flat.dist[i] - a.min(b));
                off[1].push(smooth.dist[i] - a.min(b));
            }
        }
        let ([rough, left], [was, now]) = (
            off.each_ref().map(|off| spread(off)),
            off.each_ref().map(|off| mean(off)),
        );
        assert!(rough > 0.002, "the flat grid is off by only {rough}");
        assert!(left < 0.3 * rough, "bent, off by {left}; flat, by {rough}");
        assert!((now - was).abs() < 0.1 * rough, "moved by {}", now - was);
        // Either side of the smooth surface the sign is its own, beside a
        // buried skin too.
        for (i, p) in nodes(&smooth) {
            let [a, b] = truth(p);
            let own = a.min(b) + now;
            if own.abs() > 0.15 * rough {
                assert_eq!(smooth.dist[i] < 0., own < 0., "at {p:?}: {a}, {b}");
            }
        }
        // Past the band the values are carried on from the bent ones: none
        // steps by more than the way between two nodes.
        let [nx, ny, _] = smooth.dims;
        for (i, _) in nodes(&smooth) {
            for (axis, next) in [1, nx, nx * ny].into_iter().enumerate() {
                let at = [i % nx, i / nx % ny, i / (nx * ny)][axis];
                if at + 1 < smooth.dims[axis] && smooth.dist[i].min(smooth.dist[i + next]) > h {
                    let step = (smooth.dist[i + next] - smooth.dist[i]).abs() / h;
                    assert!(step < 1.01, "a jump of {step} steps past the band");
                }
            }
        }
    }

    #[test]
    fn a_drag_bends_the_same_as_a_first_look_at_its_last_pose() {
        let pose = |k: f32| {
            let mut rows = ring(0, 40, 24, 0.3, [0.; 3]);
            for corner in rows.iter_mut().flat_map(|row| row[1..].chunks_mut(3)) {
                // One side of the ring is drawn out; the rest stays.
                corner[1] += k * (corner[0] - 0.4).max(0.).powi(2);
            }
            rows
        };
        let bits = |vol: Volume| vol.dist.iter().map(|d| d.to_bits()).collect::<Vec<_>>();
        let drawn = |ks: Vec<f32>| {
            // A thread of its own has no seeds kept from before.
            let every = move || {
                let mut last = Vec::new();
                for k in ks {
                    last = bits(grid(&pose(k), FieldPass::ExactEdit, false));
                }
                last
            };
            std::thread::spawn(every).join().unwrap()
        };
        let first = drawn(vec![0.1]);
        assert!(drawn(vec![0., 0.05, 0.1]) == first);
        assert!(drawn(vec![0.1, 0.1]) == first);
        assert!(drawn(vec![0.05]) != first);
    }

    #[test]
    fn flat_facets_leave_the_grid_as_it_was_beside_bent_ones() {
        // A flat-sided block beside a ring: only the ring's own places change.
        let mut rows = ring(0, 40, 24, 0.3, [0.; 3]);
        let block = rows.len() as u32;
        let at = |k: usize| -> V {
            let side = |a: usize| 0.8 * (k >> a & 1) as f32;
            [2. + side(0), side(1) - 0.4, side(2) - 0.4]
        };
        for [a, b, c, d] in [
            [0, 2, 3, 1],
            [4, 5, 7, 6],
            [0, 1, 5, 4],
            [2, 6, 7, 3],
            [0, 4, 6, 2],
            [1, 3, 7, 5],
        ] {
            rows.push(row(1, [at(a), at(b), at(c)]));
            rows.push(row(1, [at(a), at(c), at(d)]));
        }
        let [flat, smooth] = [true, false].map(|flat| grid(&rows, FieldPass::Settled, flat));
        let (mut kept, mut changed) = (0, 0);
        for i in 0..smooth.dist.len() {
            if smooth.guide[i] > block {
                assert_eq!(smooth.dist[i].to_bits(), flat.dist[i].to_bits());
                kept += 1;
            } else if smooth.guide[i] != 0 {
                changed += usize::from(smooth.dist[i] != flat.dist[i]);
            }
        }
        assert!(
            kept > 1000 && changed > 1000,
            "{kept} kept, {changed} changed"
        );
    }

    // A place on a facet itself, to rounding: the scan may have counted that facet under it or not,
    // and the facet may have it a hair over or a hair under. Whatever either says, it lies on the
    // side of the surface the facet stands for (but for places that lie within a thirtieth of a
    // step of that: there either will do). Seen failing on taking the facet's word there.
    #[test]
    fn a_place_on_a_facet_itself_lies_as_its_surface_does_whatever_the_scan_said() {
        let rows = ring(0, 24, 12, 0.3, [0.; 3]);
        let (tris, guides): (Vec<_>, Vec<_>) = facets(&rows).into_iter().unzip();
        let (h, mut looked, mut wrong) = (0.05, [0; 2], 0);
        for (k, (t, guide)) in tris.iter().zip(&guides).enumerate() {
            for place in PLACES {
                let p = over(t, place);
                let own = bent(p, t, guide).distance;
                if own.abs() < h / 30. {
                    continue;
                }
                for said in [0, 1] {
                    let mut vol = Volume::new(p.map(|v| v - h), h, [3; 3]);
                    let mut winding = vec![0i16; 27];
                    (vol.guide[13], vol.dist[13], winding[13]) = (k as u32 + 1, 0., said);
                    bend(&mut vol, &mut winding, &tris, &guides, &mut None);
                    let inside = winding[13] > 0;
                    wrong += usize::from(inside != (own < 0.));
                    looked[usize::from(inside)] += 1;
                }
            }
        }
        println!("{wrong} wrong of {looked:?} places out and in");
        assert!(wrong == 0 && looked.iter().all(|&n| n > 500));
    }
}
