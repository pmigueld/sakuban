use std::cell::RefCell;
use std::rc::Rc;

use rune::rune_json::Value;
use rune::{Env, Key, KeyEvent, Mods, Runtime};
use sakuban_core::Request;
use sakuban_ui::backend::{Backend, Capabilities, HostRequest, Inbox, Opening, Ticket};
use sakuban_ui::{AppState, app, kit};

const FRAME: f64 = 1.0 / 60.0;

#[derive(Default)]
struct Desk {
    asked: RefCell<Vec<HostRequest>>,
}

impl Backend for Desk {
    fn capabilities(&self) -> Capabilities {
        Capabilities::DESKTOP
    }

    fn send(&self, _: Opening, _: Ticket, _: Request) {}

    fn host(&self, request: HostRequest) {
        self.asked.borrow_mut().push(request);
    }

    fn preference(&self, _: &str) -> Option<String> {
        None
    }
}

pub struct Screen {
    pub runtime: Runtime<AppState>,
    desk: Rc<Desk>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Seen {
    pub role: String,
    pub name: String,
    pub description: String,
    pub value: String,
    pub states: Vec<String>,
}

impl Seen {
    pub fn is(&self, state: &str) -> bool {
        self.states.iter().any(|seen| seen == state)
    }
}

fn walk<'a>(node: &'a Value, visit: &mut impl FnMut(&'a Value)) {
    visit(node);
    for child in node.get("children").and_then(Value::as_array).into_iter().flatten() {
        walk(child, visit);
    }
}

fn field(node: &Value, name: &str) -> String {
    node.get(name).and_then(Value::as_str).unwrap_or_default().to_owned()
}

fn said(value: &Value) -> String {
    value.as_str().map_or_else(|| value.to_string(), str::to_owned)
}

fn seen(node: &Value) -> Seen {
    let states = node.get("states").and_then(Value::as_array).into_iter().flatten();
    Seen {
        role: field(node, "role"),
        name: field(node, "name"),
        description: field(node, "description"),
        value: node.get("value").map(said).unwrap_or_default(),
        states: states.filter_map(Value::as_str).map(str::to_owned).collect(),
    }
}

impl Screen {
    pub fn open(scene: &str) -> Self {
        let (_, set) = kit::gallery::SCENES.iter().find(|(name, _)| *name == scene).unwrap();
        let desk = Rc::new(Desk::default());
        let runtime = app(desk.clone(), Inbox::default()).headless_runtime((1100.0, 900.0), Env::new(false, 1.0));
        let mut screen = Self { runtime, desk };
        screen.runtime.update(|state, _| set(state));
        screen.settle();
        screen
    }

    pub fn wait(&mut self, seconds: f64) {
        for _ in 0..(seconds / FRAME).ceil() as usize {
            self.runtime.frame(FRAME);
        }
    }

    pub fn settle(&mut self) {
        self.wait(0.6);
    }

    pub fn press(&mut self, key: Key) {
        self.runtime.key(KeyEvent::from(key));
        self.settle();
    }

    pub fn press_shift(&mut self, key: Key) {
        self.runtime.key(KeyEvent { key, mods: Mods { shift: true, ..Mods::default() } });
        self.settle();
    }

    pub fn write(&mut self, text: &str) {
        for char in text.chars() {
            self.press(Key::Text(char.to_string()));
        }
    }

    pub fn click(&mut self, key: &str) {
        self.runtime.click(key);
        self.settle();
    }

    pub fn click_at(&mut self, x: f32, y: f32) {
        self.runtime.pointer_move(x, y);
        self.runtime.pointer_down(x, y);
        self.runtime.pointer_up(x, y);
        self.settle();
    }

    pub fn focus(&mut self, key: &str) {
        self.runtime.update(|_, tx| tx.focus(key, true));
        self.settle();
    }

    pub fn all(&self) -> Vec<(String, Seen)> {
        let tree = self.runtime.accessibility_json();
        let mut all = Vec::new();
        walk(&tree, &mut |node| all.push((field(node, "key"), seen(node))));
        all
    }

    pub fn find(&self, key: &str) -> Option<Seen> {
        self.all().into_iter().find(|(found, _)| found == key).map(|(_, seen)| seen)
    }

    pub fn see(&self, key: &str) -> Seen {
        self.find(key).unwrap_or_else(|| panic!("nothing announced has the key {key}: {:#?}", self.all()))
    }

    pub fn is_open(&self, key: &str) -> bool {
        self.find(key).is_some()
    }

    pub fn place(&self, key: &str) -> [f32; 4] {
        let found = self.runtime.elements().into_iter().find(|element| element.key.as_deref() == Some(key));
        found.unwrap_or_else(|| panic!("nothing drawn has the key {key}")).rect
    }

    pub fn focused(&self) -> String {
        self.all().into_iter().rfind(|(key, seen)| seen.is("focused") && !key.is_empty()).map(|(key, _)| key).unwrap_or_default()
    }

    pub fn written(&self, key: &str) -> String {
        self.see(key).value
    }

    pub fn active(&self) -> String {
        let tree = self.runtime.accessibility_json();
        let mut active = String::new();
        walk(&tree, &mut |node| {
            if let Some(named) = node.get("active_descendant") {
                active = said(named);
            }
        });
        active
    }

    pub fn answer(&self) -> String {
        self.see("answer").name
    }

    pub fn outside(&self) -> Vec<HostRequest> {
        self.desk.asked.borrow().clone()
    }
}
