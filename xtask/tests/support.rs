use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU32, Ordering};

pub struct Scratch {
    pub folder: PathBuf,
}

pub struct Said {
    pub well: bool,
    pub out: String,
    pub err: String,
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.folder);
    }
}

impl Scratch {
    pub fn new() -> Self {
        static MADE: AtomicU32 = AtomicU32::new(0);
        let folder = std::env::temp_dir().join(format!("sakuban-xtask-{}-{}", std::process::id(), MADE.fetch_add(1, Ordering::Relaxed)));
        fs::create_dir_all(folder.join("bin")).unwrap();
        Self { folder }
    }

    pub fn write(&self, name: &str, text: &str) -> PathBuf {
        let path = self.folder.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, text).unwrap();
        path
    }

    pub fn read(&self, name: &str) -> String {
        fs::read_to_string(self.folder.join(name)).unwrap_or_default()
    }

    pub fn has(&self, name: &str) -> bool {
        self.folder.join(name).exists()
    }

    pub fn program(&self, name: &str, does: &str) {
        let path = self.write(&format!("bin/{name}"), &format!("#!/bin/bash\nset -eu\necho \"{name} $*\" >> \"$SCRATCH/calls\"\n{does}\n"));
        fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
    }

    pub fn run(&self, script: &Path, args: &[&str], settings: &[(&str, &str)]) -> Said {
        let path = format!("{}:/usr/bin:/bin:/usr/sbin:/sbin", self.folder.join("bin").display());
        let mut bash = Command::new("/bin/bash");
        bash.arg(script).args(args).current_dir(&self.folder).env_clear();
        bash.env("PATH", path).env("SCRATCH", &self.folder).env("HOME", &self.folder).env("TMPDIR", &self.folder).envs(settings.iter().copied());
        let output = bash.output().unwrap();
        let text = |bytes| String::from_utf8(bytes).unwrap();
        Said { well: output.status.success(), out: text(output.stdout), err: text(output.stderr) }
    }
}
