//! A grid of distances sampled elsewhere, in Esper's converted-mesh form: a
//! Cage's, the cage engine's grid with true distances (cage/true_distance.rs),
//! so that everything that takes a converted mesh takes a Cage.
//!
//! Its values are its shape's own distances and stay as they are. The grid
//! says so in its header (`KEPT`, read by `Grid::kept`), and the field reads
//! them as they are near the surface, where it checks a converted mesh's
//! against the triangles it came from (field.rs). Beyond its band, as with a
//! converted mesh, distances come from the triangles given with it.

use super::{error, live, Error, GRID_MAGIC, HEADER_BYTES, TILE_INSIDE, TILE_OUTSIDE};

/// Grid steps a grid of samples holds its distances to: the true pass's
/// reach, as far as the cage note measured it (13 steps), so that the
/// field reads the grid out to 12 and the triangles beyond.
pub const SAMPLED_BAND_STEPS: f64 = 13.;

/// The header's flags (bytes 28 to 31; none in a converted mesh's grid):
/// the values are the shape's own distances, kept as they are.
pub(crate) const KEPT: u32 = 1;

/// The grid of `values`, one per node, x fastest, then y, then z, `dims`
/// nodes along each axis, node (i, j, k) at `origin + spacing * (i, j, k)`;
/// everything times `scale` (a Cage's millimetres to the lab's unit). Its
/// band is `SAMPLED_BAND_STEPS` of its spacing: values further out are held
/// at the band, and blocks of 8 nodes a side with none nearer are tiles, as
/// in a converted mesh's grid. At most `max_bytes` long.
pub fn grid_from_samples(
    values: &[f32],
    dims: [usize; 3],
    origin: [f64; 3],
    spacing: f64,
    scale: f64,
    max_bytes: usize,
) -> Result<Vec<u8>, Error> {
    let invalid = error(1, "The cage's grid is not a grid of distances.");
    if dims.iter().any(|&n| !(2..=4096).contains(&n))
        || dims.iter().product::<usize>() != values.len()
        || !(spacing > 0.)
        || !(scale > 0.)
        || !(spacing * scale).is_finite()
        || !origin.iter().all(|value| (value * scale).is_finite())
    {
        return Err(invalid);
    }
    let voxel = spacing * scale;
    let band = (SAMPLED_BAND_STEPS * voxel) as f32;
    let mut scaled = Vec::with_capacity(values.len());
    for &value in values {
        let value = (value as f64 * scale) as f32;
        if !value.is_finite() {
            return Err(invalid);
        }
        scaled.push(value.clamp(-band, band));
    }
    let [nx, ny, nz] = dims;
    let blocks = dims.map(|n| n.div_ceil(8));
    let mut table = Vec::with_capacity(blocks.iter().product());
    let mut leaves: Vec<f32> = Vec::new();
    let mut active = [[usize::MAX; 3], [0; 3]];
    for bx in 0..blocks[0] {
        for by in 0..blocks[1] {
            for bz in 0..blocks[2] {
                // The block's nodes within the grid, as (place in a leaf, value).
                let mut nodes = Vec::with_capacity(512);
                for x in bx * 8..(bx * 8 + 8).min(nx) {
                    for y in by * 8..(by * 8 + 8).min(ny) {
                        for z in bz * 8..(bz * 8 + 8).min(nz) {
                            let value = scaled[(z * ny + y) * nx + x];
                            if value.abs() < band {
                                for (axis, index) in [x, y, z].into_iter().enumerate() {
                                    active[0][axis] = active[0][axis].min(index);
                                    active[1][axis] = active[1][axis].max(index);
                                }
                            }
                            nodes.push(((((x & 7) << 6) | ((y & 7) << 3) | (z & 7)), value));
                        }
                    }
                }
                // As a converted mesh's: a block with a node within the band
                // is a leaf, nodes past the grid's edge outside; the rest are
                // tiles of their one sign.
                let held = nodes.iter().any(|&(_, value)| value.abs() < band);
                let inside = nodes.iter().all(|&(_, value)| value < 0.);
                let outside = nodes.iter().all(|&(_, value)| value > 0.);
                if !held && (inside || outside) {
                    table.push(if inside { TILE_INSIDE } else { TILE_OUTSIDE });
                    continue;
                }
                table.push((leaves.len() / 512) as u32);
                let start = leaves.len();
                leaves.resize(start + 512, band);
                for (at, value) in nodes {
                    leaves[start + at] = value;
                }
            }
        }
    }
    if active[0][0] == usize::MAX {
        return Err(error(1, "The cage's grid holds no surface."));
    }
    let bytes = HEADER_BYTES + table.len() * 4 + leaves.len() * 4;
    if bytes > max_bytes || live() + bytes > max_bytes {
        return Err(error(2, "The cage's grid exceeds the CPU memory budget."));
    }
    let mut output = Vec::with_capacity(bytes);
    output.extend(GRID_MAGIC.to_le_bytes());
    output.extend(1i32.to_le_bytes());
    for n in dims {
        output.extend((n as i32).to_le_bytes());
    }
    output.extend(((leaves.len() / 512) as i32).to_le_bytes());
    output.extend(band.to_le_bytes());
    output.extend(KEPT.to_le_bytes());
    for value in origin.map(|value| value * scale).into_iter().chain([voxel]) {
        output.extend(value.to_le_bytes());
    }
    for corner in active {
        for index in corner {
            output.extend((index as i32).to_le_bytes());
        }
    }
    output.resize(HEADER_BYTES, 0);
    for entry in table {
        output.extend(entry.to_le_bytes());
    }
    for value in leaves {
        output.extend(value.to_le_bytes());
    }
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::super::{grid_from_mesh, Grid};
    use super::*;

    /// A ball of `radius` about `centre`, sampled at `dims` nodes from
    /// `origin`, `spacing` apart, x fastest.
    fn ball(
        radius: f64,
        centre: [f64; 3],
        dims: [usize; 3],
        origin: [f64; 3],
        spacing: f64,
    ) -> Vec<f32> {
        let mut values = Vec::with_capacity(dims.iter().product());
        for k in 0..dims[2] {
            for j in 0..dims[1] {
                for i in 0..dims[0] {
                    let p = [i, j, k].map(|n| n as f64);
                    let d = (0..3)
                        .map(|a| (origin[a] + spacing * p[a] - centre[a]).powi(2))
                        .sum::<f64>()
                        .sqrt();
                    values.push((d - radius) as f32);
                }
            }
        }
        values
    }

    #[test]
    fn a_grid_of_samples_holds_each_value_at_its_node_in_millimetres() {
        // Counts that are not multiples of 8 and differ along each axis, so a
        // value read from the wrong node or past a block's edge shows.
        let (dims, origin, spacing) = ([19, 13, 11], [-0.9, -0.6, -0.5], 0.1);
        let values = ball(0.45, [0.01, 0.02, -0.03], dims, origin, spacing);
        let bytes = grid_from_samples(&values, dims, origin, spacing, 25., 1 << 26).unwrap();
        let grid = Grid::read(&bytes).unwrap();
        assert!(grid.kept(), "a grid of samples says its values are kept");
        let meta = grid.meta();
        assert!(
            (meta[6] as f64 - 2.5).abs() < 1e-6,
            "its voxel in millimetres: {}",
            meta[6]
        );
        assert!(
            (meta[7] as f64 - 2.5 * SAMPLED_BAND_STEPS).abs() < 1e-5,
            "its band: {}",
            meta[7]
        );
        let band = meta[7];
        // Every node, read where the field reads it: its value times 25, or
        // the band where that is further out.
        let mut wrong = 0;
        for k in 0..dims[2] {
            for j in 0..dims[1] {
                for i in 0..dims[0] {
                    let value = values[(k * dims[1] + j) * dims[0] + i] as f64 * 25.;
                    let expected = value.clamp(-band as f64, band as f64) as f32;
                    let p = [
                        ((origin[0] + spacing * i as f64) * 25.) as f32,
                        ((origin[1] + spacing * j as f64) * 25.) as f32,
                        ((origin[2] + spacing * k as f64) * 25.) as f32,
                    ];
                    let read = grid.sample(p);
                    if (read - expected).abs() > 1e-4 * band {
                        wrong += 1;
                    }
                }
            }
        }
        assert_eq!(wrong, 0, "nodes read wrong");
        // Between nodes the field reads them joined in straight lines.
        let between = grid.sample([0., 0., 0.]);
        let exact =
            (((0.01f64.powi(2) + 0.02f64.powi(2) + 0.03f64.powi(2)).sqrt() - 0.45) * 25.) as f32;
        assert!((between - exact).abs() < 0.05, "{between} for {exact}");
    }

    #[test]
    fn nodes_beyond_the_band_hold_it_and_blocks_with_none_nearer_are_tiles() {
        // A small ball in a large grid: most blocks hold nothing within the band.
        let (dims, origin, spacing) = ([64, 48, 40], [-3.2, -2.4, -2.], 0.1);
        let values = ball(0.3, [0.; 3], dims, origin, spacing);
        let bytes = grid_from_samples(&values, dims, origin, spacing, 1., 1 << 26).unwrap();
        let blocks = dims.iter().map(|n| n.div_ceil(8)).product::<usize>();
        let leaves = i32::from_le_bytes(bytes[20..24].try_into().unwrap()) as usize;
        // The blocks with a node within the band (1.3), counted here.
        let mut held = std::collections::HashSet::new();
        for (n, value) in values.iter().enumerate() {
            let (i, j, k) = (n % dims[0], n / dims[0] % dims[1], n / (dims[0] * dims[1]));
            if value.abs() < 1.3 {
                held.insert((i / 8, j / 8, k / 8));
            }
        }
        assert!(
            leaves == held.len() && leaves < blocks / 2,
            "{leaves} leaves of {blocks} blocks"
        );
        assert_eq!(bytes.len(), HEADER_BYTES + blocks * 4 + leaves * 2048);
        let grid = Grid::read(&bytes).unwrap();
        let band = grid.meta()[7];
        assert!((band as f64 - 1.3).abs() < 1e-6);
        // A far corner; a node beyond the band in a block with one within it
        // (at 1.5, 0, 0), so a leaf; the ball's middle.
        assert_eq!(grid.sample([-3.2, -2.4, -2.]), band);
        assert!((grid.sample([1.5, 0., 0.]) - 1.2).abs() < 1e-6);
        assert_eq!(grid.sample([1.5, 0.7, 0.]), band);
        assert!((grid.sample([0., 0., 0.]) + 0.3).abs() < 1e-6);
        // Past the grid's last node the field reads the band, as beyond any grid.
        assert_eq!(grid.sample([3.2, 0., 0.]), band);
    }

    #[test]
    fn a_converted_mesh_s_grid_is_not_kept() {
        let mesh: Vec<f32> = [
            [0, 2, 1],
            [0, 3, 2],
            [4, 5, 6],
            [4, 6, 7],
            [0, 1, 5],
            [0, 5, 4],
            [3, 7, 6],
            [3, 6, 2],
            [0, 4, 7],
            [0, 7, 3],
            [1, 2, 6],
            [1, 6, 5],
        ]
        .iter()
        .flat_map(|face| {
            face.iter().flat_map(|&i: &usize| {
                [
                    if matches!(i % 4, 1 | 2) { 1. } else { -1. },
                    if i % 4 >= 2 { 1. } else { -1. },
                    if i >= 4 { 1. } else { -1. },
                ]
            })
        })
        .collect();
        let bytes = grid_from_mesh(&mesh, 0.1, 4, 1 << 28, true).unwrap();
        assert!(!Grid::read(&bytes).unwrap().kept());
    }

    #[test]
    fn samples_that_do_not_make_a_grid_are_refused() {
        let (dims, origin) = ([4, 4, 4], [0.; 3]);
        let values = ball(0.1, [0.15; 3], dims, origin, 0.1);
        assert!(grid_from_samples(&values[1..], dims, origin, 0.1, 1., 1 << 20).is_err());
        let mut broken = values.clone();
        broken[5] = f32::NAN;
        assert!(grid_from_samples(&broken, dims, origin, 0.1, 1., 1 << 20).is_err());
        assert!(grid_from_samples(&values, dims, origin, 0., 1., 1 << 20).is_err());
        assert!(
            grid_from_samples(&values, dims, [f64::INFINITY, 0., 0.], 0.1, 1., 1 << 20).is_err()
        );
        assert!(grid_from_samples(&values, [1, 16, 4], origin, 0.1, 1., 1 << 20).is_err());
        // Nothing within the band: no surface to keep.
        let far = vec![5f32; 64];
        assert!(grid_from_samples(&far, dims, origin, 0.1, 1., 1 << 20).is_err());
        // Over the bytes allowed.
        assert!(grid_from_samples(&values, dims, origin, 0.1, 1., 1000).is_err());
        assert!(grid_from_samples(&values, dims, origin, 0.1, 1., 1 << 20).is_ok());
    }
}
