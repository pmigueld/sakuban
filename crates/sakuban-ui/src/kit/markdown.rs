use std::rc::Rc;

use rune::{El, LinkPaint, Span, TextStyle, Tx, col};
use rune_kit::{Markdown, MarkdownStyle};
use sakuban_core::{LinkTarget, ResolvedLink, SpecWorkspace, code_spans, fenced_lines, to_link_target, wiki_links};

use crate::backend::HostRequest;
use crate::state::AppState;
use crate::theme::Look;

const WIKI: &str = "sakuban-link:";

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Prose {
    #[default]
    Card,
    Compact,
    Document,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Linked {
    To { reference: Option<String>, title: Option<String>, help: String },
    Broken(String),
}

impl Linked {
    pub fn in_spec(spec: &SpecWorkspace, chapter_key: &str, target: &LinkTarget) -> Self {
        match spec.resolve_link(chapter_key, target) {
            ResolvedLink::Section { reference, .. } => {
                Self::To { title: spec.section(&reference).map(|section| section.title.clone()), help: reference.clone(), reference: Some(reference) }
            }
            ResolvedLink::Chapter { chapter_key } => {
                let chapter = spec.chapter(&chapter_key);
                Self::To {
                    reference: chapter.and_then(|chapter| chapter.sections.first()).map(|section| section.reference.clone()),
                    title: chapter.map(|chapter| chapter.title.clone()),
                    help: format!("Chapter {chapter_key}"),
                }
            }
            ResolvedLink::Ambiguous { candidates } => {
                Self::Broken(format!("This link could mean {} sections: {}. Name the chapter to choose one.", candidates.len(), candidates.join(", ")))
            }
            ResolvedLink::Broken => Self::Broken("This link does not point at any section or chapter.".into()),
        }
    }
}

type Resolve<'a> = Box<dyn Fn(&LinkTarget) -> Linked + 'a>;
type Follow = Rc<dyn Fn(&mut AppState, &str, &mut Tx)>;

#[must_use]
pub struct MarkdownView<'a> {
    look: &'static Look,
    key: String,
    source: String,
    size: Prose,
    first_heading: u8,
    resolve: Option<Resolve<'a>>,
    follow: Option<Follow>,
}

pub fn markdown<'a>(look: &'static Look, key: impl Into<String>, source: impl Into<String>, size: Prose) -> MarkdownView<'a> {
    MarkdownView { look, key: key.into(), source: source.into(), size, first_heading: 1, resolve: None, follow: None }
}

pub fn with_links(source: &str, mut resolve: impl FnMut(&LinkTarget) -> Linked) -> (String, Vec<Linked>) {
    if !source.contains("[[") {
        return (source.to_owned(), Vec::new());
    }
    let lines: Vec<&str> = source.split('\n').collect();
    let fenced = fenced_lines(&lines, 0);
    let mut found = Vec::new();
    let mut out = Vec::with_capacity(lines.len());
    for (line, fenced) in lines.into_iter().zip(fenced) {
        if fenced || !line.contains("[[") {
            out.push(line.to_owned());
            continue;
        }
        let code = code_spans(line);
        let mut written = String::with_capacity(line.len() + 32);
        let mut from = 0;
        for link in wiki_links(line) {
            let inside_code = code.iter().any(|span| span.start < link.range.end && link.range.start < span.end);
            let Some(target) = to_link_target(Some(link.chapter), link.section, link.label).filter(|_| !inside_code) else { continue };
            let linked = resolve(&target);
            let named = match &linked {
                Linked::To { title, .. } => title.clone(),
                Linked::Broken(_) => None,
            };
            let shown = target.label.clone().or(named).unwrap_or_else(|| line[link.range.start + 2..link.range.end - 2].trim().to_owned());
            written.push_str(&line[from..link.range.start]);
            written.push('[');
            for char in shown.chars() {
                if matches!(char, '\\' | '[' | ']') {
                    written.push('\\');
                }
                written.push(char);
            }
            written.push_str(&format!("]({WIKI}{})", found.len()));
            found.push(linked);
            from = link.range.end;
        }
        written.push_str(&line[from..]);
        out.push(written);
    }
    (out.join("\n"), found)
}

fn opens_outside(href: &str) -> bool {
    let scheme = |name: &str| href.get(..name.len()).is_some_and(|start| start.eq_ignore_ascii_case(name));
    scheme("https://") || scheme("http://")
}

impl<'a> MarkdownView<'a> {
    pub fn first_heading(self, first_heading: u8) -> Self {
        Self { first_heading: first_heading.clamp(1, 6), ..self }
    }

    pub fn links(self, resolve: impl Fn(&LinkTarget) -> Linked + 'a) -> Self {
        Self { resolve: Some(Box::new(resolve)), ..self }
    }

    pub fn on_link(self, follow: impl Fn(&mut AppState, &str, &mut Tx) + 'static) -> Self {
        Self { follow: Some(Rc::new(follow)), ..self }
    }

    pub fn el(self) -> El {
        if self.source.trim().is_empty() {
            return col().key(self.key);
        }
        let look = self.look;
        let c = &look.color;
        let (source, links) = match &self.resolve {
            Some(resolve) => with_links(&self.source, resolve),
            None => (self.source, Vec::new()),
        };
        let links: Rc<[Linked]> = links.into();
        let at = |links: &[Linked], href: &str| href.strip_prefix(WIKI).and_then(|at| at.parse::<usize>().ok()).and_then(|at| links.get(at).cloned());
        let [styled, helped, followed] = [(); 3].map(|()| Rc::clone(&links));
        let follow = self.follow;
        let (accent, broken) = (c.accent_ink, c.bad);
        Markdown::new(source)
            .key(self.key)
            .html_as_text(true)
            .autolink(true)
            .heading_level_offset(self.first_heading - 1)
            .link_targets(|href| href.starts_with(WIKI) || href.starts_with('#') || opens_outside(href))
            .link_style(move |href| match at(&styled, href) {
                Some(Linked::Broken(_)) => Some((Span::default().color(broken), LinkPaint::new().color(broken).underline(broken.alpha(0.55)))),
                _ => Some((Span::default().color(accent), LinkPaint::new().color(accent).underline(accent.alpha(0.4)))),
            })
            .link_help(move |href| match at(&helped, href) {
                Some(Linked::Broken(why)) => Some(why),
                Some(Linked::To { help, .. }) => Some(help),
                None => None,
            })
            .on_link_tx(move |state: &mut AppState, href: &str, tx: &mut Tx| match at(&followed, href) {
                Some(Linked::To { reference: Some(reference), .. }) => {
                    if let Some(follow) = &follow {
                        follow(state, &reference, tx);
                    }
                }
                Some(_) => {}
                None if opens_outside(href) => state.backend.host(HostRequest::OpenLink(href.to_owned())),
                None => {
                    if let (Some(follow), Some(reference)) = (&follow, href.strip_prefix('#')) {
                        follow(state, reference, tx);
                    }
                }
            })
            .render(&style(look, self.size))
    }
}

fn style(look: &Look, size: Prose) -> MarkdownStyle {
    let c = &look.color;
    let body = match size {
        Prose::Card => look.text.card,
        Prose::Compact => TextStyle { size: 14.4, line_height: 23.04, ..look.text.document },
        Prose::Document => look.text.document,
    };
    let em = body.size;
    let base = MarkdownStyle::from_kit(&look.kit)
        .body_font(body)
        .text(c.ink)
        .muted(c.ink_2)
        .link(c.accent_ink)
        .link_underline(c.accent.alpha(0.4))
        .paragraph_margin(0.7 * em, 0.7 * em)
        .strong_weight(650.0)
        .list(1.5 * em, 0.25 * em)
        .list_margin(0.7 * em, 0.7 * em)
        .quote(c.rule_strong, 2.0, 1.1 * em, c.ink_2)
        .quote_margin(em, em)
        .rule(c.rule)
        .rule_margin(2.0 * em, 2.0 * em)
        .image_margin(em, em)
        .heading_color(c.ink)
        .inline_code_bg(c.code_bg)
        .inline_code_text(c.ink)
        .inline_code_font(0.82, 400.0)
        .shortcut_keycaps(false)
        .code_block(c.code_bg, c.rule)
        .code_block_text(c.ink)
        .code_block_font(TextStyle { size: 12.8, line_height: 20.48, ..look.text.code })
        .code_block_padding(16.0, 13.6)
        .code_block_radius(look.radius.control)
        .code_margin(em, em)
        .table_font(TextStyle { size: 13.76, line_height: 20.64, ..look.text.ui })
        .table(c.rule, rune::Color::TRANSPARENT)
        .table_outline(None)
        .table_rules(c.rule)
        .table_header_rule(c.rule_strong)
        .table_header_text(c.ink_3)
        .table_header_weight(600.0)
        .table_cell_padding(12.0, 8.0)
        .table_flush_left(true)
        .table_full_width(true)
        .table_margin(1.1 * em, 1.1 * em);
    (1..=6).fold(base, |style, level| {
        style.heading_font(level, TextStyle { weight: 600.0, line_height: em * 1.3, ..body }).heading_margin(level, 1.2 * em, 0.4 * em)
    })
}
