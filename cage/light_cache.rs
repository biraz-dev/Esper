//! Bound changes to the packed normal and ambient shading grid along X rows.
use crate::{volume::Volume, GuideTriangle, AMBIENT_PROBES};

// Four lattice cells per side keep the probe map small during a drag.
const PROBE_BLOCK: usize = 4;

pub(super) struct LightingChanges {
    dirty_rows: Vec<[usize; 2]>,
    dirty_guides: Vec<bool>,
    probe_dirty: Vec<bool>,
    probe_dims: [usize; 3],
}
impl LightingChanges {
    pub(super) fn between(
        old: &Volume,
        new: &Volume,
        prior: &[GuideTriangle],
        guides: &[GuideTriangle],
    ) -> Option<Self> {
        if old.dims != new.dims
            || old.h != new.h
            || old.origin != new.origin
            || old.guide.len() != new.guide.len()
            || prior.len() != guides.len()
        {
            return None;
        }
        let [nx, ny, nz] = new.dims;
        let clean = [nx, 0];
        // The most distant ambient probe starts from a node up to 2.8 cells
        // inside and looks 10 cells along a unit normal. Its trilinear support
        // reaches at most 13 cells. This also covers the folded crease stencil.
        const REACH: usize = 13;
        let probe_dims = new.dims.map(|n| n.div_ceil(PROBE_BLOCK));
        let mut probe_dirty = vec![false; probe_dims.iter().product()];
        let mut rows = Vec::with_capacity(ny * nz);
        for (a, b) in old.dist.chunks_exact(nx).zip(new.dist.chunks_exact(nx)) {
            let mut range = clean;
            if let Some(first) = a
                .iter()
                .zip(b)
                .position(|(a, b)| a.to_bits() != b.to_bits())
            {
                let last = a
                    .iter()
                    .zip(b)
                    .rposition(|(a, b)| a.to_bits() != b.to_bits())
                    .unwrap();
                // Trilinear interpolation reads a lower corner and its +1
                // neighbors. Allow one extra cell on both sides for the
                // rounded normal used only to look up the probe block.
                let span = |a: usize, b: usize, n: usize| {
                    a.saturating_sub(2) / PROBE_BLOCK..=(b + 1).min(n - 1) / PROBE_BLOCK
                };
                let row = rows.len();
                let (y, z) = (row % ny, row / ny);
                let xs = span(first, last, nx);
                for bz in span(z, z, nz) {
                    for by in span(y, y, ny) {
                        let start = (bz * probe_dims[1] + by) * probe_dims[0];
                        probe_dirty[start + xs.start()..=start + xs.end()].fill(true);
                    }
                }
                range = [first.saturating_sub(REACH), (last + REACH + 1).min(nx)];
            }
            rows.push(range);
        }
        let mut yz = vec![clean; ny * nz];
        let mut dirty_rows = vec![clean; ny * nz];
        for (source, plane) in rows.chunks_exact(ny).zip(yz.chunks_exact_mut(ny)) {
            for (y, range) in plane.iter_mut().enumerate() {
                for &[lo, hi] in &source[y.saturating_sub(REACH)..=(y + REACH).min(ny - 1)] {
                    *range = [range[0].min(lo), range[1].max(hi)];
                }
            }
        }
        for (z, plane) in dirty_rows.chunks_exact_mut(ny).enumerate() {
            for neighbor in z.saturating_sub(REACH)..=(z + REACH).min(nz - 1) {
                let source = &yz[neighbor * ny..(neighbor + 1) * ny];
                for (range, &[lo, hi]) in plane.iter_mut().zip(source) {
                    *range = [range[0].min(lo), range[1].max(hi)];
                }
            }
        }
        let dirty_guides = std::iter::once(false)
            .chain(prior.iter().zip(guides).map(|(a, b)| a != b))
            .collect();
        Some(Self {
            dirty_rows,
            dirty_guides,
            probe_dirty,
            probe_dims,
        })
    }
    pub(super) fn update_material(
        &mut self,
        old: &crate::guide_fans::material::Patches,
        new: &crate::guide_fans::material::Patches,
    ) {
        new.changed(old, &mut self.dirty_guides);
    }
    pub(super) fn dirty_row(&self, index: usize) -> [usize; 2] {
        self.dirty_rows[index]
    }
    // A packed component differs from the shading normal by at most
    // half a 16-bit step. Even the longest probe moves less than 0.001
    // cell under that rounding, covered by the extra lookup margin.
    pub(super) fn probes_clean(&self, at: [usize; 3], packed: [i16; 4], offset: f32) -> bool {
        AMBIENT_PROBES.into_iter().all(|(reach, _)| {
            let step = (reach - offset) / f32::from(i16::MAX);
            let block: [usize; 3] = std::array::from_fn(|i| {
                let position = at[i] as f32 + packed[i] as f32 * step;
                ((position as usize) / PROBE_BLOCK).min(self.probe_dims[i] - 1)
            });
            let [x, y, z] = block;
            !self.probe_dirty[(z * self.probe_dims[1] + y) * self.probe_dims[0] + x]
        })
    }
    pub(super) fn guide_dirty(&self, code: u32) -> bool {
        self.dirty_guides[(code & 0x00ff_ffff) as usize]
    }
}

// Revisit points that left the band as well as points entering it. This
// keeps the normals of distant samples zero across edits without touching
// the full volume on every drag.
#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
#[inline(always)]
fn band_mask(a: &[f32; 8], limit: f32) -> u32 {
    use std::arch::wasm32::*;
    let inside = |d: v128| f32x4_le(f32x4_abs(d), f32x4_splat(limit));
    let m = inside(f32x4(a[0], a[1], a[2], a[3]));
    let n = inside(f32x4(a[4], a[5], a[6], a[7]));
    u32::from(i16x8_bitmask(i16x8_narrow_i32x4(m, n)))
}

#[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
#[inline(always)]
fn band_mask(a: &[f32; 8], limit: f32) -> u32 {
    a.iter()
        .enumerate()
        .fold(0, |mask, (i, &d)| mask | (u32::from(d.abs() <= limit) << i))
}

pub(super) fn lighting_nodes<'a>(
    row: &'a [f32],
    previous: Option<(&'a [f32], f32)>,
    limit: f32,
) -> impl Iterator<Item = usize> + 'a {
    let mut start = 0;
    let mut bits = 0u32;
    let mut base = 0;
    std::iter::from_fn(move || {
        while bits == 0 {
            let remaining = row.get(start..)?;
            base = start;
            if let Some(a) = remaining.first_chunk::<8>() {
                bits = band_mask(a, limit);
                if let Some((b, old_limit)) = previous {
                    bits |= band_mask(b[start..].first_chunk::<8>().unwrap(), old_limit);
                }
                start += 8;
            } else if remaining.is_empty() {
                return None;
            } else {
                bits = (1 << remaining.len()) - 1;
                start = row.len();
            }
        }
        let x = base + bits.trailing_zeros() as usize;
        bits &= bits - 1;
        Some(x)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn moving_lighting_band_clears_old_nodes_across_changes_in_spacing() {
        for n in 1..=113 {
            let old: Vec<_> = (0..n).map(|x| (x % 31) as f32 - 3.).collect();
            let new: Vec<_> = (0..n).map(|x| (x % 25) as f32 - 16.).collect();
            for previous in [None, Some((&old[..], 3.))] {
                let actual: Vec<_> = lighting_nodes(&new, previous, 1.).collect();
                for x in 0..n {
                    let required = new[x].abs() <= 1. || previous.is_some() && old[x].abs() <= 3.;
                    // The incomplete final group may be scanned in full.
                    assert_eq!(actual.contains(&x), required || x >= n / 8 * 8);
                }
            }
        }
    }

    #[test]
    fn rounded_probe_preserves_both_sides_of_a_block_boundary() {
        let dims = [32; 3];
        let count = dims.iter().product();
        let volume = || Volume {
            origin: [0.; 3],
            h: 1.,
            dims,
            dist: vec![1.; count],
            guide: vec![0; count],
        };
        let old = volume();
        let at = [14, 14, 12];
        for (nx, target_x, high_corner) in
            [(0.800001_f32, 23.99998, false), (0.800019, 24.00002, true)]
        {
            let normal = [nx, (1. - nx * nx).sqrt(), 0.];
            let packed = [
                (normal[0] * f32::from(i16::MAX)).round() as i16,
                (normal[1] * f32::from(i16::MAX)).round() as i16,
                0,
                0,
            ];
            let offset = 10. - (target_x - at[0] as f32) / nx;
            let end: [f32; 3] = std::array::from_fn(|i| at[i] as f32 + normal[i] * (10. - offset));
            let rounded = at[0] as f32 + packed[0] as f32 * ((10. - offset) / f32::from(i16::MAX));
            assert_ne!(
                end[0] as usize / PROBE_BLOCK,
                rounded as usize / PROBE_BLOCK
            );

            let [x, y, z] = end.map(|v| v as usize);
            let mut changed = volume();
            changed.dist[(z * dims[1] + y) * dims[0] + x + usize::from(high_corner)] = 0.;
            let updates = LightingChanges::between(&old, &changed, &[], &[]).unwrap();
            assert!(!updates.probes_clean(at, packed, offset));
            assert!(updates.probes_clean([3, 3, 3], [-32767, 0, 0, 0], 0.));
        }
    }
}
