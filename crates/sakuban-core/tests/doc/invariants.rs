use std::collections::{BTreeMap, HashSet};
use std::ops::Range;
use std::sync::LazyLock;

use sakuban_core::text::is_blank;
use sakuban_core::*;

use super::support::*;

const PARSE_LINES: [&str; 10] = ["# A", "## A", "## B <!-- section:id=\"a\" -->", "### C", "#### D", "```", "~~~", "", "text", "See [[#a]]"];
const FORM_LINES: [&str; 14] = [
    "---",
    "title: The Engine",
    "context: always",
    "...",
    "##### E",
    "###### F",
    "#",
    "##",
    "<!--",
    "## Hidden",
    "-->",
    "## G <!-- section:id=\"g\" status=\"done\" role=\"owner\" context=\"always\" -->",
    "# A\r",
    "\u{feff}# BOM",
];
const EDIT_LINES: [&str; 8] = ["# A", "## A", "## B <!-- section:id=\"b\" -->", "### C", "", "text", "```", "See [[#a]]"];

fn documents(lines: &[&str], most: usize) -> Vec<String> {
    every_document(&lines.iter().map(|line| (*line).to_owned()).collect::<Vec<_>>(), most)
}

static PARSED: LazyLock<Vec<Chapter>> = LazyLock::new(|| {
    let forms = documents(&FORM_LINES, 2);
    let windows = forms.iter().map(|content| content.replace('\n', "\r\n"));
    documents(&PARSE_LINES, 4).iter().chain(&forms).cloned().chain(windows).map(|content| parse(&content)).collect()
});

static EDITED: LazyLock<Vec<Chapter>> = LazyLock::new(|| documents(&EDIT_LINES, 4).iter().map(|content| parse(content)).collect());

fn each_section(chapters: &[Chapter], check: impl Fn(&Chapter, usize, &Section)) {
    for chapter in chapters {
        chapter.sections.iter().enumerate().for_each(|(index, section)| check(chapter, index, section));
    }
}

#[test]
fn ids_are_unique_and_agree_with_their_headings() {
    for chapter in PARSED.iter() {
        assert_eq!(chapter.sections.iter().map(|section| &section.id).collect::<HashSet<_>>().len(), chapter.sections.len(), "{:?}", chapter.content);
    }
    each_section(&PARSED, |chapter, _, section| {
        let heading = parse_heading_line(&chapter.lines[section.heading_line]).unwrap();
        let base = if section.has_marker { section.marker.as_ref().unwrap().id.clone() } else { slugify(&heading.title) };
        let number = section.id.strip_prefix(&base).unwrap();
        assert!(number.is_empty() || number.strip_prefix('-').unwrap().parse::<usize>().unwrap() >= 2, "{:?}", chapter.content);
        assert_eq!(heading.level, section.level);
        assert_eq!(if heading.title.is_empty() { "Untitled" } else { &heading.title }, section.title);
        assert_eq!(heading.marker.as_ref().and_then(|marker| marker.status), section.status);
        let is_claimed = |id: &str| chapter.sections.iter().any(|other| other.marker.as_ref().is_some_and(|marker| marker.id == id));
        assert!(section.has_marker || !is_claimed(&section.id), "{:?}", chapter.content);
    });
}

#[test]
fn a_section_ends_at_the_next_heading_of_its_level_or_above() {
    each_section(&PARSED, |chapter, index, section| {
        let later = &chapter.sections[index + 1..];
        let line_of = |section: Option<&Section>| section.map_or(chapter.lines.len(), |section| section.heading_line);
        assert_eq!(section.own_end_line, line_of(later.first()));
        assert_eq!(section.subtree_end_line, line_of(later.iter().find(|other| other.level <= section.level)));
    });
}

#[test]
fn a_parent_is_the_nearest_earlier_heading_with_a_smaller_level() {
    each_section(&PARSED, |chapter, index, section| {
        let parent = chapter.sections[..index].iter().rev().find(|other| other.level < section.level);
        assert_eq!(section.parent_id.as_ref(), parent.map(|parent| &parent.id));
        assert_eq!(section.depth, parent.map_or(0, |parent| parent.depth + 1));
        let children: Vec<&String> = chapter.sections.iter().filter(|other| other.parent_id.as_ref() == Some(&section.id)).map(|child| &child.id).collect();
        assert_eq!(section.child_ids.iter().collect::<Vec<_>>(), children);
    });
}

#[test]
fn a_body_is_the_sections_own_lines_without_blank_edges() {
    each_section(&PARSED, |chapter, _, section| {
        let mut own = &chapter.lines[section.heading_line + 1..section.own_end_line];
        while own.first().is_some_and(|line| is_blank(line)) {
            own = &own[1..];
        }
        while own.last().is_some_and(|line| is_blank(line)) {
            own = &own[..own.len() - 1];
        }
        assert_eq!(section.body, own.join("\n"));
    });
}

#[test]
fn a_marker_and_its_heading_survive_formatting() {
    each_section(&PARSED, |_, _, section| {
        let Some(marker) = &section.marker else { return };
        assert_eq!(parse_marker(&format_marker(marker)).unwrap().0, *marker);
        let heading = parse_heading_line(&format_heading_line(section.level, &section.title, Some(marker))).unwrap();
        assert_eq!((heading.level, &heading.title, heading.marker.as_ref()), (section.level, &section.title, Some(marker)));
    });
}

#[test]
fn a_slug_has_no_space_and_no_loose_hyphen_and_settles_when_slugged_again() {
    let pieces: Vec<String> = ["a", "É", " ", "-", "_", "™", "½", "策", "한", "\u{301}", "\u{a0}", "🙂", "!", "Σ", "ﬁ", "´", "7"].map(str::to_owned).to_vec();
    let alphabet = Alphabet { openers: vec![String::new()], pieces, most: 12 };
    let mut random = Random::new(11);
    for _ in 0..5000 {
        let title = random.text(&alphabet);
        let slug = slugify(&title);
        assert!(!slug.is_empty() && !slug.contains(text::is_space) && !slug.starts_with('-') && !slug.ends_with('-') && !slug.contains("--"), "{title:?}");
        assert_eq!(slugify(&slugify(&slug)), slugify(&slug), "{title:?}");
    }
}

#[test]
fn a_unique_id_is_never_one_that_was_taken() {
    let mut taken: HashSet<String> = ["a", "a-2", "a-4", "b"].map(str::to_owned).into();
    assert_eq!(["a", "b", "c", "a", "a", "c", "a-3"].map(|base| unique_id(base, &mut taken)), ["a-3", "b-2", "c", "a-5", "a-6", "c-2", "a-3-2"]);
    assert_eq!(taken.len(), 11);
}

type Shown = (String, u8, String);

fn shown(chapter: &Chapter, section: &Section) -> Shown {
    (section.title.clone(), section.level, section_source(chapter, section))
}

fn all_shown(chapter: &Chapter) -> Vec<Shown> {
    chapter.sections.iter().map(|section| shown(chapter, section)).collect()
}

fn block(chapter: &Chapter, section: &Section) -> Range<usize> {
    let position = |line: usize| chapter.sections.iter().position(|other| other.heading_line >= line).unwrap_or(chapter.sections.len());
    position(section.heading_line)..position(section.subtree_end_line)
}

fn ends_open(chapter: &Chapter) -> bool {
    parse(&format!("{}\n# Sentinel ending", chapter.content)).sections.last().is_none_or(|section| section.title != "Sentinel ending")
}

#[test]
fn writing_back_any_source_changes_nothing() {
    each_section(&EDITED, |chapter, _, section| {
        assert_eq!(replace_section_source(chapter, section, &section_source(chapter, section)), *chapter.content);
    });
}

#[test]
fn a_body_edit_leaves_every_other_section_as_it_was() {
    each_section(&EDITED, |chapter, index, section| {
        let next = format!("{}\n\nappended line", section_source(chapter, section));
        let mut wanted = all_shown(chapter);
        wanted[index].2.clone_from(&next);
        assert_eq!(all_shown(&parse(&replace_section_source(chapter, section, &next))), wanted, "{:?}", chapter.content);
    });
}

#[test]
fn a_rename_keeps_every_id_and_every_other_title_and_source() {
    each_section(&EDITED, |chapter, index, section| {
        let source = section_source(chapter, section);
        let body = source.split_once('\n').map(|(_, body)| format!("\n{body}")).unwrap_or_default();
        let next = format!("{} Renamed{body}", "#".repeat(usize::from(section.level)));
        let after = parse(&replace_section_source(chapter, section, &next));
        let mut wanted = all_shown(chapter);
        wanted[index] = ("Renamed".to_owned(), section.level, next);
        assert_eq!(all_shown(&after), wanted, "{:?}", chapter.content);
        assert!(after.sections.iter().map(|now| &now.id).eq(chapter.sections.iter().map(|was| &was.id)), "{:?}", chapter.content);
    });
}

#[test]
fn a_deletion_takes_the_subtree_and_nothing_else() {
    each_section(&EDITED, |chapter, _, section| {
        let mut wanted = all_shown(chapter);
        wanted.drain(block(chapter, section));
        assert_eq!(all_shown(&parse(&delete_section(chapter, section))), wanted, "{:?}", chapter.content);
    });
}

#[test]
fn an_insertion_adds_one_section_where_it_was_asked_for() {
    each_section(&EDITED, |chapter, index, section| {
        let after = block(chapter, section).end;
        for (at, level, position) in [
            (InsertAt::Before(section), section.level, index),
            (InsertAt::After(section), section.level, after),
            (InsertAt::ChildOf(section), section.level + 1, after),
            (InsertAt::End, 1, chapter.sections.len()),
        ] {
            if position == chapter.sections.len() && ends_open(chapter) {
                continue;
            }
            let Inserted { content, heading_line } = insert_section(chapter, at, "Added", 1).unwrap();
            let now = parse(&content);
            let mut wanted = all_shown(chapter);
            wanted.insert(position, ("Added".to_owned(), level, format!("{} Added", "#".repeat(usize::from(level)))));
            assert_eq!(all_shown(&now), wanted, "{at:?}");
            assert_eq!(now.sections[position].heading_line, heading_line);
        }
    });
}

#[test]
fn a_move_swaps_two_sibling_blocks_unless_the_later_one_ends_the_chapter_open() {
    each_section(&EDITED, |chapter, _, section| {
        for direction in [MoveDirection::Up, MoveDirection::Down] {
            let siblings: Vec<&Section> = chapter.sections.iter().filter(|other| other.parent_id == section.parent_id).collect();
            let index = siblings.iter().position(|other| other.id == section.id).unwrap();
            let first = if direction == MoveDirection::Up { index.checked_sub(1) } else { Some(index) };
            let pair = first.and_then(|first| Some((siblings[first], *siblings.get(first + 1)?)));
            let out = move_section(chapter, section, direction);
            let Some((first, second)) = pair else {
                assert_eq!(out, None);
                continue;
            };
            let out = out.unwrap();
            let damaged = second.subtree_end_line == chapter.lines.len() && ends_open(chapter);
            assert_eq!(keeps_its_sections(chapter, &out), !damaged, "{:?}", chapter.content);
            if !damaged {
                let (a, b) = (block(chapter, first), block(chapter, second));
                let mut wanted = all_shown(chapter);
                wanted[a.start..b.end].rotate_left(a.len());
                assert_eq!(all_shown(&parse(&out)), wanted, "{:?}", chapter.content);
            }
        }
    });
}

#[test]
fn a_level_change_shifts_exactly_the_subtree_or_is_refused() {
    each_section(&EDITED, |chapter, _, section| {
        for delta in [-1, 1] {
            let moved = block(chapter, section);
            let levels = chapter.sections[moved.clone()].iter().map(|other| other.level.checked_add_signed(delta).unwrap());
            let allowed = levels.clone().all(|level| (1..=6).contains(&level));
            let out = shift_section_level(chapter, section, delta);
            assert_eq!(out.is_some(), allowed, "{:?}", chapter.content);
            let Some(out) = out else { continue };
            let mut wanted: Vec<(String, u8, String)> = chapter.sections.iter().map(|s| (s.id.clone(), s.level, s.body.clone())).collect();
            wanted[moved].iter_mut().zip(levels).for_each(|(section, level)| section.1 = level);
            let now: Vec<(String, u8, String)> = parse(&out).sections.into_iter().map(|s| (s.id, s.level, s.body)).collect();
            assert_eq!(now, wanted, "{:?}", chapter.content);
        }
    });
}

#[test]
fn a_status_changes_only_its_marker() {
    each_section(&EDITED, |chapter, index, section| {
        for status in [None].into_iter().chain(SectionStatus::ALL.map(Some)) {
            let now = parse(&set_section_status(chapter, section, status));
            assert_eq!(now.sections[index].status, status);
            assert_eq!(now.sections[index].id, section.id);
            assert_eq!(all_shown(&now), all_shown(chapter), "{:?}", chapter.content);
        }
        let now = parse(&ensure_section_marker(chapter, section));
        assert!(now.sections[index].has_marker && now.sections[index].id == section.id);
    });
}

#[test]
fn an_unclosed_fence_or_comment_that_nothing_closes_reports_every_later_section() {
    each_section(&EDITED, |chapter, index, section| {
        let later: Vec<&str> = chapter.sections[index + 1..].iter().map(|other| other.title.as_str()).collect();
        let source = section_source(chapter, section);
        let damage = |next: &str| structural_damage(chapter, &parse(&replace_section_source(chapter, section, next)), &section.id);
        assert!(damage(&format!("{source}\n\n#### Extra subsection")).is_empty(), "{:?}", chapter.content);
        let closed_later = |mark: &str| chapter.lines[section.own_end_line..].iter().any(|line| line.contains(mark));
        for (opening, closing) in [("<!-- todo", "-->"), ("```\nnever closed", "```")] {
            if !closed_later(closing) {
                assert_eq!(damage(&format!("{source}\n\n{opening}")), later, "{:?}", chapter.content);
            }
        }
    });
}

#[test]
fn naming_one_of_several_placeholders_is_never_damage() {
    let chapters: Vec<Chapter> = documents(&["# New section", "## New section", "# A", "### New section", "", "text"], 3).iter().map(|c| parse(c)).collect();
    each_section(&chapters, |chapter, index, section| {
        if section.title == NEW_SECTION_TITLE {
            let named = format!("{} Named {index}", "#".repeat(usize::from(section.level)));
            let after = parse(&replace_section_source(chapter, section, &named));
            assert!(structural_damage(chapter, &after, &section.id).is_empty(), "{:?}", chapter.content);
        }
    });
}

#[test]
fn every_edit_of_a_windows_file_writes_windows_line_endings() {
    let windows: Vec<Chapter> = EDITED.iter().filter(|c| c.content.contains('\n')).map(|c| parse(&c.content.replace('\n', "\r\n"))).collect();
    each_section(&windows, |chapter, _, section| {
        let next = format!("{}\n\nmore", section_source(chapter, section));
        for out in [
            Some(replace_section_source(chapter, section, &next)),
            Some(delete_section(chapter, section)),
            Some(set_section_status(chapter, section, Some(SectionStatus::Done))),
            shift_section_level(chapter, section, 1),
            move_section(chapter, section, MoveDirection::Up),
            Some(insert_section(chapter, InsertAt::After(section), NEW_SECTION_TITLE, 1).unwrap().content),
        ] {
            assert!(!out.unwrap_or_default().replace("\r\n", "").contains('\n'), "{:?}", chapter.content);
        }
    });
}

#[test]
fn a_relocation_moves_the_planned_subtree_to_the_planned_place_or_says_why_not() {
    let mut checked = 0;
    for chapter in EDITED.iter() {
        for (section, target) in chapter.sections.iter().flat_map(|section| chapter.sections.iter().map(move |target| (section, target))) {
            for placement in [Placement::Before, Placement::After, Placement::Child] {
                checked += 1;
                let plan = relocation_plan(chapter, section, target, placement);
                let result = relocate_section(chapter, section, target, placement);
                let (plan, result) = match (plan, result) {
                    (Err(refusal), result) => {
                        assert_eq!(result.err(), Some(refusal));
                        continue;
                    }
                    (Ok(_), Err(refusal)) => {
                        assert_eq!(refusal, Refusal::Unsafe);
                        continue;
                    }
                    (Ok(plan), Ok(result)) => (plan, result),
                };
                assert_eq!(result.plan, plan);
                let after = parse(&result.content);
                let landed = after.sections.iter().find(|now| now.heading_line == result.heading_line).unwrap();
                assert_eq!((&landed.title, landed.level), (&section.title, plan.level));
                let carried: Vec<_> = after.sections[block(&after, landed)].iter().map(|now| (&now.title, now.level, &now.body)).collect();
                let moved = &chapter.sections[block(chapter, section)];
                let wanted: Vec<_> = moved.iter().map(|was| (&was.title, was.level.checked_add_signed(plan.delta).unwrap(), &was.body)).collect();
                assert_eq!(carried, wanted, "{:?}", chapter.content);
                assert_eq!(after.sections.len(), chapter.sections.len());
            }
        }
    }
    assert_eq!(checked, 56328);
}

const TITLES: [&str; 8] = ["Terms", "Run lifecycle", "Café", "策盤 一", "Übung 2", "a_b", "Größe", "New idea"];

#[test]
fn a_section_named_for_the_first_time_takes_that_title_as_its_id_and_keeps_it() {
    let placeholder = parse("# New section");
    for (index, title) in TITLES.iter().enumerate() {
        let saved = parse(&replace_section_source(&placeholder, &placeholder.sections[0], &format!("# {title}")));
        assert_eq!((saved.sections[0].id.as_str(), saved.sections[0].has_marker), (slugify(title).as_str(), false));
        assert_eq!(replace_section_source(&saved, &saved.sections[0], &format!("# {title}")), *saved.content);
        let again = parse(&replace_section_source(&saved, &saved.sections[0], &format!("# {}", TITLES[(index + 1) % TITLES.len()])));
        assert_eq!((again.sections[0].id.as_str(), again.sections[0].has_marker), (slugify(title).as_str(), true));

        let taken = parse(&format!("# New section\n\n# {title}!"));
        let numbered = parse(&replace_section_source(&taken, &taken.sections[0], &format!("# {title}")));
        assert_eq!((numbered.sections[0].id.clone(), numbered.sections[0].has_marker), (format!("{}-2", slugify(title)), true));
    }
}

fn planned_spec(random: &mut Random) -> Vec<SpecFile> {
    let plans: Vec<Vec<u8>> = (0..1 + random.below(3)).map(|_| (0..1 + random.below(4)).map(|_| 1 + random.below(4) as u8).collect()).collect();
    let key = |chapter: usize| format!("{:02}-chapter{}", chapter + 1, chapter + 1);
    let refs: Vec<(usize, usize)> = plans.iter().enumerate().flat_map(|(chapter, levels)| (0..levels.len()).map(move |section| (chapter, section))).collect();
    let link = |random: &mut Random| {
        let (chapter, section) = *random.pick(&refs);
        match random.below(5) {
            0 => format!("[[{}#s{chapter}-{section}]]", key(chapter)),
            1 => format!("[[#s{chapter}-{section}]]"),
            2 => format!("[[{}]]", key(chapter)),
            3 => format!("[[{}#Section {chapter} {section}|by title]]", key(chapter)),
            _ => "[[nowhere#missing]]".to_owned(),
        }
    };
    let mut files = Vec::new();
    for (chapter, levels) in plans.iter().enumerate() {
        let (parent, parent_section) = *random.pick(&refs);
        let mut content = if random.below(2) == 0 { format!("---\nparent: \"[[{}#s{parent}-{parent_section}]]\"\n---\n", key(parent)) } else { String::new() };
        if random.below(3) > 0 {
            content.push_str(&format!("Opening of {chapter}.\n\n"));
        }
        for (section, level) in levels.iter().enumerate() {
            let marks = "#".repeat(usize::from(*level));
            content.push_str(&format!("{marks} Section {chapter} {section} <!-- section:id=\"s{chapter}-{section}\" -->\n\n"));
            content.push_str(&format!("Body {} {}\n\n", link(random), link(random)));
        }
        files.push(spec_file(&format!("{}.md", key(chapter)), &content));
    }
    files
}

fn for_planned_specs(check: impl Fn(&SpecWorkspace, &[SpecFile])) {
    for seed in 0..150 {
        let files = planned_spec(&mut Random::new(seed));
        check(&SpecWorkspace::build(&files, None), &files);
    }
}

#[test]
fn a_workspace_does_not_depend_on_the_order_of_its_files() {
    for_planned_specs(|ws, files| {
        let reversed: Vec<SpecFile> = files.iter().rev().cloned().collect();
        assert_eq!(SpecWorkspace::build(&reversed, None).chapters, ws.chapters);
    });
}

#[test]
fn backlinks_are_exactly_the_sections_whose_links_resolve_here() {
    for_planned_specs(|ws, _| {
        let mut wanted: BTreeMap<String, Vec<String>> = BTreeMap::new();
        for section in ws.sections() {
            for link in &section.links {
                let ResolvedLink::Section { reference, .. } = ws.resolve_link(&section.chapter_key, link) else { continue };
                let sources = wanted.entry(reference.clone()).or_default();
                if reference != section.reference && !sources.contains(&section.reference) {
                    sources.push(section.reference.clone());
                }
            }
        }
        wanted.retain(|_, sources| !sources.is_empty());
        assert_eq!(ws.backlinks(), wanted);
    });
}

#[test]
fn an_id_or_a_title_of_its_own_chapter_always_resolves_to_the_section() {
    for_planned_specs(|ws, _| {
        for section in ws.sections() {
            for name in [&section.id, &section.title] {
                for chapter in [None, Some(section.chapter_key.clone()), Some(format!(" {}.MD ", section.chapter_key.to_uppercase()))] {
                    let link = LinkTarget { chapter, section_id: Some(name.clone()), label: None };
                    let ResolvedLink::Section { reference, .. } = ws.resolve_link(&section.chapter_key, &link) else { panic!("{link:?}") };
                    assert_eq!(reference, section.reference);
                }
            }
        }
    });
}

#[test]
fn a_lineage_names_each_chapter_once_and_ends_with_the_sections_own_ancestors() {
    for_planned_specs(|ws, _| {
        for section in ws.sections() {
            let steps = ws.lineage(section);
            let preambles: Vec<&str> =
                steps.iter().filter_map(|step| if let LineageStep::Preamble(chapter) = step { Some(chapter.key.as_str()) } else { None }).collect();
            assert_eq!(preambles.iter().collect::<HashSet<_>>().len(), preambles.len());
            let sections: Vec<&str> =
                steps.iter().filter_map(|step| if let LineageStep::Section(section) = step { Some(section.reference.as_str()) } else { None }).collect();
            let ancestors: Vec<&str> = ws.ancestors(section).into_iter().map(|section| section.reference.as_str()).collect();
            assert!(sections.ends_with(&ancestors));
            assert_eq!(ancestors.len(), section.depth);
            assert_eq!(sections.iter().collect::<HashSet<_>>().len(), sections.len());
        }
    });
}
