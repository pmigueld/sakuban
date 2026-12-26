use rune::{Color, El, GridTrack, TextStyle, col, row, text};
use sakuban_core::{Run, RunVerdict, TokenCounts};

use crate::kit::{Status, icons, meter, status_dot};
use crate::store::{CheckState, check_state, ending_label, format_cost, format_exact, format_tokens};
use crate::theme::Look;

pub fn run_status(look: &'static Look, run: &Run) -> El {
    let c = &look.color;
    let status = Status::from(run.status);
    let font = TextStyle { size: 12.0, line_height: 18.0, ..look.text.ui };
    row()
        .center_y()
        .gap(6.0)
        .child(status_dot(look, status))
        .child(text(status.name()).font(font).color(c.ink_2))
        .children(ending_label(run).map(|ending| text(format!("· {ending}")).font(font).color(c.ink_3)))
}

pub fn lines_changed(look: &'static Look, font: TextStyle, none: Color, added: u64, removed: u64) -> El {
    let c = &look.color;
    let figure = |sign: char, count: u64, ink| text(format!("{sign}{count}")).font(font).color(if count > 0 { ink } else { none });
    row().gap(6.0).child(figure('+', added, c.ok)).child(figure('−', removed, c.bad))
}

pub fn check_word(look: &'static Look, run: &Run) -> Option<El> {
    let c = &look.color;
    let (word, ink) = match check_state(run) {
        CheckState::None => return None,
        CheckState::Running => ("Checking…", c.ink_3),
        CheckState::Passed => ("Check passed", c.ok),
        CheckState::Failed => ("Check failed", c.bad),
    };
    Some(text(word).font(look.text.small).color(ink))
}

pub fn verdict_word(look: &'static Look, verdict: RunVerdict) -> El {
    let c = &look.color;
    let (glyph, word, ink) = match verdict {
        RunVerdict::Adopted => (&icons::THUMBS_UP, "Adopted", c.ok),
        RunVerdict::Rejected => (&icons::THUMBS_DOWN, "Rejected", c.bad),
    };
    row()
        .center_y()
        .gap(4.0)
        .child(rune::icon(glyph, 12.0).color(ink).a11y_hidden())
        .child(text(word).font(TextStyle { size: 12.0, ..look.text.ui }).color(c.ink_2))
}

pub struct Figure {
    pub label: &'static str,
    pub hint: &'static str,
    pub of: fn(&TokenCounts) -> Option<u64>,
}

pub const FIGURES: [Figure; 4] = [
    Figure { label: "Input", hint: "Uncached tokens sent to the model", of: |counts| counts.input_tokens },
    Figure { label: "Output", hint: "Tokens the model produced", of: |counts| counts.output_tokens },
    Figure { label: "Cache read", hint: "Input tokens served from the prompt cache", of: |counts| counts.cache_read_tokens },
    Figure { label: "Cache write", hint: "Input tokens written to the prompt cache", of: |counts| counts.cache_write_tokens },
];

pub fn token_figures(look: &'static Look, usage: &TokenCounts) -> El {
    let c = &look.color;
    let name = TextStyle { size: 10.0, line_height: 15.0, weight: 600.0, ..look.text.label }.tracking(0.6);
    row().w_full().equal_columns(4).gap(8.0).children(FIGURES.iter().map(|figure| {
        let value = (figure.of)(usage);
        col()
            .min_w(0.0)
            .help(format!("{}: {}", figure.hint, format_exact(value)))
            .child(text(figure.label).font(name).color(c.ink_3).text_case(rune::TextCase::Uppercase).truncate())
            .child(text(format_tokens(value)).font(look.text.figure).color(if value.is_some() { c.ink } else { c.ink_3 }))
    }))
}

pub fn token_meters(look: &'static Look, key: &str, usage: &TokenCounts, peak: &TokenCounts) -> El {
    let c = &look.color;
    let name = TextStyle { size: 11.0, line_height: 16.5, ..look.text.ui };
    let number = TextStyle { size: 12.5, line_height: 18.75, ..look.text.figure };
    let half = GridTrack::fr(1.0);
    rune::el().w_full().grid_columns(&[half, half]).gap(10.0).children(FIGURES.iter().enumerate().map(|(at, figure)| {
        let value = (figure.of)(usage);
        let most = (figure.of)(peak).unwrap_or(0);
        let shown = value.filter(|_| most > 0);
        col()
            .min_w(0.0)
            .gap(3.2)
            .help(format!("{}: {}", figure.hint, format_exact(value)))
            .child(text(figure.label).font(name).color(c.ink_3))
            .child(text(format_tokens(value)).font(number).color(if value.is_some() { c.ink } else { c.ink_3 }))
            .children(shown.map(|value| meter(look, format!("{key}-meter-{at}"), format!("{} tokens", figure.label), value as f32, most as f32)))
    }))
}

pub fn token_line(look: &'static Look, usage: &TokenCounts) -> El {
    let c = &look.color;
    if usage.input_tokens.is_none() && usage.output_tokens.is_none() {
        return text("Tokens not reported").font(look.text.small).color(c.ink_3);
    }
    let font = TextStyle { size: 11.5, line_height: 17.0, ..look.text.figure };
    let piece = |shown: String, help: String| text(shown).font(font).color(c.ink_2).help(help);
    let dot = || text(" · ").font(font).color(c.ink_3).a11y_hidden();
    row()
        .flex_wrap()
        .child(piece(format!("in {}", format_tokens(usage.input_tokens)), format!("Input: {}", format_exact(usage.input_tokens))))
        .child(dot())
        .child(piece(format!("out {}", format_tokens(usage.output_tokens)), format!("Output: {}", format_exact(usage.output_tokens))))
        .child(dot())
        .child(piece(
            format!("cache {} read, {} written", format_tokens(usage.cache_read_tokens), format_tokens(usage.cache_write_tokens)),
            format!("Cache read: {}. Cache write: {}", format_exact(usage.cache_read_tokens), format_exact(usage.cache_write_tokens)),
        ))
}

pub fn cost_label(run: &Run) -> String {
    if run.usage.counts.cost_usd.is_none() {
        return "—".into();
    }
    format!("{}{}", format_cost(run.usage.counts.cost_usd), if run.usage.cost_is_estimate { " est." } else { "" })
}
