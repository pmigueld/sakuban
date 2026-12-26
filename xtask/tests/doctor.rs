use std::fs;
use std::os::unix::fs::{PermissionsExt, symlink};
use std::path::{Path, PathBuf};
use std::process::Command;

use xtask::host::Repository;

struct Computer(PathBuf);

impl Drop for Computer {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

impl Computer {
    fn new(name: &str, system: &str, programs: &[(&str, &str)]) -> Self {
        let folder = std::env::temp_dir().join(format!("sakuban-doctor-{}-{name}", std::process::id()));
        let bin = folder.join("bin");
        fs::create_dir_all(&bin).unwrap();
        for tool in ["sh", "dirname", "sed", "tr", "cat"] {
            let found = ["/bin", "/usr/bin"].iter().map(|at| Path::new(at).join(tool)).find(|path| path.exists()).unwrap();
            symlink(found, bin.join(tool)).unwrap();
        }
        let uname = format!("echo {system}");
        for (program, does) in programs.iter().copied().chain([("uname", uname.as_str())]) {
            fs::write(bin.join(program), format!("#!/bin/sh\n{does}\n")).unwrap();
            fs::set_permissions(bin.join(program), fs::Permissions::from_mode(0o755)).unwrap();
        }
        Self(folder)
    }

    fn asked(&self) -> (bool, String) {
        let script = Repository::find().unwrap().root.join("xtask/doctor.sh");
        let mut doctor = Command::new("/bin/sh");
        doctor.arg(script).env_clear().env("PATH", self.0.join("bin")).env("HOME", &self.0);
        let output = doctor.output().unwrap();
        (output.status.success(), String::from_utf8(output.stdout).unwrap() + &String::from_utf8(output.stderr).unwrap())
    }
}

#[test]
fn a_computer_without_rust_is_told_how_to_get_it() {
    let (well, says) = Computer::new("bare", "Darwin", &[]).asked();
    assert!(!well);
    for part in ["missing  rustup", "https://sh.rustup.rs", "missing  git", "missing  wasm-bindgen", "warning  docker"] {
        assert!(says.contains(part), "{part}: {says}");
    }
}

#[test]
fn a_computer_with_everything_is_well() {
    let repository = Repository::find().unwrap();
    let bindgen = format!("echo wasm-bindgen {}", repository.locked("wasm-bindgen").unwrap());
    let there = ["git", "ps", "cc", "rustup", "cargo", "python3", "tla-mc", "docker", "sbx", "xcode-select"].map(|program| (program, ":"));
    let computer = Computer::new("whole", "Darwin", &[&there[..], &[("wasm-bindgen", &bindgen)]].concat());
    let toolchain = fs::read_to_string(repository.root.join("rust-toolchain.toml")).unwrap();
    let channel = toolchain.lines().find_map(|line| line.strip_prefix("channel = \"")?.strip_suffix('"')).unwrap();
    let folder = computer.0.join(".rustup/toolchains").join(format!("{channel}-aarch64-apple-darwin"));
    fs::create_dir_all(folder.join("lib/rustlib/wasm32-unknown-unknown")).unwrap();
    fs::create_dir_all(folder.join("bin")).unwrap();
    for tool in ["rustc", "clippy-driver", "rustfmt"] {
        symlink("/bin/sh", folder.join("bin").join(tool)).unwrap();
    }
    let (well, says) = computer.asked();
    assert!(well && !says.contains("missing"), "{says}");
}
