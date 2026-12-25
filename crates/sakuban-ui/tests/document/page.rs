use std::rc::Rc;

use rune::rune_json::Value;
use rune::{App, AppSpec, Env, Key, KeyEvent, Mods, Runtime, Tx};
use sakuban_ui::state::{Layout, ViewFn};
use sakuban_ui::{AppState, HostReply, theme};

use crate::support::Fake;

const FRAME: f64 = 1.0 / 60.0;

pub const PLAIN: Mods = Mods { shift: false, cmd: false, alt: false, ctrl: false, logo: false };
pub const COMMAND: Mods = Mods { cmd: true, ..PLAIN };
pub const SHIFT: Mods = Mods { shift: true, ..PLAIN };

pub struct Page {
    pub app: Runtime<AppState>,
    pub fake: Fake,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Seen {
    pub key: String,
    pub role: String,
    pub name: String,
    pub value: String,
    pub states: Vec<String>,
}

impl Seen {
    pub fn is(&self, state: &str) -> bool {
        self.states.iter().any(|seen| seen == state)
    }
}

fn walk(node: &Value, seen: &mut Vec<Seen>) {
    let field = |name: &str| node.get(name).and_then(Value::as_str).unwrap_or_default().to_owned();
    let states = node.get("states").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(str::to_owned).collect();
    seen.push(Seen { key: field("key"), role: field("role"), name: field("name"), value: field("value"), states });
    for child in node.get("children").and_then(Value::as_array).into_iter().flatten() {
        walk(child, seen);
    }
}

impl Page {
    pub fn showing(view: ViewFn, fake: Fake, size: (f32, f32)) -> Self {
        let mut spec = AppSpec::new("Sakuban", size, AppState::for_scene, view);
        spec.fonts = theme::fonts::FILES;
        spec.families = theme::fonts::FAMILIES;
        spec.setup = Some(|state: &mut AppState, waker| {
            state.inbox.set_waker(waker.clone());
            state.waker = Some(waker);
        });
        spec.poll = Some(|state: &mut AppState, now, tx| state.poll(now, tx));
        let (backend, inbox) = (Rc::new(fake.clone()), fake.inbox.clone());
        let app = App::new(spec).init(move || AppState::new(backend, inbox));
        let mut page = Self { app: app.headless_runtime(size, Env::new(false, 1.0)), fake };
        page.fake.connect(true);
        page.fake.host_says(HostReply { open: Some("/ws".into()), ..HostReply::default() });
        page.settle();
        page.act(|state, _| state.layout = Layout::Page);
        page
    }

    pub fn act<R>(&mut self, act: impl FnOnce(&mut AppState, &mut Tx) -> R) -> R {
        let mut answer = None;
        self.app.update(|state, tx| answer = Some(act(state, tx)));
        self.settle();
        answer.unwrap()
    }

    pub fn wait(&mut self, seconds: f64) {
        for _ in 0..(seconds / FRAME).ceil() as usize {
            self.app.frame(FRAME);
        }
    }

    pub fn settle(&mut self) {
        for _ in 0..1000 {
            self.app.frame(FRAME);
            if self.fake.inbox.is_empty() {
                self.wait(0.5);
                return;
            }
        }
        panic!("the interface keeps asking");
    }

    pub fn press(&mut self, key: Key) {
        self.press_with(key, PLAIN);
    }

    pub fn press_with(&mut self, key: Key, mods: Mods) {
        self.app.key(KeyEvent { key, mods });
        self.settle();
    }

    pub fn write(&mut self, text: &str) {
        for char in text.chars() {
            self.app.key(KeyEvent::from(Key::Text(char.to_string())));
        }
        self.settle();
    }

    pub fn click(&mut self, key: &str) {
        self.app.click(key);
        self.settle();
    }

    pub fn seen(&self) -> Vec<Seen> {
        let mut seen = Vec::new();
        walk(&self.app.accessibility_json(), &mut seen);
        seen
    }

    pub fn find(&self, key: &str) -> Option<Seen> {
        self.seen().into_iter().find(|seen| seen.key == key)
    }

    pub fn see(&self, key: &str) -> Seen {
        self.find(key).unwrap_or_else(|| panic!("nothing announced has the key {key}: {:#?}", self.seen()))
    }

    pub fn says(&self, text: &str) -> bool {
        self.seen().iter().any(|seen| seen.name.contains(text) || seen.value.contains(text))
    }

    pub fn at(&self, key: &str) -> [f32; 4] {
        let shown = self.app.elements().into_iter().find(|element| element.key.as_deref() == Some(key));
        shown.unwrap_or_else(|| panic!("{key} is not built")).rect
    }

    pub fn is_built(&self, key: &str) -> bool {
        self.app.elements().iter().any(|element| element.key.as_deref() == Some(key))
    }

    pub fn within(&self, outer: &str, inner: &str) -> bool {
        let (outer, inner) = (format!("{outer}/"), format!("/{inner}"));
        self.app.elements().iter().any(|element| element.path.contains(&outer) && element.path.ends_with(&inner))
    }

    pub fn press_at(&mut self, (x, y): (f32, f32), times: usize) {
        self.app.pointer_move(x, y);
        self.app.frame(FRAME);
        for _ in 0..times {
            self.app.pointer_down(x, y);
            self.app.pointer_up(x, y);
            self.app.frame(FRAME);
        }
        self.settle();
    }

    pub fn wheel(&mut self, by: f32) {
        self.app.wheel(400.0, 300.0, by);
        self.settle();
    }

    pub fn focused(&self) -> String {
        self.seen().into_iter().rfind(|seen| seen.is("focused") && !seen.key.is_empty()).map(|seen| seen.key).unwrap_or_default()
    }
}
