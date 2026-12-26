use std::path::{Path, PathBuf};

use crate::Done;
use crate::bundle::{Format, Plan};
use crate::run::{clear, command, copy, failed, filled, make_program, program, quiet, read, write};

pub const OLDEST: &str = "13.0";
const AD_HOC: &str = "-";

fn setting(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|value| !value.is_empty())
}

struct Notary {
    key: String,
    id: String,
    issuer: String,
}

impl Notary {
    fn known() -> Option<Self> {
        Some(Self { key: setting("APPLE_NOTARY_KEY")?, id: setting("APPLE_NOTARY_KEY_ID")?, issuer: setting("APPLE_NOTARY_ISSUER")? })
    }

    fn approve(&self, sent: &Path, stapled: &Path) -> Done {
        println!("Having Apple check {}…", sent.display());
        let (sent, folder) = (sent.to_string_lossy(), Path::new("/"));
        let submit = ["notarytool", "submit", &sent, "--key", &self.key, "--key-id", &self.id, "--issuer", &self.issuer, "--wait"];
        quiet(&mut command("xcrun", &submit, folder))?;
        quiet(&mut command("xcrun", &["stapler", "staple", &stapled.to_string_lossy()], folder)).map(drop)
    }
}

fn sign(path: &Path, identity: &str, app: bool) -> Done {
    let path = path.to_string_lossy();
    let mut args = vec!["--force", "--sign", identity];
    if identity != AD_HOC {
        args.push("--timestamp");
        args.extend(app.then_some(["--options", "runtime"]).into_iter().flatten());
    }
    args.push(&path);
    quiet(&mut command("codesign", &args, Path::new("/")))?;
    quiet(&mut command("codesign", &["--verify", "--strict", &path], Path::new("/"))).map(drop)
}

fn app(plan: &Plan, identity: &str) -> Done<PathBuf> {
    let app = plan.repository.dist().join("Sakuban.app");
    clear(&app)?;
    let inside = app.join("Contents");
    let about = read(&plan.repository.packaging("macos/Info.plist"))?;
    write(&inside.join("Info.plist"), filled(&about, &[("VERSION", &plan.version), ("MACOS", OLDEST)]))?;
    quiet(&mut command("plutil", &["-lint", &inside.join("Info.plist").to_string_lossy()], Path::new("/")))?;
    copy(&plan.repository.packaging("icons/sakuban.icns"), &inside.join("Resources/sakuban.icns"))?;
    copy(&plan.binary, &inside.join("MacOS/sakuban"))?;
    make_program(&inside.join("MacOS/sakuban"))?;
    println!("Signing {}…", if identity == AD_HOC { "for this computer only (ad hoc)" } else { "with the given identity" });
    sign(&app, identity, true)?;
    Ok(app)
}

fn zip(app: &Path, to: &Path) -> Done {
    clear(to)?;
    let args = ["-c", "-k", "--keepParent", "--sequesterRsrc", &app.to_string_lossy(), &to.to_string_lossy()];
    quiet(&mut command("ditto", &args, Path::new("/"))).map(drop)
}

#[cfg(unix)]
fn dmg(plan: &Plan, app: &Path, to: &Path) -> Done {
    let folder = plan.stage.join("dmg");
    crate::run::make_folder(&folder)?;
    let (from, here) = (app.to_string_lossy(), folder.join("Sakuban.app"));
    quiet(&mut command("ditto", &[&from, &here.to_string_lossy()], Path::new("/")))?;
    failed("linked", &folder, std::os::unix::fs::symlink("/Applications", folder.join("Applications")))?;
    clear(to)?;
    let args = ["create", "-volname", "Sakuban", "-srcfolder", &folder.to_string_lossy(), "-fs", "HFS+", "-format", "ULFO", &to.to_string_lossy()];
    quiet(&mut command("hdiutil", &args, Path::new("/"))).map(drop)
}

#[cfg(not(unix))]
fn dmg(_: &Plan, _: &Path, to: &Path) -> Done {
    failed("made", to, Err(std::io::ErrorKind::Unsupported.into()))
}

pub fn package(plan: &Plan, formats: &[Format]) -> Done<Vec<PathBuf>> {
    let identity = setting("APPLE_SIGN_IDENTITY").unwrap_or_else(|| AD_HOC.into());
    let notary = Notary::known().filter(|_| identity != AD_HOC && program("xcrun").is_some());
    println!("Making Sakuban.app…");
    let app = app(plan, &identity)?;
    if let Some(notary) = &notary {
        let sent = plan.stage.join("Sakuban.zip");
        zip(&app, &sent)?;
        notary.approve(&sent, &app)?;
    }
    let mut made = vec![app.clone()];
    if formats.contains(&Format::Zip) {
        println!("Making the zip…");
        made.push(plan.artefact("macos", "zip"));
        zip(&app, &made[made.len() - 1])?;
    }
    if formats.contains(&Format::Dmg) {
        println!("Making the disk image…");
        let image = plan.artefact("macos", "dmg");
        dmg(plan, &app, &image)?;
        if identity != AD_HOC {
            sign(&image, &identity, false)?;
        }
        if let Some(notary) = &notary {
            notary.approve(&image, &image)?;
        }
        made.push(image);
    }
    Ok(made)
}
