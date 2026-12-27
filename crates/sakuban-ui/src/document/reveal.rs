use rune::{ScrollGlide, Tx};

use crate::state::AppState;

pub(super) const DOCUMENT: &str = "document";
pub const READING_LINE: f32 = 72.0;
const IN_SIGHT: f32 = 0.6;
const NEAR: f32 = 1.5;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Need {
    AtReadingLine,
    InSight,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub enum Reveal {
    #[default]
    Resting,
    Asked {
        key: String,
        need: Need,
    },
    Measuring {
        key: String,
        need: Need,
    },
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Place {
    pub top: f32,
    pub height: f32,
    pub view: f32,
}

#[derive(Clone, Debug, PartialEq)]
pub enum RevealEvent {
    Ask { key: String, need: Need },
    Drawn,
    Measured(Option<Place>),
}

#[derive(Clone, Debug, PartialEq)]
pub enum RevealEffect {
    Measure { key: String },
    Jump { key: String },
    Glide { by: f32 },
}

impl Reveal {
    pub fn on(&mut self, event: RevealEvent) -> Option<RevealEffect> {
        match (std::mem::take(self), event) {
            (_, RevealEvent::Ask { key, need }) => {
                *self = Self::Asked { key, need };
                None
            }
            (Self::Asked { key, need }, RevealEvent::Drawn) => {
                *self = Self::Measuring { key: key.clone(), need };
                Some(RevealEffect::Measure { key })
            }
            (Self::Measuring { key, need }, RevealEvent::Measured(place)) => Some(match place {
                None => RevealEffect::Jump { key },
                Some(Place { top, height, view }) => {
                    let settled = match need {
                        Need::AtReadingLine => (0.0..view * IN_SIGHT).contains(&top),
                        Need::InSight => top < view && top + height > 0.0,
                    };
                    match settled {
                        true => return None,
                        false if top.abs() < view * NEAR => RevealEffect::Glide { by: top - READING_LINE },
                        false => RevealEffect::Jump { key },
                    }
                }
            }),
            (was, _) => {
                *self = was;
                None
            }
        }
    }
}

pub(super) fn tell(state: &mut AppState, tx: &mut Tx, event: RevealEvent) {
    match state.document_ui.reveal.on(event) {
        Some(RevealEffect::Measure { key }) => measure(tx, key),
        Some(RevealEffect::Jump { key }) => tx.scroll_key_to(key, READING_LINE),
        Some(RevealEffect::Glide { by }) => tx.read_scroll_offset(DOCUMENT, move |_: &mut AppState, at, tx| {
            if let Some(at) = at {
                tx.scroll_to_glide(DOCUMENT, 0.0, (at.offset[1] + by).clamp(0.0, at.max[1]), ScrollGlide::new());
            }
        }),
        None => {}
    }
}

fn measure(tx: &mut Tx, key: String) {
    tx.read_layout(DOCUMENT, move |_: &mut AppState, view, tx| {
        tx.read_layout(key, move |state: &mut AppState, row, tx| {
            let place = view.zip(row).map(|([_, top, _, view], [_, y, _, height])| Place { top: y - top, height, view });
            tell(state, tx, RevealEvent::Measured(place));
        });
    });
}
