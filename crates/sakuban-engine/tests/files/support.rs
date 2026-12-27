use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex, Once};
use std::time::{Duration, Instant};

use sakuban_core::ServerEvent;
use sakuban_engine::context::Context;

pub const INTRO: &str = "---\ntitle: Introduction\n---\n\n# Intro <!-- section:id=\"intro\" -->\n\nThe product in one line.\n\n## Goals <!-- section:id=\"goals\" -->\n\nBuild a feature. See [[02-other#detail]].\n\n## Non-goals\n\nNothing else.\n";

pub const OTHER: &str = "# Other <!-- section:id=\"other\" -->\n\nOther chapter.\n\n## Detail <!-- section:id=\"detail\" -->\n\nDetails.\n";

pub struct Folder(PathBuf);

impl Folder {
    pub fn new() -> Self {
        static NEXT: AtomicU32 = AtomicU32::new(0);
        isolate();
        let name = format!("sakuban-files-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed));
        let path = fs::canonicalize(std::env::temp_dir()).unwrap().join(name);
        fs::create_dir_all(&path).unwrap();
        Self(path)
    }

    pub fn holding(files: &[(&str, &str)]) -> Self {
        let folder = Self::new();
        for (path, content) in files {
            write(&folder.join(path), content);
        }
        folder
    }

    pub fn path(&self) -> &Path {
        &self.0
    }

    pub fn join(&self, path: impl AsRef<Path>) -> PathBuf {
        self.0.join(path)
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn isolate() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        let home = Path::new(env!("CARGO_TARGET_TMPDIR")).join("sakuban-files-home");
        fs::create_dir_all(&home).unwrap();
        let (settings, temp) = (home.join("gitconfig"), home.join(format!("gitconfig-{}", std::process::id())));
        fs::write(&temp, "[commit]\n\tgpgsign = false\n[maintenance]\n\tauto = false\n[gc]\n\tauto = 0\n").unwrap();
        fs::rename(&temp, &settings).unwrap();
        let set =
            [("HOME", home.clone()), ("SAKUBAN_HOME", home.join("sakuban")), ("GIT_CONFIG_GLOBAL", settings), ("GIT_CONFIG_NOSYSTEM", PathBuf::from("1"))];
        for (key, value) in set {
            unsafe { std::env::set_var(key, value) };
        }
        for key in
            ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL", "SAKUBAN_ROOT"]
        {
            unsafe { std::env::remove_var(key) };
        }
    });
}

pub fn write(path: &Path, content: &str) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, content).unwrap();
}

pub fn attempt_git(cwd: &Path, args: &[&str]) -> Option<String> {
    isolate();
    let output = Command::new("git").args(args).current_dir(cwd).env("GIT_TERMINAL_PROMPT", "0").stdin(Stdio::null()).output().unwrap();
    output.status.success().then(|| String::from_utf8_lossy(&output.stdout).trim_end_matches('\n').to_owned())
}

pub fn git(cwd: &Path, args: &[&str]) -> String {
    attempt_git(cwd, args).unwrap_or_else(|| panic!("git {args:?} failed in {}", cwd.display()))
}

pub fn start_repository(root: &Path) {
    git(root, &["init", "-q", "-b", "main", "--template="]);
    git(root, &["config", "user.name", "Test Author"]);
    git(root, &["config", "user.email", "author@example.com"]);
}

pub fn commit_all(root: &Path, message: &str) {
    git(root, &["add", "-A"]);
    git(root, &["commit", "-q", "--allow-empty", "-m", message]);
}

pub struct Workspace {
    pub root: PathBuf,
    pub home: PathBuf,
    pub ctx: Context,
    events: Arc<Mutex<Vec<ServerEvent>>>,
    _base: Folder,
}

impl Workspace {
    pub fn new() -> Self {
        Self::holding(&[("spec/01-intro.md", INTRO), ("spec/02-other.md", OTHER), ("src/app.txt", "app\n")])
    }

    pub fn holding(files: &[(&str, &str)]) -> Self {
        let workspace = Self::uncommitted(files);
        commit_all(&workspace.root, "Initial");
        workspace
    }

    pub fn uncommitted(files: &[(&str, &str)]) -> Self {
        let workspace = Self::without_repository(files);
        start_repository(&workspace.root);
        workspace
    }

    pub fn without_repository(files: &[(&str, &str)]) -> Self {
        let base = Folder::new();
        let (root, home) = (base.join("workspace"), base.join("home"));
        fs::create_dir_all(&root).unwrap();
        fs::create_dir_all(&home).unwrap();
        for (path, content) in files {
            write(&root.join(path), content);
        }
        let events = Arc::<Mutex<Vec<ServerEvent>>>::default();
        let sink = events.clone();
        let ctx = Context::open(&root, Some(&home), Arc::new(move |event| sink.lock().unwrap().push(event))).unwrap();
        Self { root, home, ctx, events, _base: base }
    }

    pub fn write(&self, path: &str, content: &str) {
        write(&self.root.join(path), content);
    }

    pub fn read(&self, path: &str) -> String {
        fs::read_to_string(self.root.join(path)).unwrap()
    }

    pub fn git(&self, args: &[&str]) -> String {
        git(&self.root, args)
    }

    pub fn commit(&self, message: &str) {
        commit_all(&self.root, message);
    }

    pub fn events(&self) -> Vec<ServerEvent> {
        self.events.lock().unwrap().clone()
    }

    pub fn take_events(&self) -> Vec<ServerEvent> {
        std::mem::take(&mut self.events.lock().unwrap())
    }
}

pub fn rerun(test: &str, variables: &[(&str, &str)]) {
    let child = Command::new(std::env::current_exe().unwrap()).args(["--exact", test, "--nocapture"]).envs(variables.iter().copied()).output().unwrap();
    assert!(child.status.success(), "{}{}", String::from_utf8_lossy(&child.stdout), String::from_utf8_lossy(&child.stderr));
}

pub fn permit(path: &Path, mode: u32) {
    fs::set_permissions(path, fs::Permissions::from_mode(mode)).unwrap();
}

pub fn queue(path: &Path) {
    let name = std::ffi::CString::new(path.to_str().unwrap()).unwrap();
    assert_eq!(unsafe { libc::mkfifo(name.as_ptr(), 0o600) }, 0);
}

pub fn program(path: &Path, script: &str) {
    write(path, script);
    fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
}

pub fn found_git() -> String {
    String::from_utf8(Command::new("sh").args(["-c", "command -v git"]).output().unwrap().stdout).unwrap().trim().to_owned()
}

pub fn quiet() -> sakuban_engine::EventSink {
    Arc::new(|_| {})
}

pub fn wait_for<T>(what: &str, mut probe: impl FnMut() -> Option<T>) -> T {
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        if let Some(value) = probe() {
            return value;
        }
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(5));
    }
}

pub fn names_in(folder: &Path) -> Vec<String> {
    let names = fs::read_dir(folder).unwrap().map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned());
    let mut names: Vec<_> = names.filter(|name| !name.starts_with("._")).collect();
    names.sort();
    names
}

pub struct Dice(u64);

impl Dice {
    pub fn new(seed: u64) -> Self {
        Self(seed)
    }

    pub fn below(&mut self, limit: usize) -> usize {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut mixed = self.0;
        mixed = (mixed ^ (mixed >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        mixed = (mixed ^ (mixed >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        ((mixed ^ (mixed >> 31)) % limit as u64) as usize
    }

    pub fn pick<'a, T>(&mut self, items: &'a [T]) -> &'a T {
        &items[self.below(items.len())]
    }

    pub fn word(&mut self, letters: &str, longest: usize) -> String {
        let letters: Vec<char> = letters.chars().collect();
        (0..=self.below(longest)).map(|_| *self.pick(&letters)).collect()
    }
}
