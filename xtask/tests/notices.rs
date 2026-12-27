use serde_json::json;
use xtask::host::Repository;
use xtask::notices::{notices, shipped, written};

#[test]
fn what_only_builds_or_tests_the_program_is_not_shipped() {
    let need = |name: &str, kind: serde_json::Value| json!({ "pkg": name, "dep_kinds": [{ "kind": kind }] });
    let metadata = json!({
        "packages": [{ "id": "app", "name": "app" }, { "id": "used", "name": "used" }, { "id": "deep", "name": "deep" }, { "id": "build", "name": "build" }, { "id": "test", "name": "test" }],
        "resolve": { "nodes": [
            { "id": "app", "deps": [need("used", json!(null)), need("build", json!("build")), need("test", json!("dev"))] },
            { "id": "used", "deps": [need("deep", json!(null))] },
        ] },
    });
    let names = shipped(&metadata, "app").iter().map(|package| package["name"].as_str().unwrap()).collect::<Vec<_>>();
    assert_eq!(names, ["app", "deep", "used"]);
}

#[test]
fn works_with_the_same_text_share_it() {
    let text = written(&[("one".into(), "Do as you like.\n".into()), ("two".into(), "Ask first.".into()), ("three".into(), "Do as you like.".into())]);
    assert_eq!(text.matches("Do as you like.").count(), 1);
    assert!(text.contains("one\nthree\n") && text.contains("two\n"));
}

#[test]
fn both_programs_name_the_fonts_the_icons_and_every_library() {
    let repository = Repository::find().unwrap();
    for program in ["sakuban", "sakuban-web"] {
        let text = notices(&repository, program).unwrap();
        for work in ["JetBrains Mono Project Authors", "Plus Jakarta Sans Project Authors", "Lucide", "Rune", "SIL OPEN FONT LICENSE", "MIT License"] {
            assert!(text.contains(work), "{program}: {work}");
        }
    }
}
