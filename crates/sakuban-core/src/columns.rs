use std::collections::BTreeMap;
use std::sync::Arc;

use crate::edit::{MoveDirection, Placement, Refusal, relocation_plan};
use crate::types::*;
use crate::workspace::{SectionIndex, SpecWorkspace};

#[derive(Clone, Debug, PartialEq)]
pub struct ColumnGroup {
    pub key: String,
    pub chapter_key: String,
    pub parent_ref: Option<String>,
    pub label: Option<String>,
    pub preamble: Option<String>,
    pub sections: Vec<String>,
    pub slot: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Column {
    pub depth: usize,
    pub groups: Vec<ColumnGroup>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum CardLight {
    Selected,
    Within,
    Lineage,
    Near,
    Far,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DropPreview {
    Allowed { from_level: u8, to_level: u8, parent_ref: Option<String> },
    Refused(Refusal),
    OtherChapter,
    Gone,
}

impl DropPreview {
    pub fn text(&self, placement: Placement, target_title: &str) -> String {
        match (self, placement) {
            (Self::Allowed { .. }, Placement::Child) => format!("Into “{target_title}”"),
            (Self::Allowed { .. }, Placement::Before) => format!("In front of “{target_title}”"),
            (Self::Allowed { .. }, Placement::After) => format!("After “{target_title}”"),
            (Self::Refused(refusal), _) => refusal.text().to_owned(),
            (Self::OtherChapter, _) => "Sections move within their own chapter.".to_owned(),
            (Self::Gone, _) => "That section is no longer in the specification.".to_owned(),
        }
    }
}

fn column_at(columns: &mut Vec<Column>, depth: usize) -> &mut Column {
    while columns.len() <= depth {
        columns.push(Column { depth: columns.len(), groups: Vec::new() });
    }
    &mut columns[depth]
}

pub fn build_columns(spec: &SpecWorkspace) -> Vec<Column> {
    let mut columns = Vec::new();
    for chapter in &spec.chapters {
        column_at(&mut columns, 0).groups.push(ColumnGroup {
            key: format!("{}#", chapter.key),
            chapter_key: chapter.key.clone(),
            parent_ref: None,
            label: Some(chapter.path.clone()),
            preamble: Some(chapter.preamble.clone()).filter(|text| !text.is_empty()),
            sections: Vec::new(),
            slot: None,
        });
        for section in &chapter.sections {
            let column = column_at(&mut columns, section.depth);
            let key = format!("{}#{}", chapter.key, section.parent_id.as_deref().unwrap_or_default());
            match column.groups.last_mut() {
                Some(last) if last.key == key => last.sections.push(section.reference.clone()),
                _ => column.groups.push(ColumnGroup {
                    chapter_key: chapter.key.clone(),
                    parent_ref: Some(key.clone()),
                    key,
                    label: None,
                    preamble: None,
                    sections: vec![section.reference.clone()],
                    slot: None,
                }),
            }
        }
    }
    columns
}

fn place(at: SectionIndex) -> (usize, usize) {
    (at.chapter, at.section)
}

pub fn with_child_slot(mut columns: Vec<Column>, spec: &SpecWorkspace, reference: Option<&str>) -> Vec<Column> {
    let Some(at) = reference.and_then(|reference| spec.by_ref.get(reference)) else {
        return columns;
    };
    let parent = spec.at(*at);
    if parent.level >= 6 {
        return columns;
    }
    let groups = &mut column_at(&mut columns, parent.depth + 1).groups;
    if let Some(beneath) = groups.iter_mut().find(|group| group.parent_ref.as_deref() == Some(&parent.reference)) {
        beneath.slot = Some(parent.reference.clone());
        return columns;
    }
    let follows = |group: &ColumnGroup| {
        let first = group.sections.first().and_then(|first| spec.by_ref.get(first));
        first.is_some_and(|first| place(*first) > place(*at))
    };
    let before = groups.iter().position(follows).unwrap_or(groups.len());
    groups.insert(
        before,
        ColumnGroup {
            key: format!("{}/slot", parent.reference),
            chapter_key: parent.chapter_key.clone(),
            parent_ref: Some(parent.reference.clone()),
            label: None,
            preamble: None,
            sections: Vec::new(),
            slot: Some(parent.reference.clone()),
        },
    );
    columns
}

pub fn column_neighbor(spec: &SpecWorkspace, reference: Option<&str>, direction: MoveDirection) -> Option<String> {
    let Some(at) = reference.and_then(|reference| spec.by_ref.get(reference)) else {
        return spec.sections().next().map(|first| first.reference.clone());
    };
    let depth = spec.at(*at).depth;
    let mut column = spec.order.iter().filter(|other| spec.at(**other).depth == depth);
    let next = match direction {
        MoveDirection::Up => column.take_while(|other| *other != at).last(),
        MoveDirection::Down => column.find(|other| *other == at).and_then(|_| column.next()),
    };
    next.map(|next| spec.at(*next).reference.clone())
}

pub fn card_lights(spec: &SpecWorkspace, selected: Option<&str>) -> BTreeMap<String, CardLight> {
    let mut lights = BTreeMap::new();
    let Some(selected) = selected.and_then(|reference| spec.section(reference)) else {
        return lights;
    };
    let mut light = |sections: Vec<&Section>, light: CardLight| lights.extend(sections.into_iter().map(|section| (section.reference.clone(), light)));
    light(spec.siblings(selected), CardLight::Near);
    light(spec.ancestors(selected), CardLight::Lineage);
    light(spec.descendants(selected), CardLight::Within);
    light(vec![selected], CardLight::Selected);
    lights
}

pub fn alignment_targets(spec: &SpecWorkspace, selected: Option<&str>) -> BTreeMap<usize, Vec<String>> {
    let mut targets: BTreeMap<usize, Vec<String>> = BTreeMap::new();
    let Some(selected) = selected.and_then(|reference| spec.section(reference)) else {
        return targets;
    };
    let line = spec.ancestors(selected).into_iter().chain([selected]).chain(spec.descendants(selected));
    for section in line {
        targets.entry(section.depth).or_default().push(section.reference.clone());
    }
    targets
}

const CHILD_ZONE_MAX: f64 = 72.0;
const CHILD_ZONE_SHARE: f64 = 0.28;

pub fn placement_at(x: f32, y: f32, width: f32, height: f32) -> Placement {
    let [x, y, width, height] = [x, y, width, height].map(f64::from);
    if x >= width - CHILD_ZONE_MAX.min(width * CHILD_ZONE_SHARE) {
        return Placement::Child;
    }
    if y < height / 2.0 { Placement::Before } else { Placement::After }
}

pub fn preview_drop(spec: &SpecWorkspace, reference: &str, target_ref: &str, placement: Placement) -> DropPreview {
    let (Some(section), Some(target)) = (spec.section(reference), spec.section(target_ref)) else {
        return DropPreview::Gone;
    };
    let (Some(chapter), Some(other)) = (spec.chapter_of(section), spec.chapter_of(target)) else {
        return DropPreview::Gone;
    };
    if !Arc::ptr_eq(chapter, other) {
        return DropPreview::OtherChapter;
    }
    match relocation_plan(chapter, section, target, placement) {
        Err(refusal) => DropPreview::Refused(refusal),
        Ok(plan) => DropPreview::Allowed {
            from_level: section.level,
            to_level: plan.level,
            parent_ref: plan.parent_id.map(|id| format!("{}#{id}", section.chapter_key)),
        },
    }
}

pub fn heading_of(section: &Section) -> String {
    "#".repeat(usize::from(section.level))
}
