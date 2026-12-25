use sakuban_core::{parse_chapter, parse_heading_line};
use sakuban_ui::store::section_draft::{OpenedSection, SectionDraft, draft_source, first_chapter_source, open_section, title_text};

use crate::support::{Chance, WORDS_FOR_AWKWARD_TITLES};

fn draft(title: &str, body: &str) -> SectionDraft {
    SectionDraft { title: title.into(), body: body.into() }
}

fn body(chance: &mut Chance) -> String {
    chance.many(1, 4, |chance| chance.words(1, 3)).join("\n")
}

fn source(chance: &mut Chance) -> (u8, usize, String, String, String) {
    let (level, gap) = (chance.between(1, 6) as u8, chance.between(0, 2));
    let (title, body) = (chance.words(1, 3), body(chance));
    let source = format!("{} {title}\n{}{body}", "#".repeat(level.into()), "\n".repeat(gap));
    (level, gap, title, body, source)
}

#[test]
fn takes_the_title_from_the_heading_line_and_the_rest_as_the_body() {
    let opened = open_section("## Runs\n\nEvery run has a branch.\n\n- one\n- two");
    assert_eq!(opened, OpenedSection { level: 2, gap: 1, draft: draft("Runs", "Every run has a branch.\n\n- one\n- two") });
}

#[test]
fn opens_a_section_that_has_no_body_yet() {
    assert_eq!(open_section("### New section"), OpenedSection { level: 3, gap: 1, draft: draft("New section", "") });
}

#[test]
fn remembers_how_far_the_body_sat_from_its_heading() {
    assert_eq!(open_section("# Vision\nNo blank line.").gap, 0);
    assert_eq!(open_section("# Vision\n\n\nTwo blank lines.").gap, 2);
}

#[test]
fn drops_closing_hashes_from_the_title_as_a_heading_does() {
    assert_eq!(open_section("## Runs ##\n\nText.").draft.title, "Runs");
}

#[test]
fn writes_back_exactly_what_was_opened_when_nothing_changed() {
    for source in
        ["## Runs\n\nEvery run has a branch.", "# Vision\nNo blank line.", "# Vision\n\n\nTwo blank lines.", "###### Deep\n\n```\ncode\n```", "### New section"]
    {
        let opened = open_section(source);
        assert_eq!(draft_source(&opened, &opened.draft), source);
    }
    Chance::each(200, |chance| {
        let (level, gap, title, body, source) = source(chance);
        let opened = open_section(&source);
        assert_eq!(opened, OpenedSection { level, gap, draft: draft(&title, &body) });
        assert_eq!(draft_source(&opened, &opened.draft), source);
    });
}

#[test]
fn keeps_the_level_whatever_the_author_types_in_the_title() {
    let opened = open_section("### Runs\n\nText.");
    assert_eq!(draft_source(&opened, &draft("  Runs and branches ", "Text.")), "### Runs and branches\n\nText.");
}

#[test]
fn puts_a_blank_line_before_a_body_the_section_did_not_have() {
    let opened = open_section("## New section");
    assert_eq!(draft_source(&opened, &draft("Saving a link", "Paste it.")), "## Saving a link\n\nPaste it.");
}

#[test]
fn keeps_a_marker_typed_or_pasted_into_the_title_out_of_the_heading_line() {
    let opened = open_section("## Runs\n\nText.");
    let hijack = "Runs <!-- section:id=\"hijacked\" --> and branches";
    assert_eq!(draft_source(&opened, &draft(hijack, "Text.")), "## Runs and branches\n\nText.");
    assert_eq!(draft_source(&opened, &draft("Runs <!-- never closed", "Text.")), "## Runs\n\nText.");
    assert_eq!(first_chapter_source(&draft("Shelf <!-- section:id=\"x\" -->", "")), "# Shelf\n");
}

#[test]
fn writes_only_the_heading_when_the_body_is_emptied() {
    let opened = open_section("## Runs\n\nText.");
    assert_eq!(draft_source(&opened, &draft("Runs", "  \n\n")), "## Runs");
}

#[test]
fn trims_blank_lines_around_the_body_and_leaves_its_inside_alone() {
    let opened = open_section("## Runs\n\nText.");
    assert_eq!(draft_source(&opened, &draft("Runs", "\n\nFirst.\n\n  indented\n\n")), "## Runs\n\nFirst.\n\n  indented");
}

#[test]
fn a_chapter_starts_with_the_title_as_its_first_heading_and_ends_with_one_newline() {
    assert_eq!(first_chapter_source(&draft(" Bookmark shelf ", "")), "# Bookmark shelf\n");
    assert_eq!(
        first_chapter_source(&draft("Bookmark shelf", "A small web app.\n\n- Save a link\n")),
        "# Bookmark shelf\n\nA small web app.\n\n- Save a link\n"
    );
    Chance::each(200, |chance| {
        let (title, text) = (chance.words(1, 3), body(chance));
        let source = first_chapter_source(&draft(&title, &text));
        assert_eq!(source, format!("# {title}\n\n{text}\n"));
        let chapter = parse_chapter("a.md", source.into(), None);
        let sections: Vec<_> = chapter.sections.iter().map(|section| (section.level, section.title.as_str(), section.body.as_str())).collect();
        assert_eq!(sections, [(1, title.as_str(), text.as_str())]);
    });
}

#[test]
fn a_title_never_carries_a_comment_a_run_of_spaces_or_a_broken_line() {
    assert_eq!(title_text("Runs <!-- section:id=\"hijacked\" --> and branches"), "Runs and branches");
    assert_eq!(title_text("Runs <!-- never closed"), "Runs");
    assert_eq!(title_text(""), "");
    Chance::each(400, |chance| {
        let raw = chance.many(0, 8, |chance| *chance.pick(&WORDS_FOR_AWKWARD_TITLES)).concat();
        let clean = title_text(&raw);
        assert!(!clean.contains("<!--") && !clean.contains("  ") && !clean.contains(['\n', '\t']), "{raw:?} became {clean:?}");
        assert_eq!(clean.trim(), clean);
        assert_eq!(title_text(&clean), clean);
    });
}

#[test]
fn writing_a_draft_keeps_the_level_and_one_section_and_never_writes_a_marker() {
    Chance::each(400, |chance| {
        let level = chance.between(1, 6) as u8;
        let title = chance.many(0, 6, |chance| *chance.pick(&WORDS_FOR_AWKWARD_TITLES)).concat();
        let opened = open_section(&format!("{} Start\n\nBody", "#".repeat(level.into())));
        let written = draft_source(&opened, &draft(&title, "Plain body."));
        let heading = parse_heading_line(written.lines().next().unwrap_or_default()).unwrap_or_else(|| panic!("{title:?} lost its heading"));
        assert_eq!((heading.level, heading.marker), (level, None));
        let chapter = parse_chapter("a.md", written.into(), None);
        assert_eq!(chapter.sections.iter().map(|section| section.body.as_str()).collect::<Vec<_>>(), ["Plain body."]);
    });
}

#[test]
fn saving_twice_writes_the_same_bytes() {
    Chance::each(200, |chance| {
        let (level, _, _, _, source) = source(chance);
        let opened = open_section(&source);
        let written = draft_source(&opened, &draft(&opened.draft.title.to_uppercase(), &format!("{}\nMore.", opened.draft.body)));
        let again = open_section(&written);
        assert_eq!((again.level, draft_source(&again, &again.draft)), (level, written));
    });
}
