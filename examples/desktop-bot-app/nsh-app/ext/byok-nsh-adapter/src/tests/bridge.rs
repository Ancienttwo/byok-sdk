use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::UNIX_EPOCH;

use nsh_core::JsonValue;
use nsh_core::element::Os;

use crate::bridge::{
    format_utc_stamp, handle_login_item_get_with, handle_login_item_set_with,
    parse_login_item_set_param, validate_renderer_method,
};

use super::poll_ready;

#[test]
fn bridge_contract_rejects_unallowlisted_and_bad_login_item_params() {
    for forbidden in ["hello", "shutdown", "keys.profilesChanged", "shell.unknown"] {
        let err = validate_renderer_method(forbidden).expect_err("must reject forbidden method");
        assert_eq!(err.code(), Some("unknown_method"));
    }
    assert!(validate_renderer_method("status").is_ok());
    assert!(validate_renderer_method("keys.submit").is_ok());
    assert!(validate_renderer_method("settings.loginItem").is_ok());

    let bad_login = parse_login_item_set_param(&serde_json::json!({ "enabled": "yes" }))
        .expect_err("string enabled must be rejected");
    assert_eq!(bad_login.code(), Some("invalid_params"));
    assert_eq!(
        parse_login_item_set_param(&serde_json::json!({ "enabled": true })).unwrap(),
        true
    );
}

#[test]
fn utc_stamp_formatting_matches_iso_filename_contract() {
    assert_eq!(format_utc_stamp(UNIX_EPOCH), "1970-01-01T00-00-00.000Z");
}

#[test]
fn login_item_single_engine_path_handles_linux_macos_and_windows_semantics() {
    // 1. Linux stays supported: false on read and fails closed on set without invoking backend.
    let backend_touched = Arc::new(AtomicBool::new(false));
    let touched = Arc::clone(&backend_touched);
    let linux_get = poll_ready(handle_login_item_get_with(
        Os::Linux,
        &JsonValue::Null,
        move || {
            touched.store(true, Ordering::SeqCst);
            std::future::ready(true)
        },
    ))
    .expect("linux get succeeds with supported: false");
    assert_eq!(
        linux_get,
        serde_json::json!({ "supported": false, "enabled": false })
    );
    assert!(!backend_touched.load(Ordering::SeqCst));

    let touched = Arc::clone(&backend_touched);
    let linux_set = poll_ready(handle_login_item_set_with(
        Os::Linux,
        &serde_json::json!({ "enabled": true }),
        move |_| {
            touched.store(true, Ordering::SeqCst);
            std::future::ready(Ok::<(), &'static str>(()))
        },
        || std::future::ready(true),
    ))
    .expect_err("linux set must fail closed");
    assert_eq!(linux_set.code(), Some("method_failed"));
    assert!(!backend_touched.load(Ordering::SeqCst));

    // 2. macOS and Windows read and set via the single engine-thread path and return OS-reported state.
    for desktop_os in [Os::MacOs, Os::Windows] {
        let get_ok = poll_ready(handle_login_item_get_with(
            desktop_os,
            &JsonValue::Null,
            || std::future::ready(true),
        ))
        .expect("desktop get succeeds");
        assert_eq!(
            get_ok,
            serde_json::json!({ "supported": true, "enabled": true })
        );

        // Set ok + OS still reports false (e.g., macOS SMAppService RequiresApproval).
        let set_reported = poll_ready(handle_login_item_set_with(
            desktop_os,
            &serde_json::json!({ "enabled": true }),
            |requested| {
                assert!(requested);
                std::future::ready(Ok::<(), &'static str>(()))
            },
            || std::future::ready(false),
        ))
        .expect("set succeeds and reports actual OS read");
        assert_eq!(
            set_reported,
            serde_json::json!({ "supported": true, "enabled": false })
        );

        // Backend failure maps to method_failed without calling read.
        let set_err = poll_ready(handle_login_item_set_with(
            desktop_os,
            &serde_json::json!({ "enabled": false }),
            |_| std::future::ready(Err("permission denied")),
            || {
                panic!("read must not run when set fails");
                #[allow(unreachable_code)]
                std::future::ready(false)
            },
        ))
        .expect_err("backend failure maps to method_failed");
        assert_eq!(set_err.code(), Some("method_failed"));
    }

    // 3. Parameter validation fails closed with invalid_params on every OS.
    let bad_get = poll_ready(handle_login_item_get_with(
        Os::MacOs,
        &serde_json::json!({ "unexpected": 1 }),
        || std::future::ready(false),
    ))
    .expect_err("non-null loginItem params must fail");
    assert_eq!(bad_get.code(), Some("invalid_params"));

    let bad_set = poll_ready(handle_login_item_set_with(
        Os::Windows,
        &serde_json::json!({ "enabled": "true" }),
        |_| std::future::ready(Ok::<(), &'static str>(())),
        || std::future::ready(false),
    ))
    .expect_err("non-boolean enabled must fail");
    assert_eq!(bad_set.code(), Some("invalid_params"));
}
