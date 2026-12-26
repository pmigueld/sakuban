use sakuban_core::parse_chapter;
use sakuban_ui::store::legacy::*;
use serde_json::{Value, json};

use crate::support::Fake;

fn document(cards: Value) -> LegacyDocument {
    parse_legacy(Some(&json!({ "title": "Shelf", "cards": cards }).to_string())).expect("a document with cards")
}

fn outline(document: &LegacyDocument) -> Vec<(String, u8)> {
    let chapter = parse_chapter("legacy.md", legacy_to_markdown(document).into(), None);
    chapter.sections.iter().map(|section| (section.id.clone(), section.level)).collect()
}

fn plan() -> Value {
    json!({
        "title": "My plan",
        "mode": "agentic",
        "cards": {
            "b": { "id": "b", "title": "Second root", "body": "", "status": "draft", "parentId": null, "order": 1, "links": [] },
            "a": { "id": "a", "title": "First root", "body": "Intro.\nSee [[#a-child|Child]].", "status": "done", "role": "context", "parentId": null, "order": 0 },
            "a-child": { "id": "a-child", "title": "Child", "body": "Detail.", "status": "ready", "role": "task", "parentId": "a", "order": 0 },
            "lost": { "id": "lost", "title": "Orphan", "body": "Parent is gone.", "status": "blocked", "parentId": "missing", "order": 5 },
        },
    })
}

#[test]
fn writes_the_cards_as_one_chapter_that_keeps_ids_statuses_roles_and_links() {
    let markdown = legacy_to_markdown(&parse_legacy(Some(&plan().to_string())).unwrap());
    let expected = [
        "# My plan",
        "",
        "## First root <!-- card:id=\"a\" status=\"done\" role=\"context\" -->",
        "",
        "Intro.",
        "See [[#a-child|Child]].",
        "",
        "### Child <!-- card:id=\"a-child\" status=\"ready\" role=\"task\" -->",
        "",
        "Detail.",
        "",
        "## Second root <!-- card:id=\"b\" status=\"draft\" -->",
        "",
        "## Orphan <!-- card:id=\"lost\" status=\"blocked\" -->",
        "",
        "Parent is gone.",
        "",
    ];
    assert_eq!(markdown, expected.join("\n"));
    let chapter = parse_chapter("00-my-plan.md", markdown.into(), None);
    let parents: Vec<_> = chapter.sections.iter().map(|section| (section.id.as_str(), section.parent_id.as_deref())).collect();
    assert_eq!(parents, [("my-plan", None), ("a", Some("my-plan")), ("a-child", Some("a")), ("b", Some("my-plan")), ("lost", Some("my-plan"))]);
}

#[test]
fn a_cycle_of_parents_is_broken_at_its_first_card_with_the_rest_below_it() {
    let cycle = json!({
        "a": { "id": "a", "title": "A", "body": "A body.", "parentId": "b", "order": 0 },
        "b": { "id": "b", "title": "B", "body": "B body.", "parentId": "a", "order": 1 },
        "c": { "id": "c", "title": "C", "body": "C body.", "parentId": "a", "order": 2 },
    });
    let levels = |cards| outline(&document(cards)).into_iter().map(|(id, level)| format!("{id} {level}")).collect::<Vec<_>>();
    assert_eq!(levels(cycle), ["shelf 1", "a 2", "b 3", "c 3"]);
    assert_eq!(levels(json!({ "self": { "id": "self", "title": "Self", "body": "", "parentId": "self", "order": 0 } })), ["shelf 1", "self 2"]);
    let numbered = json!({
        "10": { "id": "10", "title": "Ten", "body": "", "parentId": "2", "order": 0 },
        "2": { "id": "2", "title": "Two", "body": "", "parentId": "10", "order": 1 },
        "child": { "id": "child", "title": "Child", "body": "", "parentId": "2", "order": 2 },
    });
    assert_eq!(levels(numbered), ["shelf 1", "10 2", "2 3", "child 4"]);
}

#[test]
fn cards_without_an_order_keep_the_order_they_were_written_in() {
    let raw = r#"{"title":"Shelf","cards":{"z":{"id":"z","title":"Z","body":""},"a":{"id":"a","title":"A","body":""},"m":{"id":"m","title":"M","body":""}}}"#;
    let ids: Vec<String> = outline(&parse_legacy(Some(raw)).unwrap()).into_iter().map(|(id, _)| id).collect();
    assert_eq!(ids, ["shelf", "z", "a", "m"]);
}

#[test]
fn only_an_object_of_cards_with_an_id_a_title_and_a_body_is_a_document() {
    for raw in ["", "not json", "[]", "{\"title\":\"x\",\"cards\":{}}", "{\"title\":\"x\",\"cards\":{\"a\":{\"id\":1}}}", "{\"title\":\"x\",\"cards\":7}"] {
        assert_eq!(parse_legacy(Some(raw)), None, "{raw}");
    }
    assert_eq!(parse_legacy(None), None);
    let untitled = parse_legacy(Some(r#"{"title":"  ","cards":{"one":{"id":"one","title":"","body":""},"bad":{"id":1}}}"#)).unwrap();
    assert_eq!((untitled.title.as_str(), untitled.cards.len()), ("Imported document", 1));
}

#[test]
fn a_document_is_offered_until_it_was_imported_or_dismissed() {
    let fake = Fake::browser(&[]).with_preference(LEGACY_KEY, &plan().to_string());
    assert_eq!(pending_legacy(&fake).map(|document| document.title), Some("My plan".into()));
    assert_eq!(pending_legacy(&fake.with_preference(LEGACY_HANDLED_KEY, "yes")), None);
    assert_eq!(pending_legacy(&Fake::browser(&[])), None);
}

#[test]
fn cards_are_read_from_a_list_too_and_in_the_order_a_browser_gives_them() {
    let ids = |cards: &str| -> Vec<String> {
        let document = parse_legacy(Some(&format!("{{\"cards\":{cards}}}"))).expect("a document with cards");
        document.cards.into_iter().map(|card| card.id).collect()
    };
    let card = |id: &str| format!(r#"{{"id":"{id}","title":"{id}","body":"text"}}"#);
    let list = |given: &[&str]| format!("[{}]", given.iter().map(|id| card(id)).collect::<Vec<_>>().join(","));
    let keyed = |given: &[(&str, &str)]| format!("{{{}}}", given.iter().map(|(key, id)| format!("\"{key}\":{}", card(id))).collect::<Vec<_>>().join(","));
    assert_eq!(ids(&list(&["1"])), ["1"]);
    assert_eq!(ids(&list(&["b", "10", "a", "2"])), ["2", "10", "b", "a"]);
    assert_eq!(ids(&keyed(&[("b", "b"), ("10", "10"), ("a", "a"), ("2", "2")])), ["2", "10", "b", "a"]);
    assert_eq!(ids(&keyed(&[("z", "z"), ("5", "five"), ("1", "one")])), ["one", "five", "z"]);
    assert_eq!(ids(&list(&["01", "4294967295", "4294967294", "-1", "0"])), ["0", "4294967294", "01", "4294967295", "-1"]);
}
