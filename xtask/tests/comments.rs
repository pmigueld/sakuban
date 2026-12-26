use xtask::comments::comments_in;

fn found(path: &str, text: &str) -> Vec<String> {
    comments_in(path, text).into_iter().map(|comment| comment.text).collect()
}

#[test]
fn rust_lifetimes_characters_and_strings_are_not_comments() {
    let text = "//! crate\nfn f<'a>(s: &'a str) -> char { let _ = r#\"// no\"#; let q = '\"'; /* nested /* inner */ done */ '/' }\n";
    assert_eq!(found("a.rs", text), ["//! crate", "/* nested /* inner */ done */"]);
    let quiet = r##"let a = ("// \" no", '\'', '\\', b"//", br"//\", '策', "策盤 // no"); let b = a / 2 / 3; 'outer: loop {}"##;
    assert!(found("a.rs", quiet).is_empty());
    assert_eq!(found("a.rs", "a / b // yes\n/// doc\n/* open"), ["// yes", "/// doc", "/* open"]);
}

#[test]
fn strings_in_css_and_toml_are_skipped() {
    assert_eq!(found("a.css", ".a { background: url(\"/*x*/\"); } /* yes */"), ["/* yes */"]);
    assert_eq!(found("a.toml", "b = \"#x\" # yes\nc = '#'\nd = \"\"\"\n# no\n\"\"\"\n"), ["# yes"]);
}

#[test]
fn markup_and_shell_comments_are_found_with_their_lines() {
    let comments = comments_in("a.html", "<p>\n<!-- a\nb --></p>");
    assert_eq!((comments.len(), comments[0].line), (1, 2));
    assert_eq!(found("a.sh", "#!/bin/sh\necho '#' ${a#b}\n  # yes\n"), ["# yes"]);
    assert!(found("a.md", "<!-- fine -->").is_empty());
}
