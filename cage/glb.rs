//! Binary glTF export of the same indexed level set and smooth normals as OBJ.
use crate::{dot, SurfaceMesh};
use std::io::{self, Write};

impl SurfaceMesh {
    // The inspector and GLB writer use precisely the same diagonal at each quad.
    pub(crate) fn glb_triangles(&self) -> impl Iterator<Item = [u32; 3]> + '_ {
        let split = self.quads.iter().flat_map(|&[a, b, c, d]| {
            let length2 = |i: u32, j: u32| {
                let diff = crate::add(self.positions[i as usize], self.positions[j as usize], -1.);
                dot(diff, diff)
            };
            if length2(a, c) <= length2(b, d) {
                [[a, b, c], [a, c, d]]
            } else {
                [[a, b, d], [b, c, d]]
            }
        });
        split.chain(self.triangles.iter().copied())
    }

    /// Write a self-contained, right-handed Y-up glTF 2.0 scene. Convex
    /// quads use the shorter diagonal, with existing concave splits retained.
    pub fn write_glb(
        &self,
        writer: impl Write,
        normal: impl Fn([f32; 3]) -> [f32; 3],
    ) -> io::Result<()> {
        self.write_glb_with_normals(writer, self.positions.iter().copied().map(normal))
    }

    pub(crate) fn write_glb_with_normals(
        &self,
        mut writer: impl Write,
        shading: impl IntoIterator<Item = [f32; 3]>,
    ) -> io::Result<()> {
        let invalid =
            || io::Error::new(io::ErrorKind::InvalidInput, "Invalid surface mesh for GLB.");
        let n = self.positions.len();
        let triangle_count = self
            .quads
            .len()
            .checked_mul(2)
            .and_then(|q| q.checked_add(self.triangles.len()))
            .ok_or_else(invalid)?;
        if n == 0 || triangle_count == 0 || self.frame.origin.iter().any(|x| !x.is_finite()) {
            return Err(invalid());
        }

        let mut lo = [f32::INFINITY; 3];
        let mut hi = [f32::NEG_INFINITY; 3];
        let mut normals = Vec::with_capacity(n);
        for (&p, v) in self.positions.iter().zip(shading) {
            if !p.iter().all(|v| v.is_finite()) {
                return Err(invalid());
            }
            for i in 0..3 {
                lo[i] = lo[i].min(p[i]);
                hi[i] = hi[i].max(p[i]);
            }
            let length = dot(v, v).sqrt();
            if !length.is_finite() || length < 1e-10 {
                return Err(invalid());
            }
            normals.push(v.map(|c| c / length));
        }
        if self
            .triangles
            .iter()
            .flatten()
            .chain(self.quads.iter().flatten())
            .any(|&i| i as usize >= n)
        {
            return Err(invalid());
        }
        // glTF reserves the all-ones index of each component type.
        let small = n <= u16::MAX as usize;
        let index_type = if small { 5123 } else { 5125 };
        let indices = triangle_count.checked_mul(3).ok_or_else(invalid)?;
        let index_bytes = indices
            .checked_mul(if small { 2 } else { 4 })
            .ok_or_else(invalid)?;
        let vector_bytes = n.checked_mul(12).ok_or_else(invalid)?;
        let index_offset = vector_bytes.checked_mul(2).ok_or_else(invalid)?;
        let binary = index_offset.checked_add(index_bytes).ok_or_else(invalid)?;
        let padded_bin = binary.checked_next_multiple_of(4).ok_or_else(invalid)?;
        let translation = if self.frame == crate::SurfaceFrame::default() {
            String::new()
        } else {
            format!(r#","translation":{:?}"#, self.frame.origin)
        };
        let mut json=format!(concat!(
            r#"{{"asset":{{"version":"2.0","generator":"Esper"}},"scene":0,"scenes":[{{"nodes":[0]}}],"nodes":[{{"name":"Esper","mesh":0{translation}}}],"#,
            r#""meshes":[{{"primitives":[{{"attributes":{{"POSITION":0,"NORMAL":1}},"indices":2,"material":0}}]}}],"#,
            r#""materials":[{{"pbrMetallicRoughness":{{"metallicFactor":0,"roughnessFactor":0.65}}}}],"#,
            r#""buffers":[{{"byteLength":{binary}}}],"#,
            r#""bufferViews":[{{"buffer":0,"byteLength":{vectors},"target":34962}},{{"buffer":0,"byteOffset":{vectors},"byteLength":{vectors},"target":34962}},{{"buffer":0,"byteOffset":{offset},"byteLength":{ibytes},"target":34963}}],"#,
            r#""accessors":[{{"bufferView":0,"componentType":5126,"count":{n},"type":"VEC3","min":{lo:?},"max":{hi:?}}},{{"bufferView":1,"componentType":5126,"count":{n},"type":"VEC3"}},{{"bufferView":2,"componentType":{itype},"count":{indices},"type":"SCALAR"}}]}}"#
        ),translation=translation,binary=binary,vectors=vector_bytes,offset=index_offset,ibytes=index_bytes,n=n,lo=lo,hi=hi,itype=index_type,indices=indices).into_bytes();
        json.resize(json.len().next_multiple_of(4), b' ');
        let total = padded_bin
            .checked_add(28 + json.len())
            .and_then(|n| u32::try_from(n).ok())
            .ok_or_else(invalid)?;
        writer.write_all(b"glTF")?;
        writer.write_all(&2_u32.to_le_bytes())?;
        writer.write_all(&total.to_le_bytes())?;
        writer.write_all(&(json.len() as u32).to_le_bytes())?;
        writer.write_all(b"JSON")?;
        writer.write_all(&json)?;
        writer.write_all(&(padded_bin as u32).to_le_bytes())?;
        writer.write_all(b"BIN\0")?;
        for v in self.positions.iter().chain(&normals) {
            for c in v {
                writer.write_all(&c.to_le_bytes())?;
            }
        }
        for tri in self.glb_triangles() {
            for i in tri {
                if small {
                    writer.write_all(&(i as u16).to_le_bytes())?;
                } else {
                    writer.write_all(&i.to_le_bytes())?;
                }
            }
        }
        writer.write_all(&[0; 3][..padded_bin - binary])
    }
}
