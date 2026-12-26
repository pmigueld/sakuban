use std::ffi::OsStr;
use std::fs::{self, File};
use std::io::{self, ErrorKind, Read};
use std::path::Path;
use std::path::PathBuf;

use crate::runs::clock::random_bytes;

pub(crate) fn decoded(bytes: Vec<u8>) -> String {
    String::from_utf8(bytes).unwrap_or_else(|error| String::from_utf8_lossy(error.as_bytes()).into_owned())
}

pub(crate) fn text_in(mut file: File) -> io::Result<String> {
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

    use super::{Folder, Kind};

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
            let handle = File::options().read(true).custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW).open(&path)?;
            Ok(Self { path, handle })
        }

        pub(crate) fn child(&self, part: &OsStr, mode: u32) -> io::Result<Self> {
            let dir = self.handle.as_raw_fd();
            let name = name(part)?;
            let open = || done(unsafe { libc::openat(dir, name.as_ptr(), libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_RDONLY | libc::O_CLOEXEC) });
            let fd = match open() {
                Err(e) if e.kind() == io::ErrorKind::NotFound => {
                    if let Err(err) = done(unsafe { libc::mkdirat(dir, name.as_ptr(), mode as libc::mode_t) })
                        && err.kind() != io::ErrorKind::AlreadyExists
                    {
                        return Err(err);
                    }
                    open()?
                }
                other => other?,
            };
            Ok(Self { path: self.join(part), handle: unsafe { File::from_raw_fd(fd) } })
        }
        pub(crate) fn create(&self, file: &OsStr) -> io::Result<File> {
            let flags = libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL | libc::O_CLOEXEC | libc::O_NOFOLLOW;
            let fd = done(unsafe { libc::openat(self.handle.as_raw_fd(), name(file)?.as_ptr(), flags, 0o666 as libc::c_int) })?;
            Ok(unsafe { File::from_raw_fd(fd) })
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

        pub(crate) fn reader(&self, from: &OsStr) -> io::Result<File> {
            let flags = libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC;
            let opened = done(unsafe { libc::openat(self.handle.as_raw_fd(), name(from)?.as_ptr(), flags) })?;
            Ok(unsafe { File::from_raw_fd(opened) })
        }

        pub(crate) fn appender(&self, to: &OsStr) -> io::Result<File> {
            let flags = libc::O_WRONLY | libc::O_APPEND | libc::O_CREAT | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC;
            let opened = done(unsafe { libc::openat(self.handle.as_raw_fd(), name(to)?.as_ptr(), flags, 0o666 as libc::c_int) })?;
            Ok(unsafe { File::from_raw_fd(opened) })
        }

        pub(crate) fn lock(&self) -> io::Result<()> {
            self.handle.lock()
        }

        pub(super) fn move_exclusively(&self, from: &OsStr, other: &Self, to: &OsStr) -> io::Result<()> {
            rename_exclusively((self.handle.as_raw_fd(), &name(from)?), (other.handle.as_raw_fd(), &name(to)?))
        }

        pub(super) fn move_over(&self, from: &OsStr, other: &Self, to: &OsStr) -> io::Result<()> {
            done(unsafe { libc::renameat(self.handle.as_raw_fd(), name(from)?.as_ptr(), other.handle.as_raw_fd(), name(to)?.as_ptr()) }).map(drop)
        }

        pub(crate) fn link(&self, from: &OsStr, to: &OsStr) -> io::Result<()> {
            let folder = self.handle.as_raw_fd();
            done(unsafe { libc::linkat(folder, name(from)?.as_ptr(), folder, name(to)?.as_ptr(), 0) }).map(drop)
        }

        pub(crate) fn exchange(&self, from: &OsStr, to: &OsStr) -> io::Result<()> {
            let dir = self.handle.as_raw_fd();
            let (a, b) = (name(from)?, name(to)?);
            #[cfg(target_os = "linux")]
            let result = done(unsafe { libc::renameat2(dir, a.as_ptr(), dir, b.as_ptr(), libc::RENAME_EXCHANGE) });
            #[cfg(target_os = "macos")]
            let result = done(unsafe { libc::renameatx_np(dir, a.as_ptr(), dir, b.as_ptr(), libc::RENAME_SWAP) });
            #[cfg(not(any(target_os = "macos", target_os = "linux")))]
            let result: io::Result<i32> = Err(io::ErrorKind::Unsupported.into());
            result.map(drop)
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

    pub(crate) fn child(&self, part: &OsStr, _: u32) -> io::Result<Self> {
        let path = self.join(part);
        match fs::create_dir(&path) {
            Err(error) if error.kind() != ErrorKind::AlreadyExists => Err(error),
            _ if fs::symlink_metadata(&path)?.is_dir() => Ok(Self { path }),
            _ => Err(ErrorKind::NotADirectory.into()),
        }
    }

    pub(crate) fn create(&self, file: &OsStr) -> io::Result<File> {
        File::options().write(true).create_new(true).open(self.join(file))
    }

    pub(crate) fn kind(&self, of: &OsStr) -> io::Result<Kind> {
        let kind = fs::symlink_metadata(self.join(of))?.file_type();
        Ok(if kind.is_file() {
            Kind::File
        } else if kind.is_symlink() {
            Kind::Link
        } else {
            Kind::Other
        })
    }

    pub(crate) fn reader(&self, from: &OsStr) -> io::Result<File> {
        File::open(self.join(from))
    }

    pub(crate) fn appender(&self, to: &OsStr) -> io::Result<File> {
        File::options().append(true).create(true).open(self.join(to))
    }

    pub(crate) fn lock(&self) -> io::Result<()> {
        Ok(())
    }

    fn move_exclusively(&self, _: &OsStr, _: &Self, _: &OsStr) -> io::Result<()> {
        Err(ErrorKind::Unsupported.into())
    }

    fn move_over(&self, from: &OsStr, other: &Self, to: &OsStr) -> io::Result<()> {
        fs::rename(self.join(from), other.join(to))
    }

    pub(crate) fn link(&self, from: &OsStr, to: &OsStr) -> io::Result<()> {
        fs::hard_link(self.join(from), self.join(to))
    }

    pub(crate) fn exchange(&self, _: &OsStr, _: &OsStr) -> io::Result<()> {
        Err(ErrorKind::Unsupported.into())
    }

    pub(crate) fn remove(&self, file: &OsStr) -> io::Result<()> {
        fs::remove_file(self.join(file))
    }
}

impl Folder {
    pub(crate) fn join(&self, name: &OsStr) -> PathBuf {
        self.path.join(name)
    }

    pub(crate) fn read(&self, from: &OsStr) -> io::Result<String> {
        text_in(self.reader(from)?)
    }

    pub(crate) fn rename(&self, from: &OsStr, to: &OsStr) -> io::Result<()> {
        self.move_over(from, self, to)
    }

    pub(crate) fn move_to(&self, from: &OsStr, other: &Self, to: &OsStr) -> io::Result<()> {
        match self.move_exclusively(from, other, to) {
            Err(error) if is_unsupported(&error) => self.move_to_claimed(from, other, to),
            done => done,
        }
    }

    fn move_to_claimed(&self, from: &OsStr, other: &Self, to: &OsStr) -> io::Result<()> {
        self.kind(from)?;
        drop(other.create(to)?);
        self.move_over(from, other, to).inspect_err(|_| {
            if other.reader(to).and_then(|file| file.metadata()).is_ok_and(|info| info.len() == 0) {
                let _ = other.remove(to);
            }
        })
    }
}

pub(crate) fn is_unsupported(error: &io::Error) -> bool {
    #[cfg(unix)]
    if let Some(code) = error.raw_os_error() {
        return [libc::ENOTSUP, libc::EOPNOTSUPP, libc::ENOSYS, libc::EINVAL, libc::EPERM, libc::EMLINK].contains(&code);
    }
    error.kind() == ErrorKind::Unsupported
}

#[cfg(test)]
mod tests {
    use super::*;

    type Way = fn(&Folder, &OsStr, &Folder, &OsStr) -> io::Result<()>;
    const WAYS: [Way; 2] = [Folder::move_to, Folder::move_to_claimed];

    fn in_a_folder(test: impl Fn(Way, &Folder)) {
        for way in WAYS {
            let path = std::env::temp_dir().join(passing_name("moves-", "test"));
            fs::create_dir(&path).unwrap();
            test(way, &Folder::open(path.clone()).unwrap());
            fs::remove_dir_all(path).unwrap();
        }
    }

    fn names(folder: &Folder) -> Vec<String> {
        let mut names: Vec<_> = fs::read_dir(&folder.path).unwrap().map(|entry| entry.unwrap().file_name().into_string().unwrap()).collect();
        names.sort();
        names
    }

    fn write(folder: &Folder, name: &str, text: &str) {
        fs::write(folder.join(name.as_ref()), text).unwrap();
    }

    #[test]
    fn whatever_the_disk_can_do_a_text_moves_to_a_free_name_and_never_over_another() {
        in_a_folder(|go, folder| {
            let [from, to, taken] = ["from", "to", "taken"].map(OsStr::new);
            write(folder, "from", "mine");
            write(folder, "taken", "theirs");
            assert_eq!(go(folder, from, folder, taken).unwrap_err().kind(), ErrorKind::AlreadyExists);
            assert_eq!([from, taken].map(|name| folder.read(name).unwrap()), ["mine", "theirs"]);
            go(folder, from, folder, to).unwrap();
            assert_eq!((names(folder), folder.read(to).unwrap().as_str()), (vec!["taken".to_owned(), "to".to_owned()], "mine"));
            assert_eq!(go(folder, from, folder, OsStr::new("new")).unwrap_err().kind(), ErrorKind::NotFound);
            assert_eq!(names(folder), ["taken", "to"]);
        });
    }

    #[test]
    fn of_many_that_move_to_one_name_one_arrives_and_the_others_stay() {
        in_a_folder(|go, folder| {
            let arrived = std::thread::scope(|scope| {
                let movers: Vec<_> = (0..8)
                    .map(|mover| {
                        let from = format!("from-{mover}");
                        write(folder, &from, &mover.to_string());
                        scope.spawn(move || go(folder, from.as_ref(), folder, "to".as_ref()).is_ok())
                    })
                    .collect();
                movers.into_iter().map(|mover| mover.join().unwrap()).filter(|arrived| *arrived).count()
            });
            assert_eq!((arrived, names(folder).len()), (1, 8));
        });
    }

    #[test]
    fn an_empty_file_of_somebody_else_is_not_moved_over() {
        in_a_folder(|go, folder| {
            write(folder, "from", "mine");
            let there = folder.child("there".as_ref(), 0o777).unwrap();
            write(&there, "to", "");
            assert_eq!(go(folder, "from".as_ref(), &there, "to".as_ref()).unwrap_err().kind(), ErrorKind::AlreadyExists);
            assert_eq!((folder.read("from".as_ref()).unwrap().as_str(), names(&there)), ("mine", vec!["to".to_owned()]));
        });
    }

    #[test]
    fn only_a_refusal_of_the_way_itself_leads_to_another() {
        assert!(!is_unsupported(&ErrorKind::AlreadyExists.into()) && !is_unsupported(&ErrorKind::PermissionDenied.into()));
        assert!(is_unsupported(&ErrorKind::Unsupported.into()));
        #[cfg(unix)]
        for (code, unsupported) in [(libc::ENOTSUP, true), (libc::EINVAL, true), (libc::ENOSYS, true), (libc::EEXIST, false), (libc::EACCES, false)] {
            assert_eq!(is_unsupported(&io::Error::from_raw_os_error(code)), unsupported);
        }
    }
}
