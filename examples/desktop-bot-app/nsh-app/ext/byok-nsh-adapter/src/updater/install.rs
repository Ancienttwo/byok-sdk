use std::fs::{self, File};
use std::io::{self, Read, Seek};
use std::path::{Component, Path, PathBuf};

use byok_shell::update::{SwapOutcome, UpdateInstaller};
use flate2::read::GzDecoder;
use nsh_core::restart::{program_path, remember_program};
use nsh_updater::install::{Installation, Staged};
use serde_json::Value;

use super::APP_ID;
use super::storage::{FileLock, VerifiedArchive, current_stage_directory};

#[path = "journal.rs"]
mod journal;
pub(super) use journal::verify_repair;
use journal::{InstallSwap, sync_directory};

pub(super) fn supports_durable_swap(
    root: &Path,
    program: &Path,
    updates: &Path,
    lock: &FileLock,
) -> bool {
    let Some(parent) = root.parent() else {
        return false;
    };
    sync_directory(root).is_ok()
        && sync_directory(parent).is_ok()
        && sync_directory(updates).is_ok()
        && File::open(program).and_then(|file| file.sync_all()).is_ok()
        && lock.sync_all().is_ok()
}

#[cfg(test)]
#[path = "install_tests.rs"]
mod tests;

pub(super) fn install_root(program: &Path) -> Option<&Path> {
    let parent = program.parent()?;
    if cfg!(target_os = "macos") {
        let root = parent.parent()?.parent()?;
        (root.extension()? == "app").then_some(root)
    } else {
        parent.file_name()?;
        Some(parent)
    }
}

pub(super) struct InstallLayout {
    pub root: PathBuf,
    pub program: PathBuf,
    host: PathBuf,
}

impl InstallLayout {
    pub fn new(root: &Path, program: &Path) -> io::Result<Self> {
        let executable = program
            .strip_prefix(root)
            .map_err(io::Error::other)?
            .to_owned();
        let exe_dir = program.parent().expect("program has parent");
        let host = super::super::supervisor::packaged_host_candidates(exe_dir)
            .into_iter()
            .find(|host| host.is_file())
            .ok_or_else(|| io::Error::other("Packaged Host executable is missing"))?;
        let host = host
            .strip_prefix(root)
            .map_err(io::Error::other)?
            .to_owned();
        Ok(Self {
            root: root.to_owned(),
            program: executable,
            host,
        })
    }

    pub fn verify_archive(&self, file: &mut File) -> io::Result<()> {
        file.rewind()?;
        let mut magic = [0; 2];
        file.read_exact(&mut magic)?;
        file.rewind()?;
        let mut layout = ArchiveLayout {
            name: self.root.file_name().expect("installation root has a name"),
            main: &self.program,
            host: &self.host,
            main_present: false,
            host_present: false,
        };
        match &magic {
            b"PK" => {
                let mut zip = zip::ZipArchive::new(file).map_err(io::Error::other)?;
                for index in 0..zip.len() {
                    let entry = zip.by_index(index).map_err(io::Error::other)?;
                    let path = entry
                        .enclosed_name()
                        .ok_or_else(|| io::Error::other("Invalid ZIP path"))?;
                    layout.entry(
                        &path,
                        entry.is_file() && !entry.is_symlink(),
                        entry.is_dir(),
                    )?;
                }
            }
            [0x1f, 0x8b] => layout.read_tar(GzDecoder::new(file))?,
            _ => layout.read_tar(file)?,
        }
        if !layout.main_present || !layout.host_present {
            return Err(io::Error::other(
                "Archive must contain the existing executable and packaged Host paths",
            ));
        }
        Ok(())
    }

    fn install_digest(&self, root: &Path, version: &str) -> io::Result<String> {
        self.verify_programs(root)?;
        let app_json = if cfg!(target_os = "macos") {
            root.join("Contents/Resources/nsh/app.json")
        } else {
            root.join("nsh/app.json")
        };
        let app: Value =
            serde_json::from_reader(File::open(app_json)?).map_err(io::Error::other)?;
        if app.get("id").and_then(Value::as_str) != Some(APP_ID)
            || app.get("version").and_then(Value::as_str) != Some(version)
        {
            return Err(io::Error::other(
                "Packaged app id or version differs from the expected release",
            ));
        }
        #[cfg(target_os = "macos")]
        {
            let plist: plist::Dictionary =
                plist::from_file(root.join("Contents/Info.plist")).map_err(io::Error::other)?;
            let executable = self.program.file_name().and_then(|name| name.to_str());
            if plist
                .get("CFBundleExecutable")
                .and_then(plist::Value::as_string)
                != executable
                || plist
                    .get("CFBundleIdentifier")
                    .and_then(plist::Value::as_string)
                    != Some(APP_ID)
            {
                return Err(io::Error::other(
                    "Bundle launch executable or id differs from the expected application",
                ));
            }
            if !std::process::Command::new("/usr/bin/codesign")
                .args(["--verify", "--deep", "--strict"])
                .arg(root)
                .status()?
                .success()
            {
                return Err(io::Error::other(
                    "Bundle failed strict code signature verification",
                ));
            }
        }
        nsh_updater::delta::tree(root, io::sink()).map_err(io::Error::other)
    }

    fn verify_programs(&self, root: &Path) -> io::Result<()> {
        let root = root.canonicalize()?;
        for relative in [&self.program, &self.host] {
            let program = root.join(relative).canonicalize()?;
            if !program.starts_with(&root) || !is_executable(&program)? {
                return Err(io::Error::other(format!(
                    "Invalid executable {}",
                    relative.display()
                )));
            }
        }
        Ok(())
    }

    pub fn stage(
        self,
        installation: Installation,
        archive: &mut VerifiedArchive,
        updates: &Path,
        current: String,
        target: String,
    ) -> io::Result<NativeInstaller> {
        self.verify_archive(archive.reader())?;
        let old_digest = self.install_digest(&self.root, &current)?;
        // The install lock covers both scans and staging. NSH chooses the sequence
        // internally and removes a collision before creating its scratch directory.
        if current_stage_directory(&self.root)?.is_some() {
            return Err(io::Error::new(
                io::ErrorKind::AlreadyExists,
                "This process already has a staging path for the installation",
            ));
        }
        let staged = installation
            .stage(&archive.descriptor_path()?)
            .map_err(io::Error::other)?;
        let scratch = current_stage_directory(&self.root)?
            .ok_or_else(|| io::Error::other("NSH did not create a staging directory"))?;
        if !fs::symlink_metadata(&scratch)?.is_dir() {
            return Err(io::Error::other("Invalid NSH staging directory"));
        }
        let staged_root =
            scratch.join(self.root.file_name().expect("installation root has a name"));
        let target_digest = self.install_digest(&staged_root, &target)?;
        Ok(NativeInstaller {
            staged,
            staged_root,
            swap: InstallSwap {
                layout: self,
                old_digest,
                target_digest,
                updates: updates.to_owned(),
                current,
                target,
            },
        })
    }
}

fn is_executable(path: &Path) -> io::Result<bool> {
    let meta = fs::metadata(path)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        Ok(meta.is_file() && meta.permissions().mode() & 0o111 != 0)
    }
    #[cfg(windows)]
    {
        Ok(meta.is_file()
            && path
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("exe")))
    }
}

struct ArchiveLayout<'a> {
    name: &'a std::ffi::OsStr,
    main: &'a Path,
    host: &'a Path,
    main_present: bool,
    host_present: bool,
}

impl ArchiveLayout<'_> {
    fn read_tar(&mut self, reader: impl Read) -> io::Result<()> {
        let mut tar = tar::Archive::new(reader);
        for entry in tar.entries()? {
            let entry = entry?;
            let path = entry.path()?;
            // NSH's tar extractor excludes AppleDouble entries.
            if path
                .file_name()
                .is_some_and(|name| name.as_encoded_bytes().starts_with(b"._"))
            {
                continue;
            }
            let kind = entry.header().entry_type();
            self.entry(&path, kind.is_file(), kind.is_dir())?;
        }
        Ok(())
    }

    fn entry(&mut self, path: &Path, file: bool, dir: bool) -> io::Result<()> {
        let mut components = path.components();
        if components.clone().next() == Some(Component::CurDir) {
            components.next();
        }
        if components.next() != Some(Component::Normal(self.name)) {
            return Err(io::Error::other(
                "Archive must have exactly one directory matching the installation name",
            ));
        }
        let relative = components.as_path();
        if (relative.as_os_str().is_empty() && !dir)
            || components.any(|component| match component {
                Component::Normal(name) => name.as_encoded_bytes().starts_with(b".nsh-updater-"),
                _ => true,
            })
        {
            return Err(io::Error::other("Archive contains an invalid app path"));
        }
        for (expected, seen) in [
            (self.main, &mut self.main_present),
            (self.host, &mut self.host_present),
        ] {
            if relative == expected {
                if *seen || !file {
                    return Err(io::Error::other(
                        "The archive must have one regular file per executable path",
                    ));
                }
                *seen = true;
            }
        }
        Ok(())
    }
}

pub(super) struct NativeInstaller {
    staged: Staged,
    staged_root: PathBuf,
    swap: InstallSwap,
}

impl NativeInstaller {
    pub fn root(&self) -> &Path {
        &self.swap.layout.root
    }

    pub fn matches_host(&self, command: &byok_shell::HostCommandSpec) -> bool {
        let expected_path = self.swap.layout.root.join(&self.swap.layout.host);
        let Ok(expected) = expected_path.canonicalize() else {
            return false;
        };
        let Ok(actual_install) = command.installation_program().canonicalize() else {
            return false;
        };
        if actual_install != expected {
            return false;
        }
        if command.program != command.installation_program() {
            return byok_shell::macos_staged_host_matches_source(&command.program, &expected);
        }
        true
    }
}

impl UpdateInstaller for NativeInstaller {
    fn swap(self) -> SwapOutcome {
        remember_program();
        let Self {
            staged,
            staged_root,
            swap,
        } = self;
        let expected = program_path().and_then(|program| program.canonicalize());
        let expected = expected.and_then(|expected| {
            swap.verify_target(&staged_root)?;
            Ok(expected)
        });
        swap.finish(
            expected,
            || staged.finish().map_err(io::Error::other),
            sync_directory,
        )
    }
}

#[cfg(target_os = "macos")]
pub(super) fn eligible_install_root(root: &Path, _program: &Path) -> bool {
    use std::os::unix::ffi::OsStrExt;
    if root
        .components()
        .any(|part| part.as_os_str() == "AppTranslocation")
    {
        return false;
    }
    let Ok(path) = std::ffi::CString::new(root.as_os_str().as_bytes()) else {
        return false;
    };
    let mut info = std::mem::MaybeUninit::<libc::statfs>::uninit();
    // SAFETY: statfs fills the buffer on success, and path is NUL-terminated.
    unsafe {
        libc::statfs(path.as_ptr(), info.as_mut_ptr()) == 0
            && info.assume_init().f_flags & libc::MNT_RDONLY as u32 == 0
    }
}

#[cfg(windows)]
pub(super) fn eligible_install_root(_root: &Path, _program: &Path) -> bool {
    // NSH's Windows entry swap can remove Inno's registered uninstaller,
    // and this process cannot durably flush that directory swap.
    false
}

#[cfg(target_os = "linux")]
pub(super) fn eligible_install_root(root: &Path, program: &Path) -> bool {
    use std::os::unix::ffi::OsStrExt;
    if std::env::var_os("APPIMAGE").is_some()
        || std::env::var_os("APPDIR").is_some()
        || root.starts_with("/usr")
        || root.starts_with("/opt")
    {
        return false;
    }
    let Ok(path) = std::ffi::CString::new(root.as_os_str().as_bytes()) else {
        return false;
    };
    let mut info = std::mem::MaybeUninit::<libc::statfs>::uninit();
    // SAFETY: statfs fills the buffer on success, and path is NUL-terminated.
    let local_directory = unsafe {
        libc::statfs(path.as_ptr(), info.as_mut_ptr()) == 0
            && info.assume_init().f_type != libc::FUSE_SUPER_MAGIC
            && libc::access(path.as_ptr(), libc::W_OK) == 0
    };
    local_directory
        && match std::process::Command::new("/usr/bin/dpkg-query")
            .args(["--search", "--"])
            .arg(program)
            .output()
        {
            Ok(result) => result.status.code() == Some(1),
            Err(err) => err.kind() == io::ErrorKind::NotFound,
        }
}
