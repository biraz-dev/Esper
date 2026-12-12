//! Produce an editable Esper project with the new topology and selection.
use esper_cage::CageProject;
use std::{
    env,
    error::Error,
    fs,
    io::{self, Write},
};

fn main() -> Result<(), Box<dyn Error>> {
    let args: Vec<_> = env::args().skip(1).collect();
    let usage="usage: project_edit box | FILE loop FRACTION A B | FILE inset FRACTION ACTIVE CELL SIDE... | FILE extrude auto|DISTANCE ACTIVE CELL SIDE... | FILE bridge CELL SIDE CELL SIDE ...";
    if args.as_slice() == ["box"] {
        let positions: [[f64; 3]; 8] =
            std::array::from_fn(|i| [1, 2, 4].map(|bit| if i & bit == 0 { -0.72 } else { 0.72 }));
        let cell = std::array::from_fn(|i| i as u32);
        let project = CageProject::from_cage(&positions, &[cell], &[], 0.24)?;
        io::stdout()
            .lock()
            .write_all(project.document().as_bytes())?;
        return Ok(());
    }
    if args.len() < 5 {
        return Err(usage.into());
    }
    let project = CageProject::read(&fs::read_to_string(&args[0])?)?;

    let next = match args[1].as_str() {
        "bridge" if args[2..].len().is_multiple_of(2) => {
            let selected = args[2..]
                .as_chunks::<2>()
                .0
                .iter()
                .map(|pair| Ok((pair[0].parse()?, pair[1].parse()?)))
                .collect::<Result<Vec<_>, std::num::ParseIntError>>()?;
            project.bridge_face_islands(&selected)?
        }
        "loop" if args.len() == 5 => {
            project.cut_loop([args[3].parse()?, args[4].parse()?], args[2].parse()?)?
        }
        "inset" | "extrude" if args.len() >= 6 && args[4..].len().is_multiple_of(2) => {
            let active = args[3].parse()?;
            let selected = args[4..]
                .as_chunks::<2>()
                .0
                .iter()
                .map(|pair| Ok((pair[0].parse()?, pair[1].parse()?)))
                .collect::<Result<Vec<_>, std::num::ParseIntError>>()?;
            if args[1] == "inset" {
                project.inset_faces(&selected, active, args[2].parse()?)?
            } else {
                let distance = if args[2] == "auto" {
                    None
                } else {
                    Some(args[2].parse()?)
                };
                project.extrude_faces(&selected, active, distance)?
            }
        }
        _ => return Err(usage.into()),
    };
    io::stdout().lock().write_all(next.as_bytes())?;
    Ok(())
}
