use std::ffi::{OsStr, OsString};
use std::fs::File;
use std::io::{self, ErrorKind, Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum How {
    Read,
    Append,
    CreateNew,
}

fn redirected() -> io::Error {
    io::Error::other("it is a link or a special file, and Sakuban does not follow those")
}

fn parts(file: &Path) -> io::Result<(&Path, &OsStr)> {
    file.parent().zip(file.file_name()).ok_or_else(|| ErrorKind::InvalidInput.into())
}

pub(crate) fn beside(name: &OsStr) -> OsString {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let mut beside = name.to_owned();
    beside.push(format!(".{}.{}.tmp", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
    beside
}

fn whole(mut file: File) -> io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes).map(|_| bytes)
}

pub(crate) fn open(file: &Path) -> io::Result<File> {
    let (folder, name) = parts(file)?;
    Folder::in_workspace(folder)?.open(name, How::Read)
}

pub(crate) fn read(file: &Path) -> io::Result<Vec<u8>> {
    whole(open(file)?)
}

pub(crate) fn read_from(folder: &Path, name: &OsStr) -> io::Result<Vec<u8>> {
    whole(Folder::real(folder)?.open(name, How::Read)?)
}

pub(crate) fn append(file: &Path) -> io::Result<File> {
    let (folder, name) = parts(file)?;
    Folder::in_workspace(folder)?.open(name, How::Append)
}

pub(crate) fn write(file: &Path, content: &[u8]) -> io::Result<()> {
    let (folder, name) = parts(file)?;
    let folder = Folder::in_workspace(folder)?;
    let (mut opened, temp) = loop {
        let temp = beside(name);
        match folder.open(&temp, How::CreateNew) {
            Err(error) if error.kind() == ErrorKind::AlreadyExists => {}
            opened => break (opened?, temp),
        }
    };
    let moved = opened.write_all(content).and_then(|()| folder.rename(&temp, name));
    moved.inspect_err(|_| drop(folder.remove(&temp)))
}

pub(crate) fn remove(file: &Path) -> io::Result<()> {
    let (folder, name) = parts(file)?;
    Folder::in_workspace(folder)?.remove(name)
}

#[cfg(unix)]
struct Folder(File);

#[cfg(unix)]
mod at {
    use std::ffi::{CString, OsStr, c_int};
    use std::fs::File;
    use std::io;
    use std::os::fd::{AsRawFd, FromRawFd};
    use std::os::unix::ffi::OsStrExt;
    use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
    use std::path::Path;

    use super::{Folder, How, redirected};

    fn name(text: &OsStr) -> io::Result<CString> {
        Ok(CString::new(text.as_bytes())?)
    }

    fn done(answer: c_int) -> io::Result<c_int> {
        if answer < 0 { Err(io::Error::last_os_error()) } else { Ok(answer) }
    }

    fn explained(error: io::Error) -> io::Error {
        if [libc::ELOOP, libc::ENOTDIR, libc::ENXIO, libc::EMLINK].map(Some).contains(&error.raw_os_error()) { redirected() } else { error }
    }

    const FOLDER: c_int = libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC;

    impl Folder {
        pub(super) fn real(path: &Path) -> io::Result<Self> {
            File::options().read(true).custom_flags(FOLDER).open(path).map(Self).map_err(explained)
        }

        pub(super) fn in_workspace(path: &Path) -> io::Result<Self> {
            match path.parent().zip(path.file_name()) {
                Some((above, below)) => Self::real(above)?.descend(below),
                None => Self::real(path),
            }
        }

        fn at(&self, file: &OsStr, flags: c_int) -> io::Result<File> {
            let opened = unsafe { libc::openat(self.0.as_raw_fd(), name(file)?.as_ptr(), flags | libc::O_NOFOLLOW | libc::O_CLOEXEC, 0o666) };
            done(opened).map(|opened| unsafe { File::from_raw_fd(opened) }).map_err(explained)
        }

        fn descend(&self, below: &OsStr) -> io::Result<Self> {
            self.at(below, libc::O_RDONLY | FOLDER).map(Self)
        }

        pub(super) fn open(&self, file: &OsStr, how: How) -> io::Result<File> {
            let keeps = match how {
                How::Read => libc::O_RDONLY,
                How::Append => libc::O_WRONLY | libc::O_APPEND | libc::O_CREAT,
                How::CreateNew => libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL,
            };
            let opened = self.at(file, keeps | libc::O_NONBLOCK)?;
            let info = opened.metadata()?;
            if !info.is_file() || (how == How::Append && info.nlink() > 1) {
                return Err(redirected());
            }
            done(unsafe { libc::fcntl(opened.as_raw_fd(), libc::F_SETFL, keeps & libc::O_APPEND) })?;
            Ok(opened)
        }

        pub(super) fn rename(&self, from: &OsStr, to: &OsStr) -> io::Result<()> {
            let folder = self.0.as_raw_fd();
            done(unsafe { libc::renameat(folder, name(from)?.as_ptr(), folder, name(to)?.as_ptr()) }).map(drop)
        }

        pub(super) fn remove(&self, file: &OsStr) -> io::Result<()> {
            done(unsafe { libc::unlinkat(self.0.as_raw_fd(), name(file)?.as_ptr(), 0) }).map(drop)
        }
    }
}

#[cfg(not(unix))]
struct Folder(std::path::PathBuf);

#[cfg(not(unix))]
impl Folder {
    fn real(path: &Path) -> io::Result<Self> {
        if std::fs::symlink_metadata(path)?.is_dir() { Ok(Self(path.to_path_buf())) } else { Err(redirected()) }
    }

    fn in_workspace(path: &Path) -> io::Result<Self> {
        path.parent().map_or(Ok(()), |above| Self::real(above).map(drop))?;
        Self::real(path)
    }

    fn open(&self, file: &OsStr, how: How) -> io::Result<File> {
        let path = self.0.join(file);
        if std::fs::symlink_metadata(&path).is_ok_and(|info| !info.is_file()) {
            return Err(redirected());
        }
        match how {
            How::Read => File::open(path),
            How::Append => File::options().append(true).create(true).open(path),
            How::CreateNew => File::create_new(path),
        }
    }

    fn rename(&self, from: &OsStr, to: &OsStr) -> io::Result<()> {
        std::fs::rename(self.0.join(from), self.0.join(to))
    }

    fn remove(&self, file: &OsStr) -> io::Result<()> {
        std::fs::remove_file(self.0.join(file))
    }
}

#[cfg(all(test, unix))]
mod tests {
    use std::fs;
    use std::os::unix::fs::symlink;
    use std::path::PathBuf;

    use super::*;

    fn folder() -> PathBuf {
        let folder = std::env::temp_dir().join(format!("sakuban-files-{}", super::super::clock::uuid()));
        fs::create_dir_all(folder.join("runs")).unwrap();
        folder
    }

    #[test]
    fn a_file_is_replaced_and_appended_to_only_where_it_seems_to_be() {
        let above = folder();
        let (runs, other) = (above.join("runs"), above.join("other.txt"));
        fs::write(&other, "mine").unwrap();
        for (at, link) in ["soft", "hard", "dangling"].iter().enumerate() {
            let file = runs.join(link);
            match at {
                0 => symlink(&other, &file).unwrap(),
                1 => fs::hard_link(&other, &file).unwrap(),
                _ => symlink(above.join("none"), &file).unwrap(),
            }
            assert!(append(&file).unwrap_err().to_string().contains("a link"), "{link}");
            assert!(*link == "hard" || open(&file).is_err());
            write(&file, b"own").unwrap();
            append(&file).unwrap().write_all(b", more").unwrap();
            assert_eq!(read(&file).unwrap(), b"own, more");
            remove(&file).unwrap();
        }
        assert_eq!(fs::read_to_string(&other).unwrap(), "mine");
        assert_eq!((fs::read_dir(&runs).unwrap().count(), above.join("none").exists()), (0, false));
        fs::remove_dir_all(above).unwrap();
    }

    #[test]
    fn neither_the_folder_nor_the_one_above_it_may_be_a_link() {
        let above = folder();
        fs::write(above.join("runs/a"), "x").unwrap();
        symlink(above.join("runs"), above.join("linked")).unwrap();
        let outside = above.with_extension("linked");
        symlink(&above, &outside).unwrap();
        for file in [above.join("linked/a"), outside.join("runs/a")] {
            assert!(read(&file).is_err() && append(&file).is_err() && write(&file, b"y").is_err() && remove(&file).is_err());
        }
        assert_eq!(read(&above.join("runs/a")).unwrap(), b"x");
        fs::remove_file(outside).unwrap();
        fs::remove_dir_all(above).unwrap();
    }
}
