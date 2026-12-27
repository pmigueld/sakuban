use std::ffi::OsStr;
use std::fs::{self, File};
use std::io::{self, ErrorKind, Read, Write};
use std::path::Path;

use crate::moves::{Folder, passing_name};

fn redirected() -> io::Error {
    io::Error::other("it is a link or a special file, and Sakuban does not follow those")
}

fn explained(error: io::Error) -> io::Error {
    #[cfg(unix)]
    if [libc::ELOOP, libc::ENOTDIR, libc::ENXIO, libc::EMLINK].map(Some).contains(&error.raw_os_error()) {
        return redirected();
    }
    error
}

fn parts(file: &Path) -> io::Result<(&Path, &OsStr)> {
    file.parent().zip(file.file_name()).ok_or_else(|| ErrorKind::InvalidInput.into())
}

fn folder_of(file: &Path) -> io::Result<(Folder, &OsStr)> {
    let (folder, name) = parts(file)?;
    let (above, below) = parts(folder)?;
    let folder = Folder::open(above.to_path_buf()).and_then(|above| above.child(below, 0o777));
    folder.map(|folder| (folder, name)).map_err(explained)
}

pub(crate) fn make_folder(folder: &Path) -> io::Result<()> {
    let (above, below) = parts(folder)?;
    let (root, data) = parts(above)?;
    let made = Folder::open(fs::canonicalize(root)?).and_then(|root| root.child(data, 0o700)).and_then(|data| data.child(below, 0o777));
    made.map(drop).map_err(explained)
}

pub(crate) fn open(file: &Path) -> io::Result<File> {
    let (folder, name) = folder_of(file)?;
    let opened = folder.reader(name).map_err(explained)?;
    if opened.metadata()?.is_file() { waiting(opened) } else { Err(redirected()) }
}

pub(crate) fn read(file: &Path) -> io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    open(file)?.read_to_end(&mut bytes).map(|_| bytes)
}

pub(crate) fn append(file: &Path) -> io::Result<File> {
    let (folder, name) = folder_of(file)?;
    let opened = folder.appender(name).map_err(explained)?;
    let info = opened.metadata()?;
    #[cfg(unix)]
    let is_shared = std::os::unix::fs::MetadataExt::nlink(&info) > 1;
    #[cfg(not(unix))]
    let is_shared = false;
    if info.is_file() && !is_shared { waiting(opened) } else { Err(redirected()) }
}

fn waiting(opened: File) -> io::Result<File> {
    #[cfg(unix)]
    {
        let fd = std::os::fd::AsRawFd::as_raw_fd(&opened);
        let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
        if flags < 0 || unsafe { libc::fcntl(fd, libc::F_SETFL, flags & !libc::O_NONBLOCK) } < 0 {
            return Err(io::Error::last_os_error());
        }
    }
    Ok(opened)
}

pub(crate) fn write(file: &Path, content: &[u8]) -> io::Result<()> {
    let (folder, name) = folder_of(file)?;
    let passing = passing_name(&name.to_string_lossy(), "tmp");
    let passing = OsStr::new(&passing);
    let written = folder.create(passing)?.write_all(content).and_then(|()| folder.rename(passing, name));
    written.inspect_err(|_| drop(folder.remove(passing)))
}

pub(crate) fn remove(file: &Path) -> io::Result<()> {
    let (folder, name) = folder_of(file)?;
    folder.remove(name)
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
