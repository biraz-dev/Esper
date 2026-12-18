//! Small sphere, cube, and cylinder meshes. No external Rust dependencies.
use std::alloc::{GlobalAlloc, Layout, System};
use std::f32::consts::PI;
use std::sync::atomic::{AtomicUsize, Ordering};

/// Counts heap bytes in use, so budgets see what the module holds rather
/// than its linear memory, which never shrinks; and the allocations it was
/// refused (`esper_alloc_refused`).
struct Counting;
static HEAP_BYTES: AtomicUsize = AtomicUsize::new(0);
static HEAP_PEAK: AtomicUsize = AtomicUsize::new(0);
static REFUSED: AtomicUsize = AtomicUsize::new(0);
fn grew(size: usize) {
    let now = HEAP_BYTES.fetch_add(size, Ordering::Relaxed) + size;
    HEAP_PEAK.fetch_max(now, Ordering::Relaxed);
}
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let pointer = System.alloc(layout);
        if pointer.is_null() {
            REFUSED.fetch_add(1, Ordering::Relaxed);
        } else {
            grew(layout.size());
        }
        pointer
    }
    unsafe fn dealloc(&self, pointer: *mut u8, layout: Layout) {
        System.dealloc(pointer, layout);
        HEAP_BYTES.fetch_sub(layout.size(), Ordering::Relaxed);
    }
    unsafe fn realloc(&self, pointer: *mut u8, layout: Layout, size: usize) -> *mut u8 {
        let moved = System.realloc(pointer, layout, size);
        if moved.is_null() {
            REFUSED.fetch_add(1, Ordering::Relaxed);
        } else {
            HEAP_BYTES.fetch_sub(layout.size(), Ordering::Relaxed);
            grew(size);
        }
        moved
    }
}
#[global_allocator]
static ALLOCATOR: Counting = Counting;

/// The most heap bytes allocated at once since the last reset; resetting
/// starts from what is allocated now. Measures a job's true peak.
#[no_mangle]
pub extern "C" fn esper_heap_peak(reset: i32) -> usize {
    let peak = HEAP_PEAK.load(Ordering::Relaxed);
    if reset != 0 {
        HEAP_PEAK.store(HEAP_BYTES.load(Ordering::Relaxed), Ordering::Relaxed);
    }
    peak
}

/// Heap bytes currently allocated by this module.
#[no_mangle]
pub extern "C" fn esper_heap_bytes() -> usize {
    HEAP_BYTES.load(Ordering::Relaxed)
}

/// How many allocations this module has been refused (its memory could not
/// grow far enough). Most of its code stops (a trap) when one is refused, as
/// Rust does; a trap after the count grew is the module out of memory, and
/// the page says so in its own words (src/worker-stop.ts).
#[no_mangle]
pub extern "C" fn esper_alloc_refused() -> usize {
    REFUSED.load(Ordering::Relaxed)
}

/// `[f(0), f(1), f(2)]`: what `[0, 1, 2].map(f)` gives, called in the same
/// order. Hot loops use it because the WebAssembly build keeps a call per
/// element through `array::map` instead of inlining its closure.
#[inline(always)]
pub(crate) fn axes<T>(mut f: impl FnMut(usize) -> T) -> [T; 3] {
    [f(0), f(1), f(2)]
}

/// `array.map(f)` for three elements, written out (see `axes`).
#[inline(always)]
pub(crate) fn map3<T, U>([a, b, c]: [T; 3], mut f: impl FnMut(T) -> U) -> [U; 3] {
    [f(a), f(b), f(c)]
}

/// `array.map(f)` for a cell's eight corners, written out (see `axes`).
#[inline(always)]
pub(crate) fn map8<T, U>([a, b, c, d, e, g, h, i]: [T; 8], mut f: impl FnMut(T) -> U) -> [U; 8] {
    [f(a), f(b), f(c), f(d), f(e), f(g), f(h), f(i)]
}

mod adaptive;
mod cylinder;
mod deform;
mod ellipsoid;
mod fasthash;
pub mod field;
pub mod hollow;
mod jsmath;
pub mod matrix;
mod meshmaster;
mod post;
pub mod printcheck;
mod project;
mod repair;
mod scope;
pub(crate) mod sdf;
mod sharp;
mod stl;
pub mod volume;

const LATITUDES: usize = 32;
const LONGITUDES: usize = 48;
const VERTICES: usize = (LATITUDES - 1) * LONGITUDES * 6;
const FLOATS: usize = VERTICES * 6; // xyz position followed by xyz normal

fn sphere(radius: f32) -> Vec<f32> {
    let mut data = Vec::with_capacity(FLOATS);
    let point = |latitude: usize, longitude: usize| {
        // Share exact pole/seam coordinates between neighboring faces. Tiny
        // sin(PI)/sin(2*PI) residuals otherwise leave an open triangle soup.
        if latitude == 0 {
            return [0., 1., 0.];
        }
        if latitude == LATITUDES {
            return [0., -1., 0.];
        }
        let phi = PI * latitude as f32 / LATITUDES as f32;
        let theta = 2.0 * PI * (longitude % LONGITUDES) as f32 / LONGITUDES as f32;
        [phi.sin() * theta.cos(), phi.cos(), phi.sin() * theta.sin()]
    };
    let mut triangle = |a: [f32; 3], b: [f32; 3], c: [f32; 3]| {
        for normal in [a, b, c] {
            data.extend(normal.map(|component| component * radius));
            data.extend(normal);
        }
    };
    for lat in 0..LATITUDES {
        for lon in 0..LONGITUDES {
            let a = point(lat, lon);
            let b = point(lat + 1, lon);
            let c = point(lat + 1, lon + 1);
            let d = point(lat, lon + 1);
            // Skip degenerate triangles at the two poles; wind faces outward.
            if lat > 0 {
                triangle(a, d, b);
            }
            if lat < LATITUDES - 1 {
                triangle(d, c, b);
            }
        }
    }
    data
}

#[no_mangle]
pub extern "C" fn sphere_vertex_count() -> usize {
    VERTICES
}

/// Transfers a boxed interleaved vertex buffer to the JavaScript caller.
/// A null pointer indicates an invalid radius.
#[no_mangle]
pub extern "C" fn sphere_create(radius: f32) -> *mut f32 {
    if !radius.is_finite() || radius <= 0.0 {
        return std::ptr::null_mut();
    }
    Box::into_raw(sphere(radius).into_boxed_slice()) as *mut f32
}

/// Releases the buffer after JavaScript has copied it out of Wasm memory.
///
/// # Safety
/// `pointer` must be a live pointer returned by sphere_create, freed exactly once.
#[no_mangle]
pub unsafe extern "C" fn sphere_free(pointer: *mut f32) {
    if !pointer.is_null() {
        drop(Box::from_raw(std::ptr::slice_from_raw_parts_mut(
            pointer, FLOATS,
        )));
    }
}

// Extra primitives use the same interleaved xyz-position / xyz-normal format.
fn cube() -> Vec<f32> {
    let mut data = Vec::new();
    let h = 1.0 / 3.0_f32.sqrt();
    for n in [
        [1., 0., 0.],
        [-1., 0., 0.],
        [0., 1., 0.],
        [0., -1., 0.],
        [0., 0., 1.],
        [0., 0., -1.],
    ] {
        let u = if n[0] != 0. {
            [0., 1., 0.]
        } else {
            [1., 0., 0.]
        };
        let v = [
            n[1] * u[2] - n[2] * u[1],
            n[2] * u[0] - n[0] * u[2],
            n[0] * u[1] - n[1] * u[0],
        ];
        let corners = [[-1., -1.], [1., -1.], [1., 1.], [-1., 1.]];
        for index in [0, 1, 2, 0, 2, 3] {
            let [a, b] = corners[index];
            for axis in 0..3 {
                data.push(h * (n[axis] + a * u[axis] + b * v[axis]));
            }
            data.extend(n);
        }
    }
    data
}

fn default_cylinder() -> Vec<f32> {
    cylinder::mesh(cylinder::Parameters::default()).unwrap()
}

/// Primitive kinds: 0 sphere, 1 cube, 2 cylinder.
#[no_mangle]
pub extern "C" fn primitive_float_count(kind: u32) -> usize {
    match kind {
        0 => FLOATS,
        1 => 36 * 6,
        2 => LONGITUDES * 12 * 6,
        _ => 0,
    }
}

#[no_mangle]
pub extern "C" fn primitive_create(kind: u32) -> *mut f32 {
    let data = match kind {
        0 => sphere(1.),
        1 => cube(),
        2 => default_cylinder(),
        _ => return std::ptr::null_mut(),
    };
    Box::into_raw(data.into_boxed_slice()) as *mut f32
}

/// # Safety
/// Pass a live primitive_create pointer and its original kind, exactly once.
#[no_mangle]
pub unsafe extern "C" fn primitive_free(pointer: *mut f32, kind: u32) {
    if !pointer.is_null() {
        drop(Box::from_raw(std::ptr::slice_from_raw_parts_mut(
            pointer,
            primitive_float_count(kind),
        )));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::{HashMap, HashSet};

    #[test]
    fn allocations_the_system_refuses_are_counted() {
        // Far more than any computer has: refused for a new buffer (alloc)
        // and for one grown (realloc). (Other tests may count meanwhile, but
        // never down.)
        let huge = isize::MAX as usize / 2;
        let before = esper_alloc_refused();
        let mut new: Vec<u8> = Vec::new();
        assert!(new.try_reserve_exact(huge).is_err());
        let after_new = esper_alloc_refused();
        assert!(after_new > before, "a new buffer refused");
        let mut grown = vec![1u8];
        assert!(grown.try_reserve_exact(huge).is_err());
        assert!(esper_alloc_refused() > after_new, "a buffer grown refused");
    }

    #[test]
    fn sphere_faces_weld_exactly_into_a_closed_oriented_surface() {
        for radius in [0.25, 1.0, 2.0] {
            let data = sphere(radius);
            let mut vertices = HashSet::new();
            let mut edges = HashMap::<([u32; 3], [u32; 3]), [usize; 2]>::new();
            for face in data.as_chunks::<18>().0 {
                let points: Vec<[u32; 3]> = face
                    .as_chunks::<6>()
                    .0
                    .iter()
                    .map(|vertex| {
                        assert!(vertex.iter().all(|value| value.is_finite()));
                        std::array::from_fn(|axis| {
                            let value = vertex[axis];
                            if value == 0. {
                                0
                            } else {
                                value.to_bits()
                            }
                        })
                    })
                    .collect();
                vertices.extend(points.iter().copied());
                for (a, b) in [(0, 1), (1, 2), (2, 0)] {
                    assert_ne!(points[a], points[b]);
                    let forward = points[a] < points[b];
                    let key = if forward {
                        (points[a], points[b])
                    } else {
                        (points[b], points[a])
                    };
                    edges.entry(key).or_default()[usize::from(!forward)] += 1;
                }
            }
            assert_eq!(vertices.len(), (LATITUDES - 1) * LONGITUDES + 2);
            assert!(edges.values().all(|directions| *directions == [1, 1]));
            assert_eq!(vertices.len() + VERTICES / 3, edges.len() + 2);
        }
    }

    #[test]
    fn extra_primitives_have_valid_normals_and_outward_faces() {
        for (kind, data) in [(1, cube()), (2, default_cylinder())] {
            assert_eq!(data.len(), primitive_float_count(kind));
            for vertex in data.as_chunks::<6>().0 {
                assert!(vertex.iter().all(|value| value.is_finite()));
                assert!((vertex[3..].iter().map(|v| v * v).sum::<f32>() - 1.).abs() < 1e-5);
                assert!(vertex[..3].iter().map(|v| v * v).sum::<f32>() <= 1.00001);
            }
            for f in data.as_chunks::<18>().0 {
                let u = [f[6] - f[0], f[7] - f[1], f[8] - f[2]];
                let v = [f[12] - f[0], f[13] - f[1], f[14] - f[2]];
                let cross = [
                    u[1] * v[2] - u[2] * v[1],
                    u[2] * v[0] - u[0] * v[2],
                    u[0] * v[1] - u[1] * v[0],
                ];
                assert!((0..3).map(|i| cross[i] * f[i + 3]).sum::<f32>() > 0.);
            }
        }
    }

    #[test]
    fn all_primitive_exports_allocate_and_release() {
        for kind in 0..3 {
            let pointer = primitive_create(kind);
            assert!(!pointer.is_null());
            unsafe {
                primitive_free(pointer, kind);
            }
        }
        assert!(primitive_create(99).is_null());
        assert_eq!(primitive_float_count(99), 0);
    }

    #[test]
    fn radius_normals_and_winding_are_correct() {
        for radius in [0.25, 1.0, 2.0] {
            let data = sphere(radius);
            assert_eq!(data.len(), FLOATS);
            for vertex in data.as_chunks::<6>().0 {
                let length = |v: &[f32]| v.iter().map(|x| x * x).sum::<f32>().sqrt();
                assert!((length(&vertex[..3]) - radius).abs() < 1e-5);
                assert!((length(&vertex[3..]) - 1.0).abs() < 1e-5);
                for axis in 0..3 {
                    assert!((vertex[axis] / radius - vertex[axis + 3]).abs() < 1e-5);
                }
            }
            for face in data.as_chunks::<18>().0 {
                let u: Vec<_> = (0..3).map(|i| face[6 + i] - face[i]).collect();
                let v: Vec<_> = (0..3).map(|i| face[12 + i] - face[i]).collect();
                let cross = [
                    u[1] * v[2] - u[2] * v[1],
                    u[2] * v[0] - u[0] * v[2],
                    u[0] * v[1] - u[1] * v[0],
                ];
                assert!((0..3).map(|i| cross[i] * face[i]).sum::<f32>() > 0.0);
            }
        }
    }

    #[test]
    fn exported_buffer_can_be_created_and_freed() {
        for radius in [0.25, 1.0, 2.0] {
            let pointer = sphere_create(radius);
            assert!(!pointer.is_null());
            unsafe {
                sphere_free(pointer);
            }
        }
        for radius in [0.0, -1.0, f32::NAN, f32::INFINITY] {
            assert!(sphere_create(radius).is_null());
        }
    }
}
