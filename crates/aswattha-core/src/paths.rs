//! Where the app keeps its own files, on any platform.
//!
//! The rest of the code asks for the person's home directory once here
//! instead of reading `HOME`: Windows sets `USERPROFILE` (with the
//! `HOMEDRIVE` + `HOMEPATH` pair as a spare) and never `HOME`.

use std::ffi::OsString;
use std::path::PathBuf;

fn non_empty(value: Option<OsString>) -> Option<OsString> {
    value.filter(|v| !v.is_empty())
}

fn resolve_home(
    home: Option<OsString>,
    profile: Option<OsString>,
    drive: Option<OsString>,
    path: Option<OsString>,
) -> Option<PathBuf> {
    if let Some(home) = non_empty(home) {
        return Some(PathBuf::from(home));
    }
    if let Some(profile) = non_empty(profile) {
        return Some(PathBuf::from(profile));
    }
    match (non_empty(drive), non_empty(path)) {
        (Some(mut drive), Some(path)) => {
            drive.push(path);
            Some(PathBuf::from(drive))
        }
        _ => None,
    }
}

/// The person's home directory: `HOME` on Unix, `USERPROFILE` (or the
/// `HOMEDRIVE` + `HOMEPATH` pair) on Windows.
pub fn home_dir() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        resolve_home(
            std::env::var_os("HOME"),
            std::env::var_os("USERPROFILE"),
            std::env::var_os("HOMEDRIVE"),
            std::env::var_os("HOMEPATH"),
        )
    }
    #[cfg(not(windows))]
    {
        resolve_home(std::env::var_os("HOME"), None, None, None)
    }
}

/// The per-user application data folder (`%APPDATA%` on Windows).
pub fn roaming_app_data() -> Option<PathBuf> {
    non_empty(std::env::var_os("APPDATA")).map(PathBuf::from)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn home_comes_from_home_then_the_windows_profile() {
        let home = || Some(OsString::from("/home/ryzhe"));
        let profile = || Some(OsString::from("C:\\Users\\Rishi"));
        let drive = || Some(OsString::from("C:"));
        let path = || Some(OsString::from("\\Users\\Rishi"));

        assert_eq!(
            resolve_home(home(), profile(), drive(), path()),
            Some(PathBuf::from("/home/ryzhe"))
        );
        assert_eq!(
            resolve_home(None, profile(), drive(), path()),
            Some(PathBuf::from("C:\\Users\\Rishi"))
        );
        assert_eq!(
            resolve_home(None, None, drive(), path()),
            Some(PathBuf::from("C:\\Users\\Rishi"))
        );
        assert_eq!(resolve_home(None, Some(OsString::new()), None, None), None);
    }
}
