use sakuban_web::names::safe_spec_path;

#[test]
fn accepts_markdown_files_inside_the_specification_folder() {
    for (given, kept) in [
        ("01-intro.md", "01-intro.md"),
        ("backend\\api/02-runs.MD", "backend/api/02-runs.MD"),
        ("a/./b.md", "a/b.md"),
        ("a//b.md", "a/b.md"),
        ("a/../b.md", "b.md"),
        ("章.md", "章.md"),
    ] {
        assert_eq!(safe_spec_path(given), Ok(kept.to_owned()), "{given}");
    }
}

#[test]
fn refuses_anything_that_could_leave_the_folder_or_is_not_a_chapter() {
    for bad in
        ["../x.md", "a/../../x.md", "/etc/x.md", "C:/x.md", "C:x.md", ".hidden.md", "a/.git/x.md", "notes.txt", "x.md\0.txt", "", "   ", "x.md/", ".md", "章"]
    {
        assert!(safe_spec_path(bad).is_err(), "{bad:?} was accepted");
    }
}
