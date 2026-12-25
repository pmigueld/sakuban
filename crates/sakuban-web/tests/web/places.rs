use sakuban_web::place::{FolderFacts, Place, chapters_of_dropped_folder, place_of, spec_dir_of};
use sakuban_web::recent::named_apart;

fn facts(name: &str) -> FolderFacts {
    FolderFacts { name: name.into(), ..FolderFacts::default() }
}

fn project(name: &str, inside: &[&str]) -> Result<Place, String> {
    Ok(Place { name: name.into(), spec_dir: inside.join("/"), inside: inside.iter().map(|part| (*part).to_owned()).collect() })
}

fn specification(name: &str) -> Result<Place, String> {
    Ok(Place { name: name.into(), spec_dir: name.into(), inside: Vec::new() })
}

#[test]
fn a_project_keeps_its_chapters_in_the_folder_its_configuration_names() {
    let named = FolderFacts { config: Some(r#"{ "specDir": "docs/spec/", "agents": {} }"#.into()), has_markdown: true, ..facts("app") };
    assert_eq!(place_of(&named), project("app", &["docs", "spec"]));
    let silent = FolderFacts { config: Some("{}".into()), ..facts("app") };
    assert_eq!(place_of(&silent), project("app", &["spec"]));
}

#[test]
fn a_project_without_a_configuration_uses_spec() {
    let with_spec = FolderFacts { has_spec_dir: true, has_markdown: true, ..facts("app") };
    assert_eq!(place_of(&with_spec), project("app", &["spec"]));
    let repository = FolderFacts { is_repository: true, has_markdown: true, ..facts("app") };
    assert_eq!(place_of(&repository), project("app", &["spec"]));
    assert_eq!(place_of(&facts("empty")), project("empty", &["spec"]));
}

#[test]
fn a_specification_folder_opens_as_itself() {
    assert_eq!(place_of(&FolderFacts { has_markdown: true, ..facts("handbook") }), specification("handbook"));
    assert_eq!(place_of(&facts("spec")), specification("spec"));
}

#[test]
fn refuses_a_specification_folder_outside_the_workspace() {
    for outside in ["../elsewhere", "/etc", "a/../../b", "C:/spec", "a//b"] {
        let problem = spec_dir_of(&format!(r#"{{ "specDir": "{outside}" }}"#)).unwrap_err();
        assert!(problem.contains("inside the workspace"), "{outside}: {problem}");
    }
    assert!(spec_dir_of("{ not json").unwrap_err().contains("not valid JSON"));
}

#[test]
fn reads_the_configuration_as_the_app_does() {
    for (config, dir) in
        [("{}", "spec"), (r#"{"specDir":"  "}"#, "spec"), (r#"{"specDir":4}"#, "spec"), (r#"{"specDir":"./docs\\spec"}"#, "docs/spec"), ("[]", "spec")]
    {
        assert_eq!(spec_dir_of(config), Ok(dir.to_owned()), "{config}");
    }
    let root = FolderFacts { config: Some(r#"{"specDir":"."}"#.into()), ..facts("app") };
    assert_eq!(place_of(&root), Ok(Place { name: "app".into(), spec_dir: ".".into(), inside: Vec::new() }));
}

#[test]
fn a_dropped_project_gives_only_its_specification() {
    let paths = |list: &[&str]| list.iter().map(|path| (*path).to_owned()).collect::<Vec<_>>();
    let inside = |list: &[&str]| chapters_of_dropped_folder(&paths(list)).into_iter().map(|(_, inside)| inside).collect::<Vec<_>>();
    assert_eq!(inside(&["README.md", "spec/01-a.md", "spec/part/02-b.md"]), ["01-a.md", "part/02-b.md"]);
    assert_eq!(inside(&["01-a.md", "part/02-b.md"]), ["01-a.md", "part/02-b.md"]);
}

#[test]
fn folders_with_the_same_name_are_told_apart() {
    let recent = named_apart([("a", "spec"), ("b", "app"), ("c", "spec"), ("d", "spec")].map(|(id, name)| (id.into(), name.into())).to_vec());
    assert_eq!(recent.iter().map(|folder| folder.path.as_str()).collect::<Vec<_>>(), ["spec", "app", "spec (2)", "spec (3)"]);
    assert_eq!((&*recent[2].id, &*recent[2].name), ("c", "spec"));
}
