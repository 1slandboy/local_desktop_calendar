//! Launch at login through the per-user `Run` registry value (no admin rights, no scheduled task).
//!
//! Only `HKEY_CURRENT_USER` is ever written. This replaces `tauri-plugin-autostart`, whose library tries the
//! machine-wide key first: on a PC that lets everyone write it (or in an elevated run) it left a value there
//! that the per-user uninstaller does not remove.
//!
//! Only an INSTALLED release build ever registers itself: a dev build, a test build or an exe run from `target\`
//! never does. "Installed" means the installer's marker (`HKCU\Software\app.desktopglasscalendar\InstallDir`,
//! written by the installer hook) points at this exe's folder. The checkbox is truthful: it also reads
//! Windows' own startup switch (Settings > Apps > Startup, Task Manager), which can disable an entry.

use windows::Win32::System::Registry::{
    HKEY_CURRENT_USER, REG_SZ, RRF_RT_REG_BINARY, RRF_RT_REG_SZ, RegDeleteKeyValueW, RegGetValueW,
    RegSetKeyValueW,
};
use windows::core::{PCWSTR, w};

/// Name of the `Run` value.
pub const RUN_VALUE_NAME: &str = "Desktop Glass Calendar";

const RUN_KEY: PCWSTR = w!(r"Software\Microsoft\Windows\CurrentVersion\Run");
const APPROVED_KEY: PCWSTR =
    w!(r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run");

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}

/// What Windows runs at login.
fn command_line(exe: &str) -> String {
    format!("\"{exe}\" --autostarted")
}

/// Writes a string value under `HKEY_CURRENT_USER`, creating the key when needed.
fn write_string(subkey: PCWSTR, name: &str, data: &str) -> bool {
    let name = wide(name);
    let data = wide(data);
    // SAFETY: both buffers are NUL-terminated and `data` is exactly the byte count passed.
    let status = unsafe {
        RegSetKeyValueW(
            HKEY_CURRENT_USER,
            subkey,
            PCWSTR(name.as_ptr()),
            REG_SZ.0,
            Some(data.as_ptr().cast()),
            (data.len() * 2) as u32,
        )
    };
    status.is_ok()
}

/// Removes a value under `HKEY_CURRENT_USER`; a value that is not there is not an error.
fn delete_value(subkey: PCWSTR, name: &str) {
    let name = wide(name);
    // SAFETY: the name is NUL-terminated.
    let _ = unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, subkey, PCWSTR(name.as_ptr())) };
}

fn read_registry(
    subkey: PCWSTR,
    value: PCWSTR,
    flags: windows::Win32::System::Registry::REG_ROUTINE_FLAGS,
) -> Option<Vec<u8>> {
    let mut size = 0_u32;
    // SAFETY: size query with a null data pointer.
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            subkey,
            value,
            flags,
            None,
            None,
            Some(&mut size),
        )
    };
    if status.is_err() || size == 0 {
        return None;
    }
    let mut buffer = vec![0_u8; size as usize];
    // SAFETY: the buffer is `size` bytes long.
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            subkey,
            value,
            flags,
            None,
            Some(buffer.as_mut_ptr().cast()),
            Some(&mut size),
        )
    };
    status.is_ok().then(|| {
        buffer.truncate(size as usize);
        buffer
    })
}

fn install_dir() -> Option<String> {
    let bytes = read_registry(
        w!(r"Software\app.desktopglasscalendar"),
        w!("InstallDir"),
        RRF_RT_REG_SZ,
    )?;
    let wide: Vec<u16> = bytes
        .as_chunks::<2>()
        .0
        .iter()
        .map(|c| u16::from_le_bytes(*c))
        .collect();
    Some(
        String::from_utf16_lossy(&wide)
            .trim_end_matches('\0')
            .to_owned(),
    )
}

/// True only for the installed release build.
pub fn installed_release() -> bool {
    if cfg!(any(debug_assertions, feature = "test-hooks")) {
        return false;
    }
    let (Some(marker), Ok(exe)) = (install_dir(), std::env::current_exe()) else {
        return false;
    };
    let normalize = |s: &str| s.trim_end_matches(['\\', '/']).to_lowercase();
    exe.parent()
        .and_then(|p| p.to_str())
        .is_some_and(|dir| normalize(dir) == normalize(&marker))
}

/// Windows' own startup switch: the first byte of the StartupApproved value has bit 0 set when disabled.
fn disabled_by_windows() -> bool {
    read_registry(
        APPROVED_KEY,
        w!("Desktop Glass Calendar"),
        RRF_RT_REG_BINARY,
    )
    .and_then(|bytes| bytes.first().copied())
    .is_some_and(|first| first & 1 == 1)
}

/// What the checkbox shows: registered and not disabled by Windows.
pub fn enabled() -> bool {
    installed_release()
        && read_registry(RUN_KEY, w!("Desktop Glass Calendar"), RRF_RT_REG_SZ).is_some()
        && !disabled_by_windows()
}

/// Turns launch at login on or off. Does nothing for builds that are not installed.
pub fn set_enabled(on: bool) {
    if !installed_release() {
        return;
    }
    if on {
        let Ok(exe) = std::env::current_exe() else {
            return;
        };
        write_string(
            RUN_KEY,
            RUN_VALUE_NAME,
            &command_line(&exe.to_string_lossy()),
        );
        // Clear a "disabled" flag set in Windows' startup settings so the user's choice here takes effect.
        delete_value(APPROVED_KEY, RUN_VALUE_NAME);
    } else {
        delete_value(RUN_KEY, RUN_VALUE_NAME);
    }
}

/// First run of an installed build: switch autostart on once. Afterwards the user's choice stands.
/// Returns true when the settings changed.
pub fn first_run_default(settings: &mut super::settings::WindowSettings) -> bool {
    if !installed_release() || settings.autostart_initialized {
        return false;
    }
    set_enabled(true);
    settings.autostart_initialized = true;
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::System::Registry::RegDeleteKeyW;

    #[test]
    fn the_command_line_quotes_the_path_and_marks_a_login_start() {
        assert_eq!(
            command_line(r"C:\Apps\Desktop Glass Calendar\app.exe"),
            r#""C:\Apps\Desktop Glass Calendar\app.exe" --autostarted"#
        );
    }

    #[test]
    fn a_value_is_written_read_back_and_removed_for_the_current_user() {
        // A scratch key of this test's own, never the real Run key.
        const KEY: PCWSTR = w!(r"Software\app.desktopglasscalendar-unittest");
        const NAME: PCWSTR = w!("probe");
        assert!(write_string(KEY, "probe", "hello"));
        let bytes = read_registry(KEY, NAME, RRF_RT_REG_SZ).expect("the value was written");
        let expected: Vec<u8> = wide("hello").iter().flat_map(|c| c.to_le_bytes()).collect();
        assert_eq!(bytes, expected);
        delete_value(KEY, "probe");
        assert!(read_registry(KEY, NAME, RRF_RT_REG_SZ).is_none());
        // SAFETY: removes the empty scratch key made above.
        let _ = unsafe { RegDeleteKeyW(HKEY_CURRENT_USER, KEY) };
    }
}
