use std::collections::HashMap;
use std::hash::{DefaultHasher, Hash, Hasher};

use sakuban_core::{Column, SpecWorkspace};

const GROUP_GAP: f32 = 8.0;
const CARD_GAP: f32 = 1.0;
const SLOT_GAP: f32 = 6.0;
const ADD_FIRST_GAP: f32 = 2.0;

#[derive(Clone, Debug, PartialEq)]
pub struct Row {
    pub key: String,
    pub gap: f32,
    pub kind: RowKind,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RowKind {
    Label { path: String },
    Preamble { chapter_key: String, last: bool },
    AddFirst { chapter_key: String },
    Card { reference: String, first: bool, last: bool },
    Slot { parent: String },
}

fn escaped(name: &str) -> String {
    name.replace('%', "%25").replace('/', "%2F")
}

pub fn card_key(reference: &str) -> String {
    format!("card:{}", escaped(reference))
}

pub fn card_of(key: &str) -> Option<String> {
    key.strip_prefix("card:").map(|name| name.replace("%2F", "/").replace("%25", "%"))
}

impl Row {
    fn new(group: &str, name: &str, gap: f32, kind: RowKind) -> Self {
        Self { key: format!("{name}:{}", escaped(group)), gap, kind }
    }

    pub fn content_key(&self) -> String {
        match &self.kind {
            RowKind::Label { .. } => "label".into(),
            RowKind::Preamble { .. } => "preamble".into(),
            RowKind::AddFirst { .. } => "add-first".into(),
            RowKind::Card { reference, .. } => card_key(reference),
            RowKind::Slot { .. } => "slot".into(),
        }
    }

    pub fn path(&self) -> String {
        format!("{}/{}", self.key, self.content_key())
    }

    pub fn is_card(&self) -> bool {
        matches!(self.kind, RowKind::Card { .. } | RowKind::Preamble { .. })
    }
}

pub fn rows(column: &Column, read_only: bool) -> Vec<Row> {
    let mut rows = Vec::new();
    for (at, group) in column.groups.iter().enumerate() {
        let mut opening = true;
        let mut gap = |base: f32| match std::mem::replace(&mut opening, false) {
            true if at > 0 => GROUP_GAP,
            true => 0.0,
            false => base,
        };
        if let Some(path) = &group.label {
            rows.push(Row::new(&group.key, "label", gap(0.0), RowKind::Label { path: path.clone() }));
        }
        let opens = group.preamble.is_some();
        if opens {
            let kind = RowKind::Preamble { chapter_key: group.chapter_key.clone(), last: group.sections.is_empty() };
            rows.push(Row::new(&group.key, "preamble", gap(0.0), kind));
        }
        if group.parent_ref.is_none() && group.sections.is_empty() && !read_only {
            rows.push(Row::new(&group.key, "first", gap(ADD_FIRST_GAP), RowKind::AddFirst { chapter_key: group.chapter_key.clone() }));
        }
        for (index, reference) in group.sections.iter().enumerate() {
            let first = index == 0 && !opens;
            let kind = RowKind::Card { reference: reference.clone(), first, last: index + 1 == group.sections.len() };
            rows.push(Row::new(reference, "row", gap(if first { 0.0 } else { CARD_GAP }), kind));
        }
        if let Some(parent) = &group.slot {
            let after_a_card = opens || !group.sections.is_empty();
            rows.push(Row::new(&group.key, "slot", gap(if after_a_card { SLOT_GAP } else { 0.0 }), RowKind::Slot { parent: parent.clone() }));
        }
    }
    rows
}

fn text_estimate(text: &str) -> f32 {
    let line = |line: &str| if line.is_empty() { 0.55 } else { line.chars().count().div_ceil(56) as f32 };
    (34.0 + text.split('\n').map(line).sum::<f32>() * 17.0).round()
}

pub fn estimate(row: &Row, spec: &SpecWorkspace) -> f32 {
    let content = match &row.kind {
        RowKind::Label { .. } => 20.0,
        RowKind::AddFirst { .. } => 22.0,
        RowKind::Slot { .. } => 44.0,
        RowKind::Preamble { chapter_key, .. } => text_estimate(spec.chapter(chapter_key).map_or("", |chapter| &chapter.preamble)),
        RowKind::Card { reference, .. } => text_estimate(spec.section(reference).map_or("", |section| &section.body)),
    };
    row.gap + content
}

#[derive(Clone, Debug, Default)]
pub struct Lane {
    pub depth: usize,
    pub rows: Vec<Row>,
    pub estimates: Vec<f32>,
    pub keys_version: u64,
    pub estimates_version: u64,
    cards: HashMap<String, usize>,
}

fn hash_of(value: impl Hash) -> u64 {
    let mut hasher = DefaultHasher::new();
    value.hash(&mut hasher);
    hasher.finish()
}

impl Lane {
    pub fn new(column: &Column, spec: &SpecWorkspace, read_only: bool) -> Self {
        let rows = rows(column, read_only);
        let estimates: Vec<f32> = rows.iter().map(|row| estimate(row, spec)).collect();
        let cards = rows.iter().enumerate().filter_map(|(at, row)| match &row.kind {
            RowKind::Card { reference, .. } => Some((reference.clone(), at)),
            _ => None,
        });
        Self {
            depth: column.depth,
            cards: cards.collect(),
            keys_version: hash_of(rows.iter().map(|row| &row.key).collect::<Vec<_>>()),
            estimates_version: hash_of(estimates.iter().map(|height| height.to_bits()).collect::<Vec<_>>()),
            estimates,
            rows,
        }
    }

    pub fn card(&self, reference: &str) -> Option<usize> {
        self.cards.get(reference).copied()
    }

    pub fn slot(&self) -> Option<usize> {
        self.rows.iter().position(|row| matches!(row.kind, RowKind::Slot { .. }))
    }

    pub fn first_card(&self) -> Option<usize> {
        self.rows.iter().position(Row::is_card)
    }
}
