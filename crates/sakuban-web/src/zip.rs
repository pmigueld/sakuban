use sakuban_core::SpecFile;

use crate::names::split_folder;
use crate::place::DEFAULT_SPEC_DIR;

pub struct Bundle {
    pub name: String,
    pub kind: &'static str,
    pub bytes: Vec<u8>,
}

pub fn bundle(document: &str, files: &[SpecFile]) -> Option<Bundle> {
    match files {
        [] => None,
        [file] => Some(Bundle { name: split_folder(&file.path).1.to_owned(), kind: "text/markdown", bytes: file.content.as_bytes().to_vec() }),
        files => {
            let entries: Vec<Entry<'_>> = files
                .iter()
                .map(|file| Entry { path: format!("{DEFAULT_SPEC_DIR}/{}", file.path), bytes: file.content.as_bytes(), mtime_ms: file.mtime_ms })
                .collect();
            Some(Bundle { name: format!("{document}.zip"), kind: "application/zip", bytes: stored(&entries) })
        }
    }
}

pub struct Entry<'a> {
    pub path: String,
    pub bytes: &'a [u8],
    pub mtime_ms: f64,
}

const UTF8_NAMES: u16 = 1 << 11;
const STORED: u16 = 0;
const VERSION: u16 = 20;

pub fn stored(entries: &[Entry<'_>]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut directory = Vec::new();
    for entry in entries {
        let offset = out.len() as u32;
        let described = description(entry);
        out.extend(0x0403_4b50_u32.to_le_bytes());
        out.extend(&described);
        out.extend(entry.path.as_bytes());
        out.extend(entry.bytes);
        directory.extend(0x0201_4b50_u32.to_le_bytes());
        directory.extend(VERSION.to_le_bytes());
        directory.extend(&described);
        directory.extend([0; 10]);
        directory.extend(offset.to_le_bytes());
        directory.extend(entry.path.as_bytes());
    }
    let start = out.len() as u32;
    let count = (entries.len() as u16).to_le_bytes();
    out.extend(&directory);
    out.extend(0x0605_4b50_u32.to_le_bytes());
    out.extend([0; 4]);
    out.extend(count);
    out.extend(count);
    out.extend((directory.len() as u32).to_le_bytes());
    out.extend(start.to_le_bytes());
    out.extend([0; 2]);
    out
}

fn description(entry: &Entry<'_>) -> Vec<u8> {
    let (time, date) = dos_time(entry.mtime_ms);
    let size = (entry.bytes.len() as u32).to_le_bytes();
    let mut out = Vec::with_capacity(26);
    out.extend(VERSION.to_le_bytes());
    out.extend(UTF8_NAMES.to_le_bytes());
    out.extend(STORED.to_le_bytes());
    out.extend(time.to_le_bytes());
    out.extend(date.to_le_bytes());
    out.extend(crc32(entry.bytes).to_le_bytes());
    out.extend(size);
    out.extend(size);
    out.extend((entry.path.len() as u16).to_le_bytes());
    out.extend([0; 2]);
    out
}

pub fn crc32(bytes: &[u8]) -> u32 {
    !bytes.iter().fold(!0_u32, |crc, byte| (0..8).fold(crc ^ u32::from(*byte), |crc, _| (crc >> 1) ^ (0xedb8_8320 & (crc & 1).wrapping_neg())))
}

fn dos_time(mtime_ms: f64) -> (u16, u16) {
    let seconds = (mtime_ms / 1000.0).max(0.0) as i64;
    let (days, rest) = (seconds.div_euclid(86_400), seconds.rem_euclid(86_400));
    let (year, month, day) = civil(days);
    if !(1980..=2107).contains(&year) {
        return (0, 1 << 5 | 1);
    }
    let time = (rest / 3600) << 11 | (rest / 60 % 60) << 5 | (rest % 60 / 2);
    let date = (year - 1980) << 9 | month << 5 | day;
    (time as u16, date as u16)
}

fn civil(days: i64) -> (i64, i64, i64) {
    let shifted = days + 719_468;
    let era = shifted.div_euclid(146_097);
    let of_era = shifted.rem_euclid(146_097);
    let year_of_era = (of_era - of_era / 1460 + of_era / 36_524 - of_era / 146_096) / 365;
    let of_year = of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let shifted_month = (5 * of_year + 2) / 153;
    let day = of_year - (153 * shifted_month + 2) / 5 + 1;
    let month = if shifted_month < 10 { shifted_month + 3 } else { shifted_month - 9 };
    (year_of_era + era * 400 + i64::from(month <= 2), month, day)
}
