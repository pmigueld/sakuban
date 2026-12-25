use std::collections::BTreeMap;

use sakuban_core::*;

use super::support::*;

fn chapter(lines: &[&str]) -> Chapter {
    parse_at("03-execution.md", &lines.join("\n"))
}

fn titles(chapter: &Chapter) -> Vec<&str> {
    chapter.sections.iter().map(|section| section.title.as_str()).collect()
}

fn link(chapter: Option<&str>, section_id: Option<&str>, label: Option<&str>) -> LinkTarget {
    LinkTarget { chapter: chapter.map(str::to_owned), section_id: section_id.map(str::to_owned), label: label.map(str::to_owned) }
}

#[test]
fn builds_a_section_tree_from_heading_levels() {
    let c = chapter(&["# Execution", "Intro.", "", "## Runs", "A run.", "", "### Usage", "Tokens.", "", "## Agents", "CLIs."]);
    let tree: Vec<_> = c.sections.iter().map(|s| (s.id.as_str(), s.level, s.parent_id.as_deref(), s.depth)).collect();
    assert_eq!(tree, [("execution", 1, None, 0), ("runs", 2, Some("execution"), 1), ("usage", 3, Some("runs"), 2), ("agents", 2, Some("execution"), 1)]);
    assert_eq!(c.sections[0].child_ids, ["runs", "agents"]);
    assert_eq!(c.sections[1].body, "A run.");
    assert_eq!(c.sections[1].reference, "03-execution#runs");
}

#[test]
fn records_own_and_subtree_line_ranges() {
    let c = chapter(&["# A", "a", "## B", "b", "## C", "c", "# D", "d"]);
    let ranges: Vec<_> = c.sections.iter().map(|s| (s.heading_line, s.own_end_line, s.subtree_end_line)).collect();
    assert_eq!(ranges, [(0, 2, 6), (2, 4, 4), (4, 6, 6), (6, 8, 8)]);
}

#[test]
fn ignores_headings_inside_fenced_code() {
    let c = chapter(&["# Real", "```md", "# Not a heading", "```", "~~~~", "## Also not", "~~~", "still code", "~~~~", "## Second"]);
    assert_eq!(titles(&c), ["Real", "Second"]);
    assert!(c.sections[0].body.contains("# Not a heading"));
}

#[test]
fn ignores_headings_inside_a_comment_of_several_lines() {
    let c = chapter(&["# Kept", "<!--", "## Commented out", "text", "-->", "## After", "Inline <!-- note --> stays prose.", "## Last"]);
    assert_eq!(titles(&c), ["Kept", "After", "Last"]);
}

#[test]
fn an_unclosed_fence_or_comment_runs_to_the_end() {
    let fenced = chapter(&["# A", "```", "## B", "[[#c]]", "# D"]);
    assert_eq!(titles(&fenced), ["A"]);
    assert!(fenced.sections[0].links.is_empty());
    assert_eq!(titles(&chapter(&["# A", "", "<!--", "## B", "[[#c]]"])), ["A"]);
}

#[test]
fn reads_id_and_status_from_a_marker_and_hides_it_from_the_title() {
    let c = chapter(&["## Run lifecycle <!-- section:id=\"lifecycle\" status=\"ready\" -->", "Text."]);
    let s = &c.sections[0];
    assert_eq!((s.id.as_str(), s.title.as_str(), s.status, s.has_marker), ("lifecycle", "Run lifecycle", Some(SectionStatus::Ready), true));
}

#[test]
fn accepts_the_old_card_prefix_and_keeps_unknown_attributes() {
    let c = chapter(&["## Slicer <!-- card:id=\"context-slicer\" status=\"done\" role=\"spec\" -->"]);
    let marker = c.sections[0].marker.as_ref().unwrap();
    assert_eq!((marker.prefix.as_str(), marker.status), ("card", Some(SectionStatus::Done)));
    assert_eq!(marker.extra, [("role".to_owned(), "spec".to_owned())]);
    assert_eq!(format_marker(marker), "<!-- card:id=\"context-slicer\" status=\"done\" role=\"spec\" -->");
}

#[test]
fn treats_an_unknown_status_as_an_ordinary_attribute() {
    let c = chapter(&["## A <!-- section:id=\"a\" status=\"shipped\" -->"]);
    assert_eq!(c.sections[0].status, None);
    assert_eq!(c.sections[0].marker.as_ref().unwrap().extra, [("status".to_owned(), "shipped".to_owned())]);
}

#[test]
fn derives_ids_from_titles_and_numbers_repeats_in_document_order() {
    let c = chapter(&["# Overview", "## Notes", "## Notes", "## Notes!"]);
    assert_eq!(c.sections.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(), ["overview", "notes", "notes-2", "notes-3"]);
    assert!(c.sections.iter().all(|s| !s.has_marker));
}

#[test]
fn a_derived_id_never_takes_an_explicit_one_that_comes_later() {
    let c = chapter(&["## Notes", "## Other <!-- section:id=\"notes\" -->"]);
    assert_eq!(c.sections.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(), ["notes-2", "notes"]);
}

#[test]
fn numbering_two_thousand_equal_titles_takes_no_quadratic_scan() {
    let content = "## New section\n".repeat(2000);
    let c = parse(&content);
    assert_eq!(c.sections[0].id, "new-section");
    assert_eq!(c.sections[1999].id, "new-section-2000");
}

#[test]
fn reads_frontmatter_and_preamble_and_falls_back_through_title_sources() {
    let c = chapter(&["---", "title: \"The Engine\"", "owner: me", "---", "", "Lead paragraph.", "", "# Heading"]);
    assert_eq!(c.title, "The Engine");
    assert_eq!(c.frontmatter, BTreeMap::from([("title".to_owned(), "The Engine".to_owned()), ("owner".to_owned(), "me".to_owned())]));
    assert_eq!(c.preamble, "Lead paragraph.");
    assert_eq!(c.sections[0].heading_line, 7);
    assert_eq!(chapter(&["# From heading", "x"]).title, "From heading");
    assert_eq!(parse_at("backend/03-run_engine.md", "Just prose.").title, "Run engine");
    assert_eq!(title_from_path("10-api.md"), "Api");
}

#[test]
fn chapter_keys_drop_the_extension_in_any_case() {
    assert_eq!(chapter_key_of("02-execution.MD"), "02-execution");
    assert_eq!(chapter_key_of("backend/01-run_engine.md"), "backend/01-run_engine");
    assert_eq!(chapter_key_of("é"), "é");
}

#[test]
fn does_not_mistake_a_thematic_break_for_frontmatter() {
    let c = chapter(&["# A", "---", "x", "---", "## B"]);
    assert_eq!(c.frontmatter_end_line, 0);
    assert_eq!(titles(&c), ["A", "B"]);
}

#[test]
fn reads_windows_line_endings_without_leaking_carriage_returns() {
    let c = parse("# A\r\nbody\r\n\r\n## B\r\nmore\r\n");
    assert_eq!(c.eol, Eol::CrLf);
    assert_eq!(titles(&c), ["A", "B"]);
    assert_eq!(c.sections[0].body, "body");
}

#[test]
fn keeps_a_byte_order_mark_out_of_the_first_line() {
    let c = parse("\u{feff}# Title\n\nBody.");
    assert_eq!(&c.content[c.bom_length..c.bom_length + 7], "# Title");
    assert_eq!(titles(&c), ["Title"]);
    assert_eq!(parse("\u{feff}---\ntitle: T\n---\n# H").title, "T");
}

#[test]
fn reads_pinning_and_a_parent() {
    let c = chapter(&["---", "context: always", "parent: \"[[03-execution#runs]]\"", "---", "# A <!-- section:id=\"a\" context=\"always\" -->", "## B"]);
    assert!(c.pinned);
    assert_eq!(c.parent, Some(link(Some("03-execution"), Some("runs"), None)));
    assert_eq!(c.sections.iter().map(|s| s.pinned).collect::<Vec<_>>(), [true, false]);
    let plain = chapter(&["# A"]);
    assert!(!plain.pinned && plain.parent.is_none());
    assert!(parse("---\ncontext: \" ALWAYS \"\n---\n# X").pinned);
}

#[test]
fn parses_an_empty_file_and_one_without_headings() {
    assert!(parse("").sections.is_empty());
    let prose = parse("one\ntwo");
    assert!(prose.sections.is_empty());
    assert_eq!(prose.preamble, "one\ntwo");
}

#[test]
fn reads_closing_marks_and_empty_headings() {
    let heading = |level, title: &str| Some(ParsedHeading { level, title: title.to_owned(), marker: None });
    assert_eq!(parse_heading_line("## Title ##"), heading(2, "Title"));
    assert_eq!(parse_heading_line("#"), heading(1, ""));
    for line in ["#hashtag", "    # indented code", "####### seven"] {
        assert_eq!(parse_heading_line(line), None, "{line}");
    }
}

#[test]
fn finds_a_marker_inside_a_line() {
    let (marker, range) = parse_marker("Title <!-- section:id=\"x\" -->").unwrap();
    assert_eq!((marker.id.as_str(), range.start), ("x", 6));
    assert_eq!(parse_marker("Title <!-- a comment -->"), None);
}

#[test]
fn slugs_titles_in_any_script() {
    for (title, slug) in [
        ("Run lifecycle!", "run-lifecycle"),
        ("  2.1  Deterministic `Context` Slicer ", "21-deterministic-context-slicer"),
        ("Café déjà vu", "cafe-deja-vu"),
        ("策盤", "策盤"),
        ("!!!", "section"),
        ("", "section"),
    ] {
        assert_eq!(slugify(title), slug, "{title}");
    }
}

#[test]
fn reads_every_form_of_link() {
    let links = extract_links("See [[#lifecycle]], [[03-execution#runs|Runs]] and [[05-server]].");
    assert_eq!(links, [link(None, Some("lifecycle"), None), link(Some("03-execution"), Some("runs"), Some("Runs")), link(Some("05-server"), None, None)]);
    assert_eq!(extract_links("| [[a#b\\|label]] |"), [link(Some("a"), Some("b"), Some("label"))]);
    assert!(extract_links("[[]] and [[ ]]").is_empty());
}

#[test]
fn ignores_links_in_code_and_drops_repeats() {
    let text = ["Real [[#one]] and `[[#two]]`.", "```", "[[#three]]", "```", "Again [[#one|other label]]."].join("\n");
    assert_eq!(extract_links(&text), [link(None, Some("one"), None)]);
}
