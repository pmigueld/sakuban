use std::collections::BTreeMap;

use rune::{El, TextEdit, Tx, col, el, row, text};

use super::*;
use crate::state::{AppState, NoticeKind};
use crate::store;
use crate::theme::{Look, Mode, PreferenceEvent};

pub type Scene = (&'static str, fn(&mut AppState));

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Page {
    #[default]
    Actions,
    Forms,
    Overlays,
    Facts,
    Structure,
    Prose,
    Document,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum Shown {
    #[default]
    List,
    Grid,
    Board,
}

pub(super) struct Gallery {
    page: Page,
    board: Shown,
    texts: BTreeMap<&'static str, TextEdit>,
    role: String,
    on: bool,
    ticked: bool,
    ratio: f32,
    searching: bool,
    sheet: bool,
    answer: &'static str,
}

const TEXTS: [(&str, &str); 11] = [
    ("empty", ""),
    ("name", "Ada Lovelace"),
    ("small-name", "Ada Lovelace"),
    ("mono-name", "Ada Lovelace"),
    ("locked-name", "Ada Lovelace"),
    ("handle", "Ada Lovelace"),
    ("email", "Ada Lovelace"),
    ("note", "First line\nSecond line"),
    ("empty-note", ""),
    ("sheet-name", "Ada Lovelace"),
    ("finder", ""),
];

impl Default for Gallery {
    fn default() -> Self {
        Self {
            page: Page::default(),
            board: Shown::default(),
            texts: TEXTS.iter().map(|(key, text)| (*key, TextEdit::new(*text))).collect(),
            role: "viewer".into(),
            on: false,
            ticked: true,
            ratio: 0.36,
            searching: false,
            sheet: false,
            answer: "Nothing chosen yet",
        }
    }
}

impl State {
    fn gallery(&mut self) -> &mut Gallery {
        self.gallery.get_or_insert_default()
    }
}

fn typed(key: &'static str) -> impl for<'s> Fn(&'s mut AppState) -> &'s mut TextEdit {
    move |state| state.kit_ui.gallery().texts.entry(key).or_default()
}

fn show(state: &mut AppState, page: Page, mode: Mode) {
    state.theme.preferences.on(PreferenceEvent::SetMode(mode));
    state.kit_ui.gallery().page = page;
}

fn asked(state: &mut AppState) {
    state.ask(
        Question::new("Delete this section?", "Its 3 subsections go with it. History keeps a copy.", "Delete", |state, _| {
            state.kit_ui.gallery().answer = "Deleted"
        })
        .danger(),
    );
}

macro_rules! scenes {
    ($($name:literal, $page:ident $(, $set:expr)?;)+) => {
        pub const SCENES: &[Scene] = &[$(
            (concat!("kit-", $name), |state| { show(state, Page::$page, Mode::Light); $(($set)(state);)? }),
            (concat!("kit-", $name, "-dark"), |state| { show(state, Page::$page, Mode::Dark); $(($set)(state);)? }),
        )+];
    };
}

scenes! {
    "actions", Actions;
    "forms", Forms;
    "select", Forms, |state: &mut AppState| state.open_popup("role");
    "overlays", Overlays, notices;
    "menu", Overlays, |state: &mut AppState| state.open_popup("section-menu");
    "submenu", Overlays, |state: &mut AppState| { state.open_popup("section-menu"); state.open_popup("section-menu/move"); };
    "popover", Overlays, |state: &mut AppState| state.open_popup("details");
    "dialog", Overlays, |state: &mut AppState| state.kit_ui.gallery().sheet = true;
    "confirm", Overlays, asked;
    "palette", Overlays, |state: &mut AppState| state.kit_ui.gallery().searching = true;
    "facts", Facts;
    "structure", Structure;
    "prose", Prose;
    "document", Document;
}

fn notices(state: &mut AppState) {
    for (id, kind, text) in [(1, NoticeKind::Info, "Project saved"), (2, NoticeKind::Error, "Couldn't reach the server")] {
        state.notices.push(crate::state::Notice { id, kind, text: text.into(), until: f64::INFINITY });
    }
}

pub(super) fn view(state: &AppState, look: &'static Look, gallery: &Gallery) -> El {
    let content = match gallery.page {
        Page::Actions => actions(look, gallery),
        Page::Forms => forms(state, look, gallery),
        Page::Overlays => overlays(state, look, gallery),
        Page::Facts => facts(state, look),
        Page::Structure => structure(state, look, gallery),
        Page::Prose => prose(look, Prose::Card),
        Page::Document => prose(look, Prose::Document),
    };
    col().key("gallery").w_full().grow(1.0).min_h(0.0).fill(look.color.page).padding(24.0).gap(20.0).child(content)
}

fn specimen(look: &Look, name: &str, parts: Vec<El>) -> El {
    col().w_full().gap(8.0).child(label(look, name)).child(row().w_full().flex_wrap().gap(10.0).center_y().children(parts))
}

fn page(parts: Vec<El>) -> El {
    col().w_full().gap(20.0).children(parts)
}

fn said(answer: &'static str) -> impl Fn(&mut AppState, &mut Tx) + 'static {
    move |state, _| state.kit_ui.gallery().answer = answer
}

fn boards() -> Vec<Choice<Shown>> {
    vec![choice(Shown::List, "List"), choice(Shown::Grid, "Grid"), choice(Shown::Board, "Board").tip("Show as a board")]
}

fn set_board(state: &mut AppState, board: Shown, _: &mut Tx) {
    state.kit_ui.gallery().board = board;
}

fn actions(look: &'static Look, gallery: &Gallery) -> El {
    let make = |key: &str, name: &str| button(look, key, name).on_press(said("Pressed"));
    page(vec![
        specimen(
            look,
            "Button",
            vec![
                make("plain", "Plain").el(),
                make("primary", "Primary").primary().el(),
                make("quiet", "Quiet").quiet().el(),
                make("danger", "Danger").danger().el(),
                make("delete", "Delete").variant(Variant::DangerFilled).el(),
                make("chip", "Chip").chip().icon(&icons::GIT_BRANCH).el(),
                make("with-icon", "Run agent").primary().icon(&icons::PLAY).el(),
            ],
        ),
        specimen(
            look,
            "Small, pressed and disabled",
            vec![
                make("small", "Small").small().el(),
                make("small-primary", "Small").small().primary().el(),
                make("quiet-pressed", "Pressed").quiet().pressed(true).el(),
                make("disabled", "Disabled").disabled(true).el(),
                make("disabled-primary", "Disabled").primary().disabled(true).el(),
            ],
        ),
        specimen(
            look,
            "Icon button",
            vec![
                icon_button(look, "bold", &icons::BOLD, "Bold").on_press(said("Bold")).el(),
                icon_button(look, "italic", &icons::ITALIC, "Italic").small().on_press(said("Italic")).el(),
                icon_button(look, "underline", &icons::UNDERLINE, "Underline").pressed(true).el(),
                icon_button(look, "close", &icons::X, "Close").tip("Close this panel").shortcut("Escape").el(),
                icon_button(look, "locked", &icons::PENCIL, "Edit").disabled(true).el(),
            ],
        ),
        specimen(
            look,
            "Toggle chip",
            vec![
                toggle_chip(look, "live", "Live", gallery.on).on_press(|state, _| state.kit_ui.gallery().on ^= true).el(),
                toggle_chip(look, "context", "Context", true).el(),
                toggle_chip(look, "locked-chip", "Disabled", false).disabled(true).el(),
            ],
        ),
        specimen(
            look,
            "Segmented",
            vec![
                segmented(look, "board", "View", boards(), Some(&gallery.board), Size::Medium, set_board),
                segmented(look, "small-board", "Small view", boards(), Some(&gallery.board), Size::Small, set_board),
                segmented(look, "no-board", "Nothing chosen", boards(), None, Size::Small, set_board),
            ],
        ),
        specimen(look, "Tabs", vec![tabs(look, "tabs", "Panels", boards(), &gallery.board, set_board)]),
        specimen(look, "Said", vec![value(look, gallery.answer).key("answer")]),
    ])
}

fn forms(state: &AppState, look: &'static Look, gallery: &Gallery) -> El {
    let wide = |field: El| col().w(196.0).child(field);
    let name = |key: &'static str, label: &str| text_field(look, key, label, &gallery.texts[key], typed(key));
    let area = |key: &'static str, label: &str| text_area(look, key, label, &gallery.texts[key], typed(key));
    let roles: Vec<(String, String)> = [("viewer", "Viewer"), ("editor", "Editor"), ("owner", "Owner")].map(|(id, name)| (id.into(), name.into())).to_vec();
    let role = |key, label, size, disabled| {
        let options = Options { key, label, options: &roles, value: &gallery.role, size, disabled };
        wide(select(look, state, options, |state, role, _| state.kit_ui.gallery().role = role.into()))
    };
    page(vec![
        specimen(
            look,
            "Text field",
            vec![
                wide(name("empty", "Empty").placeholder("Type a name").el()),
                wide(name("name", "Name").on_submit(said("Submitted")).on_escape(said("Escaped")).el()),
                wide(name("small-name", "Small").small().el()),
                wide(name("mono-name", "Mono").mono().el()),
                wide(name("locked-name", "Locked").disabled(true).el()),
            ],
        ),
        specimen(
            look,
            "Field with a description, and with an error",
            vec![
                wide(field(look, "Handle", name("handle", "Handle").el(), Some("Shown on your public profile."), None)),
                wide(field(look, "Email", name("email", "Email").invalid(true).el(), None, Some("Enter an email address."))),
            ],
        ),
        specimen(
            look,
            "Multi-line field that grows",
            vec![
                col().w(320.0).child(area("note", "Note").rows(2.0, 5.0).el()),
                col().w(320.0).child(area("empty-note", "Empty note").placeholder("Write a note").el()),
            ],
        ),
        specimen(
            look,
            "Select",
            vec![
                role("role", "Role", Size::Medium, false),
                role("small-role", "Small role", Size::Small, false),
                role("locked-role", "Locked role", Size::Medium, true),
            ],
        ),
        specimen(
            look,
            "Checkbox",
            vec![
                checkbox(look, "terms", "Accept terms", gallery.ticked, false, |state, on, _| state.kit_ui.gallery().ticked = on),
                checkbox(look, "updates", "Product updates", !gallery.ticked, false, |state, on, _| state.kit_ui.gallery().ticked = !on),
                checkbox(look, "alerts", "Security alerts", true, true, |_, _, _| {}),
                checkbox(look, "beta", "Beta access", false, true, |_, _, _| {}),
            ],
        ),
        specimen(
            look,
            "Switch",
            vec![
                switch(look, "digest", "Weekly digest", gallery.on, false, |state, on, _| state.kit_ui.gallery().on = on),
                switch(look, "mentions", "Mentions", !gallery.on, false, |state, on, _| state.kit_ui.gallery().on = !on),
                switch(look, "backups", "Encrypt backups", true, true, |_, _, _| {}),
                switch(look, "public", "Public profile", false, true, |_, _, _| {}),
            ],
        ),
        specimen(look, "Said", vec![value(look, gallery.answer).key("answer")]),
    ])
}

fn section_menu() -> Vec<Entry> {
    vec![
        item("rename", "Rename", said("Renamed")).icon(&icons::PENCIL).shortcut("F2").into(),
        item("copy", "Duplicate", said("Duplicated")).icon(&icons::COPY).into(),
        item("share", "Share", said("Shared")).icon(&icons::SHARE_2).disabled(true).into(),
        submenu("move", "Move", vec![item("up", "Up", said("Moved up")).into(), item("down", "Down", said("Moved down")).into()])
            .icon(&icons::CORNER_DOWN_RIGHT)
            .into(),
        Entry::Rule,
        section("Status"),
        item("ready", "Ready", said("Ready")).radio(true).into(),
        item("done", "Done", said("Done")).radio(false).into(),
        Entry::Rule,
        item("lit", "Light its context", said("Lit")).checked(true).into(),
        Entry::Rule,
        item("delete", "Delete", said("Deleted")).icon(&icons::TRASH_2).danger().into(),
    ]
}

fn overlays(state: &AppState, look: &'static Look, gallery: &Gallery) -> El {
    let more = icon_button(look, "section-more", &icons::ELLIPSIS, "More actions").lit(state.popup_open("section-menu")).el();
    let details = button(look, "details-button", "Details").trailing(rune::icon(&icons::CHEVRON_DOWN, 13.0).color(look.color.ink_3)).el();
    let mut parts = vec![
        specimen(
            look,
            "Menu and popover",
            vec![
                menu(look, state, "section-menu", more, Align::Start, section_menu()),
                popover(look, state, "details", "Details", details, Align::Start, |look| {
                    col()
                        .w(240.0)
                        .gap(6.0)
                        .child(text("Working copy").font(look.text.ui_strong))
                        .child(value(look, "main, 3 files changed"))
                        .child(button(look, "details-refresh", "Refresh").small().on_press(said("Refreshed")).el())
                }),
            ],
        ),
        specimen(
            look,
            "Dialog, confirmation and palette",
            vec![
                button(look, "open-sheet", "Open a dialog").on_press(|state, _| state.kit_ui.gallery().sheet = true).el(),
                button(look, "open-question", "Delete…").danger().on_press(|state, _| asked(state)).el(),
                button(look, "open-palette", "Go to…").on_press(|state, _| state.kit_ui.gallery().searching = true).el(),
                button(look, "open-notice", "Notify").on_press(|state, tx| store::notify(state, tx, NoticeKind::Info, "Project saved")).el(),
            ],
        ),
        specimen(look, "Tooltip", vec![tooltip(badge(look, "main", Some(&icons::GIT_BRANCH)).key("tipped"), "The branch this folder is on")]),
        specimen(look, "Said", vec![value(look, gallery.answer).key("answer")]),
    ];
    if gallery.sheet {
        let shut = |state: &mut AppState, _: &mut Tx| state.kit_ui.gallery().sheet = false;
        parts.push(dialog(
            look,
            "sheet",
            Sheet {
                title: "Name this copy".into(),
                description: Some("Everyone who opens the folder sees this name.".into()),
                width: 420.0,
                body: text_field(look, "sheet-name", "Name", &gallery.texts["sheet-name"], typed("sheet-name")).autofocus().el(),
                actions: vec![button(look, "sheet-cancel", "Cancel").on_press(shut).el(), button(look, "sheet-save", "Save").primary().on_press(shut).el()],
            },
            shut,
        ));
    }
    if gallery.searching {
        let wanted = gallery.texts["finder"].text.to_lowercase();
        let among = |names: &[(&'static str, &'static str)]| {
            names
                .iter()
                .filter(|(name, _)| name.to_lowercase().contains(&wanted))
                .map(|(name, detail)| Found { detail: Some((*detail).into()), icon: Some(&icons::FILE_TEXT), ..found(*name, *name, said(name)) })
                .collect()
        };
        let results = vec![
            ("Sections".to_owned(), among(&[("Overview", "intro"), ("Opening a folder", "intro"), ("Runs", "agents"), ("Reviewing a run", "agents")])),
            ("Commands".to_owned(), among(&[("Toggle read only", "command"), ("Compare columns", "command")])),
        ];
        parts.push(palette(
            look,
            state,
            Palette {
                key: "finder",
                label: "Go to a section",
                placeholder: "Find a section or a command",
                empty: "Nothing matches.",
                query: &gallery.texts["finder"],
                results,
            },
            typed("finder"),
            |state, _| state.kit_ui.gallery().searching = false,
        ));
    }
    page(parts)
}

fn facts(state: &AppState, look: &'static Look) -> El {
    let states = [Status::Draft, Status::Ready, Status::InProgress, Status::Done, Status::Blocked];
    let runs = [Status::Queued, Status::Running, Status::Succeeded, Status::Failed, Status::Cancelled];
    let dot = |status: Status| row().gap(6.0).center_y().child(status_dot(look, status)).child(value(look, status.name()));
    page(vec![
        specimen(look, "Status of a section", states.map(dot).to_vec()),
        specimen(look, "Status of a run", runs.map(dot).to_vec()),
        specimen(
            look,
            "Badge, count and keys",
            vec![
                badge(look, "Draft", None),
                badge(look, "main", Some(&icons::GIT_BRANCH)),
                count(look, 12),
                key_hint(look, &["⌘", "K"]),
                key_hint(look, &["Esc"]),
            ],
        ),
        specimen(
            look,
            "Meter",
            [("meter-none", 0.0), ("meter-little", 1.0), ("meter-half", 50.0), ("meter-over", 140.0)]
                .map(|(key, used)| col().w(160.0).child(meter(look, key, "Context used", used, 100.0)))
                .to_vec(),
        ),
        col()
            .w(360.0)
            .child(labelled_row(look, "Agent", value(look, "Claude Code")))
            .child(labelled_row(look, "Folder", value(look, "A long value that needs a second line because it does not fit beside its name")))
            .child(labelled_row(look, "Command", copy_line(state, look))),
        col().w(480.0).child(mono_block(
            look,
            "error: could not compile `sakuban`\n  --> src/main.rs:12:4 a_very_long_name_that_has_no_place_to_break_and_has_to_break_anywhere",
        )),
        col().w(480.0).child(empty_state(
            look,
            "No runs yet",
            "Select a section and run an agent on it.",
            Some(&icons::INBOX),
            Some(button(look, "first-run", "Run agent").primary().small().el()),
        )),
    ])
}

fn copy_line(state: &AppState, look: &'static Look) -> El {
    row().gap(6.0).center_y().child(text("sakuban open .").font(look.text.code)).child(copy_button(
        look,
        state,
        "copy-command",
        "Copy command",
        "sakuban open .",
        Size::Small,
    ))
}

fn structure(state: &AppState, look: &'static Look, gallery: &Gallery) -> El {
    let line = |at: usize| text(format!("Line {at}")).font(look.text.ui).py(4.0).key(format!("line-{at}"));
    let side = col().w_full().h_full().padding(12.0).gap(8.0).children([
        collapsible(look, state, "outline", "Outline", true, vec![icon_button(look, "outline-add", &icons::PLUS, "Add a chapter").small().el()], || {
            value(look, "Chapters and their sections")
        }),
        separator(look),
        collapsible(look, state, "archive", "Archive", false, Vec::new(), || value(look, "Nothing is archived")),
    ]);
    let scrolled = scroll_area(look, "lines", col().w_full().px(12.0).children((1..=60).map(line)));
    let split = Split { key: "halves", label: "Width of the outline", ratio: gallery.ratio, least: (160.0, 240.0) };
    page(vec![
        specimen(look, "Card", vec![card(look).padding(14.0).gap(6.0).child(text("A card").font(look.text.card_title)).child(value(look, "On the page"))]),
        el().w_full().h(420.0).border(1.0, look.color.rule).child(kit_split(look, split, side, scrolled)),
    ])
}

fn kit_split(look: &'static Look, halves: Split, first: El, second: El) -> El {
    split(look, halves, first, second, |state, ratio, _| state.kit_ui.gallery().ratio = ratio)
}

const SAMPLE: &str = "\
# A living specification

Sakuban keeps **one document** that people write and agents *build from*. See [[runs#review|how a run is reviewed]], [[#missing]] or <https://example.com>.

## What it holds

- Chapters, each a `Markdown` file
- Sections, with a [status](https://example.com/status)
  - and their children
- ~~Nothing else~~

1. Read
2. Write

- [x] Parse the folder
- [ ] Ship the app

> The document is the source. The code follows it.

### In code

```rust
fn main() {
    let answer = 42; // of course
    println!(\"{answer}\");
}
```

| Part | Lines | State |
| --- | ---: | --- |
| core | 1200 | done |
| engine | 3400 | in progress |

<script>alert('no')</script>

---

#### The end
";

fn prose(look: &'static Look, size: Prose) -> El {
    let width = if size == Prose::Card { 440.0 } else { 720.0 };
    let view = markdown(look, "sample", SAMPLE, size)
        .links(|target| match target.section_id.as_deref() {
            Some("missing") => Linked::Broken("This link does not point at any section or chapter.".into()),
            _ => Linked::To { reference: Some("runs#review".into()), title: Some("Reviewing a run".into()), help: "runs#review".into() },
        })
        .on_link(|state, _, _| state.kit_ui.gallery().answer = "Followed a link")
        .el();
    scroll_area(look, "prose", row().w_full().justify_center().child(card(look).w(width).padding(24.0).child(view)))
}
