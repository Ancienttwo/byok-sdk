//! `shell.openVoiceSettings` (ADR-0074): the system settings page where the person allows voice input, when a session
//! ended with `not-allowed`. macOS asks for speech recognition and the microphone the first time; a refusal is undone in
//! Privacy & Security, which lists both. Windows dictation needs the online speech recognition switch (Settings ›
//! Privacy › Speech), off by default. The app process opens it: the page belongs to the app, not to the Host.

use nsh_core::JsonValue;
use nsh_core::prelude::*;

/// `shell.openVoiceSettings`: opens the page and answers null.
pub(crate) fn handle(params: &JsonValue) -> Result<JsonValue, JsError> {
    if !params.is_null() {
        return Err(JsError::Error("shell.openVoiceSettings takes no params".to_owned()).with_code("invalid_params"));
    }
    open()?;
    Ok(JsonValue::Null)
}

#[cfg(target_os = "macos")]
fn open() -> Result<(), JsError> {
    let status = std::process::Command::new("/usr/bin/open")
        .arg("x-apple.systempreferences:com.apple.preference.security?Privacy")
        .status()
        .map_err(|err| JsError::Error(format!("Could not open System Settings: {err}")).with_code("method_failed"))?;
    if status.success() {
        Ok(())
    } else {
        Err(JsError::Error(format!("Could not open System Settings ({status})")).with_code("method_failed"))
    }
}

#[cfg(windows)]
fn open() -> Result<(), JsError> {
    // Explorer opens `ms-settings:` links; its exit code says nothing about whether it did, so only the spawn is checked.
    std::process::Command::new("explorer.exe")
        .arg("ms-settings:privacy-speech")
        .spawn()
        .map(drop)
        .map_err(|err| JsError::Error(format!("Could not open Settings: {err}")).with_code("method_failed"))
}

#[cfg(not(any(target_os = "macos", windows)))]
fn open() -> Result<(), JsError> {
    Err(JsError::Error("Only macOS and Windows have voice input settings".to_owned()).with_code("unsupported"))
}
