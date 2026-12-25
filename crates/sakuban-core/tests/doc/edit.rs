use sakuban_core::*;

use super::support::*;

const DOC: &str = "---\ntitle: Doc\n---\n\nPreamble.\n\n# Alpha <!-- section:id=\"alpha\" status=\"ready\" -->\n\nAlpha body.\n\n## Beta\n\nBeta body.\n\n```md\n# fenced\n```\n\n## Gamma <!-- card:id=\"gamma\" role=\"task\" -->\n\nGamma body.\n\n# Delta\n\nDelta body.\n";

fn find<'a>(chapter: &'a Chapter, id: &str) -> &'a Section {
    section_in_chapter(chapter, id).unwrap_or_else(|| panic!("no section {id}"))
}

fn ids(content: &str) -> Vec<String> {
    parse(content).sections.into_iter().map(|section| section.id).collect()
}

fn replaced(content: &str, id: &str, source: &str) -> String {
    let chapter = parse(content);
    replace_section_source(&chapter, find(&chapter, id), source)
}

#[test]
fn a_source_is_the_heading_without_its_marker_and_the_own_body() {
    let c = parse(DOC);
    assert_eq!(section_source(&c, find(&c, "alpha")), "# Alpha\n\nAlpha body.");
    assert_eq!(section_source(&c, find(&c, "beta")), "## Beta\n\nBeta body.\n\n```md\n# fenced\n```");
}

#[test]
fn writing_an_unchanged_source_changes_nothing() {
    let c = parse(DOC);
    for section in &c.sections {
        assert_eq!(replace_section_source(&c, section, &section_source(&c, section)), DOC);
    }
}

#[test]
fn an_edit_changes_only_its_section_and_keeps_the_marker() {
    let out = replaced(DOC, "alpha", "# Alpha\n\nRewritten.\nTwo lines.");
    assert_eq!(out, DOC.replace("Alpha body.", "Rewritten.\nTwo lines."));
}

#[test]
fn a_placeholder_takes_its_id_from_the_first_real_title_unless_marked() {
    assert_eq!(ids(&replaced("# New section", "new-section", "# Saving a link")), ["saving-a-link"]);
    assert_eq!(ids(&replaced("# New section <!-- section:id=\"keep\" -->", "keep", "# Saving a link")), ["keep"]);
    assert_eq!(ids(&replaced("# New section\n# Saving a link", "new-section", "# Saving a link")), ["saving-a-link-2", "saving-a-link"]);
}

#[test]
fn renaming_an_unmarked_section_pins_its_old_id() {
    let out = replaced(DOC, "beta", "## Beta renamed\n\nBeta body.");
    assert!(out.contains("## Beta renamed <!-- section:id=\"beta\" -->"));
    assert_eq!(find(&parse(&out), "beta").title, "Beta renamed");
}

#[test]
fn editing_only_the_body_adds_no_marker() {
    let out = replaced(DOC, "delta", "# Delta\n\nNew.");
    assert!(!out.contains("id=\"delta\""));
    assert!(out.ends_with("# Delta\n\nNew.\n"));
}

#[test]
fn renaming_keeps_an_old_marker_verbatim_and_respects_a_typed_one() {
    assert!(replaced(DOC, "gamma", "## Gamma two\n\nGamma body.").contains("## Gamma two <!-- card:id=\"gamma\" role=\"task\" -->"));
    let typed = replaced(DOC, "beta", "## Beta <!-- section:id=\"b2\" -->\n\nx");
    assert_eq!(typed.matches("section:id=\"b2\"").count(), 1);
    assert!(ids(&typed).contains(&"b2".to_owned()));
}

#[test]
fn headings_typed_in_the_editor_become_sections() {
    let out = replaced(DOC, "delta", "# Delta\n\nBody.\n\n## Epsilon\n\nNew child.");
    assert_eq!(ids(&out), ["alpha", "beta", "gamma", "delta", "epsilon"]);
}

#[test]
fn an_emptied_source_removes_the_section_and_leaves_its_subsections() {
    assert_eq!(ids(&replaced(DOC, "alpha", "   \n")), ["beta", "gamma", "delta"]);
}

#[test]
fn edits_keep_the_files_line_endings() {
    assert_eq!(replaced("# A\r\n\r\nbody\r\n\r\n## B\r\n\r\nmore\r\n", "a", "# A\n\none\ntwo"), "# A\r\n\r\none\r\ntwo\r\n\r\n## B\r\n\r\nmore\r\n");
    assert_eq!(replaced("# A\n\nbody", "a", "# A\n\nchanged"), "# A\n\nchanged");
    let mixed = "# A\r\n\r\nbody one\n\n## B\r\n\r\nbody two\n";
    assert_eq!(replaced(mixed, "a", "# A\n\nbody one\n\nappended"), "# A\r\n\r\nbody one\r\n\r\nappended\n\n## B\r\n\r\nbody two\n");
}

#[test]
fn a_status_is_written_into_the_marker_and_cleared_without_losing_the_id() {
    let c = parse(DOC);
    let status = |id: &str, status| set_section_status(&c, find(&c, id), status);
    assert_eq!(status("beta", Some(SectionStatus::InProgress)), DOC.replace("## Beta", "## Beta <!-- section:id=\"beta\" status=\"in-progress\" -->"));
    assert!(status("gamma", Some(SectionStatus::Done)).contains("## Gamma <!-- card:id=\"gamma\" status=\"done\" role=\"task\" -->"));
    assert!(status("alpha", None).contains("# Alpha <!-- section:id=\"alpha\" -->"));
    assert_eq!(status("alpha", Some(SectionStatus::Ready)), DOC);
    assert_eq!(status("beta", None), DOC);
}

#[test]
fn an_unknown_status_is_replaced_and_not_written_twice() {
    let c = parse("## A <!-- section:id=\"a\" status=\"shipped\" owner=\"me\" -->");
    assert_eq!(set_section_status(&c, &c.sections[0], Some(SectionStatus::Done)), "## A <!-- section:id=\"a\" status=\"done\" owner=\"me\" -->");
}

#[test]
fn a_marker_with_only_an_id_can_be_stamped() {
    let c = parse(DOC);
    assert_eq!(ensure_section_marker(&c, find(&c, "alpha")), DOC);
    assert!(ensure_section_marker(&c, find(&c, "delta")).contains("# Delta <!-- section:id=\"delta\" -->"));
}

#[test]
fn a_sibling_goes_after_the_whole_subtree() {
    let c = parse(DOC);
    let Inserted { content, heading_line } = insert_section(&c, InsertAt::After(find(&c, "alpha")), "Inserted", 1).unwrap();
    let after = parse(&content);
    assert_eq!(ids(&content), ["alpha", "beta", "gamma", "inserted", "delta"]);
    assert_eq!((find(&after, "inserted").level, find(&after, "inserted").heading_line), (1, heading_line));
    assert!(content.contains("Gamma body.\n\n# Inserted\n\n# Delta"));
}

#[test]
fn a_subsection_goes_last_among_the_children() {
    let c = parse(DOC);
    let after = parse(&insert_section(&c, InsertAt::ChildOf(find(&c, "alpha")), "Child", 1).unwrap().content);
    assert_eq!(find(&after, "alpha").child_ids, ["beta", "gamma", "child"]);
}

#[test]
fn a_section_goes_in_front_of_another_and_leaves_the_rest_byte_for_byte() {
    let content = "---\ntitle: T\n---\nOpening text.\n\n# One\n\nBody.\n\n## Two\n\nMore.\n";
    let c = parse(content);
    let inner = insert_section(&c, InsertAt::Before(find(&c, "two")), NEW_SECTION_TITLE, 1).unwrap();
    assert_eq!(inner.content, content.replace("## Two", "## New section\n\n## Two"));
    assert_eq!(inner.content.split('\n').nth(inner.heading_line), Some("## New section"));
    let first = insert_section(&c, InsertAt::Before(find(&c, "one")), NEW_SECTION_TITLE, 1).unwrap();
    assert_eq!(first.content, content.replace("# One", "# New section\n\n# One"));
    assert_eq!(parse(&first.content).preamble, "Opening text.");
}

#[test]
fn a_section_is_appended_with_or_without_a_final_newline() {
    let appended = |content: &str, title: &str, level| insert_section(&parse(content), InsertAt::End, title, level).unwrap();
    assert_eq!(appended("# A\n\nbody", "B", 2).content, "# A\n\nbody\n\n## B\n");
    assert_eq!(appended("# A\n\nbody\n", "B", 2), Inserted { content: "# A\n\nbody\n\n## B\n".to_owned(), heading_line: 4 });
    assert_eq!(appended("", "First", 1).content, "# First\n");
}

#[test]
fn a_child_of_a_sixth_level_heading_is_refused() {
    let c = parse("###### Deep");
    let refused = insert_section(&c, InsertAt::ChildOf(&c.sections[0]), "Deeper", 1);
    assert_eq!(refused, Err(HeadingDepthError));
    assert_eq!(HeadingDepthError.to_string(), "Markdown supports six heading levels. Add a sibling instead.");
}

#[test]
fn deleting_removes_the_section_with_its_subsections() {
    let c = parse(DOC);
    let out = delete_section(&c, find(&c, "alpha"));
    assert!(out.starts_with("---\ntitle: Doc\n---\n\nPreamble.\n\n# Delta"));
    assert_eq!(ids(&out), ["delta"]);
    assert_eq!(ids(&delete_section(&c, find(&c, "beta"))), ["alpha", "gamma", "delta"]);
}

#[test]
fn moving_swaps_siblings_with_their_subsections_and_back() {
    let c = parse(DOC);
    let out = move_section(&c, find(&c, "alpha"), MoveDirection::Down).unwrap();
    assert_eq!(ids(&out), ["delta", "alpha", "beta", "gamma"]);
    assert!(out.ends_with("Gamma body.\n"));
    let up = parse(&move_section(&c, find(&c, "gamma"), MoveDirection::Up).unwrap());
    assert_eq!(move_section(&up, find(&up, "gamma"), MoveDirection::Down).as_deref(), Some(DOC));
}

#[test]
fn moving_stops_at_either_end_and_never_crosses_a_parent() {
    let c = parse(DOC);
    for (id, direction) in [("alpha", MoveDirection::Up), ("delta", MoveDirection::Down), ("gamma", MoveDirection::Down)] {
        assert_eq!(move_section(&c, find(&c, id), direction), None, "{id}");
    }
}

#[test]
fn moving_keeps_sections_apart_without_a_final_newline() {
    let c = parse("# A\na\n# B\nb");
    assert_eq!(move_section(&c, find(&c, "b"), MoveDirection::Up).as_deref(), Some("# B\nb\n\n# A\na"));
}

#[test]
fn changing_a_level_carries_the_subsections_and_stays_within_one_to_six() {
    let c = parse(DOC);
    let out = shift_section_level(&c, find(&c, "alpha"), 1).unwrap();
    let levels: Vec<(String, u8)> = parse(&out).sections.into_iter().map(|s| (s.id, s.level)).collect();
    assert_eq!(levels, [("alpha", 2), ("beta", 3), ("gamma", 3), ("delta", 1)].map(|(id, level)| (id.to_owned(), level)));
    assert!(out.contains("\n# fenced\n"));
    assert_eq!(find(&parse(&shift_section_level(&c, find(&c, "beta"), -1).unwrap()), "beta").level, 1);
    assert_eq!(shift_section_level(&c, find(&c, "alpha"), -1), None);
    let deep = parse("##### A\n###### B");
    assert_eq!(shift_section_level(&deep, &deep.sections[0], 1), None);
}

fn damage(content: &str, id: &str, source: &str) -> Vec<String> {
    structural_damage(&parse(content), &parse(&replaced(content, id, source)), id)
}

#[test]
fn an_ordinary_edit_does_no_damage() {
    assert!(damage(DOC, "beta", "## Beta\n\nChanged.\n\n### New child\n\nMore.").is_empty());
}

#[test]
fn damage_names_the_sections_an_unclosed_fence_or_comment_swallows() {
    assert_eq!(damage(DOC, "alpha", "# Alpha\n\n```\nnever closed"), ["Beta"]);
    assert_eq!(damage(DOC, "gamma", "## Gamma\n\n~~~\nnever closed"), ["Delta"]);
    assert_eq!(damage(DOC, "gamma", "## Gamma\n\n<!-- todo"), ["Delta"]);
}

#[test]
fn a_placeholder_that_takes_the_next_id_is_not_damage_but_a_swallowed_one_is() {
    assert!(damage("# New section\n\n# New section\n\n# Kept", "new-section", "# Saving a link").is_empty());
    assert_eq!(damage("# New section\n# New section", "new-section", "# New section\n\n```"), ["New section"]);
}

#[test]
fn a_byte_order_mark_survives_every_edit() {
    let content = "\u{feff}# A\n\nbody\n\n## B\n\nmore\n";
    let c = parse(content);
    assert_eq!(replaced(content, "a", "# A\n\nchanged"), "\u{feff}# A\n\nchanged\n\n## B\n\nmore\n");
    let done = set_section_status(&c, find(&c, "a"), Some(SectionStatus::Done));
    assert_eq!(done, "\u{feff}# A <!-- section:id=\"a\" status=\"done\" -->\n\nbody\n\n## B\n\nmore\n");
    assert_eq!(delete_section(&c, find(&c, "b")), "\u{feff}# A\n\nbody\n\n");
}

fn old_to_new(name: &str) -> Option<String> {
    (text::trim(name).trim_end_matches(".md") == "old").then(|| name.replace("old", "new"))
}

#[test]
fn renaming_rewrites_only_the_chapter_part_of_links_that_name_it() {
    let before =
        "---\nparent: \"[[old#top]]\"\n---\n\nSee [[old]], [[old#part|the part]], [[ old.md#x ]] and [[other#old]].\r\n[[#old]] and [[other|old]] stay.";
    let after =
        "---\nparent: \"[[new#top]]\"\n---\n\nSee [[new]], [[new#part|the part]], [[ new.md#x ]] and [[other#old]].\r\n[[#old]] and [[other|old]] stay.";
    assert_eq!(rewrite_link_chapters(before, &old_to_new), after);
}

#[test]
fn renaming_leaves_code_and_comments_alone() {
    let text = "Inline `é[[old#a]]` then [[old#b]].\n\n```\n[[old#c]]\n```\n\n<!--\n[[old#d]]\n-->\n";
    assert_eq!(rewrite_link_chapters(text, &old_to_new), text.replace("[[old#b]]", "[[new#b]]"));
    assert_eq!(rewrite_link_chapters("Nothing: [[other#a]].\n", &old_to_new), "Nothing: [[other#a]].\n");
}

fn relocate(content: &str, id: &str, target: &str, placement: Placement) -> Result<Relocation, Refusal> {
    let c = parse(content);
    relocate_section(&c, find(&c, id), find(&c, target), placement)
}

fn relocated(content: &str, id: &str, target: &str, placement: Placement) -> String {
    relocate(content, id, target, placement).unwrap_or_else(|refusal| panic!("{}", refusal.text())).content
}

fn shape(content: &str) -> String {
    let shown = |s: &Section| format!("{}:{}<{}", s.id, s.level, s.parent_id.as_deref().unwrap_or_default());
    parse(content).sections.iter().map(shown).collect::<Vec<_>>().join(" ")
}

#[test]
fn relocating_puts_a_section_before_after_or_inside_another() {
    let before = relocated(DOC, "delta", "alpha", Placement::Before);
    assert_eq!(shape(&before), "delta:1< alpha:1< beta:2<alpha gamma:2<alpha");
    assert!(before.starts_with("---\ntitle: Doc\n---\n\nPreamble.\n\n# Delta\n\nDelta body.\n\n# Alpha"));
    assert!(before.ends_with("Gamma body.\n"));

    let after = relocated(DOC, "alpha", "delta", Placement::After);
    assert_eq!(shape(&after), "delta:1< alpha:1< beta:2<alpha gamma:2<alpha");
    assert!(after.contains("Delta body.\n\n# Alpha"));

    let child = relocated(DOC, "delta", "alpha", Placement::Child);
    assert_eq!(shape(&child), "alpha:1< beta:2<alpha gamma:2<alpha delta:2<alpha");
    assert!(child.contains("Gamma body.\n\n## Delta\n\nDelta body.\n"));
    assert_eq!(shape(&relocated(DOC, "alpha", "delta", Placement::Child)), "delta:1< alpha:2<delta beta:3<alpha gamma:3<alpha");
}

#[test]
fn relocating_in_place_promotes_or_demotes() {
    let promoted = relocated(DOC, "gamma", "alpha", Placement::After);
    assert_eq!(shape(&promoted), "alpha:1< beta:2<alpha gamma:1< delta:1<");
    assert!(promoted.contains("# Gamma <!-- card:id=\"gamma\" role=\"task\" -->\n\nGamma body.\n\n# Delta"));
    assert_eq!(shape(&relocated(DOC, "gamma", "beta", Placement::Child)), "alpha:1< beta:2<alpha gamma:3<beta delta:1<");
}

#[test]
fn relocating_moves_lines_verbatim_and_back_to_the_exact_text() {
    let out = relocated(DOC, "beta", "delta", Placement::Child);
    assert!(out.contains("## Beta\n\nBeta body.\n\n```md\n# fenced\n```\n"));
    assert_eq!(shape(&out), "alpha:1< gamma:2<alpha delta:1< beta:2<delta");
    assert_eq!(relocated(&relocated(DOC, "delta", "alpha", Placement::Before), "delta", "alpha", Placement::After), DOC);
    assert_eq!(relocated(&relocated(DOC, "gamma", "beta", Placement::Child), "gamma", "beta", Placement::After), DOC);
}

#[test]
fn relocating_keeps_the_end_of_the_file_and_its_line_endings() {
    assert_eq!(relocated("# A\na\n# B\nb", "b", "a", Placement::Before), "# B\nb\n\n# A\na");
    assert_eq!(relocated("# A\na\n\n# B\nb\n", "a", "b", Placement::After), "# B\nb\n\n# A\na\n");
    let windows = relocated(&DOC.replace('\n', "\r\n"), "delta", "alpha", Placement::Child);
    assert_eq!(windows, relocated(DOC, "delta", "alpha", Placement::Child).replace('\n', "\r\n"));
}

#[test]
fn a_relocation_reports_the_line_its_heading_is_on() {
    let Relocation { content, heading_line, .. } = relocate(DOC, "delta", "beta", Placement::Before).unwrap();
    assert_eq!(content.split('\n').nth(heading_line), Some("## Delta"));
}

#[test]
fn a_plan_says_the_level_and_the_parent_or_why_not() {
    let plan = |content: &str, id: &str, target: &str, placement| {
        let c = parse(content);
        relocation_plan(&c, find(&c, id), find(&c, target), placement)
    };
    let planned = |level, delta, parent: Option<&str>| Ok(RelocationPlan { level, delta, parent_id: parent.map(str::to_owned) });
    assert_eq!(plan(DOC, "delta", "beta", Placement::Child), planned(3, 2, Some("beta")));
    assert_eq!(plan(DOC, "gamma", "delta", Placement::Before), planned(1, -1, None));
    for (target, placement) in [("beta", Placement::Before), ("gamma", Placement::Child), ("alpha", Placement::Child)] {
        assert_eq!(plan(DOC, "alpha", target, placement), Err(Refusal::IntoItself));
    }
    for (id, target, placement) in
        [("beta", "beta", Placement::After), ("beta", "gamma", Placement::Before), ("gamma", "beta", Placement::After), ("gamma", "alpha", Placement::Child)]
    {
        assert_eq!(plan(DOC, id, target, placement), Err(Refusal::SamePlace));
    }
    let deep = "# A\n\n## B\n\n### C\n\n#### D\n\n##### E\n\n# F\n\n## G\n";
    assert_eq!(plan(deep, "f", "e", Placement::Child), Err(Refusal::TooDeep));
    assert_eq!(plan(deep, "f", "d", Placement::Child), planned(5, 4, Some("d")));
}

#[test]
fn a_move_that_hides_one_heading_and_shows_another_is_refused() {
    let content = "# P\n\n# A\n\n```\n# X\n```\n\n# S\n\n```\n";
    assert_eq!(relocate(content, "s", "a", Placement::Before), Err(Refusal::Unsafe));
}

#[test]
fn text_after_a_bare_carriage_return_gets_the_one_line_break_it_lacks() {
    let chapter = parse("# A\n\r");
    assert_eq!(insert_source(&chapter, None, "text"), "# A\n\r\ntext\n");
    let inserted = insert_section(&chapter, InsertAt::End, "B", 1).unwrap();
    assert_eq!((inserted.content.as_str(), inserted.heading_line), ("# A\n\r\n# B\n", 2));
}
