use std::io;
use std::path::Path;
use std::process::exit;

use sakuban_app::args::{self, Asked};
use sakuban_app::{login, window};

fn main() {
    let given = std::env::args_os().skip(1).collect::<Vec<_>>();
    match args::asked(&given) {
        Asked::Wrapper(args) => exit(sakuban_engine::run_wrapper(args)),
        Asked::Context(args) => exit(sakuban_engine::cli::context(&args, &mut io::stdout(), &mut io::stderr())),
        Asked::Propose(args) => exit(sakuban_engine::cli::propose(&args, &mut io::stdin(), &mut io::stdout(), &mut io::stderr())),
        Asked::Help => println!("{}", args::USAGE),
        Asked::Version => println!("sakuban {}", env!("CARGO_PKG_VERSION")),
        Asked::Picture => window::draw(),
        Asked::Window => {
            login::adopt();
            window::run(args::folder(&given, std::env::current_dir().ok().as_deref().unwrap_or(Path::new("/"))));
        }
    }
}
