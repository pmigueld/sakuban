use std::process::Command;

use sakuban_web::zip::{Entry, bundle, crc32, stored};

use super::Bench;

#[test]
fn the_checksum_is_the_usual_one() {
    assert_eq!(crc32(b"123456789"), 0xcbf4_3926);
    assert_eq!(crc32(b""), 0);
}

#[test]
fn another_program_reads_the_archive() {
    let folder = std::env::temp_dir().join(format!("sakuban-web-zip-{}", std::process::id()));
    std::fs::create_dir_all(&folder).unwrap();
    let archive = folder.join("document.zip");
    let moment = 1_798_161_906_000.0;
    let entries = [
        Entry { path: "spec/01-intro.md".into(), bytes: b"\xef\xbb\xbf# Intro\r\n", mtime_ms: moment },
        Entry { path: "spec/部/02-策盤.md".into(), bytes: "# 策盤\n".as_bytes(), mtime_ms: moment },
        Entry { path: "spec/empty.md".into(), bytes: b"", mtime_ms: 0.0 },
    ];
    std::fs::write(&archive, stored(&entries)).unwrap();
    let script = "import sys, zipfile, json; z = zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; print(json.dumps([[i.filename, z.read(i).hex(), list(i.date_time)] for i in z.infolist()]))";
    let output = Command::new("python3").arg("-I").arg("-c").arg(script).arg(&archive).output().unwrap();
    std::fs::remove_dir_all(&folder).unwrap();
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
    let read: Vec<(String, String, [u32; 6])> = serde_json::from_slice(&output.stdout).unwrap();
    let hex = |bytes: &[u8]| bytes.iter().map(|byte| format!("{byte:02x}")).collect::<String>();
    let expected: Vec<(String, String)> = entries.iter().map(|entry| (entry.path.clone(), hex(entry.bytes))).collect();
    assert_eq!(read.iter().map(|(path, bytes, _)| (path.clone(), bytes.clone())).collect::<Vec<_>>(), expected);
    assert_eq!(read[0].2, [2026, 12, 25, 1, 25, 6]);
    assert_eq!(read[2].2, [1980, 1, 1, 0, 0, 0]);
}

#[test]
fn one_chapter_goes_out_as_itself_and_several_as_a_specification_folder() {
    let mut bench = Bench::new(&[("part/01-a.md", "# A\n")]);
    let one = bundle("project", &bench.open().files).unwrap();
    assert_eq!((one.name.as_str(), one.kind, one.bytes.as_slice()), ("01-a.md", "text/markdown", b"# A\n".as_slice()));

    bench.storage.put("02-b.md", "# B\n");
    let both = bundle("project", &bench.open().files).unwrap();
    assert_eq!((both.name.as_str(), both.kind), ("project.zip", "application/zip"));
    let text = String::from_utf8_lossy(&both.bytes).into_owned();
    assert!(text.contains("spec/part/01-a.md") && text.contains("spec/02-b.md"));

    assert!(bundle("project", &[]).is_none());
}
