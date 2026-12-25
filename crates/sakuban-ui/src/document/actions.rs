use rune::{Color, Tx};
use sakuban_core::{MoveDirection, Section, SectionStatus};

use crate::kit::{Entry, Question, icons, item};
use crate::shell::shortcut_keys;
use crate::state::AppState;
use crate::store::{self, plural};
use crate::theme::Look;

pub const SECTION_ACTIONS: &str = "section-actions";

type Act = fn(&mut AppState, &mut Tx, &str);

pub fn section_menu(look: &Look, section: &Section) -> Vec<Entry> {
    let on = |act: Act| {
        let reference = section.reference.clone();
        move |state: &mut AppState, tx: &mut Tx| act(state, tx, &reference)
    };
    let mut entries: Vec<Entry> = vec![
        item("add-above", "Add section above", on(store::add_section_above)).icon(&icons::PLUS).shortcut(shortcut_keys("add-above")).into(),
        item("add-below", "Add section below", on(|state, tx, reference| store::add_section(state, tx, reference, false)))
            .icon(&icons::PLUS)
            .shortcut(shortcut_keys("add-below"))
            .into(),
        item("add-subsection", "Add subsection", on(|state, tx, reference| store::add_section(state, tx, reference, true)))
            .icon(&icons::CORNER_DOWN_RIGHT)
            .shortcut(shortcut_keys("add-subsection"))
            .disabled(section.level >= 6)
            .into(),
        Entry::Rule,
        item("move-up", "Move up", on(|state, tx, reference| store::reorder_section(state, tx, reference, MoveDirection::Up)))
            .icon(&icons::ARROW_UP)
            .shortcut(shortcut_keys("move-up"))
            .into(),
        item("move-down", "Move down", on(|state, tx, reference| store::reorder_section(state, tx, reference, MoveDirection::Down)))
            .icon(&icons::ARROW_DOWN)
            .shortcut(shortcut_keys("move-down"))
            .into(),
        item("promote", "Promote", on(|state, tx, reference| store::shift_level(state, tx, reference, -1)))
            .icon(&icons::INDENT_DECREASE)
            .disabled(section.level <= 1)
            .into(),
        item("demote", "Demote", on(|state, tx, reference| store::shift_level(state, tx, reference, 1)))
            .icon(&icons::INDENT_INCREASE)
            .disabled(section.level >= 6)
            .into(),
        Entry::Rule,
    ];
    entries.extend(SectionStatus::ALL.map(|status| {
        let reference = section.reference.clone();
        let current = section.status == Some(status);
        let next = (!current).then_some(status);
        let mark =
            item(format!("mark-{}", status.as_str()), format!("Mark {}", status.as_str()), move |state, tx| store::set_status(state, tx, &reference, next));
        let mark = mark.swatch(status_ink(look, status));
        if current { mark.shortcut("current") } else { mark }.into()
    }));
    entries.push(Entry::Rule);
    entries.push(item("delete", "Delete section", on(|state, _, reference| ask_to_remove(state, reference))).icon(&icons::TRASH_2).danger().into());
    entries
}

fn status_ink(look: &Look, status: SectionStatus) -> Color {
    let c = &look.on_page().color;
    match status {
        SectionStatus::Draft => c.pop,
        SectionStatus::Ready => c.info,
        SectionStatus::InProgress => c.warn,
        SectionStatus::Done => c.ok,
        SectionStatus::Blocked => c.bad,
    }
}

fn ask_to_remove(state: &mut AppState, reference: &str) {
    let Some(section) = state.spec.section(reference) else { return };
    let beneath = if section.child_ids.is_empty() { "" } else { " and everything beneath it" };
    let linking = state.backlinks.get(reference).map_or(0, Vec::len);
    let recorded = state.runs.iter().filter(|run| run.section_ref == reference).count();
    let mut body = format!("This removes \"{}\"{beneath} from {}.md.", section.title, section.chapter_key);
    if linking > 0 {
        let link = if linking == 1 { "links" } else { "link" };
        body.push_str(&format!(" {} {link} to it and will point at nothing.", plural(linking, "section")));
    }
    if recorded > 0 {
        let (stay, are) = if recorded == 1 { ("stays", "is") } else { ("stay", "are") };
        body.push_str(&format!(" Its {} {stay} in the record and {are} listed under the section again when Undo brings it back.", plural(recorded, "run")));
    }
    body.push_str(" Undo brings it back.");
    let removed = reference.to_owned();
    let remove = store::unless_changed(state, &section.chapter_key, move |state, tx| store::remove_section(state, tx, &removed));
    state.ask(Question::new("Delete this section?", body, "Delete section", remove).danger());
}
