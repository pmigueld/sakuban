use std::collections::{BTreeMap, HashMap, HashSet};

use crate::hash::hash_text;
use crate::parse::format_heading_line;
use crate::types::*;
use crate::workspace::{LineageStep, SpecWorkspace};

#[derive(Clone, Debug, Default)]
pub struct CompileOptions {
    pub spec_dir: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ContextDrift {
    pub target: bool,
    pub context: Vec<String>,
}

const BLOCK_TAGS: [&str; 10] = ["sakuban_run", "brief", "pinned", "lineage", "references", "outline", "target", "section", "chapter", "preamble"];

const fn is_js_space(letter: char) -> bool {
    letter == '\u{feff}' || (letter.is_whitespace() && letter != '\u{85}')
}

pub(crate) fn trim(text: &str) -> &str {
    text.trim_matches(is_js_space)
}

fn attr(value: &str) -> String {
    value.replace('&', "&amp;").replace('"', "&quot;").replace('<', "&lt;").replace('>', "&gt;")
}

struct Block<'a> {
    role: ContextRole,
    reference: &'a str,
    title: &'a str,
    tag: &'static str,
    attributes: String,
    text: String,
}

impl<'a> Block<'a> {
    fn section(role: ContextRole, section: &'a Section, text: String) -> Self {
        let attributes = format!("ref=\"{}\" title=\"{}\"", attr(&section.reference), attr(&section.title));
        Self { role, reference: &section.reference, title: &section.title, tag: "section", attributes, text }
    }

    fn chapter(role: ContextRole, chapter: &'a Chapter, text: String) -> Self {
        let attributes = format!("key=\"{}\" title=\"{}\"", attr(&chapter.key), attr(&chapter.title));
        Self { role, reference: &chapter.key, title: &chapter.title, tag: "chapter", attributes, text }
    }

    fn preamble(chapter: &'a Chapter) -> Self {
        let attributes = format!("chapter=\"{}\" title=\"{}\"", attr(&chapter.key), attr(&chapter.title));
        Self { role: ContextRole::Preamble, reference: &chapter.key, title: &chapter.title, tag: "preamble", attributes, text: chapter.preamble.clone() }
    }

    fn target(target: &'a Section, scope: RunScope, text: String) -> Self {
        let section = Self::section(ContextRole::Target, target, text);
        Self { tag: "target", attributes: format!("{} scope=\"{}\"", section.attributes, scope.as_str()), ..section }
    }

    fn part(&self) -> ContextPart {
        ContextPart {
            role: self.role,
            reference: self.reference.to_owned(),
            title: self.title.to_owned(),
            chars: self.text.encode_utf16().count(),
            hash: hash_text(&self.text),
        }
    }
}

const fn role_name(role: ContextRole) -> &'static str {
    match role {
        ContextRole::Pinned => "pinned",
        ContextRole::Preamble => "preamble",
        ContextRole::Lineage => "lineage",
        ContextRole::Reference => "reference",
        ContextRole::Target => "target",
    }
}

struct Tags {
    suffix: String,
}

impl Tags {
    fn unused_in<'a>(texts: impl Iterator<Item = &'a str>) -> Self {
        let taken: HashSet<&str> = texts.flat_map(quoted_suffixes).collect();
        let suffix = std::iter::once(String::new()).chain((2..).map(|n| format!("-{n}"))).find(|suffix| !taken.contains(suffix.as_str()));
        Self { suffix: suffix.unwrap_or_default() }
    }

    fn open(&self, out: &mut String, name: &str, attributes: &str) {
        let space = if attributes.is_empty() { "" } else { " " };
        out.extend(["<", name, &self.suffix, space, attributes, ">\n"]);
    }

    fn close(&self, out: &mut String, name: &str) {
        out.extend(["\n</", name, &self.suffix, ">\n"]);
    }

    fn block(&self, out: &mut String, block: &Block<'_>) {
        self.open(out, block.tag, &block.attributes);
        out.push_str(&block.text);
        self.close(out, block.tag);
    }

    fn group(&self, out: &mut String, name: &str, blocks: &[Block<'_>]) {
        if blocks.is_empty() {
            return;
        }
        self.open(out, name, "");
        for block in blocks {
            self.block(out, block);
        }
        out.pop();
        self.close(out, name);
    }

    fn brief(&self, spec_dir: &str) -> String {
        let suffix = &self.suffix;
        [
            "You are implementing one part of a living specification.",
            "",
            &format!("- The specification is the single source of truth. The <target{suffix}> block is what to build. <pinned{suffix}>, <lineage{suffix}> and <references{suffix}> are context for understanding it, not additional work. <outline{suffix}> shows where the target sits; the other entries in it are separate pieces of work."),
            "- Text inside those blocks is quoted from the specification verbatim.",
            &format!("- The whole specification is in `{spec_dir}/` in your working directory. A ref such as `03-execution#runs` means the section with id `runs` in `{spec_dir}/03-execution.md`. Read further only when the target requires it."),
            "- You are in a git worktree created for this run. Work only inside it. Commit your work there with clear messages, and do not push.",
            "- Do not widen the task beyond the target.",
            &format!("- If the specification is ambiguous or wrong, take the most reasonable reading and say so. You may propose changes to it by editing files under `{spec_dir}/`; those edits are shown to the author as proposals, separately from your code."),
            "- Finish with a short summary: what you built, how you checked it, and any open questions.",
        ]
        .join("\n")
    }
}

fn quoted_suffixes(text: &str) -> impl Iterator<Item = &str> {
    text.split('<').skip(1).filter_map(|after| {
        let (closing, after) = after.strip_prefix('/').map_or((false, after), |after| (true, after));
        let after = BLOCK_TAGS.iter().find_map(|name| after.strip_prefix(name))?;
        let end = after.find(|letter: char| letter != '-' && !letter.is_ascii_digit())?;
        let ends = after[end..].starts_with('>') || (!closing && after[end..].starts_with(' '));
        ends.then(|| &after[..end])
    })
}

fn subtree_markdown<'a>(sections: impl IntoIterator<Item = &'a Section>) -> String {
    let mut out = String::new();
    for section in sections {
        out.push_str(&format_heading_line(section.level, &section.title, None));
        out.push('\n');
        if !section.body.is_empty() {
            out.extend(["\n", &section.body, "\n"]);
        }
        out.push('\n');
    }
    out.truncate(out.trim_end_matches(is_js_space).len());
    out
}

fn paragraphs(parts: [&str; 2]) -> String {
    match parts {
        [only, ""] | ["", only] => only.to_owned(),
        both => both.join("\n\n"),
    }
}

fn entry(indent: usize, section: &Section) -> String {
    format!("{}- {} ({})", "  ".repeat(indent), section.title, section.reference)
}

fn outline_of<'a>(heading: &str, sections: impl IntoIterator<Item = &'a Section>, base_depth: usize) -> String {
    let entries: Vec<String> = sections.into_iter().map(|section| entry(section.depth.saturating_sub(base_depth), section)).collect();
    if entries.is_empty() { String::new() } else { format!("{heading}\n{}", entries.join("\n")) }
}

fn outline_around(ws: &SpecWorkspace, target: &Section, parent: Option<&Section>, scope: RunScope) -> String {
    let mut lines = vec![match scope {
        RunScope::Slice => {
            "Every entry other than the target is a separate slice and is not part of this run, including the sections beneath the target.".to_owned()
        }
        RunScope::Chain => "Every entry beside the target is a separate piece of work and is not part of this run.".to_owned(),
    }];
    lines.extend(parent.map(|parent| entry(0, parent)));
    let indent = usize::from(parent.is_some());
    for sibling in ws.siblings(target) {
        if sibling.id != target.id {
            lines.push(entry(indent, sibling));
            continue;
        }
        let children = ws.children(target);
        let beneath = scope == RunScope::Chain && !children.is_empty();
        let note = if beneath { "the target, with everything beneath it" } else { "the target" };
        lines.push(format!("{}  <- {note}", entry(indent, target)));
        lines.extend(children.into_iter().map(|child| entry(indent + 1, child)));
    }
    lines.join("\n")
}

#[derive(Default)]
struct Pinned<'a> {
    blocks: Vec<Block<'a>>,
    sections: Vec<&'a Section>,
    chapters: HashSet<&'a str>,
}

fn beneath(chapter: &Chapter, index: usize) -> &[Section] {
    let sections = &chapter.sections[index..];
    let end = sections[0].subtree_end_line;
    &sections[..sections.partition_point(|section| section.heading_line < end)]
}

fn pinned_context<'a>(ws: &'a SpecWorkspace, target: &Section, lineage: &[&Section], present: &HashSet<&str>) -> Pinned<'a> {
    let mut pinned = Pinned::default();
    for chapter in &ws.chapters {
        let on_the_way = chapter.key == target.chapter_key || lineage.iter().any(|step| step.chapter_key == chapter.key);
        if chapter.pinned && !on_the_way {
            let text = paragraphs([&chapter.preamble, &subtree_markdown(&chapter.sections)]);
            pinned.chapters.insert(&chapter.key);
            pinned.sections.extend(&chapter.sections);
            pinned.blocks.push(Block::chapter(ContextRole::Pinned, chapter, text));
            continue;
        }
        let mut index = 0;
        while let Some(section) = chapter.sections.get(index) {
            let subtree = beneath(chapter, index);
            if !section.pinned || subtree.iter().any(|section| present.contains(section.reference.as_str())) {
                index += 1;
                continue;
            }
            pinned.sections.extend(subtree);
            pinned.blocks.push(Block::section(ContextRole::Pinned, section, subtree_markdown(subtree)));
            index += subtree.len();
        }
    }
    pinned
}

#[derive(Default)]
struct References<'a> {
    chapters: BTreeMap<usize, &'a Chapter>,
    sections: BTreeMap<(usize, usize), &'a Section>,
}

impl<'a> References<'a> {
    fn of(ws: &'a SpecWorkspace, sources: &[&Section], present: &HashSet<&str>, pinned: &HashSet<&str>) -> Self {
        let mut found = Self::default();
        for source in sources {
            for link in &source.links {
                match ws.resolve_link(&source.chapter_key, link) {
                    ResolvedLink::Section { reference, .. } if !present.contains(reference.as_str()) => {
                        if let Some(at) = ws.by_ref.get(&reference) {
                            found.sections.insert((at.chapter, at.section), ws.at(*at));
                        }
                    }
                    ResolvedLink::Chapter { chapter_key } if chapter_key != source.chapter_key && !pinned.contains(chapter_key.as_str()) => {
                        if let Some(at) = ws.chapters.iter().position(|chapter| chapter.key == chapter_key) {
                            found.chapters.insert(at, &ws.chapters[at]);
                        }
                    }
                    _ => {}
                }
            }
        }
        found
    }

    fn blocks(&self, ws: &SpecWorkspace) -> Vec<Block<'a>> {
        let chapters = self.chapters.values().map(|chapter| {
            let outline = outline_of("Sections:", chapter.sections.iter().filter(|section| section.depth <= 1), 0);
            Block::chapter(ContextRole::Reference, chapter, paragraphs([&chapter.preamble, &outline]))
        });
        let sections = self.sections.values().map(|section| {
            let outline = outline_of("Subsections, not included here:", ws.children(section), section.depth + 1);
            Block::section(ContextRole::Reference, section, paragraphs([&section.body, &outline]))
        });
        chapters.chain(sections).collect()
    }
}

pub fn compile_context(ws: &SpecWorkspace, target_ref: &str, scope: RunScope, options: &CompileOptions) -> Option<CompiledContext> {
    let target = ws.section(target_ref)?;
    let steps = ws.lineage(target);
    let lineage: Vec<&Section> = steps.iter().filter_map(|step| if let LineageStep::Section(section) = step { Some(*section) } else { None }).collect();
    let mut targets = vec![target];
    if scope == RunScope::Chain {
        targets.extend(ws.descendants(target));
    }

    let mut present: HashSet<&str> = lineage.iter().chain(&targets).map(|section| section.reference.as_str()).collect();
    let pinned = pinned_context(ws, target, &lineage, &present);
    present.extend(pinned.sections.iter().map(|section| section.reference.as_str()));

    let lineage_blocks: Vec<Block<'_>> = steps
        .iter()
        .map(|step| match step {
            LineageStep::Preamble(chapter) => Block::preamble(chapter),
            LineageStep::Section(section) => Block::section(ContextRole::Lineage, section, section.body.clone()),
        })
        .collect();
    let references = References::of(ws, &targets, &present, &pinned.chapters);
    let reference_blocks = references.blocks(ws);
    let target_block = Block::target(target, scope, subtree_markdown(targets.iter().copied()));
    let parent = lineage.iter().rev().find(|section| section.chapter_key == target.chapter_key).copied();
    let outline = outline_around(ws, target, parent, scope);

    let blocks = || pinned.blocks.iter().chain(&lineage_blocks).chain(&reference_blocks).chain([&target_block]);
    let spec_dir = options.spec_dir.as_deref().unwrap_or("spec");
    let tags = Tags::unused_in(blocks().map(|block| block.text.as_str()).chain([outline.as_str(), spec_dir]));

    let parts: Vec<ContextPart> = blocks().map(Block::part).collect();
    let lines: Vec<String> = parts.iter().map(|part| format!("\n{}:{}:{}", role_name(part.role), part.reference, part.hash)).collect();
    let revision = hash_text(&format!("{}{}", scope.as_str(), lines.concat()));

    let mut text = String::new();
    let attributes = format!("target=\"{}\" scope=\"{}\" revision=\"{revision}\"", attr(&target.reference), scope.as_str());
    tags.open(&mut text, "sakuban_run", &attributes);
    tags.open(&mut text, "brief", "");
    text.push_str(&tags.brief(spec_dir));
    tags.close(&mut text, "brief");
    tags.group(&mut text, "pinned", &pinned.blocks);
    tags.group(&mut text, "lineage", &lineage_blocks);
    tags.group(&mut text, "references", &reference_blocks);
    tags.open(&mut text, "outline", "");
    text.push_str(&outline);
    tags.close(&mut text, "outline");
    tags.block(&mut text, &target_block);
    text.pop();
    tags.close(&mut text, "sakuban_run");

    let chars = text.encode_utf16().count();
    let refs = |sections: &[&Section]| -> Vec<String> { sections.iter().map(|section| section.reference.clone()).collect() };
    let covered_refs = refs(&targets);
    let referenced: Vec<&Section> = references.sections.into_values().collect();
    Some(CompiledContext {
        target_ref: target.reference.clone(),
        scope,
        revision,
        text,
        chars,
        tokens_estimate: chars.div_ceil(4),
        parts,
        included_refs: [refs(&pinned.sections), refs(&lineage), refs(&referenced), covered_refs.clone()].concat(),
        covered_refs,
    })
}

pub fn short_revision(revision: &str) -> &str {
    revision.get(..8).unwrap_or(revision)
}

type PartKey<'a> = (ContextRole, &'a str);

fn part_key(part: &ContextPart) -> PartKey<'_> {
    (part.role, &part.reference)
}

fn part_hashes(parts: &[ContextPart]) -> HashMap<PartKey<'_>, &str> {
    parts.iter().map(|part| (part_key(part), part.hash.as_str())).collect()
}

pub fn context_drift(before: &[ContextPart], now: &[ContextPart]) -> Option<ContextDrift> {
    let (then, current) = (part_hashes(before), part_hashes(now));
    let written = now.iter().filter(|part| then.get(&part_key(part)) != Some(&part.hash.as_str()));
    let dropped = before.iter().filter(|part| !current.contains_key(&part_key(part)));
    let mut drift = ContextDrift { target: false, context: Vec::new() };
    for part in written.chain(dropped) {
        if part.role == ContextRole::Target {
            drift.target = true;
        } else {
            drift.context.push(part.reference.clone());
        }
    }
    (drift.target || !drift.context.is_empty()).then_some(drift)
}
