//! Editable capped frustums: a straight side profile, optional rim chamfers,
//! and closed radial faces for partial sweeps. Buffers are position/normal pairs.
use std::f32::consts::PI;

#[derive(Clone, Copy, Debug)]
pub struct Parameters {
    pub top: f32,
    pub bottom: f32,
    pub height: f32,
    pub facets: u32,
    pub top_bevel: f32,
    pub bottom_bevel: f32,
    pub sweep: f32,
}

impl Default for Parameters {
    fn default() -> Self {
        Self {
            top: 1.0 / 2.0_f32.sqrt(),
            bottom: 1.0 / 2.0_f32.sqrt(),
            height: 2.0_f32.sqrt(),
            facets: 48,
            top_bevel: 0.,
            bottom_bevel: 0.,
            sweep: 360.,
        }
    }
}

impl Parameters {
    fn valid(self) -> bool {
        [
            self.top,
            self.bottom,
            self.height,
            self.top_bevel,
            self.bottom_bevel,
            self.sweep,
        ]
        .iter()
        .all(|value| value.is_finite())
            && self.top >= 0.
            && self.bottom >= 0.
            && self.top.max(self.bottom) > 0.
            && self.top <= 10_000.
            && self.bottom <= 10_000.
            && (0.0001..=10_000.).contains(&self.height)
            && (3..=128).contains(&self.facets)
            && self.top_bevel >= 0.
            && self.bottom_bevel >= 0.
            && (1.0..=360.0).contains(&self.sweep)
    }
}

type Point = [f32; 3];

fn cross(a: Point, b: Point) -> Point {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}
fn sub(a: Point, b: Point) -> Point {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn triangle(data: &mut Vec<f32>, points: [Point; 3], normals: [Point; 3]) {
    let area = cross(sub(points[1], points[0]), sub(points[2], points[0]));
    // Cone tips collapse one triangle of a quad; never emit that zero-area face.
    if area.iter().all(|component| *component == 0.) {
        return;
    }
    for (point, normal) in points.into_iter().zip(normals) {
        data.extend(point);
        data.extend(normal);
    }
}

pub fn mesh(p: Parameters) -> Option<Vec<f32>> {
    if !p.valid() {
        return None;
    }
    // Radius describes the original outer rim. A bevel trims its flat cap and
    // meets the original tapered side. Shallower shoulder depth on steep tapers
    // prevents an inward-folding chamfer or overlapping top/bottom shoulders.
    let top_bevel = p.top_bevel.min(p.top * 0.95).min(p.height * 0.45);
    let bottom_bevel = p.bottom_bevel.min(p.bottom * 0.95).min(p.height * 0.45);
    let slope = (p.top - p.bottom) / p.height;
    let top_depth = top_bevel / (1. + slope.abs());
    let bottom_depth = bottom_bevel / (1. + slope.abs());
    let half = p.height / 2.;
    let mut profile = vec![[p.bottom - bottom_bevel, -half]];
    if bottom_bevel > 0. {
        profile.push([p.bottom + slope * bottom_depth, -half + bottom_depth]);
    }
    if top_bevel > 0. {
        profile.push([p.top - slope * top_depth, half - top_depth]);
    }
    profile.push([p.top - top_bevel, half]);

    let full = p.sweep == 360.;
    let sweep = p.sweep * PI / 180.;
    let angles: Vec<_> = (0..=p.facets)
        .map(|index| {
            // Share exact seam coordinates instead of the rounded sin(2π).
            let angle = if full && index == p.facets {
                0.
            } else {
                sweep * index as f32 / p.facets as f32
            };
            let (sin, cos) = angle.sin_cos();
            (cos, sin)
        })
        .collect();
    let point = |ring: [f32; 2], index: usize| -> Point {
        [
            ring[0] * angles[index].0,
            ring[1],
            ring[0] * angles[index].1,
        ]
    };
    let mut data = Vec::new();
    for rings in profile.windows(2) {
        let [low, high] = [rings[0], rings[1]];
        let dy = high[1] - low[1];
        let dr = high[0] - low[0];
        let length = dy.hypot(dr);
        let normal = |index: usize| -> Point {
            [
                angles[index].0 * dy / length,
                -dr / length,
                angles[index].1 * dy / length,
            ]
        };
        for index in 0..p.facets as usize {
            let a = point(low, index);
            let b = point(high, index);
            let c = point(low, index + 1);
            let d = point(high, index + 1);
            triangle(
                &mut data,
                [a, b, c],
                [normal(index), normal(index), normal(index + 1)],
            );
            triangle(
                &mut data,
                [b, d, c],
                [normal(index), normal(index + 1), normal(index + 1)],
            );
        }
    }
    // Flat cap fans. Zero-radius caps at cone tips produce no triangles.
    for (ring, top) in [(profile[0], false), (*profile.last().unwrap(), true)] {
        let normal = [0., if top { 1. } else { -1. }, 0.];
        for index in 0..p.facets as usize {
            let a = point(ring, index);
            let b = point(ring, index + 1);
            let points = if top {
                [[0., ring[1], 0.], b, a]
            } else {
                [[0., ring[1], 0.], a, b]
            };
            triangle(&mut data, points, [normal; 3]);
        }
    }
    if !full {
        for (index, start) in [(0, true), (p.facets as usize, false)] {
            let (cos, sin) = angles[index];
            let normal = if start {
                [sin, 0., -cos]
            } else {
                [-sin, 0., cos]
            };
            // Subdivide the axis alongside the profile so every boundary edge
            // is shared, including where a chamfer meets the radial cut face.
            for rings in profile.windows(2) {
                let [low, high] = [rings[0], rings[1]];
                let a = [0., low[1], 0.];
                let b = point(low, index);
                let c = [0., high[1], 0.];
                let d = point(high, index);
                if start {
                    triangle(&mut data, [a, c, b], [normal; 3]);
                    triangle(&mut data, [b, c, d], [normal; 3]);
                } else {
                    triangle(&mut data, [a, b, c], [normal; 3]);
                    triangle(&mut data, [b, d, c], [normal; 3]);
                }
            }
        }
    }
    Some(data)
}

fn parameters(
    top: f32,
    bottom: f32,
    height: f32,
    facets: u32,
    top_bevel: f32,
    bottom_bevel: f32,
    sweep: f32,
) -> Parameters {
    Parameters {
        top,
        bottom,
        height,
        facets,
        top_bevel,
        bottom_bevel,
        sweep,
    }
}

/// Returns the exact interleaved float count, or zero for invalid parameters.
#[no_mangle]
pub extern "C" fn cylinder_float_count(
    top: f32,
    bottom: f32,
    height: f32,
    facets: u32,
    top_bevel: f32,
    bottom_bevel: f32,
    sweep: f32,
) -> usize {
    mesh(parameters(
        top,
        bottom,
        height,
        facets,
        top_bevel,
        bottom_bevel,
        sweep,
    ))
    .map_or(0, |data| data.len())
}

/// Transfers an interleaved boxed buffer. Copy it before calling cylinder_free.
#[no_mangle]
pub extern "C" fn cylinder_create(
    top: f32,
    bottom: f32,
    height: f32,
    facets: u32,
    top_bevel: f32,
    bottom_bevel: f32,
    sweep: f32,
) -> *mut f32 {
    let Some(data) = mesh(parameters(
        top,
        bottom,
        height,
        facets,
        top_bevel,
        bottom_bevel,
        sweep,
    )) else {
        return std::ptr::null_mut();
    };
    Box::into_raw(data.into_boxed_slice()) as *mut f32
}

/// # Safety
/// Pass a live cylinder_create pointer and its exact cylinder_float_count,
/// exactly once. No Rust allocation may retain a reference after this call.
#[no_mangle]
pub unsafe extern "C" fn cylinder_free(pointer: *mut f32, float_count: usize) {
    if !pointer.is_null() {
        drop(Box::from_raw(std::ptr::slice_from_raw_parts_mut(
            pointer,
            float_count,
        )));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    fn verify(p: Parameters) -> Vec<f32> {
        let data = mesh(p).unwrap();
        assert!(!data.is_empty());
        assert_eq!(data.len() % 18, 0);
        let mut edges = BTreeMap::new();
        // Profiles are reused exactly. Canonicalize signed zero, then verify
        // shared edges bit-for-bit rather than rounding away tiny valid facets.
        let key = |point: &[f32]| -> [u32; 3] {
            [0, 1, 2].map(|i| {
                if point[i] == 0. {
                    0
                } else {
                    point[i].to_bits()
                }
            })
        };
        for face in data.as_chunks::<18>().0 {
            let a = [face[0], face[1], face[2]];
            let b = [face[6], face[7], face[8]];
            let c = [face[12], face[13], face[14]];
            let area = cross(sub(b, a), sub(c, a));
            assert!(area.iter().any(|value| *value != 0.), "degenerate {p:?}");
            for vertex in face.as_chunks::<6>().0 {
                assert!(vertex.iter().all(|value| value.is_finite()));
                assert!((vertex[3..].iter().map(|v| v * v).sum::<f32>() - 1.).abs() < 1e-5);
                assert!(
                    (0..3).map(|i| area[i] * vertex[i + 3]).sum::<f32>() > 0.,
                    "winding {p:?}"
                );
            }
            for (a, b) in [(key(&a), key(&b)), (key(&b), key(&c)), (key(&c), key(&a))] {
                assert_ne!(a, b, "collapsed edge {p:?}");
                let edge = if a < b { (a, b) } else { (b, a) };
                let value = edges.entry(edge).or_insert((0, 0));
                value.0 += 1;
                value.1 += if a < b { 1 } else { -1 };
            }
        }
        assert!(
            edges
                .values()
                .all(|&(count, winding)| count == 2 && winding == 0),
            "not watertight {p:?}: {:?}",
            edges
                .iter()
                .filter(|(_, &(count, winding))| count != 2 || winding != 0)
                .take(8)
                .collect::<Vec<_>>()
        );
        data
    }

    #[test]
    fn sweeps_cones_and_chamfers_are_closed_with_outward_unit_normals() {
        for sweep in [30., 90., 180., 270., 360.] {
            for (top, bottom) in [(1., 1.), (0., 1.), (1., 0.), (0.2, 1.), (1., 0.2)] {
                for (top_bevel, bottom_bevel) in
                    [(0., 0.), (0.1, 0.), (0., 0.1), (0.2, 0.2), (9., 9.)]
                {
                    verify(Parameters {
                        top,
                        bottom,
                        height: 2.,
                        facets: 12,
                        top_bevel,
                        bottom_bevel,
                        sweep,
                    });
                }
            }
        }
    }

    #[test]
    fn height_radius_facets_and_sweep_have_expected_bounds_and_counts() {
        let p = Parameters {
            top: 0.5,
            bottom: 1.,
            height: 3.,
            facets: 8,
            ..Parameters::default()
        };
        let data = verify(p);
        assert_eq!(data.len(), 8 * 12 * 6);
        let min_y = data
            .as_chunks::<6>()
            .0
            .iter()
            .map(|v| v[1])
            .fold(f32::INFINITY, f32::min);
        let max_y = data
            .as_chunks::<6>()
            .0
            .iter()
            .map(|v| v[1])
            .fold(f32::NEG_INFINITY, f32::max);
        assert_eq!((min_y, max_y), (-1.5, 1.5));
        for vertex in data.as_chunks::<6>().0 {
            let expected = if vertex[1] < 0. { 1. } else { 0.5 };
            assert!(vertex[0].hypot(vertex[2]) <= expected + 1e-5);
        }
        let half = verify(Parameters { sweep: 180., ..p });
        assert!(half.as_chunks::<6>().0.iter().all(|v| v[2] >= -1e-5));
        assert_eq!(half.len(), (8 * 12 + 12) * 6);
        let cone = verify(Parameters { top: 0., ..p });
        assert_eq!(cone.len(), 8 * 6 * 6);
    }

    #[test]
    fn independent_bevels_trim_only_their_own_flat_rim_and_clamp_safely() {
        let p = Parameters {
            top: 1.,
            bottom: 1.,
            height: 2.,
            top_bevel: 0.2,
            ..Parameters::default()
        };
        let data = verify(p);
        let top_radius = data
            .as_chunks::<6>()
            .0
            .iter()
            .filter(|v| v[1] == 1.)
            .map(|v| v[0].hypot(v[2]))
            .fold(0., f32::max);
        let bottom_radius = data
            .as_chunks::<6>()
            .0
            .iter()
            .filter(|v| v[1] == -1.)
            .map(|v| v[0].hypot(v[2]))
            .fold(0., f32::max);
        assert!((top_radius - 0.8).abs() < 1e-5);
        assert!((bottom_radius - 1.).abs() < 1e-5);
        assert_eq!(
            mesh(Parameters {
                top_bevel: 100.,
                ..p
            })
            .unwrap(),
            mesh(Parameters {
                top_bevel: 0.9,
                ..p
            })
            .unwrap()
        );
        verify(Parameters {
            top: 10.,
            bottom: 0.1,
            height: 0.1,
            top_bevel: 1.,
            bottom_bevel: 1.,
            ..p
        });
    }

    #[test]
    fn editor_limits_keep_tiny_sweeps_and_large_tapers_finite_and_closed() {
        for height in [0.01, 100.] {
            for facets in [3, 128] {
                for sweep in [1., 180., 359., 360.] {
                    for (top, bottom) in [
                        (0., 0.01),
                        (0.01, 0.),
                        (0.01, 100.),
                        (100., 0.01),
                        (100., 100.),
                    ] {
                        verify(Parameters {
                            top,
                            bottom,
                            height,
                            facets,
                            top_bevel: 100.,
                            bottom_bevel: 100.,
                            sweep,
                        });
                    }
                }
            }
        }
    }

    #[test]
    fn invalid_inputs_are_rejected_and_dynamic_buffers_allocate_and_release() {
        let p = Parameters::default();
        for invalid in [
            Parameters { top: -1., ..p },
            Parameters {
                top: 0.,
                bottom: 0.,
                ..p
            },
            Parameters { height: 0., ..p },
            Parameters { facets: 2, ..p },
            Parameters { facets: 129, ..p },
            Parameters { sweep: 0., ..p },
            Parameters { sweep: 361., ..p },
            Parameters {
                top_bevel: -1.,
                ..p
            },
            Parameters {
                height: f32::NAN,
                ..p
            },
            Parameters {
                bottom: f32::INFINITY,
                ..p
            },
        ] {
            assert!(mesh(invalid).is_none());
            assert_eq!(
                cylinder_float_count(
                    invalid.top,
                    invalid.bottom,
                    invalid.height,
                    invalid.facets,
                    invalid.top_bevel,
                    invalid.bottom_bevel,
                    invalid.sweep
                ),
                0
            );
            assert!(cylinder_create(
                invalid.top,
                invalid.bottom,
                invalid.height,
                invalid.facets,
                invalid.top_bevel,
                invalid.bottom_bevel,
                invalid.sweep
            )
            .is_null());
        }
        for p in [
            p,
            Parameters {
                top: 0.,
                sweep: 270.,
                ..p
            },
            Parameters {
                top_bevel: 0.1,
                bottom_bevel: 0.2,
                sweep: 90.,
                ..p
            },
        ] {
            let count = cylinder_float_count(
                p.top,
                p.bottom,
                p.height,
                p.facets,
                p.top_bevel,
                p.bottom_bevel,
                p.sweep,
            );
            let pointer = cylinder_create(
                p.top,
                p.bottom,
                p.height,
                p.facets,
                p.top_bevel,
                p.bottom_bevel,
                p.sweep,
            );
            assert!(!pointer.is_null());
            unsafe {
                assert_eq!(std::slice::from_raw_parts(pointer, count), mesh(p).unwrap());
                cylinder_free(pointer, count);
            }
        }
    }
}
