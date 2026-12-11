//! Contract-enforced renderer bridge router covering all `mainMethods` and Host-forwarded methods.

use std::fmt;
use std::path::PathBuf;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::bridge::BridgeErrorCode;
use crate::contract::BridgeContract;
use crate::custody::{DEFAULT_CUSTODY_DEADLINE, SecretBytes, list_from_custody, sources_from_custody, submit_to_custody};
use crate::host::HostSupervisor;
use crate::maintenance::MaintenanceLock;
use crate::recovery::{shell_restore, shell_start_fresh, shell_state};

/// Exact list of `mainMethods` dispatched by [`ShellRouter`] (`keys.list`, `keys.sources` and `shell.state` via
/// [`ShellRouter::dispatch_renderer`]; `keys.submit`, `shell.restore`, and `shell.startFresh` via
/// dedicated `ShellRouter` methods). `settings.loginItem` and `settings.setLoginItem` execute
/// exclusively on the NSH engine thread in `byok-nsh-adapter`.
pub const HANDLED_MAIN_METHODS: &[&str] = &[
    "keys.submit",
    "keys.list",
    "keys.sources",
    "shell.state",
    "shell.restore",
    "shell.startFresh",
];

/// Login item state matching `LoginItemView` in `src/bridge/domains/settings.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LoginItemView {
    pub supported: bool,
    pub enabled: bool,
}

/// Structured refusal emitted by [`ShellRouter::dispatch_renderer`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShellRouteError {
    pub code: String,
    pub message: String,
}

impl ShellRouteError {
    pub fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
        }
    }
}

impl fmt::Display for ShellRouteError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for ShellRouteError {}

/// Single contract-backed router enforcing `rendererMethods`, `mainMethods`, and `shellToHostMethods` isolation.
pub struct ShellRouter {
    supervisor: std::sync::Arc<HostSupervisor>,
    maintenance: MaintenanceLock,
    app_version: String,
    custody_deadline: Duration,
    recovery_deadline: Option<Duration>,
}

impl ShellRouter {
    pub fn new(
        supervisor: std::sync::Arc<HostSupervisor>,
        maintenance: MaintenanceLock,
        app_version: impl Into<String>,
    ) -> Self {
        Self {
            supervisor,
            maintenance,
            app_version: app_version.into(),
            custody_deadline: DEFAULT_CUSTODY_DEADLINE,
            recovery_deadline: None,
        }
    }

    /// Overrides default custody/S1 timeouts (mainly for integration tests).
    pub fn with_deadlines(
        mut self,
        custody_deadline: Duration,
        recovery_deadline: Option<Duration>,
    ) -> Self {
        self.custody_deadline = custody_deadline;
        self.recovery_deadline = recovery_deadline;
        self
    }

    pub fn contract(&self) -> &BridgeContract {
        self.supervisor.contract()
    }

    /// Dispatches a non-secret renderer call (`keys.submit` must enter via [`Self::dispatch_keys_submit`]).
    pub fn dispatch_renderer(&self, method: &str, params: Value) -> Result<Value, ShellRouteError> {
        let contract = self.supervisor.contract();
        if !contract.allows_renderer_method(method) {
            return Err(ShellRouteError::new(
                BridgeErrorCode::UnknownMethod.as_str(),
                format!("Bridge method `{method}` is not in contract rendererMethods"),
            ));
        }

        if contract.is_main_method(method) {
            return match method {
                "keys.list" => {
                    if !params.is_null() {
                        return Err(ShellRouteError::new(
                            BridgeErrorCode::InvalidParams.as_str(),
                            "keys.list takes no params",
                        ));
                    }
                    let statuses = list_from_custody(
                        self.supervisor.command_spec(),
                        contract.host_commands.custody.as_str(),
                        self.custody_deadline,
                        Some(&self.maintenance),
                        Some(&self.supervisor),
                    )
                    .map_err(|err| ShellRouteError::new(err.code, err.message))?;
                    Ok(Value::Array(statuses))
                }
                "keys.sources" => {
                    if !params.is_null() {
                        return Err(ShellRouteError::new(
                            BridgeErrorCode::InvalidParams.as_str(),
                            "keys.sources takes no params",
                        ));
                    }
                    sources_from_custody(
                        self.supervisor.command_spec(),
                        contract.host_commands.custody.as_str(),
                        self.custody_deadline,
                        Some(&self.maintenance),
                        Some(&self.supervisor),
                    )
                    .map_err(|err| ShellRouteError::new(err.code, err.message))
                }
                "keys.submit" => Err(ShellRouteError::new(
                    BridgeErrorCode::InvalidParams.as_str(),
                    "keys.submit requires SecretBytes path via dispatch_keys_submit",
                )),
                "shell.state" => {
                    if !params.is_null() {
                        return Err(ShellRouteError::new(
                            BridgeErrorCode::InvalidParams.as_str(),
                            "shell.state takes no params",
                        ));
                    }
                    let view = self.state(&self.app_version)?;
                    serde_json::to_value(view).map_err(|err| {
                        ShellRouteError::new(
                            BridgeErrorCode::MethodFailed.as_str(),
                            err.to_string(),
                        )
                    })
                }
                "shell.restore" | "shell.startFresh" => Err(ShellRouteError::new(
                    BridgeErrorCode::InvalidParams.as_str(),
                    "recovery actions require version/stamp/relaunch invocation",
                )),
                other => Err(ShellRouteError::new(
                    BridgeErrorCode::UnknownMethod.as_str(),
                    format!("Unhandled main method `{other}`"),
                )),
            };
        }

        self.supervisor
            .call_renderer_forwarded(method, params)
            .map_err(|err| ShellRouteError::new(err.code.as_str(), err.message))
    }

    fn ensure_main_method(&self, method: &str) -> Result<(), ShellRouteError> {
        let contract = self.supervisor.contract();
        if !contract.allows_renderer_method(method) || !contract.is_main_method(method) {
            return Err(ShellRouteError::new(
                BridgeErrorCode::UnknownMethod.as_str(),
                format!("{method} is not authorized in bridge-contract.json"),
            ));
        }
        Ok(())
    }

    /// Dedicated secret-bearing `keys.submit` entry consuming and immediately zeroizing `SecretBytes`.
    pub fn dispatch_keys_submit(&self, payload: SecretBytes) -> Result<Value, ShellRouteError> {
        self.ensure_main_method("keys.submit")?;
        let contract = self.supervisor.contract();
        submit_to_custody(
            self.supervisor.command_spec(),
            contract.host_commands.custody.as_str(),
            payload,
            self.custody_deadline,
            Some(&self.maintenance),
            Some(&self.supervisor),
        )
        .map_err(|err| ShellRouteError::new(err.code, err.message))
    }

    /// `shell.openMemory` (#2704): the Bot's `MEMORY.md` from the Host's shell-only `bot.memoryFile`, which the memory
    /// tab's Edit opens in the system's editor. The renderer names only the Bot and the path comes from the Host, so the
    /// shell opens no path the renderer chose. The adapter opens it with the platform's file services.
    pub fn memory_file(&self, params: &Value) -> Result<PathBuf, ShellRouteError> {
        self.ensure_main_method("shell.openMemory")?;
        let invalid = || {
            ShellRouteError::new(
                BridgeErrorCode::InvalidParams.as_str(),
                "shell.openMemory needs { botId: string }",
            )
        };
        let object = params
            .as_object()
            .filter(|object| object.len() == 1)
            .ok_or_else(invalid)?;
        let bot_id = object
            .get("botId")
            .and_then(Value::as_str)
            .filter(|id| !id.is_empty())
            .ok_or_else(invalid)?;
        let answer = self
            .supervisor
            .call_shell_to_host("bot.memoryFile", serde_json::json!({ "botId": bot_id }))
            .map_err(|err| ShellRouteError::new(err.code.as_str(), err.message))?;
        let path = answer
            .get("path")
            .and_then(Value::as_str)
            .map(PathBuf::from)
            .filter(|path| path.is_absolute() && path.file_name() == Some("MEMORY.md".as_ref()))
            .ok_or_else(|| {
                ShellRouteError::new(
                    BridgeErrorCode::MethodFailed.as_str(),
                    "bot.memoryFile did not answer an absolute MEMORY.md path",
                )
            })?;
        Ok(path)
    }

    /// Executes `shell.state` with explicit app version (contract-checked).
    pub fn state(&self, app_version: &str) -> Result<crate::recovery::ShellView, ShellRouteError> {
        self.ensure_main_method("shell.state")?;
        let guard = self.maintenance.try_begin_custody();
        self.supervisor.check_install().map_err(|err| ShellRouteError::new(err.code, err.message))?;
        let _guard = guard.map_err(|err| ShellRouteError::new(err.code(), err.to_string()))?;
        shell_state(&self.supervisor, app_version, self.recovery_deadline)
            .map_err(|err| ShellRouteError::new(err.code, err.message))
    }

    /// Executes `shell.restore` under `MaintenanceLock` and `supervisor.stop()`.
    pub fn restore<R>(
        &self,
        app_version: &str,
        stamp: &str,
        relaunch: R,
    ) -> Result<crate::recovery::RestoreSuccess, ShellRouteError>
    where
        R: FnOnce(Option<&crate::recovery::RecoveryError>),
    {
        self.ensure_main_method("shell.restore")?;
        shell_restore(
            &self.supervisor,
            &self.maintenance,
            app_version,
            stamp,
            self.recovery_deadline,
            relaunch,
        )
        .map_err(|err| ShellRouteError::new(err.code, err.message))
    }

    /// Executes `shell.startFresh` under `MaintenanceLock` and `supervisor.stop()`.
    pub fn start_fresh<R>(
        &self,
        stamp: &str,
        relaunch: R,
    ) -> Result<crate::recovery::StartFreshSuccess, ShellRouteError>
    where
        R: FnOnce(Option<&crate::recovery::RecoveryError>),
    {
        self.ensure_main_method("shell.startFresh")?;
        shell_start_fresh(&self.supervisor, &self.maintenance, stamp, relaunch)
            .map_err(|err| ShellRouteError::new(err.code, err.message))
    }
}
