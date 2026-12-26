use std::path::{Path, PathBuf};

use crate::Done;
use crate::bundle::{Format, Plan};
use crate::release::name;
use crate::run::{clear, command, copy, filled, make_program, output, quiet, read, write};

pub const OLDEST: &str = "13.0";

pub fn lay_out(plan: &Plan, app: &Path) -> Done {
    clear(app)?;
    let inside = app.join("Contents");
    let about = read(&plan.repository.packaging("macos/Info.plist"))?;
    write(&inside.join("Info.plist"), filled(&about, &[("VERSION", &plan.version), ("MACOS", OLDEST)]))?;
    write(&inside.join("Resources/Third-party licences.txt"), &plan.notices)?;
    copy(&plan.repository.packaging("icons/sakuban.icns"), &inside.join("Resources/sakuban.icns"))?;
    copy(&plan.binary, &inside.join("MacOS/sakuban"))?;
    make_program(&inside.join("MacOS/sakuban"))
}

pub fn package(plan: &Plan, formats: &[Format]) -> Done<Vec<PathBuf>> {
    println!("Making Sakuban.app…");
    let app = plan.repository.dist().join("Sakuban.app");
    lay_out(plan, &app)?;
    quiet(&mut command("plutil", &["-lint", &app.join("Contents/Info.plist").to_string_lossy()], Path::new("/")))?;
    let (script, app_path) = (plan.repository.packaging("macos/sign.sh"), app.to_string_lossy());
    let to = plan.repository.dist().join(name(&plan.version, "macos", &plan.arch));
    let (script, to) = (script.to_string_lossy(), to.to_string_lossy());
    let wanted = formats.iter().filter(|format| **format != Format::App).map(|format| format.name());
    let args = [&*script, &*app_path, &*to].into_iter().chain(wanted).collect::<Vec<_>>();
    let signed = output(command("/bin/bash", &args, &plan.repository.root).stderr(std::process::Stdio::inherit()))?;
    if !signed.status.success() {
        return Err("The app was not signed and packaged".into());
    }
    let made = String::from_utf8_lossy(&signed.stdout).lines().map(PathBuf::from).collect::<Vec<_>>();
    Ok([vec![app.clone()], made].concat())
}
