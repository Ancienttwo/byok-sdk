//! iOS Security framework Keychain backend (`target_os = "ios"`) plus host-testable attribute and
//! `OSStatus` invariants.
//!
//! Security invariants enforced on every iOS Keychain operation:
//! - Scoped service identifier (`kSecAttrService = DEFAULT_IOS_SERVICE`)
//! - Generic password item class (`kSecClass = kSecClassGenericPassword`)
//! - Device-only accessibility (`kSecAttrAccessible = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`)
//!   set on BOTH `SecItemAdd` and `SecItemUpdate` so items never migrate via iCloud or device backups
//! - Non-synchronizable (`kSecAttrSynchronizable = kCFBooleanFalse`) set on EVERY query, add,
//!   update, and delete so iCloud Keychain never syncs or shadows device keys

use crate::{KeychainError, KeychainErrorCode};

/// Default scoped iOS Keychain `kSecAttrService` identifier.
pub const DEFAULT_IOS_SERVICE: &str = "io.byok-sdk.mobile-remote-app.keychain";

/// Apple `errSecSuccess` (`0`).
pub const ERR_SEC_SUCCESS: i32 = 0;
/// Apple `errSecNotAvailable` (`-25291`).
pub const ERR_SEC_NOT_AVAILABLE: i32 = -25291;
/// Apple `errSecDuplicateItem` (`-25299`).
pub const ERR_SEC_DUPLICATE_ITEM: i32 = -25299;
/// Apple `errSecItemNotFound` (`-25300`).
pub const ERR_SEC_ITEM_NOT_FOUND: i32 = -25300;
/// Apple `errSecInteractionNotAllowed` (`-25308`).
pub const ERR_SEC_INTERACTION_NOT_ALLOWED: i32 = -25308;

/// Logical iOS Keychain operation for status-to-error classification.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IosKeychainOp {
    Read,
    Write,
    Delete,
}

/// Device-only Keychain accessibility classes permitted by this crate.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IosAccessibility {
    /// `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`.
    AfterFirstUnlockThisDeviceOnly,
}

impl IosAccessibility {
    /// Returns whether this accessibility class forbids iCloud and backup migration to other devices.
    pub const fn is_this_device_only(self) -> bool {
        match self {
            Self::AfterFirstUnlockThisDeviceOnly => true,
        }
    }
}

/// Pure-Rust specification of an iOS Keychain query/write attribute set, verified in unit tests
/// across all hosts and consumed directly by the `target_os = "ios"` Security framework calls.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IosItemPolicy {
    pub service: &'static str,
    pub accessibility: IosAccessibility,
    pub synchronizable: bool,
}

impl IosItemPolicy {
    /// Canonical device-only, non-synced policy enforced by this crate.
    pub const fn device_only() -> Self {
        Self {
            service: DEFAULT_IOS_SERVICE,
            accessibility: IosAccessibility::AfterFirstUnlockThisDeviceOnly,
            synchronizable: false,
        }
    }
}

/// Maps a non-success iOS `OSStatus` into a typed [`KeychainError`] without ever including secret data.
pub fn map_ios_status(op: IosKeychainOp, status: i32) -> KeychainError {
    let op_name = match op {
        IosKeychainOp::Read => "SecItemCopyMatching",
        IosKeychainOp::Write => "SecItemAdd/SecItemUpdate",
        IosKeychainOp::Delete => "SecItemDelete",
    };
    if status == ERR_SEC_INTERACTION_NOT_ALLOWED || status == ERR_SEC_NOT_AVAILABLE {
        return KeychainError::unavailable(format!(
            "iOS Keychain unavailable during {op_name} (OSStatus {status})"
        ));
    }
    let code = match op {
        IosKeychainOp::Read => KeychainErrorCode::ReadFailed,
        IosKeychainOp::Write => KeychainErrorCode::WriteFailed,
        IosKeychainOp::Delete => KeychainErrorCode::DeleteFailed,
    };
    KeychainError::new(
        code,
        format!("iOS Keychain {op_name} failed (OSStatus {status})"),
    )
}

#[cfg(target_os = "ios")]
mod platform {
    use std::ffi::c_void;
    use std::ptr;

    use core_foundation_sys::base::{
        CFGetTypeID, CFIndex, CFRange, CFRelease, CFTypeRef, OSStatus, kCFAllocatorDefault,
    };
    use core_foundation_sys::data::{
        CFDataCreate, CFDataGetBytes, CFDataGetLength, CFDataGetTypeID, CFDataRef,
    };
    use core_foundation_sys::dictionary::{
        CFDictionaryCreate, CFDictionaryRef, kCFTypeDictionaryKeyCallBacks,
        kCFTypeDictionaryValueCallBacks,
    };
    use core_foundation_sys::number::{kCFBooleanFalse, kCFBooleanTrue};
    use core_foundation_sys::string::{CFStringCreateWithBytes, CFStringRef, kCFStringEncodingUTF8};
    use security_framework_sys::access_control::kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly;
    use security_framework_sys::base::{errSecDuplicateItem, errSecItemNotFound, errSecSuccess};
    use security_framework_sys::item::{
        kSecAttrAccount, kSecAttrService, kSecAttrSynchronizable, kSecClass,
        kSecClassGenericPassword, kSecMatchLimit, kSecReturnData, kSecValueData,
    };
    use security_framework_sys::keychain_item::{
        SecItemAdd, SecItemCopyMatching, SecItemDelete, SecItemUpdate,
    };

    use super::{IosAccessibility, IosItemPolicy, IosKeychainOp, map_ios_status};
    use crate::{KeychainBackend, KeychainError, MAX_BLOB_BYTES, SecretBlob};

    // Exported by Apple Security.framework (SecItem.h) but omitted from security-framework-sys 2.17.
    #[link(name = "Security", kind = "framework")]
    unsafe extern "C" {
        static kSecAttrAccessible: CFStringRef;
        static kSecMatchLimitOne: CFStringRef;
    }

    /// RAII wrapper releasing an owned CoreFoundation object on drop.
    struct CfOwned(CFTypeRef);

    impl CfOwned {
        fn new(ptr: CFTypeRef) -> Result<Self, KeychainError> {
            if ptr.is_null() {
                return Err(KeychainError::unavailable(
                    "iOS CoreFoundation allocation returned null",
                ));
            }
            Ok(Self(ptr))
        }

        fn as_ptr(&self) -> CFTypeRef {
            self.0
        }
    }

    impl Drop for CfOwned {
        fn drop(&mut self) {
            if !self.0.is_null() {
                // SAFETY: `self.0` was created or retained under CoreFoundation Create/Copy rules.
                unsafe { CFRelease(self.0) };
            }
        }
    }

    fn cf_string(text: &str) -> Result<CfOwned, KeychainError> {
        let len = CFIndex::try_from(text.len())
            .map_err(|_| KeychainError::key_invalid("keychain string length overflow"))?;
        // SAFETY: `text.as_ptr()` is valid UTF-8 for `len` bytes; CF copies the bytes.
        let ptr = unsafe {
            CFStringCreateWithBytes(
                kCFAllocatorDefault,
                text.as_ptr(),
                len,
                kCFStringEncodingUTF8,
                0,
            )
        };
        CfOwned::new(ptr.cast())
    }

    fn cf_data(bytes: &[u8]) -> Result<CfOwned, KeychainError> {
        let len = CFIndex::try_from(bytes.len())
            .map_err(|_| KeychainError::value_too_large("keychain value length overflow"))?;
        // SAFETY: `bytes.as_ptr()` is valid for `len` bytes; CF copies the bytes.
        let ptr = unsafe { CFDataCreate(kCFAllocatorDefault, bytes.as_ptr(), len) };
        CfOwned::new(ptr.cast())
    }

    fn cf_dict(pairs: &[(CFTypeRef, CFTypeRef)]) -> Result<CfOwned, KeychainError> {
        let keys: Vec<*const c_void> = pairs.iter().map(|(k, _)| *k).collect();
        let values: Vec<*const c_void> = pairs.iter().map(|(_, v)| *v).collect();
        let count = CFIndex::try_from(pairs.len())
            .map_err(|_| KeychainError::unavailable("iOS Keychain attribute dictionary overflow"))?;
        // SAFETY: `keys` and `values` hold valid CoreFoundation refs for `count` entries; the
        // dictionary retains every key and value under `kCFTypeDictionary*CallBacks`.
        let dict = unsafe {
            CFDictionaryCreate(
                kCFAllocatorDefault,
                keys.as_ptr(),
                values.as_ptr(),
                count,
                &kCFTypeDictionaryKeyCallBacks,
                &kCFTypeDictionaryValueCallBacks,
            )
        };
        CfOwned::new(dict.cast())
    }

    fn accessibility_ref(accessibility: IosAccessibility) -> CFTypeRef {
        match accessibility {
            IosAccessibility::AfterFirstUnlockThisDeviceOnly => {
                // SAFETY: immutable framework constant from Security.framework.
                unsafe { kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly.cast() }
            }
        }
    }

    /// iOS Security framework Keychain backend enforcing device-only, non-synced storage.
    #[derive(Debug, Clone)]
    pub struct IosKeychainBackend {
        policy: IosItemPolicy,
    }

    impl Default for IosKeychainBackend {
        fn default() -> Self {
            Self {
                policy: IosItemPolicy::device_only(),
            }
        }
    }

    impl IosKeychainBackend {
        fn base_pairs<'a>(
            &self,
            service: &'a CfOwned,
            account: &'a CfOwned,
        ) -> [(CFTypeRef, CFTypeRef); 4] {
            debug_assert!(!self.policy.synchronizable);
            debug_assert!(self.policy.accessibility.is_this_device_only());
            // SAFETY: immutable Security/CoreFoundation framework constants.
            unsafe {
                [
                    (kSecClass.cast(), kSecClassGenericPassword.cast()),
                    (kSecAttrService.cast(), service.as_ptr()),
                    (kSecAttrAccount.cast(), account.as_ptr()),
                    (kSecAttrSynchronizable.cast(), kCFBooleanFalse.cast()),
                ]
            }
        }

        fn add_item(
            &self,
            service: &CfOwned,
            account: &CfOwned,
            data: &CfOwned,
        ) -> Result<OSStatus, KeychainError> {
            let base = self.base_pairs(service, account);
            let mut pairs = Vec::with_capacity(6);
            pairs.extend_from_slice(&base);
            // SAFETY: immutable Security.framework constants.
            unsafe {
                pairs.push((
                    kSecAttrAccessible.cast(),
                    accessibility_ref(self.policy.accessibility),
                ));
                pairs.push((kSecValueData.cast(), data.as_ptr()));
            }
            let attrs = cf_dict(&pairs)?;
            // SAFETY: `attrs` is a valid CFDictionaryRef; result pointer is null.
            Ok(unsafe { SecItemAdd(attrs.as_ptr() as CFDictionaryRef, ptr::null_mut()) })
        }

        fn update_item(
            &self,
            service: &CfOwned,
            account: &CfOwned,
            data: &CfOwned,
        ) -> Result<OSStatus, KeychainError> {
            let query = cf_dict(&self.base_pairs(service, account))?;
            // SAFETY: immutable Security.framework constants.
            let update_pairs = unsafe {
                [
                    (kSecValueData.cast(), data.as_ptr()),
                    (
                        kSecAttrAccessible.cast(),
                        accessibility_ref(self.policy.accessibility),
                    ),
                ]
            };
            let update = cf_dict(&update_pairs)?;
            // SAFETY: `query` and `update` are valid CFDictionaryRefs.
            Ok(unsafe {
                SecItemUpdate(
                    query.as_ptr() as CFDictionaryRef,
                    update.as_ptr() as CFDictionaryRef,
                )
            })
        }
    }

    impl KeychainBackend for IosKeychainBackend {
        fn get_raw(&self, key: &str) -> Result<Option<SecretBlob>, KeychainError> {
            let service = cf_string(self.policy.service)?;
            let account = cf_string(key)?;
            let base = self.base_pairs(&service, &account);
            let mut pairs = Vec::with_capacity(6);
            pairs.extend_from_slice(&base);
            // SAFETY: immutable Security/CoreFoundation framework constants.
            unsafe {
                pairs.push((kSecReturnData.cast(), kCFBooleanTrue.cast()));
                pairs.push((kSecMatchLimit.cast(), kSecMatchLimitOne.cast()));
            }
            let query = cf_dict(&pairs)?;
            let mut raw_result: CFTypeRef = ptr::null();
            // SAFETY: `query` is a valid CFDictionaryRef; `raw_result` receives a +1 CFTypeRef on success.
            let status =
                unsafe { SecItemCopyMatching(query.as_ptr() as CFDictionaryRef, &mut raw_result) };
            if status == errSecItemNotFound {
                return Ok(None);
            }
            if status != errSecSuccess {
                return Err(map_ios_status(IosKeychainOp::Read, status));
            }
            let owned = CfOwned::new(raw_result)
                .map_err(|_| KeychainError::corrupted("iOS Keychain returned null data"))?;
            // SAFETY: `owned` is a non-null CFTypeRef owned by us.
            let is_data = unsafe { CFGetTypeID(owned.as_ptr()) == CFDataGetTypeID() };
            if !is_data {
                return Err(KeychainError::corrupted(
                    "iOS Keychain returned unexpected non-CFData payload",
                ));
            }
            let data_ref = owned.as_ptr() as CFDataRef;
            // SAFETY: `data_ref` verified to have CFDataTypeID.
            let raw_len = unsafe { CFDataGetLength(data_ref) };
            let len = usize::try_from(raw_len).map_err(|_| {
                KeychainError::corrupted("iOS Keychain returned negative data length")
            })?;
            if len == 0 || len > MAX_BLOB_BYTES {
                return Err(KeychainError::corrupted(
                    "iOS Keychain returned payload outside valid byte bounds",
                ));
            }
            let mut bytes = vec![0u8; len];
            // SAFETY: `bytes` has exact length `len` == `raw_len`.
            unsafe {
                CFDataGetBytes(
                    data_ref,
                    CFRange {
                        location: 0,
                        length: raw_len,
                    },
                    bytes.as_mut_ptr(),
                );
            }
            Ok(Some(SecretBlob::new(bytes)))
        }

        fn set_raw(&self, key: &str, value: &SecretBlob) -> Result<(), KeychainError> {
            let service = cf_string(self.policy.service)?;
            let account = cf_string(key)?;
            let data = cf_data(value.as_bytes())?;

            let status = self.add_item(&service, &account, &data)?;
            if status == errSecSuccess {
                return Ok(());
            }
            if status == errSecDuplicateItem {
                let update_status = self.update_item(&service, &account, &data)?;
                if update_status == errSecSuccess {
                    return Ok(());
                }
                // Handle a concurrent delete between SecItemAdd and SecItemUpdate once.
                if update_status == errSecItemNotFound {
                    let retry_status = self.add_item(&service, &account, &data)?;
                    if retry_status == errSecSuccess {
                        return Ok(());
                    }
                    return Err(map_ios_status(IosKeychainOp::Write, retry_status));
                }
                return Err(map_ios_status(IosKeychainOp::Write, update_status));
            }
            Err(map_ios_status(IosKeychainOp::Write, status))
        }

        fn delete_raw(&self, key: &str) -> Result<bool, KeychainError> {
            let service = cf_string(self.policy.service)?;
            let account = cf_string(key)?;
            let query = cf_dict(&self.base_pairs(&service, &account))?;
            // SAFETY: `query` is a valid CFDictionaryRef.
            let status = unsafe { SecItemDelete(query.as_ptr() as CFDictionaryRef) };
            if status == errSecSuccess {
                return Ok(true);
            }
            if status == errSecItemNotFound {
                return Ok(false);
            }
            Err(map_ios_status(IosKeychainOp::Delete, status))
        }
    }
}

#[cfg(target_os = "ios")]
pub use platform::IosKeychainBackend;
