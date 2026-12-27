use std::collections::hash_map::Entry;
use std::collections::{HashMap, HashSet};
use std::fmt;

use sakuban_core::hash_text;
use sakuban_core::text::{trim, trim_end};
use serde::Deserialize;
use serde::de::{Deserializer, MapAccess, SeqAccess, Visitor};
use serde_json::{Value, json};

use crate::backend::Backend;

pub const LEGACY_KEY: &str = "sakuban_document_v1";
pub const LEGACY_HANDLED_KEY: &str = "sakuban_legacy_handled";
const SAMPLE_FINGERPRINT: &str = "0cdb80074f5c21ab";

#[derive(Clone, Debug, PartialEq)]
pub struct LegacyCard {
    pub id: String,
    pub title: String,
    pub body: String,
    pub status: Option<String>,
    pub role: Option<String>,
    pub parent_id: Option<String>,
    pub order: Option<f64>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LegacyDocument {
    pub title: String,
    pub cards: Vec<LegacyCard>,
}

#[derive(Deserialize)]
struct Stored {
    #[serde(default)]
    title: Value,
    cards: InOrder,
}

struct InOrder(Vec<Value>);

impl<'de> Deserialize<'de> for InOrder {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct Cards;

        impl<'de> Visitor<'de> for Cards {
            type Value = InOrder;

            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("cards by their id, or a list of cards")
            }

            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<InOrder, A::Error> {
                let mut cards = Vec::new();
                while let Some(card) = map.next_entry::<String, Value>()? {
                    cards.push(card);
                }
                Ok(InOrder(as_a_browser_orders(cards)))
            }

            fn visit_seq<A: SeqAccess<'de>>(self, mut list: A) -> Result<InOrder, A::Error> {
                let mut cards = Vec::new();
                while let Some(card) = list.next_element()? {
                    cards.push(card);
                }
                Ok(InOrder(cards))
            }
        }

        deserializer.deserialize_any(Cards)
    }
}

fn as_a_browser_orders<T>(entries: impl IntoIterator<Item = (String, T)>) -> Vec<T> {
    let mut places: HashMap<String, usize> = HashMap::new();
    let mut ordered: Vec<(Option<u32>, T)> = Vec::new();
    for (key, value) in entries {
        let index = key.parse().ok().filter(|index: &u32| *index != u32::MAX && index.to_string() == key);
        match places.entry(key) {
            Entry::Occupied(place) => ordered[*place.get()].1 = value,
            Entry::Vacant(place) => {
                place.insert(ordered.len());
                ordered.push((index, value));
            }
        }
    }
    ordered.sort_by_key(|(index, _)| index.unwrap_or(u32::MAX));
    ordered.into_iter().map(|(_, value)| value).collect()
}

fn card(value: &Value) -> Option<LegacyCard> {
    let text = |key: &str| value.get(key).and_then(Value::as_str).map(str::to_owned);
    Some(LegacyCard {
        id: text("id")?,
        title: text("title")?,
        body: text("body")?,
        status: text("status"),
        role: text("role"),
        parent_id: text("parentId"),
        order: value.get("order").and_then(Value::as_f64),
    })
}

pub fn parse_legacy(raw: Option<&str>) -> Option<LegacyDocument> {
    let stored: Stored = serde_json::from_str(raw?).ok()?;
    let cards = as_a_browser_orders(stored.cards.0.iter().filter_map(card).map(|card| (card.id.clone(), card)));
    if cards.is_empty() {
        return None;
    }
    let title = stored.title.as_str().map(trim).filter(|title| !title.is_empty()).unwrap_or("Imported document").to_owned();
    let document = LegacyDocument { title, cards };
    (fingerprint(&document) != SAMPLE_FINGERPRINT).then_some(document)
}

fn fingerprint(document: &LegacyDocument) -> String {
    let mut cards: Vec<&LegacyCard> = document.cards.iter().collect();
    cards.sort_by_key(|card| card.id.to_lowercase());
    let number = |order: f64| if order.fract() == 0.0 { json!(order as i64) } else { json!(order) };
    let cards: Vec<Value> = cards.iter().map(|card| json!([card.id, card.title, card.body, card.status, card.parent_id, card.order.map(number)])).collect();
    hash_text(&json!([document.title, cards]).to_string())
}

struct Import<'a> {
    cards: Vec<&'a LegacyCard>,
    seen: HashSet<&'a str>,
    lines: Vec<String>,
}

impl<'a> Import<'a> {
    fn place(&mut self, card: &'a LegacyCard, depth: usize) {
        if !self.seen.insert(&card.id) {
            return;
        }
        let known = [("status", &card.status), ("role", &card.role)];
        let kept: String = known.iter().filter_map(|(name, value)| Some(format!(" {name}=\"{}\"", value.as_ref()?))).collect();
        let title = match trim(&card.title) {
            "" => "Untitled",
            title => title,
        };
        self.lines.push(format!("{} {title} <!-- card:id=\"{}\"{kept} -->", "#".repeat(depth.min(6)), card.id));
        self.lines.push(String::new());
        if !trim(&card.body).is_empty() {
            self.lines.extend([trim(&card.body).to_owned(), String::new()]);
        }
        let children: Vec<&LegacyCard> = self.cards.iter().filter(|child| child.parent_id.as_ref() == Some(&card.id)).copied().collect();
        for child in children {
            self.place(child, depth + 1);
        }
    }
}

pub fn legacy_to_markdown(document: &LegacyDocument) -> String {
    let mut cards: Vec<&LegacyCard> = document.cards.iter().collect();
    cards.sort_by(|a, b| a.order.unwrap_or(0.0).total_cmp(&b.order.unwrap_or(0.0)));
    let has_parent = |card: &LegacyCard| card.parent_id.as_ref().is_some_and(|parent| document.cards.iter().any(|other| other.id == *parent));
    let (below, roots): (Vec<&LegacyCard>, Vec<&LegacyCard>) = cards.iter().partition(|card| has_parent(card));
    let mut import = Import { cards, seen: HashSet::new(), lines: vec![format!("# {}", document.title), String::new()] };
    for card in roots.into_iter().chain(below) {
        import.place(card, 2);
    }
    format!("{}\n", trim_end(&import.lines.join("\n")))
}

pub fn pending_legacy(backend: &dyn Backend) -> Option<LegacyDocument> {
    if backend.preference(LEGACY_HANDLED_KEY).is_some_and(|handled| !handled.is_empty()) {
        return None;
    }
    parse_legacy(backend.preference(LEGACY_KEY).as_deref())
}
