use std::fs;
use std::os::unix::fs::PermissionsExt;

use sakuban_core::{ApiError, RepositoryState, RunsAvailability, SectionVersion, SpecWorkspace, hash_text, section_source};
use sakuban_engine::context::Context;
use sakuban_engine::git::{read_git_state, repo_info};
use sakuban_engine::history::{chapter_history, checkpoint, section_history};
use sakuban_engine::workspace::list_spec_files;

use crate::files::support::{Dice, INTRO, Workspace, commit_all, git, start_repository, write};

fn subjects(versions: &[SectionVersion]) -> Vec<&str> {
    versions.iter().map(|version| version.commit.as_ref().map_or("working copy", |commit| commit.subject.as_str())).collect()
}

fn state(ctx: &Context) -> Result<RepositoryState, ApiError> {
    Ok(RepositoryState { git: read_git_state(ctx, repo_info(&ctx.root)?.as_ref())?, runs: RunsAvailability::default() })
}

fn refusal(ws: &Workspace, message: &str) -> ApiError {
    checkpoint(&ws.ctx, message, || panic!("the state is only read after a commit")).unwrap_err()
}

#[test]
fn versions_of_one_section_follow_the_chapter_through_a_rename_with_the_working_copy_first() {
    let ws = Workspace::new();
    let step = |path: &str, from: &str, to: &str, message: Option<&str>| {
        ws.write(path, &ws.read(path).replace(from, to));
        if let Some(message) = message {
            ws.commit(message);
        }
    };
    step("spec/01-intro.md", "Build a feature.", "Build a feature, v2.", Some("Goals v2"));
    step("spec/01-intro.md", "Nothing else.", "Nothing else at all.", Some("Non-goals edit"));
    ws.git(&["mv", "spec/01-intro.md", "spec/01-introduction.md"]);
    ws.commit("Rename chapter");
    step("spec/01-introduction.md", "Build a feature, v2.", "Build a feature, v3.", Some("Goals v3"));
    step("spec/01-introduction.md", "Build a feature, v3.", "Build a feature, draft.", None);

    let versions = section_history(&ws.ctx, "01-introduction#goals").unwrap();
    assert_eq!(subjects(&versions), ["working copy", "Goals v3", "Goals v2", "Initial"]);
    assert!(versions[0].source.contains("Build a feature, draft."));
    assert_eq!(versions[1].source, "## Goals\n\nBuild a feature, v3. See [[02-other#detail]].");
    assert!(versions[3].source.contains("Build a feature. See"));
    assert_eq!(versions[1].commit.as_ref().unwrap().author, "Test Author");

    let commits = chapter_history(&ws.ctx, Some("01-introduction.md")).unwrap();
    let named: Vec<_> = commits.iter().map(|commit| commit.subject.as_str()).collect();
    assert_eq!(named, ["Goals v3", "Rename chapter", "Non-goals edit", "Goals v2", "Initial"]);
    assert_eq!(chapter_history(&ws.ctx, None).unwrap(), commits);
    assert_eq!(chapter_history(&ws.ctx, Some("")).unwrap(), commits);
    assert_eq!(chapter_history(&ws.ctx, Some("02-other.md")).unwrap().len(), 1);
}

#[test]
fn a_chapter_keeps_its_history_whatever_its_file_name() {
    let mut names: Vec<String> = ["ñandú", "中文字書", "𠀀𠀋", "with space", "[a]*", "tab-é"].map(String::from).to_vec();
    let mut dice = Dice::new(5);
    names.extend((0..4).map(|_| format!("{}é", dice.word("abcXYZ019éñüøçßÅΩαβγдеж中文가나_-", 14))));
    for name in names {
        for ending in ["md", "MD"] {
            let path = format!("spec/02-{name}.{ending}");
            let ws = Workspace::holding(&[(&path, "# Section <!-- section:id=\"section\" -->\n\nFirst word.\n")]);
            ws.write(&path, "# Section <!-- section:id=\"section\" -->\n\nSecond word.\n");
            ws.commit("Second");
            let versions = section_history(&ws.ctx, &format!("02-{name}#section")).unwrap();
            assert_eq!(subjects(&versions), ["Second", "Initial"], "{path}");
            assert_eq!([&versions[0].source, &versions[1].source], ["# Section\n\nSecond word.", "# Section\n\nFirst word."]);
        }
    }
}

#[test]
fn a_section_is_found_in_the_past_by_its_mark_or_else_by_a_title_only_it_has() {
    let ws = Workspace::holding(&[("spec/01-a.md", "# A\n\n## Goals\n\nOne.\n\n## Twice\n\nx\n")]);
    ws.write("spec/01-a.md", "# A\n\n## Goals <!-- section:id=\"aims\" -->\n\nTwo.\n\n## Twice\n\nx\n\n## Twice\n\ny\n");
    ws.commit("Marked");
    ws.write("spec/01-a.md", "# A\n\n## Aims <!-- section:id=\"aims\" -->\n\nThree.\n\n## Twice <!-- section:id=\"only\" -->\n\nz\n");
    ws.commit("Renamed");
    let aims = section_history(&ws.ctx, "01-a#aims").unwrap();
    assert_eq!(aims.iter().map(|version| version.title.as_str()).collect::<Vec<_>>(), ["Aims", "Goals"]);
    assert_eq!(subjects(&section_history(&ws.ctx, "01-a#only").unwrap()), ["Renamed", "Initial"]);
}

#[test]
fn a_section_unchanged_since_its_last_commit_has_no_working_copy_and_unknown_ones_are_refused() {
    let ws = Workspace::new();
    let versions = section_history(&ws.ctx, "01-intro#goals").unwrap();
    assert_eq!(subjects(&versions), ["Initial"]);
    assert_eq!(section_history(&ws.ctx, "intro#goals").unwrap(), versions);
    let missing = section_history(&ws.ctx, "01-intro#missing").unwrap_err();
    assert_eq!(missing, ApiError::NotFound("There is no section 01-intro#missing in the specification".into()));
    for reference in ["01-intro", "", &format!("#{}", "x".repeat(1000))] {
        assert_eq!(section_history(&ws.ctx, reference).unwrap_err(), ApiError::Invalid("ref must be a section ref such as 03-execution#runs".into()));
    }
    assert!(matches!(chapter_history(&ws.ctx, Some("../outside.md")), Err(ApiError::Invalid(_))));
}

#[test]
fn a_deleted_and_restored_chapter_keeps_the_versions_before_it_was_deleted() {
    let ws = Workspace::new();
    ws.git(&["rm", "-q", "spec/01-intro.md"]);
    ws.commit("Delete");
    ws.write("spec/01-intro.md", &INTRO.replace("Build a feature.", "Build it again."));
    ws.commit("Restore");
    assert_eq!(subjects(&section_history(&ws.ctx, "01-intro#goals").unwrap()), ["Restore", "Initial"]);
}

#[test]
fn without_commits_only_the_working_copy_is_shown_exactly_as_the_page_reads_it() {
    let mut dice = Dice::new(3);
    for ws in [Workspace::uncommitted(&[]), Workspace::without_repository(&[])] {
        assert_eq!(chapter_history(&ws.ctx, None).unwrap(), []);
        for _ in 0..60 {
            let choices = ["# A", "## B", "### C", "## Named <!-- section:id=\"named\" -->", "", "~~~", "text"];
            let ending = dice.pick(&["\n", "\r\n"]).to_owned();
            let mut lines = vec!["# Start".to_owned()];
            for _ in 0..dice.below(8) {
                lines.push(if dice.below(3) == 0 { dice.word("#<>-! ab\t", 12) } else { (*dice.pick(&choices)).to_owned() });
            }
            ws.write("spec/one.md", &lines.join(ending));
            let built = SpecWorkspace::build(&list_spec_files(&ws.ctx).unwrap(), None);
            for section in built.sections() {
                let working = SectionVersion { commit: None, title: section.title.clone(), source: section_source(&built.chapters[0], section) };
                assert_eq!(section_history(&ws.ctx, &section.reference).unwrap(), [working]);
            }
        }
    }
}

#[test]
fn a_checkpoint_commits_the_specification_only_with_new_and_deleted_chapters() {
    let ws = Workspace::new();
    ws.write("spec/01-intro.md", &INTRO.replace("Build a feature.", "Build it."));
    ws.write("spec/03-new.md", "# New\n\nUntracked chapter.\n");
    fs::remove_file(ws.root.join("spec/02-other.md")).unwrap();
    ws.write("src/app.txt", "staged code\n");
    ws.git(&["add", "src/app.txt"]);
    ws.write("src/other.txt", "untracked code\n");

    let (commit, after) = checkpoint(&ws.ctx, "  Checkpoint the spec\n\nWith a body.\n", || state(&ws.ctx)).unwrap();
    assert_eq!((commit.subject.as_str(), commit.sha.as_str()), ("Checkpoint the spec", ws.git(&["rev-parse", "HEAD"]).as_str()));
    assert_eq!(
        ws.git(&["show", "--name-status", "--format=%B", "HEAD"]).lines().filter(|line| !line.is_empty()).collect::<Vec<_>>(),
        ["Checkpoint the spec", "With a body.", "M\tspec/01-intro.md", "D\tspec/02-other.md", "A\tspec/03-new.md"]
    );
    assert_eq!(after.git.unwrap().dirty_spec_files, Vec::<String>::new());
    assert_eq!(ws.git(&["status", "--porcelain"]), "M  src/app.txt\n?? src/other.txt");

    assert_eq!(refusal(&ws, "Again"), ApiError::Refused("The specification has no uncommitted changes to checkpoint.".into()));
    assert_eq!(refusal(&ws, " \u{feff}\n"), ApiError::Invalid("A checkpoint needs a message".into()));
    assert_eq!(refusal(&ws, &"x".repeat(10_001)), ApiError::Invalid("The message is too long".into()));
}

#[test]
fn a_checkpoint_works_from_a_folder_inside_the_repository() {
    let ws = Workspace::without_repository(&[("spec/01-a.md", "# A\n")]);
    let top = ws.root.parent().unwrap();
    start_repository(top);
    commit_all(top, "Initial");
    ws.write("spec/01-a.md", "# B\n");
    write(&top.join("beside.txt"), "x");
    checkpoint(&ws.ctx, "Deeper", || state(&ws.ctx)).unwrap();
    assert_eq!(git(top, &["show", "--name-only", "--format=", "HEAD"]), "workspace/spec/01-a.md");
    assert_eq!(subjects(&section_history(&ws.ctx, "01-a#b").unwrap()), ["Deeper"]);
}

#[test]
fn a_checkpoint_that_cannot_be_made_says_why() {
    let bare = Workspace::without_repository(&[("spec/01-a.md", "# A\n")]);
    assert_eq!(refusal(&bare, "x"), ApiError::Refused("This folder is not a git repository, so there is nothing to commit to.".into()));

    let ws = Workspace::new();
    ws.write("spec/01-intro.md", "# Changed\n");
    ws.write(".git/MERGE_HEAD", &ws.git(&["rev-parse", "HEAD"]));
    assert_eq!(refusal(&ws, "x"), ApiError::Refused("A merge is in progress. Finish it before making a checkpoint.".into()));
    fs::remove_file(ws.root.join(".git/MERGE_HEAD")).unwrap();

    let hook = ws.root.join(".git/hooks/pre-commit");
    write(&hook, "#!/bin/sh\necho 'the hook says no' >&2\nexit 1\n");
    fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();
    assert_eq!(refusal(&ws, "x"), ApiError::Refused("git commit failed: the hook says no".into()));
    write(&hook, "#!/bin/sh\nexit 1\n");
    assert_eq!(refusal(&ws, "x"), ApiError::Refused("git commit failed: exit 1".into()));
    fs::remove_file(&hook).unwrap();

    ws.git(&["config", "user.useConfigOnly", "true"]);
    ws.git(&["config", "--unset", "user.email"]);
    let nameless = refusal(&ws, "x");
    assert!(matches!(&nameless, ApiError::Refused(text) if text.starts_with("Git does not know who you are.")), "{nameless}");
    assert_eq!(ws.read("spec/01-intro.md"), "# Changed\n");
}

#[test]
fn the_first_checkpoint_of_a_new_repository_and_one_without_a_specification() {
    let ws = Workspace::uncommitted(&[("spec/01-a.md", "# A\n"), ("code.txt", "x")]);
    let (commit, _) = checkpoint(&ws.ctx, "First", || state(&ws.ctx)).unwrap();
    assert_eq!((commit.subject.as_str(), ws.git(&["ls-tree", "-r", "--name-only", "HEAD"]).as_str()), ("First", "spec/01-a.md"));

    let empty = Workspace::uncommitted(&[]);
    assert!(matches!(refusal(&empty, "x"), ApiError::Failed(text) if text.starts_with("The specification could not be staged:")));
}

#[test]
fn history_reads_the_text_git_holds_and_not_what_is_on_disk() {
    let ws = Workspace::new();
    let committed = list_spec_files(&ws.ctx).unwrap();
    ws.write("spec/01-intro.md", "# Intro <!-- section:id=\"intro\" -->\n\nGone.\n");
    let versions = section_history(&ws.ctx, "01-intro#intro").unwrap();
    assert_eq!(subjects(&versions), ["working copy", "Initial"]);
    assert_eq!(committed[0].hash, hash_text(&format!("{}\n", ws.git(&["show", "HEAD:spec/01-intro.md"]))));
    assert!(versions[1].source.contains("The product in one line."));
}

#[test]
fn two_chapters_with_one_key_each_show_their_own_text() {
    let ws = Workspace::uncommitted(&[("spec/a.MD", "\n\n# X\n\nFirst.\n")]);
    if ws.root.join("spec/a.md").exists() {
        return;
    }
    ws.write("spec/a.md", "# Y");
    ws.commit("Both");
    for (reference, title, source) in [("a#x", "X", "# X\n\nFirst.\n"), ("a#y", "Y", "# Y")] {
        let versions = section_history(&ws.ctx, reference).unwrap();
        assert_eq!((versions[0].title.as_str(), versions[0].source.trim_end()), (title, source.trim_end()));
        assert_eq!(versions.len(), 1);
    }
}
