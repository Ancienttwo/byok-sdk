//! Cross-process admission for Host children and the installation handover.

use std::fs::{self, File, OpenOptions, TryLockError};
use std::io;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;

use crate::maintenance::MAINTENANCE_BUSY_CODE;
use crate::update::UpdateFailure;

/// The durable lock and journal paths for one installation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostProcessGate {
    lock: PathBuf,
    journal: PathBuf,
}

impl HostProcessGate {
    pub fn new(lock: PathBuf, journal: PathBuf) -> Self {
        Self { lock, journal }
    }

    pub fn try_shared(&self) -> Result<Arc<HostProcessPermit>, UpdateFailure> {
        let permit = self.try_lock(true)?;
        refuse_pending_swap(&self.journal)?;
        Ok(permit)
    }

    /// Acquire exclusive admission for swap or repair. The caller checks the journal
    /// under this lock before a new swap, or verifies it before repairing.
    pub fn try_exclusive(&self) -> Result<Arc<HostProcessPermit>, UpdateFailure> {
        self.try_lock(false)
    }

    pub(crate) fn begin_handover(&self) -> Result<Arc<HostProcessPermit>, UpdateFailure> {
        let permit = self.try_exclusive()?;
        refuse_pending_swap(&self.journal)?;
        Ok(permit)
    }

    fn try_lock(&self, shared: bool) -> Result<Arc<HostProcessPermit>, UpdateFailure> {
        let file = open_regular(
            &self.lock,
            OpenOptions::new()
                .read(true)
                .write(true)
                .create(true)
                .truncate(false),
        )
        .map_err(|err| UpdateFailure::new("update_check_failed", err.to_string()))?;
        let result = if shared {
            file.try_lock_shared()
        } else {
            file.try_lock()
        };
        result.map_err(|err| match err {
            TryLockError::WouldBlock => UpdateFailure::new(
                MAINTENANCE_BUSY_CODE,
                "An application update or Host process is active in another instance",
            ),
            TryLockError::Error(err) => UpdateFailure::new("update_check_failed", err.to_string()),
        })?;
        Ok(Arc::new(HostProcessPermit(file)))
    }
}

/// An admission held by the parent until the admitted child has exited.
#[derive(Debug)]
pub struct HostProcessPermit(File);

impl HostProcessPermit {
    pub(crate) fn bind_child(&self, _command: &mut Command) {
        #[cfg(unix)]
        {
            use std::os::fd::AsRawFd;
            use std::os::unix::process::CommandExt;

            let fd = self.0.as_raw_fd();
            // Keep the lock alive if the parent dies before the child exits.
            // SAFETY: the caller keeps the file open through spawn. fcntl here
            // changes only the child's descriptor and is async-signal-safe.
            unsafe {
                _command.pre_exec(move || {
                    if libc::fcntl(fd, libc::F_SETFD, 0) == -1 {
                        return Err(io::Error::last_os_error());
                    }
                    Ok(())
                });
            }
        }
    }
}

impl Drop for HostProcessPermit {
    fn drop(&mut self) {
        // Release promptly even if an unrelated concurrent fork still has a copy.
        let _ = self.0.unlock();
    }
}

pub fn refuse_pending_swap(journal: &Path) -> Result<(), UpdateFailure> {
    match fs::symlink_metadata(journal) {
        Ok(_) => Err(UpdateFailure::new(
            "update_install_corrupted",
            "An earlier update left an unresolved install journal",
        )),
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(UpdateFailure::new("update_check_failed", err.to_string())),
    }
}

pub fn open_regular(path: &Path, options: &mut OpenOptions) -> io::Result<File> {
    let file = open_nofollow_regular(path, options)?;
    if !has_one_link(&file)? {
        return Err(io::Error::other("Updater entry must have one link"));
    }
    Ok(file)
}

pub fn open_nofollow_regular(path: &Path, options: &mut OpenOptions) -> io::Result<File> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT;
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let file = options.open(path)?;
    if !file.metadata()?.is_file() {
        return Err(io::Error::other("Updater entry must be a regular file"));
    }
    Ok(file)
}

#[cfg(unix)]
pub fn has_one_link(file: &File) -> io::Result<bool> {
    use std::os::unix::fs::MetadataExt;
    Ok(file.metadata()?.nlink() == 1)
}

#[cfg(windows)]
pub fn has_one_link(file: &File) -> io::Result<bool> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        BY_HANDLE_FILE_INFORMATION, GetFileInformationByHandle,
    };

    let mut info = std::mem::MaybeUninit::<BY_HANDLE_FILE_INFORMATION>::uninit();
    // SAFETY: this open file owns the handle, and the API initializes info on success.
    unsafe {
        if GetFileInformationByHandle(file.as_raw_handle(), info.as_mut_ptr()) == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(info.assume_init().nNumberOfLinks == 1)
    }
}
