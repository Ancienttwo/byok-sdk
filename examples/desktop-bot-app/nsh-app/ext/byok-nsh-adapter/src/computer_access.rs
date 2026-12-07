//! The macOS privacy permissions computer use needs (ADR-058 D7): Accessibility to read and drive other apps, Screen
//! Recording for the Preview screenshots. macOS charges both to this app, the process the Host and its programs run
//! under, so the check and the request run here, in the app process itself.
//!
//! A request puts the app in the pane's list (switched off) and opens that pane, so the person only flips the switch:
//! `AXIsProcessTrustedWithOptions` with the prompt option registers the app in the Accessibility list (the plain
//! `AXIsProcessTrusted` the status check uses only queries), and `CGRequestScreenCaptureAccess` adds it to the Screen
//! Recording list. macOS shows its own prompt for each at most once. Other platforms need neither: `shell.computerAccess`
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
        Permission::Accessibility => {
            if !mac::accessibility() {
                mac::request_accessibility();
            }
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
    use std::ffi::c_void;

    #[link(name = "ApplicationServices", kind = "framework")]
    unsafe extern "C" {
        fn AXIsProcessTrusted() -> bool;
        fn AXIsProcessTrustedWithOptions(options: *const c_void) -> bool;
        static kAXTrustedCheckOptionPrompt: *const c_void;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        static kCFBooleanTrue: *const c_void;
        static kCFTypeDictionaryKeyCallBacks: u8;
        static kCFTypeDictionaryValueCallBacks: u8;
        fn CFDictionaryCreate(
            allocator: *const c_void,
            keys: *const *const c_void,
            values: *const *const c_void,
            count: isize,
            key_callbacks: *const u8,
            value_callbacks: *const u8,
        ) -> *const c_void;
        fn CFRelease(object: *const c_void);
    }
    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        fn CGPreflightScreenCaptureAccess() -> bool;
        fn CGRequestScreenCaptureAccess() -> bool;
    }

    /// Whether this app may use the accessibility API. Only a query: it neither prompts nor lists the app.
    pub(super) fn accessibility() -> bool {
        // SAFETY: a plain query of this process's trust; it takes no arguments and holds no pointers.
        unsafe { AXIsProcessTrusted() }
    }

    /// Lists the app in the Accessibility pane, switched off, through the documented request: the trust check with
    /// `kAXTrustedCheckOptionPrompt` set. macOS shows its own prompt the first time only.
    pub(super) fn request_accessibility() {
        // SAFETY: the keys and values are CoreFoundation constants that live for the process; the dictionary is created
        // with the CFType callbacks, so it retains them, and it is released once the check has read it.
        unsafe {
            let keys = [kAXTrustedCheckOptionPrompt];
            let values = [kCFBooleanTrue];
            let options = CFDictionaryCreate(
                std::ptr::null(),
                keys.as_ptr(),
                values.as_ptr(),
                1,
                &raw const kCFTypeDictionaryKeyCallBacks,
                &raw const kCFTypeDictionaryValueCallBacks,
            );
            if options.is_null() {
                return;
            }
            AXIsProcessTrustedWithOptions(options);
            CFRelease(options);
        }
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
