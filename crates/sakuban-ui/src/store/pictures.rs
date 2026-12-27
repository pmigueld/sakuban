use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;
use std::sync::Arc;

use rune::image::{ImageCache, ImageLimits};
use rune::{Image, Waker};

use crate::backend::{Backend, PICTURE_BYTES};
use crate::state::AppState;

const AT_ONCE: usize = 6;
const KNOWN: usize = 256;
const MEMORY: usize = 192 * 1024 * 1024;
const MOST_PIXELS: u64 = 24_000_000;
const GONE_SECONDS: f64 = 30.0;
const ANSWER_SECONDS: f64 = 60.0;

enum Picture {
    Loading { since: f64 },
    Decoding(Image),
    Ready(Image),
    Failed,
}

struct Kept {
    picture: Picture,
    shown: bool,
    gone_since: Option<f64>,
}

#[derive(Default)]
struct Shelf {
    kept: HashMap<String, Kept>,
    images: Option<ImageCache>,
    now: f64,
    drawn: bool,
    turned_away: bool,
}

#[derive(Clone, Default)]
pub(crate) struct Pictures(Rc<RefCell<Shelf>>);

impl Shelf {
    fn show(&mut self, backend: &dyn Backend, url: &str) -> Option<Image> {
        let long_gone = self.long_gone();
        if let Some(kept) = self.kept.get_mut(url).filter(|kept| !matches!(kept.picture, Picture::Failed) || !long_gone(kept)) {
            kept.shown = true;
            return if let Picture::Ready(image) = &kept.picture { Some(image.clone()) } else { None };
        }
        if self.loading() >= AT_ONCE {
            self.turned_away = true;
            return None;
        }
        if self.kept.len() >= KNOWN && !self.kept.contains_key(url) && !self.let_one_go() {
            return None;
        }
        let picture = if backend.fetch_picture(url) { Picture::Loading { since: self.now } } else { Picture::Failed };
        self.kept.insert(url.into(), Kept { picture, shown: true, gone_since: None });
        None
    }

    fn long_gone(&self) -> impl Fn(&Kept) -> bool + use<> {
        let now = self.now;
        move |kept| kept.gone_since.is_some_and(|since| now - since >= GONE_SECONDS)
    }

    fn notice_what_left(&mut self) {
        if !std::mem::take(&mut self.drawn) {
            return;
        }
        for kept in self.kept.values_mut() {
            kept.gone_since = if std::mem::take(&mut kept.shown) { None } else { kept.gone_since.or(Some(self.now)) };
        }
    }

    fn loading(&self) -> usize {
        self.kept.values().filter(|kept| matches!(kept.picture, Picture::Loading { .. })).count()
    }

    fn memory(&self) -> usize {
        let bytes = |kept: &Kept| if let Picture::Ready(image) = &kept.picture { image.decoded_bytes() } else { 0 };
        self.kept.values().map(bytes).sum()
    }

    fn let_one_go(&mut self) -> bool {
        let long_gone = self.long_gone();
        let gone = self.kept.iter().filter(|(_, kept)| long_gone(kept) && !matches!(kept.picture, Picture::Loading { .. }));
        let oldest = gone.min_by(|(_, a), (_, b)| a.gone_since.unwrap_or(f64::MAX).total_cmp(&b.gone_since.unwrap_or(f64::MAX)));
        let Some(url) = oldest.map(|(url, _)| url.clone()) else { return false };
        if let (Some(Kept { picture: Picture::Ready(image) | Picture::Decoding(image), .. }), Some(images)) = (self.kept.remove(&url), &self.images) {
            images.evict(image.id());
        }
        true
    }

    fn arrived(&mut self, waker: Option<&Waker>, url: &str, result: Result<Vec<u8>, String>) {
        let Some(kept) = self.kept.get_mut(url).filter(|kept| matches!(kept.picture, Picture::Loading { .. })) else { return };
        kept.picture = match result {
            Ok(bytes) if bytes.len() <= PICTURE_BYTES => {
                let images = self.images.get_or_insert_with(|| {
                    let limits = ImageLimits::new().with_max_pixels(MOST_PIXELS).with_max_encoded_bytes(PICTURE_BYTES as u64);
                    ImageCache::new(waker.cloned().unwrap_or_else(|| Arc::new(|| {}))).with_default_limits(limits)
                });
                Picture::Decoding(images.load(bytes))
            }
            _ => Picture::Failed,
        };
    }

    fn follow(&mut self, now: f64) -> bool {
        self.now = now;
        self.notice_what_left();
        let mut changed = false;
        let decoded: Vec<String> =
            self.kept.iter().filter(|(_, kept)| matches!(&kept.picture, Picture::Decoding(image) if image.is_ready())).map(|(url, _)| url.clone()).collect();
        for url in decoded {
            let mut used = self.memory();
            let Some(Picture::Decoding(image)) = self.kept.get(&url).map(|kept| &kept.picture) else { continue };
            let image = image.clone();
            let fits = image.error().is_none() && {
                while used + image.decoded_bytes() > MEMORY && self.let_one_go() {
                    used = self.memory();
                }
                used + image.decoded_bytes() <= MEMORY
            };
            if let Some(kept) = self.kept.get_mut(&url) {
                kept.picture = if fits { Picture::Ready(image) } else { Picture::Failed };
                changed |= fits;
            }
        }
        for kept in self.kept.values_mut() {
            if matches!(kept.picture, Picture::Loading { since } if now - since >= ANSWER_SECONDS) {
                kept.picture = Picture::Failed;
            }
        }
        if self.turned_away && self.loading() < AT_ONCE {
            self.turned_away = false;
            changed = true;
        }
        changed
    }
}

impl AppState {
    pub fn drawing(&self) {
        self.pictures.0.borrow_mut().drawn = true;
    }

    pub fn pictures(&self) -> impl Fn(&str) -> Option<Image> + use<> {
        let (shelf, backend) = (self.pictures.0.clone(), self.backend.clone());
        move |url| if url.starts_with("https://") { shelf.borrow_mut().show(backend.as_ref(), url) } else { None }
    }
}

pub(crate) fn picture_arrived(state: &mut AppState, url: &str, result: Result<Vec<u8>, String>) {
    state.pictures.0.borrow_mut().arrived(state.waker.as_ref(), url, result);
}

pub(crate) fn follow_pictures(state: &mut AppState, now: f64) -> bool {
    state.pictures.0.borrow_mut().follow(now)
}
