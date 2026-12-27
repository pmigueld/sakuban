use sakuban_core::{IsolationMode, RunIsolation};

pub const fn isolation_word(mode: IsolationMode) -> &'static str {
    match mode {
        IsolationMode::Off => "on your machine",
        IsolationMode::Container => "tools in a container",
        IsolationMode::Sandbox => "in a sandbox",
    }
}

pub const fn isolation_explained(mode: IsolationMode) -> &'static str {
    match mode {
        IsolationMode::Off => "The agent and its commands run on your machine, in the run’s worktree. The network is open.",
        IsolationMode::Container => {
            "The agent runs on your machine. Its file and shell tools run in a Docker container holding a copy of the run’s work and nothing else of your machine, with no network."
        }
        IsolationMode::Sandbox => {
            "The agent and its commands run in a Docker Sandbox: a virtual machine for each run, holding a copy of the run’s work. The network is blocked except what you allow."
        }
    }
}

pub const fn run_isolation_mode(isolation: Option<&RunIsolation>) -> IsolationMode {
    match isolation {
        None => IsolationMode::Off,
        Some(RunIsolation::Container { .. }) => IsolationMode::Container,
        Some(RunIsolation::Sandbox { .. }) => IsolationMode::Sandbox,
    }
}

pub fn run_isolation_name(isolation: Option<&RunIsolation>) -> Option<&str> {
    match isolation? {
        RunIsolation::Container { volume, .. } => Some(volume),
        RunIsolation::Sandbox { sandbox } => Some(sandbox),
    }
}
