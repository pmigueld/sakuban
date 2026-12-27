use rune::rune_json::Value;
use rune::{ElementInfo, Mods, PointerButton};
use sakuban_ui::columns::card_key;
use sakuban_ui::columns::gesture::{Aim, Gesture};
use sakuban_ui::{WINDOW_SIZE, store};

use crate::support::{Fake, Window};

pub const FRAME: f64 = 1.0 / 60.0;

pub const ONE: &str = "Opening words.\n\n# One\n\nThe first.\n\n## Alpha\n\nBody of alpha.\n\n### Deep\n\nDeep body.\n\n### Deeper\n\nDeeper body.\n\n## Beta\n\nBody of beta.\n\n## Gamma\n\nBody of gamma.\n";
pub const TWO: &str = "# Two\n\nThe second.\n\n## Other\n\nBody of other.\n";

pub fn chapters() -> [(&'static str, &'static str); 2] {
    [("01-one.md", ONE), ("02-two.md", TWO)]
}

pub fn open(files: &[(&str, &str)]) -> Window {
    open_over(Fake::desktop(files), WINDOW_SIZE)
}

pub fn open_over(fake: Fake, size: (f32, f32)) -> Window {
    let mut window = Window::over(fake, size);
    window.rest();
    window.app.update(|state, tx| {
        if state.contents_open {
            store::toggle_contents(state, tx);
        }
        if state.margin_open {
            store::toggle_margin(state, tx);
        }
    });
    window.still();
    window
}

impl Window {
    pub fn frames(&mut self, count: usize) {
        for _ in 0..count {
            self.app.frame(FRAME);
        }
    }

    pub fn still(&mut self) {
        self.frames(90);
        self.settle();
    }

    pub fn does(&mut self, act: impl FnOnce(&mut sakuban_ui::AppState, &mut rune::Tx)) {
        self.app.update(act);
        self.still();
    }

    pub fn choose(&mut self, reference: &str) {
        assert!(self.app.state.spec.section(reference).is_some(), "no section {reference}");
        self.does(|state, tx| store::select(state, tx, Some(reference), true));
    }

    pub fn chosen(&self) -> Option<&str> {
        self.app.state.selected.as_deref()
    }

    pub fn current(&self) -> Vec<String> {
        fn gather(node: &Value, above: &str, found: &mut Vec<String>) {
            let key = node.get("key").and_then(Value::as_str).unwrap_or_default();
            if node.get("current").is_some() {
                found.push(if key.starts_with("step-") { format!("{above}/{key}") } else { key.to_owned() });
            }
            for child in node.get("children").and_then(Value::as_array).into_iter().flatten() {
                gather(child, key, found);
            }
        }
        let mut found = Vec::new();
        gather(&self.app.accessibility_json(), "", &mut found);
        found.retain(|key| !key.starts_with("chapter") && !key.starts_with("section:"));
        found
    }

    pub fn edits(&self) -> Option<&str> {
        self.app.state.editing_ref().map(AsRef::as_ref)
    }

    pub fn element(&self, key: &str) -> Option<ElementInfo> {
        self.app.elements().into_iter().find(|element| element.key.as_deref() == Some(key) && !element.exiting)
    }

    pub fn within(&self, card: &str, key: &str) -> Option<ElementInfo> {
        let above = format!("/{}/", card_key(card));
        self.app.elements().into_iter().find(|element| element.key.as_deref() == Some(key) && element.path.contains(&above) && !element.exiting)
    }

    pub fn card(&self, reference: &str) -> [f32; 4] {
        self.element(&card_key(reference)).unwrap_or_else(|| panic!("no card of {reference} is drawn among {:?}", self.cards())).rect
    }

    pub fn cards(&self) -> Vec<String> {
        self.app.elements().into_iter().filter_map(|element| element.key?.strip_prefix("card:").map(str::to_owned)).collect()
    }

    pub fn cards_of(&self, depth: usize) -> Vec<String> {
        let column = format!("/column-{depth}/");
        let cards = self.app.elements().into_iter().filter(|element| element.path.contains(&column));
        cards.filter_map(|element| element.key?.strip_prefix("card:").map(str::to_owned)).collect()
    }

    pub fn head(&self, reference: &str) -> (f32, f32) {
        let [x, y, width, _] = self.card(reference);
        (x + width * 0.5, y + 20.0)
    }

    pub fn body(&self, reference: &str) -> (f32, f32) {
        let [x, y, _, height] = self.card(reference);
        (x + 40.0, y + height - 20.0)
    }

    pub fn at(&self, reference: &str, across: f32, down: f32) -> (f32, f32) {
        let [x, y, width, height] = self.card(reference);
        (x + width * across, y + height * down)
    }

    pub fn middle_of(&self, key: &str) -> (f32, f32) {
        let [x, y, width, height] = self.element(key).unwrap_or_else(|| panic!("no {key} is drawn")).rect;
        (x + width / 2.0, y + height / 2.0)
    }

    pub fn hit(&mut self, (x, y): (f32, f32)) {
        self.app.pointer_move(x, y);
        self.app.pointer_down(x, y);
        self.app.pointer_up(x, y);
        self.still();
    }

    pub fn hit_twice(&mut self, (x, y): (f32, f32)) {
        self.app.pointer_move(x, y);
        for _ in 0..2 {
            self.app.pointer_down(x, y);
            self.app.pointer_up(x, y);
            self.app.frame(FRAME);
        }
        self.still();
    }

    pub fn down(&mut self, (x, y): (f32, f32)) {
        self.app.pointer_move(x, y);
        self.app.pointer_down(x, y);
        self.app.frame(FRAME);
    }

    pub fn drift(&mut self, (x, y): (f32, f32)) {
        self.app.pointer_move(x, y);
        self.frames(2);
    }

    pub fn up(&mut self, (x, y): (f32, f32)) {
        self.app.pointer_up(x, y);
        self.app.frame(FRAME);
        self.still();
    }

    pub fn button(&mut self, button: PointerButton, from: (f32, f32), to: (f32, f32)) {
        self.app.pointer_move(from.0, from.1);
        self.app.button_down(from.0, from.1, button);
        self.app.frame(FRAME);
        self.drift(((from.0 + to.0) / 2.0, (from.1 + to.1) / 2.0));
        self.drift(to);
        self.app.button_up(to.0, to.1, button);
        self.app.frame(FRAME);
        self.still();
    }

    pub fn type_key(&mut self, key: rune::Key) {
        self.press_with(key, Mods::NONE);
        self.still();
    }

    pub fn offset(&self, depth: usize) -> f32 {
        self.app.scroll_offset_f64(&format!("column-{depth}")).map_or(f32::NAN, |(_, y)| y as f32)
    }

    pub fn furthest(&self, depth: usize) -> f32 {
        self.app.scroll_max_f64(&format!("column-{depth}")).map_or(f32::NAN, |(_, y)| y as f32)
    }

    pub fn across(&self) -> f32 {
        self.app.scroll_offset_f64("columns-canvas").map_or(f32::NAN, |(x, _)| x as f32)
    }

    pub fn view_of(&self, depth: usize) -> [f32; 4] {
        self.element(&format!("column-{depth}")).unwrap_or_else(|| panic!("no column {depth}")).rect
    }

    pub fn gesture(&self) -> &Gesture {
        &self.app.state.columns_ui.gesture
    }

    pub fn aim(&self) -> Option<&Aim> {
        self.gesture().aim()
    }

    pub fn ghost(&self) -> Option<(String, Option<String>, String)> {
        let text = |key: &str| self.element(key).and_then(|element| element.text);
        Some((text("ghost-title")?, text("ghost-level"), text("ghost-place")?))
    }

    pub fn outline(&self) -> Vec<String> {
        self.app.state.spec.sections().map(|section| format!("{} {}", "#".repeat(section.level.into()), section.title)).collect()
    }
}

pub fn near(a: f32, b: f32) -> bool {
    (a - b).abs() <= 1.0
}
