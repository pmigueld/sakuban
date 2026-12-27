use sakuban_ui::kit::{Linked, with_links};
use serde::Deserialize;

#[derive(Deserialize)]
struct Case {
    source: String,
    written: String,
    targets: Vec<(Option<String>, Option<String>, bool)>,
}

#[test]
fn links_are_found_where_the_old_interface_found_them() {
    let cases: Vec<Case> = serde_json::from_str(include_str!("links.json")).unwrap();
    assert!(cases.len() > 500);
    for Case { source, written, targets } in cases {
        let mut asked = Vec::new();
        let (text, found) = with_links(&source, |target| {
            asked.push((target.chapter.clone(), target.section_id.clone(), target.label.is_none()));
            Linked::Broken(String::new())
        });
        assert_eq!((text, &asked), (written, &targets), "{source:?}");
        assert_eq!(found.len(), targets.len());
    }
}

#[test]
fn a_link_without_words_of_its_own_shows_the_title_of_what_it_points_at() {
    let to = |title: &str| Linked::To { reference: Some("a#b".into()), title: Some(title.into()), help: "a#b".into() };
    let (text, _) = with_links("[[#b]] and [[#b|this]]", |_| to("Runs [and] so on"));
    assert_eq!(text, "[Runs \\[and\\] so on](sakuban-link:0) and [this](sakuban-link:1)");
}
