//! Windows version detection. `RtlGetVersion` is used because `GetVersionEx` lies for unmanifested apps.

use windows::Win32::System::SystemInformation::OSVERSIONINFOW;

#[link(name = "ntdll")]
unsafe extern "system" {
    fn RtlGetVersion(info: *mut OSVERSIONINFOW) -> i32;
}

/// Windows build number, for example 22631 for Windows 11 23H2. Returns 0 if it cannot be read.
pub fn build_number() -> u32 {
    let mut info = OSVERSIONINFOW {
        dwOSVersionInfoSize: size_of::<OSVERSIONINFOW>() as u32,
        ..Default::default()
    };
    // SAFETY: `info` is a valid, correctly sized OSVERSIONINFOW.
    let status = unsafe { RtlGetVersion(&mut info) };
    if status == 0 { info.dwBuildNumber } else { 0 }
}

/// First Windows 11 build: windows get rounded corners from here.
pub const WINDOWS_11_MIN_BUILD: u32 = 22000;
/// First build with the system backdrop attribute (Windows 11 22H2).
pub const SYSTEM_BACKDROP_MIN_BUILD: u32 = 22621;
