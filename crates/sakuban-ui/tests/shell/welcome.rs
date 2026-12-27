use rune::{Env, Runtime};
use sakuban_ui::state::Phase;
use sakuban_ui::{AppState, HostReply, HostRequest, RecentFolder};

use crate::support::{Fake, Window};

fn recent() -> Vec<RecentFolder> {
    let folder = |id: &str, name: &str| RecentFolder { id: id.into(), name: name.into(), path: format!("/work/{name}") };
    vec![folder("/work/one", "one"), folder("/work/two", "two")]
}

fn at_the_door(fake: Fake, reply: HostReply) -> Window {
    let app: Runtime<AppState> =
        sakuban_ui::app(std::rc::Rc::new(fake.clone()), fake.inbox.clone()).headless_runtime(sakuban_ui::WINDOW_SIZE, Env::new(false, 1.0));
    let mut window = Window { app, fake };
    window.fake.host_says(reply);
    window.rest();
    window
}

#[test]
fn offers_the_folder_chooser_and_the_recent_folders_by_id() {
    let mut window = at_the_door(Fake::desktop(&[]), HostReply { recent: Some(recent()), ..HostReply::default() });
    assert_eq!(window.app.state.phase, Phase::Welcome);
    assert!(window.said("Open a project folder. Its specification is the markdown in its spec/ folder"));
    assert!(!window.shows("start-document") && !window.shows("import-files") && !window.shows("top-bar"));
    window.tap("open-folder");
    window.tap("recent-1");
    window.press_with(rune::Key::Command('o'), rune::Mods::CMD);
    assert_eq!(window.fake.hosted(), [HostRequest::ChooseFolder, HostRequest::OpenRecent("/work/two".into()), HostRequest::ChooseFolder]);
    assert_eq!(window.see("recent-0").name, "one");
    assert!(window.tip("/work/one"));
}

#[test]
fn says_why_a_folder_could_not_be_opened() {
    let mut window = at_the_door(Fake::desktop(&[]), HostReply { problem: Some("/work/one is not a folder".into()), ..HostReply::default() });
    assert_eq!(window.see("problem").role, "alert");
    assert!(window.said("/work/one is not a folder"));
    assert!(!window.shows("recent"));
    window.fake.host_says(HostReply { open: Some("/ws".into()), ..HostReply::default() });
    window.fake.connect(true);
    window.rest();
    assert_eq!(window.app.state.phase, Phase::Ready);
    assert!(!window.shows("welcome") && window.shows("top-bar"));
}

#[test]
fn in_a_browser_a_document_can_be_started_and_where_it_is_kept_is_said() {
    let mut window = at_the_door(Fake::browser(&[]), HostReply::default());
    assert!(!window.shows("open-folder"));
    assert!(window.said("kept in this browser only"));
    window.tap("start-document");
    window.tap("import-files");
    assert_eq!(window.fake.hosted(), [HostRequest::OpenRecent("browser".into()), HostRequest::ImportFiles]);
}

#[test]
fn no_shortcut_acts_before_a_folder_is_open() {
    let mut window = at_the_door(Fake::desktop(&[]), HostReply::default());
    window.press_with(rune::Key::Command('k'), rune::Mods::CMD);
    window.press(super::letter('['));
    window.press_with(super::letter('?'), rune::Mods::SHIFT);
    assert!(window.app.state.overlay.is_none() && window.app.state.contents_open);
}
