use sakuban_core::SpecWorkspace;
use sakuban_ui::document::{LinkQuery, link_query_at, match_sections};

use crate::support::data::file;

fn asked(value: &str) -> Option<LinkQuery> {
    link_query_at(value, value.len())
}

#[test]
fn a_link_is_asked_for_from_the_last_brackets_up_to_the_caret() {
    let query = |start, text: &str| Some(LinkQuery { start, text: text.into() });
    assert_eq!(asked("See [[lo"), query(4, "lo"));
    assert_eq!(asked("[["), query(0, ""));
    assert_eq!(asked("[[[lo"), query(1, "lo"));
    assert_eq!(asked("[[a]] and [[é b"), query(10, "é b"));
    assert_eq!(link_query_at("See [[loans", 8), query(4, "lo"));
    for closed in ["", "See [lo", "[[lo]", "[[lo|", "[[lo\n", "[[lo]] then"] {
        assert_eq!(asked(closed), None, "{closed:?}");
    }
}

#[test]
fn titles_that_start_with_the_words_come_first_then_titles_that_hold_them_then_ids() {
    let text = "# Paid loans\n\n## Loans\n\n## Returns <!-- section:id=\"loan-returns\" -->\n\n## Late loans\n\n## Loan\n\n## Members\n";
    let spec = SpecWorkspace::build(&[file("01-shelf.md", text)], None);
    let titles = |query: &str| match_sections(&spec, query).into_iter().map(|section| section.title.clone()).collect::<Vec<_>>();
    assert_eq!(titles(" LOAN "), ["Loans", "Loan", "Paid loans", "Late loans", "Returns"]);
    assert_eq!(titles("nothing like this"), [""; 0]);
    assert_eq!(titles("").len(), 6);
}

#[test]
fn no_more_than_eight_sections_are_offered() {
    let text: String = (0..20).map(|at| format!("# Shelf {at}\n\n")).collect();
    let spec = SpecWorkspace::build(&[file("01-shelf.md", &text)], None);
    for query in ["", "shelf"] {
        let found = match_sections(&spec, query);
        assert_eq!(found.iter().map(|section| section.title.as_str()).collect::<Vec<_>>(), (0..8).map(|at| format!("Shelf {at}")).collect::<Vec<_>>());
    }
}
