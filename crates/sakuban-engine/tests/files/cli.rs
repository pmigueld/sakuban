use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use sakuban_engine::cli::{context, propose};
use sakuban_engine::incoming::read_queue;
use sakuban_engine::{Context, context::workspace_for};
use serde_json::{Value, json};

use crate::files::support::{Folder, quiet, rerun, write};

const ASKED: &str = "SAKUBAN_AT_THE_COMMAND_LINE";

const A_FILE_AS_ROOT: [&str; 2] = [
    "sakuban: ENOTDIR: not a directory, scandir '<base>/project/proposal.md/spec'\n",
    "sakuban: <base>/project/proposal.md/spec: Not a directory (os error 20)\n",
];

static GOLDEN: LazyLock<Value> = LazyLock::new(|| {
    let file = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/golden/cli.json");
    serde_json::from_str(&std::fs::read_to_string(file).unwrap()).unwrap()
});

#[test]
fn the_command_line_answers_as_the_old_program_did() {
    rerun("files::cli::the_child_at_the_command_line", &[(ASKED, "yes")]);
}

fn queue_of(home: &Path, root: &Path) -> Value {
    let Ok(ctx) = Context::open(&workspace_for(root), Some(home), quiet()) else { return json!([]) };
    let shape = |entry: sakuban_core::IncomingEntry| json!({ "path": entry.path, "base": entry.base, "proposed": entry.proposed, "who": entry.who });
    read_queue(&ctx).into_iter().map(shape).collect()
}

#[test]
fn the_child_at_the_command_line() {
    if std::env::var(ASKED).is_err() {
        return;
    }
    let mut different = Vec::new();
    for row in GOLDEN["rows"].as_array().unwrap() {
        let folder = Folder::new();
        let base = folder.path().to_str().unwrap();
        for (path, text) in GOLDEN["files"].as_object().unwrap() {
            write(&folder.join(path), text.as_str().unwrap());
        }
        for (path, to) in GOLDEN["links"].as_object().unwrap() {
            symlink(to.as_str().unwrap(), folder.join(path)).unwrap();
        }
        let here = |text: &Value| text.as_str().unwrap().replace("<base>", base);
        std::env::set_current_dir(folder.join(row["cwd"].as_str().unwrap())).unwrap();
        unsafe {
            std::env::set_var("SAKUBAN_HOME", folder.join("home"));
            match &row["root"] {
                Value::Null => std::env::remove_var("SAKUBAN_ROOT"),
                root => std::env::set_var("SAKUBAN_ROOT", here(root)),
            }
        }
        let args: Vec<String> = row["args"].as_array().unwrap().iter().map(here).collect();
        let input = match &row["repeat"] {
            Value::Null => row["input"].as_str().unwrap().to_owned(),
            repeat => repeat[0].as_str().unwrap().repeat(repeat[1].as_u64().unwrap() as usize),
        };
        let (mut out, mut err) = (Vec::new(), Vec::new());
        let status = match args[0].as_str() {
            "context" => context(&args[1..], &mut out, &mut err),
            _ => propose(&args[1..], &mut input.as_bytes(), &mut out, &mut err),
        };
        std::env::set_current_dir("/").unwrap();
        let said = |bytes: Vec<u8>| String::from_utf8(bytes).unwrap().replace(base, "<base>");
        let queued: Vec<_> =
            ["project", "other", "empty"].iter().flat_map(|root| queue_of(&folder.join("home"), &folder.join(root)).as_array().unwrap().clone()).collect();
        let found = json!({ "status": status, "stdout": said(out), "stderr": said(err), "queued": queued });
        for (part, found) in found.as_object().unwrap() {
            let reworded = row[part] == A_FILE_AS_ROOT[0] && *found == A_FILE_AS_ROOT[1];
            if *found != row[part] && !reworded {
                different.push(format!("{} {part}\n  was {}\n  is  {found}", row["args"], row[part]));
            }
        }
    }
    assert!(different.is_empty(), "{}", different.join("\n"));
}
