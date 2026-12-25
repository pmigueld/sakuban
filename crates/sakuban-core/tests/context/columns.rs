use std::collections::{HashMap, HashSet};

use sakuban_core::MoveDirection::{Down, Up};
use sakuban_core::{
    CardLight, Column, DropPreview, MoveDirection, Placement, Refusal, SpecWorkspace, alignment_targets, build_columns, card_lights, column_neighbor,
    placement_at, preview_drop, with_child_slot,
};
use serde_json::Value;

use super::golden;

fn flat_columns(columns: &[Column]) -> String {
    let column = |column: &Column| {
        let groups = column.groups.iter().map(|group| {
            let or_dash = |text: &Option<String>| text.clone().unwrap_or_else(|| "-".to_owned());
            [
                group.key.clone(),
                group.chapter_key.clone(),
                or_dash(&group.parent_ref),
                or_dash(&group.label),
                or_dash(&group.preamble),
                group.sections.join(","),
                or_dash(&group.slot),
            ]
            .join("|")
        });
        std::iter::once(column.depth.to_string()).chain(groups).collect::<Vec<_>>().join("\n")
    };
    columns.iter().map(column).collect::<Vec<_>>().join("\n\n")
}

fn flat_lights(spec: &SpecWorkspace, reference: &str) -> String {
    let lights = card_lights(spec, Some(reference));
    let letter = |light: Option<&CardLight>| match light {
        Some(CardLight::Selected) => 'S',
        Some(CardLight::Within) => 'W',
        Some(CardLight::Lineage) => 'L',
        Some(CardLight::Near) => 'N',
        Some(CardLight::Far) => 'F',
        None => '.',
    };
    spec.sections().map(|section| letter(lights.get(&section.reference))).collect()
}

fn flat_targets(spec: &SpecWorkspace, reference: &str) -> String {
    let targets = alignment_targets(spec, Some(reference));
    targets.iter().map(|(depth, refs)| format!("{depth}:{}", refs.join(","))).collect::<Vec<_>>().join(" ")
}

fn flat_drops(spec: &SpecWorkspace, places: &HashMap<&str, usize>, reference: &str, placement: Placement) -> String {
    let drop = |target: &str| match preview_drop(spec, reference, target, placement) {
        DropPreview::Refused(Refusal::SamePlace) => "P".to_owned(),
        DropPreview::Refused(Refusal::IntoItself) => "I".to_owned(),
        DropPreview::Refused(Refusal::TooDeep) => "D".to_owned(),
        DropPreview::OtherChapter => "C".to_owned(),
        DropPreview::Allowed { from_level, to_level, parent_ref } => {
            let parent = parent_ref.map_or_else(|| "-".to_owned(), |parent| places[parent.as_str()].to_string());
            format!("{from_level}{to_level}{parent}")
        }
        other => format!("{other:?}"),
    };
    spec.sections().map(|target| drop(&target.reference)).collect::<Vec<_>>().join(" ")
}

fn assert_columns(spec: &SpecWorkspace, expected: &Value, what: &str) -> usize {
    let columns = build_columns(spec);
    golden::assert_text(&flat_columns(&columns), &expected["columns"], &format!("{what}: columns"));
    for (at, (from, direction)) in [(None, Up), (Some("gone#gone"), Down)].into_iter().enumerate() {
        assert_eq!(golden::reference(column_neighbor(spec, from, direction).as_deref()), expected["first"][at], "{what}: first");
    }
    let places: HashMap<&str, usize> = spec.sections().enumerate().map(|(index, section)| (section.reference.as_str(), index)).collect();
    let rows = golden::rows(expected, "rows");
    assert_eq!(rows.len(), spec.sections().count(), "{what}");
    for (row, section) in rows.iter().zip(spec.sections()) {
        let reference = section.reference.as_str();
        let what = format!("{what}: {reference}");
        assert_eq!(reference, golden::text(&row[0]), "{what}");
        golden::assert_text(&flat_columns(&with_child_slot(columns.clone(), spec, Some(reference))), &row[1], &format!("{what}: slot"));
        golden::assert_text(&flat_lights(spec, reference), &row[2], &format!("{what}: lights"));
        golden::assert_text(&flat_targets(spec, reference), &row[3], &format!("{what}: targets"));
        assert_eq!(golden::reference(column_neighbor(spec, Some(reference), Up).as_deref()), row[4], "{what}: up");
        assert_eq!(golden::reference(column_neighbor(spec, Some(reference), Down).as_deref()), row[5], "{what}: down");
        for (at, placement) in [Placement::Before, Placement::After, Placement::Child].into_iter().enumerate() {
            golden::assert_text(&flat_drops(spec, &places, reference, placement), &row[6 + at], &format!("{what}: {placement:?}"));
        }
    }
    rows.len()
}

#[test]
fn the_columns_of_the_specification_are_the_ones_of_the_old_program() {
    let golden = golden::read("context-columns.json");
    let count = assert_columns(&golden::spec_workspace(), &golden["chapters"][0], "spec");
    assert!(count > 100);
}

#[test]
fn the_columns_of_random_specifications_are_the_ones_of_the_old_program() {
    let golden = golden::read("context-columns.json");
    let mut count = 0;
    for (index, row) in golden::rows(&golden, "workspaces").iter().enumerate() {
        count += assert_columns(&golden::workspace(&golden::files_of(row)), row, &format!("workspace {index}"));
    }
    assert!(count > 1000);
}

fn random_specifications() -> impl Iterator<Item = SpecWorkspace> {
    let golden = golden::read("context-columns.json");
    let built: Vec<SpecWorkspace> = golden::rows(&golden, "workspaces").iter().map(|row| golden::workspace(&golden::files_of(row))).collect();
    built.into_iter()
}

#[test]
fn every_section_is_in_one_group_at_the_column_of_its_depth_beside_its_siblings() {
    for spec in random_specifications() {
        let columns = build_columns(&spec);
        let grouped: Vec<&String> = columns.iter().flat_map(|column| &column.groups).flat_map(|group| &group.sections).collect();
        assert_eq!(grouped.len(), spec.sections().count());
        assert_eq!(grouped.iter().collect::<HashSet<_>>().len(), grouped.len());
        for (depth, column) in columns.iter().enumerate() {
            assert_eq!(column.depth, depth);
            let keys: HashSet<&String> = column.groups.iter().map(|group| &group.key).collect();
            assert_eq!(keys.len(), column.groups.len());
            for group in &column.groups {
                for section in group.sections.iter().map(|reference| spec.section(reference).unwrap()) {
                    assert_eq!(section.depth, depth);
                    let parent = section.parent_id.as_ref().map(|id| format!("{}#{id}", section.chapter_key));
                    assert_eq!(group.parent_ref, parent);
                }
            }
        }
    }
}

#[test]
fn a_child_slot_is_added_once_and_disturbs_nothing_else() {
    for spec in random_specifications() {
        let columns = build_columns(&spec);
        for section in spec.sections() {
            let slotted = with_child_slot(columns.clone(), &spec, Some(&section.reference));
            if section.level >= 6 {
                assert_eq!(slotted, columns);
                continue;
            }
            assert_eq!(with_child_slot(slotted.clone(), &spec, Some(&section.reference)), slotted);
            let mut without = slotted.clone();
            let mut found = 0;
            for column in &mut without {
                let depth = column.depth;
                column.groups.retain_mut(|group| {
                    let Some(slot) = group.slot.take() else {
                        return true;
                    };
                    found += 1;
                    assert_eq!(depth, section.depth + 1);
                    assert_eq!(slot, section.reference);
                    assert_eq!(group.parent_ref.as_ref(), Some(&section.reference));
                    !group.sections.is_empty()
                });
            }
            without.retain(|column| !column.groups.is_empty());
            assert_eq!(found, 1);
            assert_eq!(without, columns);
        }
        assert_eq!(with_child_slot(columns.clone(), &spec, None), columns);
        assert_eq!(with_child_slot(columns.clone(), &spec, Some("gone#gone")), columns);
    }
}

#[test]
fn nothing_is_lit_or_aligned_without_a_selection() {
    let spec = golden::spec_workspace();
    for nothing in [None, Some(""), Some("gone#gone")] {
        assert!(card_lights(&spec, nothing).is_empty());
        assert!(alignment_targets(&spec, nothing).is_empty());
    }
}

#[test]
fn an_empty_specification_has_no_neighbour() {
    let spec = golden::workspace(&[]);
    assert_eq!(build_columns(&spec), []);
    assert_eq!(column_neighbor(&spec, None, MoveDirection::Down), None);
}

const ONE: &str = "# One\n\nFirst.\n\n## Two\n\nSecond.\n\n# Three\n\nThird.\n";
const OTHER: &str = "# Other\n\nElsewhere.\n";
const DEEP: &str = "# Top\n\n###### Six\n\n## Inner\n\n### Sub\n\nText.\n";

fn drop_text(reference: &str, target: &str, placement: Placement) -> (DropPreview, String) {
    let spec = golden::workspace(&[("01-one.md", ONE), ("02-other.md", OTHER), ("03-deep.md", DEEP)]);
    let preview = preview_drop(&spec, reference, target, placement);
    let title = spec.section(target).map(|target| target.title.clone()).unwrap_or_default();
    let text = preview.text(placement, &title);
    (preview, text)
}

fn allowed(from_level: u8, to_level: u8, parent: Option<&str>) -> DropPreview {
    DropPreview::Allowed { from_level, to_level, parent_ref: parent.map(str::to_owned) }
}

#[test]
fn a_drop_plans_the_level_and_the_parent_for_each_placement() {
    let one = Some("01-one#one");
    assert_eq!(drop_text("01-one#three", "01-one#one", Placement::Before), (allowed(1, 1, None), "In front of “One”".to_owned()));
    assert_eq!(drop_text("01-one#three", "01-one#one", Placement::Child), (allowed(1, 2, one), "Into “One”".to_owned()));
    assert_eq!(drop_text("01-one#two", "01-one#three", Placement::After), (allowed(2, 1, None), "After “Three”".to_owned()));
    assert_eq!(drop_text("01-one#two", "01-one#three", Placement::Before), (allowed(2, 1, None), "In front of “Three”".to_owned()));
    assert_eq!(drop_text("01-one#three", "01-one#two", Placement::After).0, allowed(1, 2, one));
}

#[test]
fn a_refused_drop_says_why() {
    let refused = |refusal: Refusal| (DropPreview::Refused(refusal), refusal.text().to_owned());
    assert_eq!(
        drop_text("01-one#three", "02-other#other", Placement::After),
        (DropPreview::OtherChapter, "Sections move within their own chapter.".to_owned())
    );
    assert_eq!(drop_text("01-one#one", "01-one#two", Placement::Child), refused(Refusal::IntoItself));
    assert_eq!(drop_text("01-one#one", "01-one#one", Placement::Before), refused(Refusal::SamePlace));
    assert_eq!(drop_text("03-deep#inner", "03-deep#six", Placement::Child), refused(Refusal::TooDeep));
    let gone = (DropPreview::Gone, "That section is no longer in the specification.".to_owned());
    assert_eq!(drop_text("gone#gone", "01-one#one", Placement::After), gone);
    assert_eq!(drop_text("01-one#one", "gone#gone", Placement::After), gone);
}

#[test]
fn the_pointer_places_a_drop_where_the_old_program_did() {
    let golden = golden::read("context-columns.json");
    let rows = golden::rows(&golden, "placements");
    assert_eq!(rows.len(), 40);
    for row in rows {
        let [width, height] = [0, 1].map(|at| row[at].as_f64().unwrap() as f32);
        let letter = |x: f32, y: f32| match placement_at(x, y, width, height) {
            Placement::Before => 'B',
            Placement::After => 'A',
            Placement::Child => 'C',
        };
        let down = [-1.0, 0.0, height / 2.0 - 0.125, height / 2.0, height / 2.0 + 0.125, height, height + 1.0];
        let across = |y: f32| (0..360_u16).map(|step| letter(width + 2.0 - f32::from(step) / 4.0, y)).collect::<String>();
        assert_eq!(down.map(across).join(" "), golden::text(&row[2]), "{width} by {height}");
    }
}

#[test]
fn the_right_edge_of_a_card_takes_a_child_and_its_halves_take_a_neighbour() {
    let wide = |x: f32, y: f32| placement_at(x, y, 400.0, 80.0);
    assert_eq!([wide(328.0, 0.0), wide(400.0, 79.0)], [Placement::Child; 2]);
    assert_eq!([wide(327.5, 39.5), wide(327.5, 40.0)], [Placement::Before, Placement::After]);
    assert_eq!([placement_at(71.5, 0.0, 100.0, 80.0), placement_at(72.0, 0.0, 100.0, 80.0)], [Placement::Before, Placement::Child]);
}
