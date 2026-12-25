use std::path::Path;
use std::sync::Arc;

use sakuban_core::*;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub fn golden<T: DeserializeOwned>(name: &str) -> T {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden").join(format!("{name}.json"));
    let text = std::fs::read_to_string(&path).unwrap_or_else(|error| panic!("{}: {error}", path.display()));
    serde_json::from_str(&text).unwrap_or_else(|error| panic!("{}: {error}", path.display()))
}

pub fn digest<T: Serialize>(value: &T) -> String {
    hash_text(&serde_json::to_string(value).unwrap())
}

pub fn parse(content: &str) -> Chapter {
    parse_at("doc.md", content)
}

pub fn parse_at(path: &str, content: &str) -> Chapter {
    parse_chapter(path, Arc::from(content), None)
}

pub fn spec_file(path: &str, content: &str) -> SpecFile {
    SpecFile { path: path.to_owned(), content: Arc::from(content), hash: hash_text(content), mtime_ms: 0.0 }
}

pub fn differences(at: &str, actual: &Value, expected: &Value, found: &mut Vec<String>) {
    match (actual, expected) {
        (Value::Object(a), Value::Object(b)) if a.keys().eq(b.keys()) => {
            for (key, value) in a {
                differences(&format!("{at}.{key}"), value, &b[key], found);
            }
        }
        (Value::Array(a), Value::Array(b)) if a.len() == b.len() => {
            for (index, (value, wanted)) in a.iter().zip(b).enumerate() {
                differences(&format!("{at}[{index}]"), value, wanted, found);
            }
        }
        _ if actual == expected => {}
        _ => found.push(format!("{at}: now {actual}, was {expected}")),
    }
}

#[derive(Deserialize)]
pub struct Alphabet {
    pub openers: Vec<String>,
    pub pieces: Vec<String>,
    pub most: usize,
}

#[derive(Deserialize)]
pub struct Seeded {
    pub name: String,
    #[serde(flatten)]
    pub alphabet: Alphabet,
    pub each: usize,
    pub runs: Vec<(u32, String)>,
}

impl Seeded {
    pub fn check(&self, one: impl Fn(&mut Random, &Alphabet) -> String) {
        for (seed, was) in &self.runs {
            let mut random = Random::new(*seed);
            let now: String = (0..self.each).map(|_| one(&mut random, &self.alphabet)).collect();
            assert_eq!(hash_text(&now), *was, "{} from seed {seed}", self.name);
        }
    }
}

pub struct Random(u32);

impl Random {
    pub fn new(seed: u32) -> Self {
        Self(seed)
    }

    pub fn next(&mut self) -> u32 {
        self.0 = self.0.wrapping_add(0x6d2b_79f5);
        let mut mixed = (self.0 ^ (self.0 >> 15)).wrapping_mul(1 | self.0);
        mixed = mixed.wrapping_add((mixed ^ (mixed >> 7)).wrapping_mul(61 | mixed)) ^ mixed;
        mixed ^ (mixed >> 14)
    }

    pub fn below(&mut self, limit: usize) -> usize {
        self.next() as usize % limit
    }

    pub fn pick<'a, T>(&mut self, list: &'a [T]) -> &'a T {
        &list[self.below(list.len())]
    }

    pub fn text(&mut self, alphabet: &Alphabet) -> String {
        let mut text = self.pick(&alphabet.openers).clone();
        let count = self.below(alphabet.most + 1);
        (0..count).for_each(|_| text.push_str(self.pick(&alphabet.pieces)));
        text
    }

    pub fn document(&mut self, alphabet: &Alphabet) -> String {
        let mut text = self.pick(&alphabet.openers).clone();
        let count = self.below(alphabet.most + 1);
        let ending = self.below(4);
        for index in 0..count {
            text.push_str(self.pick(&alphabet.pieces));
            text.push_str(match ending {
                0 => "\n",
                1 => "\r\n",
                2 if self.below(2) == 0 => "\n",
                2 => "\r\n",
                _ if index + 1 < count => "\n",
                _ => "",
            });
        }
        text
    }
}

pub fn every_document(alphabet: &[String], most: usize) -> Vec<String> {
    let mut contents = vec![String::new()];
    let mut frontier: Vec<String> = alphabet.to_vec();
    for length in 1..=most {
        contents.extend(frontier.iter().cloned());
        if length < most {
            frontier = frontier.iter().flat_map(|prefix| alphabet.iter().map(move |line| format!("{prefix}\n{line}"))).collect();
        }
    }
    contents
}
