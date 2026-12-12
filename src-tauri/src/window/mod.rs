//! Native window effects for the frameless glass widget (Windows only): the system backdrop with its health
//! check and fallback, the borderless frame, window style bits and OS detection.

pub mod backdrop;
pub mod coverage;
pub mod frame;
pub mod glass;
pub mod layered;
pub mod osinfo;
pub mod style;
pub mod transparency;
