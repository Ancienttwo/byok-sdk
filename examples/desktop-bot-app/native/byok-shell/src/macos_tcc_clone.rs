//! macOS CDHash-isolated APFS Host staging for TCC attribution stability across in-place updates.

use std::io;
use std::path::{Path, PathBuf};

#[cfg(target_os = "macos")]
use std::fs;
#[cfg(target_os = "macos")]
use std::os::unix::fs::PermissionsExt;
#[cfg(target_os = "macos")]
use std::process::Command;
#[cfg(target_os = "macos")]
use std::sync::atomic::{AtomicU64, Ordering};
#[cfg(target_os = "macos")]
use std::time::{SystemTime, UNIX_EPOCH};

#[cfg(target_os = "macos")]
static STAGING_SEQ: AtomicU64 = AtomicU64::new(0);

/// Stages a packaged macOS Host directory into a CDHash-isolated `.noindex` APFS clone under
/// `<data_dir>/daemon-host/macos/host-<cdhash>.noindex/host` so in-place app updates never mutate
/// a running Host's vnode or break TCC code-signature attribution.
///
/// Returns `packaged_bin` unchanged on non-macOS platforms or when `data_dir` is `None`.
pub fn stage_macos_packaged_host(
    packaged_bin: &Path,
    data_dir: Option<&Path>,
) -> io::Result<PathBuf> {
    #[cfg(not(target_os = "macos"))]
    {
        let _ = data_dir;
        Ok(packaged_bin.to_path_buf())
    }

    #[cfg(target_os = "macos")]
    {
        let Some(data_dir) = data_dir else {
            return Ok(packaged_bin.to_path_buf());
        };
        stage_macos_packaged_host_impl(packaged_bin, data_dir)
    }
}

/// Verifies that a staged macOS Host clone matches the code signature and CDHash of its source
/// packaged Host binary. On non-macOS platforms, compares paths directly.
pub fn macos_staged_host_matches_source(staged_bin: &Path, source_bin: &Path) -> bool {
    #[cfg(not(target_os = "macos"))]
    {
        staged_bin == source_bin
    }

    #[cfg(target_os = "macos")]
    {
        let Ok(expected_cdhash) = read_cdhash(source_bin) else {
            return false;
        };
        verify_codesign_and_cdhash(staged_bin, &expected_cdhash).is_ok()
    }
}

#[cfg(target_os = "macos")]
struct StagingGuard(Option<PathBuf>);

#[cfg(target_os = "macos")]
impl StagingGuard {
    fn new(path: PathBuf) -> Self {
        Self(Some(path))
    }

    fn disarm(&mut self) {
        self.0 = None;
    }
}

#[cfg(target_os = "macos")]
impl Drop for StagingGuard {
    fn drop(&mut self) {
        if let Some(path) = self.0.take() {
            let _ = remove_path_tree(&path);
        }
    }
}

#[cfg(target_os = "macos")]
fn stage_macos_packaged_host_impl(packaged_bin: &Path, data_dir: &Path) -> io::Result<PathBuf> {
    if !packaged_bin.is_file() {
        return Err(io::Error::other(format!(
            "packaged macOS Host binary not found: {}",
            packaged_bin.display()
        )));
    }
    let source_host_dir = packaged_bin.parent().ok_or_else(|| {
        io::Error::other(format!(
            "packaged macOS Host binary has no parent directory: {}",
            packaged_bin.display()
        ))
    })?;
    let bin_name = packaged_bin.file_name().ok_or_else(|| {
        io::Error::other(format!(
            "packaged macOS Host binary has no file name: {}",
            packaged_bin.display()
        ))
    })?;

    let cdhash = read_cdhash(packaged_bin)?;

    let macos_dir = data_dir.join("daemon-host").join("macos");
    fs::create_dir_all(&macos_dir)?;
    fs::set_permissions(&macos_dir, fs::Permissions::from_mode(0o700))?;

    let entry_name = format!("host-{cdhash}.noindex");
    let target_entry_dir = macos_dir.join(&entry_name);
    let cloned_bin = target_entry_dir.join("host").join(bin_name);

    if target_entry_dir.symlink_metadata().is_ok() {
        if cloned_bin.is_file() && verify_codesign_and_cdhash(&cloned_bin, &cdhash).is_ok() {
            prune_idle_siblings(&macos_dir, &entry_name);
            return Ok(cloned_bin);
        }
        remove_path_tree(&target_entry_dir)?;
    }

    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let seq = STAGING_SEQ.fetch_add(1, Ordering::Relaxed);
    let staging_dir = macos_dir.join(format!(
        ".staging-{cdhash}-{}-{nanos}-{seq}.noindex",
        std::process::id()
    ));
    fs::create_dir(&staging_dir)?;
    let mut guard = StagingGuard::new(staging_dir.clone());

    let staging_host_dir = staging_dir.join("host");
    clone_host_directory(source_host_dir, &staging_host_dir)?;

    let staging_bin = staging_host_dir.join(bin_name);
    verify_codesign_and_cdhash(&staging_bin, &cdhash)?;

    match fs::rename(&staging_dir, &target_entry_dir) {
        Ok(()) => {
            guard.disarm();
        }
        Err(rename_err) => {
            if cloned_bin.is_file() && verify_codesign_and_cdhash(&cloned_bin, &cdhash).is_ok() {
                // Another process won the race and staged the same verified CDHash; drop guard to clean our staging dir.
            } else {
                return Err(rename_err);
            }
        }
    }

    prune_idle_siblings(&macos_dir, &entry_name);
    Ok(cloned_bin)
}

#[cfg(target_os = "macos")]
fn read_cdhash(binary: &Path) -> io::Result<String> {
    let output = Command::new("/usr/bin/codesign")
        .args(["-dvvv", "--"])
        .arg(binary)
        .output()?;
    let stderr = String::from_utf8_lossy(&output.stderr);
    let stdout = String::from_utf8_lossy(&output.stdout);
    if !output.status.success() {
        return Err(io::Error::other(format!(
            "codesign -dvvv failed for {}: {}",
            binary.display(),
            stderr.trim()
        )));
    }
    parse_cdhash_output(&stderr)
        .or_else(|| parse_cdhash_output(&stdout))
        .ok_or_else(|| {
            io::Error::other(format!(
                "codesign -dvvv produced no valid CDHash for {}",
                binary.display()
            ))
        })
}

#[cfg(target_os = "macos")]
fn parse_cdhash_output(text: &str) -> Option<String> {
    for line in text.lines() {
        let trimmed = line.trim();
        if let Some(value) = trimmed.strip_prefix("CDHash=") {
            let cdhash = value.trim();
            if is_valid_cdhash(cdhash) {
                return Some(cdhash.to_owned());
            }
        }
    }
    None
}

#[cfg(target_os = "macos")]
fn is_valid_cdhash(value: &str) -> bool {
    (40..=64).contains(&value.len())
        && value
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

#[cfg(target_os = "macos")]
fn verify_codesign_and_cdhash(binary: &Path, expected_cdhash: &str) -> io::Result<()> {
    if !binary.is_file() {
        return Err(io::Error::other(format!(
            "staged macOS Host binary missing: {}",
            binary.display()
        )));
    }
    let output = Command::new("/usr/bin/codesign")
        .args(["--verify", "--strict", "--"])
        .arg(binary)
        .output()?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(io::Error::other(format!(
            "codesign --verify --strict failed for {}: {}",
            binary.display(),
            stderr.trim()
        )));
    }
    let actual_cdhash = read_cdhash(binary)?;
    if actual_cdhash != expected_cdhash {
        return Err(io::Error::other(format!(
            "staged macOS Host CDHash mismatch for {}: expected {expected_cdhash}, got {actual_cdhash}",
            binary.display()
        )));
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn clone_host_directory(source_host_dir: &Path, staging_host_dir: &Path) -> io::Result<()> {
    let cow = Command::new("/bin/cp")
        .args(["-cR", "--"])
        .arg(source_host_dir)
        .arg(staging_host_dir)
        .output()?;
    if cow.status.success() {
        return Ok(());
    }

    let cow_stderr = String::from_utf8_lossy(&cow.stderr);
    if !is_non_apfs_clone_error(&cow_stderr) {
        return Err(io::Error::other(format!(
            "/bin/cp -cR failed cloning {} to {}: {}",
            source_host_dir.display(),
            staging_host_dir.display(),
            cow_stderr.trim()
        )));
    }

    let _ = remove_path_tree(staging_host_dir);
    let fallback = Command::new("/bin/cp")
        .args(["-pR", "--"])
        .arg(source_host_dir)
        .arg(staging_host_dir)
        .output()?;
    if !fallback.status.success() {
        let fallback_stderr = String::from_utf8_lossy(&fallback.stderr);
        return Err(io::Error::other(format!(
            "/bin/cp -pR fallback failed copying {} to {}: {}",
            source_host_dir.display(),
            staging_host_dir.display(),
            fallback_stderr.trim()
        )));
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn is_non_apfs_clone_error(stderr: &str) -> bool {
    let lower = stderr.to_ascii_lowercase();
    lower.contains("clonefile")
        || lower.contains("cross-device")
        || lower.contains("not supported")
        || lower.contains("unsupported")
        || lower.contains("not implemented")
        || lower.contains("invalid argument")
        || lower.contains("exdev")
        || lower.contains("enotsup")
}

#[cfg(target_os = "macos")]
fn prune_idle_siblings(macos_dir: &Path, active_entry_name: &str) {
    let Ok(entries) = fs::read_dir(macos_dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name_str) = name.to_str() else {
            continue;
        };
        if name_str == active_entry_name
            || !name_str.starts_with("host-")
            || !name_str.ends_with(".noindex")
        {
            continue;
        }
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if !file_type.is_dir() {
            continue;
        }
        let sibling = entry.path();
        if is_directory_idle_for_prune(&sibling) {
            let _ = remove_path_tree(&sibling);
        }
    }
}

#[cfg(target_os = "macos")]
fn is_directory_idle_for_prune(dir: &Path) -> bool {
    let Ok(output) = Command::new("/usr/sbin/lsof").arg("+D").arg(dir).output() else {
        return false;
    };
    output.status.code() == Some(1) && output.stdout.is_empty()
}

#[cfg(target_os = "macos")]
fn remove_path_tree(path: &Path) -> io::Result<()> {
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(err) => return Err(err),
    };
    if meta.file_type().is_dir() {
        fs::remove_dir_all(path)
    } else {
        fs::remove_file(path)
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;
    use std::fs::File;
    use std::os::unix::fs::MetadataExt;

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(label: &str) -> Self {
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos();
            let seq = STAGING_SEQ.fetch_add(1, Ordering::Relaxed);
            let dir = std::env::temp_dir().join(format!(
                "byok-tcc-clone-{label}-{}-{nanos}-{seq}",
                std::process::id()
            ));
            fs::create_dir_all(&dir).expect("create temp dir");
            Self(dir)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn stage_signed_host_fixture(root: &Path, identifier: &str, asset_contents: &str) -> PathBuf {
        let host_dir = root.join("Resources").join("host");
        fs::create_dir_all(&host_dir).expect("create Resources/host");
        let bin = host_dir.join("host");
        fs::copy("/bin/echo", &bin).expect("copy /bin/echo");
        fs::set_permissions(&bin, fs::Permissions::from_mode(0o755)).expect("chmod host");
        fs::write(host_dir.join("asset.txt"), asset_contents).expect("write sibling asset");

        let status = Command::new("/usr/bin/codesign")
            .args(["--force", "--sign", "-", "--identifier", identifier, "--"])
            .arg(&bin)
            .status()
            .expect("run codesign");
        assert!(status.success(), "ad-hoc codesign failed");
        bin
    }

    #[test]
    fn stages_verifies_reuses_reclones_and_prunes_idle_siblings() {
        let root = TempDir::new("lifecycle");
        let data_dir = root.path().join("data");
        let bin_v1 = stage_signed_host_fixture(&root.path().join("pkg-v1"), "io.byok.test.v1", "asset-v1");
        let cdhash_v1 = read_cdhash(&bin_v1).expect("read v1 cdhash");

        // None data_dir returns the packaged binary unchanged.
        assert_eq!(
            stage_macos_packaged_host(&bin_v1, None).expect("stage without data_dir"),
            bin_v1
        );

        let staged_v1 = stage_macos_packaged_host(&bin_v1, Some(&data_dir)).expect("stage v1");
        let expected_v1 = data_dir
            .join("daemon-host")
            .join("macos")
            .join(format!("host-{cdhash_v1}.noindex"))
            .join("host")
            .join("host");
        assert_eq!(staged_v1, expected_v1);
        assert_eq!(
            fs::read_to_string(staged_v1.parent().unwrap().join("asset.txt")).expect("read sibling asset"),
            "asset-v1"
        );
        let macos_mode = fs::metadata(data_dir.join("daemon-host").join("macos"))
            .expect("macos dir metadata")
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(macos_mode, 0o700);
        verify_codesign_and_cdhash(&staged_v1, &cdhash_v1).expect("verify staged v1");

        // Second call reuses the existing verified clone without recloning.
        let inode_before = fs::metadata(&staged_v1).expect("stat v1").ino();
        let staged_v1_again = stage_macos_packaged_host(&bin_v1, Some(&data_dir)).expect("reuse v1");
        assert_eq!(staged_v1_again, staged_v1);
        assert_eq!(fs::metadata(&staged_v1_again).expect("stat v1 again").ino(), inode_before);

        // Tampered existing clone is replaced cleanly with a fresh verified clone.
        fs::write(&staged_v1, b"tampered-bytes").expect("tamper clone");
        let restaged_v1 = stage_macos_packaged_host(&bin_v1, Some(&data_dir)).expect("re-stage tampered v1");
        assert_eq!(restaged_v1, staged_v1);
        verify_codesign_and_cdhash(&restaged_v1, &cdhash_v1).expect("verify re-staged v1");

        // Hold an open file in a second sibling to verify busy siblings are preserved while idle siblings are pruned.
        let bin_v2 = stage_signed_host_fixture(&root.path().join("pkg-v2"), "io.byok.test.v2", "asset-v2");
        let cdhash_v2 = read_cdhash(&bin_v2).expect("read v2 cdhash");
        assert_ne!(cdhash_v1, cdhash_v2);
        let staged_v2 = stage_macos_packaged_host(&bin_v2, Some(&data_dir)).expect("stage v2");
        assert!(staged_v2.is_file());
        assert!(
            !data_dir
                .join("daemon-host")
                .join("macos")
                .join(format!("host-{cdhash_v1}.noindex"))
                .exists(),
            "idle v1 clone should be pruned after v2 stages"
        );

        let bin_v3 = stage_signed_host_fixture(&root.path().join("pkg-v3"), "io.byok.test.v3", "asset-v3");
        let held_handle = File::open(&staged_v2).expect("hold open fd on v2 clone");
        let staged_v3 = stage_macos_packaged_host(&bin_v3, Some(&data_dir)).expect("stage v3");
        assert!(staged_v3.is_file());
        assert!(
            staged_v2.is_file(),
            "busy v2 clone with an open file descriptor must not be pruned"
        );
        drop(held_handle);

        // Once the open fd is released, a subsequent stage prunes the now-idle v2 sibling.
        let _ = stage_macos_packaged_host(&bin_v3, Some(&data_dir)).expect("reuse v3 and prune idle v2");
        assert!(
            !data_dir
                .join("daemon-host")
                .join("macos")
                .join(format!("host-{cdhash_v2}.noindex"))
                .exists(),
            "v2 clone should be pruned once no process holds open files"
        );
    }

    #[test]
    fn staged_host_matches_source_checks_cdhash_and_rejects_drift() {
        let root = TempDir::new("matches-source");
        let data_dir = root.path().join("data");
        let bin_v1 = stage_signed_host_fixture(&root.path().join("pkg-v1"), "io.byok.test.match.v1", "asset-v1");
        let bin_v2 = stage_signed_host_fixture(&root.path().join("pkg-v2"), "io.byok.test.match.v2", "asset-v2");
        let staged_v1 = stage_macos_packaged_host(&bin_v1, Some(&data_dir)).expect("stage v1");

        assert!(macos_staged_host_matches_source(&staged_v1, &bin_v1));
        assert!(!macos_staged_host_matches_source(&staged_v1, &bin_v2));
    }

    #[test]
    fn fails_closed_on_unsigned_or_corrupted_binary() {
        let root = TempDir::new("fail-closed");
        let data_dir = root.path().join("data");

        // Unsigned binary fails closed.
        let unsigned_dir = root.path().join("unsigned").join("host");
        fs::create_dir_all(&unsigned_dir).expect("create unsigned dir");
        let unsigned_bin = unsigned_dir.join("host");
        fs::copy("/bin/echo", &unsigned_bin).expect("copy echo");
        let remove_sig = Command::new("/usr/bin/codesign")
            .args(["--remove-signature", "--"])
            .arg(&unsigned_bin)
            .status()
            .expect("remove signature");
        assert!(remove_sig.success());
        assert!(stage_macos_packaged_host(&unsigned_bin, Some(&data_dir)).is_err());

        // Signed binary whose bytes are subsequently corrupted fails codesign --verify --strict and cleans staging dir.
        let corrupt_bin = stage_signed_host_fixture(&root.path().join("corrupt"), "io.byok.test.corrupt", "asset");
        let mut bytes = fs::read(&corrupt_bin).expect("read signed binary");
        let mid = bytes.len() / 2;
        bytes[mid] ^= 0xff;
        fs::write(&corrupt_bin, bytes).expect("write corrupted binary");
        assert!(stage_macos_packaged_host(&corrupt_bin, Some(&data_dir)).is_err());

        let macos_dir = data_dir.join("daemon-host").join("macos");
        if macos_dir.exists() {
            let leftover: Vec<_> = fs::read_dir(&macos_dir)
                .expect("read macos dir")
                .flatten()
                .collect();
            assert!(
                leftover.is_empty(),
                "failed staging must leave no target or .staging-* directories behind: {leftover:?}"
            );
        }
    }
}
