use sakuban_core::{Section, SpecWorkspace, build_columns, with_child_slot};
use sakuban_ui::columns::rows::{Lane, Row, RowKind, card_of, estimate, rows};
use sakuban_ui::columns::card_key;

use super::canvas::chapters;
use crate::support::{Chance, file};

fn spec(files: &[(&str, &str)]) -> SpecWorkspace {
    let files: Vec<_> = files.iter().map(|(path, content)| file(path, content)).collect();
    SpecWorkspace::build(&files, None)
}

fn told(rows: &[Row]) -> Vec<(String, f32)> {
    let name = |row: &Row| match &row.kind {
        RowKind::Label { path } => format!("label {path}"),
        RowKind::Preamble { chapter_key, last } => format!("opening {chapter_key}{}", if *last { " last" } else { "" }),
        RowKind::AddFirst { chapter_key } => format!("add {chapter_key}"),
        RowKind::Card { reference, first, last } => format!("card {reference}{}{}", if *first { " first" } else { "" }, if *last { " last" } else { "" }),
        RowKind::Slot { parent } => format!("slot {parent}"),
    };
    rows.iter().map(|row| (name(row), row.gap)).collect()
}

fn told_as(rows: &[(&str, f32)]) -> Vec<(String, f32)> {
    rows.iter().map(|(name, gap)| ((*name).to_owned(), *gap)).collect()
}

#[test]
fn a_column_is_its_chapters_labels_opening_texts_cards_and_places_to_add() {
    let spec = spec(&[chapters()[0], chapters()[1], ("03-empty.md", "Only an opening.\n"), ("04-bare.md", "")]);
    let columns = build_columns(&spec);
    let first = told(&rows(&columns[0], false));
    assert_eq!(
        first,
        told_as(&[
            ("label 01-one.md", 0.0),
            ("opening 01-one", 0.0),
            ("card 01-one#one last", 1.0),
            ("label 02-two.md", 8.0),
            ("card 02-two#two first last", 0.0),
            ("label 03-empty.md", 8.0),
            ("opening 03-empty last", 0.0),
            ("add 03-empty", 2.0),
            ("label 04-bare.md", 8.0),
            ("add 04-bare", 2.0),
        ])
    );
    let reading = told(&rows(&columns[0], true));
    assert!(reading.iter().all(|(name, _)| !name.starts_with("add")));
    let with_slot = with_child_slot(columns, &spec, Some("01-one#one"));
    assert_eq!(
        told(&rows(&with_slot[1], false)),
        told_as(&[
            ("card 01-one#alpha first", 0.0),
            ("card 01-one#beta", 1.0),
            ("card 01-one#gamma last", 1.0),
            ("slot 01-one#one", 6.0),
            ("card 02-two#other first last", 8.0),
        ])
    );
}

#[test]
fn every_section_has_one_row_and_every_row_its_own_key() {
    Chance::each(60, |chance| {
        let text = |chance: &mut Chance| {
            let headings = chance.many(0, 9, |chance| format!("{} {}\n\n{}\n", "#".repeat(chance.between(1, 6)), chance.words(1, 3), chance.words(0, 30)));
            headings.concat()
        };
        let names = ["01-a.md", "part/02-b.md", "part%2F02-b.md"];
        let files: Vec<(&str, String)> = names.iter().map(|name| (*name, text(chance))).collect();
        let files: Vec<(&str, &str)> = files.iter().map(|(name, text)| (*name, text.as_str())).collect();
        let spec = spec(&files);
        let lanes: Vec<Lane> = build_columns(&spec).iter().map(|column| Lane::new(column, &spec, false)).collect();
        let mut keys: Vec<&str> = lanes.iter().flat_map(|lane| &lane.rows).map(|row| row.key.as_str()).collect();
        assert!(keys.iter().all(|key| !key.contains('/')));
        let count = keys.len();
        for lane in &lanes {
            let mut here: Vec<&str> = lane.rows.iter().map(|row| row.key.as_str()).collect();
            here.sort_unstable();
            here.dedup();
            assert_eq!(here.len(), lane.rows.len());
        }
        keys.retain(|key| key.starts_with("row:"));
        assert!(keys.len() <= count);
        for section in spec.sections() {
            let at = lanes[section.depth].card(&section.reference).expect("its row");
            assert!(matches!(&lanes[section.depth].rows[at].kind, RowKind::Card { reference, .. } if *reference == section.reference));
            assert_eq!(card_of(&card_key(&section.reference)).as_deref(), Some(section.reference.as_str()));
        }
        assert_eq!(keys.len(), spec.sections().count());
    });
}

#[test]
fn a_longer_text_is_never_expected_to_be_lower() {
    let long: String = (0..12).map(|at| format!("## S{at}\n\n{}\n\n", "word ".repeat(at * 40))).collect();
    let spec = spec(&[("01-one.md", &long)]);
    let rows = rows(&build_columns(&spec)[0], false);
    let heights: Vec<f32> = rows.iter().filter(|row| matches!(row.kind, RowKind::Card { .. })).map(|row| estimate(row, &spec) - row.gap).collect();
    let bodies: Vec<&Section> = spec.sections().collect();
    assert_eq!(heights.len(), bodies.len());
    assert!(heights.windows(2).all(|pair| pair[0] <= pair[1]), "{heights:?}");
    assert!(heights[11] > heights[0] * 3.0);
}
