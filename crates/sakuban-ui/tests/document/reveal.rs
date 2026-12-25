use std::collections::HashSet;

use sakuban_ui::document::{Need, Place, READING_LINE, Reveal, RevealEffect, RevealEvent};

const VIEW: f32 = 800.0;

fn events() -> Vec<RevealEvent> {
    let place = |top, height| RevealEvent::Measured(Some(Place { top, height, view: VIEW }));
    let ask = |key: &str, need| RevealEvent::Ask { key: key.into(), need };
    vec![
        ask("near", Need::AtReadingLine),
        ask("far", Need::InSight),
        RevealEvent::Drawn,
        RevealEvent::Measured(None),
        place(100.0, 50.0),
        place(-10.0, 50.0),
        place(700.0, 50.0),
        place(9000.0, 50.0),
    ]
}

fn reached() -> Vec<(Reveal, RevealEvent, Reveal, Option<RevealEffect>)> {
    let (mut edges, mut seen, mut left) = (Vec::new(), HashSet::new(), vec![Reveal::default()]);
    while let Some(from) = left.pop() {
        if !seen.insert(format!("{from:?}")) {
            continue;
        }
        for event in events() {
            let mut to = from.clone();
            let effect = to.on(event.clone());
            left.push(to.clone());
            edges.push((from.clone(), event, to, effect));
        }
    }
    edges
}

#[test]
fn it_reaches_every_phase_and_always_comes_to_rest() {
    let edges = reached();
    let phases: HashSet<_> = edges.iter().map(|(from, ..)| std::mem::discriminant(from)).collect();
    assert_eq!(phases.len(), 3);
    for (from, event, to, _) in &edges {
        if matches!((from, event), (Reveal::Measuring { .. }, RevealEvent::Measured(_))) {
            assert_eq!(*to, Reveal::Resting);
        }
    }
}

#[test]
fn it_scrolls_only_to_what_was_asked_for_last_and_never_at_rest() {
    for (from, event, to, effect) in reached() {
        match (&from, &event) {
            (_, RevealEvent::Ask { key, need }) => {
                assert_eq!((to, effect), (Reveal::Asked { key: key.clone(), need: *need }, None));
            }
            (Reveal::Asked { key, .. }, RevealEvent::Drawn) => assert_eq!(effect, Some(RevealEffect::Measure { key: key.clone() })),
            (Reveal::Measuring { key, .. }, RevealEvent::Measured(_)) => match effect {
                Some(RevealEffect::Jump { key: jumped }) => assert_eq!(jumped, *key),
                Some(RevealEffect::Measure { .. }) => panic!("it measures once"),
                Some(RevealEffect::Glide { .. }) | None => {}
            },
            _ => assert_eq!((effect, to), (None, from)),
        }
    }
}

fn answer(need: Need, place: Option<Place>) -> Option<RevealEffect> {
    let mut reveal = Reveal::Measuring { key: "row".into(), need };
    reveal.on(RevealEvent::Measured(place))
}

#[test]
fn a_section_in_the_upper_part_of_the_view_stays_where_it_is() {
    let at = |top| Some(Place { top, height: 40.0, view: VIEW });
    for top in [0.0, READING_LINE, VIEW * 0.6 - 1.0] {
        assert_eq!(answer(Need::AtReadingLine, at(top)), None, "{top}");
    }
    for top in [-1.0, VIEW * 0.6, VIEW * 1.4] {
        assert_eq!(answer(Need::AtReadingLine, at(top)), Some(RevealEffect::Glide { by: top - READING_LINE }), "{top}");
    }
    for top in [-VIEW * 1.5, VIEW * 1.5, 9000.0] {
        assert_eq!(answer(Need::AtReadingLine, at(top)), Some(RevealEffect::Jump { key: "row".into() }), "{top}");
    }
    assert_eq!(answer(Need::AtReadingLine, None), Some(RevealEffect::Jump { key: "row".into() }));
}

#[test]
fn a_row_that_only_has_to_be_seen_moves_nothing_while_any_of_it_shows() {
    let at = |top| Some(Place { top, height: 2000.0, view: VIEW });
    assert_eq!(answer(Need::InSight, at(-1900.0)), None);
    assert_eq!(answer(Need::InSight, at(VIEW - 1.0)), None);
    assert!(answer(Need::InSight, at(-2100.0)).is_some());
    assert!(answer(Need::InSight, at(VIEW)).is_some());
}
