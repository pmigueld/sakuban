use std::collections::HashMap;

use sakuban_core::{Proposal, ProposalFile, ProposalKind, ProposalSet, list_proposals};
use serde_json::Value;

use super::golden;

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
