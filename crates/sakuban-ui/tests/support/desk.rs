use rune::Tx;
use sakuban_core::{Section, SpecFile};
use sakuban_ui::{AppState, HostReply};

use super::fake::{Fake, shared};

pub struct Desk {
    pub state: AppState,
    pub tx: Tx,
    pub fake: Fake,
    pub now: f64,
}

impl Desk {
    pub fn closed(fake: Fake) -> Self {
        Self { state: AppState::new(shared(&fake), fake.inbox.clone()), tx: Tx::default(), fake, now: 0.0 }
    }

    pub fn over(fake: Fake) -> Self {
        let mut desk = Self::closed(fake);
        desk.fake.connect(true);
        desk.open_folder("/ws");
        desk
    }

    pub fn with(files: &[(&str, &str)]) -> Self {
        Self::over(Fake::desktop(files))
    }

    pub fn open_folder(&mut self, root: &str) {
        self.fake.host_says(HostReply { open: Some(root.into()), ..HostReply::default() });
        self.settle();
    }

    pub fn act<R>(&mut self, act: impl FnOnce(&mut AppState, &mut Tx) -> R) -> R {
        let answer = act(&mut self.state, &mut self.tx);
        self.settle();
        answer
    }

    pub fn settle(&mut self) -> bool {
        let mut changed = self.state.poll(self.now, &mut self.tx);
        for _ in 0..1000 {
            if self.fake.inbox.is_empty() {
                break;
            }
            changed |= self.state.poll(self.now, &mut self.tx);
        }
        assert!(self.fake.inbox.is_empty(), "the store keeps asking");
        changed
    }

    pub fn content(&self, key: &str) -> String {
        self.state.spec.chapter(key).map(|chapter| chapter.content.to_string()).unwrap_or_default()
    }

    pub fn section(&self, reference: &str) -> &Section {
        self.state.spec.section(reference).unwrap_or_else(|| panic!("{reference} is not in the document"))
    }

    pub fn file(&self, path: &str) -> &SpecFile {
        self.state.files.iter().find(|file| file.path == path).unwrap_or_else(|| panic!("{path} is not in the workspace"))
    }

    pub fn said(&self) -> Vec<&str> {
        self.state.notices.iter().map(|notice| notice.text.as_str()).collect()
    }

    pub fn history(&self) -> (usize, usize) {
        (self.state.history.undo_entries().len(), self.state.history.redo_entries().len())
    }
}
