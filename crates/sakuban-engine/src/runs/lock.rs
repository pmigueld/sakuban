use std::ffi::{OsStr, OsString};
use std::io::{self, ErrorKind, Write};
use std::path::Path;
use std::sync::LazyLock;

use serde::{Deserialize, Serialize};

use super::store::plain;
use super::{clock, processes};
use crate::moves::Folder;
use crate::{Fallible, failed};

const ATTEMPTS: usize = 2;

static OWN_START: LazyLock<Option<String>> = LazyLock::new(|| processes::start_time(std::process::id(), true));

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LockFile {
    pub pid: u32,
    pub start_time: Option<String>,
    pub instance: String,
    pub started_at: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Claim {
    Taken,
    HeldBy(LockFile),
    Contended,
}

pub fn claim(file: &Path, instance: &str) -> Fallible<Claim> {
    let pid = std::process::id();
    let own = LockFile { pid, start_time: OWN_START.clone(), instance: instance.to_owned(), started_at: clock::now() };
    let text = serde_json::to_vec(&own).map_err(failed)?;
    let told = |error: io::Error| failed(format!("{}: {}", file.display(), plain(&error)));
    let (folder, name) = folder_of(file).map_err(told)?;
    let _ = folder.lock();
    for _ in 0..ATTEMPTS {
        if create_whole(&folder, name, instance, &text).map_err(told)? {
            return Ok(Claim::Taken);
        }
        let held = read(&folder, name);
        if let Some(holder) = held.clone().filter(|held| processes::alive(held.pid, held.start_time.as_deref())) {
            return Ok(Claim::HeldBy(holder));
        }
        if let Some(holder) = set_aside(&folder, name, instance, held.as_ref()) {
            return Ok(Claim::HeldBy(holder));
        }
    }
    Ok(Claim::Contended)
}

fn folder_of(file: &Path) -> io::Result<(Folder, &OsStr)> {
    let (folder, name) = file.parent().zip(file.file_name()).ok_or(ErrorKind::InvalidInput)?;
    Ok((Folder::open(folder.to_path_buf())?, name))
}

fn read(folder: &Folder, name: &OsStr) -> Option<LockFile> {
    serde_json::from_str(&folder.read(name).ok()?).ok()
}

pub fn release(file: &Path, instance: &str) {
    let Ok((folder, name)) = folder_of(file) else { return };
    if read(&folder, name).is_some_and(|held| held.instance == instance) {
        let _ = folder.remove(name);
    }
}

fn beside(name: &OsStr, instance: &str, end: &str) -> OsString {
    let mut name = name.to_owned();
    name.push(format!(".{instance}.{end}"));
    name
}

fn create_whole(folder: &Folder, name: &OsStr, instance: &str, text: &[u8]) -> io::Result<bool> {
    let whole = beside(name, instance, "tmp");
    let written = folder.create(&whole)?.write_all(text);
    let linked = written.map(|()| folder.link(&whole, &folder, name));
    let _ = folder.remove(&whole);
    let created = match linked? {
        Ok(()) => return Ok(true),
        Err(error) if error.kind() == ErrorKind::AlreadyExists => return Ok(false),
        Err(_) => folder.create(name),
    };
    match created {
        Err(error) if error.kind() == ErrorKind::AlreadyExists => Ok(false),
        created => created?.write_all(text).map(|()| true),
    }
}

fn set_aside(folder: &Folder, name: &OsStr, instance: &str, stale: Option<&LockFile>) -> Option<LockFile> {
    let aside = beside(name, instance, "stale");
    folder.rename(name, &aside).ok()?;
    let fresh = read(folder, &aside).filter(|taken| Some(taken) != stale);
    if fresh.is_some() {
        let _ = folder.link(&aside, &folder, name);
    }
    let _ = folder.remove(&aside);
    fresh
}

#[cfg(all(test, unix))]
mod tests {
    use std::fs;
    use std::path::PathBuf;

    use super::*;

    fn lock_file() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("sakuban-lock-{}", clock::uuid()));
        fs::create_dir_all(&dir).unwrap();
        dir.join("server.lock")
    }

    fn names_beside(file: &Path) -> Vec<String> {
        fs::read_dir(file.parent().unwrap()).unwrap().map(|entry| entry.unwrap().file_name().into_string().unwrap()).collect()
    }

    #[test]
    fn one_holder_at_a_time_and_only_the_holder_lets_go() {
        let file = lock_file();
        assert_eq!(claim(&file, "one").unwrap(), Claim::Taken);
        let Claim::HeldBy(holder) = claim(&file, "two").unwrap() else { panic!("two holders") };
        assert_eq!((holder.pid, holder.instance.as_str()), (std::process::id(), "one"));
        release(&file, "two");
        assert!(file.exists());
        release(&file, "one");
        assert_eq!(claim(&file, "two").unwrap(), Claim::Taken);
        assert_eq!(names_beside(&file), ["server.lock"]);
        fs::remove_dir_all(file.parent().unwrap()).unwrap();
    }

    #[test]
    fn a_lock_whose_holder_is_gone_or_unreadable_is_taken_over() {
        let file = lock_file();
        let reused = r#"{"pid":PID,"startTime":"Thu Jan  1 00:00:00 1970","instance":"old","startedAt":"2026-01-01T00:00:00.000Z"}"#;
        for stale in [reused.replace("PID", &std::process::id().to_string()), "{\"pid\":".into(), String::new()] {
            fs::write(&file, stale).unwrap();
            assert_eq!(claim(&file, "new").unwrap(), Claim::Taken);
            release(&file, "new");
        }
        assert!(names_beside(&file).is_empty());
        fs::remove_dir_all(file.parent().unwrap()).unwrap();
    }

    #[test]
    fn a_lock_of_another_folder_is_neither_taken_nor_removed_through_a_link() {
        let file = lock_file();
        let folder = file.parent().unwrap();
        let linked = folder.with_extension("linked");
        std::os::unix::fs::symlink(folder, &linked).unwrap();
        fs::write(&file, "of another program").unwrap();
        assert!(claim(&linked.join("server.lock"), "one").is_err());
        assert_eq!(fs::read_to_string(&file).unwrap(), "of another program");
        assert_eq!(claim(&file, "one").unwrap(), Claim::Taken);
        release(&linked.join("server.lock"), "one");
        assert_eq!(names_beside(&file), ["server.lock"]);
        fs::remove_file(linked).unwrap();
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn many_at_once_never_take_a_stale_lock_twice() {
        for _ in 0..25 {
            let file = lock_file();
            fs::write(&file, "half a lock").unwrap();
            let taken = std::thread::scope(|scope| {
                let claims = (0..6)
                    .map(|n| {
                        scope.spawn({
                            let file = &file;
                            move || claim(file, &format!("claimant-{n}")).unwrap()
                        })
                    })
                    .collect::<Vec<_>>();
                claims.into_iter().map(|claim| claim.join().unwrap()).filter(|claim| *claim == Claim::Taken).count()
            });
            assert_eq!(taken, 1);
            fs::remove_dir_all(file.parent().unwrap()).unwrap();
        }
    }
}
