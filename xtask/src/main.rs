use std::process::ExitCode;

use xtask::host::Repository;
use xtask::{Done, bundle, check, comments, doctor, release, verify, web};

const USAGE: &str = "usage: cargo xtask <task>

  check [package…]     format, lints, tests and the web build of everything, or of the named packages
  web [--out folder]   the web editor, into dist/web
  bundle [options]     the desktop app for this system, into dist
      --format a,b     app, zip, dmg on macOS; tar, deb, rpm, appimage on Linux
      --target triple  build for this target instead of this computer
      --binary file    package a program that is already built
  release folder       checks that a folder holds every file of a release, and adds SHA256SUMS and NOTES.md
  verify [folder]      the TLA+ models of verify/tla
  doctor               what this computer is missing; changes nothing
  comments [path…]     comments that should not be there
  version              the version that is packaged";

fn task(args: &[String]) -> Done {
    let repository = Repository::find()?;
    let rest = args.get(1..).unwrap_or_default();
    match args.first().map(String::as_str) {
        Some("check") => check::check(&repository, rest),
        Some("web") => web::web(&repository, rest),
        Some("bundle") => bundle::bundle(&repository, rest),
        Some("release") => release::release(&repository, rest),
        Some("verify") => verify::verify(&repository, rest),
        Some("doctor") => doctor::doctor(&repository),
        Some("comments") => comments::comments(&repository, rest),
        Some("version") => {
            println!("{}", repository.version()?);
            Ok(())
        }
        _ => Err(USAGE.into()),
    }
}

fn main() -> ExitCode {
    let args = std::env::args().skip(1).collect::<Vec<_>>();
    match task(&args) {
        Ok(()) => ExitCode::SUCCESS,
        Err(problem) => {
            eprintln!("{problem}");
            ExitCode::FAILURE
        }
    }
}
