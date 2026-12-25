use std::cmp::Ordering;
use std::sync::Arc;

use sakuban_core::*;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::support::*;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Golden {
    names: Vec<String>,
    paths: Vec<String>,
    specs: Vec<Spec>,
    compared: Vec<(String, Vec<i8>)>,
    refs: Vec<(String, (String, Option<String>))>,
    random_paths: Seeded,
    renames: Seeded,
    edits: Edits,
}

#[derive(Deserialize)]
struct Spec {
    name: String,
    files: Vec<(String, String)>,
    relations: Value,
}

#[derive(Deserialize)]
struct Edits {
    #[serde(flatten)]
    alphabet: Alphabet,
    runs: Vec<(u32, Vec<String>)>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SectionRelations {
    #[serde(rename = "ref")]
    reference: String,
    links: Vec<ResolvedLink>,
    links_from_nowhere: Vec<ResolvedLink>,
    ancestors: Vec<String>,
    descendants: Vec<String>,
    children: Vec<String>,
    siblings: Vec<String>,
    lineage: Vec<String>,
    moves: Vec<Option<String>>,
    stored: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ChapterRelations {
    key: String,
    path: String,
    hash: String,
    preamble_links: Vec<ResolvedLink>,
    parent: Option<ResolvedLink>,
    sections: Vec<SectionRelations>,
}

#[derive(Serialize)]
struct Relations {
    chapters: Vec<ChapterRelations>,
    order: Vec<String>,
    start: [Option<String>; 2],
    names: Vec<Option<String>>,
    backlinks: Vec<(String, Vec<String>)>,
}

fn section_relations(ws: &SpecWorkspace, section: &Section) -> SectionRelations {
    let refs = |sections: Vec<&Section>| sections.into_iter().map(|section| section.reference.clone()).collect();
    let resolved = |from: &str| section.links.iter().map(|link| ws.resolve_link(from, link)).collect();
    let step = |step| match step {
        LineageStep::Preamble(chapter) => chapter.key.clone(),
        LineageStep::Section(section) => section.reference.clone(),
    };
    let directions = [NavDirection::Prev, NavDirection::Next, NavDirection::Parent, NavDirection::Child];
    SectionRelations {
        reference: section.reference.clone(),
        links: resolved(&section.chapter_key),
        links_from_nowhere: resolved("not-a-chapter"),
        ancestors: refs(ws.ancestors(section)),
        descendants: refs(ws.descendants(section)),
        children: refs(ws.children(section)),
        siblings: refs(ws.siblings(section)),
        lineage: ws.lineage(section).into_iter().map(step).collect(),
        moves: directions.map(|direction| ws.navigate(Some(&section.reference), direction)).to_vec(),
        stored: ws.resolve_stored_ref(&format!("gone#{}", section.id)).map(|section| section.reference.clone()),
    }
}

fn every_relation(ws: &SpecWorkspace, names: &[String]) -> Relations {
    let chapter_relations = |chapter: &Arc<Chapter>| ChapterRelations {
        key: chapter.key.clone(),
        path: chapter.path.clone(),
        hash: chapter.hash.clone(),
        preamble_links: chapter.preamble_links.iter().map(|link| ws.resolve_link(&chapter.key, link)).collect(),
        parent: chapter.parent.as_ref().map(|link| ws.resolve_link(&chapter.key, link)),
        sections: chapter.sections.iter().map(|section| section_relations(ws, section)).collect(),
    };
    Relations {
        chapters: ws.chapters.iter().map(chapter_relations).collect(),
        order: ws.sections().map(|section| section.reference.clone()).collect(),
        start: [ws.navigate(None, NavDirection::Prev), ws.navigate(Some("gone#gone"), NavDirection::Child)],
        names: names.iter().map(|name| ws.resolve_chapter(name).map(|chapter| chapter.key.clone())).collect(),
        backlinks: ws.backlinks().into_iter().collect(),
    }
}

const fn sign(order: Ordering) -> i8 {
    order as i8
}

#[test]
fn named_specs_relate_as_before() {
    let golden: Golden = golden("doc-workspace");
    let mut found = Vec::new();
    for Spec { name, files, relations } in &golden.specs {
        let files: Vec<SpecFile> = files.iter().map(|(path, content)| spec_file(path, content)).collect();
        let now = serde_json::to_value(every_relation(&SpecWorkspace::build(&files, None), &golden.names)).unwrap();
        differences(name, &now, relations, &mut found);
    }
    assert!(found.is_empty(), "{}", found.join("\n"));
}

#[test]
fn paths_sort_and_refs_split_as_before() {
    let golden: Golden = golden("doc-workspace");
    let paths: Vec<&String> = golden.compared.iter().map(|(path, _)| path).collect();
    for (a, signs) in &golden.compared {
        for (b, was) in paths.iter().zip(signs) {
            assert_eq!(sign(compare_paths(a, b)), *was, "{a:?} against {b:?}");
        }
    }
    golden.random_paths.check(|random, alphabet| {
        let a = random.text(alphabet);
        sign(compare_paths(&a, &random.text(alphabet))).to_string()
    });
    for (reference, was) in golden.refs {
        assert_eq!(split_ref(&reference), was, "{reference:?}");
    }
}

#[test]
fn chapters_are_renamed_in_links_as_before() {
    let golden: Golden = golden("doc-workspace");
    let key = |path: &String| chapter_key_of(path);
    golden.renames.check(|random, _| {
        let count = 1 + random.below(5);
        let keys: Vec<String> = (0..count).map(|_| key(random.pick(&golden.paths))).collect();
        let keys: Vec<&str> = keys.iter().map(String::as_str).collect();
        let from = *random.pick(&keys);
        let to = key(random.pick(&golden.paths));
        let name = if random.below(3) == 0 { random.pick(&golden.names).as_str() } else { from };
        let base = if random.below(2) == 0 {
            name
        } else {
            let file = name.rsplit('/').next().unwrap();
            let rest = file.trim_start_matches(|letter: char| letter.is_ascii_digit());
            if rest == file { file } else { rest.trim_start_matches(['-', '_', '.', ' ']) }
        };
        let lead = random.pick(&["", " ", "\u{a0}"]);
        let extension = random.pick(&["", ".md", ".MD"]);
        let trail = random.pick(&["", "  ", "\u{feff}"]);
        let written = format!("{lead}{base}{extension}{trail}");
        digest(&(resolve_chapter_key(&keys, &written), renamed_chapter_name(&keys, &written, from, &to)))
    });
}

fn random_files(random: &mut Random, golden: &Golden) -> Vec<SpecFile> {
    let chosen: Vec<&String> = golden.paths.iter().filter(|_| random.below(2) == 0).collect();
    chosen.into_iter().map(|path| spec_file(path, &random.document(&golden.edits.alphabet))).collect()
}

fn with_other_case(path: &str) -> String {
    let (stem, extension) = path.split_at(path.len() - 3);
    format!("{stem}{}", if extension == ".md" { ".MD" } else { ".md" })
}

fn edit_files(random: &mut Random, files: &mut Vec<SpecFile>, golden: &Golden) {
    let kind = random.below(8);
    let at = random.below(files.len().max(1));
    let path = random.pick(&golden.paths);
    let text = random.document(&golden.edits.alphabet);
    let is_free = files.iter().all(|file| file.path != *path);
    if kind == 0 {
        if is_free {
            files.push(spec_file(path, &text));
        }
        return;
    }
    let Some(SpecFile { path: old_path, content, hash, .. }) = files.get(at).cloned() else { return };
    match kind {
        1 | 2 => files[at] = spec_file(&old_path, &format!("{content}\n{}\n", random.pick(&golden.edits.alphabet.pieces))),
        3 => files[at] = spec_file(&old_path, &text),
        4 => files[at].hash = format!("{hash}x"),
        5 => files[at] = spec_file(&with_other_case(&old_path), &content),
        6 if is_free => files[at] = spec_file(path, &content),
        6 => {}
        _ => drop(files.remove(at)),
    }
}

fn assert_same_workspace(ws: &SpecWorkspace, fresh: &SpecWorkspace) {
    assert_eq!(ws.chapters, fresh.chapters);
    assert_eq!(ws.order, fresh.order);
    assert_eq!(ws.by_ref, fresh.by_ref);
}

#[test]
fn a_workspace_rebuilt_after_each_random_edit_relates_as_before() {
    let golden: Golden = golden("doc-workspace");
    for (seed, steps) in &golden.edits.runs {
        let mut random = Random::new(*seed);
        let mut files = random_files(&mut random, &golden);
        let mut ws = SpecWorkspace::build(&files, None);
        for (step, was) in steps.iter().enumerate() {
            if step > 0 {
                edit_files(&mut random, &mut files, &golden);
                ws = SpecWorkspace::build(&files, Some(&ws));
                assert_same_workspace(&ws, &SpecWorkspace::build(&files, None));
            }
            assert_eq!(digest(&every_relation(&ws, &golden.names)), *was, "seed {seed}, step {step}, {files:#?}");
        }
    }
}
