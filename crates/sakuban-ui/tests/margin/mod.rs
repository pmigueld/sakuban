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
