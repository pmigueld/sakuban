use std::path::PathBuf;

use crate::host::Repository;
use crate::notices::notices;
use crate::release::name;
use crate::run::{clear, make_folder, megabytes, program, step};
use crate::{Done, linux, macos};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Format {
    App,
    Zip,
    Dmg,
    Tar,
    Deb,
    Rpm,
    AppImage,
}

impl Format {
    pub const MACOS: [Self; 3] = [Self::App, Self::Zip, Self::Dmg];
    pub const LINUX: [Self; 4] = [Self::Tar, Self::Deb, Self::Rpm, Self::AppImage];

    pub const fn name(self) -> &'static str {
        match self {
            Self::App => "app",
            Self::Zip => "zip",
            Self::Dmg => "dmg",
            Self::Tar => "tar",
            Self::Deb => "deb",
            Self::Rpm => "rpm",
            Self::AppImage => "appimage",
        }
    }

    const fn needs(self) -> Option<(&'static str, &'static str)> {
        match self {
            Self::App => Some(("codesign", "xcode-select --install")),
            Self::Zip => Some(("ditto", "xcode-select --install")),
            Self::Dmg => Some(("hdiutil", "xcode-select --install")),
            Self::Tar => Some(("tar", "your system's package tar")),
            Self::Deb => Some(("dpkg-deb", "your system's package dpkg")),
            Self::Rpm => Some(("rpmbuild", "your system's package rpm or rpm-build")),
            Self::AppImage => None,
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub struct Wish {
    pub formats: Vec<Format>,
    pub target: Option<String>,
    pub binary: Option<PathBuf>,
}

pub fn wish(args: &[String], offered: &[Format]) -> Done<Wish> {
    let mut wish = Wish { formats: offered.to_vec(), target: None, binary: None };
    let mut args = args.iter();
    while let Some(flag) = args.next() {
        let value = args.next().ok_or_else(|| format!("{flag} needs a value"))?;
        match flag.as_str() {
            "--format" => {
                let known = |name: &str| offered.iter().copied().find(|format| format.name() == name);
                let format = |name: &str| known(name).ok_or_else(|| format!("{name} cannot be made here; this system makes {}", names(offered)));
                wish.formats = value.split(',').map(format).collect::<Done<_>>()?;
            }
            "--target" => wish.target = Some(value.clone()),
            "--binary" => wish.binary = Some(value.into()),
            _ => return Err(format!("{flag} is not known; see cargo xtask")),
        }
    }
    Ok(wish)
}

fn names(formats: &[Format]) -> String {
    formats.iter().map(|format| format.name()).collect::<Vec<_>>().join(", ")
}

pub struct Plan<'a> {
    pub repository: &'a Repository,
    pub version: String,
    pub arch: String,
    pub binary: PathBuf,
    pub stage: PathBuf,
    pub notices: String,
}

impl Plan<'_> {
    pub fn artefact(&self, system: &str, ending: &str) -> PathBuf {
        self.repository.dist().join(format!("{}.{ending}", name(&self.version, system, &self.arch)))
    }
}

fn build(repository: &Repository, target: Option<&str>) -> Done<PathBuf> {
    let mut args = vec!["build", "--release", "--locked", "--package", "sakuban"];
    args.extend(target.iter().flat_map(|target| ["--target", target]));
    step("Building the release", repository.cargo(&args).env("MACOSX_DEPLOYMENT_TARGET", macos::OLDEST))?;
    Ok(target.into_iter().fold(repository.target_folder()?, |folder, target| folder.join(target)).join("release/sakuban"))
}

pub fn bundle(repository: &Repository, args: &[String]) -> Done {
    let offered: &[Format] = match std::env::consts::OS {
        "macos" => &Format::MACOS,
        "linux" => &Format::LINUX,
        other => return Err(format!("Sakuban is not packaged for {other}")),
    };
    let Wish { formats, target, binary } = wish(args, offered)?;
    let missing = formats
        .iter()
        .filter_map(|format| format.needs().filter(|(tool, _)| program(tool).is_none()))
        .map(|(tool, from)| format!("{tool} was not found; install it with {from}"));
    let missing =
        missing.chain((formats.contains(&Format::AppImage) && linux::appimagetool().is_none()).then(|| linux::NO_APPIMAGETOOL.into())).collect::<Vec<_>>();
    if !missing.is_empty() {
        return Err(missing.join("\n"));
    }
    let arch = target.as_deref().and_then(|target| target.split('-').next()).unwrap_or(std::env::consts::ARCH).to_owned();
    let binary = match binary {
        Some(binary) => binary,
        None => build(repository, target.as_deref())?,
    };
    if !binary.is_file() {
        return Err(format!("{} is not there", binary.display()));
    }
    let stage = repository.dist().join(".stage");
    clear(&stage)?;
    make_folder(&stage)?;
    let plan = Plan { repository, version: repository.version()?, arch, binary, stage, notices: notices(repository, "sakuban")? };
    let made = if cfg!(target_os = "macos") { macos::package(&plan, &formats) } else { linux::package(&plan, &formats) };
    clear(&plan.stage)?;
    for path in made? {
        println!("{}  {}", path.display(), megabytes(&path));
    }
    Ok(())
}
