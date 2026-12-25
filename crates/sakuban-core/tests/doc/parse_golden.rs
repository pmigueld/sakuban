use sakuban_core::text::{is_space, utf16_len};
use sakuban_core::*;
use serde::Deserialize;
use serde_json::{Value, json};

use super::support::*;

#[derive(Deserialize)]
struct Golden {
    batch: usize,
    spaces: Vec<u32>,
    unicode: Vec<Block>,
    texts: Vec<(String, String)>,
    named: Vec<Named>,
    enumerated: Vec<Enumerated>,
    documents: Seeded,
    fragments: Vec<Seeded>,
}

#[derive(Deserialize)]
struct Block {
    slugs: String,
    lower: String,
    titles: String,
}

#[derive(Deserialize)]
struct Named {
    name: String,
    path: String,
    content: String,
    chapter: Value,
}

#[derive(Deserialize)]
struct Enumerated {
    alphabet: Vec<String>,
    most: usize,
    digests: Vec<String>,
}

fn every_reading(text: &str) -> String {
    let lines: Vec<&str> = text.split('\n').collect();
    digest(&(
        slugify(text),
        parse_heading_line(text).map(|heading| (heading.level, heading.title, heading.marker)),
        parse_marker(text).map(|(marker, range)| (marker, utf16_len(&text[..range.start]), utf16_len(&text[range]))),
        extract_links(text),
        fenced_lines(&lines, 0),
        chapter_key_of(text),
        title_from_path(text),
        parse(text),
    ))
}

#[test]
fn letters_are_spaced_lowered_and_slugged_as_before() {
    let golden: Golden = golden("doc-parse");
    let spaces: Vec<u32> = (0..=0x10ffff).filter(|code| char::from_u32(*code).is_some_and(is_space)).collect();
    assert_eq!(spaces, golden.spaces);
    for (index, block) in golden.unicode.iter().enumerate() {
        let start = index as u32 * 1024;
        let letters: Vec<char> = (start..start + 1024).filter_map(char::from_u32).collect();
        let joined = |form: &dyn Fn(char) -> String| hash_text(&letters.iter().map(|letter| form(*letter)).collect::<Vec<_>>().join("\n"));
        assert_eq!(joined(&|letter| slugify(&format!("a{letter}b"))), block.slugs, "slugs from U+{start:x}");
        assert_eq!(joined(&|letter| letter.to_string().to_lowercase()), block.lower, "lower case from U+{start:x}");
        assert_eq!(joined(&|letter| title_from_path(&format!("{letter}x.md"))), block.titles, "titles from U+{start:x}");
    }
}

#[test]
fn named_chapters_parse_as_before() {
    let golden: Golden = golden("doc-parse");
    let mut found = Vec::new();
    for Named { name, path, content, chapter } in &golden.named {
        let now = parse_at(path, content);
        let mut shown = serde_json::to_value(&now).unwrap();
        shown.as_object_mut().unwrap().remove("content");
        shown["lines"] = json!(digest(&now.lines));
        differences(name, &shown, chapter, &mut found);
    }
    assert!(found.is_empty(), "{}", found.join("\n"));
}

#[test]
fn every_text_of_the_old_tests_reads_as_before() {
    let golden: Golden = golden("doc-parse");
    let wrong: Vec<&String> = golden.texts.iter().filter(|(text, was)| every_reading(text) != *was).map(|(text, _)| text).collect();
    assert!(wrong.is_empty(), "{wrong:#?}");
}

#[test]
fn every_short_document_parses_as_before() {
    let golden: Golden = golden("doc-parse");
    for Enumerated { alphabet, most, digests } in &golden.enumerated {
        let documents = every_document(alphabet, *most);
        assert_eq!(documents.len().div_ceil(golden.batch), digests.len());
        for (batch, was) in documents.chunks(golden.batch).zip(digests) {
            let now: String = batch.iter().map(|content| digest(&parse(content))).collect();
            assert_eq!(hash_text(&now), *was, "one of {batch:#?}");
        }
    }
}

#[test]
fn random_documents_parse_as_before() {
    golden::<Golden>("doc-parse").documents.check(|random, alphabet| digest(&parse(&random.document(alphabet))));
}

#[test]
fn random_fragments_read_as_before() {
    for set in golden::<Golden>("doc-parse").fragments {
        set.check(|random, alphabet| every_reading(&random.text(alphabet)));
    }
}
