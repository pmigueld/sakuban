use std::collections::BTreeMap;
use std::rc::Rc;

use rune::{Color, El, Image, LinkPaint, Span, TextStyle, Tx, col};
use rune_kit::{Markdown, MarkdownStyle, MissingImage};
use sakuban_core::{LinkTarget, ResolvedLink, SpecWorkspace, code_spans, fenced_lines, to_link_target, wiki_links};

use crate::backend::HostRequest;
use crate::state::AppState;
use crate::theme::Look;

const WIKI: &str = "sakuban-link:";

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Prose {
    #[default]
    Card,
    Note,
    Compact,
    Document,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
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
type Follow = fn(&mut AppState, &str, &mut Tx);
type Pictures = Rc<dyn Fn(&str) -> Option<Image>>;

#[derive(Clone, Copy)]
enum Shape {
    Blocks(Prose),
    Line(TextStyle),
}

#[must_use]
pub struct MarkdownView<'a> {
    look: &'static Look,
    key: String,
    source: String,
    shape: Shape,
    ink: Color,
    first_heading: u8,
    italic: bool,
    selectable: bool,
    resolve: Option<Resolve<'a>>,
    follow: Option<Follow>,
    pictures: Option<Pictures>,
}

pub fn markdown<'a>(look: &'static Look, key: impl Into<String>, source: impl Into<String>, size: Prose) -> MarkdownView<'a> {
    MarkdownView {
        look,
        key: key.into(),
        source: source.into(),
        shape: Shape::Blocks(size),
        ink: look.color.ink,
        first_heading: 1,
        italic: false,
        selectable: false,
        resolve: None,
        follow: None,
        pictures: None,
    }
}

pub fn markdown_line<'a>(look: &'static Look, key: impl Into<String>, source: &str, font: TextStyle) -> MarkdownView<'a> {
    MarkdownView { shape: Shape::Line(font), ..markdown(look, key, as_one_line(source), Prose::default()) }
}

fn as_one_line(source: &str) -> String {
    let source = source.split_whitespace().collect::<Vec<_>>().join(" ");
    let digits = source.bytes().take_while(u8::is_ascii_digit).count();
    let at = match source.as_bytes().get(digits) {
        Some(b'.' | b')') if digits > 0 => digits,
        Some(b'#' | b'>' | b'-' | b'+' | b'*' | b'=' | b'~' | b'`' | b'|') if digits == 0 && starts_a_block(&source) => 0,
        _ => return source,
    };
    format!("{}\\{}", &source[..at], &source[at..])
}

fn starts_a_block(source: &str) -> bool {
    let first = source.split(' ').next().unwrap_or_default();
    let only = |mark: char| first.chars().all(|char| char == mark);
    first.starts_with(['>', '|'])
        || only('#')
        || matches!(first, "-" | "+" | "*")
        || (first.len() >= 3 && ['-', '*', '='].into_iter().any(only))
        || first.starts_with("```")
        || first.starts_with("~~~")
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
        out.push(if fenced || !line.contains("[[") { line.to_owned() } else { line_with_links(line, &mut resolve, &mut found) });
    }
    (out.join("\n"), found)
}

fn line_with_links(line: &str, resolve: &mut impl FnMut(&LinkTarget) -> Linked, found: &mut Vec<Linked>) -> String {
    let mut written = String::with_capacity(line.len() + 32);
    let mut code = code_spans(line);
    let mut kept = 0;
    let mut from = 0;
    while let Some(link) = wiki_links(&line[from..]).next() {
        let (start, end) = (from + link.range.start, from + link.range.end);
        if let Some(span) = code.iter().find(|span| span.start < start && start < span.end) {
            from = span.end;
            continue;
        }
        if code.iter().any(|span| (start..end).contains(&span.start)) {
            code = code_spans(&line[end..]).into_iter().map(|span| span.start + end..span.end + end).collect();
        }
        from = end;
        let Some(target) = to_link_target(Some(link.chapter), link.section, link.label) else { continue };
        let linked = resolve(&target);
        let shown = match (&target.label, &linked) {
            (Some(label), _) => label.clone(),
            (None, Linked::To { title: Some(title), .. }) => title.clone(),
            (None, _) => as_written(&target),
        };
        written.push_str(&line[kept..start]);
        written.push('[');
        for char in shown.chars() {
            if matches!(char, '\\' | '[' | ']') {
                written.push('\\');
            }
            written.push(char);
        }
        written.push_str(&format!("]({WIKI}{})", found.len()));
        found.push(linked);
        kept = end;
    }
    written.push_str(&line[kept..]);
    written
}

fn as_written(target: &LinkTarget) -> String {
    let section = target.section_id.as_ref().map(|id| format!("#{id}")).unwrap_or_default();
    format!("{}{section}", target.chapter.as_deref().unwrap_or_default())
}

fn anchors(source: &str, resolve: impl Fn(&LinkTarget) -> Linked) -> BTreeMap<String, Linked> {
    let ends = |char: char| char.is_whitespace() || matches!(char, ')' | '>');
    let starts = source.match_indices("(#").chain(source.match_indices("<#")).chain(source.match_indices(": #"));
    let ids = starts.filter_map(|(at, mark)| source[at + mark.len()..].split(ends).next());
    ids.filter_map(|id| Some((format!("#{id}"), resolve(&to_link_target(None, Some(id), None)?)))).collect()
}

fn opens_outside(href: &str) -> bool {
    let scheme = |name: &str| href.get(..name.len()).is_some_and(|start| start.eq_ignore_ascii_case(name));
    scheme("https://") || scheme("http://")
}

struct Links {
    written: Vec<Linked>,
    anchors: BTreeMap<String, Linked>,
}

impl Links {
    fn at(&self, href: &str) -> Option<&Linked> {
        match href.strip_prefix(WIKI) {
            Some(at) => at.parse::<usize>().ok().and_then(|at| self.written.get(at)),
            None => self.anchors.get(href),
        }
    }
}

impl<'a> MarkdownView<'a> {
    pub fn first_heading(self, first_heading: u8) -> Self {
        Self { first_heading: first_heading.clamp(1, 6), ..self }
    }

    pub fn ink(self, ink: Color) -> Self {
        Self { ink, ..self }
    }

    pub fn italic(self) -> Self {
        Self { italic: true, ..self }
    }

    pub fn selectable(self, selectable: bool) -> Self {
        Self { selectable, ..self }
    }

    pub fn links(self, resolve: impl Fn(&LinkTarget) -> Linked + 'a) -> Self {
        Self { resolve: Some(Box::new(resolve)), ..self }
    }

    pub fn on_link(self, follow: fn(&mut AppState, &str, &mut Tx)) -> Self {
        Self { follow: Some(follow), ..self }
    }

    pub fn pictures(self, pictures: impl Fn(&str) -> Option<Image> + 'static) -> Self {
        Self { pictures: Some(Rc::new(pictures)), ..self }
    }

    pub fn el(self) -> El {
        if self.source.trim().is_empty() {
            return col().key(self.key);
        }
        let look = self.look;
        let c = &look.color;
        let (source, links) = match &self.resolve {
            Some(resolve) => {
                let (source, written) = with_links(&self.source, resolve);
                let anchors = anchors(&source, resolve);
                (source, Links { written, anchors })
            }
            None => (self.source, Links { written: Vec::new(), anchors: BTreeMap::new() }),
        };
        let links = Rc::new(links);
        let shown_as = (&links.written, &links.anchors);
        let [allowed, styled, helped, followed] = [(); 4].map(|()| Rc::clone(&links));
        let (follow, pictures) = (self.follow, self.pictures);
        let (accent, line, broken) = (c.accent_ink, c.accent, c.bad);
        Markdown::new(source)
            .key(self.key)
            .html_as_text(true)
            .selectable(self.selectable)
            .autolink(true)
            .heading_level_offset(self.first_heading - 1)
            .missing_image(MissingImage::AltText)
            .images(move |source| pictures.as_ref().filter(|_| source.starts_with("https://")).and_then(|pictures| pictures(source)))
            .link_targets(move |href| opens_outside(href) || allowed.at(href).is_some())
            .link_style(move |href| match styled.at(href) {
                Some(Linked::Broken(_)) => Some((Span::default().color(broken).underline(broken.alpha(0.55)), LinkPaint::new().color(broken))),
                _ => Some((Span::default().color(accent).underline(line.alpha(0.4)), LinkPaint::new().color(accent).underline(line))),
            })
            .link_help_key(shown_as)
            .on_link_key((shown_as, follow.map(|follow| follow as usize)))
            .link_help(move |href| {
                helped.at(href).map(|linked| match linked {
                    Linked::To { help, .. } => help.clone(),
                    Linked::Broken(why) => why.clone(),
                })
            })
            .on_link_tx(move |state: &mut AppState, href: &str, tx: &mut Tx| match followed.at(href) {
                Some(Linked::To { reference: Some(reference), .. }) => {
                    if let Some(follow) = follow {
                        follow(state, reference, tx);
                    }
                }
                Some(_) => {}
                None if opens_outside(href) => state.backend.host(HostRequest::OpenLink(href.to_owned())),
                None => {}
            })
            .render(&match self.shape {
                Shape::Blocks(size) if self.italic => style(look, size, self.ink).body_font(body_font(look, size).italic()),
                Shape::Blocks(size) => style(look, size, self.ink),
                Shape::Line(font) => line_style(look, font, self.ink),
            })
    }
}

fn line_style(look: &Look, font: TextStyle, ink: Color) -> MarkdownStyle {
    style(look, Prose::Card, ink).body_font(font).paragraph_margin(0.0, 0.0)
}

fn body_font(look: &Look, size: Prose) -> TextStyle {
    match size {
        Prose::Card => look.text.card,
        Prose::Note => TextStyle { line_height: 21.0, ..look.text.card },
        Prose::Compact => TextStyle { size: 14.4, line_height: 23.04, ..look.text.document },
        Prose::Document => look.text.document,
    }
}

fn style(look: &Look, size: Prose, ink: Color) -> MarkdownStyle {
    let c = &look.color;
    let body = body_font(look, size);
    let em = body.size;
    let (code, block, edge) = if size == Prose::Card { (ink.alpha(0.09), ink.alpha(0.06), ink.alpha(0.14)) } else { (c.code_bg, c.code_bg, c.rule) };
    let base = MarkdownStyle::from_kit(&look.kit)
        .body_font(body)
        .text(ink)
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
        .heading_color(ink)
        .inline_code_bg(code)
        .inline_code_text(ink)
        .inline_code_font(0.82, 400.0)
        .shortcut_keycaps(false)
        .code_block(block, edge)
        .code_block_text(ink)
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
