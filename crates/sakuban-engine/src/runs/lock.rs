use std::fs::{self, File, OpenOptions};
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use serde::{Deserialize, Serialize};

use super::store::plain;
use super::{clock, files, processes};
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
    let _turn = one_at_a_time(file);
    for _ in 0..ATTEMPTS {
        if create_whole(file, instance, &text)? {
            return Ok(Claim::Taken);
        }
        let held = read(file);
        if let Some(holder) = held.clone().filter(|held| processes::alive(held.pid, held.start_time.as_deref())) {
            return Ok(Claim::HeldBy(holder));
        }
        if let Some(holder) = set_aside(file, instance, held.as_ref()) {
            return Ok(Claim::HeldBy(holder));
        }
    }
    Ok(Claim::Contended)
}

fn one_at_a_time(file: &Path) -> Option<File> {
    let folder = File::open(file.parent()?).ok()?;
    folder.lock().ok()?;
    Some(folder)
}

pub fn release(file: &Path, instance: &str) {
    if read(file).is_some_and(|held| held.instance == instance) {
        let _ = fs::remove_file(file);
    }
}

fn read(file: &Path) -> Option<LockFile> {
    serde_json::from_slice(&files::read_from(file.parent()?, file.file_name()?).ok()?).ok()
}

fn beside(file: &Path, instance: &str, end: &str) -> PathBuf {
    let mut name = file.as_os_str().to_owned();
    name.push(format!(".{instance}.{end}"));
    PathBuf::from(name)
}

fn create_whole(file: &Path, instance: &str, text: &[u8]) -> Fallible<bool> {
    let told = |error: std::io::Error| failed(format!("{}: {}", file.display(), plain(&error)));
    let whole = beside(file, instance, "tmp");
    fs::write(&whole, text).map_err(told)?;
    let linked = fs::hard_link(&whole, file);
    let _ = fs::remove_file(&whole);
    match linked {
        Ok(()) => Ok(true),
        Err(error) if error.kind() == ErrorKind::AlreadyExists => Ok(false),
        Err(_) => match OpenOptions::new().write(true).create_new(true).open(file) {
            Ok(mut created) => created.write_all(text).map(|()| true).map_err(told),
            Err(error) if error.kind() == ErrorKind::AlreadyExists => Ok(false),
            Err(error) => Err(told(error)),
        },
    }
}

fn set_aside(file: &Path, instance: &str, stale: Option<&LockFile>) -> Option<LockFile> {
    let aside = beside(file, instance, "stale");
    fs::rename(file, &aside).ok()?;
    let taken = read(&aside);
    let fresh = taken.filter(|taken| Some(taken) != stale);
    if fresh.is_some() {
        let _ = fs::hard_link(&aside, file);
    }
    let _ = fs::remove_file(&aside);
    fresh
}

#[cfg(all(test, unix))]
mod tests {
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
