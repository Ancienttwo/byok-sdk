//! Explicit test-only in-memory backend.
//!
//! Never compiled on iOS or Android (`cfg(any(test, not(any(target_os = "ios", target_os = "android"))))`),
//! and never enabled silently on desktop/host builds: callers must explicitly instantiate
//! [`MemoryBackend`] in Rust tests or opt into it from headless `nsh test` via
//! `app.fake("byok-keychain", "useMemory")`.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

use crate::{KeychainBackend, KeychainError, SecretBlob};

/// In-memory keychain backend that zeroizes every stored [`SecretBlob`] on overwrite, delete, and drop.
#[derive(Debug, Default, Clone)]
pub struct MemoryBackend {
    entries: Arc<Mutex<BTreeMap<String, SecretBlob>>>,
}

impl MemoryBackend {
    /// Creates an empty in-memory test backend.
    pub fn new() -> Self {
        Self::default()
    }

    /// Removes and zeroizes all stored entries.
    pub fn clear(&self) {
        self.entries.lock().unwrap_or_else(|e| e.into_inner()).clear();
    }

    /// Returns the count of stored entries (test inspection only).
    pub fn len(&self) -> usize {
        self.entries.lock().unwrap_or_else(|e| e.into_inner()).len()
    }

    /// Returns whether no entries are stored.
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

impl KeychainBackend for MemoryBackend {
    fn get_raw(&self, key: &str) -> Result<Option<SecretBlob>, KeychainError> {
        let guard = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        Ok(guard.get(key).cloned())
    }

    fn set_raw(&self, key: &str, value: &SecretBlob) -> Result<(), KeychainError> {
        let mut guard = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        // Dropping any replaced SecretBlob zeroizes the old buffer.
        guard.insert(key.to_owned(), value.clone());
        Ok(())
    }

    fn delete_raw(&self, key: &str) -> Result<bool, KeychainError> {
        let mut guard = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        Ok(guard.remove(key).is_some())
    }
}
