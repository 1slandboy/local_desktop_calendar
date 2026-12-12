//! The Windows "Transparency effects" setting. With it off, the system backdrop is a flat colour, so the shell
//! uses the opaque theme tint instead.

use windows::Win32::System::Registry::{HKEY_CURRENT_USER, RRF_RT_REG_DWORD, RegGetValueW};
use windows::core::w;

/// True when transparency effects are on (also when the value is missing, which is Windows' default).
pub fn enabled() -> bool {
    let mut value = 1_u32;
    let mut size = size_of::<u32>() as u32;
    // SAFETY: the output pointers refer to live locals of the right size.
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            w!(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize"),
            w!("EnableTransparency"),
            RRF_RT_REG_DWORD,
            None,
            Some(std::ptr::from_mut(&mut value).cast()),
            Some(&mut size),
        )
    };
    status.is_err() || value != 0
}
