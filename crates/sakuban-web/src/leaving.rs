use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Leftover {
    pub document: String,
    pub path: String,
    pub content: String,
    pub base_hash: Option<String>,
}

pub fn to_store(leftovers: &[Leftover]) -> String {
    serde_json::to_string(leftovers).unwrap_or_default()
}

pub fn from_store(text: &str) -> Vec<Leftover> {
    serde_json::from_str(text).unwrap_or_default()
}
