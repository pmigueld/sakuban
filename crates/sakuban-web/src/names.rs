use sakuban_core::ApiError;

pub fn safe_spec_path(input: &str) -> Result<String, ApiError> {
    if input.trim().is_empty() {
        return Err(ApiError::Invalid("path is required".into()));
    }
    let raw = input.replace('\\', "/");
    if raw.starts_with('/') || names_a_drive(&raw) || raw.contains('\0') {
        return Err(ApiError::Invalid("path must be relative to the specification folder".into()));
    }
    let normal = normalize(&raw);
    if normal.split('/').any(|segment| segment.is_empty() || segment.starts_with('.')) {
        return Err(ApiError::Invalid("path may not leave the specification folder or name hidden files".into()));
    }
    if !is_markdown(&normal) {
        return Err(ApiError::Invalid("chapters must be .md files".into()));
    }
    Ok(normal)
}

pub fn is_markdown(path: &str) -> bool {
    path.len() >= 3 && path.is_char_boundary(path.len() - 3) && path[path.len() - 3..].eq_ignore_ascii_case(".md")
}

pub fn split_folder(path: &str) -> (Vec<&str>, &str) {
    let mut folders: Vec<&str> = path.split('/').collect();
    let name = folders.pop().unwrap_or_default();
    (folders, name)
}

pub(crate) fn names_a_drive(path: &str) -> bool {
    let bytes = path.as_bytes();
    bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':'
}

fn normalize(path: &str) -> String {
    let mut segments: Vec<&str> = Vec::new();
    for segment in path.split('/') {
        match segment {
            "" | "." => {}
            ".." if segments.last().is_some_and(|last| *last != "..") => {
                segments.pop();
            }
            _ => segments.push(segment),
        }
    }
    let mut normal = segments.join("/");
    if path.ends_with('/') {
        normal.push('/');
    }
    normal
}
