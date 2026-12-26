use std::ffi::OsStr;
use std::fs::{self, File};
use std::io::{self, ErrorKind, Read, Write};
use std::path::{Path, PathBuf};

use crate::runs::clock::random_bytes;

pub(crate) fn decoded(bytes: Vec<u8>) -> String {
    String::from_utf8(bytes).unwrap_or_else(|error| String::from_utf8_lossy(error.as_bytes()).into_owned())
}

fn text_in(mut file: File) -> io::Result<String> {
    if !file.metadata()?.is_file() {
        return Err(io::Error::new(ErrorKind::InvalidInput, "not a regular file"));
    }
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)?;
    Ok(decoded(bytes))
}

pub(crate) fn read_regular(path: &Path) -> io::Result<String> {
    let mut options = File::options();
    options.read(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::custom_flags(&mut options, libc::O_NONBLOCK);
    text_in(options.open(path)?)
}

pub(crate) fn plain_permissions(info: &fs::Metadata) -> fs::Permissions {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::Permissions::from_mode(info.permissions().mode() & 0o777)
    }
    #[cfg(not(unix))]
    info.permissions()
}

pub(crate) fn passing_name(stamp: &str, ending: &str) -> String {
    let drawn: String = random_bytes::<6>().iter().map(|byte| format!("{byte:02x}")).collect();
    format!(".{}-{stamp}{drawn}.{ending}", std::process::id())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Kind {
    File,
    Link,
    Other,
}

pub(crate) struct Folder {
    path: PathBuf,
    #[cfg(unix)]
    handle: File,
}

#[cfg(unix)]
mod at {
    use std::ffi::{CStr, CString, OsStr, c_int};
    use std::fs::File;
    use std::io;
    use std::os::fd::{AsRawFd, FromRawFd, RawFd};
    use std::os::unix::ffi::OsStrExt;
    use std::os::unix::fs::OpenOptionsExt;
    use std::path::PathBuf;

    use super::{Folder, Kind, text_in};

    pub(super) fn name(text: &OsStr) -> io::Result<CString> {
        Ok(CString::new(text.as_bytes())?)
    }

    fn done(answer: c_int) -> io::Result<c_int> {
        if answer < 0 { Err(io::Error::last_os_error()) } else { Ok(answer) }
    }

    #[cfg(target_os = "macos")]
    pub(super) fn rename_exclusively((from_dir, from): (RawFd, &CStr), (to_dir, to): (RawFd, &CStr)) -> io::Result<()> {
        done(unsafe { libc::renameatx_np(from_dir, from.as_ptr(), to_dir, to.as_ptr(), libc::RENAME_EXCL) }).map(drop)
    }

    #[cfg(target_os = "linux")]
    pub(super) fn rename_exclusively((from_dir, from): (RawFd, &CStr), (to_dir, to): (RawFd, &CStr)) -> io::Result<()> {
        done(unsafe { libc::renameat2(from_dir, from.as_ptr(), to_dir, to.as_ptr(), libc::RENAME_NOREPLACE) }).map(drop)
    }

    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    pub(super) fn rename_exclusively(_from: (RawFd, &CStr), _to: (RawFd, &CStr)) -> io::Result<()> {
        Err(io::ErrorKind::Unsupported.into())
    }

    impl Folder {
        pub(crate) fn open(path: PathBuf) -> io::Result<Self> {
            let handle = File::options().read(true).custom_flags(libc::O_DIRECTORY).open(&path)?;
            Ok(Self { path, handle })
        }

        pub(crate) fn kind(&self, of: &OsStr) -> io::Result<Kind> {
            let mut info = std::mem::MaybeUninit::<libc::stat>::uninit();
            done(unsafe { libc::fstatat(self.handle.as_raw_fd(), name(of)?.as_ptr(), info.as_mut_ptr(), libc::AT_SYMLINK_NOFOLLOW) })?;
            Ok(match unsafe { info.assume_init() }.st_mode & libc::S_IFMT {
                libc::S_IFREG => Kind::File,
                libc::S_IFLNK => Kind::Link,
                _ => Kind::Other,
            })
        }

        pub(crate) fn read(&self, from: &OsStr) -> io::Result<String> {
            let flags = libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC;
            let opened = done(unsafe { libc::openat(self.handle.as_raw_fd(), name(from)?.as_ptr(), flags) })?;
            text_in(unsafe { File::from_raw_fd(opened) })
        }

        pub(crate) fn rename(&self, from: &OsStr, to: &OsStr) -> io::Result<()> {
            let folder = self.handle.as_raw_fd();
            done(unsafe { libc::renameat(folder, name(from)?.as_ptr(), folder, name(to)?.as_ptr()) }).map(drop)
        }

        pub(crate) fn rename_to_free_name(&self, from: &OsStr, to: &OsStr) -> io::Result<()> {
            let folder = self.handle.as_raw_fd();
            rename_exclusively((folder, &name(from)?), (folder, &name(to)?))
        }

        pub(crate) fn remove(&self, file: &OsStr) -> io::Result<()> {
            done(unsafe { libc::unlinkat(self.handle.as_raw_fd(), name(file)?.as_ptr(), 0) }).map(drop)
        }
    }
}

#[cfg(not(unix))]
impl Folder {
    pub(crate) fn open(path: PathBuf) -> io::Result<Self> {
        fs::read_dir(&path)?;
        Ok(Self { path })
    }

    pub(crate) fn kind(&self, of: &OsStr) -> io::Result<Kind> {
        let kind = fs::symlink_metadata(self.path.join(of))?.file_type();
        Ok(if kind.is_file() {
            Kind::File
        } else if kind.is_symlink() {
            Kind::Link
        } else {
            Kind::Other
        })
    }

    pub(crate) fn read(&self, from: &OsStr) -> io::Result<String> {
        read_regular(&self.path.join(from))
    }

    pub(crate) fn rename(&self, from: &OsStr, to: &OsStr) -> io::Result<()> {
        fs::rename(self.path.join(from), self.path.join(to))
    }

    pub(crate) fn rename_to_free_name(&self, from: &OsStr, to: &OsStr) -> io::Result<()> {
        rename_to_free_name(&self.path.join(from), &self.path.join(to))
    }

    pub(crate) fn remove(&self, file: &OsStr) -> io::Result<()> {
        fs::remove_file(self.path.join(file))
    }
}

impl Folder {
    pub(crate) fn join(&self, name: &OsStr) -> PathBuf {
        self.path.join(name)
    }
}

#[derive(Clone, Copy, Debug)]
enum Way {
    Rename,
    Link,
    Copy,
}

const WAYS: [Way; 3] = [Way::Rename, Way::Link, Way::Copy];

pub(crate) fn rename_to_free_name(from: &Path, to: &Path) -> io::Result<()> {
    WAYS.into_iter().map(|way| way.go(from, to)).find(|done| !done.as_ref().is_err_and(is_unsupported)).unwrap_or_else(|| Err(ErrorKind::Unsupported.into()))
}

fn is_unsupported(error: &io::Error) -> bool {
    #[cfg(unix)]
    if let Some(code) = error.raw_os_error() {
        return [libc::ENOTSUP, libc::EOPNOTSUPP, libc::ENOSYS, libc::EINVAL, libc::EPERM, libc::EMLINK].contains(&code);
    }
    error.kind() == ErrorKind::Unsupported
}

impl Way {
    fn go(self, from: &Path, to: &Path) -> io::Result<()> {
        match self {
            Self::Rename => rename_exclusively(from, to),
            Self::Link => {
                fs::hard_link(from, to)?;
                if is_same_file(from, to) { leave(from, to) } else { Ok(()) }
            }
            Self::Copy => {
                let text = fs::read(from)?;
                let permissions = plain_permissions(&fs::metadata(from)?);
                let mut copy = File::options().write(true).create_new(true).open(to)?;
                let copied = copy.write_all(&text).and_then(|()| fs::set_permissions(to, permissions)).and_then(|()| fs::read(from));
                match copied {
                    Ok(now) if now == text => leave(from, to),
                    Ok(_) => undone(to, io::Error::other("it changed while it was renamed")),
                    Err(error) => undone(to, error),
                }
            }
        }
    }
}

fn leave(from: &Path, to: &Path) -> io::Result<()> {
    match fs::remove_file(from) {
        Err(error) if error.kind() != ErrorKind::NotFound => undone(to, error),
        _ => Ok(()),
    }
}

fn undone(made: &Path, error: io::Error) -> io::Result<()> {
    let _ = fs::remove_file(made);
    Err(error)
}

#[cfg(unix)]
fn rename_exclusively(from: &Path, to: &Path) -> io::Result<()> {
    at::rename_exclusively((libc::AT_FDCWD, &at::name(from.as_os_str())?), (libc::AT_FDCWD, &at::name(to.as_os_str())?))
}

#[cfg(not(unix))]
fn rename_exclusively(_from: &Path, _to: &Path) -> io::Result<()> {
    Err(ErrorKind::Unsupported.into())
}

#[cfg(unix)]
fn is_same_file(one: &Path, other: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    let identity = |path: &Path| fs::symlink_metadata(path).ok().map(|info| (info.dev(), info.ino()));
    identity(one).is_some_and(|one| Some(one) == identity(other))
}

#[cfg(not(unix))]
fn is_same_file(one: &Path, other: &Path) -> bool {
    fs::read(one).ok() == fs::read(other).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn in_a_folder(test: impl Fn(&Path)) {
        let folder = std::env::temp_dir().join(passing_name("moves-", "test"));
        fs::create_dir(&folder).unwrap();
        test(&folder);
        fs::remove_dir_all(folder).unwrap();
    }

    fn names(folder: &Path) -> Vec<String> {
        let mut names: Vec<_> = fs::read_dir(folder).unwrap().map(|entry| entry.unwrap().file_name().into_string().unwrap()).collect();
        names.sort();
        names
    }

    fn go(way: Option<Way>, from: &Path, to: &Path) -> io::Result<()> {
        way.map_or_else(|| rename_to_free_name(from, to), |way| way.go(from, to))
    }

    fn with_every_way(test: impl Fn(Option<Way>, &Path)) {
        in_a_folder(|folder| test(None, folder));
        for way in WAYS {
            in_a_folder(|folder| {
                let (from, to) = (folder.join("probe"), folder.join("probed"));
                fs::write(&from, "").unwrap();
                if way.go(&from, &to).is_err_and(|error| is_unsupported(&error)) {
                    return;
                }
                fs::remove_file(to).unwrap();
                test(Some(way), folder);
            });
        }
    }

    #[test]
    fn whatever_the_file_system_can_do_a_text_moves_to_a_free_name_and_never_over_another() {
        with_every_way(|way, folder| {
            let (from, to, taken) = (folder.join("from"), folder.join("to"), folder.join("taken"));
            fs::write(&from, "mine").unwrap();
            fs::write(&taken, "theirs").unwrap();
            assert_eq!(go(way, &from, &taken).unwrap_err().kind(), ErrorKind::AlreadyExists, "{way:?}");
            assert_eq!((fs::read_to_string(&from).unwrap().as_str(), fs::read_to_string(&taken).unwrap().as_str()), ("mine", "theirs"));
            go(way, &from, &to).unwrap();
            assert_eq!((names(folder), fs::read_to_string(&to).unwrap().as_str()), (vec!["taken".to_owned(), "to".to_owned()], "mine"), "{way:?}");
            assert_eq!(go(way, &from, &to).unwrap_err().kind(), ErrorKind::NotFound, "{way:?}");
        });
    }

    #[test]
    fn of_many_that_move_to_one_name_one_arrives_and_the_others_stay() {
        with_every_way(|way, folder| {
            let arrived = std::thread::scope(|scope| {
                let movers: Vec<_> = (0..8)
                    .map(|mover| {
                        let from = folder.join(format!("from-{mover}"));
                        fs::write(&from, mover.to_string()).unwrap();
                        scope.spawn(move || go(way, &from, &folder.join("to")).is_ok())
                    })
                    .collect();
                movers.into_iter().map(|mover| mover.join().unwrap()).filter(|arrived| *arrived).count()
            });
            assert_eq!((arrived, names(folder).len()), (1, 8), "{way:?}");
        });
    }

    #[test]
    fn only_a_refusal_of_the_way_itself_leads_to_the_next() {
        assert!(!is_unsupported(&ErrorKind::AlreadyExists.into()) && !is_unsupported(&ErrorKind::PermissionDenied.into()));
        assert!(is_unsupported(&ErrorKind::Unsupported.into()));
        #[cfg(unix)]
        for (code, unsupported) in [(libc::ENOTSUP, true), (libc::EINVAL, true), (libc::ENOSYS, true), (libc::EEXIST, false), (libc::EACCES, false)] {
            assert_eq!(is_unsupported(&io::Error::from_raw_os_error(code)), unsupported);
        }
    }
}
