use std::fs::{File, OpenOptions, TryLockError};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

pub struct Claim {
    pub taken: bool,
    lock: Option<File>,
}

impl Drop for Claim {
    fn drop(&mut self) {
        if let Some(lock) = self.lock.take().filter(|_| !self.taken) {
            let _ = lock.unlock();
        }
    }
}

pub fn claim(home: &Path) -> Claim {
    let _ = std::fs::create_dir_all(home);
    let lock = OpenOptions::new().create(true).truncate(false).write(true).open(home.join("desktop.lock")).ok();
    let taken = lock.as_ref().is_some_and(|lock| matches!(lock.try_lock(), Err(TryLockError::WouldBlock)));
    Claim { taken, lock }
}

pub fn bundle_of(program: &Path) -> Option<PathBuf> {
    let inside = program.parent().filter(|folder| folder.ends_with("Contents/MacOS"))?;
    inside.ancestors().nth(2).filter(|bundle| bundle.extension().is_some_and(|ending| ending == "app")).map(Into::into)
}

pub fn handed_over(claim: &Claim, folder: Option<&Path>) -> bool {
    if !claim.taken || std::os::unix::process::parent_id() == 1 {
        return false;
    }
    let program = std::env::current_exe().and_then(std::fs::canonicalize).ok();
    let Some(bundle) = program.as_deref().and_then(bundle_of) else { return false };
    let mut open = Command::new("/usr/bin/open");
    open.arg("-a").arg(bundle).args(folder).stdin(Stdio::null());
    open.status().is_ok_and(|status| status.success())
}
