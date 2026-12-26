use std::time::{Duration, Instant};

use rune::{App, AppSpec, Env, Image, ScrollSpec, col};
use sakuban_ui::kit::{Prose, markdown};
use sakuban_ui::{AppState, Inbound, PICTURE_BYTES};

use crate::support::*;

pub const PNG: &[u8] = &[
    137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 2, 0, 0, 0, 1, 8, 2, 0, 0, 0, 123, 64, 232, 221, 0, 0, 0, 13, 73, 68, 65, 84, 120,
    218, 99, 56, 33, 103, 3, 68, 0, 9, 13, 2, 69, 13, 76, 104, 138, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
];

fn desk() -> Desk {
    Desk::with(&[("01-doc.md", "# One")])
}

fn show(desk: &Desk, url: &str) -> Option<Image> {
    desk.state.pictures()(url)
}

fn draw(desk: &mut Desk, urls: &[&str]) {
    desk.settle();
    desk.state.drawing();
    for url in urls {
        show(desk, url);
    }
    desk.settle();
}

fn asked(desk: &Desk, url: &str) -> usize {
    desk.fake.pictures().iter().filter(|asked| *asked == url).count()
}

fn arrives(desk: &mut Desk, url: &str, result: Result<Vec<u8>, String>) {
    desk.fake.inbox.push(Inbound::Picture { url: url.into(), result });
    desk.settle();
}

fn until_shown(desk: &mut Desk, url: &str) -> Image {
    let patience = Instant::now() + Duration::from_secs(20);
    loop {
        let changed = desk.settle();
        if let Some(image) = show(desk, url) {
            assert!(changed, "the picture was ready and nobody was told");
            return image;
        }
        assert!(Instant::now() < patience, "the picture was never decoded");
        std::thread::sleep(Duration::from_millis(2));
    }
}

#[test]
fn a_picture_is_fetched_once_when_it_is_shown_and_shown_when_it_is_decoded() {
    let mut desk = desk();
    assert!(desk.fake.pictures().is_empty());
    let url = "https://example.com/one.png";
    assert!(show(&desk, url).is_none() && show(&desk, url).is_none());
    assert_eq!(desk.fake.pictures(), [url]);
    arrives(&mut desk, url, Ok(PNG.into()));
    assert_eq!(until_shown(&mut desk, url).size(), Some([2, 1]));
    assert!(!desk.settle());
    assert_eq!(desk.fake.pictures().len(), 1);
}

#[test]
fn only_https_is_ever_asked_for() {
    let desk = desk();
    for url in ["http://example.com/a.png", "file:///etc/passwd", "a.png", "/a.png", "data:image/png;base64,AAAA", "//example.com/a.png", ""] {
        assert!(show(&desk, url).is_none());
    }
    assert!(desk.fake.pictures().is_empty());
}

#[test]
fn a_picture_that_cannot_be_had_is_asked_for_once() {
    let mut desk = desk();
    let bad: [(&str, Result<Vec<u8>, String>); 3] = [
        ("https://example.com/gone.png", Err("404".into())),
        ("https://example.com/large.png", Ok(vec![0; PICTURE_BYTES + 1])),
        ("https://example.com/text.png", Ok(b"<html>Not a picture</html>".to_vec())),
    ];
    for (url, result) in bad {
        draw(&mut desk, &[url]);
        arrives(&mut desk, url, result);
        std::thread::sleep(Duration::from_millis(50));
        desk.settle();
        assert!(show(&desk, url).is_none());
        assert_eq!(asked(&desk, url), 1);
    }
    let desk = self::desk();
    desk.fake.refuse_pictures();
    assert!(show(&desk, "https://example.com/a.png").is_none() && show(&desk, "https://example.com/a.png").is_none());
    assert_eq!(desk.fake.pictures().len(), 1);
}

#[test]
fn a_failed_picture_that_stays_on_the_page_is_not_asked_for_again_however_long_nothing_is_drawn() {
    let url = "https://example.com/gone.png";
    let mut desk = desk();
    draw(&mut desk, &[url]);
    arrives(&mut desk, url, Err("404".into()));
    for idle in [1.0, 29.0, 31.0, 3600.0, 86400.0] {
        desk.now += idle;
        desk.settle();
        draw(&mut desk, &[url]);
        draw(&mut desk, &[url]);
        assert_eq!(asked(&desk, url), 1, "asked for again after {idle} s without a drawing");
    }
}

#[test]
fn a_failed_picture_is_asked_for_again_when_it_comes_back_after_half_a_minute_away() {
    let url = "https://example.com/gone.png";
    for (away, times) in [(5.0, 1), (29.0, 1), (31.0, 2)] {
        let mut desk = desk();
        draw(&mut desk, &[url]);
        arrives(&mut desk, url, Err("404".into()));
        desk.now += 100.0;
        draw(&mut desk, &[]);
        desk.now += away;
        desk.settle();
        draw(&mut desk, &[url]);
        assert_eq!(asked(&desk, url), times, "after {away} s away");
        desk.now += 100.0;
        draw(&mut desk, &[url]);
        assert_eq!(asked(&desk, url), times);
    }
}

#[test]
fn a_picture_that_came_back_while_too_many_were_loading_gets_its_turn() {
    let mut desk = desk();
    let url = "https://example.com/gone.png";
    draw(&mut desk, &[url]);
    arrives(&mut desk, url, Err("404".into()));
    draw(&mut desk, &[]);
    desk.now += 31.0;
    desk.settle();
    let others: Vec<String> = (0..6).map(|at| format!("https://example.com/{at}.png")).collect();
    let mut page: Vec<&str> = others.iter().map(String::as_str).collect();
    page.push(url);
    draw(&mut desk, &page);
    assert_eq!(asked(&desk, url), 1);
    arrives(&mut desk, page[0], Err("404".into()));
    draw(&mut desk, &page);
    assert_eq!(asked(&desk, url), 2);
}

#[test]
fn pictures_on_the_page_are_never_given_up_for_others() {
    let mut desk = desk();
    let urls: Vec<String> = (0..256).map(|at| format!("https://example.com/{at}.png")).collect();
    let page: Vec<&str> = urls.iter().map(String::as_str).collect();
    for at in 0..page.len() {
        draw(&mut desk, &page[..=at]);
        arrives(&mut desk, page[at], Err("404".into()));
    }
    desk.now += 3600.0;
    desk.settle();
    let more = "https://example.com/more.png";
    draw(&mut desk, &[&[more], &page[..]].concat());
    assert_eq!((asked(&desk, more), desk.fake.pictures().len()), (0, 256));
    draw(&mut desk, &page[1..]);
    desk.now += 31.0;
    desk.settle();
    draw(&mut desk, &[&[more], &page[1..]].concat());
    assert_eq!((asked(&desk, more), desk.fake.pictures().len()), (1, 257));
}

#[test]
fn the_interface_says_when_it_draws() {
    let url = "https://example.com/gone.png";
    let mut window = Window::with(&[("01-doc.md", "# One")]);
    window.act(|state, _| drop(state.pictures()(url)));
    window.fake.inbox.push(Inbound::Picture { url: url.into(), result: Err("404".into()) });
    window.settle();
    for _ in 0..2 {
        window.act(|_, _| {});
    }
    window.wait(31.0);
    window.act(|state, _| drop(state.pictures()(url)));
    assert_eq!(window.fake.pictures(), [url, url]);
}

#[test]
fn a_real_page_shows_the_picture_that_arrived_and_leaves_the_failed_one_alone_while_idle() {
    let (good, bad) = ("https://example.com/good.png", "https://example.com/bad.png");
    let fake = Fake::desktop(&[("01-doc.md", "# One")]);
    let (backend, inbox) = (shared(&fake), fake.inbox.clone());
    let mut spec = AppSpec::new(
        "Pictures",
        (600.0, 400.0),
        || unreachable!(),
        |state: &AppState, _| {
            state.drawing();
            let source = "![Good](https://example.com/good.png)\n\n![Bad](https://example.com/bad.png)";
            col()
                .w_full()
                .h_full()
                .scroll(ScrollSpec { stick_bottom: false })
                .child(markdown(state.theme.look(false), "doc", source, Prose::Document).pictures(state.pictures()).el())
        },
    );
    spec.poll = Some(|state: &mut AppState, now, tx| state.poll(now, tx));
    let mut app = App::new(spec).init(move || AppState::new(backend, inbox)).headless_runtime((600.0, 400.0), Env::new(true, 1.0));
    app.frame(0.0);
    assert_eq!(fake.pictures(), [good, bad]);
    fake.inbox.push(Inbound::Picture { url: good.into(), result: Ok(PNG.into()) });
    fake.inbox.push(Inbound::Picture { url: bad.into(), result: Err("404".into()) });
    let patience = Instant::now() + Duration::from_secs(20);
    while app.state.pictures()(good).is_none() {
        assert!(Instant::now() < patience, "the picture was never decoded");
        std::thread::sleep(Duration::from_millis(2));
        app.frame(1.0 / 60.0);
    }
    for _ in 0..5 {
        app.frame(3600.0);
        app.update(|_, _| {});
        app.frame(0.0);
    }
    assert_eq!(fake.pictures(), [good, bad]);
}

#[test]
fn a_few_pictures_are_fetched_at_once_and_the_others_when_there_is_room() {
    let mut desk = desk();
    let urls: Vec<String> = (0..9).map(|at| format!("https://example.com/{at}.png")).collect();
    let look = |desk: &mut Desk| draw(desk, &urls.iter().map(String::as_str).collect::<Vec<_>>());
    look(&mut desk);
    assert_eq!(desk.fake.pictures(), urls[..6]);
    desk.fake.inbox.push(Inbound::Picture { url: urls[0].clone(), result: Err("404".into()) });
    assert!(desk.settle(), "nobody was told that there is room again");
    look(&mut desk);
    assert_eq!(desk.fake.pictures(), urls[..7]);
    desk.now += 61.0;
    desk.settle();
    look(&mut desk);
    assert_eq!(desk.fake.pictures()[7..], urls[7..], "an answer that never came kept its place");
}

#[test]
fn no_document_makes_the_page_keep_more_pictures_than_it_can() {
    let mut desk = desk();
    let url = |at: usize| format!("https://example.com/{at}.png");
    for at in 0..300 {
        draw(&mut desk, &[&url(at)]);
        arrives(&mut desk, &url(at), Err("404".into()));
    }
    assert_eq!(desk.fake.pictures().len(), 256);
    desk.now += 31.0;
    draw(&mut desk, &[&url(299)]);
    assert_eq!(desk.fake.pictures().last(), Some(&url(299)));
}

#[test]
fn an_answer_nobody_asked_for_and_the_pictures_of_the_last_folder_are_dropped() {
    let mut desk = desk();
    let url = "https://example.com/one.png";
    arrives(&mut desk, url, Ok(PNG.into()));
    assert!(show(&desk, url).is_none());
    assert_eq!(desk.fake.pictures(), [url]);
    desk.open_folder("/elsewhere");
    show(&desk, url);
    assert_eq!(desk.fake.pictures(), [url, url]);
}

#[test]
fn a_document_asks_for_the_pictures_it_draws() {
    let desk = desk();
    let look = desk.state.theme.look(false);
    let source = "![A shelf](https://example.com/shelf.png)\n\n![Not this](http://example.com/plain.png)\n\n`![nor](https://example.com/code.png)`";
    let _ = markdown(look, "doc", source, Prose::Document).pictures(desk.state.pictures()).el();
    assert_eq!(desk.fake.pictures(), ["https://example.com/shelf.png"]);
}
