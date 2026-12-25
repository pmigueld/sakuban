use std::time::{Duration, Instant};

use rune::Image;
use sakuban_ui::kit::{Prose, markdown};
use sakuban_ui::{Inbound, PICTURE_BYTES};

use crate::support::*;

const PNG: &[u8] = &[
    137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 2, 0, 0, 0, 1, 8, 2, 0, 0, 0, 123, 64, 232, 221, 0, 0, 0, 13, 73, 68, 65, 84, 120,
    218, 99, 56, 33, 103, 3, 68, 0, 9, 13, 2, 69, 13, 76, 104, 138, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
];

fn desk() -> Desk {
    Desk::with(&[("01-doc.md", "# One")])
}

fn show(desk: &Desk, url: &str) -> Option<Image> {
    desk.state.pictures()(url)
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
fn a_picture_that_cannot_be_had_is_left_alone_until_it_comes_back_into_view() {
    let mut desk = desk();
    let bad: [(&str, Result<Vec<u8>, String>); 3] = [
        ("https://example.com/gone.png", Err("404".into())),
        ("https://example.com/large.png", Ok(vec![0; PICTURE_BYTES + 1])),
        ("https://example.com/text.png", Ok(b"<html>Not a picture</html>".to_vec())),
    ];
    for (url, result) in bad {
        show(&desk, url);
        arrives(&mut desk, url, result);
        std::thread::sleep(Duration::from_millis(50));
        desk.now += 20.0;
        desk.settle();
        assert!(show(&desk, url).is_none());
        let asked = || desk.fake.pictures().iter().filter(|asked| *asked == url).count();
        assert_eq!(asked(), 1);
    }
    desk.now += 31.0;
    desk.settle();
    show(&desk, "https://example.com/gone.png");
    assert_eq!(desk.fake.pictures().len(), 4);

    let desk = self::desk();
    desk.fake.refuse_pictures();
    assert!(show(&desk, "https://example.com/a.png").is_none() && show(&desk, "https://example.com/a.png").is_none());
    assert_eq!(desk.fake.pictures().len(), 1);
}

#[test]
fn a_few_pictures_are_fetched_at_once_and_the_others_when_there_is_room() {
    let mut desk = desk();
    let urls: Vec<String> = (0..9).map(|at| format!("https://example.com/{at}.png")).collect();
    let look = |desk: &Desk| urls.iter().filter(|url| show(desk, url).is_some()).count();
    look(&desk);
    assert_eq!(desk.fake.pictures(), urls[..6]);
    desk.fake.inbox.push(Inbound::Picture { url: urls[0].clone(), result: Err("404".into()) });
    assert!(desk.settle(), "nobody was told that there is room again");
    look(&desk);
    assert_eq!(desk.fake.pictures(), urls[..7]);
    desk.now += 61.0;
    desk.settle();
    look(&desk);
    assert_eq!(desk.fake.pictures()[7..], urls[7..], "an answer that never came kept its place");
}

#[test]
fn no_document_makes_the_page_keep_more_pictures_than_it_can() {
    let mut desk = desk();
    let url = |at: usize| format!("https://example.com/{at}.png");
    for at in 0..300 {
        show(&desk, &url(at));
        arrives(&mut desk, &url(at), Err("404".into()));
    }
    assert_eq!(desk.fake.pictures().len(), 256);
    desk.now += 31.0;
    desk.settle();
    show(&desk, &url(299));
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
