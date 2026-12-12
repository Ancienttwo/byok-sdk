//! Headless test harness fake (`nsh_core::fake::Fake`) for non-mobile host builds.
//!
//! This module is excluded at compile time on iOS and Android. Even on desktop/test hosts,
//! [`HostBackend`] fails closed with [`KeychainErrorCode::Unavailable`] by default — including
//! after `nsh test` starts an app — until the test explicitly injects the in-memory backend via
//! `app.fake("byok-keychain", "useMemory")` or configures a fault via
//! `app.fake("byok-keychain", "failWith", [code])`.

use std::sync::{Arc, LazyLock, Mutex};

use nsh_core::{JsonValue, fake::Fake};

use crate::memory::MemoryBackend;
use crate::{KeychainBackend, KeychainError, KeychainErrorCode, SecretBlob};

/// Name tests pass to `app.fake(NAME, method, args)`.
pub(crate) const NAME: &str = "byok-keychain";

#[derive(Debug, Default, Clone)]
enum HarnessMode {
    /// Fail closed with `KEYCHAIN_UNAVAILABLE` (default on non-mobile hosts).
    #[default]
    Unavailable,
    /// Explicit test-only in-memory backend.
    Memory(MemoryBackend),
    /// Simulated OS keychain failure for negative testing.
    ForcedError(KeychainErrorCode),
}

static ACTIVE_HARNESS: LazyLock<Mutex<Option<Arc<Mutex<HarnessMode>>>>> =
    LazyLock::new(|| Mutex::new(None));

/// Non-mobile host backend: fails closed unless a headless test harness explicitly activates
/// in-memory storage.
#[derive(Debug, Default, Clone, Copy)]
pub(crate) struct HostBackend;

impl HostBackend {
    fn current_mode() -> HarnessMode {
        let slot = ACTIVE_HARNESS.lock().unwrap_or_else(|e| e.into_inner());
        match slot.as_ref() {
            Some(mode) => mode.lock().unwrap_or_else(|e| e.into_inner()).clone(),
            None => HarnessMode::Unavailable,
        }
    }
}

impl KeychainBackend for HostBackend {
    fn get_raw(&self, key: &str) -> Result<Option<SecretBlob>, KeychainError> {
        match Self::current_mode() {
            HarnessMode::Unavailable => Err(KeychainError::unavailable(
                "OS mobile keychain is unavailable on this host without an explicit test harness",
            )),
            HarnessMode::Memory(mem) => mem.get_raw(key),
            HarnessMode::ForcedError(code) => Err(KeychainError::new(
                code,
                format!("simulated keychain error ({code})"),
            )),
        }
    }

    fn set_raw(&self, key: &str, value: &SecretBlob) -> Result<(), KeychainError> {
        match Self::current_mode() {
            HarnessMode::Unavailable => Err(KeychainError::unavailable(
                "OS mobile keychain is unavailable on this host without an explicit test harness",
            )),
            HarnessMode::Memory(mem) => mem.set_raw(key, value),
            HarnessMode::ForcedError(code) => Err(KeychainError::new(
                code,
                format!("simulated keychain error ({code})"),
            )),
        }
    }

    fn delete_raw(&self, key: &str) -> Result<bool, KeychainError> {
        match Self::current_mode() {
            HarnessMode::Unavailable => Err(KeychainError::unavailable(
                "OS mobile keychain is unavailable on this host without an explicit test harness",
            )),
            HarnessMode::Memory(mem) => mem.delete_raw(key),
            HarnessMode::ForcedError(code) => Err(KeychainError::new(
                code,
                format!("simulated keychain error ({code})"),
            )),
        }
    }
}

/// NSH headless fake controller installed only by `nsh-testing` (`nsh test`).
#[derive(Clone, Default)]
pub(crate) struct FakeKeychain(Arc<Mutex<HarnessMode>>);

impl FakeKeychain {
    #[cfg(test)]
    pub(crate) fn clear_global_for_test() {
        *ACTIVE_HARNESS.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }
}

impl Fake for FakeKeychain {
    fn install(&self) {
        // Every new headless app starts fail-closed with zero leftover state.
        *self.0.lock().unwrap_or_else(|e| e.into_inner()) = HarnessMode::Unavailable;
        *ACTIVE_HARNESS.lock().unwrap_or_else(|e| e.into_inner()) = Some(self.0.clone());
    }

    fn call(&self, method: &str, args: &[JsonValue]) -> Result<JsonValue, String> {
        match method {
            "useMemory" => {
                if !args.is_empty() {
                    return Err("useMemory takes no arguments".into());
                }
                *self.0.lock().unwrap_or_else(|e| e.into_inner()) =
                    HarnessMode::Memory(MemoryBackend::new());
                Ok(JsonValue::Null)
            }
            "useUnavailable" | "reset" => {
                if !args.is_empty() {
                    return Err(format!("{method} takes no arguments"));
                }
                *self.0.lock().unwrap_or_else(|e| e.into_inner()) = HarnessMode::Unavailable;
                Ok(JsonValue::Null)
            }
            "failWith" => {
                let raw = args
                    .first()
                    .and_then(JsonValue::as_str)
                    .ok_or("failWith expects one error code string argument")?;
                let code = KeychainErrorCode::parse(raw)
                    .ok_or_else(|| format!("unknown keychain error code {raw:?}"))?;
                *self.0.lock().unwrap_or_else(|e| e.into_inner()) = HarnessMode::ForcedError(code);
                Ok(JsonValue::Null)
            }
            "entryCount" => {
                if !args.is_empty() {
                    return Err("entryCount takes no arguments".into());
                }
                let count = match &*self.0.lock().unwrap_or_else(|e| e.into_inner()) {
                    HarnessMode::Memory(mem) => mem.len(),
                    HarnessMode::Unavailable | HarnessMode::ForcedError(_) => 0,
                };
                Ok(JsonValue::from(count as u64))
            }
            _ => Err(format!(
                "the fake {NAME:?} has no method {method:?} (useMemory, useUnavailable, reset, failWith, entryCount)"
            )),
        }
    }
}
