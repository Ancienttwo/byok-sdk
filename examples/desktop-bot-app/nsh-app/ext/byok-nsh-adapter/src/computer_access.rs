//! The macOS privacy permissions computer use needs (ADR-058 D7): Accessibility to read and drive other apps, Screen
//! Recording for the Preview screenshots. macOS charges both to this app, the process the Host and its programs run
//! under, so the check and the request run here, in the app process itself.
//!
//! A request puts the app in the pane's list (switched off) and opens that pane, so the person only flips the switch:
//! `AXIsProcessTrusted` adds the app to the Accessibility list on its first failed check, and
//! `CGRequestScreenCaptureAccess` adds it to the Screen Recording list. Other platforms need neither: `shell.computerAccess`
//! answers null there and a request is refused.

use nsh_core::JsonValue;
use nsh_core::prelude::*;

/// Which permission a request opens.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Permission {
    Accessibility,
    ScreenRecording,
}

impl Permission {
    fn parse(params: &JsonValue) -> Result<Self, JsError> {
        let kind = params
            .as_object()
            .filter(|object| object.len() == 1)
            .and_then(|object| object.get("kind"))
            .and_then(JsonValue::as_str);
        match kind {
            Some("accessibility") => Ok(Self::Accessibility),
            Some("screenRecording") => Ok(Self::ScreenRecording),
            _ => Err(JsError::Error(
                "shell.requestComputerAccess needs { kind: 'accessibility' | 'screenRecording' }".to_owned(),
            )
            .with_code("invalid_params")),
        }
    }

    /// The System Settings pane, by its `x-apple.systempreferences` anchor.
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    fn pane(self) -> &'static str {
        match self {
            Self::Accessibility => "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
            Self::ScreenRecording => "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
        }
    }
}

/// `shell.computerAccess`: `{ accessibility, screenRecording }` as booleans on macOS, null elsewhere.
pub(crate) fn handle_status(params: &JsonValue) -> Result<JsonValue, JsError> {
    if !params.is_null() {
        return Err(JsError::Error("shell.computerAccess takes no params".to_owned()).with_code("invalid_params"));
    }
    Ok(status())
}

/// `shell.requestComputerAccess { kind }`: lists the app in that pane and opens it. Answers the status after the request.
pub(crate) fn handle_request(params: &JsonValue) -> Result<JsonValue, JsError> {
    let permission = Permission::parse(params)?;
    request(permission)?;
    Ok(status())
}

#[cfg(target_os = "macos")]
fn status() -> JsonValue {
    serde_json::json!({ "accessibility": mac::accessibility(), "screenRecording": mac::screen_recording() })
}

#[cfg(not(target_os = "macos"))]
fn status() -> JsonValue {
    JsonValue::Null
}

#[cfg(target_os = "macos")]
fn request(permission: Permission) -> Result<(), JsError> {
    match permission {
        // A failed check is what lists the app (switched off) without the system's own prompt on top of the pane.
        Permission::Accessibility => {
            mac::accessibility();
        }
        Permission::ScreenRecording => {
            if !mac::screen_recording() {
                mac::request_screen_recording();
            }
        }
    }
    std::process::Command::new("/usr/bin/open")
        .arg(permission.pane())
        .status()
        .map_err(|err| JsError::Error(format!("Could not open System Settings: {err}")).with_code("method_failed"))
        .and_then(|status| {
            if status.success() {
                Ok(())
            } else {
                Err(JsError::Error(format!("Could not open System Settings ({status})")).with_code("method_failed"))
            }
        })
}

#[cfg(not(target_os = "macos"))]
fn request(_permission: Permission) -> Result<(), JsError> {
    Err(JsError::Error("Only macOS asks for these permissions".to_owned()).with_code("unsupported"))
}

#[cfg(target_os = "macos")]
mod mac {
    #[link(name = "ApplicationServices", kind = "framework")]
    unsafe extern "C" {
        fn AXIsProcessTrusted() -> bool;
    }
    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        fn CGPreflightScreenCaptureAccess() -> bool;
        fn CGRequestScreenCaptureAccess() -> bool;
    }

    /// Whether this app may use the accessibility API. A false answer also lists the app in the pane, switched off.
    pub(super) fn accessibility() -> bool {
        // SAFETY: a plain query of this process's trust; it takes no arguments and holds no pointers.
        unsafe { AXIsProcessTrusted() }
    }

    /// Whether this app may capture the screen. macOS may keep answering false until the app restarts after a grant.
    pub(super) fn screen_recording() -> bool {
        // SAFETY: a plain query of this process's access; no arguments.
        unsafe { CGPreflightScreenCaptureAccess() }
    }

    /// Lists the app in the Screen Recording pane; macOS shows its own prompt the first time only.
    pub(super) fn request_screen_recording() {
        // SAFETY: as above; the answer is read again through `screen_recording`.
        unsafe {
            CGRequestScreenCaptureAccess();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_the_request_kind_and_refuses_anything_else() {
        assert_eq!(Permission::parse(&serde_json::json!({ "kind": "accessibility" })).unwrap(), Permission::Accessibility);
        assert_eq!(Permission::parse(&serde_json::json!({ "kind": "screenRecording" })).unwrap(), Permission::ScreenRecording);
        for bad in [serde_json::json!(null), serde_json::json!({ "kind": "camera" }), serde_json::json!({ "kind": "accessibility", "x": 1 })] {
            assert_eq!(Permission::parse(&bad).unwrap_err().code(), Some("invalid_params"));
        }
        assert_eq!(handle_status(&serde_json::json!({})).unwrap_err().code(), Some("invalid_params"));
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn answers_null_and_refuses_requests_off_macos() {
        assert_eq!(handle_status(&JsonValue::Null).unwrap(), JsonValue::Null);
        assert_eq!(handle_request(&serde_json::json!({ "kind": "accessibility" })).unwrap_err().code(), Some("unsupported"));
    }
}
