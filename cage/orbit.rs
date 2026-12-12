//! Inputs and readback for the optional WebGL camera preview. The GPU uses
//! the settled field, material and tile intervals of the CPU ray marcher.
use super::{
    preview, supported_frame, Camera, RefCell, SCENE, STRIPE_SAMPLES, STUDIO_SIZE, TILE, V,
};

#[no_mangle]
pub extern "C" fn orbit_distances() -> *const f32 {
    SCENE.with_borrow(|s| s.volume.dist.as_ptr())
}

#[no_mangle]
pub extern "C" fn orbit_normals() -> *const i16 {
    SCENE.with_borrow(|s| s.normals.as_ptr().cast())
}

#[no_mangle]
pub extern "C" fn orbit_lighting() -> *const f32 {
    SCENE.with_borrow(|s| s.studio.lut.as_ptr().cast())
}

#[no_mangle]
pub extern "C" fn orbit_lighting_size() -> usize {
    SCENE.with_borrow(|s| {
        if s.studio.reflection_lines {
            STRIPE_SAMPLES
        } else {
            STUDIO_SIZE
        }
    })
}

#[no_mangle]
pub extern "C" fn orbit_tile_size() -> usize {
    TILE
}

// Keep the camera arithmetic in single precision on both render paths.
// First four vectors are the ray origin, x/y offsets and direction in voxels.
// The remaining vectors carry camera axes, studio rotation and world units.
thread_local! {
    static PARAMETERS: RefCell<[V; 9]> = const { RefCell::new([[0.; 3]; 9]) };
}

#[no_mangle]
pub extern "C" fn orbit_ranges(
    w: usize,
    h: usize,
    yaw: f32,
    pitch: f32,
    span: f32,
    x: f32,
    y: f32,
    z: f32,
) -> *const f32 {
    assert!(supported_frame(w, h));
    SCENE.with_borrow_mut(|s| {
        let c = Camera::new(w, h, yaw, pitch, span, [x, y, z]);
        let inv = 1. / s.volume.h;
        PARAMETERS.with_borrow_mut(|parameters| {
            *parameters = [
                std::array::from_fn(|a| (c.target[a] - s.volume.origin[a]) * inv),
                c.r.map(|v| v * c.pixel * inv),
                c.u.map(|v| -v * c.pixel * inv),
                c.f.map(|v| -v * inv),
                c.r,
                c.u,
                c.f,
                [s.studio.rotation[0], s.studio.rotation[1], s.volume.h],
                [c.pixel, c.hit_tolerance(s.volume.h), 0.],
            ];
        });
        s.begin_view(c);
        s.ranges.as_ptr().cast()
    })
}

#[no_mangle]
pub extern "C" fn orbit_parameters() -> *const f32 {
    PARAMETERS.with_borrow(|p| p.as_ptr().cast())
}

#[no_mangle]
pub extern "C" fn orbit_pixels() -> *mut u8 {
    SCENE.with_borrow_mut(|s| s.pixels.as_mut_ptr())
}

#[no_mangle]
pub extern "C" fn orbit_resolve(w: usize, h: usize) {
    SCENE.with_borrow_mut(|s| {
        assert!(supported_frame(w, h) && s.samples.len() == w * h);
        s.guard_row = None;
        s.preview_camera = None;
        for (pixel, sample) in s
            .pixels
            .as_chunks_mut::<4>()
            .0
            .iter_mut()
            .zip(&mut s.samples)
        {
            if pixel[3] == 255 {
                *sample = preview::HIT;
            } else {
                // Alpha 1 carries the quantized distance for a grazing miss.
                *sample = if pixel[3] == 1 {
                    preview::MISS_DISTANCE | u16::from(pixel[0])
                } else {
                    0
                };
                pixel.fill(0);
            }
        }
        preview::resolve(&s.samples, &mut s.pixels, w, h);
    });
}
