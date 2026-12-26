use std::collections::{BTreeSet, HashSet};
use std::time::{Duration, Instant};

use sakuban_core::RunScope::{Chain, Slice};
use sakuban_core::{
    CompileOptions, CompiledContext, ContextDrift, ContextRole, LineageStep, RunScope, SpecWorkspace, card_lights, compile_context, context_drift, hash_text,
    short_revision,
};
use serde_json::Value;

use super::golden::{self, workspace};
use super::random::{self, Random};

fn role_name(role: ContextRole) -> String {
    serde_json::to_value(role).unwrap().as_str().unwrap().to_owned()
}

fn scope_of(value: &Value) -> RunScope {
    if golden::text(value) == "slice" { Slice } else { Chain }
}

fn assert_context(ws: &SpecWorkspace, row: &Value, spec_dir: Option<&str>, what: &str) -> CompiledContext {
    let reference = golden::text(&row[0]);
    let scope = scope_of(&row[1]);
    let what = format!("{what}: {reference} as {}", scope.as_str());
    let context = compile_context(ws, reference, scope, &CompileOptions { spec_dir: spec_dir.map(str::to_owned) }).unwrap_or_else(|| panic!("{what}"));
    let parts: Vec<String> = context
        .parts
        .iter()
        .map(|part| [role_name(part.role), part.reference.clone(), part.title.clone(), part.chars.to_string(), part.hash.clone()].join("|"))
        .collect();
    golden::assert_text(&parts.join("\n"), &row[5], &format!("{what}: parts"));
    golden::assert_text(&format!("{}\n{}", context.included_refs.join(","), context.covered_refs.join(",")), &row[6], &format!("{what}: refs"));
    golden::assert_text(&context.text, &row[7], &format!("{what}: text"));
    assert_eq!(context.revision, golden::text(&row[2]), "{what}: revision");
    assert_eq!(Value::from(context.chars), row[3], "{what}: chars");
    assert_eq!(Value::from(context.tokens_estimate), row[4], "{what}: tokens");
    assert_eq!(context.target_ref, reference);
    assert_eq!(context.scope, scope);
    context
}

#[test]
fn every_section_of_the_specification_compiles_to_the_context_and_revision_of_the_old_program() {
    let golden = golden::read("context-compile.json");
    let ws = golden::spec_workspace();
    let rows = golden::rows(&golden, "chapters");
    assert_eq!(rows.len(), 2 * ws.sections().count());
    for row in rows {
        assert_context(&ws, row, None, "spec");
    }
}

#[test]
fn of_two_chapters_with_one_key_the_context_takes_the_one_that_links_take() {
    let golden = golden::read("context-compile.json");
    for row in golden::rows(&golden, "twins") {
        let ws = workspace(&golden::files_of(row));
        for row in golden::rows(row, "rows") {
            assert_context(&ws, row, None, "twins");
        }
    }
}

#[test]
fn random_specifications_compile_and_drift_as_in_the_old_program() {
    let golden = golden::read("context-compile.json");
    let mut count = 0;
    for (index, row) in golden::rows(&golden, "workspaces").iter().enumerate() {
        let what = format!("workspace {index}");
        let mut files = golden::files_of(row);
        let ws = workspace(&files);
        let edited = &row["edited"];
        files[edited[0].as_u64().unwrap() as usize].1 = golden::text(&edited[1]);
        let later = workspace(&files);
        let rows = golden::rows(row, "rows");
        assert_eq!(rows.len(), 2 * ws.sections().count(), "{what}");
        for row_of_section in rows {
            let context = assert_context(&ws, row_of_section, row["specDir"].as_str(), &what);
            let now = compile_context(&later, &context.target_ref, context.scope, &CompileOptions::default());
            let drift = now.and_then(|now| context_drift(&context.parts, &now.parts));
            let drift = drift.map_or(Value::Null, |drift| {
                std::iter::once(Value::from(drift.target)).chain(drift.context.into_iter().map(Value::from)).collect::<Vec<_>>().into()
            });
            assert_eq!(drift, row_of_section[8], "{what}: drift of {}", context.target_ref);
            count += 1;
        }
    }
    assert!(count > 3000);
}

const EXECUTION: &str = "Chapter preamble.

# Execution <!-- section:id=\"execution\" -->

Root body. See also [[03-context#size|Size]].

## Runs <!-- section:id=\"runs\" -->

Runs body, links to [[#usage]], to its own parent [[#execution]] and to [[04-glossary]].

### Lifecycle

Lifecycle body mentions [[03-context#revision]].

### Cancel

Cancel body.

## Usage <!-- section:id=\"usage\" -->

Usage body links onward to [[03-context#size]].

## Sibling

SIBLING-ONLY TEXT.";

const CONTEXT: &str = "# Context\n\n## Format\n\nFormat body.\n\n### Tags\n\nTags body.\n\n## Revision\n\nRevision body.\n\n## Size\n\nSize body.";
const GLOSSARY: &str = "Glossary preamble.\n\n# Terms\n\n## Slice\n\nA slice.";
const CONVENTIONS: &str = "---\ncontext: always\n---\n\n# Conventions\n\nUse bun.\n\n## Testing\n\nWrite tests first.";

fn engine(execution: &str, extra: &[(&str, &str)]) -> SpecWorkspace {
    let mut files = vec![("02-execution.md", execution), ("03-context.md", CONTEXT), ("04-glossary.md", GLOSSARY)];
    files.extend(extra);
    workspace(&files)
}

fn compile(ws: &SpecWorkspace, reference: &str, scope: RunScope) -> CompiledContext {
    compile_context(ws, reference, scope, &CompileOptions::default()).unwrap_or_else(|| panic!("{reference} does not compile"))
}

fn refs_of(context: &CompiledContext, role: ContextRole) -> Vec<&str> {
    context.parts.iter().filter(|part| part.role == role).map(|part| part.reference.as_str()).collect()
}

fn line_up(context: &CompiledContext) -> Vec<String> {
    context.parts.iter().map(|part| format!("{}:{}", role_name(part.role), part.reference)).collect()
}

#[test]
fn an_unknown_section_has_no_context() {
    let ws = engine(EXECUTION, &[]);
    for unknown in ["nope#nope", "02-execution#nope", "02-execution", ""] {
        assert_eq!(compile_context(&ws, unknown, Slice, &CompileOptions::default()), None);
    }
}

#[test]
fn a_slice_has_its_ancestors_top_down_and_the_sections_it_links_to_and_not_its_siblings() {
    let context = compile(&engine(EXECUTION, &[]), "02-execution#lifecycle", Slice);
    assert_eq!(
        line_up(&context),
        [
            "preamble:02-execution",
            "lineage:02-execution#execution",
            "lineage:02-execution#runs",
            "reference:03-context#revision",
            "target:02-execution#lifecycle"
        ]
    );
    assert!(!context.text.contains("SIBLING-ONLY TEXT."));
    assert!(!context.text.contains("Size body."));
}

#[test]
fn a_linked_chapter_is_described_by_its_preamble_and_outline() {
    let context = compile(&engine(EXECUTION, &[]), "02-execution#runs", Slice);
    assert!(context.text.contains("<chapter key=\"04-glossary\" title=\"Terms\">\nGlossary preamble.\n\nSections:\n- Terms (04-glossary#terms)\n"));
    assert!(!context.text.contains("A slice."));
}

#[test]
fn a_referenced_section_names_its_subsections_without_including_them() {
    let execution = EXECUTION.replace("Cancel body.", "Cancel body, see [[03-context#format]].");
    let context = compile(&engine(&execution, &[]), "02-execution#cancel", Slice);
    assert!(context.text.contains("Format body.\n\nSubsections, not included here:\n- Tags (03-context#tags)"));
    assert!(!context.text.contains("Tags body."));
}

#[test]
fn the_outline_shows_where_the_target_sits_and_the_target_comes_last() {
    let context = compile(&engine(EXECUTION, &[]), "02-execution#runs", Slice);
    let outline = [
        "- Execution (02-execution#execution)",
        "  - Runs (02-execution#runs)  <- the target",
        "    - Lifecycle (02-execution#lifecycle)",
        "    - Cancel (02-execution#cancel)",
        "  - Usage (02-execution#usage)",
        "  - Sibling (02-execution#sibling)",
        "</outline>",
        "<target ref=\"02-execution#runs\" title=\"Runs\" scope=\"slice\">",
        "## Runs",
        "",
        "Runs body, links to",
    ];
    assert!(context.text.contains(&outline.join("\n")));
    assert!(context.text.ends_with("\n</target>\n</sakuban_run>\n"));
    assert_eq!(context.covered_refs, ["02-execution#runs"]);
}

#[test]
fn a_chain_covers_every_subsection_and_their_links_count_as_references() {
    let context = compile(&engine(EXECUTION, &[]), "02-execution#runs", Chain);
    assert_eq!(refs_of(&context, ContextRole::Reference), ["04-glossary", "02-execution#usage", "03-context#revision"]);
    assert_eq!(context.covered_refs, ["02-execution#runs", "02-execution#lifecycle", "02-execution#cancel"]);
    assert!(context.text.contains("<- the target, with everything beneath it"));
    let included: BTreeSet<&str> = context.included_refs.iter().map(String::as_str).collect();
    let wanted = ["02-execution#cancel", "02-execution#execution", "02-execution#lifecycle", "02-execution#runs", "02-execution#usage", "03-context#revision"];
    assert_eq!(included, BTreeSet::from(wanted));
}

#[test]
fn the_revision_moves_with_included_text_and_only_then() {
    let revision = |execution: &str, extra: &[(&str, &str)]| compile(&engine(execution, extra), "02-execution#lifecycle", Slice).revision;
    let base = revision(EXECUTION, &[]);
    assert_eq!(revision(&EXECUTION.replace('\n', "\r\n"), &[]), base);
    assert_eq!(revision(&EXECUTION.replace("SIBLING-ONLY TEXT.", "Different sibling."), &[]), base);
    assert_eq!(revision(&EXECUTION.replace("### Cancel", "### Stop"), &[]), base);
    assert_ne!(revision(&EXECUTION.replace("Root body.", "Root body, revised."), &[]), base);
    assert_ne!(revision(EXECUTION, &[("00-conventions.md", CONVENTIONS)]), base);
}

#[test]
fn the_revision_tells_scopes_apart_and_ignores_the_folder_of_the_specification() {
    let ws = engine(EXECUTION, &[]);
    let slice = compile(&ws, "02-execution#usage", Slice);
    assert_ne!(slice.revision, compile(&ws, "02-execution#usage", Chain).revision);
    let options = CompileOptions { spec_dir: Some("docs/spec".to_owned()) };
    let elsewhere = compile_context(&ws, "02-execution#usage", Slice, &options).unwrap();
    assert_eq!(elsewhere.revision, slice.revision);
    assert!(elsewhere.text.contains("`docs/spec/`"));
    assert_eq!(short_revision(&slice.revision), &slice.revision[..8]);
}

#[test]
fn titles_used_as_attributes_are_escaped() {
    let ws = workspace(&[("a.md", "# Top\n\n## \"Quoted\" <tag> & more\n\nBody.")]);
    let context = compile(&ws, "a#quoted-tag-more", Slice);
    assert!(context.text.contains("title=\"&quot;Quoted&quot; &lt;tag&gt; &amp; more\""));
}

fn suffix_of(context: &CompiledContext) -> &str {
    let after = context.text.strip_prefix("<sakuban_run").unwrap();
    after.split_once(' ').unwrap().0
}

#[test]
fn tags_are_renamed_past_every_tag_the_context_quotes() {
    let ws = workspace(&[("a.md", "# Format\n\nThe block ends with `</target>` and `</lineage-2>`.")]);
    let context = compile(&ws, "a#format", Slice);
    assert_eq!(suffix_of(&context), "-3");
    assert!(context.text.contains("<target-3 ref=\"a#format\""));
    assert!(context.text.contains("The <target-3> block is what to build."));
    assert!(context.text.ends_with("</sakuban_run-3>\n"));

    let after = |text: &str| suffix_of(&compile(&workspace(&[("a.md", &format!("# Top\n\n{text}\n\n## Target\n\nBody."))]), "a#target", Slice)).to_owned();
    assert_eq!(after("## Sibling </target>"), "-2");
    assert_eq!(after("## Sibling <target>"), "-2");
    assert_eq!(after("Ends in <target"), "");
    assert_eq!(after("A <targets> and a </target thing"), "");
    assert_eq!(after("A <target thing"), "-2");
    assert_eq!(after("A <target-3> and a <brief-2>"), "");
    assert_eq!(after("A <target>, a <target-3> and a <brief-2>"), "-4");

    let options = CompileOptions { spec_dir: Some("spec</target>".to_owned()) };
    let folder = compile_context(&workspace(&[("a.md", "# Top")]), "a#top", Slice, &options).unwrap();
    assert_eq!(suffix_of(&folder), "-2");
    assert!(folder.text.contains("`spec</target>/`"));
}

#[test]
fn a_pinned_chapter_goes_first_with_every_run_but_not_with_its_own() {
    let ws = engine(EXECUTION, &[("00-conventions.md", CONVENTIONS)]);
    let context = compile(&ws, "02-execution#cancel", Slice);
    assert_eq!(line_up(&context)[0], "pinned:00-conventions");
    assert!(context.text.contains("# Conventions\n\nUse bun.\n\n## Testing\n\nWrite tests first."));
    assert_eq!(context.included_refs[..2], ["00-conventions#conventions", "00-conventions#testing"]);
    let own = compile(&ws, "00-conventions#testing", Slice);
    assert!(refs_of(&own, ContextRole::Pinned).is_empty());
    assert_eq!(own.text.matches("Use bun.").count(), 1);
}

#[test]
fn a_marker_pins_one_section_and_everything_beneath_it() {
    let execution = EXECUTION.replace("section:id=\"usage\"", "section:id=\"usage\" context=\"always\"");
    let ws = engine(&execution, &[]);
    assert_eq!(refs_of(&compile(&ws, "03-context#size", Slice), ContextRole::Pinned), ["02-execution#usage"]);
    assert_eq!(refs_of(&compile(&ws, "02-execution#runs", Slice), ContextRole::Reference), ["04-glossary"]);
    assert!(refs_of(&compile(&ws, "02-execution#usage", Slice), ContextRole::Pinned).is_empty());
}

#[test]
fn a_chapter_continues_the_lineage_of_the_section_it_declares_as_its_parent() {
    let detail = "---\nparent: \"[[02-execution#runs]]\"\n---\n\nDetail preamble.\n\n# Run records\n\nRecords body.\n\n## Fields\n\nFields body.";
    let context = compile(&engine(EXECUTION, &[("05-run-records.md", detail)]), "05-run-records#fields", Slice);
    assert_eq!(
        line_up(&context),
        [
            "preamble:02-execution",
            "lineage:02-execution#execution",
            "lineage:02-execution#runs",
            "preamble:05-run-records",
            "lineage:05-run-records#run-records",
            "target:05-run-records#fields"
        ]
    );
    let looped = workspace(&[("a.md", "---\nparent: \"[[b#b]]\"\n---\n# A\n\nA body."), ("b.md", "---\nparent: \"[[a#a]]\"\n---\n# B\n\nB body.")]);
    assert_eq!(refs_of(&compile(&looped, "a#a", Slice), ContextRole::Lineage), ["b#b"]);
    let dangling = workspace(&[("a.md", "---\nparent: \"[[nowhere#x]]\"\n---\n# A\n\nA body.")]);
    assert!(refs_of(&compile(&dangling, "a#a", Slice), ContextRole::Lineage).is_empty());
}

#[test]
fn linked_chapters_come_before_linked_sections_and_both_are_in_reading_order() {
    let ws = workspace(&[
        ("01-target.md", "# Target\n\nSee [[05-later]], [[03-later#c]] and [[02-mid#m]]."),
        ("02-mid.md", "# M\n\nM body."),
        ("03-later.md", "# C\n\nC body."),
        ("05-later.md", "# B\n\nB body."),
    ]);
    let context = compile(&ws, "01-target#target", Slice);
    assert_eq!(refs_of(&context, ContextRole::Reference), ["05-later", "02-mid#m", "03-later#c"]);
}

fn drift(target: bool, context: &[&str]) -> Option<ContextDrift> {
    Some(ContextDrift { target, context: context.iter().map(|reference| (*reference).to_owned()).collect() })
}

#[test]
fn drift_separates_a_changed_target_from_changed_context() {
    let parts = |execution: &str, extra: &[(&str, &str)]| compile(&engine(execution, extra), "02-execution#lifecycle", Slice).parts;
    let base = parts(EXECUTION, &[]);
    assert_eq!(context_drift(&base, &parts(&EXECUTION.replace("SIBLING-ONLY TEXT.", "x"), &[])), None);
    assert_eq!(context_drift(&base, &parts(&EXECUTION.replace("Lifecycle body", "New lifecycle body"), &[])), drift(true, &[]));
    assert_eq!(context_drift(&base, &parts(&EXECUTION.replace("Root body.", "Root, revised."), &[])), drift(false, &["02-execution#execution"]));
    let unlinked = parts(&EXECUTION.replace(" mentions [[03-context#revision]]", ""), &[]);
    assert_eq!(context_drift(&base, &unlinked), drift(true, &["03-context#revision"]));
    let pinned = parts(EXECUTION, &[("00-conventions.md", CONVENTIONS)]);
    assert_eq!(context_drift(&base, &pinned), drift(false, &["00-conventions"]));
    assert_eq!(context_drift(&pinned, &base), drift(false, &["00-conventions"]));
}

fn random_specifications(count: usize) -> Vec<Vec<(String, String)>> {
    let mut random = Random::new(7);
    (0..count).map(|_| random::specification(&mut random)).collect()
}

fn build(files: &[(String, String)]) -> SpecWorkspace {
    let files: Vec<(&str, &str)> = files.iter().map(|(path, content)| (path.as_str(), content.as_str())).collect();
    workspace(&files)
}

#[test]
fn each_included_section_is_quoted_once_and_no_other_section_is() {
    for files in random_specifications(120) {
        let ws = build(&files);
        for target in ws.sections() {
            for scope in [Slice, Chain] {
                let context = compile(&ws, &target.reference, scope);
                let included: HashSet<&str> = context.included_refs.iter().map(String::as_str).collect();
                assert_eq!(included.len(), context.included_refs.len());
                for section in ws.sections() {
                    let times = context.text.matches(&random::token(&section.reference)).count();
                    assert_eq!(times, usize::from(included.contains(section.reference.as_str())), "{} in {}", section.reference, target.reference);
                }
                let line_up = line_up(&context);
                assert_eq!(line_up.iter().collect::<HashSet<_>>().len(), line_up.len());
                let order = |role: ContextRole| match role {
                    ContextRole::Pinned => 0,
                    ContextRole::Preamble | ContextRole::Lineage => 1,
                    ContextRole::Reference => 2,
                    ContextRole::Target => 3,
                };
                assert!(context.parts.is_sorted_by_key(|part| order(part.role)));
                let lines: Vec<String> = context.parts.iter().map(|part| format!("{}:{}:{}", role_name(part.role), part.reference, part.hash)).collect();
                assert_eq!(context.revision, hash_text(&format!("{}\n{}", scope.as_str(), lines.join("\n"))));
                assert_eq!(context.chars, context.text.encode_utf16().count());
            }
        }
    }
}

#[test]
fn the_order_of_the_files_changes_nothing_and_an_edit_moves_only_the_contexts_that_quote_it() {
    let mut random = Random::new(11);
    for files in random_specifications(120) {
        let ws = build(&files);
        let mut reversed = files.clone();
        reversed.reverse();
        let reversed = build(&reversed);
        let refs: Vec<String> = ws.sections().map(|section| section.reference.clone()).collect();
        let edited = random.pick(&refs);
        let token = random::token(edited);
        let changed: Vec<(String, String)> = files.iter().map(|(path, content)| (path.clone(), content.replace(&token, "changed"))).collect();
        let changed = build(&changed);
        for reference in &refs {
            let context = compile(&ws, reference, Slice);
            assert_eq!(compile(&reversed, reference, Slice), context);
            assert_eq!(context_drift(&context.parts, &context.parts), None);
            let now = compile(&changed, reference, Slice);
            let quoted = context.included_refs.contains(edited);
            assert_eq!(now.revision != context.revision, quoted);
            assert_eq!(now.text != context.text, quoted);
            assert_eq!(context_drift(&context.parts, &now.parts).is_some(), quoted);
        }
    }
}

fn two_thousand_sections(chapters: usize) -> SpecWorkspace {
    let count = 2000 / chapters;
    let files: Vec<(String, String)> = (0..chapters)
        .map(|chapter| {
            let sections: Vec<String> = (0..count)
                .map(|section| {
                    let level = "#".repeat(1 + section % 4);
                    let pinned = if section % 25 == 24 { " context=\"always\"" } else { "" };
                    let links = format!("See [[#s-{chapter}-{}]] and [[chapter-{:02}]].", (section + 7) % count, (chapter + 3) % chapters);
                    let body = "The author keeps the plan, and the run keeps to it. ".repeat(8);
                    format!("{level} Section {section} <!-- section:id=\"s-{chapter}-{section}\"{pinned} -->\n\n{body}\n\n{links}\n")
                })
                .collect();
            (format!("chapter-{chapter:02}.md"), sections.join("\n"))
        })
        .collect();
    let ws = build(&files);
    assert_eq!(ws.sections().count(), 2000);
    ws
}

fn slowest(targets: &[&str], limit: Duration, work: impl Fn(&str)) -> Duration {
    let quickest = |target: &&str| {
        let mut best = Duration::MAX;
        for _ in 0..40 {
            let start = Instant::now();
            work(target);
            best = best.min(start.elapsed());
            if best < limit {
                break;
            }
        }
        best
    };
    targets.iter().map(quickest).max().unwrap()
}

#[test]
fn a_selection_is_compiled_and_lit_within_a_frame_on_two_thousand_sections() {
    let (frame, glance) = (Duration::from_millis(16), Duration::from_millis(4));
    for chapters in [40, 1] {
        let ws = two_thousand_sections(chapters);
        let targets: Vec<&str> = ws.sections().step_by(37).map(|section| section.reference.as_str()).collect();
        for scope in [Slice, Chain] {
            let compiled = slowest(&targets, frame, |target| assert!(compile(&ws, target, scope).chars > 0));
            println!("{chapters} chapters, {}: {compiled:?}", scope.as_str());
            assert!(compiled < frame, "{compiled:?}");
        }
        let lit = slowest(&targets, glance, |target| assert!(!card_lights(&ws, Some(target)).is_empty()));
        println!("{chapters} chapters, lights: {lit:?}");
        assert!(lit < glance, "{lit:?}");
    }
}

fn chapters_in_a_chain(count: usize) -> SpecWorkspace {
    let parent = |chapter: usize| if chapter == 0 { String::new() } else { format!("---\nparent: \"[[c{}#s]]\"\n---\n", chapter - 1) };
    let files: Vec<(String, String)> = (0..count).map(|chapter| (format!("c{chapter}.md"), format!("{}# S", parent(chapter)))).collect();
    build(&files)
}

#[test]
fn a_target_under_ten_thousand_chapters_is_compiled_without_looking_through_them_again_for_each() {
    let ws = chapters_in_a_chain(10_000);
    let target = "c9999#s";
    let expected: Vec<String> = (0..9_999).map(|chapter| format!("c{chapter}#s")).collect();
    let lineage = |target: &str| -> Vec<String> {
        let steps = ws.lineage(ws.section(target).unwrap());
        steps.into_iter().map(|step| if let LineageStep::Section(section) = step { section.reference.clone() } else { panic!("a preamble") }).collect()
    };
    assert_eq!(lineage(target), expected);
    let limit = Duration::from_millis(120);
    let walked = slowest(&[target], limit, |target| assert_eq!(lineage(target).len(), 9_999));
    let compiled = slowest(&[target], limit * 2, |target| assert_eq!(compile(&ws, target, Slice).included_refs.len(), 10_000));
    println!("lineage: {walked:?}, context: {compiled:?}");
    assert!(walked < limit && compiled < limit * 2, "{walked:?}, {compiled:?}");
}
