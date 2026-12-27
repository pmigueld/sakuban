use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::Done;
use crate::bundle::{Format, Plan};
use crate::run::{clear, command, copy, failed, filled, make_folder, make_program, program, quiet, read, size, write};

const ID: &str = "app.sakuban.desktop";
const ICONS: [u32; 7] = [16, 32, 48, 64, 128, 256, 512];
pub const NO_APPIMAGETOOL: &str = "appimagetool was not found; get it from https://github.com/AppImage/appimagetool/releases and name it in APPIMAGETOOL";

pub fn appimagetool() -> Option<PathBuf> {
    std::env::var_os("APPIMAGETOOL").map(PathBuf::from).filter(|tool| tool.is_file()).or_else(|| program("appimagetool"))
}

pub fn newest_glibc(binary: &[u8]) -> Option<(u32, u32)> {
    const NAME: &[u8] = b"GLIBC_2.";
    let digits = |from: usize| binary[from..].iter().take(3).take_while(|byte| byte.is_ascii_digit()).fold(0, |all, byte| all * 10 + u32::from(byte - b'0'));
    let named = binary.windows(NAME.len()).enumerate().filter(|(_, part)| *part == NAME);
    named.map(|(at, _)| (2, digits(at + NAME.len()))).max()
}

pub fn date(seconds: u64) -> String {
    let days = (seconds / 86_400) as i64 + 719_468;
    let era = days.div_euclid(146_097);
    let day = days.rem_euclid(146_097);
    let year = (day - day / 1460 + day / 36_524 - day / 146_096) / 365;
    let rest = day - (365 * year + year / 4 - year / 100);
    let month = (5 * rest + 2) / 153;
    let (day, month) = (rest - (153 * month + 2) / 5 + 1, if month < 10 { month + 3 } else { month - 9 });
    format!("{:04}-{month:02}-{day:02}", year + era * 400 + i64::from(month <= 2))
}

fn deb_arch(arch: &str) -> &str {
    match arch {
        "x86_64" => "amd64",
        "aarch64" => "arm64",
        other => other,
    }
}

pub fn tree(plan: &Plan, root: &Path) -> Done {
    let (files, share) = (|name: &str| plan.repository.packaging("linux").join(name), root.join("usr/share"));
    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs();
    copy(&plan.binary, &root.join("usr/bin/sakuban"))?;
    make_program(&root.join("usr/bin/sakuban"))?;
    let entry = format!("{ID}.desktop");
    copy(&files(&entry), &share.join("applications").join(&entry))?;
    let about = format!("{ID}.metainfo.xml");
    write(&share.join("metainfo").join(&about), filled(&read(&files(&about))?, &[("VERSION", &plan.version), ("DATE", &date(now))]))?;
    let icons = share.join("icons/hicolor");
    for size in ICONS {
        copy(&plan.repository.packaging("icons").join(format!("{size}.png")), &icons.join(format!("{size}x{size}/apps/{ID}.png")))?;
    }
    copy(&plan.repository.packaging("icons/sakuban.svg"), &icons.join(format!("scalable/apps/{ID}.svg")))?;
    write(&share.join("doc/sakuban/third-party.txt"), &plan.notices)?;
    copy(&plan.repository.root.join("LICENSE"), &share.join("doc/sakuban/copyright"))
}

fn tar(plan: &Plan, tree: &Path, to: &Path) -> Done {
    let name = format!("sakuban-{}", plan.version);
    let folder = plan.stage.join(&name);
    failed("moved", tree, fs::rename(tree.join("usr"), &folder))?;
    let packed = quiet(&mut command("tar", &["--owner=0", "--group=0", "--numeric-owner", "-czf", &to.to_string_lossy(), &name], &plan.stage));
    failed("moved", &folder, fs::rename(&folder, tree.join("usr")))?;
    packed.map(drop)
}

fn deb(plan: &Plan, tree: &Path, glibc: &str, to: &Path) -> Done {
    let kilobytes = size(tree).div_ceil(1024).to_string();
    let control = read(&plan.repository.packaging("linux/control"))?;
    let values = [("VERSION", plan.version.as_str()), ("ARCH", deb_arch(&plan.arch)), ("SIZE", &kilobytes), ("GLIBC", glibc)];
    write(&tree.join("DEBIAN/control"), filled(&control, &values))?;
    let packed = quiet(&mut command("dpkg-deb", &["--root-owner-group", "--build", &tree.to_string_lossy(), &to.to_string_lossy()], &plan.stage));
    clear(&tree.join("DEBIAN"))?;
    packed.map(drop)
}

fn rpm(plan: &Plan, tree: &Path, glibc: &str, to: &Path) -> Done {
    let (spec, top) = (plan.stage.join("sakuban.spec"), plan.stage.join("rpm"));
    let text = read(&plan.repository.packaging("linux/sakuban.spec"))?;
    write(&spec, filled(&text, &[("VERSION", &plan.version), ("GLIBC", glibc), ("TREE", &tree.to_string_lossy())]))?;
    let define = format!("_topdir {}", top.display());
    let target = format!("{}-linux", plan.arch);
    quiet(&mut command("rpmbuild", &["-bb", "--target", &target, "--define", &define, &spec.to_string_lossy()], &plan.stage))?;
    let made = top.join("RPMS").join(&plan.arch);
    let packed = failed("read", &made, fs::read_dir(&made))?.flatten().next().ok_or_else(|| format!("rpmbuild left nothing in {}", made.display()))?;
    copy(&packed.path(), to)
}

#[cfg(unix)]
fn appimage(plan: &Plan, tree: &Path, to: &Path) -> Done {
    let folder = plan.stage.join("Sakuban.AppDir");
    make_folder(&folder)?;
    quiet(&mut command("cp", &["-a", &tree.join("usr").to_string_lossy(), &folder.to_string_lossy()], &plan.stage))?;
    copy(&plan.repository.packaging("linux/AppRun"), &folder.join("AppRun"))?;
    make_program(&folder.join("AppRun"))?;
    copy(&plan.repository.packaging("linux").join(format!("{ID}.desktop")), &folder.join(format!("{ID}.desktop")))?;
    copy(&plan.repository.packaging("icons/256.png"), &folder.join(format!("{ID}.png")))?;
    failed("linked", &folder, std::os::unix::fs::symlink(format!("{ID}.png"), folder.join(".DirIcon")))?;
    let tool = appimagetool().ok_or(NO_APPIMAGETOOL)?;
    let arch = if plan.arch == "aarch64" { "aarch64" } else { "x86_64" };
    let runtime = std::env::var("APPIMAGE_RUNTIME").unwrap_or_default();
    let (folder, to) = (folder.to_string_lossy(), to.to_string_lossy());
    let mut args = vec!["--appimage-extract-and-run", "--no-appstream"];
    if !runtime.is_empty() {
        args.extend(["--runtime-file", &runtime]);
    }
    args.extend([&*folder, &*to]);
    quiet(command(tool, &args, &plan.stage).env("ARCH", arch)).map(drop)
}

#[cfg(not(unix))]
fn appimage(_: &Plan, _: &Path, to: &Path) -> Done {
    make_folder(to)?;
    Err("An AppImage is made on Linux only".into())
}

pub fn package(plan: &Plan, formats: &[Format]) -> Done<Vec<PathBuf>> {
    let root = plan.stage.join("tree");
    tree(plan, &root)?;
    let binary = failed("read", &plan.binary, fs::read(&plan.binary))?;
    let glibc = newest_glibc(&binary).map_or_else(|| "2.35".into(), |(major, minor)| format!("{major}.{minor}"));
    println!("The program needs glibc {glibc}");
    let mut made = Vec::new();
    for format in formats {
        let ending = match format {
            Format::Tar => "tar.gz",
            Format::AppImage => "AppImage",
            other => other.name(),
        };
        let to = plan.artefact("linux", ending);
        clear(&to)?;
        println!("Making the {ending}…");
        match format {
            Format::Tar => tar(plan, &root, &to)?,
            Format::Deb => deb(plan, &root, &glibc, &to)?,
            Format::Rpm => rpm(plan, &root, &glibc, &to)?,
            Format::AppImage => appimage(plan, &root, &to)?,
            Format::App | Format::Zip | Format::Dmg => continue,
        }
        made.push(to);
    }
    Ok(made)
}
