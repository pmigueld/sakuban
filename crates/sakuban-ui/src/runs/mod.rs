mod bits;
mod diff;
mod drift;
mod file_diff;
pub mod review;
mod words;

pub use bits::*;
pub use diff::{Diff, DiffLine, DiffLineKind, diff_view};
pub use drift::{Drift, run_drift};
pub use file_diff::{DiffOf, FileDiffs, follow_file_diffs, run_file_diff};
pub use words::{WordChange, WordChangeKind, text_diff, word_changes};

pub(crate) fn path_key(path: &str) -> String {
    path.replace('%', "%25").replace('/', "%2F")
}
