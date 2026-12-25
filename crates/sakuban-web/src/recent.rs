use sakuban_ui::RecentFolder;

pub fn named_apart(folders: Vec<(String, String)>) -> Vec<RecentFolder> {
    let mut recent: Vec<RecentFolder> = Vec::with_capacity(folders.len());
    for (id, name) in folders {
        let mut path = name.clone();
        let mut number = 1;
        while recent.iter().any(|folder| folder.path == path) {
            number += 1;
            path = format!("{name} ({number})");
        }
        recent.push(RecentFolder { id, name, path });
    }
    recent
}
