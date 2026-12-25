use std::collections::BTreeSet;

use sakuban_core::SpecWorkspace;
use sakuban_ui::document::{DocumentRow, document_rows, section_key};

use crate::support::data::file;

fn spec() -> SpecWorkspace {
    SpecWorkspace::build(
        &[
            file("01-shelf.md", "Opening words.\n\n# Shelf\n\nBooks.\n\n## Loans\n"),
            file("02-empty.md", ""),
            file("more/03-words.md", "Only words.\n"),
            file("more/04-last.md", "# Last\n"),
        ],
        None,
    )
}

fn keys(read_only: bool, raw: Option<&str>) -> Vec<String> {
    document_rows(&spec(), read_only, raw).iter().map(DocumentRow::key).collect()
}

#[test]
fn a_chapter_is_its_rule_its_opening_words_and_its_sections() {
    assert_eq!(
        keys(false, None),
        [
            "rule:01-shelf",
            "preamble:01-shelf",
            "section:01-shelf#shelf",
            "section:01-shelf#loans",
            "rule:02-empty",
            "empty:02-empty",
            "rule:more%2F03-words",
            "preamble:more%2F03-words",
            "empty:more%2F03-words",
            "rule:more%2F04-last",
            "section:more%2F04-last#last",
        ]
    );
}

#[test]
fn reading_offers_no_first_section_and_no_raw_text() {
    let reading = keys(true, Some("01-shelf"));
    assert!(reading.iter().all(|key| !key.starts_with("empty:") && !key.starts_with("raw:")), "{reading:?}");
    assert!(reading.contains(&"section:01-shelf#shelf".into()));
}

#[test]
fn raw_text_stands_in_for_everything_under_the_rule_of_its_chapter() {
    let raw = keys(false, Some("01-shelf"));
    assert_eq!(raw[..3], ["rule:01-shelf", "raw:01-shelf", "rule:02-empty"]);
}

#[test]
fn only_the_first_chapter_opens_the_page() {
    let first = |row: &DocumentRow| matches!(row, DocumentRow::Rule { first: true, .. });
    let rows = document_rows(&spec(), false, None);
    assert!(first(&rows[0]) && rows.iter().filter(|row| first(row)).count() == 1);
}

#[test]
fn no_two_names_share_a_key() {
    let names = ["a/b#c", "a%2Fb#c", "a%b#c", "a%25b#c", "a%252Fb#c"];
    let keys: BTreeSet<String> = names.into_iter().map(section_key).collect();
    assert_eq!(keys.len(), names.len());
    assert!(keys.iter().all(|key| !key.contains('/')));
}
