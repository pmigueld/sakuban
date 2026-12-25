use std::rc::Rc;

use rune::{El, Tx, text};
use rune_kit::{Markdown, MarkdownStyle};

use crate::state::AppState;
use crate::theme::Look;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Prose {
    #[default]
    Card,
    Document,
}

type Follow = Rc<dyn Fn(&mut AppState, &str, &mut Tx)>;

#[must_use]
pub struct MarkdownView {
    look: &'static Look,
    key: String,
    source: String,
    size: Prose,
    first_heading: u8,
    on_link: Option<Follow>,
}

pub fn markdown(look: &'static Look, key: impl Into<String>, source: impl Into<String>, size: Prose) -> MarkdownView {
    MarkdownView { look, key: key.into(), source: source.into(), size, first_heading: 1, on_link: None }
}

impl MarkdownView {
    pub fn first_heading(self, first_heading: u8) -> Self {
        Self { first_heading: first_heading.clamp(1, 6), ..self }
    }

    pub fn on_link(self, follow: impl Fn(&mut AppState, &str, &mut Tx) + 'static) -> Self {
        Self { on_link: Some(Rc::new(follow)), ..self }
    }

    pub fn el(self) -> El {
        if self.source.trim().is_empty() {
            return text("");
        }
        let look = self.look;
        let mut kit = look.kit.clone();
        kit.ty.body = if self.size == Prose::Card { look.text.card } else { look.text.document };
        let style = (self.first_heading..=6)
            .fold(MarkdownStyle::from_kit(&kit), |style, level| style.heading_font(level + 1 - self.first_heading, look.text.headings[usize::from(level) - 1]));
        let follow = self.on_link;
        Markdown::new(self.source)
            .key(self.key)
            .html_as_text(true)
            .autolink(true)
            .on_link_tx(move |state: &mut AppState, href: &str, tx: &mut Tx| {
                if let Some(follow) = &follow {
                    follow(state, href, tx);
                }
            })
            .render(&style)
    }
}
