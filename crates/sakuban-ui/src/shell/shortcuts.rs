use rune::{ElementInfo, Key, KeyEvent, Mods, Tx};
use sakuban_core::{MoveDirection, NavDirection};

use super::switcher;
use crate::backend::HostRequest;
use crate::columns;
use crate::document::{self, SECTION_ACTIONS};
use crate::state::{AppState, Layout, MarginTab, Overlay, Phase, View};
use crate::store;

macro_rules! groups {
    ($($group:ident = $name:literal,)+) => {
        #[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
        pub enum Group {
            $($group,)+
        }

        impl Group {
            pub const ALL: &'static [Self] = &[$(Self::$group,)+];

            pub const fn name(self) -> &'static str {
                match self { $(Self::$group => $name,)+ }
            }
        }
    };
}

groups! {
    Anywhere = "Anywhere",
    Moving = "Moving",
    Sections = "Sections",
    History = "History",
    Runs = "Runs and context",
    Panels = "Columns and panels",
    Help = "Help",
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Press {
    Up,
    Down,
    Left,
    Right,
    Enter,
    Escape,
    Char(char),
}

impl Press {
    fn name(self) -> String {
        match self {
            Self::Up => "↑".into(),
            Self::Down => "↓".into(),
            Self::Left => "←".into(),
            Self::Right => "→".into(),
            Self::Enter => "Enter".into(),
            Self::Escape => "Escape".into(),
            Self::Char(char) => char.to_uppercase().collect(),
        }
    }

    fn of(key: &Key) -> Option<Self> {
        Some(match key {
            Key::Up => Self::Up,
            Key::Down => Self::Down,
            Key::Left => Self::Left,
            Key::Right => Self::Right,
            Key::Enter => Self::Enter,
            Key::Escape => Self::Escape,
            Key::Command(char) => Self::Char(*char),
            Key::Text(typed) => {
                let mut chars = typed.chars().flat_map(char::to_lowercase);
                let char = chars.next()?;
                chars.next().is_none().then_some(Self::Char(char))?
            }
            _ => return None,
        })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Held {
    Nothing,
    Command,
    Control,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Combo {
    pub presses: &'static [Press],
    pub held: Held,
    pub shift: bool,
    pub alt: bool,
}

const fn plain(presses: &'static [Press]) -> Combo {
    Combo { presses, held: Held::Nothing, shift: false, alt: false }
}

const fn command(presses: &'static [Press]) -> Combo {
    Combo { held: Held::Command, ..plain(presses) }
}

impl Combo {
    fn asks_for_shift(&self) -> bool {
        self.shift && !self.presses.contains(&Press::Char('?'))
    }

    pub fn text(&self) -> String {
        let held = match self.held {
            Held::Nothing => None,
            Held::Command => Some("⌘"),
            Held::Control => Some("Ctrl"),
        };
        let modifiers = [held, self.asks_for_shift().then_some("⇧"), self.alt.then_some("⌥")];
        let presses = self.presses.iter().map(|press| press.name()).collect::<Vec<_>>().join(" / ");
        modifiers.into_iter().flatten().chain([presses.as_str()]).collect::<Vec<_>>().join(" ")
    }

    pub fn matches(&self, event: &KeyEvent) -> bool {
        let Mods { shift, cmd, alt, ctrl, logo } = event.mods;
        let commanded = cmd || matches!(event.key, Key::Command(_));
        let held = match self.held {
            Held::Nothing => !commanded && !ctrl && !logo,
            Held::Command => commanded,
            Held::Control => ctrl && !logo,
        };
        let marked = self.presses.contains(&Press::Char('?'));
        held && alt == self.alt && (marked || shift == self.shift) && Press::of(&event.key).is_some_and(|press| self.presses.contains(&press))
    }
}

pub struct Shortcut {
    pub id: &'static str,
    pub group: Group,
    pub label: &'static str,
    pub combos: &'static [Combo],
    pub edits: bool,
    pub everywhere: bool,
    when: fn(&AppState) -> bool,
    act: fn(&mut AppState, &mut Tx),
}

impl Shortcut {
    pub fn is_on(&self, state: &AppState) -> bool {
        state.phase != Phase::Welcome && !(self.edits && state.read_only) && (self.when)(state)
    }

    pub fn run(&self, state: &mut AppState, tx: &mut Tx) -> bool {
        let on = self.is_on(state);
        if on {
            (self.act)(state, tx);
        }
        on
    }

    pub fn matches(&self, event: &KeyEvent) -> bool {
        self.combos.iter().any(|combo| combo.matches(event))
    }

    pub fn keys(&self) -> Vec<String> {
        self.combos.iter().map(Combo::text).collect()
    }
}

pub fn shortcut(id: &str) -> Option<&'static Shortcut> {
    SHORTCUTS.iter().find(|shortcut| shortcut.id == id)
}

pub fn shortcut_keys(id: &str) -> String {
    shortcut(id).map(|shortcut| shortcut.keys().join(" or ")).unwrap_or_default()
}

pub fn shortcut_key(id: &str) -> String {
    let first = shortcut(id).and_then(|shortcut| shortcut.combos.first()?.presses.first());
    first.map(|press| if let Press::Char(char) = press { char.to_string() } else { press.name() }).unwrap_or_default()
}

pub fn shortcut_groups(read_only: bool) -> Vec<(Group, Vec<&'static Shortcut>)> {
    let offered = |group| SHORTCUTS.iter().filter(move |shortcut| shortcut.group == group && !(read_only && shortcut.edits)).collect::<Vec<_>>();
    Group::ALL.iter().map(|group| (*group, offered(*group))).filter(|(_, rows)| !rows.is_empty()).collect()
}

const ROLES_THAT_KEEP_THEIR_KEYS: [&str; 10] = ["menu", "menubar", "listbox", "combobox", "tablist", "tree", "radiogroup", "toolbar", "dialog", "alertdialog"];

const ROLES_THAT_TAKE_ENTER: [&str; 13] =
    ["button", "link", "checkbox", "switch", "menuitem", "menuitemcheckbox", "menuitemradio", "option", "radio", "tab", "treeitem", "textbox", "searchbox"];

fn leaves_the_key(elements: &[ElementInfo], focused: &str, press: Option<Press>) -> bool {
    let holds = |path: &str| focused.strip_prefix(path).is_some_and(|rest| rest.is_empty() || rest.starts_with('/'));
    elements
        .iter()
        .filter(|element| holds(&element.path))
        .all(|element| !ROLES_THAT_KEEP_THEIR_KEYS.contains(&element.role) && !(press == Some(Press::Enter) && ROLES_THAT_TAKE_ENTER.contains(&element.role)))
}

pub(super) const OPEN_FOLDER: Combo = command(&[Press::Char('o')]);
const LEAVE: Combo = command(&[Press::Char('q'), Press::Char('w')]);

pub(super) fn in_place_of_a_menu_bar(state: &mut AppState, event: &KeyEvent, tx: &mut Tx) -> bool {
    if OPEN_FOLDER.matches(event) {
        store::open_another(state, tx, HostRequest::ChooseFolder);
    } else if LEAVE.matches(event) {
        tx.request_quit();
    } else if event.key == Key::Function(11) && event.mods == Mods::NONE {
        tx.toggle_full_screen();
    } else {
        return false;
    }
    true
}

pub fn on_key_capture(state: &mut AppState, event: &KeyEvent, tx: &mut Tx) -> bool {
    SHORTCUTS.iter().filter(|shortcut| shortcut.everywhere && shortcut.matches(event)).any(|shortcut| shortcut.run(state, tx))
}

pub fn on_key(state: &mut AppState, event: &KeyEvent, tx: &mut Tx) -> bool {
    if state.overlay.is_some() || state.any_popup_open() || tx.text_focused() || tx.focus_within("draft") {
        return false;
    }
    let mut offered = SHORTCUTS.iter().filter(|shortcut| !shortcut.everywhere && shortcut.matches(event) && shortcut.is_on(state));
    let Some(shortcut) = offered.next() else { return false };
    let Some(focused) = tx.focused_path().map(str::to_owned) else { return shortcut.run(state, tx) };
    let press = (event.mods == Mods::NONE).then(|| Press::of(&event.key)).flatten();
    tx.read_elements(move |state: &mut AppState, elements, tx| {
        if leaves_the_key(elements, &focused, press) {
            shortcut.run(state, tx);
        }
    });
    true
}

fn in_document(state: &AppState) -> bool {
    state.view == View::Document
}

fn on_section(state: &AppState) -> bool {
    in_document(state) && state.selected.is_some()
}

fn has_section_actions(state: &AppState) -> bool {
    let Some(section) = state.selected.as_ref().and_then(|reference| state.spec.section(reference)) else { return false };
    let shown = state.layout == Layout::Columns || state.raw_chapter_key() != Some(&section.chapter_key);
    in_document(state) && state.editing_ref().is_none() && shown
}

fn step(state: &mut AppState, tx: &mut Tx, page: NavDirection, column: MoveDirection) {
    match state.layout {
        Layout::Columns => store::move_in_column(state, tx, column),
        Layout::Page => store::move_selection(state, tx, page),
    }
    follow_with_focus(state, tx);
}

pub(super) fn follow_with_focus(state: &AppState, tx: &mut Tx) {
    match state.layout {
        Layout::Columns => columns::focus_selected(state, tx),
        Layout::Page => document::focus_selected(state, tx),
    }
}

fn selected(state: &mut AppState, tx: &mut Tx, act: fn(&mut AppState, &mut Tx, &str)) {
    if let Some(reference) = state.selected.clone() {
        act(state, tx, &reference);
    }
}

pub static SHORTCUTS: &[Shortcut] = &[
    Shortcut {
        id: "find",
        group: Group::Anywhere,
        label: "Find a chapter or section",
        combos: &[command(&[Press::Char('k')])],
        edits: false,
        everywhere: true,
        when: |_| true,
        act: |state, tx| switcher::set_open(state, tx, state.overlay != Some(Overlay::Switcher)),
    },
    Shortcut {
        id: "previous",
        group: Group::Moving,
        label: "The section above, or the card above in columns",
        combos: &[plain(&[Press::Up, Press::Char('k')])],
        edits: false,
        everywhere: false,
        when: in_document,
        act: |state, tx| step(state, tx, NavDirection::Prev, MoveDirection::Up),
    },
    Shortcut {
        id: "next",
        group: Group::Moving,
        label: "The section below, or the card below in columns",
        combos: &[plain(&[Press::Down, Press::Char('j')])],
        edits: false,
        everywhere: false,
        when: in_document,
        act: |state, tx| step(state, tx, NavDirection::Next, MoveDirection::Down),
    },
    Shortcut {
        id: "parent",
        group: Group::Moving,
        label: "The parent section",
        combos: &[plain(&[Press::Left, Press::Char('h')])],
        edits: false,
        everywhere: false,
        when: in_document,
        act: |state, tx| {
            store::move_selection(state, tx, NavDirection::Parent);
            follow_with_focus(state, tx);
        },
    },
    Shortcut {
        id: "child",
        group: Group::Moving,
        label: "The first subsection",
        combos: &[plain(&[Press::Right, Press::Char('l')])],
        edits: false,
        everywhere: false,
        when: in_document,
        act: |state, tx| {
            store::move_selection(state, tx, NavDirection::Child);
            follow_with_focus(state, tx);
        },
    },
    Shortcut {
        id: "edit",
        group: Group::Sections,
        label: "Edit the selected section",
        combos: &[plain(&[Press::Enter])],
        edits: true,
        everywhere: false,
        when: on_section,
        act: |state, tx| selected(state, tx, store::start_editing),
    },
    Shortcut {
        id: "more",
        group: Group::Sections,
        label: "Open the selected section’s actions",
        combos: &[plain(&[Press::Char('m')])],
        edits: true,
        everywhere: false,
        when: has_section_actions,
        act: |state, _| state.open_popup(SECTION_ACTIONS),
    },
    Shortcut {
        id: "add-above",
        group: Group::Sections,
        label: "Add a section above",
        combos: &[Combo { shift: true, ..command(&[Press::Enter]) }],
        edits: true,
        everywhere: false,
        when: on_section,
        act: |state, tx| selected(state, tx, store::add_section_above),
    },
    Shortcut {
        id: "add-below",
        group: Group::Sections,
        label: "Add a section below",
        combos: &[command(&[Press::Enter])],
        edits: true,
        everywhere: false,
        when: on_section,
        act: |state, tx| selected(state, tx, |state, tx, reference| store::add_section(state, tx, reference, false)),
    },
    Shortcut {
        id: "add-subsection",
        group: Group::Sections,
        label: "Add a subsection",
        combos: &[command(&[Press::Right])],
        edits: true,
        everywhere: false,
        when: on_section,
        act: |state, tx| selected(state, tx, |state, tx, reference| store::add_section(state, tx, reference, true)),
    },
    Shortcut {
        id: "move-up",
        group: Group::Sections,
        label: "Move the section above its sibling",
        combos: &[Combo { alt: true, ..plain(&[Press::Up]) }],
        edits: true,
        everywhere: false,
        when: on_section,
        act: |state, tx| selected(state, tx, |state, tx, reference| store::reorder_section(state, tx, reference, MoveDirection::Up)),
    },
    Shortcut {
        id: "move-down",
        group: Group::Sections,
        label: "Move the section below its sibling",
        combos: &[Combo { alt: true, ..plain(&[Press::Down]) }],
        edits: true,
        everywhere: false,
        when: on_section,
        act: |state, tx| selected(state, tx, |state, tx, reference| store::reorder_section(state, tx, reference, MoveDirection::Down)),
    },
    Shortcut {
        id: "undo",
        group: Group::History,
        label: "Undo the last change",
        combos: &[command(&[Press::Char('z')])],
        edits: true,
        everywhere: false,
        when: |_| true,
        act: |state, tx| store::undo(state, tx, |_, _, _| {}),
    },
    Shortcut {
        id: "redo",
        group: Group::History,
        label: "Redo it",
        combos: &[Combo { shift: true, ..command(&[Press::Char('z')]) }, Combo { held: Held::Control, ..plain(&[Press::Char('y')]) }],
        edits: true,
        everywhere: false,
        when: |_| true,
        act: |state, tx| store::redo(state, tx, |_, _, _| {}),
    },
    Shortcut {
        id: "run",
        group: Group::Runs,
        label: "Show the selected section’s runs",
        combos: &[plain(&[Press::Char('r')])],
        edits: false,
        everywhere: false,
        when: |s| s.capabilities.agents && on_section(s),
        act: |state, tx| store::open_margin(state, tx, Some(MarginTab::Runs)),
    },
    Shortcut {
        id: "highlight",
        group: Group::Runs,
        label: "Highlight the context a run would receive",
        combos: &[plain(&[Press::Char('x')])],
        edits: false,
        everywhere: false,
        when: on_section,
        act: store::toggle_context_highlight,
    },
    Shortcut {
        id: "contents",
        group: Group::Panels,
        label: "Show or hide the contents column",
        combos: &[plain(&[Press::Char('[')])],
        edits: false,
        everywhere: false,
        when: |_| true,
        act: store::toggle_contents,
    },
    Shortcut {
        id: "margin",
        group: Group::Panels,
        label: "Show or hide the margin column",
        combos: &[plain(&[Press::Char(']')])],
        edits: false,
        everywhere: false,
        when: |_| true,
        act: store::toggle_margin,
    },
    Shortcut {
        id: "close",
        group: Group::Panels,
        label: "Close a run, or stop highlighting",
        combos: &[plain(&[Press::Escape])],
        edits: false,
        everywhere: false,
        when: |state| state.open_run.is_some() || state.context_highlight,
        act: |state, tx| {
            if state.open_run.is_some() {
                store::open_run(state, tx, None);
            } else {
                store::toggle_context_highlight(state, tx);
            }
        },
    },
    Shortcut {
        id: "shortcuts",
        group: Group::Help,
        label: "This list of shortcuts",
        combos: &[Combo { shift: true, ..plain(&[Press::Char('?')]) }],
        edits: false,
        everywhere: false,
        when: |_| true,
        act: |state, tx| store::set_shortcut_sheet_open(state, tx, true),
    },
];
