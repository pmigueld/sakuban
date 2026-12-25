use std::collections::{BTreeMap, BTreeSet, HashMap};

use sakuban_core::{LineageStep, Section, SectionStatus, SpecWorkspace, split_ref};

use crate::store::runs::RunBadge;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Folded {
    pub chapter: String,
    pub path: String,
    pub open: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ContentsRow {
    pub key: String,
    pub value: String,
    pub opens: Option<String>,
    pub title: String,
    pub tip: String,
    pub level: u32,
    pub position: usize,
    pub siblings: usize,
    pub branch: bool,
    pub lineage: bool,
    pub here: bool,
    pub selected: bool,
    pub runs: Option<RunBadge>,
    pub status: Option<SectionStatus>,
    pub chapter: Option<Folded>,
    pub parent: Option<usize>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ContentsRows {
    pub rows: Vec<ContentsRow>,
    pub at_key: HashMap<String, usize>,
}

impl ContentsRows {
    pub fn selected(&self) -> Option<&ContentsRow> {
        self.rows.iter().find(|row| row.selected)
    }

    pub fn row(&self, key: &str) -> Option<(usize, &ContentsRow)> {
        let at = *self.at_key.get(key)?;
        Some((at, &self.rows[at]))
    }

    fn push(&mut self, row: ContentsRow) -> usize {
        let at = self.rows.len();
        self.at_key.insert(row.key.clone(), at);
        self.rows.push(row);
        at
    }
}

pub fn row_key(kind: &str, name: &str) -> String {
    format!("contents-{kind}:{}", name.replace('%', "%25").replace('/', "%2F"))
}

struct Seen<'a> {
    selected: Option<&'a str>,
    viewed: Option<&'a str>,
    lineage: BTreeSet<&'a str>,
    runs: &'a BTreeMap<String, RunBadge>,
}

pub fn contents_rows(
    spec: &SpecWorkspace,
    selected: Option<&str>,
    viewed: Option<&str>,
    closed: &BTreeSet<String>,
    runs: &BTreeMap<String, RunBadge>,
) -> ContentsRows {
    let above = selected.and_then(|reference| spec.section(reference)).map(|section| spec.lineage(section)).unwrap_or_default();
    let lineage = above.into_iter().filter_map(|step| if let LineageStep::Section(section) = step { Some(section.reference.as_str()) } else { None });
    let seen = Seen { selected, viewed, lineage: lineage.collect(), runs };
    let here = viewed.map(|reference| split_ref(reference).0);
    let mut built = ContentsRows::default();
    for (at, chapter) in spec.chapters.iter().enumerate() {
        let title = chapter.sections.first().filter(|first| first.level == 1 && first.title == chapter.title);
        let open = !closed.contains(&chapter.key);
        let value = title.map_or_else(|| format!("chapter:{}", chapter.key), |title| title.reference.clone());
        let selected = selected == Some(value.as_str());
        let below: Vec<&Section> = chapter.sections.iter().skip(usize::from(title.is_some())).collect();
        let viewing_title = title.is_some_and(|title| viewed == Some(&title.reference));
        let root = built.push(ContentsRow {
            key: row_key("chapter", &chapter.key),
            opens: chapter.sections.first().map(|first| first.reference.clone()),
            title: chapter.title.clone(),
            tip: chapter.path.clone(),
            level: 1,
            position: at + 1,
            siblings: spec.chapters.len(),
            branch: !below.is_empty(),
            lineage: false,
            here: !selected && (viewing_title || (!open && here.as_ref() == Some(&chapter.key))),
            selected,
            runs: title.and_then(|title| runs.get(&title.reference).copied()),
            status: title.and_then(|title| title.status),
            chapter: Some(Folded { chapter: chapter.key.clone(), path: chapter.path.clone(), open }),
            parent: None,
            value,
        });
        if open {
            let mut children: HashMap<Option<&str>, Vec<&Section>> = HashMap::new();
            let shown: BTreeSet<&str> = below.iter().map(|section| section.id.as_str()).collect();
            for section in &below {
                let parent = section.parent_id.as_deref().filter(|parent| shown.contains(parent));
                children.entry(parent).or_default().push(section);
            }
            walk(&mut built, &children, None, (2, root), &seen);
        }
    }
    built
}

fn walk(built: &mut ContentsRows, children: &HashMap<Option<&str>, Vec<&Section>>, of: Option<&str>, (level, parent): (u32, usize), seen: &Seen) {
    let Some(siblings) = children.get(&of) else { return };
    for (at, section) in siblings.iter().enumerate() {
        let reference = section.reference.as_str();
        let selected = seen.selected == Some(reference);
        let branch = children.contains_key(&Some(section.id.as_str()));
        let row = built.push(ContentsRow {
            key: row_key("section", reference),
            value: reference.into(),
            opens: Some(reference.into()),
            title: section.title.clone(),
            tip: reference.into(),
            level,
            position: at + 1,
            siblings: siblings.len(),
            branch,
            lineage: seen.lineage.contains(reference),
            here: seen.viewed == Some(reference) && !selected,
            selected,
            runs: seen.runs.get(reference).copied(),
            status: section.status,
            chapter: None,
            parent: Some(parent),
        });
        if branch {
            walk(built, children, Some(&section.id), (level + 1, row), seen);
        }
    }
}
