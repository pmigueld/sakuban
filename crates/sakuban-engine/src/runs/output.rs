use std::fs;
use std::io::{self, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

use super::files;

const REPLAY_CHUNK: usize = 1 << 20;
const TAIL: u64 = 8192;

fn line_of(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes.strip_suffix(b"\r").unwrap_or(bytes)).into_owned()
}

#[derive(Debug)]
pub struct LineReader {
    file: PathBuf,
    offset: u64,
    rest: Vec<u8>,
}

impl LineReader {
    pub const fn new(file: PathBuf, offset: u64) -> Self {
        Self { file, offset, rest: Vec::new() }
    }

    pub const fn offset(&self) -> u64 {
        self.offset
    }

    fn reached(&self) -> u64 {
        self.offset + self.rest.len() as u64
    }

    pub fn unread(&self) -> usize {
        let grown = fs::symlink_metadata(&self.file).map_or(0, |info| info.len().saturating_sub(self.reached()));
        usize::try_from(grown).unwrap_or(usize::MAX)
    }

    pub fn read(&mut self, limit: usize, lines: &mut Vec<String>) -> usize {
        let (from, grown) = (self.reached(), self.unread());
        if grown == 0 || limit == 0 {
            return 0;
        }
        let mut chunk = Vec::new();
        let read = files::open(&self.file).and_then(|mut file| {
            file.seek(SeekFrom::Start(from))?;
            file.take(grown.min(limit) as u64).read_to_end(&mut chunk)
        });
        if read.is_ok() {
            self.push(&chunk, lines);
        }
        read.unwrap_or(0)
    }

    pub fn push(&mut self, chunk: &[u8], lines: &mut Vec<String>) {
        let mut start = 0;
        while let Some(length) = chunk[start..].iter().position(|byte| *byte == b'\n') {
            let piece = &chunk[start..start + length];
            if self.rest.is_empty() {
                lines.push(line_of(piece));
                self.offset += piece.len() as u64 + 1;
            } else {
                self.rest.extend_from_slice(piece);
                lines.push(line_of(&self.rest));
                self.offset += self.rest.len() as u64 + 1;
                self.rest.clear();
            }
            start += length + 1;
        }
        self.rest.extend_from_slice(&chunk[start..]);
    }

    pub fn finish(&mut self) -> Option<String> {
        if self.rest.is_empty() {
            return None;
        }
        let rest = std::mem::take(&mut self.rest);
        self.offset += rest.len() as u64;
        Some(line_of(&rest))
    }
}

pub fn replay_lines(file: &Path, end: Option<u64>, mut on_line: impl FnMut(&str)) -> u64 {
    let mut reader = LineReader::new(file.to_path_buf(), 0);
    let mut left = end.map_or_else(|| reader.unread(), |end| usize::try_from(end).unwrap_or(usize::MAX));
    let mut lines = Vec::new();
    loop {
        let read = reader.read(left.min(REPLAY_CHUNK), &mut lines);
        lines.drain(..).for_each(|line| on_line(&line));
        left -= read;
        if read == 0 {
            break;
        }
    }
    if let Some(line) = reader.finish() {
        on_line(&line);
    }
    reader.offset()
}

pub fn last_lines(file: &Path, count: usize) -> String {
    let read = || -> io::Result<Vec<u8>> {
        let mut file = files::open(file)?;
        let start = file.metadata()?.len().saturating_sub(TAIL);
        file.seek(SeekFrom::Start(start))?;
        let mut bytes = Vec::new();
        file.take(TAIL).read_to_end(&mut bytes)?;
        Ok(bytes)
    };
    let bytes = read().unwrap_or_default();
    let text = String::from_utf8_lossy(&bytes);
    let lines = sakuban_core::text::trim(&text).split('\n').collect::<Vec<_>>();
    lines[lines.len().saturating_sub(count)..].join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lines_come_out_the_same_however_the_output_is_cut() {
        let text = "one\r\ntwo\n\nä long line with ünicode\nrest";
        let bytes = text.as_bytes();
        for size in 1..=bytes.len() {
            let mut reader = LineReader::new(PathBuf::new(), 0);
            let mut lines = Vec::new();
            for chunk in bytes.chunks(size) {
                reader.push(chunk, &mut lines);
            }
            assert_eq!(lines, ["one", "two", "", "ä long line with ünicode"], "{size}");
            assert_eq!(reader.offset(), bytes.len() as u64 - 4);
            assert_eq!(reader.finish().as_deref(), Some("rest"));
            assert_eq!((reader.offset(), reader.finish()), (bytes.len() as u64, None));
        }
    }

    #[test]
    fn a_reader_goes_on_where_it_stopped_and_a_replay_stops_where_it_is_told() {
        let file = std::env::temp_dir().join(format!("sakuban-lines-{}", super::super::clock::uuid()));
        fs::write(&file, "a\nb\nhalf").unwrap();
        let mut reader = LineReader::new(file.clone(), 2);
        let mut lines = Vec::new();
        assert_eq!((reader.read(100, &mut lines), reader.read(100, &mut lines)), (6, 0));
        fs::write(&file, "a\nb\nhalf done\n").unwrap();
        reader.read(100, &mut lines);
        assert_eq!((lines, reader.offset()), (vec!["b".to_owned(), "half done".into()], 14));
        let mut seen = Vec::new();
        assert_eq!(replay_lines(&file, Some(4), |line| seen.push(line.to_owned())), 4);
        assert_eq!(seen, ["a", "b"]);
        assert_eq!((last_lines(&file, 2), last_lines(Path::new("/no/such/file"), 2)), ("b\nhalf done".into(), String::new()));
        fs::remove_file(&file).unwrap();
    }

    #[test]
    fn a_replay_of_a_file_that_goes_on_growing_ends_where_the_file_ended_at_first() {
        let file = std::env::temp_dir().join(format!("sakuban-lines-{}", super::super::clock::uuid()));
        fs::write(&file, "a\nb\n").unwrap();
        let mut seen = 0;
        let end = replay_lines(&file, None, |line| {
            seen += 1;
            if seen < 100 {
                fs::write(&file, format!("{}{line}\n", fs::read_to_string(&file).unwrap())).unwrap();
            }
        });
        assert_eq!((seen, end), (2, 4));
        fs::remove_file(&file).unwrap();
    }
}
