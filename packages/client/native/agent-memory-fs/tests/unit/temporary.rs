use std::{fs, io::{BufRead, BufReader}, path::Path, process::{Child, Command, Stdio}, sync::mpsc, time::Duration};

use crate::barrier::{RELEASE, Steps};
use crate::platform::Directory;
use crate::temporary::random_name;

use super::{Home, expect_error, helper_entries, identity, mutate, open, revision};

pub(super) struct ProbeChild {
    pub child: Child,
    pub lines: mpsc::Receiver<String>,
}

impl ProbeChild {
    pub fn start(test: &str, variables: &[(&str, &std::ffi::OsStr)]) -> Self {
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", test, "--nocapture"])
            .envs(variables.iter().copied())
            .stdout(Stdio::piped()).spawn().unwrap();
        let pipe = child.stdout.take().unwrap();
        let (send, lines) = mpsc::channel();
        std::thread::spawn(move || {
            for line in BufReader::new(pipe).lines().map_while(Result::ok) {
                if send.send(line).is_err() { break; }
            }
        });
        Self { child, lines }
    }
}

impl Drop for ProbeChild {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[test]
fn temporary_cleanup_on_next_write() {
    for dir in ["", "notes", ".byok", "notes/nested"] {
        for op in ["replace", "delete", "append"] {
            let home = Home::new();
            let parent = home.path.join(dir);
            fs::create_dir_all(&parent).unwrap();
            let sibling = home.path.join("notes");
            let other = if sibling == parent { home.path.join(".byok") } else { sibling };
            let other_temp = other.join(random_name("replace").unwrap());
            fs::write(&other_temp, b"outside parent").unwrap();
            for kind in ["replace", "delete"] { fs::write(parent.join(random_name(kind).unwrap()), "abandoned").unwrap(); }
            let keep = [".byok-agent-memory-replace-user.tmp".to_owned(), format!(".byok-agent-memory-delete-{}.tmp", "A".repeat(32)),
                format!(".byok-agent-memory-other-{}.tmp", "a".repeat(32)), "user.md".to_owned()];
            for name in &keep { fs::write(parent.join(name), b"keep").unwrap(); }
            fs::write(parent.join("target.md"), b"old").unwrap();
            let path = if dir.is_empty() { "target.md".to_owned() } else { format!("{dir}/target.md") };
            mutate(&home.open(&RELEASE).unwrap(), op, &path, &revision(b"old")).unwrap();
            assert!(helper_entries(&parent).is_empty());
            assert_eq!(fs::read(&other_temp).unwrap(), b"outside parent");
            for name in keep { assert_eq!(fs::read(parent.join(name)).unwrap(), b"keep"); }
        }
    }
}

#[test]
fn temporary_cleanup_fails_closed() {
    for kind in ["directory", "hardlink", "flush"] {
        let home = Home::new();
        let outside = home.base.join("sentinel");
        fs::write(&outside, b"outside").unwrap();
        let temporary = home.path.join(random_name("replace").unwrap());
        let armed = std::cell::Cell::new(false);
        let sync = |dir: &Directory| if armed.get() && kind == "flush" { Err(std::io::Error::other("injected cleanup flush failure")) } else { dir.sync() };
        let steps = Steps { sync_directory: &sync, ..RELEASE };
        let active = home.open(&steps).unwrap();
        match kind {
            "directory" => fs::create_dir(&temporary).unwrap(),
            "hardlink" => fs::hard_link(&outside, &temporary).unwrap(),
            _ => fs::write(&temporary, "abandoned").unwrap(),
        }
        armed.set(true);
        expect_error(mutate(&active, "append", "MEMORY.md", &revision(b"old")), if kind == "flush" { "io_failure" } else { "unsafe_path" });
        assert_eq!(fs::read(home.path.join("MEMORY.md")).unwrap(), b"old");
        assert_eq!(fs::read(&outside).unwrap(), b"outside");
    }
}

#[test]
fn temporary_cleanup_refuses_symlink() {
    let home = Home::new();
    let sentinel = home.base.join("sentinel");
    fs::write(&sentinel, b"outside").unwrap();
    let temporary = home.path.join(random_name("replace").unwrap());
    #[cfg(target_os = "macos")]
    std::os::unix::fs::symlink(&sentinel, &temporary).unwrap();
    #[cfg(windows)]
    std::os::windows::fs::symlink_file(&sentinel, &temporary).unwrap();
    let active = home.open(&RELEASE).unwrap();
    expect_error(mutate(&active, "append", "MEMORY.md", &revision(b"old")), "unsafe_path");
    assert_eq!(fs::read(home.path.join("MEMORY.md")).unwrap(), b"old");
    assert_eq!(fs::read(&sentinel).unwrap(), b"outside");
}

#[test]
fn temporary_cleanup_does_not_run_for_readers() {
    let home = Home::new();
    let name = random_name("replace").unwrap();
    fs::write(home.path.join(&name), b"abandoned").unwrap();
    let process = home.open(&RELEASE).unwrap();
    assert!(process.read("MEMORY.md", 1024).unwrap().exists);
    expect_error(process.read(name.to_str().unwrap(), 1024), "invalid_request");
    assert_eq!(fs::read(home.path.join(&name)).unwrap(), b"abandoned");
}

#[test]
fn temporary_cleanup_crash_child() {
    let Some(home) = std::env::var_os("BYOK_TEST_TEMP_CLEANUP_HOME") else { return; };
    let path = Path::new(&home);
    let operation = std::env::var("BYOK_TEST_TEMP_CLEANUP_OPERATION").unwrap();
    let on_dir = std::cell::Cell::new(false);
    let freeze = || { println!("TEMPORARY_READY"); loop { std::thread::park(); } };
    let sync_file = |_: &std::fs::File| freeze();
    let sync_dir = |dir: &Directory| if on_dir.get() { freeze() } else { dir.sync() };
    let steps = Steps { sync_directory: &sync_dir, sync_file: &sync_file, ..RELEASE };
    let active = open(path, path.parent().unwrap(), identity(path), &steps).unwrap();
    on_dir.set(operation == "delete");
    mutate(&active, &operation, "MEMORY.md", &revision(b"old")).unwrap();
    panic!("process did not reach the crash boundary");
}

#[test]
fn temporary_cleanup_after_process_kill() {
    for operation in ["replace", "delete"] {
        let home = Home::new();
        let mut probe = ProbeChild::start("tests::temporary::temporary_cleanup_crash_child", &[
            ("BYOK_TEST_TEMP_CLEANUP_HOME", home.path.as_os_str()),
            ("BYOK_TEST_TEMP_CLEANUP_OPERATION", operation.as_ref()),
        ]);
        loop {
            let line = probe.lines.recv_timeout(Duration::from_secs(15)).expect("crash child did not reach write boundary");
            if line.contains("TEMPORARY_READY") { break; }
        }
        probe.child.kill().unwrap();
        assert!(!probe.child.wait().unwrap().success());
        assert_eq!(helper_entries(&home.path).len(), 1);
        mutate(&home.open(&RELEASE).unwrap(), "append", "next.md", &revision(b"")).unwrap();
        assert!(helper_entries(&home.path).is_empty());
        let memory = fs::read(home.path.join("MEMORY.md"));
        if operation == "replace" { assert_eq!(memory.unwrap(), b"old"); }
        else { assert_eq!(memory.unwrap_err().kind(), std::io::ErrorKind::NotFound); }
    }
}
