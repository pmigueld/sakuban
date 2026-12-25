use std::rc::Rc;

use rune::rune_json::Value;
use rune::{App, AppSpec, Env, Key, KeyEvent, PointerButton, Runtime, Tx};
use sakuban_core::Section;
use sakuban_ui::columns::{self, card_key};
use sakuban_ui::{AppState, HostReply, kit, theme};

use crate::support::Fake;

pub const FRAME: f64 = 1.0 / 60.0;
pub const WIDE: (f32, f32) = (1200.0, 800.0);

pub struct Canvas {
    pub app: Runtime<AppState>,
    pub fake: Fake,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Seen {
    pub key: String,
    pub path: String,
    pub role: String,
    pub name: String,
    pub states: Vec<String>,
}

fn walk(node: &Value, above: &str, seen: &mut Vec<Seen>) {
    let field = |name: &str| node.get(name).and_then(Value::as_str).unwrap_or_default().to_owned();
    let states = node.get("states").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(str::to_owned).collect();
    let key = field("key");
    let path = if key.is_empty() { above.to_owned() } else { format!("{above}/{key}") };
    seen.push(Seen { key, path: path.clone(), role: field("role"), name: field("name"), states });
    for child in node.get("children").and_then(Value::as_array).into_iter().flatten() {
        walk(child, &path, seen);
    }
}

impl Canvas {
    pub fn with(files: &[(&str, &str)]) -> Self {
        Self::over(Fake::desktop(files), WIDE, true)
    }

    pub fn moving(files: &[(&str, &str)]) -> Self {
        Self::over(Fake::desktop(files), WIDE, false)
    }

    pub fn over(fake: Fake, size: (f32, f32), still: bool) -> Self {
        let mut spec = AppSpec::new("Sakuban", size, AppState::for_scene, |state, cx| kit::root(state, cx, columns::view));
        spec.fonts = theme::fonts::FILES;
        spec.families = theme::fonts::FAMILIES;
        spec.setup = Some(|state: &mut AppState, waker| {
            state.inbox.set_waker(waker.clone());
            state.waker = Some(waker);
        });
        spec.poll = Some(|state: &mut AppState, now, tx| state.poll(now, tx));
        let (backend, inbox) = (Rc::new(fake.clone()), fake.inbox.clone());
        let app = App::new(spec).init(move || AppState::new(backend, inbox));
        let mut canvas = Self { app: app.headless_runtime(size, Env::new(still, 1.0)).strict_keys(true), fake };
        canvas.fake.connect(true);
        canvas.fake.host_says(HostReply { open: Some("/ws".into()), ..HostReply::default() });
        canvas.settle();
        canvas
    }

    pub fn wait(&mut self, seconds: f64) {
        for _ in 0..(seconds / FRAME).ceil() as usize {
            self.app.frame(FRAME);
        }
    }

    pub fn settle(&mut self) {
        self.wait(1.2);
    }

    pub fn act(&mut self, act: impl FnOnce(&mut AppState, &mut Tx)) {
        self.app.update(act);
        self.settle();
    }

    pub fn select(&mut self, reference: &str) {
        self.act(|state, tx| sakuban_ui::store::select(state, tx, Some(reference), true));
    }

    pub fn rect(&self, key: &str) -> Option<[f32; 4]> {
        self.app.elements().into_iter().find(|element| element.key.as_deref() == Some(key)).map(|element| element.rect)
    }

    pub fn card(&self, reference: &str) -> [f32; 4] {
        self.rect(&card_key(reference)).unwrap_or_else(|| panic!("no card of {reference} is drawn"))
    }

    pub fn middle(&self, reference: &str) -> (f32, f32) {
        let [x, y, width, height] = self.card(reference);
        (x + width / 2.0, y + height / 2.0)
    }

    pub fn head(&self, reference: &str) -> (f32, f32) {
        let [x, y, _, _] = self.card(reference);
        (x + 40.0, y + 20.0)
    }

    pub fn click(&mut self, x: f32, y: f32) {
        self.app.pointer_move(x, y);
        self.app.pointer_down(x, y);
        self.app.pointer_up(x, y);
        self.settle();
    }

    pub fn click_twice(&mut self, x: f32, y: f32) {
        for _ in 0..2 {
            self.app.pointer_down(x, y);
            self.app.pointer_up(x, y);
            self.app.frame(FRAME);
        }
        self.settle();
    }

    pub fn press(&mut self, x: f32, y: f32) {
        self.app.pointer_move(x, y);
        self.app.pointer_down(x, y);
        self.app.frame(FRAME);
    }

    pub fn move_to(&mut self, x: f32, y: f32) {
        self.app.pointer_move(x, y);
        self.app.frame(FRAME);
    }

    pub fn release(&mut self, x: f32, y: f32) {
        self.app.pointer_up(x, y);
        self.app.frame(FRAME);
        self.settle();
    }

    pub fn middle_press(&mut self, x: f32, y: f32) {
        self.app.pointer_move(x, y);
        self.app.button_down(x, y, PointerButton::Middle);
        self.app.frame(FRAME);
    }

    pub fn middle_release(&mut self, x: f32, y: f32) {
        self.app.button_up(x, y, PointerButton::Middle);
        self.settle();
    }

    pub fn key(&mut self, key: Key) {
        self.app.key(KeyEvent::from(key));
        self.settle();
    }

    pub fn column(&self, depth: usize) -> f32 {
        self.app.scroll_offset_f64(&format!("column-{depth}")).map_or(f32::NAN, |(_, y)| y as f32)
    }

    pub fn across(&self) -> f32 {
        self.app.scroll_offset_f64("columns-canvas").map_or(f32::NAN, |(x, _)| x as f32)
    }

    pub fn all(&self) -> Vec<Seen> {
        let mut seen = Vec::new();
        walk(&self.app.accessibility_json(), "", &mut seen);
        seen
    }

    pub fn see(&self, key: &str) -> Option<Seen> {
        self.all().into_iter().find(|seen| seen.key == key)
    }

    pub fn cards(&self) -> Vec<String> {
        self.app.elements().into_iter().filter_map(|element| element.key?.strip_prefix("card:").map(str::to_owned)).collect()
    }

    pub fn section(&self, reference: &str) -> &Section {
        self.app.state.spec.section(reference).unwrap_or_else(|| panic!("no section {reference}"))
    }

    pub fn outline(&self) -> Vec<String> {
        self.app.state.spec.sections().map(|section| format!("{} {}", section.level, section.title)).collect()
    }
}
