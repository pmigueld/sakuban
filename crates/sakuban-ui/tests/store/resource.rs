use rune::machine::Attempt;
use sakuban_ui::store::resource::{Read, ResourceEvent};
use sakuban_ui::store::{Resource, Shown};

use crate::support::Chance;

fn follow(key: &str, revision: &str) -> ResourceEvent<u32> {
    ResourceEvent::Follow { key: key.into(), revision: revision.into() }
}

fn asked(resource: &mut Resource<u32>, event: ResourceEvent<u32>) -> Option<Attempt> {
    resource.on(event).into_iter().map(|Read(attempt)| attempt).next()
}

#[test]
fn a_refresh_keeps_what_is_on_screen_and_a_new_key_starts_from_nothing() {
    let mut resource = Resource::default();
    assert_eq!(asked(&mut resource, ResourceEvent::Refresh), None);
    let first = asked(&mut resource, follow("a", "1")).unwrap();
    assert_eq!(resource.shown("a"), Shown::Loading);
    resource.on(ResourceEvent::Answered { attempt: first, result: Ok(7) });
    assert_eq!((resource.shown("a"), resource.shown("b")), (Shown::Ready(&7), Shown::Loading));
    assert_eq!(asked(&mut resource, follow("a", "1")), None);

    let second = asked(&mut resource, follow("a", "2")).unwrap();
    assert_eq!(resource.shown("a"), Shown::Refreshing(&7));
    resource.on(ResourceEvent::Answered { attempt: second, result: Err(String::new()) });
    assert_eq!(resource.shown("a"), Shown::Failed { data: Some(&7), error: "The request failed" });

    asked(&mut resource, follow("b", "2")).unwrap();
    assert_eq!(resource.shown("b"), Shown::Loading);
}

#[test]
fn only_the_newest_read_is_let_through_whatever_order_the_answers_come_in() {
    Chance::each(300, |chance| {
        let mut resource = Resource::default();
        let (mut reads, mut newest, mut shown) = (Vec::new(), None, None);
        for step in 0..chance.between(2, 14) as u32 {
            if reads.is_empty() || chance.yes() {
                let event = if newest.is_none() || chance.yes() { follow(&step.to_string(), "") } else { ResourceEvent::Refresh };
                if matches!(event, ResourceEvent::Follow { .. }) {
                    shown = None;
                }
                newest = asked(&mut resource, event);
                reads.push((newest.unwrap(), step));
            } else {
                let (attempt, value) = reads.remove(chance.below(reads.len()));
                let fails = chance.yes();
                resource.on(ResourceEvent::Answered { attempt, result: if fails { Err("no".into()) } else { Ok(value) } });
                if Some(attempt) == newest && !fails {
                    shown = Some(value);
                }
            }
            let key = resource.key().to_owned();
            let data = match resource.shown(&key) {
                Shown::Ready(data) | Shown::Refreshing(data) => Some(*data),
                Shown::Failed { data, error } => {
                    assert_eq!(error, "no");
                    data.copied()
                }
                Shown::Loading => None,
            };
            assert_eq!(data, shown);
        }
    });
}
