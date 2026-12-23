//! Extract an indexed quad mesh from the final, blended volume. Each crossing
//! of a grid edge produces one face. A cube with multiple surface components
//! gets one vertex per component, so a narrow gap never welds unrelated sheets.
use super::{add, cross, dot, volume::Volume, V};
use std::fmt::Write;

#[derive(Default)]
pub struct Mesh {
    /// World placement of these local float32 vertex positions.
    pub frame: crate::SurfaceFrame,
    pub positions: Vec<V>,
    pub quads: Vec<[u32; 4]>,
    pub triangles: Vec<[u32; 3]>,
}

/// Sampling of the settled field when baking an indexed mesh. Fine bisects
/// each voxel without smoothing or rebuilding the signed-distance field.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum MeshDensity {
    #[default]
    Standard,
    Fine,
}

pub fn extract_at_density(volume: &Volume, density: MeshDensity) -> Mesh {
    if density == MeshDensity::Standard {
        return extract(volume);
    }
    // All original sample nodes survive. Each new node is the value of the
    // original trilinear interpolant at a half-step along one or more axes.
    let [nx, ny, nz] = volume.dims;
    if nx < 2 || ny < 2 || nz < 2 {
        return Mesh::default();
    }
    let dims = volume.dims.map(|n| 2 * n - 1);
    let [width, height, _] = dims;
    let mut dist = vec![0.; dims.iter().product()];
    let plane = width * height;
    for z in 0..nz {
        let layer = 2 * z * plane;
        for y in 0..ny {
            let row = layer + 2 * y * width;
            let base = (z * ny + y) * nx;
            for x in 0..nx {
                let v = volume.dist[base + x];
                dist[row + 2 * x] = v;
                if x + 1 < nx {
                    dist[row + 2 * x + 1] = (v + volume.dist[base + x + 1]) * 0.5;
                }
            }
        }
        for y in (1..height).step_by(2) {
            let row = layer + y * width;
            for i in row..row + width {
                dist[i] = (dist[i - width] + dist[i + width]) * 0.5;
            }
        }
    }
    for z in (1..dims[2]).step_by(2) {
        for i in z * plane..(z + 1) * plane {
            dist[i] = (dist[i - plane] + dist[i + plane]) * 0.5;
        }
    }
    extract(&Volume {
        origin: volume.origin,
        h: volume.h * 0.5,
        dims,
        dist,
        guide: Vec::new(),
    })
}

const UNSET: u32 = u32::MAX;
const CORNERS: [V; 8] = [
    [0., 0., 0.],
    [1., 0., 0.],
    [0., 1., 0.],
    [1., 1., 0.],
    [0., 0., 1.],
    [1., 0., 1.],
    [0., 1., 1.],
    [1., 1., 1.],
];

struct Ring {
    vertices: [u32; 4],
    midpoints: [u32; 4],
    crossing: V,
    reverse: bool,
}

// Unit normals use six fixed decimals in OBJ. A float32 times 10^6
// fits exactly in float64 here, including exact ties and negative zero.
fn push_obj_normal(out: &mut String, value: f32) {
    if value.abs() > 1. || !value.is_finite() {
        write!(out, "{value:.6}").unwrap();
        return;
    }
    if value.is_sign_negative() {
        out.push('-');
    }
    let mut scaled = (f64::from(value.abs()) * 1_000_000.).round_ties_even() as u32;
    let mut digits = *b"0.000000";
    digits[0] += (scaled / 1_000_000) as u8;
    for digit in digits[2..].iter_mut().rev() {
        *digit += (scaled % 10) as u8;
        scaled /= 10;
    }
    out.push_str(std::str::from_utf8(&digits).unwrap());
}

fn push_obj_face(out: &mut String, face: &[u32]) {
    out.push('f');
    for &vertex in face {
        out.push(' ');
        let start = out.len();
        write!(out, "{}", vertex + 1).unwrap();
        let end = out.len();
        out.push_str("//");
        out.extend_from_within(start..end);
    }
    out.push('\n');
}

impl Mesh {
    fn vertex(&mut self, p: V) -> u32 {
        let id = self.positions.len() as u32;
        self.positions.push(p);
        id
    }

    fn split_concave_quads(&mut self) {
        self.quads.retain(|&face| {
            let points = face.map(|i| self.positions[i as usize]);
            let [a, b, c, d] = points;
            let normal = cross(add(c, a, -1.), add(d, b, -1.));
            // A concave quad has just one interior diagonal. Store that split
            // explicitly so importers cannot tessellate across the exterior.
            for i in 0..4 {
                let next = (i + 1) % 4;
                let prev = (i + 3) % 4;
                let corner = cross(
                    add(points[next], points[i], -1.),
                    add(points[prev], points[i], -1.),
                );
                if dot(corner, normal) < 0. {
                    let opposite = (i + 2) % 4;
                    self.triangles.push([face[i], face[next], face[opposite]]);
                    self.triangles.push([face[i], face[opposite], face[prev]]);
                    return false;
                }
            }
            true
        });
    }

    // A smooth shading guide can graze a folded contact more closely than
    // one of its incident mesh triangles. Retain one normal per vertex and
    // remove only the component pointing behind an incident triangle.
    pub(crate) fn export_normals(&self, scene: &crate::Scene) -> Vec<V> {
        let mut normals: Vec<_> = self
            .positions
            .iter()
            .map(|&p| scene.surface_normal(p))
            .collect();
        for _ in 0..8 {
            let mut changed = false;
            // OBJ readers can triangulate a quad along either diagonal.
            let quad_splits = self
                .quads
                .iter()
                .flat_map(|&[a, b, c, d]| [[a, b, c], [c, d, a], [b, c, d], [d, a, b]]);
            for tri in self.triangles.iter().copied().chain(quad_splits) {
                let [a, b, c] = tri.map(|id| self.positions[id as usize]);
                let area = cross(add(b, a, -1.), add(c, a, -1.));
                for id in tri {
                    let n = &mut normals[id as usize];
                    if dot(*n, area) < 0. {
                        let face = crate::norm(area);
                        // A small positive margin survives OBJ decimal rounding.
                        *n = crate::norm(add(*n, face, 0.001 - dot(*n, face)));
                        changed = true;
                    }
                }
            }
            if !changed {
                break;
            }
        }
        normals
    }

    /// Input and exported coordinates are both right-handed and Y-up.
    pub fn obj(&self, normal: impl Fn(V) -> V) -> String {
        self.obj_with_normals(self.positions.iter().copied().map(normal))
    }

    pub(crate) fn obj_with_normals(&self, normals: impl IntoIterator<Item = V>) -> String {
        let mut out = String::with_capacity(self.positions.len() * 108);
        out.push_str("# Esper SDF surface, Y up\no Esper\n");
        for &p in &self.positions {
            if self.frame == Default::default() {
                let [x, y, z] = p;
                writeln!(out, "v {x} {y} {z}").unwrap();
            } else {
                let [x, y, z] = self.frame.to_world(p);
                writeln!(out, "v {x} {y} {z}").unwrap();
            }
        }
        for normal in normals {
            out.push_str("vn");
            for value in normal {
                out.push(' ');
                push_obj_normal(&mut out, value);
            }
            out.push('\n');
        }
        out.push_str("s 1\n");
        for face in &self.quads {
            push_obj_face(&mut out, face);
        }
        for face in &self.triangles {
            push_obj_face(&mut out, face);
        }
        out
    }
}

const fn edge(a: usize, b: usize) -> usize {
    let axis = (a ^ b).trailing_zeros() as usize;
    let corner = a & b;
    let u = (corner >> ((axis + 1) % 3)) & 1;
    let v = (corner >> ((axis + 2) % 3)) & 1;
    4 * axis + u + 2 * v
}

const fn ends(e: usize) -> [usize; 2] {
    let axis = e / 4;
    let a = ((e & 1) << ((axis + 1) % 3)) | (((e >> 1) & 1) << ((axis + 2) % 3));
    [a, a | (1 << axis)]
}

// A single cube contains at most twelve crossing edges. The component labels
// come from tracing the same bilinear face contour from either incident cube.
fn join(labels: &mut [u8; 12], a: usize, b: usize) {
    let from = labels[b];
    let to = labels[a];
    if from != to {
        for id in labels {
            if *id == from {
                *id = to;
            }
        }
    }
}

pub(crate) fn value_gradient(f: &[f32; 8], p: V) -> (f32, V) {
    let mix = |a: f32, b: f32, t: f32| a + t * (b - a);
    let [x, y, z] = p;
    let along_x: [f32; 4] = std::array::from_fn(|i| mix(f[2 * i], f[2 * i + 1], x));
    let low = mix(along_x[0], along_x[1], y);
    let high = mix(along_x[2], along_x[3], y);
    let dx = mix(
        mix(f[1] - f[0], f[3] - f[2], y),
        mix(f[5] - f[4], f[7] - f[6], y),
        z,
    );
    let dy = mix(along_x[1] - along_x[0], along_x[3] - along_x[2], z);
    (mix(low, high, z), [dx, dy, high - low])
}

/// Project into the trilinear zero set in this cell. Stay inside the owning
/// cell and cap each step so that two portions of a saddle retain their sides.
fn project(f: &[f32; 8], start: V, plane: Option<usize>, corners: u8) -> V {
    let mut p = start;
    for _ in 0..5 {
        let (value, mut gradient) = value_gradient(f, p);
        if let Some(axis) = plane {
            gradient[axis] = 0.;
        }
        let slope = dot(gradient, gradient);
        if slope < 1e-16 || value.abs() < 1e-7 {
            break;
        }
        let gain = (value / slope).clamp(-0.25 / slope.sqrt(), 0.25 / slope.sqrt());
        for a in 0..3 {
            if Some(a) != plane {
                p[a] = (p[a] - gain * gradient[a]).clamp(1e-5, 1. - 1e-5);
            }
        }
    }
    if value_gradient(f, p).0.abs() < 5e-5 {
        return p;
    }
    // The field gradient can vanish at an interior saddle. Find a bracket
    // using this same component's corners, then solve along that segment.
    let sign = value_gradient(f, start).0 < 0.;
    let mut end = None;
    let mut nearest = f32::INFINITY;
    for (i, &q) in CORNERS.iter().enumerate() {
        if (corners & (1 << i)) == 0 || (f[i] < 0.) == sign {
            continue;
        }
        let d = add(q, start, -1.);
        if dot(d, d) < nearest {
            end = Some(q);
            nearest = dot(d, d);
        }
    }
    if let Some(mut b) = end {
        let mut a = start;
        for _ in 0..20 {
            p = add(a, add(b, a, -1.), 0.5);
            if (value_gradient(f, p).0 < 0.) == sign {
                a = p;
            } else {
                b = p;
            }
        }
        for (i, c) in p.iter_mut().enumerate() {
            if Some(i) != plane {
                *c = c.clamp(1e-5, 1. - 1e-5);
            }
        }
    }
    p
}

fn field_gradient(volume: &Volume, p: V) -> V {
    let step = volume.h * 0.01;
    std::array::from_fn(|axis| {
        let mut lo = p;
        let mut hi = p;
        lo[axis] -= step;
        hi[axis] += step;
        (volume.sample(hi) - volume.sample(lo)) / (2. * step)
    })
}

fn snap_to_surface(volume: &Volume, original: V, mut p: V) -> Option<V> {
    for _ in 0..8 {
        let offset = add(p, original, -1.);
        if dot(offset, offset) > volume.h * volume.h {
            return None;
        }
        let d = volume.sample(p);
        if d.abs() < volume.h * 1e-5 {
            return Some(p);
        }
        let gradient = field_gradient(volume, p);
        let slope = dot(gradient, gradient);
        if slope < 1e-8 {
            return None;
        }
        p = add(p, gradient, -d / slope);
    }
    None
}

#[derive(Default)]
struct Fan {
    id: usize,
    neighbors: Vec<usize>,
    // Opposite edges of the incident triangles, including both splits of a quad.
    opposite: Vec<[usize; 2]>,
}

fn triangle_quality(volume: &Volume, a: V, b: V, c: V) -> f32 {
    let ab = add(b, a, -1.);
    let bc = add(c, b, -1.);
    let ca = add(a, c, -1.);
    let center = std::array::from_fn(|i| (a[i] + b[i] + c[i]) / 3.);
    let area = cross(ab, bc);
    let twice_area = dot(area, area).sqrt();
    let step = volume.h * 0.001;
    let offset = step / twice_area.max(1e-20);
    let outward = (volume.sample(add(center, area, offset))
        - volume.sample(add(center, area, -offset)))
        / (2. * step);
    outward * twice_area / (dot(ab, ab) + dot(bc, bc) + dot(ca, ca)).max(1e-20)
}

// At a tangency a grid face can have a saddle even when the surface itself is
// nearly planar. Its fan center can then lie outside the polygon in the local
// tangent plane. Relax that small patch on the actual field, with the exterior
// quads as fixed boundary conditions.
fn relax_saddles(mesh: &mut Mesh, volume: &Volume) {
    if mesh.triangles.is_empty() {
        return;
    }
    let mut indices = vec![usize::MAX; mesh.positions.len()];
    let mut fans = Vec::new();
    for &id in mesh.triangles.iter().flatten() {
        let id = id as usize;
        if indices[id] == usize::MAX {
            indices[id] = fans.len();
            fans.push(Fan {
                id,
                ..Fan::default()
            });
        }
    }
    for face in mesh
        .quads
        .iter()
        .map(|q| &q[..])
        .chain(mesh.triangles.iter().map(|t| &t[..]))
    {
        for (i, &id) in face.iter().enumerate() {
            let Some(fan) = fans.get_mut(indices[id as usize]) else {
                continue;
            };
            let adjacent = |offset| face[(i + offset) % face.len()] as usize;
            fan.neighbors.push(adjacent(1));
            fan.opposite.push([adjacent(1), adjacent(face.len() - 1)]);
            if face.len() == 4 {
                fan.opposite.push([adjacent(1), adjacent(2)]);
                fan.opposite.push([adjacent(2), adjacent(3)]);
            }
        }
    }
    for _ in 0..8 {
        let mut changed = false;
        for fan in &fans {
            let current = mesh.positions[fan.id];
            let average = fan.neighbors.iter().fold([0.; 3], |sum, &i| {
                add(sum, mesh.positions[i], 1. / fan.neighbors.len() as f32)
            });
            let samples: Vec<_> = fan
                .opposite
                .iter()
                .map(|&[b, c]| {
                    let [b, c] = [b, c].map(|i| mesh.positions[i]);
                    (b, c, triangle_quality(volume, current, b, c))
                })
                .collect();
            let mut quality = samples.iter().map(|s| s.2).fold(f32::INFINITY, f32::min);
            let mut best = current;
            // At a symmetric saddle the mean can lie on the wrong sheet.
            // Search along the incident edges only if the fan is still folded.
            let mut try_move = |target| {
                let Some(next) = snap_to_surface(volume, current, target) else {
                    return;
                };
                let mut worst = f32::INFINITY;
                for &(b, c, old) in &samples {
                    let q = triangle_quality(volume, next, b, c);
                    if q <= 0. && old > 0. {
                        return;
                    }
                    worst = worst.min(q);
                }
                if worst > quality + 1e-6 {
                    quality = worst;
                    best = next;
                }
            };
            let folded = samples.iter().any(|s| s.2 <= 0.);
            try_move(add(current, add(average, current, -1.), 0.75));
            if folded {
                for &i in &fan.neighbors {
                    let d = add(mesh.positions[i], current, -1.);
                    for fraction in [0.3, -0.3] {
                        try_move(add(current, d, fraction));
                    }
                }
            }
            if best != current {
                mesh.positions[fan.id] = best;
                changed = true;
            }
        }
        if !changed {
            break;
        }
    }
}

pub fn extract(volume: &Volume) -> Mesh {
    let mut mesh = cell_mesh(volume);
    relax_saddles(&mut mesh, volume);
    mesh.split_concave_quads();
    mesh
}

// Pack one inside/outside bit per sample so empty cells cost a few word
// operations per 32 columns. Sign changes include all eight cell corners.
struct GridSigns {
    words: Vec<u32>,
    stride: usize,
    plane: usize,
}

impl GridSigns {
    fn new(volume: &Volume) -> Self {
        let [nx, ny, nz] = volume.dims;
        let stride = nx.div_ceil(32) + 1;
        let mut words = Vec::with_capacity(stride * ny * nz);
        for row in volume.dist.chunks_exact(nx) {
            for group in row.chunks(32) {
                let mut word = 0;
                for (bit, &value) in group.iter().enumerate() {
                    word |= u32::from(value < 0.) << bit;
                }
                words.push(word);
            }
            // The final column can always read one word of lookahead.
            words.push(0);
        }
        Self {
            words,
            stride,
            plane: stride * ny,
        }
    }

    fn crossings(&self, y: usize, z: usize, width: usize, columns: &mut Vec<usize>) {
        columns.clear();
        let start = z * self.plane + y * self.stride;
        let column = |word: usize| {
            let at = start + word;
            let a = self.words[at];
            let b = self.words[at + self.stride];
            let c = self.words[at + self.plane];
            let d = self.words[at + self.plane + self.stride];
            (a | b | c | d, a & b & c & d)
        };
        let (mut any, mut all) = column(0);
        for block in 0..self.stride - 1 {
            let (next_any, next_all) = column(block + 1);
            let right_any = (any >> 1) | (next_any << 31);
            let right_all = (all >> 1) | (next_all << 31);
            // A cell crosses zero exactly when it has an inside sample
            // in either column and an outside sample in either column.
            let mut mixed = (any | right_any) & !(all & right_all);
            while mixed != 0 {
                let x = block * 32 + mixed.trailing_zeros() as usize;
                if x >= width {
                    break;
                }
                columns.push(x);
                mixed &= mixed - 1;
            }
            any = next_any;
            all = next_all;
        }
    }
}

pub(crate) fn cell_mesh(volume: &Volume) -> Mesh {
    let [nx, ny, nz] = volume.dims;
    let mut mesh = Mesh::default();
    if nx < 2 || ny < 2 || nz < 2 {
        return mesh;
    }
    let offsets: [usize; 8] =
        std::array::from_fn(|i| (i & 1) + ((i >> 1) & 1) * nx + (i >> 2) * nx * ny);
    let plane = nx * ny;
    // Adjacent cells share each crossing. Only edge IDs on the current
    // and next Z planes can be used again by the forward scan.
    let mut ring_index = vec![UNSET; 6 * plane];
    let mut rings = Vec::<Ring>::new();
    let signs = GridSigns::new(volume);
    let mut columns = Vec::new();
    for z in 0..nz - 1 {
        let lower = (z % 2) * 3 * plane;
        let upper = 3 * plane - lower;
        ring_index[upper..upper + 3 * plane].fill(UNSET);
        for y in 0..ny - 1 {
            signs.crossings(y, z, nx - 1, &mut columns);
            for &x in &columns {
                let base = (z * ny + y) * nx + x;
                let f = offsets.map(|i| volume.dist[base + i]);
                // The contour and its Newton projection live in a unit cube.
                // Express corner distances in voxel units for the same
                // convergence and saddle decisions at every model scale.
                let f = f.map(|value| value / volume.h);
                let corner = [x as f32, y as f32, z as f32];
                // The cell's two sides along each axis, placed as the cells beside it place them.
                let sides: [[f32; 2]; 3] = std::array::from_fn(|a| {
                    [0., 1.].map(|side| volume.origin[a] + (corner[a] + side) * volume.h)
                });
                // A point inside the cell along an axis stays two float32 steps clear of the
                // cell's sides once placed. The clamps keep it 1e-5 of a step inside, but
                // float32 rounds that away: from the 257th node on (281 - 1e-5 and 281 + 1e-5
                // both round to 281), and where the placement's coordinate is large beside
                // the step. Vertices of neighbouring cells then met, and a vertex met one on
                // the face between them, leaving triangles with no area. Two steps, not one,
                // keep them apart when a caller scales the surface in float32 (Esper scales
                // a Cage's by 25). A point already clear is placed as it was; one on a side
                // (an edge's crossing, a face's midpoint) stays on it.
                let world = |p: V| {
                    std::array::from_fn(|a| {
                        let placed = volume.origin[a] + (corner[a] + p[a]) * volume.h;
                        if p[a] > 0. && p[a] < 1. {
                            let [low, high] = sides[a];
                            placed
                                .max(low.next_up().next_up())
                                .min(high.next_down().next_down())
                        } else {
                            placed
                        }
                    })
                };
                let mut crossings = [[0.; 3]; 12];
                let mut cut = [false; 12];
                let mut edge_ring = [0; 12];
                for e in 0..12 {
                    let [a, b] = ends(e);
                    if (f[a] < 0.) == (f[b] < 0.) {
                        continue;
                    }
                    let axis = e / 4;
                    cut[e] = true;
                    let t = (f[a] / (f[a] - f[b])).clamp(1e-5, 1. - 1e-5);
                    crossings[e] = CORNERS[a];
                    crossings[e][axis] = t;
                    let layer = if a < 4 { lower } else { upper };
                    let slot = layer + 3 * (y * nx + x + offsets[a % 4]) + axis;
                    let mut ring = ring_index[slot];
                    if ring == UNSET {
                        ring = rings.len() as u32;
                        rings.push(Ring {
                            vertices: [UNSET; 4],
                            midpoints: [UNSET; 4],
                            crossing: world(crossings[e]),
                            reverse: f[a] >= 0.,
                        });
                        ring_index[slot] = ring;
                    }
                    edge_ring[e] = ring as usize;
                }
                let mut labels = std::array::from_fn(|i| i as u8);
                for axis in 0..3 {
                    let u = 1 << ((axis + 1) % 3);
                    let v = 1 << ((axis + 2) % 3);
                    for side in 0..2 {
                        let a = side << axis;
                        let corners = [a, a | u, a | u | v, a | v];
                        let rim: [usize; 4] =
                            std::array::from_fn(|i| edge(corners[i], corners[(i + 1) % 4]));
                        let mut cuts = [0; 4];
                        let mut count = 0;
                        for &e in &rim {
                            if cut[e] {
                                cuts[count] = e;
                                count += 1;
                            }
                        }
                        if count == 2 {
                            join(&mut labels, cuts[0], cuts[1]);
                        } else if count == 4 {
                            // Asymptotic decider. Both cells use exactly the same
                            // corner order, including when the determinant is zero.
                            let [a, b, c, d] = corners.map(|i| f[i] as f64);
                            let pairs = if a * c >= b * d {
                                [[rim[0], rim[1]], [rim[2], rim[3]]]
                            } else {
                                [[rim[3], rim[0]], [rim[1], rim[2]]]
                            };
                            for [one, two] in pairs {
                                join(&mut labels, one, two);
                                if side == 0 {
                                    // The two segments of an ambiguous grid face
                                    // each need a distinct edge in the output mesh.
                                    // Store a midpoint per segment, even if both
                                    // sides happen to share the same pair of cells.
                                    let p = add(
                                        crossings[one],
                                        add(crossings[two], crossings[one], -1.),
                                        0.5,
                                    );
                                    let allowed = ends(one)
                                        .into_iter()
                                        .chain(ends(two))
                                        .fold(0u8, |bits, i| bits | (1 << i));
                                    let id =
                                        mesh.vertex(world(project(&f, p, Some(axis), allowed)));
                                    for e in [one, two] {
                                        let slot = [0usize, 1, 3, 2][e % 4];
                                        let bit = if (e / 4 + 1) % 3 == axis { 1 } else { 2 };
                                        let other = [0usize, 1, 3, 2][(e % 4) ^ bit];
                                        let seam =
                                            if (slot + 1) % 4 == other { slot } else { other };
                                        rings[edge_ring[e]].midpoints[seam] = id;
                                    }
                                }
                            }
                        }
                    }
                }
                let mut sums = [[0.; 3]; 12];
                let mut counts = [0u8; 12];
                let mut component_corners = [0u8; 12];
                for e in 0..12 {
                    if cut[e] {
                        let label = labels[e] as usize;
                        sums[label] = add(sums[label], crossings[e], 1.);
                        counts[label] += 1;
                        let [a, b] = ends(e);
                        component_corners[label] |= (1 << a) | (1 << b);
                    }
                }
                let mut component = [UNSET; 12];
                for e in 0..12 {
                    if cut[e] {
                        let label = labels[e] as usize;
                        if component[label] == UNSET {
                            let average = sums[label].map(|a| a / f32::from(counts[label]));
                            component[label] = mesh.vertex(world(project(
                                &f,
                                average,
                                None,
                                component_corners[label],
                            )));
                        }
                        let slot = [0usize, 1, 3, 2][e % 4];
                        rings[edge_ring[e]].vertices[slot] = component[label];
                    }
                }
            }
        }
    }
    for ring in rings {
        if ring.vertices.contains(&UNSET) {
            continue;
        }
        if ring.midpoints == [UNSET; 4] {
            let [a, b, c, d] = ring.vertices;
            mesh.quads.push(if ring.reverse {
                [a, d, c, b]
            } else {
                [a, b, c, d]
            });
        } else {
            // Only the few faces next to a saddle need triangles. Everywhere
            // else regular grid crossings yield a quad with four shared corners.
            let center = mesh.vertex(ring.crossing);
            let mut emit = |a, b| {
                mesh.triangles.push(if ring.reverse {
                    [b, a, center]
                } else {
                    [a, b, center]
                })
            };
            for i in 0..4 {
                let a = ring.vertices[i];
                let b = ring.vertices[(i + 1) % 4];
                let mid = ring.midpoints[i];
                if mid == UNSET {
                    emit(a, b);
                } else {
                    emit(a, mid);
                    emit(mid, b);
                }
            }
        }
    }
    mesh
}

#[cfg(test)]
mod tests {
    use super::super::norm;
    use super::*;
    use std::collections::{HashMap, HashSet};

    fn volume(dims: [usize; 3], distance: impl Fn(usize, usize, usize) -> f32) -> Volume {
        let mut dist = Vec::new();
        for z in 0..dims[2] {
            for y in 0..dims[1] {
                for x in 0..dims[0] {
                    dist.push(distance(x, y, z));
                }
            }
        }
        Volume {
            h: 1.,
            dims,
            origin: [0.; 3],
            dist,
            guide: Vec::new(),
        }
    }

    #[test]
    fn packed_crossings_match_eight_corner_signs_at_word_boundaries() {
        for nx in [2, 31, 32, 33, 63, 64, 65, 66] {
            let [ny, nz] = [5, 6];
            let v = volume([nx, ny, nz], |x, y, z| {
                if (x / 7 + y + z) % 3 == 0 {
                    -1.
                } else if (x + y + z) % 5 == 0 {
                    -0.
                } else {
                    1.
                }
            });
            let grid = GridSigns::new(&v);
            let mut found = Vec::new();
            for z in 0..nz - 1 {
                for y in 0..ny - 1 {
                    grid.crossings(y, z, nx - 1, &mut found);
                    let expected: Vec<_> = (0..nx - 1)
                        .filter(|&x| {
                            let signs = std::array::from_fn::<_, 8, _>(|i| {
                                let at =
                                    ((z + (i >> 2)) * ny + y + ((i >> 1) & 1)) * nx + x + (i & 1);
                                v.dist[at] < 0.
                            });
                            signs.iter().any(|&inside| inside != signs[0])
                        })
                        .collect();
                    assert_eq!(found, expected, "width {nx} row {y}, {z}");
                }
            }
        }
    }

    #[test]
    fn fixed_obj_normals_match_six_decimal_rounding() {
        for value in [
            0_f32,
            -0.,
            1.,
            -1.,
            1. / 128.,
            3. / 128.,
            -3. / 128.,
            0.9999999,
            1.5,
            f32::INFINITY,
            f32::NAN,
        ] {
            let mut written = String::new();
            push_obj_normal(&mut written, value);
            assert_eq!(written, format!("{value:.6}"));
        }
    }

    fn assert_manifold(mesh: &Mesh) {
        let mut directed = HashMap::new();
        let mut links = vec![Vec::new(); mesh.positions.len()];
        for face in mesh
            .quads
            .iter()
            .map(|a| &a[..])
            .chain(mesh.triangles.iter().map(|a| &a[..]))
        {
            assert_eq!(face.iter().collect::<HashSet<_>>().len(), face.len());
            for i in 0..face.len() {
                let from = face[i];
                let to = face[(i + 1) % face.len()];
                *directed.entry((from, to)).or_insert(0) += 1;
                links[from as usize].push((face[(i + face.len() - 1) % face.len()], to));
            }
        }
        for (&(a, b), &count) in &directed {
            assert_eq!(count, 1, "duplicate directed edge {a} to {b}");
            assert_eq!(directed.get(&(b, a)), Some(&1), "open edge");
        }
        for link in links {
            let start = link[0].0;
            let successors: HashMap<_, _> = link.iter().copied().collect();
            let mut current = start;
            let mut length = 0;
            loop {
                current = successors[&current];
                length += 1;
                if current == start {
                    break;
                }
                assert!(length < link.len());
            }
            assert_eq!(length, link.len(), "a vertex connects separate sheets");
        }
    }

    #[test]
    fn all_corner_signs_make_closed_oriented_vertex_manifolds() {
        for mask in 0u16..256 {
            for inside in [-0.28, -1.0, -1.7] {
                let v = volume([4; 3], |x, y, z| {
                    if (1..=2).contains(&x) && (1..=2).contains(&y) && (1..=2).contains(&z) {
                        let bit = (x - 1) + 2 * (y - 1) + 4 * (z - 1);
                        if mask & (1 << bit) != 0 {
                            return inside;
                        }
                    }
                    1.
                });
                let mesh = extract(&v);
                assert_manifold(&mesh);
                // Each possible tessellation must face the outside of the field.
                for face in mesh
                    .quads
                    .iter()
                    .map(|q| &q[..])
                    .chain(mesh.triangles.iter().map(|t| &t[..]))
                {
                    for i in 0..if face.len() == 4 { 4 } else { 1 } {
                        let [a, b, c] =
                            [0, 1, 2].map(|j| mesh.positions[face[(i + j) % face.len()] as usize]);
                        let center = std::array::from_fn(|i| (a[i] + b[i] + c[i]) / 3.);
                        let normal = norm(cross(add(b, a, -1.), add(c, a, -1.)));
                        let outside = v.sample(add(center, normal, 0.001));
                        let inside_sample = v.sample(add(center, normal, -0.001));
                        assert!(
                            outside > inside_sample,
                            "folded face {face:?} mask {mask} inside {inside}"
                        );
                    }
                }
                assert!(
                    mesh.positions.iter().all(|&p| v.sample(p).abs() < 0.035),
                    "surface projection mask {mask} inside {inside} example {:?}",
                    mesh.positions
                        .iter()
                        .find(|&&p| v.sample(p).abs() >= 0.035)
                        .map(|&p| (p, v.sample(p)))
                );
            }
        }
    }

    /// A volume `dims` nodes across, its first node at `origin` and its nodes `h` apart, every node a step outside but
    /// `node`, a hair inside: a speck of surface about that node, the vertex of each of its eight cells pressed
    /// against it by the clamps that keep a vertex inside its cell.
    fn speck(dims: [usize; 3], origin: V, h: f32, node: [usize; 3]) -> Volume {
        let mut v = volume(dims, |x, y, z| if [x, y, z] == node { -1e-7 } else { 1. });
        for d in &mut v.dist {
            *d *= h;
        }
        v.origin = origin;
        v.h = h;
        v
    }

    /// What keeps `mesh` from being read whole, if anything, as Esper reads a Cage's surface (rust/src/volume.rs
    /// read_mesh): its triangles as a file carries them (quads split as the GLB writer splits them), each corner
    /// scaled by `scale` in float32 as a caller may scale it (Esper scales a Cage's surface by 25, to millimetres),
    /// the corners welded by their bits; every triangle must have an area, and every edge be walked once each way.
    fn unread(mesh: &Mesh, scale: f32) -> Option<String> {
        let place = |i: u32| mesh.positions[i as usize].map(|v| v * scale);
        let mut ids = HashMap::new();
        let mut edges = HashMap::new();
        for triangle in mesh.glb_triangles() {
            let [a, b, c] = triangle.map(|i| place(i).map(f64::from));
            let u: [f64; 3] = std::array::from_fn(|k| b[k] - a[k]);
            let w: [f64; 3] = std::array::from_fn(|k| c[k] - a[k]);
            let n = [
                u[1] * w[2] - u[2] * w[1],
                u[2] * w[0] - u[0] * w[2],
                u[0] * w[1] - u[1] * w[0],
            ];
            // (As read_mesh asks: greater than nothing, and a number.)
            let area = n[0] * n[0] + n[1] * n[1] + n[2] * n[2];
            if area.partial_cmp(&0.) != Some(std::cmp::Ordering::Greater) {
                return Some(format!("a triangle with no area at {a:?}"));
            }
            let welded = triangle.map(|i| {
                let bits = place(i).map(|v| if v == 0. { 0 } else { v.to_bits() });
                let next = ids.len();
                *ids.entry(bits).or_insert(next)
            });
            for j in 0..3 {
                let (from, to) = (welded[j], welded[(j + 1) % 3]);
                let run = edges.entry((from.min(to), from.max(to))).or_insert((0, 0));
                run.0 += 1;
                run.1 += if from < to { 1 } else { -1 };
            }
        }
        let open = edges.values().filter(|&&run| run != (2, 0)).count();
        (open > 0).then(|| format!("{open} edges not walked once each way"))
    }

    #[test]
    fn a_speck_past_256_nodes_keeps_its_corners_apart() {
        // From the 257th node on, float32 holds whole numbers 3e-5 apart or more, coarser than the 1e-5 of a step that
        // the clamps keep a vertex inside its cell: 281 - 1e-5 and 281 + 1e-5 both rounded to 281, the vertices of
        // the cells either side of a node met, their triangles lost their area, and Esper could not read the Cage's
        // surface (census pose 49 at Extra fine, 301 nodes along x: 5 triangles with no area, all at x = 281 steps).
        // Placed at the origin with a step of 1, and as an Extra fine Cage is placed (the Curled tentacle's grid).
        // (A wider margin of 1e-4 of a step fails here too, at node 4097.)
        let tentacle = [0xbfe8_74c6, 0xbfa7_b0a4, 0xbf07_c28e].map(f32::from_bits);
        for (origin, h) in [([0.; 3], 1.), (tentacle, f32::from_bits(0x3c48_8f93))] {
            for (axis, at) in [
                (0, 256),
                (0, 257),
                (0, 281),
                (1, 281),
                (2, 281),
                (0, 300),
                (0, 511),
                (0, 512),
                (0, 513),
                (0, 1024),
                (1, 1025),
                (0, 2048),
                (2, 4097),
            ] {
                let mut dims = [3; 3];
                dims[axis] = at + 2;
                let mut node = [1; 3];
                node[axis] = at;
                let mesh = extract(&speck(dims, origin, h, node));
                assert_eq!(mesh.positions.len(), 8, "node {at} along axis {axis}");
                assert_manifold(&mesh);
                for scale in [1., 25.] {
                    assert_eq!(
                        unread(&mesh, scale),
                        None,
                        "node {at} along axis {axis}, step {h}, scaled by {scale}"
                    );
                }
            }
        }
    }

    #[test]
    fn a_speck_where_the_placement_rounds_keeps_its_corners_apart() {
        // Below 256 nodes the clamps' 1e-5 of a step holds in steps from the grid's first node, but a vertex is then
        // placed at origin + steps * h in float32: where the coordinate is large beside the step, the vertices of the
        // two cells either side of a node can still meet there, or once a caller scales them (Esper's 25). Each node
        // here is one where they met, on the grids census poses are made on (axis, origin, step and node): the
        // Concave inset with a far spike at Balanced (213 x 57 x 127 nodes), and the Pinched curl as saved at Extra
        // fine (393 x 324 x 109). A margin counted in steps alone (one unit in the last place of the cell's far corner
        // where that passes 2e-5, else 1e-5) leaves these as they were: it fails here, at node 72.
        let inset = (0xc0f3_8851, 0x3d2a_92b0);
        let curl = (0xbfe2_d15e, 0x3c13_e1c0);
        for (axis, (origin, h), at) in [(0, inset, 72), (0, curl, 68), (0, curl, 13)] {
            let (origin, h) = (f32::from_bits(origin), f32::from_bits(h));
            let mut dims = [3; 3];
            dims[axis] = at + 2;
            let mut node = [1; 3];
            node[axis] = at;
            let mut corner = [0.; 3];
            corner[axis] = origin;
            let mesh = extract(&speck(dims, corner, h, node));
            assert_eq!(mesh.positions.len(), 8, "node {at}");
            for scale in [1., 25.] {
                assert_eq!(
                    unread(&mesh, scale),
                    None,
                    "node {at}, origin {origin}, step {h}, scaled by {scale}"
                );
            }
        }
    }

    #[test]
    fn a_speck_beside_a_saddle_keeps_its_corners_off_the_face() {
        // Node `at` a hair inside and the node across a face from it well inside, the face's other two corners
        // outside: a saddle on that face, whose segment about the speck gets a vertex on the face itself, pressed
        // against the node as the cell's own vertex is beside it. Placed, the cell's vertex must keep clear of the
        // face's: by two float32 steps, so that scaled by 25 (as Esper scales a Cage's surface) they still differ.
        // Kept one step clear, they met once scaled by 25; with a margin counted in steps alone (one unit in the last
        // place of the cell's far corner), they met as an Extra fine Cage is placed, unscaled (node 700).
        let tentacle = [0xbfe8_74c6, 0xbfa7_b0a4, 0xbf07_c28e].map(f32::from_bits);
        for (origin, h) in [([0.; 3], 1.), (tentacle, f32::from_bits(0x3c48_8f93))] {
            for at in [257, 300, 400, 700, 1000, 3000] {
                let mut v = volume([at + 2, 4, 4], |x, y, z| match [x, y, z] {
                    [x, 1, 1] if x == at => -1e-7,
                    [x, 2, 2] if x == at => -1.,
                    _ => 1.,
                });
                for d in &mut v.dist {
                    *d *= h;
                }
                v.origin = origin;
                v.h = h;
                let mesh = extract(&v);
                assert!(!mesh.triangles.is_empty(), "node {at}: no saddle");
                assert_manifold(&mesh);
                for scale in [1., 25.] {
                    assert_eq!(
                        unread(&mesh, scale),
                        None,
                        "node {at}, step {h}, scaled by {scale}"
                    );
                }
            }
        }
    }

    #[test]
    fn vertices_well_inside_their_cells_are_placed_as_before() {
        // Where the clamps' 1e-5 of a step keeps a vertex clear of its cell's sides once placed, it is placed exactly
        // as before the mend: the eight vertices of a speck about node 10, at origin + (corner + p) * h in float32,
        // p held 1e-5 inside each side (there 1e-5 of a step is ten float32 steps or more). A wider margin everywhere
        // (1e-4 of a step) moves them.
        let (origin, h) = ([0.25, -2., 3.5], 0.5);
        let mesh = extract(&speck([12, 3, 3], origin, h, [10, 1, 1]));
        let placed = |a: usize, corner: f32, p: f32| origin[a] + (corner + p) * h;
        let sides = |a: usize, node: f32| {
            [
                placed(a, node - 1., 1. - 1e-5).to_bits(),
                placed(a, node, 1e-5).to_bits(),
            ]
        };
        let mut expected: Vec<[u32; 3]> = Vec::new();
        for x in sides(0, 10.) {
            for y in sides(1, 1.) {
                for z in sides(2, 1.) {
                    expected.push([x, y, z]);
                }
            }
        }
        let mut found: Vec<[u32; 3]> = mesh.positions.iter().map(|p| p.map(f32::to_bits)).collect();
        expected.sort_unstable();
        found.sort_unstable();
        assert_eq!(found, expected);
    }

    #[test]
    fn sphere_is_all_quads_and_faces_outwards() {
        let v = volume([13; 3], |x, y, z| {
            let p = [x, y, z].map(|i| i as f32 - 6.);
            dot(p, p).sqrt() - 4.
        });
        let mesh = extract(&v);
        assert!(!mesh.quads.is_empty());
        assert!(mesh.triangles.is_empty());
        assert_manifold(&mesh);
        for &[a, b, c, d] in &mesh.quads {
            let [a, b, c, d] = [a, b, c, d].map(|i| mesh.positions[i as usize]);
            let n = super::super::cross(add(c, a, -1.), add(d, b, -1.));
            assert!(dot(n, add(a, [6.; 3], -1.)) > 0.);
        }
    }
}
