mod contents;
mod finding;
mod frame;
mod keys;
mod top_bar;
mod welcome;

use rune::rune_json::Value;
use rune::{Key, KeyEvent, Mods};

use sakuban_core::{SpecFile, SpecWorkspace, hash_text};

use crate::support::{Fake, Window};

pub const ENGINE: &str =
    "# Engine\n\nHow work is done.\n\n## Runs <!-- section:id=\"runs\" status=\"done\" -->\n\nA run is one try.\n\n## Agents\n\nWho does it.\n";
pub const INTERFACE: &str = "# Interface\n\nWhat a person sees.\n\n## Margin\n\nBeside the text.\n";

pub fn files() -> [(&'static str, &'static str); 2] {
    [("01-engine.md", ENGINE), ("02-interface.md", INTERFACE)]
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Seen {
    pub key: String,
    pub role: String,
    pub name: String,
    pub description: String,
    pub states: Vec<String>,
    pub level: Option<u64>,
    pub bounds: Vec<f64>,
    pub under: Vec<String>,
}

impl Seen {
    pub fn is(&self, state: &str) -> bool {
        self.states.iter().any(|seen| seen == state)
    }
}

fn gather(node: &Value, under: &[String], all: &mut Vec<Seen>) {
    let text = |name: &str| node.get(name).and_then(Value::as_str).unwrap_or_default().to_owned();
    let states = node.get("states").and_then(Value::as_array).into_iter().flatten();
    let seen = Seen {
        key: text("key"),
        role: text("role"),
        name: text("name"),
        description: text("description"),
        states: states.filter_map(Value::as_str).map(str::to_owned).collect(),
        level: node.get("level").and_then(Value::as_u64),
        bounds: node.get("bounds").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_f64).collect(),
        under: under.to_vec(),
    };
    let mut beneath = under.to_vec();
    beneath.push(seen.key.clone());
    all.push(seen);
    for child in node.get("children").and_then(Value::as_array).into_iter().flatten() {
        gather(child, &beneath, all);
    }
}

impl Window {
    pub fn all(&self) -> Vec<Seen> {
        let mut all = Vec::new();
        gather(&self.app.accessibility_json(), &[], &mut all);
        all
    }

    pub fn find(&self, key: &str) -> Option<Seen> {
        self.all().into_iter().find(|seen| seen.key == key)
    }

    pub fn see(&self, key: &str) -> Seen {
        self.find(key).unwrap_or_else(|| panic!("nothing announced has the key {key}: {:#?}", self.keys_shown()))
    }

    pub fn shows(&self, key: &str) -> bool {
        self.app.find(key).is_some()
    }

    pub fn place(&self, key: &str) -> [f32; 4] {
        let found = self.app.elements().into_iter().find(|element| element.key.as_deref() == Some(key) && !element.exiting);
        found.unwrap_or_else(|| panic!("nothing on screen has the key {key}")).target
    }

    pub fn with_role(&self, role: &str) -> Vec<Seen> {
        self.all().into_iter().filter(|seen| seen.role == role).collect()
    }

    pub fn names(&self, role: &str) -> Vec<String> {
        self.with_role(role).into_iter().map(|seen| seen.name).collect()
    }

    pub fn said(&self, words: &str) -> bool {
        self.all().iter().any(|seen| seen.name.contains(words))
    }

    fn keys_shown(&self) -> Vec<String> {
        self.all().into_iter().map(|seen| seen.key).filter(|key| !key.is_empty()).collect()
    }

    pub fn focused(&self) -> String {
        self.app.elements().into_iter().rfind(|element| element.focused && !element.exiting).and_then(|element| element.key).unwrap_or_default()
    }

    pub fn focus(&mut self, key: &str) {
        self.app.update(|_, tx| tx.focus(key, true));
        self.rest();
    }

    pub fn press(&mut self, key: Key) {
        self.press_with(key, Mods::NONE);
    }

    pub fn press_with(&mut self, key: Key, mods: Mods) {
        self.app.key(KeyEvent { key, mods });
        self.rest();
    }

    pub fn write(&mut self, text: &str) {
        for char in text.chars() {
            self.press(Key::Text(char.to_string()));
        }
    }

    pub fn hover(&mut self, key: &str) -> String {
        let bounds: Vec<f32> = self.see(key).bounds.iter().map(|side| *side as f32).collect();
        self.hover_at(bounds[0] + bounds[2] / 2.0, bounds[1] + bounds[3] / 2.0)
    }

    pub fn hover_at(&mut self, x: f32, y: f32) -> String {
        self.app.pointer_move(1.0, 1.0);
        self.rest();
        self.app.pointer_move(x, y);
        for _ in 0..3 {
            self.rest();
        }
        self.app.help_tooltip().map(|(tip, _)| tip.to_owned()).unwrap_or_default()
    }

    pub fn tip(&self, text: &str) -> bool {
        self.all().iter().any(|seen| seen.description == text)
    }

    pub fn rest(&mut self) {
        for _ in 0..40 {
            self.app.frame(1.0 / 60.0);
        }
        self.settle();
    }

    pub fn tap(&mut self, key: &str) {
        self.app.click(key);
        self.rest();
    }
}

pub fn spec_of(files: &[(String, String)]) -> SpecWorkspace {
    let file = |(path, content): &(String, String)| SpecFile { path: path.clone(), content: content.as_str().into(), hash: hash_text(content), mtime_ms: 0.0 };
    SpecWorkspace::build(&files.iter().map(file).collect::<Vec<_>>(), None)
}

pub fn letter(char: char) -> Key {
    Key::Text(char.to_string())
}

pub fn open() -> Window {
    let mut window = Window::with(&files());
    window.rest();
    window
}

pub fn open_over(fake: Fake) -> Window {
    open_sized(fake, sakuban_ui::WINDOW_SIZE)
}

pub fn open_sized(fake: Fake, size: (f32, f32)) -> Window {
    let mut window = Window::over(fake, size);
    window.rest();
    window
}
