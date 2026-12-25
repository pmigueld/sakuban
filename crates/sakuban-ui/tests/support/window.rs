use rune::{Env, Runtime, Tx};
use sakuban_ui::{AppState, HostReply};

use super::fake::{Fake, shared};

pub struct Window {
    pub app: Runtime<AppState>,
    pub fake: Fake,
}

impl Window {
    pub fn with(files: &[(&str, &str)]) -> Self {
        Self::over(Fake::desktop(files), sakuban_ui::WINDOW_SIZE)
    }

    pub fn over(fake: Fake, size: (f32, f32)) -> Self {
        let app = sakuban_ui::app(shared(&fake), fake.inbox.clone()).headless_runtime(size, Env::new(true, 1.0));
        let mut window = Self { app, fake };
        window.fake.connect(true);
        window.fake.host_says(HostReply { open: Some("/ws".into()), ..HostReply::default() });
        window.settle();
        window
    }

    pub fn act(&mut self, act: impl FnOnce(&mut AppState, &mut Tx)) {
        self.app.update(act);
        self.settle();
    }

    pub fn click(&mut self, key: &str) {
        self.app.click(key);
        self.settle();
    }

    pub fn wait(&mut self, seconds: f64) {
        self.app.frame(seconds);
        self.settle();
    }

    pub fn settle(&mut self) {
        self.app.frame(0.0);
        for _ in 0..1000 {
            if self.fake.inbox.is_empty() {
                return;
            }
            self.app.frame(0.0);
        }
        panic!("the interface keeps asking");
    }
}
