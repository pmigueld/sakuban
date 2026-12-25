#[derive(Clone, Debug)]
pub struct Session {
    reads_runs: bool,
}

impl Session {
    pub fn new(reads_runs: bool) -> Self {
        Self { reads_runs }
    }

    pub fn reads_runs(&self) -> bool {
        self.reads_runs
    }
}
