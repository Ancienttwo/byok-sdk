use std::io::Write;

use super::super::storage::pending_swap;
use super::super::tests::TestDir;
use super::*;

const OLD_VERSION: &str = "1.0.0";
const TARGET_VERSION: &str = "2.0.0";

fn fixture(dir: &Path) -> InstallLayout {
    release(dir, APP_ID, OLD_VERSION, "byok")
}

fn release(dir: &Path, id: &str, version: &str, launch_name: &str) -> InstallLayout {
    release_with_programs(dir, id, version, launch_name, |_, path| {
        if cfg!(target_os = "macos") {
            fs::copy("/usr/bin/true", path).unwrap();
        } else {
            fs::write(path, b"mock executable").unwrap();
        }
    })
}

fn release_with_programs(
    dir: &Path,
    id: &str,
    version: &str,
    launch_name: &str,
    write_program: impl Fn(bool, &Path),
) -> InstallLayout {
    let (name, program, host, app) = if cfg!(target_os = "macos") {
        (
            "BYOK.app",
            "Contents/MacOS/byok",
            "Contents/Resources/host/host",
            "Contents/Resources/nsh/app.json",
        )
    } else if cfg!(windows) {
        (
            "BYOK",
            "byok.exe",
            "resources/host/host.exe",
            "nsh/app.json",
        )
    } else {
        ("BYOK", "byok", "resources/host/host", "nsh/app.json")
    };
    let root = dir.join(name);
    let layout = InstallLayout {
        root: root.clone(),
        program: program.into(),
        host: host.into(),
    };
    for (main, path) in [(true, &layout.program), (false, &layout.host)] {
        let executable = root.join(path);
        fs::create_dir_all(executable.parent().unwrap()).unwrap();
        write_program(main, &executable);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(executable, fs::Permissions::from_mode(0o755)).unwrap();
        }
    }
    let manifest = root.join(app);
    fs::create_dir_all(manifest.parent().unwrap()).unwrap();
    fs::write(
        manifest,
        serde_json::json!({ "id": id, "version": version }).to_string(),
    )
    .unwrap();
    if cfg!(target_os = "macos") {
        if launch_name != "byok" {
            fs::copy(
                root.join(&layout.program),
                root.join("Contents/MacOS").join(launch_name),
            )
            .unwrap();
        }
        fs::write(
            root.join("Contents/Info.plist"),
            format!(
                r#"<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>{APP_ID}</string>
<key>CFBundleExecutable</key><string>{launch_name}</string>
<key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>"#
            ),
        )
        .unwrap();
        for target in [root.join(&layout.host), root.clone()] {
            let out = std::process::Command::new("/usr/bin/codesign")
                .args(["--force", "--sign", "-"])
                .arg(&target)
                .output()
                .unwrap();
            assert!(
                out.status.success(),
                "{}",
                String::from_utf8_lossy(&out.stderr)
            );
        }
    }
    layout
}

#[test]
fn archive_layout_requires_one_matching_top_directory_with_exact_program_and_host_paths() {
    let dir = TestDir::new();
    let layout = fixture(dir.path());
    let archive = dir.path().join("app.tar");
    let root_name = layout.root.file_name().unwrap();
    for defect in [
        None,
        Some("root"),
        Some("program"),
        Some("host"),
        Some("extra"),
    ] {
        let root = if defect == Some("root") {
            Path::new("Renamed")
        } else {
            Path::new(root_name)
        };
        let mut builder = tar::Builder::new(File::create(&archive).unwrap());
        let main = if defect == Some("program") {
            Path::new("different-binary")
        } else {
            &layout.program
        };
        builder
            .append_path_with_name(layout.root.join(&layout.program), root.join(main))
            .unwrap();
        if defect != Some("host") {
            builder
                .append_path_with_name(layout.root.join(&layout.host), root.join(&layout.host))
                .unwrap();
        }
        if defect == Some("extra") {
            builder
                .append_path_with_name(layout.root.join(&layout.program), "other/exe")
                .unwrap();
        }
        builder.finish().unwrap();
        assert_eq!(
            layout
                .verify_archive(&mut File::open(&archive).unwrap())
                .is_ok(),
            defect.is_none(),
            "{defect:?}"
        );
    }
}

#[cfg(unix)]
#[test]
fn staged_handle_prevents_new_checks_and_staging_until_discarded() {
    use super::super::{StagedUpdate, UpdateState, check_sync, stage_sync, storage::ArchiveCache};

    let dir = TestDir::new();
    let layout = fixture(dir.path());
    let updates = dir.path().join("updates");
    let install_lock = super::super::storage::lock_install(&updates, &layout.root).unwrap();
    let cache = ArchiveCache::new(&updates, &"0".repeat(64));
    let target_dir = TestDir::new();
    let target = release(target_dir.path(), APP_ID, TARGET_VERSION, "byok");
    let mut archive = verified_tar(&target, &cache.archive);
    let installation =
        Installation::directory(&layout.root, &layout.root.join(&layout.program)).unwrap();
    let root = layout.root.clone();
    let installer = layout
        .stage(
            installation,
            &mut archive,
            &updates,
            OLD_VERSION.to_owned(),
            TARGET_VERSION.into(),
        )
        .unwrap();
    let mut state = UpdateState::Staged(Box::new(StagedUpdate {
        installer,
        install_lock,
        cache,
        current: OLD_VERSION.to_owned(),
        updates: updates.clone(),
    }));
    assert_eq!(
        check_sync(&mut state, None, None).unwrap_err().code,
        "update_in_progress"
    );
    assert_eq!(
        stage_sync(&mut state).unwrap_err().code,
        "update_in_progress"
    );
    assert_eq!(
        super::super::storage::lock_install(&updates, &root)
            .unwrap_err()
            .code,
        "update_in_progress"
    );
    drop(state);
    assert!(super::super::storage::lock_install(&updates, &root).is_ok());
}

#[test]
fn interrupted_or_incomplete_swap_preserves_durable_journal_and_refuses_retry() {
    for failure in [
        "interrupted",
        "directory-rollback-failed",
        "entries-rollback-failed",
        "path-mismatch",
    ] {
        let dir = TestDir::new();
        let layout = fixture(dir.path());
        let updates = dir.path().join("updates");
        let _lock = super::super::storage::lock_install(&updates, &layout.root).unwrap();
        let old_digest = layout.install_digest(&layout.root, OLD_VERSION).unwrap();
        let old_program = layout.root.join(&layout.program).canonicalize().unwrap();
        let outside_backup = layout
            .root
            .with_file_name(backup_name(layout.root.file_name().unwrap()));
        let swap = InstallSwap {
            layout,
            old_digest,
            target_digest: "0".repeat(64),
            updates,
            current: OLD_VERSION.to_owned(),
            target: TARGET_VERSION.into(),
        };
        let journal = pending_swap(&swap.updates);
        let result = swap.finish(
            Ok(old_program.clone()),
            || {
                assert!(
                    journal.is_file(),
                    "journal persisted before touching the installation"
                );
                let root = &swap.layout.root;
                match failure {
                    "interrupted" => fs::rename(root, &outside_backup).unwrap(),
                    "directory-rollback-failed" => {
                        fs::rename(root, &outside_backup).unwrap();
                        fs::create_dir(root).unwrap();
                        fs::write(root.join("blocker"), b"directory is occupied").unwrap();
                        assert!(fs::rename(&outside_backup, root).is_err());
                    }
                    "entries-rollback-failed" => {
                        let host = root.join(&swap.layout.host);
                        fs::rename(
                            &host,
                            host.with_file_name(backup_name(host.file_name().unwrap())),
                        )
                        .unwrap();
                        fs::copy(&old_program, &host).unwrap();
                        fs::OpenOptions::new()
                            .append(true)
                            .open(host)
                            .unwrap()
                            .write_all(b"mixed update")
                            .unwrap();
                    }
                    "path-mismatch" => return Ok(root.join(&swap.layout.host)),
                    _ => unreachable!(),
                }
                Err(io::Error::other(failure))
            },
            |_| Ok(()),
        );
        assert!(
            matches!(result, SwapOutcome::InstallCorrupted(_)),
            "{result:?}"
        );
        let evidence: Value = serde_json::from_reader(File::open(journal).unwrap()).unwrap();
        assert_eq!(evidence["currentVersion"], OLD_VERSION);
        assert_eq!(evidence["targetVersion"], "2.0.0");
        assert!(evidence["error"].as_str().is_some());
        assert_eq!(
            super::super::storage::refuse_pending_swap(&swap.updates)
                .unwrap_err()
                .code,
            "update_install_corrupted"
        );
    }
}

#[cfg(unix)]
#[test]
fn only_a_verified_swap_or_verified_rollback_clears_the_journal() {
    let dir = TestDir::new();
    let swap = swap_fixture(&dir);
    let _lock = super::super::storage::lock_install(&swap.updates, &swap.layout.root).unwrap();
    let program = swap
        .layout
        .root
        .join(&swap.layout.program)
        .canonicalize()
        .unwrap();
    let journal = pending_swap(&swap.updates);
    assert_eq!(
        swap.finish(
            Ok(program.clone()),
            || Err(io::Error::other("no takeover")),
            sync_directory
        ),
        SwapOutcome::RolledBackVerified("no takeover".into())
    );
    assert!(!journal.exists());
    let staged = stage_target(&swap, dir.path());
    assert_eq!(
        swap.finish(
            Ok(program.clone()),
            || staged.finish().map_err(io::Error::other),
            sync_directory
        ),
        SwapOutcome::Swapped {
            executable: program
        }
    );
    assert!(!journal.exists());
}

fn backup_name(name: &std::ffi::OsStr) -> std::ffi::OsString {
    let mut backup = std::ffi::OsString::from(format!(
        "{}{}-",
        super::super::storage::OLD,
        std::process::id()
    ));
    backup.push(name);
    backup
}

#[cfg(unix)]
fn swap_fixture(dir: &TestDir) -> InstallSwap {
    let root = dir.path().canonicalize().unwrap();
    let layout = fixture(&root);
    let target = release(&root.join("target"), APP_ID, TARGET_VERSION, "byok");
    let old_digest = layout.install_digest(&layout.root, OLD_VERSION).unwrap();
    let target_digest = target.install_digest(&target.root, TARGET_VERSION).unwrap();
    InstallSwap {
        layout,
        old_digest,
        target_digest,
        updates: root.join("updates"),
        current: OLD_VERSION.into(),
        target: TARGET_VERSION.into(),
    }
}

#[cfg(unix)]
fn stage_target(swap: &InstallSwap, dir: &Path) -> Staged {
    let archive = dir.join("target.tar");
    let target = dir
        .join("target")
        .join(swap.layout.root.file_name().unwrap());
    let mut tar = tar::Builder::new(File::create(&archive).unwrap());
    tar.append_dir_all(target.file_name().unwrap(), &target)
        .unwrap();
    drop(tar.into_inner().unwrap());
    Installation::directory(
        &swap.layout.root,
        &swap.layout.root.join(&swap.layout.program),
    )
    .unwrap()
    .stage(&archive)
    .unwrap()
}

#[cfg(unix)]
fn verified_tar(layout: &InstallLayout, path: &Path) -> VerifiedArchive {
    let mut tar = tar::Builder::new(File::create(path).unwrap());
    tar.append_dir_all(layout.root.file_name().unwrap(), &layout.root)
        .unwrap();
    drop(tar.into_inner().unwrap());
    let bytes = fs::read(path).unwrap();
    VerifiedArchive::copy_from(
        File::open(path).unwrap(),
        path.parent().unwrap(),
        &nsh_updater::sha256(&bytes),
        bytes.len() as u64,
    )
    .unwrap()
}

#[cfg(unix)]
#[test]
fn stage_reads_the_verified_descriptor_after_cache_replacement() {
    let dir = TestDir::new();
    let layout = fixture(dir.path());
    let target = release(&dir.path().join("target"), APP_ID, TARGET_VERSION, "byok");
    let path = dir.path().join("download");
    let mut archive = verified_tar(&target, &path);
    fs::rename(&path, dir.path().join("renamed-cache")).unwrap();
    std::os::unix::fs::symlink(layout.root.join(&layout.program), &path).unwrap();
    fs::write(dir.path().join("renamed-cache"), b"edited cache").unwrap();
    let installation =
        Installation::directory(&layout.root, &layout.root.join(&layout.program)).unwrap();
    layout
        .stage(
            installation,
            &mut archive,
            dir.path(),
            OLD_VERSION.into(),
            TARGET_VERSION.into(),
        )
        .unwrap();
}

#[cfg(unix)]
#[test]
fn stage_preserves_an_existing_sequenced_directory_for_this_process() {
    let dir = TestDir::new();
    let layout = fixture(dir.path());
    let updates = dir.path().join("updates");
    let _lock = super::super::storage::lock_install(&updates, &layout.root).unwrap();
    let target = release(&dir.path().join("target"), APP_ID, TARGET_VERSION, "byok");
    let mut archive = verified_tar(&target, &dir.path().join("download"));
    let mut name = std::ffi::OsString::from(format!(
        "{}{}.1-",
        super::super::storage::STAGED,
        std::process::id()
    ));
    name.push(layout.root.file_name().unwrap());
    let scratch = layout.root.with_file_name(name);
    fs::create_dir(&scratch).unwrap();
    let marker = scratch.join("existing");
    fs::write(&marker, b"previous stage").unwrap();
    let installation =
        Installation::directory(&layout.root, &layout.root.join(&layout.program)).unwrap();
    let err = layout
        .stage(
            installation,
            &mut archive,
            &updates,
            OLD_VERSION.into(),
            TARGET_VERSION.into(),
        )
        .err()
        .expect("an existing stage must block staging");
    assert_eq!(err.kind(), io::ErrorKind::AlreadyExists);
    assert_eq!(fs::read(marker).unwrap(), b"previous stage");
}

#[cfg(unix)]
#[test]
fn stage_refuses_a_valid_archive_for_the_wrong_release_or_effective_launcher() {
    let mut cases = vec![
        (APP_ID, OLD_VERSION, "byok", "id or version"),
        ("other.app", TARGET_VERSION, "byok", "id or version"),
    ];
    if cfg!(target_os = "macos") {
        cases.push((APP_ID, TARGET_VERSION, "alternate", "launch executable"));
    }
    for (id, version, launch_name, expected) in cases {
        let dir = TestDir::new();
        let layout = fixture(dir.path());
        let target = release(&dir.path().join("target"), id, version, launch_name);
        let mut archive = verified_tar(&target, &dir.path().join("download"));
        let installation =
            Installation::directory(&layout.root, &layout.root.join(&layout.program)).unwrap();
        let failure = layout
            .stage(
                installation,
                &mut archive,
                dir.path(),
                OLD_VERSION.into(),
                TARGET_VERSION.into(),
            )
            .err()
            .unwrap();
        assert!(failure.to_string().contains(expected), "{failure}");
        assert!(!pending_swap(dir.path()).exists());
    }
}

#[cfg(unix)]
#[test]
fn both_swap_and_rollback_keep_the_journal_when_install_durability_fails() {
    for swapped in [false, true] {
        let dir = TestDir::new();
        let swap = swap_fixture(&dir);
        let _lock = super::super::storage::lock_install(&swap.updates, &swap.layout.root).unwrap();
        let program = swap
            .layout
            .root
            .join(&swap.layout.program)
            .canonicalize()
            .unwrap();
        let journal = pending_swap(&swap.updates);
        let staged = swapped.then(|| stage_target(&swap, dir.path()));
        let swap_attempted = std::cell::Cell::new(false);
        let result = swap.finish(
            Ok(program),
            || {
                swap_attempted.set(true);
                match staged {
                    Some(staged) => staged.finish().map_err(io::Error::other),
                    None => Err(io::Error::other("injected verified rollback")),
                }
            },
            |path| {
                if swap_attempted.get() && path == swap.layout.root.parent().unwrap() {
                    assert!(journal.is_file());
                    return Err(io::Error::other("installation filesystem sync failed"));
                }
                sync_directory(path)
            },
        );
        assert!(
            matches!(result, SwapOutcome::InstallCorrupted(error) if error.contains("installation filesystem sync failed"))
        );
        assert!(journal.is_file());
    }
}

#[cfg(unix)]
#[test]
fn a_failed_journal_removal_sync_does_not_confirm_the_swap() {
    use std::cell::Cell;

    let dir = TestDir::new();
    let swap = swap_fixture(&dir);
    let _lock = super::super::storage::lock_install(&swap.updates, &swap.layout.root).unwrap();
    let program = swap
        .layout
        .root
        .join(&swap.layout.program)
        .canonicalize()
        .unwrap();
    let journal = pending_swap(&swap.updates);
    let failed = Cell::new(false);
    let staged = stage_target(&swap, dir.path());
    let result = swap.finish(
        Ok(program),
        || staged.finish().map_err(io::Error::other),
        |path| {
            if path == swap.updates && !journal.exists() && !failed.replace(true) {
                return Err(io::Error::other("journal removal sync failed"));
            }
            sync_directory(path)
        },
    );
    assert!(
        matches!(result, SwapOutcome::InstallCorrupted(error) if error.contains("journal removal sync failed"))
    );
    assert!(journal.is_file());
}

#[cfg(unix)]
#[test]
fn failed_journal_publication_removes_only_its_own_preparation_file() {
    use std::cell::Cell;

    let dir = TestDir::new();
    let swap = swap_fixture(&dir);
    let _lock = super::super::storage::lock_install(&swap.updates, &swap.layout.root).unwrap();
    let journal = pending_swap(&swap.updates);
    let program = swap
        .layout
        .root
        .join(&swap.layout.program)
        .canonicalize()
        .unwrap();
    let failed = Cell::new(false);
    let out = swap.finish(
        Ok(program.clone()),
        || panic!("preparation failed before swap"),
        |path| {
            if path == swap.updates && !failed.replace(true) {
                assert!(journal.is_file());
                return Err(io::Error::other("injected journal sync failure"));
            }
            sync_directory(path)
        },
    );
    assert_eq!(
        out,
        SwapOutcome::RolledBackVerified("injected journal sync failure".into())
    );
    assert!(!journal.exists());
    fs::write(&journal, b"existing unresolved repair").unwrap();
    let out = swap.finish(
        Ok(program),
        || panic!("existing journal blocks swap"),
        sync_directory,
    );
    assert!(matches!(out, SwapOutcome::InstallCorrupted(_)));
    assert_eq!(fs::read(&journal).unwrap(), b"existing unresolved repair");
}

#[cfg(unix)]
#[test]
fn first_swap_syncs_new_ancestors_before_publication_and_refuses_a_sync_failure() {
    use std::cell::{Cell, RefCell};

    let dir = TestDir::new();
    let mut swap = swap_fixture(&dir);
    let parent = swap.updates.parent().unwrap().to_owned();
    let new_ancestor = parent.join("new-state");
    let data_dir = new_ancestor.join("data");
    swap.updates = data_dir.join("updates");
    assert!(!new_ancestor.exists());
    let _lock = super::super::storage::lock_install(&swap.updates, &swap.layout.root).unwrap();
    let program = swap.layout.root.join(&swap.layout.program);
    let journal = pending_swap(&swap.updates);

    for fail in [true, false] {
        let synced = RefCell::new(Vec::new());
        let attempted_swap = Cell::new(false);
        let sync = |path: &Path| {
            if !journal.exists() {
                synced.borrow_mut().push(path.to_owned());
                if fail && path == new_ancestor {
                    return Err(io::Error::other("injected updates ancestor sync failure"));
                }
            }
            sync_directory(path)
        };
        let outcome = swap.finish(
            Ok(program.clone()),
            || {
                attempted_swap.set(true);
                assert!(journal.exists());
                assert!(
                    synced.borrow().starts_with(&[data_dir.clone(), new_ancestor.clone(), parent.clone()]),
                    "journal parents must be synced before swapping"
                );
                Err(io::Error::other("verified rollback"))
            },
            sync,
        );
        assert!(!journal.exists());
        assert_eq!(attempted_swap.get(), !fail);
        let reason = if fail {
            assert_eq!(*synced.borrow(), [data_dir.clone(), new_ancestor.clone()]);
            "injected updates ancestor sync failure"
        } else {
            "verified rollback"
        };
        assert_eq!(outcome, SwapOutcome::RolledBackVerified(reason.into()));
    }
}

#[cfg(unix)]
#[test]
fn journal_sync_failure_before_publication_leaves_startup_unblocked() {
    let dir = TestDir::new();
    let swap = swap_fixture(&dir);
    let _lock = super::super::storage::lock_install(&swap.updates, &swap.layout.root).unwrap();
    let path = pending_swap(&swap.updates);
    let mut owned = false;
    let err = journal::write_journal(
        &path,
        &swap.journal(),
        &mut owned,
        |_| {
            assert!(!path.exists(), "startup must not see an unsynced journal");
            super::super::check_host_start(swap.updates.parent(), OLD_VERSION).unwrap();
            Err(io::Error::other("injected file sync failure"))
        },
        &|_| panic!("must not sync directory after file sync failure"),
    )
    .unwrap_err();
    assert_eq!(err.to_string(), "injected file sync failure");
    assert!(!owned);
    assert!(!path.exists());
    assert!(fs::read_dir(&swap.updates).unwrap().all(|entry| {
        !entry
            .unwrap()
            .file_name()
            .as_encoded_bytes()
            .ends_with(b".tmp")
    }));
    super::super::check_host_start(swap.updates.parent(), OLD_VERSION).unwrap();
}

#[cfg(unix)]
#[test]
fn journal_publication_syncs_data_before_linking_and_keeps_existing_evidence() {
    use std::cell::Cell;

    let dir = TestDir::new();
    let swap = swap_fixture(&dir);
    let _lock = super::super::storage::lock_install(&swap.updates, &swap.layout.root).unwrap();
    let path = pending_swap(&swap.updates);
    let mut owned = false;
    let synced = Cell::new(false);
    let evidence = swap.journal();
    journal::write_journal(
        &path,
        &evidence,
        &mut owned,
        |file| {
            assert!(!path.exists());
            file.sync_all()?;
            synced.set(true);
            Ok(())
        },
        &|parent| {
            assert!(synced.get());
            assert_eq!(parent, swap.updates);
            assert_eq!(fs::read(&path)?, serde_json::to_vec(&evidence).unwrap());
            sync_directory(parent)
        },
    )
    .unwrap();
    assert!(owned);
    let original = fs::read(&path).unwrap();
    let mut contender_owned = false;
    let mut contender = swap;
    contender.target = "3.0.0".into();
    let error = journal::write_journal(
        &path,
        &contender.journal(),
        &mut contender_owned,
        File::sync_all,
        &|_| panic!("must not sync directory after failed publication"),
    )
    .unwrap_err();
    assert_eq!(error.kind(), io::ErrorKind::AlreadyExists);
    assert!(!contender_owned);
    assert_eq!(fs::read(path).unwrap(), original);
    assert_eq!(fs::read_dir(&contender.updates).unwrap().count(), 2);
}

#[cfg(unix)]
#[test]
fn repair_accepts_a_complete_journal_linked_before_interruption() {
    use super::super::storage::{journal_temp_name, lock_install};

    let dir = TestDir::new();
    let swap = swap_fixture(&dir);
    let lock = lock_install(&swap.updates, &swap.layout.root).unwrap();
    let temp = swap.updates.join(journal_temp_name(i32::MAX as u32, 0));
    let mut file = File::create(&temp).unwrap();
    file.write_all(&serde_json::to_vec(&swap.journal()).unwrap())
        .unwrap();
    file.sync_all().unwrap();
    let path = pending_swap(&swap.updates);
    fs::hard_link(&temp, &path).unwrap();
    drop(lock);
    assert_eq!(
        lock_install(&swap.updates, &swap.layout.root)
            .unwrap_err()
            .code,
        "update_install_corrupted"
    );
    assert!(temp.is_file());
    let program = swap.layout.root.join(&swap.layout.program);
    super::super::repair_pending_swap(&swap.updates, &program, OLD_VERSION).unwrap();
    assert!(!path.exists());
    let _lock = lock_install(&swap.updates, &swap.layout.root).unwrap();
    assert!(!temp.exists());
}

#[cfg(unix)]
#[test]
fn active_swap_returns_busy_from_startup_status_and_restart() {
    use super::super::{ActiveSwap, UPDATE, begin, check_host_execution, check_host_start};
    use std::future::Future;
    use std::task::{Context, Poll, Waker};

    let dir = TestDir::new();
    let swap = swap_fixture(&dir);
    let _install = super::super::storage::lock_install(&swap.updates, &swap.layout.root).unwrap();
    let _operation = begin(&UPDATE).unwrap();
    let active = ActiveSwap::begin(swap.updates.clone());
    let data_dir = swap.updates.parent();
    let program = swap.layout.root.join(&swap.layout.program);
    let result = swap.finish(
        Ok(program),
        || {
            assert!(pending_swap(&swap.updates).is_file());
            fs::write(swap.layout.root.join("mixed-entry"), b"partial update")?;
            let mut cx = Context::from_waker(Waker::noop());
            let startup = check_host_start(data_dir, OLD_VERSION);
            let status = crate::bridge::dispatch_call("shell.state".into(), None, data_dir);
            let restart = crate::supervisor::restart_supervisor(data_dir);
            assert_eq!(startup.unwrap_err().code(), Some("update_in_progress"));
            let Poll::Ready(Err(status)) = std::pin::pin!(status).poll(&mut cx) else {
                panic!("status must return before dispatching to the Host");
            };
            assert_eq!(status.code(), Some("update_in_progress"));
            let Poll::Ready(Err(restart)) = std::pin::pin!(restart).poll(&mut cx) else {
                panic!("restart must return before touching the Host");
            };
            assert_eq!(restart.code(), Some("update_in_progress"));
            Err(io::Error::other("injected swap failure"))
        },
        sync_directory,
    );
    assert!(matches!(result, SwapOutcome::InstallCorrupted(_)));
    drop(active);
    // An updater operation alone does not own an abandoned journal.
    assert_eq!(
        check_host_execution(data_dir).unwrap_err().code(),
        Some("update_install_corrupted")
    );
}

#[cfg(unix)]
#[test]
fn a_relaunch_refuses_a_mixed_install_and_admits_a_verified_repair() {
    let dir = TestDir::new();
    let swap = swap_fixture(&dir);
    let lock = super::super::storage::lock_install(&swap.updates, &swap.layout.root).unwrap();
    let program = swap
        .layout
        .root
        .join(&swap.layout.program)
        .canonicalize()
        .unwrap();
    let extra = swap.layout.root.join("mixed-entry");
    let out = swap.finish(
        Ok(program.clone()),
        || {
            fs::write(&extra, b"partial update").unwrap();
            Err(io::Error::other("injected interruption"))
        },
        sync_directory,
    );
    assert!(matches!(out, SwapOutcome::InstallCorrupted(_)));
    drop(lock);
    assert_eq!(
        super::super::check_host_execution(swap.updates.parent())
            .unwrap_err()
            .code(),
        Some("update_install_corrupted")
    );
    let refused =
        super::super::repair_pending_swap(&swap.updates, &program, OLD_VERSION).unwrap_err();
    assert_eq!(refused.code, "update_install_corrupted");
    assert!(pending_swap(&swap.updates).exists());
    fs::remove_file(extra).unwrap();
    super::super::repair_pending_swap(&swap.updates, &program, OLD_VERSION).unwrap();
    assert!(!pending_swap(&swap.updates).exists());
    super::super::check_host_execution(swap.updates.parent()).unwrap();
}

#[cfg(unix)]
const D5_PHASE: &str = "BYOK_D5_FIXTURE_PHASE";

#[cfg(unix)]
fn d5_archive(work: &Path, runner: &Path, version: &str) -> (InstallLayout, PathBuf) {
    let layout = release_with_programs(&work.join(version), APP_ID, version, "byok", |main, path| {
        if main {
            fs::copy(runner, path).unwrap();
        } else if cfg!(target_os = "macos") {
            let src = work.join(format!("d5-host-{version}.c"));
            fs::write(
                &src,
                format!(
                    r#"#include <stdlib.h>
#include <unistd.h>
int main(int argc, char **argv) {{
    const char *driver = getenv("BYOK_D5_DRIVER");
    if (!driver) return 127;
    char **next = calloc((size_t)argc + 3, sizeof(char *));
    if (!next) return 127;
    next[0] = "node";
    next[1] = (char *)driver;
    next[2] = "{version}";
    for (int i = 1; i < argc; i++) next[i + 2] = argv[i];
    execvp("node", next);
    return 127;
}}
"#
                ),
            )
            .unwrap();
            let out = std::process::Command::new("/usr/bin/cc")
                .args(["-O0", "-o"])
                .arg(path)
                .arg(&src)
                .output()
                .unwrap();
            assert!(
                out.status.success(),
                "cc failed building macOS D5 Host stub: {}",
                String::from_utf8_lossy(&out.stderr)
            );
        } else {
            fs::write(path, format!("#!/bin/sh\nexec node \"$BYOK_D5_DRIVER\" {version} \"$@\"\n"))
                .unwrap();
        }
    });
    let archive = work.join(format!("{version}.tar.gz"));
    let gzip = flate2::write::GzEncoder::new(File::create(&archive).unwrap(), flate2::Compression::fast());
    let mut tar = tar::Builder::new(gzip);
    tar.append_dir_all(layout.root.file_name().unwrap(), &layout.root).unwrap();
    tar.into_inner().unwrap().finish().unwrap();
    (layout, archive)
}

#[cfg(unix)]
fn d5_child(work: &Path, phase: &str) {
    use super::super::{StagedUpdate, UpdateState, handover_sync, storage::ArchiveCache};
    use byok_shell::SupervisedHostState;
    use byok_shell::update::HandoverOutcome;
    use std::time::{Duration, Instant};

    let program = program_path().unwrap().canonicalize().unwrap();
    let root = install_root(&program).unwrap();
    if phase == "appimage" {
        assert!(!eligible_install_root(root, &program));
        return;
    }
    let app_json = if cfg!(target_os = "macos") {
        "Contents/Resources/nsh/app.json"
    } else {
        "nsh/app.json"
    };
    let app: Value = serde_json::from_reader(File::open(root.join(app_json)).unwrap()).unwrap();
    let version = app["version"].as_str().unwrap();
    let expected_version = if phase == "new" { TARGET_VERSION } else { OLD_VERSION };
    assert_eq!(version, expected_version);
    let data_dir = work.join("nsh-data");
    crate::supervisor::ensure_started(version, Some(&data_dir)).unwrap();
    let shell = crate::supervisor::active_shell().unwrap();
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        let state = shell.supervisor.last_state();
        let ready = if phase == "restore" {
            matches!(state, Some(SupervisedHostState::Stopped { .. }))
        } else {
            matches!(state, Some(SupervisedHostState::Running { .. }))
        };
        if ready {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "{phase} Host did not reach its fixture state: {state:?}"
        );
        std::thread::sleep(Duration::from_millis(10));
    }
    match phase {
        "old" => {
            assert!(eligible_install_root(root, &program));
            let updates = data_dir.join("updates");
            let install_lock = super::super::storage::lock_install(&updates, root).unwrap();
            assert!(supports_durable_swap(root, &program, &updates, &install_lock));
            let archive = work.join(format!("{TARGET_VERSION}.tar.gz"));
            let hash = std::env::var("BYOK_D5_ARCHIVE_HASH").unwrap();
            let size = std::env::var("BYOK_D5_ARCHIVE_SIZE").unwrap().parse().unwrap();
            let mut archive = VerifiedArchive::copy_from(
                File::open(&archive).unwrap(), &updates, &hash, size,
            ).unwrap();
            let cache = ArchiveCache::new(&updates, &hash);
            let installer = InstallLayout::new(root, &program).unwrap().stage(
                Installation::directory(root, &program).unwrap(),
                &mut archive,
                &updates,
                version.into(),
                TARGET_VERSION.into(),
            ).unwrap();
            let mut state = UpdateState::Staged(Box::new(StagedUpdate {
                installer, install_lock, cache, current: version.into(), updates: updates.clone(),
            }));
            assert_eq!(handover_sync(&mut state, &shell).unwrap(), HandoverOutcome::Swapped { executable: program });
            assert!(shell.maintenance.is_handed_over());
            assert!(!pending_swap(&updates).exists());
        }
        "new" => shell.supervisor.stop().unwrap(),
        "restore" => {
            let (result, relaunched) = crate::bridge::execute_restore_sync(
                &shell.router, &shell.app_version, "2026-11-25T00-00-00.000Z",
            );
            let restored = result.unwrap();
            assert!(relaunched && shell.maintenance.is_handed_over());
            assert_eq!(fs::read(Path::new(&restored.aside_path).join("settings.json")).unwrap(), b"new settings");
        }
        _ => panic!("unexpected fixture phase {phase}"),
    }
}

#[cfg(unix)]
#[test]
fn hosted_ci_update_swaps_and_reinstalled_old_build_restores_its_snapshot() {
    use std::ffi::OsStr;
    use std::process::Command;

    if std::env::var_os("GITHUB_ACTIONS").as_deref() != Some(OsStr::new("true"))
        || std::env::var_os("RUNNER_ENVIRONMENT").as_deref() != Some(OsStr::new("github-hosted"))
    {
        return;
    }
    if let Ok(phase) = std::env::var(D5_PHASE) {
        return d5_child(Path::new(&std::env::var_os("BYOK_D5_WORK").unwrap()), &phase);
    }
    let host = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../dist/host/host.cjs");
    let host = host.canonicalize().unwrap_or_else(|err| {
        panic!("CI must build the real S1 Host bundle at {}: {err}", host.display());
    });
    assert!(host.is_file(), "Expected a Host bundle at {}", host.display());
    let dir = TestDir::new();
    let work = dir.path().canonicalize().unwrap();
    let home = work.join("home");
    let xdg_data = home.join(".local/share");
    let store = home.join(".byok").join(byok_shell::PRODUCT_ID);
    let host_root = if cfg!(target_os = "macos") {
        home.join("Library/Application Support")
            .join(byok_shell::PRODUCT_NAME)
    } else {
        xdg_data.join(byok_shell::PRODUCT_ID)
    };
    let host_store = host_root.join("host");
    fs::create_dir_all(&store).unwrap();
    fs::create_dir_all(&host_store).unwrap();
    let device = store.join("device.json");
    let settings = host_store.join("settings.json");
    fs::write(&device, b"old device").unwrap();
    fs::write(&settings, b"old settings").unwrap();

    let driver = work.join("fixture-host.cjs");
    fs::write(&driver, r#"
const { spawnSync } = require('node:child_process');
const { appendFileSync } = require('node:fs');
const { createInterface } = require('node:readline');
const { BYOK_D5_S1, BYOK_D5_HELLOS, BYOK_D5_FIXTURE_PHASE } = process.env;
const [version, ...args] = process.argv.slice(2);
if (args.length) {
  if (!['byok-desktop-snapshot', 'byok-desktop-snapshot-status', 'byok-desktop-restore'].includes(args[0])) {
    throw new Error(`Unexpected fixture Host command ${args[0]}`);
  }
  const result = spawnSync(process.execPath, [BYOK_D5_S1, ...args], { stdio: 'inherit' });
  if (result.error) throw result.error;
  process.exit(result.status ?? 1);
}
const write = (value, done) => process.stdout.write(JSON.stringify(value) + '\n', done);
createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  if (method === 'hello') {
    appendFileSync(BYOK_D5_HELLOS, version + '\n');
    write({ id, result: { bridgeVersion: params.bridgeVersion } });
    const state = BYOK_D5_FIXTURE_PHASE === 'restore'
      ? { state: 'stopped', reason: 'stopped', storeRefused: false }
      : { state: 'running', activeWork: 0 };
    write({ event: 'state', state: { pid: process.pid, ...state } });
  } else if (method === 'shutdown') {
    write({ id, result: null }, () => process.exit(0));
  }
});
"#).unwrap();
    let current = std::env::current_exe().unwrap();
    let (old, old_archive) = d5_archive(&work, &current, OLD_VERSION);
    let (_, target_archive) = d5_archive(&work, &current, TARGET_VERSION);
    let (archive_hash, archive_size) = {
        let bytes = fs::read(target_archive).unwrap();
        (nsh_updater::sha256(&bytes), bytes.len().to_string())
    };
    let install = work.join("install");
    fs::create_dir(&install).unwrap();
    let root = install.join(old.root.file_name().unwrap());
    let program = root.join(old.program);
    let unpack_old = || tar::Archive::new(GzDecoder::new(File::open(&old_archive).unwrap())).unpack(&install).unwrap();
    let hellos = work.join("hellos");
    let run = |phase: &str| {
        let mut child = Command::new(&program);
        child.args(["--exact", "updater::install::tests::hosted_ci_update_swaps_and_reinstalled_old_build_restores_its_snapshot", "--nocapture"])
            .env(D5_PHASE, phase)
            .env("HOME", &home)
            .env("XDG_DATA_HOME", &xdg_data)
            .env("BYOK_D5_WORK", &work)
            .env("BYOK_D5_S1", &host)
            .env("BYOK_D5_DRIVER", &driver)
            .env("BYOK_D5_HELLOS", &hellos)
            .env("BYOK_D5_ARCHIVE_HASH", &archive_hash)
            .env("BYOK_D5_ARCHIVE_SIZE", &archive_size)
            .env_remove("APPIMAGE")
            .env_remove("APPDIR");
        if phase == "appimage" {
            child.env("APPIMAGE", work.join("fixture.AppImage"));
        }
        let output = child.output().unwrap();
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert!(output.status.success() && stdout.contains("1 passed"), "{phase}: {stdout}\n{}", String::from_utf8_lossy(&output.stderr));
    };

    unpack_old();
    if cfg!(target_os = "linux") {
        let deb = Path::new("/usr/lib").join(APP_ID);
        assert!(!eligible_install_root(&deb, &deb.join("byok")));
        run("appimage");
    }
    run("old");
    let snapshot = host_store.join("snapshots").join(OLD_VERSION);
    assert!(snapshot.join("complete.json").is_file());
    assert_eq!(fs::read(snapshot.join("store/device.json")).unwrap(), b"old device");
    assert_eq!(fs::read(snapshot.join("host/settings.json")).unwrap(), b"old settings");
    run("new");
    fs::write(&device, b"new device").unwrap();
    fs::write(&settings, b"new settings").unwrap();
    fs::rename(&root, work.join("displaced-new")).unwrap();
    unpack_old();
    run("restore");
    assert_eq!(fs::read_to_string(hellos).unwrap(), format!("{OLD_VERSION}\n{TARGET_VERSION}\n{OLD_VERSION}\n"));
    assert_eq!(fs::read(device).unwrap(), b"old device");
    assert_eq!(fs::read(settings).unwrap(), b"old settings");
}

#[cfg(windows)]
#[test]
fn windows_uses_manual_installation_and_preserves_inno_uninstaller() {
    let dir = TestDir::new();
    let layout = fixture(dir.path());
    for file in ["unins000.exe", "unins000.dat"] {
        fs::write(layout.root.join(file), b"installer state").unwrap();
    }
    assert!(!eligible_install_root(
        &layout.root,
        &layout.root.join(&layout.program)
    ));
    for file in ["unins000.exe", "unins000.dat"] {
        assert_eq!(
            fs::read(layout.root.join(file)).unwrap(),
            b"installer state"
        );
    }
}
