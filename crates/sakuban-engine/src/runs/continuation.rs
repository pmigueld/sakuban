use std::collections::{BTreeSet, HashMap};

use sakuban_core::text::{is_space, trim};
use sakuban_core::{CompiledContext, ContextDrift, ContextRole, DiffKind, Run, RunEndReason, RunStatus, diff_slices};

const CONTEXT_LINES: usize = 3;
const ERROR_UNITS: usize = 300;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ContextBlock {
    pub role: ContextRole,
    pub reference: String,
    pub title: String,
    pub text: String,
}

struct Tag<'a> {
    name: &'a str,
    suffix: &'a str,
    attributes: Option<&'a str>,
}

fn tag_of<'a>(line: &'a str, open: &str, names: &[&'static str]) -> Option<Tag<'a>> {
    let inner = line.strip_prefix(open)?.strip_suffix('>')?;
    let name = names.iter().find_map(|name| inner.starts_with(name).then(|| &inner[..name.len()]))?;
    let rest = &inner[name.len()..];
    let digits = rest.strip_prefix('-').map_or(0, |rest| rest.bytes().take_while(u8::is_ascii_digit).count());
    let (suffix, rest) = if digits > 0 { rest.split_at(digits + 1) } else { ("", rest) };
    match rest.strip_prefix(' ') {
        Some(attributes) => Some(Tag { name, suffix, attributes: Some(attributes) }),
        None if rest.is_empty() => Some(Tag { name, suffix, attributes: None }),
        None => None,
    }
}

fn plain_tag<'a>(line: &'a str, open: &str, names: &[&'static str]) -> Option<Tag<'a>> {
    tag_of(line, open, names).filter(|tag| tag.attributes.is_none())
}

fn attribute(attributes: &str, name: &str) -> Option<String> {
    let opening = format!("{name}=\"");
    let at = attributes.match_indices(&opening).map(|(at, _)| at).find(|at| attributes[..*at].chars().next_back().is_none_or(is_space))?;
    let value = &attributes[at + opening.len()..];
    let value = &value[..value.find('"')?];
    Some(value.replace("&quot;", "\"").replace("&lt;", "<").replace("&gt;", ">").replace("&amp;", "&"))
}

const GROUPS: [&str; 3] = ["pinned", "lineage", "references"];
const SKIPPED: [&str; 2] = ["brief", "outline"];
const BLOCKS: [&str; 4] = ["section", "chapter", "preamble", "target"];

pub fn context_blocks(text: &str) -> Vec<ContextBlock> {
    let mut blocks = Vec::new();
    let mut group = None;
    let mut lines = text.split('\n');
    while let Some(line) = lines.next() {
        if let Some(skip) = plain_tag(line, "<", &SKIPPED) {
            let end = format!("</{}{}>", skip.name, skip.suffix);
            lines.by_ref().find(|line| *line == end);
        } else if let Some(start) = plain_tag(line, "<", &GROUPS) {
            group = Some(match start.name {
                "pinned" => ContextRole::Pinned,
                "lineage" => ContextRole::Lineage,
                _ => ContextRole::Reference,
            });
        } else if plain_tag(line, "</", &GROUPS).is_some() {
            group = None;
        } else if let Some(Tag { name, suffix, attributes: Some(attributes) }) = tag_of(line, "<", &BLOCKS) {
            let (role, key) = match name {
                "target" => (Some(ContextRole::Target), "ref"),
                "preamble" => (Some(ContextRole::Preamble), "chapter"),
                "chapter" => (group, "key"),
                _ => (group, "ref"),
            };
            let (Some(role), Some(reference)) = (role, attribute(attributes, key)) else { continue };
            let end = format!("</{name}{suffix}>");
            let body = lines.by_ref().take_while(|line| *line != end).collect::<Vec<_>>();
            let title = attribute(attributes, "title").unwrap_or_else(|| reference.clone());
            blocks.push(ContextBlock { role, reference, title, text: body.join("\n") });
        }
    }
    blocks
}

const fn role_label(role: ContextRole) -> &'static str {
    match role {
        ContextRole::Pinned => "Pinned context",
        ContextRole::Preamble => "Chapter preamble",
        ContextRole::Lineage => "Lineage",
        ContextRole::Reference => "Reference",
        ContextRole::Target => "Target",
    }
}

fn unified_diff(before: &str, after: &str) -> String {
    let (old, new) = (before.split('\n').collect::<Vec<_>>(), after.split('\n').collect::<Vec<_>>());
    let parts = diff_slices(&old, &new);
    let mut hunks = Vec::new();
    let mut open: Option<Hunk> = None;
    let (mut at_old, mut at_new) = (0, 0);
    for (index, part) in parts.iter().enumerate() {
        match part.kind {
            DiffKind::Same => {
                let last = index + 1 == parts.len();
                if let Some(mut hunk) = open.take() {
                    let joins = part.count <= CONTEXT_LINES * 2 && !last;
                    let shown = if joins { part.count } else { part.count.min(CONTEXT_LINES) };
                    hunk.keep(&old[at_old..at_old + shown]);
                    if joins { open = Some(hunk) } else { hunks.push(hunk) }
                }
                at_old += part.count;
                at_new += part.count;
            }
            DiffKind::Added | DiffKind::Removed => {
                let hunk = open.get_or_insert_with(|| {
                    let before = if index == 0 { 0 } else { parts[index - 1].count.min(CONTEXT_LINES) };
                    let mut hunk = Hunk { old: (at_old - before, 0), new: (at_new - before, 0), lines: Vec::new() };
                    hunk.keep(&old[at_old - before..at_old]);
                    hunk
                });
                if part.kind == DiffKind::Added {
                    hunk.lines.extend(new[at_new..at_new + part.count].iter().map(|line| format!("+{line}")));
                    hunk.new.1 += part.count;
                    at_new += part.count;
                } else {
                    hunk.lines.extend(old[at_old..at_old + part.count].iter().map(|line| format!("-{line}")));
                    hunk.old.1 += part.count;
                    at_old += part.count;
                }
            }
        }
    }
    hunks.extend(open);
    hunks.iter().map(Hunk::text).collect::<Vec<_>>().join("\n")
}

struct Hunk {
    old: (usize, usize),
    new: (usize, usize),
    lines: Vec<String>,
}

impl Hunk {
    fn keep(&mut self, lines: &[&str]) {
        self.lines.extend(lines.iter().map(|line| format!(" {line}")));
        self.old.1 += lines.len();
        self.new.1 += lines.len();
    }

    fn text(&self) -> String {
        let head = format!("@@ -{},{} +{},{} @@", self.old.0 + 1, self.old.1, self.new.0 + 1, self.new.1);
        std::iter::once(head).chain(self.lines.iter().cloned()).collect::<Vec<_>>().join("\n")
    }
}

fn fence(text: &str) -> String {
    let longest = text.split(|letter| letter != '`').map(str::len).max().unwrap_or(0);
    "`".repeat(longest.max(2) + 1)
}

pub fn unfinished_reason(status: RunStatus, end_reason: Option<RunEndReason>, error: Option<&str>) -> Option<String> {
    if !matches!(status, RunStatus::Failed | RunStatus::Cancelled) {
        return None;
    }
    let reason = match end_reason {
        Some(RunEndReason::UsageLimit) => "the account behind you reached its usage limit",
        Some(RunEndReason::SignIn) => "your sign-in failed",
        Some(RunEndReason::ProviderError) => "the model provider failed",
        Some(RunEndReason::Timeout) => "it ran past its time limit",
        Some(RunEndReason::Cancelled) => "the author stopped it",
        Some(RunEndReason::Interrupted) => "the machine or Sakuban stopped while you were working",
        Some(RunEndReason::BringOutFailed) => "Sakuban could not bring your work out of your container or sandbox, where it still is, as you left it",
        Some(RunEndReason::AgentError) => {
            let error = one_line(error.unwrap_or_default());
            if error.is_empty() {
                return Some("it ended with an error".into());
            }
            return Some(format!("it ended with an error: \"{}\"", shortened(&error)));
        }
        Some(RunEndReason::Completed | RunEndReason::SetupFailed | RunEndReason::SpawnFailed) | None => "it did not finish",
    };
    Some(reason.to_owned())
}

pub fn unfinished_reason_of(run: &Run) -> Option<String> {
    unfinished_reason(run.status, run.end_reason, run.error.as_deref())
}

fn one_line(text: &str) -> String {
    trim(text).split(is_space).filter(|word| !word.is_empty()).collect::<Vec<_>>().join(" ")
}

fn shortened(text: &str) -> String {
    let units = text.encode_utf16().collect::<Vec<_>>();
    if units.len() > ERROR_UNITS { format!("{}…", String::from_utf16_lossy(&units[..ERROR_UNITS])) } else { text.to_owned() }
}

#[derive(Clone, Copy, Debug)]
pub struct ContinuationInput<'a> {
    pub parent_run_id: &'a str,
    pub before: &'a str,
    pub now: &'a CompiledContext,
    pub drift: &'a ContextDrift,
    pub unfinished: Option<&'a str>,
}

pub fn build_continuation_note(input: ContinuationInput<'_>) -> String {
    let ContinuationInput { parent_run_id, before, now, drift, unfinished } = input;
    let then = Blocks::of(before);
    let current = Blocks::of(&now.text);

    let mut out = vec![
        format!(r#"<sakuban_continue run="{parent_run_id}" target="{}" scope="{}" revision="{}">"#, now.target_ref, now.scope.as_str(), now.revision),
        "The author has changed the specification since your last turn on this run. Nothing else is being asked of you.".into(),
    ];
    if let Some(unfinished) = unfinished.filter(|reason| !reason.is_empty()) {
        out.push(String::new());
        out.push(format!(
            "Your last turn did not finish: {unfinished}. Your work so far is committed on this branch; carry on from where the worktree stands."
        ));
    }
    out.extend([
        String::new(),
        format!(
            "- Bring the work in this worktree in line with the specification as it is now. The target is still {}; do not widen the task.",
            now.target_ref
        ),
        "- The copy of the specification in your worktree is the version you started from. The changes are below; they are the only new input.".into(),
        "- Commit your work with clear messages, do not push, and finish with a short summary: what you changed, how you checked it, and any open questions."
            .into(),
        String::new(),
        "## What changed".into(),
        String::new(),
    ]);
    if drift.target {
        out.push(format!("- The target, {}, changed.", now.target_ref));
    }
    if !drift.context.is_empty() {
        let mut named = BTreeSet::new();
        let once = drift.context.iter().filter(|reference| named.insert(reference.as_str())).map(String::as_str).collect::<Vec<_>>();
        out.push(format!("- Context changed: {}.", once.join(", ")));
    }
    out.push(String::new());

    let gone = then.order.iter().filter(|key| !current.blocks.contains_key(*key));
    let mut differs = false;
    for key in current.order.iter().chain(gone) {
        let (old, fresh) = (then.blocks.get(key), current.blocks.get(key));
        let (Some(block), state) = (match (old, fresh) {
            (Some(old), Some(fresh)) if old.text == fresh.text => continue,
            (Some(_), Some(fresh)) => (Some(fresh), "changed"),
            (None, fresh) => (fresh, "added"),
            (old, None) => (old, "removed"),
        }) else {
            continue;
        };
        let text = |block: Option<&ContextBlock>| block.map(|block| block.text.clone()).unwrap_or_default();
        let body = unified_diff(&text(old), &text(fresh));
        let marks = fence(&body);
        out.push(format!("### {}: {} ({}), {state}\n\n{marks}diff\n{body}\n{marks}", role_label(block.role), block.title, block.reference));
        out.push(String::new());
        differs = true;
    }
    if !differs {
        out.extend(["(The parts differ only in how they are arranged.)".into(), String::new()]);
    }
    out.extend(["</sakuban_continue>".into(), String::new()]);
    out.join("\n")
}

type BlockKey = (ContextRole, String);

struct Blocks {
    order: Vec<BlockKey>,
    blocks: HashMap<BlockKey, ContextBlock>,
}

impl Blocks {
    fn of(text: &str) -> Self {
        let mut found = Self { order: Vec::new(), blocks: HashMap::new() };
        for block in context_blocks(text) {
            let key = (block.role, block.reference.clone());
            if found.blocks.insert(key.clone(), block).is_none() {
                found.order.push(key);
            }
        }
        found
    }
}

#[derive(Clone, Copy, Debug)]
pub struct ResumeInput<'a> {
    pub parent_run_id: &'a str,
    pub target_ref: &'a str,
    pub scope: &'a str,
    pub revision: &'a str,
    pub unfinished: &'a str,
}

pub fn build_resume_note(input: ResumeInput<'_>) -> String {
    let ResumeInput { parent_run_id, target_ref, scope, revision, unfinished } = input;
    [
        format!(r#"<sakuban_resume run="{parent_run_id}" target="{target_ref}" scope="{scope}" revision="{revision}">"#),
        format!(
            "Your last turn on this run did not finish: {unfinished}. Nothing else is being asked of you, and the specification has not changed."
        ),
        String::new(),
        format!(
            "- Carry on with the same task from where the worktree stands. Your work so far, including anything you left uncommitted, is committed on this branch. The target is still {target_ref}; do not widen the task."
        ),
        "- Commit your work with clear messages, do not push, and finish with a short summary: what you changed, how you checked it, and any open questions."
            .into(),
        "</sakuban_resume>".into(),
        String::new(),
    ]
    .join("\n")
}
