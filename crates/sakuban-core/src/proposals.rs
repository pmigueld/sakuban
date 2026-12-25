use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use crate::api::ProposalFile;
use crate::edit::section_source;
use crate::parse::parse_chapter;
use crate::text::{is_blank, trim};
use crate::types::*;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ProposalKind {
    Change,
    Add,
    Remove,
    NewChapter,
    RemoveChapter,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Proposal {
    pub key: String,
    pub kind: ProposalKind,
    pub path: String,
    pub section_id: Option<String>,
    pub title: String,
    pub base: String,
    pub current: String,
    pub proposed: String,
    pub insert: Option<String>,
    pub before_id: Option<String>,
    pub edited: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ProposalSet {
    pub proposals: Vec<Proposal>,
    pub beyond: Vec<String>,
}

fn whole_chapter(kind: ProposalKind, path: &str, title: String) -> Proposal {
    Proposal {
        key: path.to_owned(),
        kind,
        path: path.to_owned(),
        section_id: None,
        title,
        base: String::new(),
        current: String::new(),
        proposed: String::new(),
        insert: None,
        before_id: None,
        edited: false,
    }
}

fn one_section(kind: ProposalKind, path: &str, section: &Section) -> Proposal {
    Proposal { key: format!("{path}#{}", section.id), ..whole_chapter(kind, path, section.title.clone()) }
}

fn own_text(chapter: &Chapter, section: &Section) -> String {
    let own = &chapter.lines[section.heading_line..section.own_end_line];
    let written = own.iter().rposition(|line| !is_blank(line)).unwrap_or(0);
    own[..=written].join("\n")
}

pub fn subtree_source(chapter: &Chapter, section: &Section) -> String {
    let sources: Vec<String> = subtree(chapter, section).map(|section| section_source(chapter, section)).collect();
    sources.join("\n\n")
}

fn subtree<'a>(chapter: &'a Chapter, section: &Section) -> impl Iterator<Item = &'a Section> {
    let lines = section.heading_line..section.subtree_end_line;
    chapter.sections.iter().filter(move |other| lines.contains(&other.heading_line))
}

fn opening(chapter: &Chapter) -> String {
    let end = chapter.sections.first().map_or(chapter.lines.len(), |first| first.heading_line);
    trim(&chapter.lines[..end].join("\n")).to_owned()
}

struct Version {
    chapter: Chapter,
    by_id: HashMap<String, usize>,
}

impl Version {
    fn read(path: &str, content: &str) -> Self {
        let chapter = parse_chapter(path, Arc::from(content), None);
        let by_id = chapter.sections.iter().enumerate().map(|(index, section)| (section.id.clone(), index)).collect();
        Self { chapter, by_id }
    }

    fn section(&self, id: &str) -> Option<&Section> {
        self.by_id.get(id).map(|index| &self.chapter.sections[*index])
    }

    fn has(&self, id: &str) -> bool {
        self.by_id.contains_key(id)
    }

    fn source(&self, id: &str) -> Option<String> {
        self.section(id).map(|section| section_source(&self.chapter, section))
    }

    fn order<'a>(&'a self, shared: &HashSet<&str>) -> Vec<&'a str> {
        self.chapter.sections.iter().map(|section| section.id.as_str()).filter(|id| shared.contains(id)).collect()
    }
}

struct Versions {
    base: Option<Version>,
    mine: Version,
    theirs: Version,
}

impl Versions {
    fn written(&self, path: &str, out: &mut Vec<Proposal>) -> bool {
        let sections = &self.theirs.chapter.sections;
        let mut beyond = false;
        for (index, section) in sections.iter().enumerate() {
            let proposed = section_source(&self.theirs.chapter, section);
            let base = self.base.as_ref().and_then(|base| base.source(&section.id));
            if base.as_ref() == Some(&proposed) {
                continue;
            }
            if let Some(current) = self.mine.source(&section.id) {
                if current != proposed {
                    let edited = base.as_ref() != Some(&current);
                    let base = base.unwrap_or_default();
                    out.push(Proposal {
                        section_id: Some(section.id.clone()),
                        base,
                        current,
                        proposed,
                        edited,
                        ..one_section(ProposalKind::Change, path, section)
                    });
                }
            } else if base.is_some() {
                beyond = true;
            } else {
                let next = sections[index + 1..].iter().find(|next| self.mine.has(&next.id));
                out.push(Proposal {
                    proposed,
                    insert: Some(own_text(&self.theirs.chapter, section)),
                    before_id: next.map(|next| next.id.clone()),
                    ..one_section(ProposalKind::Add, path, section)
                });
            }
        }
        beyond
    }

    fn removed(&self, path: &str, out: &mut Vec<Proposal>) -> bool {
        let Some(base) = &self.base else {
            return false;
        };
        let mut beyond = false;
        for section in &base.chapter.sections {
            if self.theirs.has(&section.id) {
                continue;
            }
            let Some(current) = self.mine.section(&section.id) else {
                continue;
            };
            if section.parent_id.as_ref().is_some_and(|parent| !self.theirs.has(parent) && self.mine.has(parent)) {
                continue;
            }
            if subtree(&base.chapter, section).any(|beneath| self.theirs.has(&beneath.id)) {
                beyond = true;
                continue;
            }
            let current = subtree_source(&self.mine.chapter, current);
            let was = subtree_source(&base.chapter, section);
            out.push(Proposal {
                section_id: Some(section.id.clone()),
                edited: current != was,
                base: was,
                current,
                ..one_section(ProposalKind::Remove, path, section)
            });
        }
        beyond
    }

    fn opening_changed(&self) -> bool {
        let theirs = opening(&self.theirs.chapter);
        theirs != opening(&self.mine.chapter) && self.base.as_ref().is_none_or(|base| theirs != opening(&base.chapter))
    }

    fn order_changed(&self) -> bool {
        let Some(base) = &self.base else {
            return false;
        };
        let everywhere = |id: &&str| self.mine.has(id) && base.has(id);
        let shared: HashSet<&str> = self.theirs.by_id.keys().map(String::as_str).filter(everywhere).collect();
        let theirs = self.theirs.order(&shared);
        theirs != base.order(&shared) && theirs != self.mine.order(&shared)
    }
}

fn chapter_proposals(path: &str, base: Option<&str>, proposed: &str, now: &str, out: &mut Vec<Proposal>) -> bool {
    let versions = Versions { base: base.map(|base| Version::read(path, base)), mine: Version::read(path, now), theirs: Version::read(path, proposed) };
    let written = versions.written(path, out);
    let removed = versions.removed(path, out);
    written || removed || versions.opening_changed() || versions.order_changed()
}

pub fn list_proposals(files: &[ProposalFile], current: &dyn Fn(&str) -> Option<String>) -> ProposalSet {
    let mut set = ProposalSet::default();
    for ProposalFile { path, base, proposed } in files {
        match (proposed, current(path)) {
            (None, None) => {}
            (None, Some(now)) => set.proposals.push(Proposal {
                edited: base.as_ref() != Some(&now),
                base: base.clone().unwrap_or_default(),
                current: now,
                ..whole_chapter(ProposalKind::RemoveChapter, path, path.clone())
            }),
            (Some(proposed), None) if base.is_none() => {
                let title = parse_chapter(path, Arc::from(proposed.as_str()), None).title;
                set.proposals.push(Proposal {
                    proposed: proposed.clone(),
                    insert: Some(proposed.clone()),
                    ..whole_chapter(ProposalKind::NewChapter, path, title)
                });
            }
            (Some(_), None) => set.beyond.push(path.clone()),
            (Some(proposed), Some(now)) => {
                if now != *proposed && chapter_proposals(path, base.as_deref(), proposed, &now, &mut set.proposals) {
                    set.beyond.push(path.clone());
                }
            }
        }
    }
    set
}
