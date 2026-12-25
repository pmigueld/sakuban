use sakuban_ui::RecentFolder;

pub fn named_apart(names: Vec<String>) -> Vec<RecentFolder> {
    let mut recent: Vec<RecentFolder> = Vec::with_capacity(names.len());
    for name in names {
        let mut path = name.clone();
        let mut number = 1;
        while recent.iter().any(|folder| folder.path == path) {
            number += 1;
            path = format!("{name} ({number})");
        }
        recent.push(RecentFolder { name, path });
    }
    recent
}
