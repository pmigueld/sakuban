use sakuban_core::{DropPreview, Placement};
use sakuban_ui::columns::align::{Align, AlignEffect, AlignEvent, Goal, Motion, PASS_LIMIT, Sight, Span};
use sakuban_ui::columns::gesture::{Aim, Gesture, GestureEffect, GestureEvent, Grip, Press};

use crate::support::Walk;

fn canvas() -> Press {
    Press { grip: Grip::Canvas { left: 100.0, column: Some((1, 50.0)) }, at: [10.0, 10.0] }
}

fn head(reference: &str) -> Press {
    Press { grip: Grip::Head { reference: reference.into() }, at: [10.0, 10.0] }
}

fn aim(allowed: bool) -> Aim {
    let preview = if allowed { DropPreview::Allowed { from_level: 2, to_level: 3, parent_ref: Some("a#p".into()) } } else { DropPreview::OtherChapter };
    Aim { over: "a#over".into(), placement: Placement::Child, preview }
}

fn gestures() -> Walk<Gesture, GestureEvent, GestureEffect> {
    let mut events = vec![GestureEvent::Press(canvas()), GestureEvent::Press(head("a#one")), GestureEvent::Press(head("a#two"))];
    for at in [[10.0, 10.0], [12.9, 10.0], [13.0, 10.0], [10.0, 13.9], [10.0, 14.0], [60.0, 90.0]] {
        events.extend([None, Some(aim(true)), Some(aim(false))].map(|aim| GestureEvent::Move { at, aim }));
    }
    events.extend([None, Some(aim(true)), Some(aim(false))].map(|aim| GestureEvent::Release { aim }));
    events.extend([GestureEvent::Cancel, GestureEvent::Settled]);
    Walk::from(Gesture::Idle, move |_| events.clone(), |gesture, event| gesture.on(event).into_iter().collect(), |gesture| format!("{gesture:?}"))
}

fn grip(gesture: &Gesture) -> Option<Grip> {
    match gesture {
        Gesture::Pressed(press) | Gesture::Panning(press) => Some(press.grip.clone()),
        Gesture::Dragging { reference, .. } => Some(Grip::Head { reference: reference.clone() }),
        Gesture::Idle | Gesture::Settling => None,
    }
}

#[test]
fn a_press_becomes_a_pan_after_three_points_and_a_drag_after_four_and_neither_before() {
    let walk = gestures();
    let mut seen = [0; 4];
    walk.each(|from, event, _, to| {
        let (Gesture::Pressed(press), GestureEvent::Move { at, .. }) = (from, event) else { return };
        let far = (at[0] - press.at[0]).hypot(at[1] - press.at[1]);
        match press.grip {
            Grip::Canvas { .. } => {
                assert_eq!(matches!(to, Gesture::Panning(_)), far >= 3.0);
                seen[usize::from(far >= 3.0)] += 1;
            }
            Grip::Head { .. } => {
                assert_eq!(to.dragged().is_some(), far >= 4.0);
                seen[2 + usize::from(far >= 4.0)] += 1;
            }
        }
    });
    assert!(seen.iter().all(|count| *count > 0), "{seen:?}");
}

#[test]
fn a_gesture_keeps_what_it_took_hold_of_until_it_ends_and_leaves_nothing_behind() {
    let walk = gestures();
    assert!(walk.always_reaches(|gesture| *gesture == Gesture::Idle));
    walk.each(|from, event, effects, to| {
        if let (Some(before), Some(after)) = (grip(from), grip(to)) {
            assert_eq!(before, after, "{from:?} on {event:?}");
        }
        if matches!(event, GestureEvent::Press(_)) && grip(from).is_some() {
            assert_eq!(from, to, "a second press during a gesture");
            assert!(effects.is_empty());
        }
        if matches!(event, GestureEvent::Release { .. } | GestureEvent::Cancel) {
            assert!(grip(to).is_none());
            assert_eq!(*to == Gesture::Settling, from.held() || *from == Gesture::Settling, "a click is swallowed only after a pan or a drag: {from:?}");
        }
    });
}

#[test]
fn only_a_release_over_a_place_that_takes_the_card_drops_it_and_drops_it_once() {
    let mut drops = 0;
    gestures().each(|from, event, effects, _| {
        let expected = match (from, event) {
            (Gesture::Dragging { reference, .. }, GestureEvent::Release { aim: Some(aim) }) if aim.allowed() => {
                vec![GestureEffect::Drop { reference: reference.clone(), over: aim.over.clone(), placement: aim.placement }]
            }
            _ => Vec::new(),
        };
        let dropped: Vec<GestureEffect> = effects.iter().filter(|effect| matches!(effect, GestureEffect::Drop { .. })).cloned().collect();
        assert_eq!(dropped, expected, "{from:?} on {event:?}");
        drops += dropped.len();
    });
    assert!(drops > 0);
}

#[test]
fn a_pan_moves_the_canvas_and_its_column_by_what_the_pointer_travelled_and_a_drag_moves_neither() {
    gestures().each(|_, event, effects, to| {
        let (Gesture::Panning(press), GestureEvent::Move { at, .. }) = (to, event) else {
            assert!(!effects.iter().any(|effect| matches!(effect, GestureEffect::ScrollCanvas(_) | GestureEffect::ScrollColumn(..))));
            return;
        };
        let [dx, dy] = [at[0] - press.at[0], at[1] - press.at[1]];
        assert_eq!(effects, [GestureEffect::ScrollCanvas(100.0 - dx), GestureEffect::ScrollColumn(1, 50.0 - dy)]);
    });
}

#[test]
fn a_drag_remembers_where_the_pointer_is_and_what_it_is_over() {
    gestures().each(|from, event, effects, to| {
        let Gesture::Dragging { at, aim, .. } = to else { return };
        match event {
            GestureEvent::Move { at: now, aim: under } => {
                assert_eq!((at, aim), (now, under));
                assert_eq!(effects, [GestureEffect::Follow(*now)]);
            }
            _ => assert_eq!(from, to),
        }
    });
}

const HEIGHT: f32 = 400.0;

fn sight(offset: f32, max: f32, first: Option<[f32; 2]>, last: Option<[f32; 2]>, expected: f32) -> Sight {
    let span = |span: [f32; 2]| Span { top: span[0], bottom: span[1] };
    Sight { offset, max, height: HEIGHT, first: first.map(span), last: last.map(span), expected }
}

fn asks() -> [AlignEvent; 3] {
    let centre = |first: &str, last: &str| Goal::Centre { first: first.into(), last: last.into() };
    [
        AlignEvent::Ask { goal: centre("a", "b"), expected: 200.0, motion: Motion::Jump },
        AlignEvent::Ask { goal: centre("c", "c"), expected: 900.0, motion: Motion::Glide },
        AlignEvent::Ask { goal: Goal::Top { row: "d".into() }, expected: 80.0, motion: Motion::Jump },
    ]
}

fn sights() -> [Sight; 5] {
    [
        sight(0.0, 5000.0, None, None, 200.0),
        sight(0.0, 5000.0, Some([1000.0, 1100.0]), None, 200.0),
        sight(0.0, 5000.0, Some([1000.0, 1100.0]), Some([1200.0, 1300.0]), 200.0),
        sight(950.0, 5000.0, Some([1000.0, 1100.0]), Some([1200.0, 1300.0]), 200.0),
        sight(800.0, 800.0, Some([1000.0, 1100.0]), Some([1200.0, 1300.0]), 200.0),
    ]
}

fn alignments() -> Walk<Align, AlignEvent, AlignEffect> {
    let events: Vec<AlignEvent> = asks().into_iter().chain(sights().map(AlignEvent::Seen)).chain([AlignEvent::Interrupt]).collect();
    Walk::from(Align::Idle, move |_| events.clone(), |align, event| align.on(event).into_iter().collect(), |align| format!("{align:?}"))
}

#[test]
fn an_alignment_ends_by_itself_and_a_hand_on_the_column_ends_it_at_once() {
    let walk = alignments();
    assert!(walk.always_reaches(Align::rests));
    let mut furthest = 0;
    walk.each(|from, event, effects, to| {
        if *event == AlignEvent::Interrupt {
            assert!(to.rests() && effects.is_empty());
        }
        if from.rests() && !matches!(event, AlignEvent::Ask { .. }) {
            assert!(to.rests() && effects.is_empty(), "nothing moves a column that nobody asked to move");
        }
        if let Align::Settling { passes, .. } = to {
            furthest = furthest.max(*passes);
        }
        if let (Align::Settling { passes, .. }, AlignEvent::Seen(_)) = (from, event) {
            match to {
                Align::Settling { passes: after, .. } => assert_eq!((*after, effects.len()), (passes + 1, 1)),
                _ => assert!(effects.is_empty()),
            }
        }
    });
    assert_eq!(furthest, PASS_LIMIT);
}

#[test]
fn a_newer_wish_takes_the_place_of_the_one_before_it() {
    alignments().each(|_, event, effects, to| {
        let AlignEvent::Ask { goal, expected, motion } = event else { return };
        assert_eq!(*to, Align::Asked { goal: goal.clone(), expected: *expected, motion: *motion });
        assert!(effects.is_empty());
    });
}

#[test]
fn a_block_that_fits_goes_to_the_middle_and_one_that_does_not_shows_its_top() {
    let [centre, _, top] = asks();
    let ask = |event: &AlignEvent, sight: Sight| {
        let mut align = Align::default();
        let _ = align.on(event.clone());
        align.on(AlignEvent::Seen(sight)).into_iter().collect::<Vec<_>>()
    };
    let jump = |top: f32| vec![AlignEffect::Scroll { top, motion: Motion::Jump }];
    let [away, first, both, there, clamped] = sights();
    assert_eq!(ask(&centre, both), jump(950.0));
    assert_eq!(ask(&centre, there), []);
    assert_eq!(ask(&centre, clamped), []);
    assert_eq!(ask(&centre, away), [AlignEffect::Land { row: "a".into(), at: 100.0 }]);
    assert_eq!(ask(&centre, first), [AlignEffect::Land { row: "a".into(), at: 100.0 }]);
    assert_eq!(ask(&centre, sight(0.0, 5000.0, Some([1000.0, 1100.0]), Some([1300.0, 1376.0]), 200.0)), jump(988.0));
    assert_eq!(ask(&centre, sight(0.0, 5000.0, Some([1000.0, 1100.0]), Some([1300.0, 1376.1]), 200.0)), jump(988.0));
    assert_eq!(ask(&centre, sight(0.0, 5000.0, Some([1000.0, 1200.0]), Some([1300.0, 1500.0]), 200.0)), jump(988.0));
    assert_eq!(ask(&top, both), jump(988.0));
    assert_eq!(ask(&top, away), [AlignEffect::Land { row: "d".into(), at: 12.0 }]);
}

#[test]
fn a_column_that_is_already_shown_glides_and_never_jumps_on_the_way() {
    let mut align = Align::default();
    let [_, glide, _] = asks();
    let _ = align.on(glide);
    let moved: Vec<AlignEffect> = align.on(AlignEvent::Seen(sight(0.0, 5000.0, Some([600.0, 700.0]), Some([600.0, 700.0]), 100.0))).into_iter().collect();
    assert_eq!(moved, [AlignEffect::Scroll { top: 450.0, motion: Motion::Glide }]);
    assert!(align.rests());
}
