use crate::support::{Fake, Window};
use sakuban_core::{Request, RunScope};
use sakuban_ui::{state::MarginTab, store};

const FILES: &[(&str, &str)] = &[("01-shelf.md", "# Shelf\n\n[[#loans]]\n\n## Loans\n\nBooks.\n")];
fn opened(fake: Fake) -> Window {
    let mut w = Window::over(fake, (1440., 900.));
    w.act(|s, t| {
        store::select(s, t, Some("01-shelf#shelf"), true);
        store::open_margin(s, t, None)
    });
    w
}
#[test]
fn browser_context_and_links() {
    let mut w = opened(Fake::browser(FILES));
    assert_eq!(w.app.state.margin_tab, MarginTab::Context);
    assert!(w.app.accessibility_json().to_string().contains("About this section"));
    w.click("margin-scope-1");
    assert_eq!(w.app.state.scope, RunScope::Chain);
    w.click("margin-tabs-1");
    assert_eq!(w.app.state.margin_tab, MarginTab::Links);
    w.click("margin-out-0");
    assert_eq!(w.app.state.selected.as_deref(), Some("01-shelf#loans"));
    w.click("margin-in-0");
    assert_eq!(w.app.state.selected.as_deref(), Some("01-shelf#shelf"));
    w.click("margin-close");
    assert!(!w.app.state.margin_open);
}
#[test]
fn history_reads_section_then_chapter_on_demand() {
    let mut w = opened(Fake::desktop(FILES));
    w.act(|s, _| s.git = Some(Default::default()));
    w.click("margin-tabs-2");
    assert_eq!(w.fake.count(|r| matches!(r, Request::SectionHistory { .. })), 1);
    w.click("margin-commits");
    assert_eq!(w.fake.count(|r| matches!(r, Request::History { .. })), 1);
}
#[test]
fn launch_only_available_models() {
    let mut w = opened(Fake::desktop(FILES));
    w.act(|s, _| {
        s.run_mode = sakuban_core::RunMode::Execute;
        s.runs_available.available = true;
        s.agents = sakuban_ui::state::AgentDiscovery::Ready(vec![crate::support::agent("demo", "Demo")]);
    });
    w.click("margin-model-0-0");
    w.click("margin-start");
    assert_eq!(
        w.fake.count(|r| matches!(r,Request::StartRuns{targets,expected_revision:Some(_),..} if targets.len()==1&&targets[0].model.as_deref()==Some("fable"))),
        1
    );
}
fn runs() -> Window {
    let mut w = opened(Fake::desktop(FILES));
    w.act(|s, _| {
        s.run_mode = sakuban_core::RunMode::ReadOnly;
        s.runs = ["a", "b"]
            .into_iter()
            .map(|id| {
                let mut r = crate::support::finished_run(id);
                r.section_ref = "01-shelf#shelf".into();
                r.outcome = Some(sakuban_core::RunOutcome {
                    summary: Some("Finished".into()),
                    commits: vec![],
                    files: vec![],
                    spec_files: vec![sakuban_core::FileChange {
                        path: "01-shelf.md".into(),
                        old_path: None,
                        status: sakuban_core::FileChangeStatus::Modified,
                        added: 1,
                        removed: 1,
                        binary: false,
                    }],
                    added: 0,
                    removed: 0,
                    head_commit: None,
                });
                r.into()
            })
            .collect();
    });
    w
}
#[test]
fn compare_two() {
    let mut w = runs();
    w.click("margin-check-0");
    w.click("margin-check-1");
    w.click("margin-compare");
    assert_eq!(w.app.state.view, sakuban_ui::state::View::Compare);
}
#[test]
fn inspect_archived_run() {
    let mut w = runs();
    w.click("margin-run-0");
    assert!(w.app.state.open_run.is_some());
    w.click("detail-tabs-3");
    assert_eq!(w.fake.count(|r| matches!(r, Request::RunEvents { .. })), 1);
    w.click("detail-tabs-4");
    assert_eq!(w.fake.count(|r| matches!(r, Request::RunContext { .. })), 1);
    w.click("detail-tabs-2");
    assert_eq!(w.fake.count(|r| matches!(r, Request::RunProposals { .. })), 1);
    w.click("detail-back");
    assert!(w.app.state.open_run.is_none());
}
#[test]
fn review_section_change() {
    use sakuban_core::{ProposalFile, Reply, RunMode};
    let mut w = runs();
    w.act(|s, _| s.run_mode = RunMode::Execute);
    w.fake.plan(
        |r| matches!(r, Request::RunProposals { .. }),
        Ok(Reply::Proposals(vec![ProposalFile {
            path: FILES[0].0.into(),
            base: Some(FILES[0].1.into()),
            proposed: Some(FILES[0].1.replace("Books.", "New books.")),
        }])),
    );
    w.click("margin-run-0");
    w.click("detail-tabs-2");
    w.click("proposal-accept-0");
    assert!(w.fake.on_disk(FILES[0].0).unwrap().contains("New books."));
    assert_eq!(w.fake.count(|r| matches!(r, Request::DecideProposal { .. })), 1);
}
#[test]
fn file_diff_requests_keep_nested_paths_and_scope() {
    let mut w = runs();
    w.act(|s, _| {
        for run in &mut s.runs {
            let o = std::sync::Arc::make_mut(run).outcome.as_mut().unwrap();
            let mut f = o.spec_files[0].clone();
            f.path = "lib/main.rs".into();
            o.files.push(f)
        }
    });
    w.click("margin-run-0");
    w.click("detail-tabs-1");
    w.click("detail-file-lib%2Fmain.rs");
    assert_eq!(w.fake.count(|r| matches!(r,Request::RunDiff{path:Some(p),scope:sakuban_core::DiffScope::Code,..} if p=="lib/main.rs")), 1);
    w.click("detail-tabs-2");
    w.click("detail-file-01-shelf.md");
    assert_eq!(w.fake.count(|r| matches!(r, Request::RunDiff { scope: sakuban_core::DiffScope::Spec, .. })), 1);
}
#[test]
fn long_output_is_paged() {
    let mut w = runs();
    w.act(|s, _| {
        for run in &mut s.runs {
            std::sync::Arc::make_mut(run).outcome.as_mut().unwrap().summary = Some("x".repeat(1 << 20))
        }
    });
    let mut events: Vec<_> = (0..20000).map(|i| crate::support::run_event(i, "short")).collect();
    events.last_mut().unwrap().text = "y".repeat(1 << 20);
    w.fake.plan(|r| matches!(r, Request::RunEvents { .. }), Ok(sakuban_core::Reply::Events(events)));
    w.click("margin-run-0");
    w.click("summary-next");
    w.click("detail-tabs-3");
    w.click("log-older");
    w.click("log-newer");
}
