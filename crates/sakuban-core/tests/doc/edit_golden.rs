use sakuban_core::text::utf16_len;
use sakuban_core::*;
use serde::Deserialize;
use serde_json::{Value, json};

use super::support::*;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Golden {
    batch: usize,
    alphabet: Vec<String>,
    most: usize,
    edits: Vec<String>,
    windows_edits: Vec<String>,
    relocations: Vec<String>,
    windows_relocations: Vec<String>,
    returns: BareReturns,
    named: Vec<(Vec<String>, String)>,
    new_chapters: Vec<(String, String)>,
    titles: Vec<String>,
    random: RandomEdits,
}

#[derive(Deserialize)]
struct BareReturns {
    alphabet: Vec<String>,
    edits: Vec<String>,
    relocations: Vec<String>,
}

#[derive(Deserialize)]
struct RandomEdits {
    #[serde(flatten)]
    alphabet: Alphabet,
    longest: usize,
    runs: Vec<(u32, Vec<String>)>,
}

#[derive(Deserialize)]
struct NamedTexts {
    named: Vec<NamedText>,
}

#[derive(Deserialize)]
struct NamedText {
    name: String,
    path: String,
    content: String,
}

const PLACEMENTS: [Placement; 3] = [Placement::Before, Placement::After, Placement::Child];
const DIRECTIONS: [MoveDirection; 2] = [MoveDirection::Up, MoveDirection::Down];

fn statuses() -> Vec<Option<SectionStatus>> {
    [None].into_iter().chain(SectionStatus::ALL.map(Some)).collect()
}

const fn refusal_name(refusal: Refusal) -> &'static str {
    match refusal {
        Refusal::SamePlace => "same-place",
        Refusal::IntoItself => "into-itself",
        Refusal::TooDeep => "too-deep",
        Refusal::Unsafe => "unsafe",
    }
}

fn inserted(chapter: &Chapter, at: InsertAt<'_>, title: &str, level: u8) -> Option<Inserted> {
    insert_section(chapter, at, title, level).ok()
}

fn shown_insertion(inserted: &Option<Inserted>) -> Value {
    json!(inserted.as_ref().map(|inserted| (&inserted.content, inserted.heading_line)))
}

fn shown_relocation(plan: &Result<RelocationPlan, Refusal>, result: &Result<Relocation, Refusal>) -> Value {
    let plan = match plan {
        Ok(plan) => json!([plan.level, plan.delta, plan.parent_id]),
        Err(refusal) => json!(refusal_name(*refusal)),
    };
    let result = match result {
        Ok(Relocation { plan, content, heading_line }) => json!([plan.level, plan.delta, plan.parent_id, content, heading_line]),
        Err(refusal) => json!(refusal_name(*refusal)),
    };
    json!([plan, result])
}

fn relocated(chapter: &Chapter, section: &Section, target: &Section, placement: Placement) -> Value {
    shown_relocation(&relocation_plan(chapter, section, target, placement), &relocate_section(chapter, section, target, placement))
}

fn renamed(name: &str) -> Option<String> {
    name.contains('a').then(|| format!("{}é", text::trim(name)))
}

fn every_edit(chapter: &Chapter, section: &Section) -> Value {
    let source = section_source(chapter, section);
    let typed = [
        source.clone(),
        format!("{source}\n\nmore text"),
        String::new(),
        " \n\t".to_owned(),
        "# Renamed".to_owned(),
        "text only".to_owned(),
        format!("\n{}\r\n\r\nmore\r\n", source.replace('\n', "\r\n")),
        format!("{source}\n\n```\nnever closed"),
        "## New section\n\n# Two".to_owned(),
    ];
    let replaced = typed.map(|next| {
        let content = replace_section_source(chapter, section, &next);
        let damage = structural_damage(chapter, &parse(&content), &section.id);
        json!([content, keeps_its_sections(chapter, &content), damage])
    });
    let marked: Vec<String> = statuses().into_iter().map(|status| set_section_status(chapter, section, status)).collect();
    let moved = DIRECTIONS.map(|direction| move_section(chapter, section, direction));
    let shifted = [-2, -1, 0, 1, 2].map(|delta| shift_section_level(chapter, section, delta));
    let pasted = [Some(section), None].map(|before| insert_source(chapter, before, "## Pasted\r\nline\n\nend \n\u{feff}"));
    json!([
        source,
        replaced,
        marked,
        ensure_section_marker(chapter, section),
        shown_insertion(&inserted(chapter, InsertAt::End, NEW_SECTION_TITLE, 9)),
        shown_insertion(&inserted(chapter, InsertAt::Before(section), "Ahead", 1)),
        shown_insertion(&inserted(chapter, InsertAt::After(section), "", 1)),
        shown_insertion(&inserted(chapter, InsertAt::ChildOf(section), "Child", 1)),
        delete_section(chapter, section),
        moved,
        shifted,
        pasted,
        rewrite_link_chapters(&chapter.content, &renamed),
    ])
}

fn every_edit_of_all(chapter: &Chapter) -> String {
    digest(&chapter.sections.iter().map(|section| every_edit(chapter, section)).collect::<Vec<_>>())
}

fn every_relocation(chapter: &Chapter) -> String {
    let pairs = chapter.sections.iter().flat_map(|section| chapter.sections.iter().map(move |target| (section, target)));
    digest(&pairs.flat_map(|(section, target)| PLACEMENTS.map(|placement| relocated(chapter, section, target, placement))).collect::<Vec<_>>())
}

fn some_relocations(chapter: &Chapter) -> String {
    let sections = &chapter.sections;
    let relocations = sections.iter().enumerate().flat_map(|(index, section)| {
        let target = |turn: usize| &sections[(index * 7 + turn * 5 + 3) % sections.len()];
        [0, 1, 2].map(|turn| relocated(chapter, section, target(turn), PLACEMENTS[turn]))
    });
    digest(&relocations.collect::<Vec<_>>())
}

fn check_batches(golden: &Golden, documents: &[String], digests: &[String], one: impl Fn(&Chapter) -> String) {
    assert_eq!(documents.len().div_ceil(golden.batch), digests.len());
    for (batch, was) in documents.chunks(golden.batch).zip(digests) {
        let now: String = batch.iter().map(|content| one(&parse(content))).collect();
        assert_eq!(hash_text(&now), *was, "one of {batch:#?}");
    }
}

fn windows(content: &str) -> String {
    format!("\u{feff}{}", content.replace('\n', "\r\n"))
}

#[test]
fn every_edit_of_every_short_document_writes_as_before() {
    let golden: Golden = golden("doc-edit");
    let documents = every_document(&golden.alphabet, golden.most);
    check_batches(&golden, &documents, &golden.edits, every_edit_of_all);
    let documents: Vec<String> = documents.iter().map(|content| windows(content)).collect();
    check_batches(&golden, &documents, &golden.windows_edits, every_edit_of_all);
}

#[test]
fn every_relocation_in_every_short_document_lands_as_before() {
    let golden: Golden = golden("doc-edit");
    check_batches(&golden, &every_document(&golden.alphabet, golden.most + 1), &golden.relocations, every_relocation);
    let documents: Vec<String> = every_document(&golden.alphabet, golden.most).iter().map(|content| windows(content)).collect();
    check_batches(&golden, &documents, &golden.windows_relocations, every_relocation);
}

#[test]
fn text_after_a_bare_carriage_return_is_written_as_before() {
    let golden: Golden = golden("doc-edit");
    let documents = every_document(&golden.returns.alphabet, 3);
    check_batches(&golden, &documents, &golden.returns.edits, every_edit_of_all);
    check_batches(&golden, &documents, &golden.returns.relocations, every_relocation);
}

#[test]
fn named_chapters_are_edited_as_before() {
    let golden: Golden = golden("doc-edit");
    let texts = super::support::golden::<NamedTexts>("doc-parse").named;
    assert_eq!(texts.len(), golden.named.len());
    for (NamedText { name, path, content }, (edits, relocations)) in texts.iter().zip(&golden.named) {
        let chapter = parse_at(path, content);
        assert_eq!(chapter.sections.len(), edits.len(), "{name}");
        for (section, was) in chapter.sections.iter().zip(edits) {
            assert_eq!(digest(&every_edit(&chapter, section)), *was, "{name}: {}", section.reference);
        }
        let relocated = if chapter.sections.len() <= 8 { every_relocation(&chapter) } else { some_relocations(&chapter) };
        assert_eq!(relocated, *relocations, "{name}");
    }
    for (title, was) in &golden.new_chapters {
        assert_eq!(new_chapter_content(title), *was);
    }
}

fn random_source(random: &mut Random, chapter: &Chapter, section: &Section, alphabet: &Alphabet, titles: &[String]) -> String {
    let source = section_source(chapter, section);
    let with_heading = |heading: String| [heading.as_str()].into_iter().chain(source.split('\n').skip(1)).collect::<Vec<_>>().join("\n");
    match random.below(6) {
        0 => source,
        1 => format!("{source}\n\n{}", random.pick(&alphabet.pieces)),
        2 => with_heading(format!("{} {}", "#".repeat(usize::from(section.level)), random.pick(titles))),
        3 => random.document(alphabet),
        4 => format!("{}\r\n{}\r\n", source.replace('\n', "\r\n"), random.pick(&alphabet.pieces)),
        _ => with_heading(random.pick(&alphabet.pieces).clone()),
    }
}

fn random_edit(random: &mut Random, chapter: &Chapter, section: &Section, alphabet: &Alphabet, titles: &[String]) -> (Value, Option<String>) {
    let same = |content: Option<String>| (json!(content), content);
    let kept = |inserted: Option<Inserted>| (shown_insertion(&inserted), inserted.map(|inserted| inserted.content));
    let pasted = Alphabet { openers: alphabet.openers.clone(), pieces: alphabet.pieces.clone(), most: 4 };
    match random.below(14) {
        0..=2 => same(Some(replace_section_source(chapter, section, &random_source(random, chapter, section, &pasted, titles)))),
        3 => same(Some(set_section_status(chapter, section, *random.pick(&statuses())))),
        4 => same(Some(ensure_section_marker(chapter, section))),
        5 => {
            let title = random.pick(titles);
            kept(inserted(chapter, InsertAt::End, title, random.below(8) as u8))
        }
        6 => {
            let title = random.pick(titles);
            let at = [InsertAt::Before(section), InsertAt::After(section), InsertAt::ChildOf(section)][random.below(3)];
            kept(inserted(chapter, at, title, 1))
        }
        7 => same(Some(delete_section(chapter, section))),
        8 => same(move_section(chapter, section, *random.pick(&DIRECTIONS))),
        9 => same(shift_section_level(chapter, section, random.below(5) as i8 - 2)),
        10 | 11 => {
            let target = random.pick(&chapter.sections);
            let placement = *random.pick(&PLACEMENTS);
            let result = relocate_section(chapter, section, target, placement);
            (shown_relocation(&relocation_plan(chapter, section, target, placement), &result), result.ok().map(|relocation| relocation.content))
        }
        12 => {
            let before = (random.below(2) == 0).then_some(section);
            same(Some(insert_source(chapter, before, &random.document(&pasted))))
        }
        _ => same(Some(rewrite_link_chapters(&chapter.content, &renamed))),
    }
}

#[test]
fn chains_of_random_edits_write_as_before_at_every_step() {
    let Golden { titles, random: RandomEdits { alphabet, longest, runs }, .. } = golden("doc-edit");
    for (seed, steps) in &runs {
        let mut random = Random::new(*seed);
        let mut chapter = parse(&random.document(&alphabet));
        for (step, was) in steps.iter().enumerate() {
            if chapter.sections.is_empty() || utf16_len(&chapter.content) > longest {
                chapter = parse(&format!("# Fresh\n{}", random.document(&alphabet)));
            }
            let section = random.pick(&chapter.sections);
            let (result, content) = random_edit(&mut random, &chapter, section, &alphabet, &titles);
            let next = content.map_or_else(|| chapter.clone(), |content| parse(&content));
            let now = digest(&(&result, keeps_its_sections(&chapter, &next.content), structural_damage(&chapter, &next, &section.id), &next));
            assert_eq!(now, *was, "seed {seed}, step {step}, section {}, result {result:#}, from {:?}", section.id, chapter.content);
            chapter = next;
        }
    }
}
