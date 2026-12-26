use super::*;
use rune::{GrowthSpec, TextStyle};
use sakuban_core::{Reply, Request, Run, RunEvent, RunEventKind as Kind};
use store::{Resource, Shown};

const SHOWN: usize = 4096;
const ESTIMATE: f32 = 26.;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Line {
    Stored(usize),
    Live(usize),
}

pub fn merge_log(stored: &[RunEvent], live: &[RunEvent]) -> Vec<Line> {
    let mut out = Vec::with_capacity(stored.len().max(live.len()));
    let (mut a, mut b) = (0, 0);
    while a < stored.len() || b < live.len() {
        let (kept, fresh) = (stored.get(a).map(|e| e.seq), live.get(b).map(|e| e.seq));
        if fresh.is_none() || kept.is_some_and(|kept| fresh.is_some_and(|fresh| kept < fresh)) {
            out.push(Line::Stored(a));
            a += 1;
        } else {
            out.push(Line::Live(b));
            b += 1;
            a += usize::from(kept == fresh);
        }
    }
    out
}

#[derive(Default)]
pub(super) struct Log {
    events: Resource<Vec<RunEvent>>,
    tail: Vec<RunEvent>,
    lines: Vec<Line>,
    read: Option<(usize, usize)>,
    generation: u64,
}

impl Log {
    pub fn forget(&mut self) {
        self.tail.clear();
        self.lines.clear();
        self.read = None;
        self.generation += 1;
    }

    fn stored(&self) -> &[RunEvent] {
        match self.events.shown(self.events.key()) {
            Shown::Ready(v) | Shown::Refreshing(v) | Shown::Failed { data: Some(v), .. } => v,
            _ => &[],
        }
    }

    fn event(&self, at: usize) -> Option<&RunEvent> {
        match *self.lines.get(at)? {
            Line::Stored(at) => self.stored().get(at),
            Line::Live(at) => self.tail.get(at),
        }
    }

    fn numbered(&self, seq: u64) -> Option<&RunEvent> {
        self.tail.iter().chain(self.stored()).find(|e| e.seq == seq)
    }

    fn sync(&mut self, active: bool, live: Option<&[RunEvent]>) -> bool {
        let known = self.tail.len();
        let finished = !active && matches!(self.events.shown(self.events.key()), Shown::Ready(_));
        match live {
            Some(live) => {
                if live.len() < known {
                    self.tail.clear();
                }
                self.tail.extend_from_slice(&live[self.tail.len()..]);
            }
            None if finished => self.tail.clear(),
            None => {}
        }
        let stored = self.stored();
        let read = Some((stored.as_ptr() as usize, stored.len()));
        if read == self.read && self.tail.len() == known {
            return false;
        }
        let last = self.lines.len().checked_sub(1).and_then(|at| self.event(at)).map(|e| e.seq);
        let follows = self.tail.get(known).is_some_and(|e| last.is_none_or(|last| last < e.seq));
        if read == self.read && follows {
            self.lines.extend((known..self.tail.len()).map(Line::Live));
        } else {
            self.lines = merge_log(self.stored(), &self.tail);
            self.generation += 1;
        }
        self.read = read;
        true
    }
}

pub(super) fn follow(s: &mut AppState, t: &mut Tx, run: &Run) -> bool {
    let revision = format!("{:?}:{}", run.status, s.runs_read);
    let asked = store::follow_resource(
        s,
        t,
        |s| &mut s.margin_ui.detail.log.events,
        &run.id,
        &revision,
        || Request::RunEvents { id: run.id.clone() },
        |r| if let Reply::Events(v) = r { Some(v) } else { None },
    );
    let live = s.live_events.get(&run.id).map(Vec::as_slice);
    s.margin_ui.detail.log.sync(run.is_active(), live) | asked
}

fn kind(e: &RunEvent) -> &str {
    match e.kind {
        Kind::Status => "status",
        Kind::Text => "text",
        Kind::Thinking => "thinking",
        Kind::Tool => e.tool.as_deref().unwrap_or("tool"),
        Kind::ToolResult => "result",
        Kind::Stderr => "stderr",
        Kind::Error => "error",
    }
}

fn draw(l: L, s: &AppState, at: usize) -> El {
    let c = &l.color;
    let Some(e) = s.margin_ui.detail.log.event(at) else { return col() };
    let failed = matches!(e.kind, Kind::Error | Kind::Stderr) || e.is_error == Some(true);
    let (font, ink) = if e.kind == Kind::Text { (TextStyle { size: 12.5, line_height: 18.75, ..l.text.ui }, c.ink) } else { (l.text.code, c.ink_2) };
    let cut = e.text.floor_char_boundary(SHOWN.min(e.text.len()));
    let mut words = text(e.text[..cut].to_owned()).font(font).color(if failed { c.bad } else { ink }).wrap().wrap_anywhere().selectable(true).w_full();
    if let Some(detail) = &e.detail {
        words = words.help(detail.chars().take(2000).collect::<String>());
    }
    let mut body = col().grow(1.).shrink().min_w(0.).gap(4.).child(words);
    if cut < e.text.len() {
        let seq = e.seq;
        body = body.child(
            kit::button(l, format!("log-copy-{seq}"), format!("Copy the whole line, {} KB", e.text.len().div_ceil(1024)))
                .icon(&kit::icons::COPY)
                .small()
                .on_press(move |s, t| {
                    if let Some(e) = s.margin_ui.detail.log.numbered(seq) {
                        t.copy(e.text.clone());
                    }
                })
                .el(),
        );
    }
    let name = TextStyle { size: 10., line_height: 15., ..l.text.code }.tracking(0.5);
    row()
        .w_full()
        .items_start()
        .gap(8.)
        .py(3.2)
        .border_sides([0., 0., 1., 0.], c.rule.alpha(0.6))
        .child(text(kind(e).to_owned()).font(name).color(c.ink_3).text_case(rune::TextCase::Uppercase).truncate().w(73.6).pt(2.4))
        .child(body)
}

pub(super) fn body(l: L, s: &AppState, r: &Run) -> El {
    let log = &s.margin_ui.detail.log;
    let shown = log.events.shown(&r.id);
    let failure = if let Shown::Failed { error, .. } = shown { Some(note(l, format!("The log could not be read: {error}")).color(l.color.bad)) } else { None };
    let count = log.lines.len();
    if count == 0 {
        return failure.unwrap_or_else(|| {
            note(
                l,
                match shown {
                    Shown::Loading => "Loading the log…",
                    _ if r.is_active() => "Waiting for the agent…",
                    _ => "The agent produced no output.",
                },
            )
        });
    }
    let rows = col()
        .key("detail-log")
        .role("log")
        .label("Log")
        .w_full()
        .growth(GrowthSpec::default())
        .instant_changes()
        .selection_group(true)
        .virtual_rows(
            count,
            ESTIMATE,
            |s: &AppState, at| s.margin_ui.detail.log.event(at).map_or_else(|| format!("gone-{at}"), |e| format!("event-{}", e.seq)).into(),
            move |s: &AppState, at| draw(l, s, at),
        )
        .virtual_rows_version(log.generation)
        .virtual_rows_append_only();
    col().w_full().gap(6.).children(failure).child(rows)
}
