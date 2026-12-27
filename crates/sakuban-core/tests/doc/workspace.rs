use std::sync::Arc;
use std::time::{Duration, Instant};

use sakuban_core::*;

use super::support::*;

fn files() -> Vec<SpecFile> {
    vec![
        spec_file("10-server.md", "# Server\n\nSee [[execution#runs]].\n\n## API\n\nRoutes."),
        spec_file("02-execution.md", "# Execution\n\n## Runs\n\nUses [[#usage]] and [[10-server#api|the API]].\n\n### Detail\n\n## Usage\n\nTokens."),
        spec_file("backend/01-notes.md", "# Notes\n\n## API\n\nAmbiguous id. Broken: [[#nowhere]] [[missing#x]]."),
    ]
}

fn workspace() -> SpecWorkspace {
    SpecWorkspace::build(&files(), None)
}

fn resolve(ws: &SpecWorkspace, from: &str, chapter: Option<&str>, section: Option<&str>) -> String {
    let link = LinkTarget { chapter: chapter.map(str::to_owned), section_id: section.map(str::to_owned), label: None };
    match ws.resolve_link(from, &link) {
        ResolvedLink::Section { reference, .. } => reference,
        ResolvedLink::Chapter { chapter_key } => format!("chapter {chapter_key}"),
        ResolvedLink::Ambiguous { candidates } => format!("ambiguous {}", candidates.join(" ")),
        ResolvedLink::Broken => "broken".to_owned(),
    }
}

fn ids(sections: Vec<&Section>) -> Vec<&str> {
    sections.into_iter().map(|section| section.id.as_str()).collect()
}

#[test]
fn paths_sort_by_folder_and_by_the_value_of_numbers() {
    let mut paths = ["10-b.md", "2-a.md", "part/1.md", "1-z.md", "Part/0.md"];
    paths.sort_by(|a, b| compare_paths(a, b));
    assert_eq!(paths, ["1-z.md", "2-a.md", "10-b.md", "Part/0.md", "part/1.md"]);
}

#[test]
fn sections_come_in_reading_order() {
    let ws = workspace();
    let refs: Vec<&str> = ws.sections().map(|section| section.reference.as_str()).collect();
    let wanted = "02-execution#execution 02-execution#runs 02-execution#detail 02-execution#usage 10-server#server 10-server#api backend/01-notes#notes backend/01-notes#api";
    assert_eq!(refs.join(" "), wanted);
}

#[test]
fn a_chapter_is_found_by_key_file_name_and_name_without_its_number() {
    let ws = workspace();
    let found = |name: &str| ws.resolve_chapter(name).map(|chapter| chapter.key.as_str());
    for name in ["02-execution", "execution", "Execution.md"] {
        assert_eq!(found(name), Some("02-execution"), "{name}");
    }
    for name in ["01-notes", "backend/01-notes"] {
        assert_eq!(found(name), Some("backend/01-notes"), "{name}");
    }
    assert_eq!(found("nope"), None);
}

#[test]
fn links_resolve_within_across_and_to_chapters() {
    let ws = workspace();
    assert_eq!(resolve(&ws, "02-execution", None, Some("usage")), "02-execution#usage");
    assert_eq!(resolve(&ws, "10-server", Some("execution"), Some("runs")), "02-execution#runs");
    assert_eq!(resolve(&ws, "10-server", Some("execution"), None), "chapter 02-execution");
}

#[test]
fn an_id_elsewhere_resolves_only_when_it_is_unique() {
    let ws = workspace();
    assert_eq!(resolve(&ws, "10-server", None, Some("usage")), "02-execution#usage");
    assert_eq!(resolve(&ws, "02-execution", None, Some("api")), "ambiguous 10-server#api backend/01-notes#api");
}

#[test]
fn a_fragment_resolves_by_heading_text_when_no_id_matches() {
    let ws = SpecWorkspace::build(&[spec_file("a.md", "# Top\n\n## Run lifecycle <!-- section:id=\"lifecycle\" -->\n\n## Twice\n\n## Twice")], None);
    assert_eq!(resolve(&ws, "a", Some("a"), Some("Run Lifecycle")), "a#lifecycle");
    assert_eq!(resolve(&ws, "a", None, Some("Run lifecycle")), "a#lifecycle");
    assert_eq!(resolve(&ws, "a", None, Some("twice")), "a#twice");
}

#[test]
fn missing_targets_are_broken() {
    let ws = workspace();
    for (chapter, section) in [(None, "nowhere"), (Some("missing"), "x"), (Some("execution"), "zzz")] {
        assert_eq!(resolve(&ws, "10-server", chapter, Some(section)), "broken");
    }
}

#[test]
fn a_stored_ref_follows_a_marked_section_whose_chapter_was_renamed() {
    let ws = SpecWorkspace::build(&[spec_file("05-renamed.md", "# Top <!-- section:id=\"top\" -->\n\n## Plain"), spec_file("06-other.md", "# Other")], None);
    let stored = |reference: &str| ws.resolve_stored_ref(reference).map(|section| section.reference.as_str());
    assert_eq!(stored("05-renamed#top"), Some("05-renamed#top"));
    assert_eq!(stored("04-old-name#top"), Some("05-renamed#top"));
    assert_eq!(stored("04-old-name#plain"), None);
    assert_eq!(stored("04-old-name#gone"), None);
}

#[test]
fn backlinks_list_the_sections_that_link_here() {
    let backlinks = workspace().backlinks();
    assert_eq!(backlinks["02-execution#runs"], ["10-server#server"]);
    assert_eq!(backlinks["10-server#api"], ["02-execution#runs"]);
    assert_eq!(backlinks["02-execution#usage"], ["02-execution#runs"]);
    assert!(!backlinks.contains_key("backend/01-notes#api"));
}

#[test]
fn walks_ancestors_descendants_children_and_siblings() {
    let ws = workspace();
    let section = |reference: &str| ws.section(reference).unwrap();
    assert_eq!(ids(ws.ancestors(section("02-execution#detail"))), ["execution", "runs"]);
    assert_eq!(ids(ws.descendants(section("02-execution#execution"))), ["runs", "detail", "usage"]);
    assert_eq!(ids(ws.children(section("02-execution#execution"))), ["runs", "usage"]);
    assert_eq!(ids(ws.siblings(section("02-execution#runs"))), ["runs", "usage"]);
}

#[test]
fn navigation_crosses_chapters_and_starts_at_the_first_section() {
    let ws = workspace();
    for (from, direction, to) in [
        (None, NavDirection::Next, Some("02-execution#execution")),
        (Some("02-execution#usage"), NavDirection::Next, Some("10-server#server")),
        (Some("10-server#server"), NavDirection::Prev, Some("02-execution#usage")),
        (Some("02-execution#execution"), NavDirection::Prev, None),
        (Some("02-execution#detail"), NavDirection::Parent, Some("02-execution#runs")),
        (Some("02-execution#runs"), NavDirection::Child, Some("02-execution#detail")),
        (Some("02-execution#usage"), NavDirection::Child, None),
        (Some("backend/01-notes#api"), NavDirection::Next, None),
        (Some("gone#gone"), NavDirection::Next, Some("02-execution#execution")),
    ] {
        assert_eq!(ws.navigate(from, direction).as_deref(), to, "{direction:?} from {from:?}");
    }
    assert_eq!(SpecWorkspace::default().navigate(None, NavDirection::Next), None);
}

#[test]
fn refs_split_at_the_first_hash() {
    assert_eq!(split_ref("backend/01-notes#api"), ("backend/01-notes".to_owned(), Some("api".to_owned())));
    assert_eq!(split_ref("10-server"), ("10-server".to_owned(), None));
}

#[test]
fn a_lineage_climbs_through_parent_chapters_once_each() {
    let ws = SpecWorkspace::build(
        &[
            spec_file("1.md", "---\nparent: \"[[2#inner]]\"\n---\nOne.\n\n# Leaf\n\n## Deep"),
            spec_file("2.md", "---\nparent: \"[[1#leaf]]\"\n---\nTwo.\n\n# Outer\n\n## Inner"),
        ],
        None,
    );
    let steps = ws.lineage(ws.section("1#deep").unwrap());
    let shown = steps.into_iter().map(|step| match step {
        LineageStep::Preamble(chapter) => chapter.preamble.as_str(),
        LineageStep::Section(section) => section.title.as_str(),
    });
    assert_eq!(shown.collect::<Vec<_>>(), ["Two.", "Outer", "Inner", "One.", "Leaf"]);
}

#[test]
fn renaming_keeps_the_way_the_author_named_the_chapter() {
    let keys = ["00-vision", "03-execution", "part/04-interface"];
    for (name, from, to, wanted) in [
        ("03-execution", "03-execution", "03-running", Some("03-running")),
        ("execution", "03-execution", "03-running", Some("running")),
        (" Execution.md ", "03-execution", "03-running", Some(" running.md ")),
        ("04-interface", "part/04-interface", "part/05-screens", Some("05-screens")),
        ("part/04-interface", "part/04-interface", "04-interface", Some("04-interface")),
        ("vision", "03-execution", "03-running", None),
        ("nowhere", "03-execution", "03-running", None),
        ("execution", "03-execution", "09-vision", Some("09-vision")),
        ("execution", "03-execution", "07", Some("07")),
    ] {
        assert_eq!(renamed_chapter_name(&keys, name, from, to).as_deref(), wanted, "{name:?} from {from} to {to}");
    }
}

#[test]
fn a_rebuild_keeps_every_unchanged_chapter_and_reads_a_changed_one_again() {
    let mut files = files();
    let before = SpecWorkspace::build(&files, None);
    files[0] = spec_file("10-server.md", "# Server\n\nChanged.");
    let after = SpecWorkspace::build(&files, Some(&before));
    let kept = |key: &str| Arc::ptr_eq(before.chapter(key).unwrap(), after.chapter(key).unwrap());
    assert!(kept("02-execution") && kept("backend/01-notes"));
    assert!(!kept("10-server"));
}

#[test]
fn a_chapter_with_another_hash_is_read_again_though_its_text_is_the_same() {
    let mut files = vec![spec_file("a.md", "# A\n")];
    let before = SpecWorkspace::build(&files, None);
    files[0].hash = "two".to_owned();
    assert_eq!(SpecWorkspace::build(&files, Some(&before)).chapters[0].hash, "two");
}

#[test]
fn a_path_named_twice_gives_two_chapters() {
    let files = [spec_file("a.md", "# A\n\n## B\n"), spec_file("a.md", "# A\n\n## B\n")];
    let fresh = SpecWorkspace::build(&files, None);
    let reused = SpecWorkspace::build(&files, Some(&fresh));
    assert!(!Arc::ptr_eq(&reused.chapters[0], &reused.chapters[1]));
    for direction in [NavDirection::Prev, NavDirection::Next, NavDirection::Parent, NavDirection::Child] {
        assert_eq!(reused.navigate(Some("a#a"), direction), fresh.navigate(Some("a#a"), direction));
    }
}

#[test]
fn sections_that_link_to_one_place_are_listed_once_and_in_order_even_when_refs_repeat() {
    let count = 12_000;
    let linking = |section: usize| format!("# L{section}\n\n[[#t]] and [[#t]]\n");
    let linkers: String = (0..count).map(linking).collect();
    let files = [spec_file("a.MD", "# T\n"), spec_file("a.md", &format!("# T\n\n{linkers}")), spec_file("b.md", "# B\n\n[[a#t]] and [[a#l0]] and [[a#t]]\n")];
    let ws = SpecWorkspace::build(&files, None);
    let backlinks = ws.backlinks();
    let expected: Vec<String> = (0..count).map(|section| format!("a#l{section}")).chain(["b#b".to_owned()]).collect();
    assert_eq!(backlinks["a#t"], expected);
    assert_eq!(backlinks["a#l0"], ["b#b"]);
    let timed = |_| {
        let started = Instant::now();
        assert_eq!(ws.backlinks().len(), 2);
        started.elapsed()
    };
    let quickest = (0..5).map(timed).min().unwrap();
    println!("backlinks: {quickest:?}");
    assert!(quickest < Duration::from_millis(100), "{quickest:?}");
}

#[test]
fn a_section_is_found_with_the_file_it_is_in_when_two_files_are_one_chapter() {
    let long = "Before.\n\n\n# X\n\n## In\n\n### Deep\n\n## On\n\nOne.";
    for other in ["# Y", "# X\n\n## In", "# X\n\n### Deep\n\n# In\n\n## On", "", "\n\n\n\n\n\n\n\n\n\n\n\n## Deep\n\n### X"] {
        for files in [[spec_file("a.MD", long), spec_file("a.md", other)], [spec_file("a.MD", other), spec_file("a.md", long)]] {
            let ws = SpecWorkspace::build(&files, None);
            for (chapter, section) in ws.chapters.iter().flat_map(|chapter| chapter.sections.iter().map(move |section| (chapter, section))) {
                let found = ws.chapter_of(section).unwrap();
                assert!(Arc::ptr_eq(found, chapter));
                assert!(section_source(found, section).ends_with(&section.body));
                assert!(ws.chapter_of(&section.clone()).is_none());
            }
        }
    }
}

#[test]
fn every_question_about_a_section_has_an_answer_when_two_files_are_one_chapter() {
    let texts = ["# Y", "\n\n\n\n# X\n\n## In\n\nOne.", "# In\n\n# X\n\n### Out", "", "# X\n\n## Out\n\n## In\n\n### Y\n\n### Deep"];
    for (first, second) in texts.iter().flat_map(|first| texts.iter().map(move |second| (first, second))) {
        let ws = SpecWorkspace::build(&[spec_file("a.MD", first), spec_file("a.md", second)], None);
        for section in ws.sections() {
            for (target, placement) in
                ws.sections().flat_map(|target| [Placement::Before, Placement::After, Placement::Child].map(|placement| (target, placement)))
            {
                let (section, target) = (ws.section(&section.reference).unwrap(), ws.section(&target.reference).unwrap());
                let one_file = Arc::ptr_eq(ws.chapter_of(section).unwrap(), ws.chapter_of(target).unwrap());
                let preview = preview_drop(&ws, &section.reference, &target.reference, placement);
                assert_eq!(preview == DropPreview::OtherChapter, !one_file, "{} on {} in {first:?} and {second:?}", section.reference, target.reference);
            }
            for scope in [RunScope::Slice, RunScope::Chain] {
                assert!(compile_context(&ws, &section.reference, scope, &CompileOptions::default()).is_some());
            }
            assert!(card_lights(&ws, Some(&section.reference)).contains_key(&section.reference));
            assert!(!alignment_targets(&ws, Some(&section.reference)).is_empty());
            assert_eq!(ws.lineage(section).iter().filter(|step| matches!(step, LineageStep::Section(_))).count(), ws.ancestors(section).len());
        }
    }
}
