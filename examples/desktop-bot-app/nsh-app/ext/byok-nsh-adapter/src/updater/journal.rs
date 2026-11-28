//! Durable evidence for the NSH directory swap and for a subsequent manual repair.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use byok_shell::update::SwapOutcome;
use serde::{Deserialize, Serialize};

use super::super::storage::{
    OLD, journal_temp_name, open_swap_journal, pending_swap, refuse_pending_swap,
};
use super::InstallLayout;

pub(super) struct InstallSwap {
    pub layout: InstallLayout,
    pub old_digest: String,
    pub target_digest: String,
    pub updates: PathBuf,
    pub current: String,
    pub target: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct PendingSwap {
    root: PathBuf,
    backups: Vec<PathBuf>,
    program: PathBuf,
    host: PathBuf,
    current_version: String,
    target_version: String,
    old_digest: String,
    target_digest: String,
    error: Option<String>,
}

impl InstallSwap {
    fn verify_old(&self) -> io::Result<()> {
        verify_digest(
            &self.layout,
            &self.layout.root,
            &self.current,
            &self.old_digest,
        )
    }

    pub fn verify_target(&self, root: &Path) -> io::Result<()> {
        verify_digest(&self.layout, root, &self.target, &self.target_digest)
    }

    pub fn finish(
        &self,
        expected: io::Result<PathBuf>,
        finish: impl FnOnce() -> io::Result<PathBuf>,
        sync_dir: impl Fn(&Path) -> io::Result<()>,
    ) -> SwapOutcome {
        let path = pending_swap(&self.updates);
        if let Err(err) = refuse_pending_swap(&self.updates) {
            return SwapOutcome::InstallCorrupted(err.message);
        }
        let journal = self.journal();
        let mut owns_journal = false;
        let prepared = (|| {
            let expected = expected?;
            if expected != self.layout.root.join(&self.layout.program).canonicalize()? {
                return Err(io::Error::other("Restart program changed since staging"));
            }
            verify_backups_absent(&journal.backups)?;
            sync_journal_parents(&self.updates, &sync_dir)?;
            write_journal(
                &path,
                &journal,
                &mut owns_journal,
                File::sync_all,
                &sync_dir,
            )?;
            Ok(expected)
        })();
        let expected = match prepared {
            Ok(expected) => expected,
            Err(err) => {
                let clean = self.verify_old().and_then(|()| {
                    if owns_journal {
                        clear_journal(&path, &sync_dir, &mut owns_journal)
                    } else {
                        refuse_pending_swap(&self.updates)
                            .map_err(|err| io::Error::other(err.message))
                    }
                });
                return match clean {
                    Ok(()) => SwapOutcome::RolledBackVerified(err.to_string()),
                    Err(verify) => preserve_failure(
                        path,
                        journal,
                        format!("{err}; preparation cleanup failed: {verify}"),
                        owns_journal,
                        &sync_dir,
                    ),
                };
            }
        };

        let result = match finish() {
            Ok(executable) => executable.canonicalize().and_then(|actual| {
                if actual != expected {
                    return Err(io::Error::other(
                        "Installed executable differs from the restart program",
                    ));
                }
                self.verify_target(&self.layout.root)?;
                sync_install(&self.layout, &sync_dir)?;
                clear_journal(&path, &sync_dir, &mut owns_journal)?;
                Ok(SwapOutcome::Swapped { executable: actual })
            }),
            Err(err) => self
                .verify_old()
                .and_then(|()| {
                    verify_backups_absent(&journal.backups)?;
                    sync_install(&self.layout, &sync_dir)?;
                    clear_journal(&path, &sync_dir, &mut owns_journal)?;
                    Ok(SwapOutcome::RolledBackVerified(err.to_string()))
                })
                .map_err(|verify| {
                    io::Error::other(format!(
                        "{err}; old installation verification failed: {verify}"
                    ))
                }),
        };
        match result {
            Ok(outcome) => outcome,
            Err(err) => preserve_failure(path, journal, err.to_string(), owns_journal, &sync_dir),
        }
    }

    pub(super) fn journal(&self) -> PendingSwap {
        let name = self
            .layout
            .root
            .file_name()
            .expect("installation root has a name");
        let mut backup = std::ffi::OsString::from(format!("{OLD}{}-", std::process::id()));
        backup.push(name);
        PendingSwap {
            root: self.layout.root.clone(),
            backups: vec![self.layout.root.with_file_name(backup)],
            program: self.layout.program.clone(),
            host: self.layout.host.clone(),
            current_version: self.current.clone(),
            target_version: self.target.clone(),
            old_digest: self.old_digest.clone(),
            target_digest: self.target_digest.clone(),
            error: None,
        }
    }
}

pub(in crate::updater) fn verify_repair(
    updates: &Path,
    root: &Path,
    program: &Path,
    version: &str,
) -> io::Result<()> {
    let path = pending_swap(updates);
    let file = open_swap_journal(&path)?;
    let journal: PendingSwap = serde_json::from_reader(file).map_err(io::Error::other)?;
    let layout = InstallLayout::new(root, program)?;
    if root != journal.root || layout.program != journal.program || layout.host != journal.host {
        return Err(io::Error::other(
            "The running application does not match the pending swap",
        ));
    }
    let digest = if version == journal.current_version {
        &journal.old_digest
    } else if version == journal.target_version {
        &journal.target_digest
    } else {
        return Err(io::Error::other(
            "Reinstall the recorded previous or target release to verify repair",
        ));
    };
    verify_digest(&layout, root, version, digest)?;
    sync_install(&layout, &sync_directory)?;
    let mut owns_journal = true;
    clear_journal(&path, &sync_directory, &mut owns_journal)
}

fn verify_digest(
    layout: &InstallLayout,
    root: &Path,
    version: &str,
    digest: &str,
) -> io::Result<()> {
    if layout.install_digest(root, version)? != digest {
        return Err(io::Error::other(
            "Application files differ from the verified installation inventory",
        ));
    }
    Ok(())
}

fn verify_backups_absent(backups: &[PathBuf]) -> io::Result<()> {
    for backup in backups {
        match fs::symlink_metadata(backup) {
            Err(err) if err.kind() == io::ErrorKind::NotFound => (),
            Err(err) => return Err(err),
            Ok(_) => {
                return Err(io::Error::other(format!(
                    "Updater backup remains at {}",
                    backup.display()
                )));
            }
        }
    }
    Ok(())
}

fn sync_journal_parents(
    updates: &Path,
    sync_dir: &impl Fn(&Path) -> io::Result<()>,
) -> io::Result<()> {
    // A previous attempt or another process may have created an ancestor
    // without syncing its directory entry. Recheck the chain before swapping.
    for parent in updates
        .ancestors()
        .skip(1)
        .filter(|path| !path.as_os_str().is_empty())
    {
        sync_dir(parent)?;
    }
    Ok(())
}

pub(super) fn write_journal(
    path: &Path,
    journal: &PendingSwap,
    owns_journal: &mut bool,
    sync_file: impl FnOnce(&File) -> io::Result<()>,
    sync_dir: &impl Fn(&Path) -> io::Result<()>,
) -> io::Result<()> {
    static NEXT_TEMP: AtomicU64 = AtomicU64::new(0);

    let json = serde_json::to_vec(journal).map_err(io::Error::other)?;
    let parent = path.parent().expect("journal directory");
    let (mut file, temp) = loop {
        let temp = parent.join(journal_temp_name(
            std::process::id(),
            NEXT_TEMP.fetch_add(1, Ordering::Relaxed),
        ));
        match OpenOptions::new().write(true).create_new(true).open(&temp) {
            Ok(file) => break (file, temp),
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(err) => return Err(err),
        }
    };
    let published = (|| {
        file.write_all(&json)?;
        sync_file(&file)?;
        if *owns_journal {
            fs::rename(&temp, path)
        } else {
            fs::hard_link(&temp, path)?;
            *owns_journal = true;
            fs::remove_file(&temp)
        }
    })();
    if let Err(err) = published {
        let _ = fs::remove_file(&temp);
        return Err(err);
    }
    sync_dir(parent)?;
    // A macOS directory fsync submits the metadata. Flush the device too.
    #[cfg(target_os = "macos")]
    file.sync_all()?;
    Ok(())
}

fn clear_journal(
    path: &Path,
    sync_dir: &impl Fn(&Path) -> io::Result<()>,
    owns_journal: &mut bool,
) -> io::Result<()> {
    let file = open_swap_journal(path)?;
    fs::remove_file(path)?;
    *owns_journal = false;
    sync_dir(path.parent().expect("journal directory"))?;
    file.sync_all()
}

fn preserve_failure(
    path: PathBuf,
    mut journal: PendingSwap,
    error: String,
    owned: bool,
    sync_dir: &impl Fn(&Path) -> io::Result<()>,
) -> SwapOutcome {
    // The original journal already records both inventories. Update diagnostics
    // atomically so a failed error write cannot discard the repair evidence.
    if owned || fs::symlink_metadata(&path).is_err_and(|e| e.kind() == io::ErrorKind::NotFound) {
        journal.error = Some(error.clone());
        let mut owned = owned;
        if let Err(err) = write_journal(&path, &journal, &mut owned, File::sync_all, sync_dir) {
            log::error!("Could not persist swap failure details: {err}");
        }
    }
    SwapOutcome::InstallCorrupted(error)
}

#[cfg(unix)]
fn sync_entry(file: &File) -> io::Result<()> {
    use std::os::fd::AsRawFd;
    // SAFETY: the file is open for the duration of fsync.
    if unsafe { libc::fsync(file.as_raw_fd()) } == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

#[cfg(unix)]
pub(super) fn sync_directory(dir: &Path) -> io::Result<()> {
    sync_entry(&File::open(dir)?)
}

#[cfg(windows)]
pub(super) fn sync_directory(_dir: &Path) -> io::Result<()> {
    Err(io::Error::new(
        io::ErrorKind::Unsupported,
        "Durable in-app swaps are unavailable on Windows",
    ))
}

#[cfg(unix)]
fn sync_install(
    layout: &InstallLayout,
    sync_dir: &impl Fn(&Path) -> io::Result<()>,
) -> io::Result<()> {
    fn sync_tree(dir: &Path, sync_dir: &impl Fn(&Path) -> io::Result<()>) -> io::Result<()> {
        for entry in fs::read_dir(dir)? {
            let entry = entry?;
            let kind = entry.file_type()?;
            if kind.is_dir() {
                sync_tree(&entry.path(), sync_dir)?;
            } else if kind.is_file() {
                sync_entry(&File::open(entry.path())?)?;
            } else if !kind.is_symlink() {
                return Err(io::Error::other(
                    "Install tree contains an unsupported file type",
                ));
            }
        }
        sync_dir(dir)
    }
    sync_tree(&layout.root, sync_dir)?;
    sync_dir(layout.root.parent().expect("installation parent"))?;
    // On macOS File::sync_all uses F_FULLFSYNC. Flush the device after the
    // file data and both levels of directory metadata have been submitted.
    File::open(layout.root.join(&layout.program))?.sync_all()
}

#[cfg(windows)]
fn sync_install(
    layout: &InstallLayout,
    sync_dir: &impl Fn(&Path) -> io::Result<()>,
) -> io::Result<()> {
    sync_dir(&layout.root)
}
