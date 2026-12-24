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

/// Where a place meets a flat facet: the nearest point's share of each corner,
/// and the way from that point to the place.
struct Foot {
    shares: V,
    offset: V,
}
impl Foot {
    // The same decisions as Triangle::distance2, which gives only how far.
    fn new(p: V, t: &Triangle) -> Self {
        let mut best = f32::MAX;
        let mut found = None;
        let mut across = [0.; 3];
        for i in 0..3 {
            let d = sub(p, t.p[i]);
            let e = t.edge[i];
            across[i] = dot(d, t.inward[i]);
            if across[i] >= 0. {
                continue;
            }
            let along = dot(e, d) * t.inv_len[i];
            let next = (i + 1) % 3;
            let mut shares = [0.; 3];
            if along > 0. && along < 1. {
                shares[i] = 1. - along;
                shares[next] = along;
                return Self {
                    shares,
                    offset: add(d, e, -along),
                };
            }
            let (corner, offset) = if along <= 0. {
                (i, d)
            } else {
                (next, add(d, e, -1.))
            };
            if sq(offset) < best {
                best = sq(offset);
                shares[corner] = 1.;
                found = Some(Self { shares, offset });
            }
        }
        found.unwrap_or_else(|| {
            // Each edge's line is as far off as the share of the corner opposite it.
            let sum = (across[0] + across[1] + across[2]).max(f32::MIN_POSITIVE);
            let height = dot(sub(p, t.p[0]), t.n);
            Self {
                shares: [across[1] / sum, across[2] / sum, across[0] / sum],
                offset: t.n.map(|n| n * height),
            }
        })
    }
}

/// The distance from `p` to the smooth surface that `triangle` stands for, by
/// the normals of its corners (`guide`).
pub(crate) fn bent(p: V, triangle: &Triangle, guide: &GuideTriangle) -> Bent {
    let lab;
    let guide = if option_env!("BENT_NORMALS").is_some() {
        lab = GuideTriangle {
            bend: guide.normals,
            crisp: guide.sharp,
            ..guide.clone()
        };
        &lab
    } else {
        guide
    };
    let foot = Foot::new(p, triangle);
    let point = sub(p, foot.offset);
    let (lift, normal) = swell(point, foot.shares, triangle, guide);
    let height = dot(foot.offset, normal);
    if lift == [0.; 3] {
        // A flat facet, or a sharp edge's own line: the flat distance, to the bit.
        return Bent {
            distance: triangle.distance2(p).sqrt().copysign(height),
            normal,
            point,
        };
    }
    let rest = sub(foot.offset, lift);
    let height = dot(rest, normal);
    // Past a sharp edge the way to the surface leaves the normal: its whole length counts there.
    let crisp = dot(foot.shares, guide.crisp).min(1.);
    let distance = if crisp > 0. {
        let aside = sq(add(rest, normal, -height));
        (height * height + crisp * crisp * aside)
            .sqrt()
            .copysign(height)
    } else {
        height
    };
    Bent {
        distance,
        normal,
        point: add(point, lift, 1.),
    }
}

/// How far the smooth surface stands from the flat facet's point `q`, and its normal there.
fn swell(q: V, shares: V, t: &Triangle, guide: &GuideTriangle) -> (V, V) {
    if guide.planar {
        return ([0.; 3], t.n);
    }
    let normal = (0..3).fold([0.; 3], |n, c| add(n, guide.bend[c], shares[c]));
    let length = sq(normal).sqrt();
    // A collapsed facet has no normals to bend it by.
    if !(length > 0.5) {
        return ([0.; 3], t.n);
    }
    // The lift dies away towards a sharp edge, whose own line stays where it is.
    let soft = (1. - dot(shares, guide.crisp)).max(0.);
    let lift = (0..3).fold([0.; 3], |lift, c| {
        let rise = 0.5 * dot(sub(t.p[c], q), guide.bend[c]) - PUSH * guide.inset[c];
        add(lift, guide.bend[c], shares[c] * soft * rise)
    });
    (lift, normal.map(|n| n / length))
}

const PUSH: f32 = match option_env!("BENT_PUSH") {
    Some(text) => (text.as_bytes()[0] - b'0') as f32,
    None => 0.,
};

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
    let [nx, ny, nz] = vol.dims;
    for z in 0..nz {
        for y in 0..ny {
            let row = vol.idx(0, y, z);
            for first in (0..nx).step_by(8) {
                let run = first..(first + 8).min(nx);
                if vol.guide[row + run.start..row + run.end]
                    .iter()
                    .all(|&id| id == 0)
                {
                    continue;
                }
                for x in run {
                    let i = row + x;
                    let id = vol.guide[i] as usize;
                    if id == 0 || guides[id - 1].planar {
                        continue;
                    }
                    let p = vol.world(x, y, z);
                    let (triangle, guide) = (&tris[id - 1], &guides[id - 1]);
                    let to = bent(p, triangle, guide);
                    let foot = Foot::new(p, triangle);
                    let flat = dot(foot.offset, to.normal);
                    vol.dist[i] = to.distance * to.distance;
                    let lift = sub(sub(p, foot.offset), to.point);
                    if flat.abs() < 1e-4 * vol.h {
                        if lift != [0.; 3] {
                            let bins = bins.get_or_insert_with(|| ScanBins::new(vol, tris));
                            winding[i] = bins.winding(vol, tris, add(p, lift, 1.)) as i16;
                        }
                    } else if flat > 0. && to.distance <= 0. {
                        winding[i] += 1;
                    } else if flat < 0. && to.distance > 0. && winding[i] > 0 {
                        winding[i] -= 1;
                    }
                }
            }
        }
    }
}
