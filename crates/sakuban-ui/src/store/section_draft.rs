#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct SectionDraft {
    pub title: String,
    pub body: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OpenedSection {
    pub level: u8,
    pub gap: usize,
    pub draft: SectionDraft,
}

pub fn open_section(_source: &str) -> OpenedSection {
    todo!()
}

pub fn title_text(_title: &str) -> String {
    todo!()
}

pub fn draft_source(_opened: &OpenedSection, _draft: &SectionDraft) -> String {
    todo!()
}

pub fn first_chapter_source(_draft: &SectionDraft) -> String {
    todo!()
}
