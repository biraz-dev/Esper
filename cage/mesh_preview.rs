//! Inspect the actual export in an isolated worker. The editor's field,
//! acceleration structures and camera remain unchanged. The CPU depth
//! buffer also works on systems with WebGL disabled.
use crate::{add, dot, norm, Camera, SurfaceMesh, V};

#[derive(Default)]
struct Preview {
    mesh: SurfaceMesh,
    normals: Vec<V>,
    projected: Vec<V>,
    pixels: Vec<[u8; 4]>,
    depth: Vec<f32>,
    #[cfg(target_arch = "wasm32")]
    bounds: [f32; 5],
}
#[inline(always)]
fn shade(n: V, line: f32) -> [u8; 4] {
    let n = norm(n);
    let diffuse = (dot(n, [-0.42, 0.66, 0.62]) * 0.68 + 0.32).max(0.);
    let gloss = dot(n, [-0.23, 0.37, 0.90]).max(0.).powi(34);
    let rim = (1. - n[2].abs()).clamp(0., 1.).powi(3);
    let light = diffuse * 118. + gloss * 48. + rim * 35.;
    let base = [
        55. + light + rim * 12.,
        73. + light + rim * 22.,
        79. + light + rim * 26.,
    ];
    let c = add(base, add([13., 40., 45.], base, -1.), line);
    [c[0] as u8, c[1] as u8, c[2] as u8, 255]
}
fn rotated(c: Camera, p: V) -> V {
    [dot(p, c.r), dot(p, c.u), dot(p, c.f)]
}
fn project(c: Camera, p: V) -> V {
    let [x, y, z] = rotated(c, add(p, c.target, -1.));
    [
        (c.w as f32 - 1.) * 0.5 + x / c.pixel,
        (c.h as f32 - 1.) * 0.5 - y / c.pixel,
        z,
    ]
}
fn area(a: V, b: V, x: f32, y: f32) -> f32 {
    (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0])
}
fn alt(a: V, b: V, area: f32) -> f32 {
    area / ((b[0] - a[0]).powi(2) + (b[1] - a[1]).powi(2))
        .sqrt()
        .max(1e-10)
}
impl Preview {
    // Compute normals before splitting the quads. OBJ needs normals that
    // respect both diagonals. From here on, the inspector and its Save GLB
    // action only need the final GLB triangles.
    fn set_mesh(&mut self, mut mesh: SurfaceMesh, normals: Vec<V>) {
        let triangles = mesh.glb_triangles().collect();
        mesh.quads = Vec::new();
        mesh.triangles = triangles;
        // Keep the frame allocations when switching density.
        self.mesh = mesh;
        self.normals = normals;
    }

    fn draw(&mut self, c: Camera, wire: bool, scale: f32) {
        self.pixels.clear();
        self.pixels.resize(c.w * c.h, [0; 4]);
        self.depth.clear();
        self.depth.resize(c.w * c.h, f32::NEG_INFINITY);
        self.projected.clear();
        self.projected
            .extend(self.mesh.positions.iter().map(|&p| project(c, p)));
        for &ids in &self.mesh.triangles {
            let [a, b, d] = ids.map(|i| self.projected[i as usize]);
            let signed = area(a, b, d[0], d[1]);
            // The watertight GLB uses counterclockwise front faces. View-space
            // y points downward, so a visible triangle has a negative area.
            if signed > -1e-9 {
                continue;
            }
            let lower = |k: usize| a[k].min(b[k]).min(d[k]).ceil() as usize;
            let upper = |k: usize| a[k].max(b[k]).max(d[k]).floor() as usize;
            let x0 = lower(0);
            let x1 = upper(0).min(c.w - 1);
            let y0 = lower(1);
            let y1 = upper(1).min(c.h - 1);
            if x0 > x1 || y0 > y1 {
                continue;
            }
            let inv = signed.recip();
            let heights = if wire {
                let h = signed.abs() / scale;
                [alt(b, d, h), alt(d, a, h), alt(a, b, h)]
            } else {
                [0.; 3]
            };
            // Fade subpixel wires instead of filling an entire dense face
            // with the line color when looking at the whole model.
            let opacity = if wire {
                (0.29 + 0.16 * heights[0].min(heights[1]).min(heights[2])).min(1.)
            } else {
                0.
            };
            let [na, nb, nd] = ids.map(|i| self.normals[i as usize]);
            for y in y0..=y1 {
                for x in x0..=x1 {
                    let f = x as f32;
                    let g = y as f32;
                    let u = area(b, d, f, g) * inv;
                    let v = area(d, a, f, g) * inv;
                    let w = area(a, b, f, g) * inv;
                    if u < -1e-5 || v < -1e-5 || w < -1e-5 {
                        continue;
                    }
                    let z = u * a[2] + v * b[2] + w * d[2];
                    let i = y * c.w + x;
                    if z <= self.depth[i] {
                        continue;
                    }
                    self.depth[i] = z;
                    let line = if wire {
                        let edge = (u * heights[0]).min(v * heights[1]).min(w * heights[2]);
                        (0.86 - edge).clamp(0., 0.78) * opacity
                    } else {
                        0.
                    };
                    let n = std::array::from_fn(|j| u * na[j] + v * nb[j] + w * nd[j]);
                    self.pixels[i] = shade(rotated(c, n), line);
                }
            }
        }
    }
    fn mark(&mut self, c: Camera, risks: &[V], pitch: f32, scale: f32) {
        let radius = (pitch / c.pixel * 1.4).clamp(4. * scale, 28. * scale);
        for &p in risks {
            let [x, y, z] = project(c, p);
            for iy in ((y - radius) as usize)..=((y + radius) as usize).min(c.h - 1) {
                for ix in ((x - radius) as usize)..=((x + radius) as usize).min(c.w - 1) {
                    let i = iy * c.w + ix;
                    let d2 = (ix as f32 - x).powi(2) + (iy as f32 - y).powi(2);
                    if d2 > radius * radius || self.depth[i] > z + pitch * 2.5 {
                        continue;
                    }
                    let t = 1. - d2 / (radius * radius);
                    let pixel = &mut self.pixels[i];
                    if pixel[3] == 0 {
                        *pixel = [255, 162, 48, (t * 135.) as u8];
                    } else {
                        for (v, color) in pixel.iter_mut().zip([255., 162., 48.]) {
                            *v = (*v as f32 + (color - *v as f32) * t * 0.82) as u8;
                        }
                    }
                }
            }
        }
    }
}

#[cfg(target_arch = "wasm32")]
mod wasm {
    use super::*;
    use crate::{export_density, mesh, SCENE};
    use std::cell::RefCell;
    thread_local! {static PREVIEW: RefCell<Preview>=RefCell::new(Preview::default());}
    #[no_mangle]
    pub extern "C" fn inspect_mesh(fine: bool, yaw: f32, pitch: f32) -> usize {
        SCENE.with_borrow(|scene| {
            let mesh = mesh::extract_at_density(&scene.volume, export_density(fine));
            let count = 2 * mesh.quads.len() + mesh.triangles.len();
            if count == 0 {
                PREVIEW.with_borrow_mut(|p| *p = Preview::default());
                return 0;
            }
            let cam = Camera::new(1, 1, yaw, pitch, 1., [0.; 3]);
            let mut lo = [f32::INFINITY; 3];
            let mut hi = [f32::NEG_INFINITY; 3];
            for &point in &mesh.positions {
                let q = rotated(cam, point);
                for i in 0..3 {
                    lo[i] = lo[i].min(q[i]);
                    hi[i] = hi[i].max(q[i]);
                }
            }
            let mut center = [0.; 3];
            for (i, axis) in [cam.r, cam.u, cam.f].into_iter().enumerate() {
                center = add(center, axis, (lo[i] + hi[i]) * 0.5);
            }
            let normals = mesh.export_normals(scene);
            PREVIEW.with_borrow_mut(|p| {
                p.set_mesh(mesh, normals);
                p.bounds = [
                    center[0],
                    center[1],
                    center[2],
                    hi[0] - lo[0],
                    hi[1] - lo[1],
                ];
            });
            count
        })
    }
    #[no_mangle]
    pub extern "C" fn inspect_glb(x: f64, y: f64, z: f64) -> usize {
        PREVIEW.with_borrow_mut(|p| {
            p.mesh.frame = crate::SurfaceFrame { origin: [x, y, z] };
            crate::EXPORTED.with_borrow_mut(|file| {
                file.0.clear();
                file.1 = 0;
                if p.mesh
                    .write_glb_with_normals(&mut file.0, p.normals.iter().copied())
                    .is_err()
                {
                    file.0.clear();
                    return 0;
                }
                file.1 = p.mesh.triangles.len();
                file.0.len()
            })
        })
    }
    #[no_mangle]
    pub extern "C" fn inspect_bounds() -> *const f32 {
        PREVIEW.with_borrow(|p| p.bounds.as_ptr())
    }
    #[no_mangle]
    pub extern "C" fn inspect_frame(
        w: usize,
        h: usize,
        yaw: f32,
        pitch: f32,
        span: f32,
        x: f32,
        y: f32,
        z: f32,
        scale: f32,
        wire: bool,
        check: bool,
    ) -> *const u8 {
        if w == 0
            || h == 0
            || w > 4096
            || h > 4096
            || w * h > 4_194_304
            || span <= 0.
            || !span.is_finite()
            || !(0.1..=4.).contains(&scale)
        {
            return std::ptr::null();
        }
        let cam = Camera::new(w, h, yaw, pitch, span, [x, y, z]);
        PREVIEW.with_borrow_mut(|p| {
            p.draw(cam, wire, scale);
            if check {
                SCENE.with_borrow(|s| p.mark(cam, &s.refinement.risks, s.volume.h, scale));
            }
            p.pixels.as_ptr().cast()
        })
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn inspection_uses_export_diagonal_and_visible_depth() {
        let mut mesh = SurfaceMesh::default();
        for z in [0.5, -0.5] {
            mesh.positions
                .extend([[-1., -1., z], [1., -1., z], [1., 1., z], [-1., 1., z]]);
        }
        mesh.quads = vec![[0, 1, 2, 3], [4, 5, 6, 7]];
        let mut expected = Vec::new();
        let normals = vec![[0., 0., 1.]; 8];
        mesh.write_glb_with_normals(&mut expected, normals.iter().copied())
            .unwrap();
        let mut p = Preview::default();
        p.set_mesh(mesh, normals);
        let mut actual = Vec::new();
        p.mesh
            .write_glb_with_normals(&mut actual, p.normals.iter().copied())
            .unwrap();
        assert_eq!(expected, actual);
        let c = Camera::new(101, 101, 0., 0., 4., [0.; 3]);
        let i = 50 * 101 + 50;
        p.draw(c, false, 1.);
        assert_eq!(p.pixels[0], [0; 4]);
        assert_eq!(p.depth[i], 0.5);
        let smooth = p.pixels[i];
        p.draw(c, true, 1.);
        assert!(p.pixels[i][0] < smooth[0]);
        let wire = p.pixels[i];
        p.mark(c, &[[0., 0., -0.5]], 0.02, 1.);
        assert_eq!(p.pixels[i], wire);
        p.mark(c, &[[0., 0., 0.5]], 0.02, 1.);
        assert!(p.pixels[i][0] > smooth[0]);
    }
}
