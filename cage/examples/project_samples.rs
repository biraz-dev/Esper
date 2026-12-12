//! Stream the settled GLB/NRRD, or inspect the editor's sampled boundary.
use esper_cage::{CageProject, MeshDensity};
use std::{
    env,
    error::Error,
    fs,
    io::{self, Write},
};

fn main() -> Result<(), Box<dyn Error>> {
    let mut args = env::args().skip(1);
    let path = args
        .next()
        .ok_or("usage: project_samples FILE [--live] [--glb|--nrrd|--origin|--save-live]")?;
    let mut live = false;
    let mut output = None;
    for arg in args {
        match arg.as_str() {
            "--live" => live = true,
            "--glb" | "--nrrd" | "--origin" | "--save-live" if output.is_none() => {
                output = Some(arg)
            }
            _ => return Err(format!("unexpected argument {arg}").into()),
        }
    }
    let project = CageProject::read(&fs::read_to_string(path)?)?;
    let mut out = io::BufWriter::new(io::stdout().lock());
    if output.as_deref() == Some("--save-live") {
        let text = project.write_live(project.positions(), project.creases(), project.blend())?;
        out.write_all(text.as_bytes())?;
        out.flush()?;
        return Ok(());
    }
    let boundary = if live {
        project.evaluate_live(project.positions(), project.creases())?
    } else {
        project.boundary()?
    };
    match output.as_deref() {
        Some("--origin") => writeln!(out, "{:?}", boundary.frame.origin)?,
        Some("--glb") => boundary
            .surface(project.blend())?
            .write_glb(MeshDensity::Standard, &mut out)?,
        Some("--nrrd") => boundary
            .surface(project.blend())?
            .grid()
            .write_nrrd(&mut out)?,
        _ => {
            // Use --origin for the world translation. Each triangle is ten little-endian f32 (cell + xyz for each corner).
            // Saved tangent words follow in the same order, three u32 per triangle.
            for t in boundary.triangles {
                out.write_all(&(t.cell as f32).to_le_bytes())?;
                for p in t.points.into_iter().flatten() {
                    out.write_all(&p.to_le_bytes())?;
                }
            }
            for code in boundary.tangents.into_iter().flatten() {
                out.write_all(&code.to_le_bytes())?;
            }
        }
    }
    out.flush()?;
    Ok(())
}
