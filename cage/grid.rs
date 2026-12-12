//! Lossless interchange of the settled distance lattice as an attached NRRD.
use crate::{surface::SdfGrid, volume::Volume};
use std::io::{self, Write};

impl<'a> From<&'a Volume> for SdfGrid<'a> {
    fn from(v: &'a Volume) -> Self {
        Self {
            origin: v.origin,
            frame: Default::default(),
            spacing: v.h,
            dimensions: v.dims,
            distances: &v.dist,
        }
    }
}
impl SdfGrid<'_> {
    pub fn world_origin(&self) -> [f64; 3] {
        self.frame.to_world(self.origin)
    }
    /// Write a right-handed Y-up float32 NRRD with world-space sample origin
    /// and spacing. The method streams to the writer and retains every sample.
    pub fn write_nrrd(&self, mut output: impl Write) -> io::Result<()> {
        let origin = if self.frame == crate::SurfaceFrame::default() {
            self.origin.map(|v| v.to_string())
        } else {
            self.world_origin().map(|v| v.to_string())
        };
        let [x, y, z] = origin;
        let h = self.spacing;
        let [nx, ny, nz] = self.dimensions;
        let count = nx.checked_mul(ny).and_then(|n| n.checked_mul(nz));
        if count != Some(self.distances.len())
            || self.distances.is_empty()
            || !h.is_finite()
            || h <= 0.
            || self.world_origin().iter().any(|v| !v.is_finite())
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Invalid distance lattice.",
            ));
        }
        writeln!(output,"NRRD0005\n# Esper signed field, negative inside, Y up.\ntype: float\ndimension: 3\nspace: 3D-right-handed\nsizes: {nx} {ny} {nz}\nspace directions: ({h},0,0) (0,{h},0) (0,0,{h})\nspace origin: ({x},{y},{z})\ncenters: node node node\nkinds: domain domain domain\nendian: little\nencoding: raw\n")?;
        let mut buffer = [0u8; 8192];
        for block in self.distances.chunks(buffer.len() / 4) {
            for (dst, value) in buffer.as_chunks_mut::<4>().0.iter_mut().zip(block) {
                *dst = value.to_le_bytes();
            }
            output.write_all(&buffer[..4 * block.len()])?;
        }
        Ok(())
    }
}
