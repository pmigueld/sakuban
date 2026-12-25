mod agent;
mod claude;
mod host;

use std::ffi::OsString;

fn main() {
    let mut args = std::env::args_os().skip(1);
    let role = args.next().unwrap_or_default();
    let rest = args.collect::<Vec<OsString>>();
    let texts = || rest.iter().map(|arg| arg.to_string_lossy().into_owned()).collect::<Vec<_>>();
    let code = match role.to_str() {
        Some("wrapper") => sakuban_engine::runs::wrapper::main(rest),
        Some("agent") => agent::main(&texts()),
        Some("claude") => claude::main(&texts()),
        Some("host") => host::main(&texts()),
        _ => 64,
    };
    std::process::exit(code);
}
