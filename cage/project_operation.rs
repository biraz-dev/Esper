//! Signed Extrude uses the project evaluator so the browser and native host
//! carry fitted subdivision charts through a pocket in exactly the same way.
use crate::CageProject;
use std::cell::RefCell;

#[derive(Default)]
struct InwardEdit {
    source: Option<CageProject>,
    buffer: Vec<u8>,
    applied: f64,
    exit: [f64; 5],
}

thread_local! { static EDIT: RefCell<InwardEdit> = RefCell::default(); }

#[no_mangle]
pub extern "C" fn inward_input(bytes: usize) -> *mut u8 {
    EDIT.with_borrow_mut(|edit| {
        edit.source = None;
        if bytes > 24 * 1024 * 1024 {
            return std::ptr::null_mut();
        }
        edit.buffer.resize(bytes, 0);
        edit.buffer.as_mut_ptr()
    })
}

#[no_mangle]
pub extern "C" fn inward_begin() -> bool {
    EDIT.with_borrow_mut(|edit| {
        let result = std::str::from_utf8(&edit.buffer)
            .map_err(|e| e.to_string())
            .and_then(|s| CageProject::read(s).map_err(|e| e.to_string()));
        match result {
            Ok(project) => {
                edit.source = Some(project);
                true
            }
            Err(message) => {
                edit.buffer = message.into_bytes();
                false
            }
        }
    })
}

/// 0 is an error, 1 is a blind pocket and 2 is a through cut. On error
/// the byte buffer holds the diagnostic and the source is still usable.
#[no_mangle]
pub extern "C" fn inward_at(cell: usize, side: u32, distance: f64) -> u32 {
    EDIT.with_borrow_mut(|edit| {
        let Some(source) = &edit.source else { return 0 };
        if side >= 6 {
            edit.buffer = b"Choose an exterior face.".to_vec();
            return 0;
        }
        match source.inward_extrude_face((cell, side as u8), distance) {
            Ok((doc, applied, through)) => {
                edit.buffer = doc.into_bytes();
                edit.applied = applied;
                if through {
                    2
                } else {
                    1
                }
            }
            Err(error) => {
                edit.buffer = error.to_string().into_bytes();
                0
            }
        }
    })
}

#[no_mangle]
pub extern "C" fn inward_result() -> *const u8 {
    EDIT.with_borrow(|edit| edit.buffer.as_ptr())
}
#[no_mangle]
pub extern "C" fn inward_result_len() -> usize {
    EDIT.with_borrow(|edit| edit.buffer.len())
}
#[no_mangle]
pub extern "C" fn inward_distance() -> f64 {
    EDIT.with_borrow(|edit| edit.applied)
}

/// The source session stays live for distance edits after a preview query.
#[no_mangle]
pub extern "C" fn inward_exit(cell: usize, side: u32) -> *const f64 {
    EDIT.with_borrow_mut(|edit| {
        let Some(project) = &edit.source else {
            return std::ptr::null();
        };
        if side >= 6 {
            return std::ptr::null();
        }
        let Ok((depth, ids)) = project.inward_exit((cell, side as u8)) else {
            return std::ptr::null();
        };
        edit.exit[0] = depth;
        edit.exit[1..].copy_from_slice(&ids.map(f64::from));
        edit.exit.as_ptr()
    })
}
