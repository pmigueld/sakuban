pub const HISTORY_LIMIT: usize = 100;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HistoryEntry {
    pub seq: u64,
    pub key: String,
    pub path: String,
    pub before: String,
    pub after: String,
    pub selected_before: Option<String>,
    pub selected_after: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct EditHistory {
    undo: Vec<HistoryEntry>,
    redo: Vec<HistoryEntry>,
}

impl EditHistory {
    pub fn record(&mut self, entry: HistoryEntry) {
        self.redo.clear();
        let at = self.undo.iter().position(|other| other.seq > entry.seq).unwrap_or(self.undo.len());
        self.undo.insert(at, entry);
        self.keep_latest();
    }

    pub fn take_undo(&mut self) -> Option<HistoryEntry> {
        self.undo.pop()
    }

    pub fn take_redo(&mut self) -> Option<HistoryEntry> {
        self.redo.pop()
    }

    pub fn push_undo(&mut self, entry: HistoryEntry) {
        self.undo.push(entry);
        self.keep_latest();
    }

    fn keep_latest(&mut self) {
        let over = self.undo.len().saturating_sub(HISTORY_LIMIT);
        self.undo.drain(..over);
    }

    pub fn push_redo(&mut self, entry: HistoryEntry) {
        self.redo.push(entry);
    }

    pub fn clear(&mut self) {
        *self = Self::default();
    }

    pub fn undo_entries(&self) -> &[HistoryEntry] {
        &self.undo
    }

    pub fn redo_entries(&self) -> &[HistoryEntry] {
        &self.redo
    }
}
