//! Whether the app checks for and downloads updates by itself (#2929): on unless the user turned it off.
//!
//! The shell keeps the choice in the app data folder, beside `updates/`, so it holds while the Host cannot start.

use std::fs;
use std::io::{self, Write};
use std::path::Path;

use nsh_core::element::JsError;
use serde::{Deserialize, Serialize};

const FILE: &str = "update-preference.json";

#[derive(Serialize, Deserialize)]
struct Preference {
    automatic: bool,
}

/// The stored choice; a missing or unreadable file means the default, on.
pub(crate) fn automatic(data_dir: Option<&Path>) -> bool {
    let Some(path) = data_dir.map(|dir| dir.join(FILE)) else {
        return true;
    };
    match fs::read(&path) {
        Ok(bytes) => serde_json::from_slice::<Preference>(&bytes)
            .map(|preference| preference.automatic)
            .unwrap_or_else(|err| {
                log::warn!("Ignoring unreadable {}: {err}", path.display());
                true
            }),
        Err(err) if err.kind() == io::ErrorKind::NotFound => true,
        Err(err) => {
            log::warn!("Cannot read {}: {err}", path.display());
            true
        }
    }
}

/// Writes the choice through a temporary file and a rename, so a crash leaves the old or the new choice.
pub(crate) fn set_automatic(data_dir: Option<&Path>, automatic: bool) -> Result<bool, JsError> {
    let dir = data_dir.ok_or_else(|| {
        JsError::Error("The app has no data folder to keep the update choice in".to_owned())
            .with_code("update_preference_failed")
    })?;
    write(dir, automatic).map_err(|err| {
        JsError::Error(format!("Cannot save the update choice: {err}"))
            .with_code("update_preference_failed")
    })?;
    Ok(automatic)
}

fn write(dir: &Path, automatic: bool) -> io::Result<()> {
    fs::create_dir_all(dir)?;
    let temp = dir.join(format!("{FILE}.tmp"));
    let bytes = serde_json::to_vec(&Preference { automatic }).map_err(io::Error::other)?;
    // Sync the handle that wrote: Windows `FlushFileBuffers` refuses a read-only one.
    let mut file = fs::File::create(&temp)?;
    file.write_all(&bytes)?;
    file.sync_all()?;
    drop(file);
    fs::rename(&temp, dir.join(FILE))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_on_and_keeps_the_last_choice() {
        let dir = std::env::temp_dir().join(format!("byok-auto-update-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        assert!(automatic(None));
        assert!(automatic(Some(&dir)));
        assert!(!set_automatic(Some(&dir), false).unwrap());
        assert!(!automatic(Some(&dir)));
        assert!(set_automatic(Some(&dir), true).unwrap());
        assert!(automatic(Some(&dir)));
        fs::write(dir.join(FILE), b"not json").unwrap();
        assert!(automatic(Some(&dir)));
        assert!(set_automatic(None, false).is_err());
        fs::remove_dir_all(&dir).unwrap();
    }
}
