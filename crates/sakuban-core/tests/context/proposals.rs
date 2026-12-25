use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use sakuban_core::{
    Chapter, MergeResult, Proposal, ProposalFile, ProposalKind, ProposalSet, Section, delete_section, insert_source, list_proposals, merge, parse_chapter,
    replace_section_source, section_source, subtree_source,
};
use serde_json::Value;

use super::golden;
use super::random::Random;

fn kind_name(kind: ProposalKind) -> &'static str {
    match kind {
        ProposalKind::Change => "change",
        ProposalKind::Add => "add",
        ProposalKind::Remove => "remove",
        ProposalKind::NewChapter => "new-chapter",
        ProposalKind::RemoveChapter => "remove-chapter",
    }
}

fn assert_proposal(proposal: &Proposal, expected: &Value, what: &str) {
    let what = format!("{what}: {}", proposal.key);
    assert_eq!(kind_name(proposal.kind), golden::text(&expected[0]), "{what}");
    assert_eq!(proposal.key, golden::text(&expected[1]), "{what}");
    assert_eq!(proposal.path, golden::text(&expected[2]), "{what}");
    assert_eq!(golden::reference(proposal.section_id.as_deref()), expected[3], "{what}");
    assert_eq!(proposal.title, golden::text(&expected[4]), "{what}");
    golden::assert_text(&proposal.base, &expected[5], &what);
    golden::assert_text(&proposal.current, &expected[6], &what);
    golden::assert_text(&proposal.proposed, &expected[7], &what);
    match &proposal.insert {
        Some(insert) => golden::assert_text(insert, &expected[8], &what),
        None => assert_eq!(expected[8], Value::Null, "{what}"),
    }
    assert_eq!(golden::reference(proposal.before_id.as_deref()), expected[9], "{what}");
    assert_eq!(Value::from(proposal.edited), expected[10], "{what}");
}

#[test]
fn random_versions_of_chapters_offer_the_proposals_of_the_old_program() {
    let golden = golden::read("context-proposals.json");
    let mut count = 0;
    for (index, case) in golden::rows(&golden, "cases").iter().enumerate() {
        let what = format!("case {index}");
        let text = |value: &Value| if value.is_null() { None } else { Some(golden::stored(value)) };
        let mut now = HashMap::new();
        let mut files = Vec::new();
        for stored in golden::rows(case, "files") {
            let path = golden::text(&stored["path"]).to_owned();
            now.insert(path.clone(), text(&stored["now"]));
            files.push(ProposalFile { path, base: text(&stored["base"]), proposed: text(&stored["proposed"]) });
        }
        let ProposalSet { proposals, beyond } = list_proposals(&files, &|path| now[path].clone());
        let expected = golden::rows(case, "proposals");
        let keys = |keys: Vec<&str>| keys.join(", ");
        assert_eq!(
            keys(proposals.iter().map(|proposal| proposal.key.as_str()).collect()),
            keys(expected.iter().map(|row| golden::text(&row[1])).collect()),
            "{what}"
        );
        for (proposal, expected) in proposals.iter().zip(expected) {
            assert_proposal(proposal, expected, &what);
            count += 1;
        }
        assert_eq!(Value::from(beyond), case["beyond"], "{what}");
    }
    assert!(count > 2000);
}

const PATH: &str = "03-engine.md";

const BASE: &str = "---
title: Engine
---

# Engine <!-- section:id=\"engine\" status=\"ready\" -->

How runs work.

## Runs

A run is one model.

### Lifecycle

Queued, then running.

## Agents

Command-line tools.

## Old idea

To be dropped.

### Detail

Also dropped.
";

const LIMITS: &str = "## Limits <!-- section:id=\"limits\" -->\n\nAt most three at once.";

fn theirs() -> String {
    BASE.replace("A run is one model.", "A run is one model implementing one slice.")
        .replace("## Agents\n", &format!("{LIMITS}\n\n## Agents\n"))
        .replace("## Old idea\n\nTo be dropped.\n\n### Detail\n\nAlso dropped.\n", "")
}

fn offer(base: Option<&str>, proposed: Option<&str>, now: Option<&str>) -> ProposalSet {
    let file = ProposalFile { path: PATH.to_owned(), base: base.map(str::to_owned), proposed: proposed.map(str::to_owned) };
    list_proposals(&[file], &|_| now.map(str::to_owned))
}

fn beyond() -> ProposalSet {
    ProposalSet { proposals: Vec::new(), beyond: vec![PATH.to_owned()] }
}

fn kinds(set: &ProposalSet) -> Vec<ProposalKind> {
    set.proposals.iter().map(|proposal| proposal.kind).collect()
}

fn blank(kind: ProposalKind, key: &str, title: &str) -> Proposal {
    Proposal {
        key: key.to_owned(),
        kind,
        path: PATH.to_owned(),
        section_id: None,
        title: title.to_owned(),
        base: String::new(),
        current: String::new(),
        proposed: String::new(),
        insert: None,
        before_id: None,
        edited: false,
    }
}

#[test]
fn each_changed_added_and_removed_section_is_offered_on_its_own() {
    let was = "## Runs\n\nA run is one model.".to_owned();
    let dropped = "## Old idea\n\nTo be dropped.\n\n### Detail\n\nAlso dropped.".to_owned();
    let expected = vec![
        Proposal {
            section_id: Some("runs".to_owned()),
            base: was.clone(),
            current: was,
            proposed: "## Runs\n\nA run is one model implementing one slice.".to_owned(),
            ..blank(ProposalKind::Change, "03-engine.md#runs", "Runs")
        },
        Proposal {
            proposed: "## Limits\n\nAt most three at once.".to_owned(),
            insert: Some(LIMITS.to_owned()),
            before_id: Some("agents".to_owned()),
            ..blank(ProposalKind::Add, "03-engine.md#limits", "Limits")
        },
        Proposal {
            section_id: Some("old-idea".to_owned()),
            base: dropped.clone(),
            current: dropped,
            ..blank(ProposalKind::Remove, "03-engine.md#old-idea", "Old idea")
        },
    ];
    assert_eq!(offer(Some(BASE), Some(&theirs()), Some(BASE)), ProposalSet { proposals: expected, beyond: Vec::new() });
}

#[test]
fn what_the_author_already_has_is_left_out_and_an_edit_since_is_marked() {
    let theirs = theirs();
    assert_eq!(offer(Some(BASE), Some(&theirs), Some(&theirs)), ProposalSet::default());

    let accepted = BASE.replace("A run is one model.", "A run is one model implementing one slice.");
    assert_eq!(kinds(&offer(Some(BASE), Some(&theirs), Some(&accepted))), [ProposalKind::Add, ProposalKind::Remove]);

    let mine = BASE.replace("A run is one model.", "A run is one model, in one worktree.");
    let change = offer(Some(BASE), Some(&theirs), Some(&mine)).proposals.remove(0);
    assert_eq!(change.kind, ProposalKind::Change);
    assert_eq!(change.current, "## Runs\n\nA run is one model, in one worktree.");
    assert!(change.edited);
}

#[test]
fn markers_and_status_are_not_the_agents_to_propose() {
    let marked = BASE.replace("status=\"ready\"", "status=\"done\"").replace("## Runs", "## Runs <!-- section:id=\"runs\" -->");
    assert_eq!(offer(Some(BASE), Some(&marked), Some(BASE)), ProposalSet::default());
}

#[test]
fn a_new_chapter_and_a_removed_chapter_are_offered_whole() {
    let fresh = "# Fresh\n\nText.\n";
    let created = Proposal { proposed: fresh.to_owned(), insert: Some(fresh.to_owned()), ..blank(ProposalKind::NewChapter, PATH, "Fresh") };
    assert_eq!(offer(None, Some(fresh), None).proposals, [created]);
    let removed = Proposal { base: BASE.to_owned(), current: BASE.to_owned(), ..blank(ProposalKind::RemoveChapter, PATH, PATH) };
    assert_eq!(offer(Some(BASE), None, Some(BASE)).proposals, [removed]);
    assert_eq!(offer(Some(BASE), None, None), ProposalSet::default());
}

#[test]
fn what_cannot_be_taken_a_section_at_a_time_goes_to_the_file_diff() {
    let retitled = theirs().replace("title: Engine", "title: The engine");
    assert_eq!(offer(Some(BASE), Some(&retitled), Some(BASE)).beyond, [PATH]);
    assert_eq!(offer(Some(BASE), Some(&theirs()), None), beyond());
    let kept_child = BASE.replace("## Old idea\n\nTo be dropped.\n\n", "");
    assert_eq!(offer(Some(BASE), Some(&kept_child), Some(BASE)), beyond());
    let agents = "## Agents\n\nCommand-line tools.\n\n";
    let moved = BASE.replace(agents, "").replace("## Runs", &format!("{agents}## Runs"));
    assert_eq!(offer(Some(BASE), Some(&moved), Some(BASE)), beyond());
}

fn parse(content: &str) -> Chapter {
    parse_chapter(PATH, Arc::from(content), None)
}

fn section<'a>(chapter: &'a Chapter, id: &str) -> Option<&'a Section> {
    chapter.sections.iter().find(|section| section.id == id)
}

const NAMES: [&str; 5] = ["alpha", "beta", "gamma", "delta", "epsilon"];

fn chapter(sections: &[(&str, String)]) -> String {
    let mut text = "---\ntitle: Chapter\n---\n\n# Chapter <!-- section:id=\"chapter\" -->\n".to_owned();
    for (id, body) in sections {
        let level = if *id == "beta" { "###" } else { "##" };
        text.push_str(&format!("\n{level} {id} <!-- section:id=\"{id}\" -->\n\n{body}\n"));
    }
    text
}

fn version(random: &mut Random, who: &str, names: &[&'static str]) -> String {
    let mut sections = Vec::new();
    for name in names {
        match random.below(3) {
            0 => {}
            1 => sections.push((*name, format!("Body of {name}, by {who}."))),
            _ => sections.push((*name, format!("Body of {name}."))),
        }
    }
    chapter(&sections)
}

#[test]
fn accepting_a_proposal_writes_what_it_showed_and_leaves_every_other_section_alone() {
    let mut random = Random::new(5);
    let base = chapter(&NAMES[..4].iter().map(|name| (*name, format!("Body of {name}."))).collect::<Vec<_>>());
    let mut seen = HashSet::new();
    for _ in 0..600 {
        let proposed = version(&mut random, "the run", &NAMES);
        let now = version(&mut random, "the author", &NAMES[..4]);
        let mine = parse(&now);
        let sources = |chapter: &Chapter, without: &str| -> Vec<String> {
            chapter.sections.iter().filter(|section| section.id != without).map(|section| section_source(chapter, section)).collect()
        };
        let proposals = offer(Some(&base), Some(&proposed), Some(&now)).proposals;
        assert_eq!(proposals.iter().map(|proposal| &proposal.key).collect::<HashSet<_>>().len(), proposals.len());
        for proposal in proposals {
            seen.insert(proposal.kind);
            let id = proposal.key.split_once('#').unwrap().1;
            let own = proposal.section_id.as_deref().map(|id| section(&mine, id).unwrap());
            match proposal.kind {
                ProposalKind::Change => {
                    let after = parse(&replace_section_source(&mine, own.unwrap(), &proposal.proposed));
                    assert_eq!(section_source(&after, section(&after, id).unwrap()), proposal.proposed);
                    assert_eq!(sources(&after, id), sources(&mine, id));
                }
                ProposalKind::Add => {
                    let before = proposal.before_id.as_deref().map(|id| section(&mine, id).unwrap());
                    let after = parse(&insert_source(&mine, before, proposal.insert.as_ref().unwrap()));
                    let at = after.sections.iter().position(|section| section.id == id).unwrap();
                    assert_eq!(section_source(&after, &after.sections[at]), proposal.proposed);
                    assert_eq!(after.sections.get(at + 1).map(|next| next.id.as_str()), proposal.before_id.as_deref());
                    assert_eq!(sources(&after, id), sources(&mine, ""));
                }
                ProposalKind::Remove => {
                    assert_eq!(proposal.current, subtree_source(&mine, own.unwrap()));
                    let after = parse(&delete_section(&mine, own.unwrap()));
                    let left: Vec<String> = sources(&mine, "").into_iter().filter(|source| !proposal.current.contains(source.as_str())).collect();
                    assert_eq!(sources(&after, ""), left);
                }
                kind => panic!("{kind:?} within a chapter"),
            }
        }
    }
    assert_eq!(seen, HashSet::from([ProposalKind::Change, ProposalKind::Add, ProposalKind::Remove]));
}

#[test]
fn a_change_merges_with_the_authors_edit_of_another_line() {
    let lines = ["alpha", "beta", "gamma", "delta"];
    let runs = |at: usize, line: &str| {
        let mut body = lines;
        body[at] = line;
        chapter(&[("runs", body.join("\n")), ("agents", "Command-line tools.".to_owned())])
    };
    for run_at in 0..lines.len() {
        for author_at in (0..lines.len()).filter(|at| *at != run_at) {
            let (theirs, mine) = (runs(run_at, "by the run"), runs(author_at, "by the author"));
            let set = offer(Some(&runs(0, "alpha")), Some(&theirs), Some(&mine));
            let [proposal] = set.proposals.as_slice() else { panic!("{set:?}") };
            assert!(proposal.edited);
            let mut wanted = lines;
            wanted[run_at] = "by the run";
            wanted[author_at] = "by the author";
            let wanted = format!("## runs\n\n{}", wanted.join("\n"));
            assert_eq!(merge(&proposal.base, &proposal.current, &proposal.proposed), MergeResult::Clean(wanted));
        }
    }
}

#[test]
fn removing_a_section_the_author_wrote_in_says_so() {
    let agents = |body: &str| chapter(&[("runs", "Text.".to_owned()), ("agents", body.to_owned())]);
    let (base, mine) = (agents("Tools."), agents("Tools.\n\nA line the author added."));
    let without = chapter(&[("runs", "Text.".to_owned())]);
    let set = offer(Some(&base), Some(&without), Some(&mine));
    let [proposal] = set.proposals.as_slice() else { panic!("{set:?}") };
    assert_eq!((proposal.kind, proposal.edited), (ProposalKind::Remove, true));
    assert!(proposal.current.contains("A line the author added.") && !proposal.base.contains("A line the author added."));
}
