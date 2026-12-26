use std::path::Path;
use std::sync::Arc;

use sakuban_core::text::{is_blank, trim, utf16_len};
use sakuban_core::{ApiError, Chapter, Commit, RepositoryState, Section, SectionVersion, parse_chapter, section_source, slugify};

use crate::Fallible;
use crate::context::Context;
use crate::git::{COMMIT_FORMAT, GitOptions, git, observed, parse_commit_line, read_blobs, repo_info, spec_repo_path, with_repo_lock};
use crate::workspace::{list_spec_files, safe_spec_path, workspace_of};

const LOG_LIMIT: usize = 200;
const SECTION_LOG_LIMIT: usize = 150;
const LONGEST_REF: usize = 1000;
const LONGEST_MESSAGE: usize = 10_000;

pub fn chapter_history(ctx: &Context, path: Option<&str>) -> Fallible<Vec<Commit>> {
    let Some(repo) = observed(repo_info(&ctx.root)).filter(|repo| repo.head.is_some()) else { return Ok(Vec::new()) };
    let spec = spec_repo_path(ctx, &repo.paths);
    let (limit, format) = (format!("-n{LOG_LIMIT}"), format!("--format={COMMIT_FORMAT}"));
    let mut args = vec!["--literal-pathspecs", "log", &limit, &format];
    let chapter = match path.filter(|path| !path.is_empty()) {
        Some(path) => Some(format!("{spec}/{}", safe_spec_path(path)?)),
        None => None,
    };
    match &chapter {
        Some(chapter) => args.extend(["--follow", "--", chapter]),
        None => args.extend(["--", &spec]),
    }
    let log = git(&repo.paths.toplevel, &args, &GitOptions::default())?;
    Ok(if log.success() { log.text().split('\n').filter_map(parse_commit_line).collect() } else { Vec::new() })
}

fn section_then<'a>(chapter: &'a Chapter, wanted: &Section) -> Option<&'a Section> {
    chapter.sections.iter().find(|section| section.id == wanted.id).or_else(|| {
        let slug = slugify(&wanted.title);
        let mut titled = chapter.sections.iter().filter(|section| slugify(&section.title) == slug);
        titled.next().filter(|_| titled.next().is_none())
    })
}

fn change_of(block: &str) -> Option<(Commit, String)> {
    let mut lines = block.split('\n').filter(|line| !is_blank(line));
    let commit = parse_commit_line(lines.next()?)?;
    let change = lines.next_back().filter(|change| !change.starts_with('D'))?;
    Some((commit, change.rsplit('\t').next()?.to_owned()))
}

pub fn section_history(ctx: &Context, reference: &str) -> Fallible<Vec<SectionVersion>> {
    if !reference.contains('#') || utf16_len(reference) > LONGEST_REF {
        return Err(ApiError::Invalid("ref must be a section ref such as 03-execution#runs".into()));
    }
    let workspace = workspace_of(ctx, &list_spec_files(ctx)?);
    let section = workspace.section(reference).or_else(|| workspace.resolve_stored_ref(reference));
    let holds = |chapter: &&Arc<Chapter>, section: &Section| chapter.sections.iter().any(|held| std::ptr::eq(held, section));
    let Some((section, chapter)) = section.and_then(|section| Some((section, workspace.chapters.iter().find(|chapter| holds(chapter, section))?))) else {
        return Err(ApiError::NotFound(format!("There is no section {reference} in the specification")));
    };
    let working = SectionVersion { commit: None, title: section.title.clone(), source: section_source(chapter, section) };

    let Some(repo) = observed(repo_info(&ctx.root)).filter(|repo| repo.head.is_some()) else { return Ok(vec![working]) };
    let (spec, top) = (spec_repo_path(ctx, &repo.paths), &repo.paths.toplevel);
    let (limit, format, file) = (format!("-n{SECTION_LOG_LIMIT}"), format!("--format=%x1e{COMMIT_FORMAT}"), format!("{spec}/{}", chapter.path));
    let args = ["-c", "core.quotePath=false", "--literal-pathspecs", "log", "--follow", &limit, "--name-status", "-M", &format, "--", &file];
    let log = git(top, &args, &GitOptions::default())?;
    if !log.success() {
        return Ok(vec![working]);
    }
    let changes: Vec<_> = log.text().split('\x1e').filter_map(change_of).collect();
    let blobs: Vec<_> = changes.iter().map(|(commit, path)| format!("{}:{path}", commit.sha)).collect();
    let mut versions: Vec<SectionVersion> = Vec::new();
    for ((commit, path), content) in changes.into_iter().zip(read_blobs(top, &blobs)?).rev() {
        let Some(content) = content else { continue };
        let then = parse_chapter(path.strip_prefix(&format!("{spec}/")).unwrap_or(&path), content.into(), None);
        let Some(found) = section_then(&then, section) else { continue };
        let source = section_source(&then, found);
        if versions.last().is_none_or(|previous| previous.source != source) {
            versions.push(SectionVersion { commit: Some(commit), title: found.title.clone(), source });
        }
    }
    if versions.last().is_none_or(|latest| latest.source != working.source) {
        versions.push(working);
    }
    versions.reverse();
    Ok(versions)
}

pub fn checkpoint(ctx: &Context, message: &str, read_state: impl FnOnce() -> Fallible<RepositoryState>) -> Fallible<(Commit, RepositoryState)> {
    if is_blank(message) {
        return Err(ApiError::Invalid("A checkpoint needs a message".into()));
    }
    if utf16_len(message) > LONGEST_MESSAGE {
        return Err(ApiError::Invalid("The message is too long".into()));
    }
    let Some(repo) = repo_info(&ctx.root)? else {
        return Err(ApiError::Refused("This folder is not a git repository, so there is nothing to commit to.".into()));
    };
    if let Some(operation) = repo.operation {
        return Err(ApiError::Refused(format!("A {} is in progress. Finish it before making a checkpoint.", operation.as_str())));
    }
    let (spec, top) = (spec_repo_path(ctx, &repo.paths), &repo.paths.toplevel);
    with_repo_lock(&repo.paths.common_dir, || commit_specification(top, &spec, trim(message)))?;

    let head = git(top, &["log", "-1", &format!("--format={COMMIT_FORMAT}")], &GitOptions::default())?;
    let commit = parse_commit_line(trim(&head.text())).ok_or_else(|| ApiError::Failed("The checkpoint was made but could not be read back".into()))?;
    Ok((commit, read_state()?))
}

fn commit_specification(top: &Path, spec: &str, message: &str) -> Fallible<()> {
    let quiet = GitOptions { env: &[("GIT_EDITOR", Some("true"))], ..GitOptions::default() };
    let run = |args: &[&str]| git(top, &[&["--literal-pathspecs"], args, &["--", spec]].concat(), &quiet);
    let add = run(&["add", "-A"])?;
    if !add.success() {
        return Err(ApiError::Failed(format!("The specification could not be staged: {}", trim(&add.stderr))));
    }
    if run(&["diff", "--cached", "--quiet"])?.success() {
        return Err(ApiError::Refused("The specification has no uncommitted changes to checkpoint.".into()));
    }
    let commit = run(&["commit", "--quiet", "-m", message])?;
    if commit.success() {
        return Ok(());
    }
    let said = if commit.stderr.is_empty() { commit.text() } else { commit.stderr.clone() };
    let detail = trim(&said);
    let lower = detail.to_ascii_lowercase();
    if ["tell me who you are", "empty ident", "user.email", "user.name"].iter().any(|sign| lower.contains(sign)) {
        let advice = "Git does not know who you are. Set your name and email (git config --global user.name \"…\" and user.email \"…\"), then try again.";
        return Err(ApiError::Refused(advice.into()));
    }
    let detail = if detail.is_empty() { format!("exit {}", commit.code) } else { detail.to_owned() };
    Err(ApiError::Refused(format!("git commit failed: {detail}")))
}
