//! Single generic contract-enforced transport (`ByokShell.call`) bridging TSX and `byok-shell`.

use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use byok_shell::{BridgeContract, LoginItemView, SecretBytes};
use nsh_core::JsonValue;
use nsh_core::element::desktop::{launch_at_login, set_launch_at_login};
use nsh_core::element::{Os, blocking, os, pick_paths};
use nsh_core::file_dialog::OpenDialog;
use nsh_core::prelude::*;
use zeroize::Zeroizing;

use crate::supervisor::active_shell;

/// Formats a filesystem-safe UTC ISO-8601 timestamp (`YYYY-MM-DDTHH-MM-SS.mmmZ`) matching `stampOf`.
pub(crate) fn format_utc_stamp(now: SystemTime) -> String {
    let dur = now.duration_since(UNIX_EPOCH).unwrap_or_default();
    let total_secs = dur.as_secs() as i64;
    let millis = dur.subsec_millis();
    let secs_of_day = total_secs.rem_euclid(86_400);
    let days = total_secs.div_euclid(86_400);

    // Howard Hinnant's civil-from-days algorithm.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);

    let hour = secs_of_day / 3_600;
    let minute = (secs_of_day % 3_600) / 60;
    let second = secs_of_day % 60;
    format!("{year:04}-{month:02}-{day:02}T{hour:02}-{minute:02}-{second:02}.{millis:03}Z")
}

/// Validates a renderer method against the embedded `bridge-contract.json` allowlist before dispatching.
pub(crate) fn validate_renderer_method(method: &str) -> Result<(), JsError> {
    let contract = BridgeContract::load()
        .map_err(|err| JsError::Error(err.to_string()).with_code("contract_error"))?;
    if !contract.allows_renderer_method(method) {
        return Err(JsError::Error(format!(
            "Bridge method `{method}` is not allowed by bridge-contract.json"
        ))
        .with_code("unknown_method"));
    }
    Ok(())
}

/// Validates params for login-item and `keys.submit` routes without touching any OS subprocess.
pub(crate) fn parse_login_item_set_param(params: &JsonValue) -> Result<bool, JsError> {
    params
        .as_object()
        .and_then(|obj| obj.get("enabled"))
        .and_then(JsonValue::as_bool)
        .ok_or_else(|| {
            JsError::Error("settings.setLoginItem needs { enabled: boolean }".to_owned())
                .with_code("invalid_params")
        })
}

fn serialize_login_item(view: LoginItemView) -> Result<JsonValue, JsError> {
    serde_json::to_value(view)
        .map_err(|err| JsError::Error(err.to_string()).with_code("method_failed"))
}

pub(crate) async fn handle_login_item_get_with<F, Fut>(
    current_os: Os,
    params: &JsonValue,
    read_enabled: F,
) -> Result<JsonValue, JsError>
where
    F: FnOnce() -> Fut,
    Fut: std::future::Future<Output = bool>,
{
    if !params.is_null() {
        return Err(
            JsError::Error("settings.loginItem takes no params".to_owned())
                .with_code("invalid_params"),
        );
    }
    if !matches!(current_os, Os::MacOs | Os::Windows) {
        return serialize_login_item(LoginItemView {
            supported: false,
            enabled: false,
        });
    }
    let enabled = read_enabled().await;
    serialize_login_item(LoginItemView {
        supported: true,
        enabled,
    })
}

pub(crate) async fn handle_login_item_set_with<S, SFut, G, GFut, E>(
    current_os: Os,
    params: &JsonValue,
    set_enabled: S,
    read_enabled: G,
) -> Result<JsonValue, JsError>
where
    S: FnOnce(bool) -> SFut,
    SFut: std::future::Future<Output = Result<(), E>>,
    G: FnOnce() -> GFut,
    GFut: std::future::Future<Output = bool>,
    E: std::fmt::Display,
{
    let enabled = parse_login_item_set_param(params)?;
    if current_os == Os::Linux {
        return Err(
            JsError::Error("Login item is not supported on Linux".to_owned())
                .with_code("method_failed"),
        );
    }
    if !matches!(current_os, Os::MacOs | Os::Windows) {
        return Err(
            JsError::Error("Login item is not supported on this platform".to_owned())
                .with_code("method_failed"),
        );
    }
    set_enabled(enabled)
        .await
        .map_err(|err| JsError::Error(err.to_string()).with_code("method_failed"))?;
    let reported = read_enabled().await;
    serialize_login_item(LoginItemView {
        supported: true,
        enabled: reported,
    })
}

async fn handle_login_item_get(params: &JsonValue) -> Result<JsonValue, JsError> {
    handle_login_item_get_with(os(), params, launch_at_login).await
}

async fn handle_login_item_set(params: &JsonValue) -> Result<JsonValue, JsError> {
    handle_login_item_set_with(os(), params, set_launch_at_login, launch_at_login).await
}

fn selected_path(paths: Option<Vec<PathBuf>>, picker: &str) -> Result<JsonValue, JsError> {
    let Some(path) = paths.and_then(|paths| paths.into_iter().next()) else {
        return Ok(JsonValue::Null);
    };
    if !path.is_absolute() {
        return Err(
            JsError::Error(format!("{picker} returned a non-absolute path"))
                .with_code("method_failed"),
        );
    }
    let path = path.to_str().ok_or_else(|| {
        JsError::Error(format!("{picker} returned a path that is not valid UTF-8"))
            .with_code("method_failed")
    })?;
    Ok(serde_json::json!({ "path": path }))
}

#[cfg(test)]
#[test]
fn picker_selection_requires_an_absolute_utf8_path() {
    let picker = "Folder picker";
    assert_eq!(selected_path(None, picker).unwrap(), JsonValue::Null);
    assert_eq!(selected_path(Some(vec![]), picker).unwrap(), JsonValue::Null);
    let relative = selected_path(Some(vec![PathBuf::from("skill")]), picker).unwrap_err();
    assert_eq!(relative.code(), Some("method_failed"));
    let absolute = std::env::current_dir().unwrap().join("skill");
    assert_eq!(
        selected_path(Some(vec![absolute.clone()]), picker).unwrap(),
        serde_json::json!({ "path": absolute })
    );

    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStringExt;
        let non_utf8 = absolute.join(std::ffi::OsString::from_vec(vec![0xff]));
        let error = selected_path(Some(vec![non_utf8]), picker).unwrap_err();
        assert_eq!(error.code(), Some("method_failed"));
    }
}

async fn handle_pick_file(params: &JsonValue) -> Result<JsonValue, JsError> {
    if !params.is_null() {
        return Err(
            JsError::Error("shell.pickFile takes no params".to_owned())
                .with_code("invalid_params"),
        );
    }
    let paths = pick_paths(OpenDialog::files())
        .await
        .map_err(|err| JsError::Error(err).with_code("method_failed"))?;
    selected_path(paths, "File picker")
}

async fn handle_pick_folder(params: &JsonValue) -> Result<JsonValue, JsError> {
    if !params.is_null() {
        return Err(
            JsError::Error("shell.pickFolder takes no params".to_owned())
                .with_code("invalid_params"),
        );
    }
    let paths = pick_paths(OpenDialog::folders())
        .await
        .map_err(|err| JsError::Error(err).with_code("method_failed"))?;
    selected_path(paths, "Folder picker")
}

#[cfg(test)]
#[test]
fn folder_picker_rejects_params_before_opening_dialog() {
    use std::future::Future;
    use std::pin::pin;
    use std::task::{Context, Poll, Waker};

    let params = serde_json::json!({ "path": "ignored" });
    let mut call = pin!(dispatch_call("shell.pickFolder".to_owned(), Some(params), None));
    let mut context = Context::from_waker(Waker::noop());
    let Poll::Ready(Err(error)) = call.as_mut().poll(&mut context) else {
        panic!("expected dispatch to refuse the params immediately");
    };
    assert_eq!(error.code(), Some("invalid_params"));
}

/// Executes one contract-allowlisted bridge call on behalf of TSX (`method`, optional JSON `params`).
pub(crate) async fn dispatch_call(
    method: String,
    params: Option<JsonValue>,
    data_dir: Option<&Path>,
) -> Result<JsonValue, JsError> {
    validate_renderer_method(&method)?;
    let params = params.unwrap_or(JsonValue::Null);

    match method.as_str() {
        "settings.loginItem" => return handle_login_item_get(&params).await,
        "settings.setLoginItem" => return handle_login_item_set(&params).await,
        "shell.pickFile" => return handle_pick_file(&params).await,
        "shell.pickFolder" => return handle_pick_folder(&params).await,
        _ => {}
    }

    let Some(shell) = active_shell() else {
        crate::updater::check_host_execution(data_dir)?;
        return Err(
            JsError::Error("Host supervisor is not started".to_owned()).with_code("host_exited")
        );
    };
    crate::updater::check_running_host(&shell, data_dir)?;
    let router = shell.router;

    match method.as_str() {
        "keys.submit" => {
            if !params.is_object() {
                return Err(JsError::Error(
                    "keys.submit needs an object CustodyChange payload".to_owned(),
                )
                .with_code("invalid_params"));
            }
            let mut raw = Zeroizing::new(
                serde_json::to_vec(&params)
                    .map_err(|err| JsError::Error(err.to_string()).with_code("invalid_params"))?,
            );
            drop(params);
            let secret = SecretBytes::new(std::mem::take(&mut *raw));
            blocking(move || router.dispatch_keys_submit(secret))
                .await
                .map_err(|err| JsError::Error(err.to_string()).with_code("method_failed"))?
                .map_err(|err| JsError::Error(err.message).with_code(&err.code))
        }
        "shell.restore" => {
            if !params.is_null() {
                return Err(JsError::Error("shell.restore takes no params".to_owned())
                    .with_code("invalid_params"));
            }
            let stamp = format_utc_stamp(SystemTime::now());
            let app_version = shell.app_version;
            let out = blocking(move || router.restore(&app_version, &stamp))
                .await
                .map_err(|err| JsError::Error(err.to_string()).with_code("method_failed"))?
                .map_err(|err| {
                    log::error!("Recovery restore failed ({}): {}", err.code, err.message);
                    JsError::Error(err.message).with_code(&err.code)
                })?;
            serde_json::to_value(out)
                .map_err(|err| JsError::Error(err.to_string()).with_code("method_failed"))
        }
        "shell.startFresh" => {
            if !params.is_null() {
                return Err(
                    JsError::Error("shell.startFresh takes no params".to_owned())
                        .with_code("invalid_params"),
                );
            }
            let stamp = format_utc_stamp(SystemTime::now());
            let out = blocking(move || router.start_fresh(&stamp))
                .await
                .map_err(|err| JsError::Error(err.to_string()).with_code("method_failed"))?
                .map_err(|err| {
                    log::error!("Recovery startFresh failed ({}): {}", err.code, err.message);
                    JsError::Error(err.message).with_code(&err.code)
                })?;
            serde_json::to_value(out)
                .map_err(|err| JsError::Error(err.to_string()).with_code("method_failed"))
        }
        _ => blocking(move || router.dispatch_renderer(&method, params))
            .await
            .map_err(|err| JsError::Error(err.to_string()).with_code("method_failed"))?
            .map_err(|err| JsError::Error(err.message).with_code(&err.code)),
    }
}
