use std::cmp::Ordering;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::{Arc, OnceLock};

use crate::parse::{file_name, parse_chapter, slugify, without_extension, without_number};
use crate::text::{compare_utf16, trim, trim_end, trim_start};
use crate::types::*;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct SectionIndex {
    pub chapter: usize,
    pub section: usize,
}

#[derive(Clone, Debug, Default)]
pub struct SpecWorkspace {
    pub chapters: Vec<Arc<Chapter>>,
    pub order: Vec<SectionIndex>,
    pub by_ref: HashMap<String, SectionIndex>,
    names: Vec<Arc<ChapterNames>>,
    links: Arc<LinkIndex>,
    outbound: Vec<Arc<OnceLock<Outbound>>>,
}

type Outbound = Vec<Vec<SectionIndex>>;

#[derive(Debug)]
struct ChapterNames {
    key: String,
    ids_and_slugs: Vec<(String, String)>,
    by_id: HashMap<String, usize>,
    by_slug: HashMap<String, Vec<usize>>,
}

#[derive(Debug, Default)]
struct LinkIndex {
    by_key: HashMap<String, usize>,
    by_alias: [HashMap<String, usize>; 3],
    by_id: HashMap<String, Vec<SectionIndex>>,
}

enum Destination {
    Section(SectionIndex),
    Chapter(usize),
    Ambiguous(Vec<SectionIndex>),
    Broken,
}

#[derive(Clone, Debug)]
pub enum LineageStep<'a> {
    Preamble(&'a Chapter),
    Section(&'a Section),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NavDirection {
    Prev,
    Next,
    Parent,
    Child,
}

impl ChapterNames {
    fn of(chapter: &Chapter) -> Self {
        let ids_and_slugs: Vec<(String, String)> = chapter.sections.iter().map(|section| (section.id.clone(), slugify(&section.title))).collect();
        let mut by_slug: HashMap<String, Vec<usize>> = HashMap::new();
        for (at, (_, slug)) in ids_and_slugs.iter().enumerate() {
            by_slug.entry(slug.clone()).or_default().push(at);
        }
        let by_id = ids_and_slugs.iter().enumerate().map(|(at, (id, _))| (id.clone(), at)).collect();
        Self { key: chapter.key.clone(), ids_and_slugs, by_id, by_slug }
    }

    fn same_as(&self, other: &Self) -> bool {
        self.key == other.key && self.ids_and_slugs == other.ids_and_slugs
    }
}

impl LinkIndex {
    fn of(names: &[Arc<ChapterNames>]) -> Self {
        let mut index = Self::default();
        for (chapter, names) in names.iter().enumerate() {
            index.by_key.insert(names.key.clone(), chapter);
            for (section, (id, _)) in names.ids_and_slugs.iter().enumerate() {
                let at = SectionIndex { chapter, section };
                match index.by_id.get_mut(id) {
                    Some(sections) => sections.push(at),
                    None => drop(index.by_id.insert(id.clone(), vec![at])),
                }
            }
        }
        for names in names {
            let chapter = index.by_key[&names.key];
            for (known, alias) in index.by_alias.iter_mut().zip(chapter_names(&names.key)) {
                known.entry(alias.to_lowercase()).or_insert(chapter);
            }
        }
        index
    }
}

impl Destination {
    fn one_of(mut matches: Vec<SectionIndex>) -> Option<Self> {
        match matches.len() {
            0 => None,
            1 => matches.pop().map(Self::Section),
            _ => Some(Self::Ambiguous(matches)),
        }
    }
}

impl SpecWorkspace {
    pub fn build(files: &[SpecFile], previous: Option<&SpecWorkspace>) -> Self {
        let mut sorted: Vec<&SpecFile> = files.iter().collect();
        sorted.sort_by(|a, b| compare_paths(&a.path, &b.path));

        let mut ws = Self::default();
        let mut reused = vec![false; previous.map_or(0, |previous| previous.chapters.len())];
        let mut kept: Vec<Option<usize>> = Vec::with_capacity(sorted.len());
        for file in sorted {
            let known = previous.and_then(|previous| Some((previous, previous.unchanged(file)?))).filter(|(_, at)| !reused[*at]);
            if let Some((previous, at)) = known {
                reused[at] = true;
                ws.chapters.push(previous.chapters[at].clone());
                ws.names.push(previous.names[at].clone());
            } else {
                let chapter = parse_chapter(&file.path, file.content.clone(), Some(file.hash.clone()));
                ws.names.push(Arc::new(ChapterNames::of(&chapter)));
                ws.chapters.push(Arc::new(chapter));
            }
            kept.push(known.map(|(_, at)| at));
        }

        let same_names = previous
            .filter(|previous| previous.names.len() == ws.names.len() && previous.names.iter().zip(&ws.names).all(|(a, b)| Arc::ptr_eq(a, b) || a.same_as(b)));
        ws.links = same_names.map_or_else(|| Arc::new(LinkIndex::of(&ws.names)), |previous| previous.links.clone());
        ws.outbound = kept.iter().map(|at| same_names.zip(*at).map(|(previous, at)| previous.outbound[at].clone()).unwrap_or_default()).collect();

        ws.order =
            (0..ws.chapters.len()).flat_map(|chapter| (0..ws.chapters[chapter].sections.len()).map(move |section| SectionIndex { chapter, section })).collect();
        ws.by_ref = ws.order.iter().map(|at| (ws.at(*at).reference.clone(), *at)).collect();
        ws
    }

    fn unchanged(&self, file: &SpecFile) -> Option<usize> {
        let at = *self.links.by_key.get(without_extension(&file.path))?;
        let known = &self.chapters[at];
        let same_text = || Arc::ptr_eq(&known.content, &file.content) || known.content == file.content;
        (known.path == file.path && known.hash == file.hash && same_text()).then_some(at)
    }

    pub(crate) fn chapter_index(&self, key: &str) -> Option<usize> {
        self.links.by_key.get(key).copied()
    }

    pub fn chapter(&self, key: &str) -> Option<&Arc<Chapter>> {
        self.chapter_index(key).map(|at| &self.chapters[at])
    }

    pub fn section(&self, reference: &str) -> Option<&Section> {
        self.by_ref.get(reference).map(|at| self.at(*at))
    }

    pub fn chapter_of(&self, section: &Section) -> Option<&Arc<Chapter>> {
        let holds = |chapter: &&Arc<Chapter>| chapter.sections.as_ptr_range().contains(&std::ptr::from_ref(section));
        let named = self.by_ref.get(&section.reference).map(|at| &self.chapters[at.chapter]);
        named.filter(holds).or_else(|| self.chapters.iter().find(holds))
    }

    pub fn at(&self, index: SectionIndex) -> &Section {
        &self.chapters[index.chapter].sections[index.section]
    }

    pub fn sections(&self) -> impl Iterator<Item = &Section> {
        self.order.iter().map(|index| self.at(*index))
    }

    fn neighbour(&self, section: &Section, id: &str) -> Option<&Section> {
        let chapter = *self.links.by_key.get(&section.chapter_key)?;
        match self.names[chapter].by_id.get(id) {
            Some(section) => Some(self.at(SectionIndex { chapter, section: *section })),
            None => self.section(&format!("{}#{id}", section.chapter_key)),
        }
    }

    pub fn ancestors(&self, section: &Section) -> Vec<&Section> {
        let parent_of = |section: &Section| self.neighbour(section, section.parent_id.as_deref()?);
        let mut chain: Vec<&Section> = std::iter::successors(parent_of(section), |parent| parent_of(parent)).collect();
        chain.reverse();
        chain
    }

    pub fn descendants(&self, section: &Section) -> Vec<&Section> {
        let Some(chapter) = self.chapter(&section.chapter_key) else { return Vec::new() };
        let first = chapter.sections.partition_point(|other| other.heading_line <= section.heading_line);
        chapter.sections[first..].iter().take_while(|other| other.heading_line < section.subtree_end_line).collect()
    }

    pub fn children(&self, section: &Section) -> Vec<&Section> {
        section.child_ids.iter().filter_map(|id| self.neighbour(section, id)).collect()
    }

    pub fn siblings(&self, section: &Section) -> Vec<&Section> {
        let Some(chapter) = self.chapter(&section.chapter_key) else { return Vec::new() };
        chapter.sections.iter().filter(|other| other.parent_id == section.parent_id).collect()
    }

    fn chapter_parent(&self, chapter: &Chapter) -> Option<&Section> {
        match self.destination(&chapter.key, chapter.parent.as_ref()?) {
            Destination::Section(at) => self.section(&self.at(at).reference).filter(|parent| parent.chapter_key != chapter.key),
            _ => None,
        }
    }

    fn steps_within<'a>(&'a self, chapter: &'a Chapter, section: &Section) -> Vec<LineageStep<'a>> {
        let preamble = (!chapter.preamble.is_empty()).then_some(LineageStep::Preamble(chapter));
        preamble.into_iter().chain(self.ancestors(section).into_iter().map(LineageStep::Section)).collect()
    }

    pub fn lineage(&self, section: &Section) -> Vec<LineageStep<'_>> {
        let Some(mut below) = self.chapter(&section.chapter_key) else { return Vec::new() };
        let mut seen = HashSet::from([below.key.as_str()]);
        let mut upwards = vec![self.steps_within(below, section)];
        while let Some(parent) = self.chapter_parent(below).filter(|parent| seen.insert(&parent.chapter_key)) {
            let Some(chapter) = self.chapter(&parent.chapter_key) else { break };
            let mut steps = self.steps_within(chapter, parent);
            steps.push(LineageStep::Section(parent));
            upwards.push(steps);
            below = chapter;
        }
        upwards.into_iter().rev().flatten().collect()
    }

    pub fn resolve_chapter(&self, name: &str) -> Option<&Arc<Chapter>> {
        self.chapter_named(name).map(|at| &self.chapters[at])
    }

    fn chapter_named(&self, name: &str) -> Option<usize> {
        let wanted = wanted_chapter(name)?;
        self.links.by_alias.iter().find_map(|known| known.get(&wanted)).copied()
    }

    fn fragment(&self, chapter: usize, fragment: &str) -> Option<Destination> {
        let names = &self.names[chapter];
        if let Some(section) = names.by_id.get(fragment) {
            return Some(Destination::Section(SectionIndex { chapter, section: *section }));
        }
        let titled = names.by_slug.get(&slugify(fragment))?;
        Destination::one_of(titled.iter().map(|section| SectionIndex { chapter, section: *section }).collect())
    }

    fn destination(&self, from_chapter_key: &str, link: &LinkTarget) -> Destination {
        let named = |part: &Option<String>| part.clone().filter(|part| !part.is_empty());
        let found = match (named(&link.chapter), named(&link.section_id)) {
            (Some(chapter), None) => self.chapter_named(&chapter).map(Destination::Chapter),
            (Some(chapter), Some(id)) => self.chapter_named(&chapter).and_then(|chapter| self.fragment(chapter, &id)),
            (None, Some(id)) => {
                let here = self.links.by_key.get(from_chapter_key).and_then(|chapter| self.fragment(*chapter, &id));
                here.or_else(|| Destination::one_of(self.links.by_id.get(&id).cloned().unwrap_or_default()))
            }
            (None, None) => None,
        };
        found.unwrap_or(Destination::Broken)
    }

    pub fn resolve_link(&self, from_chapter_key: &str, link: &LinkTarget) -> ResolvedLink {
        match self.destination(from_chapter_key, link) {
            Destination::Section(at) => {
                let Section { reference, chapter_key, id, .. } = self.at(at);
                ResolvedLink::Section { reference: reference.clone(), chapter_key: chapter_key.clone(), section_id: id.clone() }
            }
            Destination::Chapter(at) => ResolvedLink::Chapter { chapter_key: self.chapters[at].key.clone() },
            Destination::Ambiguous(matches) => ResolvedLink::Ambiguous { candidates: matches.iter().map(|at| self.at(*at).reference.clone()).collect() },
            Destination::Broken => ResolvedLink::Broken,
        }
    }

    pub fn resolve_stored_ref(&self, reference: &str) -> Option<&Section> {
        self.section(reference).or_else(|| {
            let (_, id) = split_ref(reference);
            let mut marked = self.links.by_id.get(&id?)?.iter().map(|at| self.at(*at)).filter(|section| section.has_marker);
            marked.next().filter(|_| marked.next().is_none())
        })
    }

    fn outbound(&self, chapter: usize) -> &Outbound {
        self.outbound[chapter].get_or_init(|| {
            let sections = self.chapters[chapter].sections.iter();
            let targets = |section: &Section| {
                let found = section.links.iter().filter_map(|link| match self.destination(&section.chapter_key, link) {
                    Destination::Section(at) => Some(at),
                    _ => None,
                });
                found.filter(|at| self.at(*at).reference != section.reference).collect()
            };
            sections.map(targets).collect()
        })
    }

    pub fn backlinks(&self) -> BTreeMap<String, Vec<String>> {
        let refs_repeat = self.by_ref.len() != self.order.len();
        let mut linkers: HashMap<&str, Vec<&str>> = HashMap::new();
        let mut listed: HashSet<(&str, &str)> = HashSet::new();
        for (chapter, outbound) in (0..self.chapters.len()).map(|chapter| (&self.chapters[chapter], self.outbound(chapter))) {
            for (section, targets) in chapter.sections.iter().zip(outbound) {
                let from = section.reference.as_str();
                for target in targets {
                    let to = self.at(*target).reference.as_str();
                    let sources = linkers.entry(to).or_default();
                    if sources.last() != Some(&from) && (!refs_repeat || listed.insert((to, from))) {
                        sources.push(from);
                    }
                }
            }
        }
        linkers.into_iter().map(|(target, sources)| (target.to_owned(), sources.into_iter().map(str::to_owned).collect())).collect()
    }

    pub fn navigate(&self, from: Option<&str>, direction: NavDirection) -> Option<String> {
        let Some(current) = from.and_then(|from| self.by_ref.get(from)) else {
            return self.order.first().map(|first| self.at(*first).reference.clone());
        };
        let section = self.at(*current);
        let beside = |offset: isize| {
            let position = self.order.binary_search_by_key(&(current.chapter, current.section), |at| (at.chapter, at.section)).ok()?;
            self.order.get(position.checked_add_signed(offset)?).map(|at| self.at(*at).reference.clone())
        };
        let in_chapter = |id: &String| format!("{}#{id}", section.chapter_key);
        match direction {
            NavDirection::Prev => beside(-1),
            NavDirection::Next => beside(1),
            NavDirection::Parent => section.parent_id.as_ref().map(in_chapter),
            NavDirection::Child => section.child_ids.first().map(in_chapter),
        }
    }
}

struct NamePart<'a> {
    text: &'a str,
    number: Option<f64>,
}

fn name_parts(name: &str) -> impl Iterator<Item = NamePart<'_>> {
    let mut rest = name;
    std::iter::from_fn(move || {
        let is_number = rest.chars().next()?.is_ascii_digit();
        let end = rest.find(|letter: char| letter.is_ascii_digit() != is_number).unwrap_or(rest.len());
        let (text, after) = rest.split_at(end);
        rest = after;
        Some(NamePart { text, number: is_number.then(|| text.parse().unwrap_or(f64::INFINITY)) })
    })
}

fn compare_names(a: &str, b: &str) -> Ordering {
    let (mut a, mut b) = (name_parts(a), name_parts(b));
    loop {
        let order = match (a.next(), b.next()) {
            (None, None) => return Ordering::Equal,
            (None, Some(_)) => Ordering::Less,
            (Some(_), None) => Ordering::Greater,
            (Some(NamePart { number: Some(a), .. }), Some(NamePart { number: Some(b), .. })) => a.total_cmp(&b),
            (Some(a), Some(b)) => compare_utf16(a.text, b.text),
        };
        if order.is_ne() {
            return order;
        }
    }
}

pub fn compare_paths(a: &str, b: &str) -> Ordering {
    let (lower_a, lower_b) = (a.to_lowercase(), b.to_lowercase());
    let by_folder = lower_a.split('/').zip(lower_b.split('/')).map(|(a, b)| compare_names(a, b)).find(|order| order.is_ne());
    by_folder.unwrap_or_else(|| lower_a.split('/').count().cmp(&lower_b.split('/').count()).then_with(|| compare_utf16(a, b)))
}

pub fn split_ref(reference: &str) -> (String, Option<String>) {
    match reference.split_once('#') {
        Some((key, id)) => (key.to_owned(), Some(id).filter(|id| !id.is_empty()).map(str::to_owned)),
        None => (reference.to_owned(), None),
    }
}

pub fn section_in_chapter<'a>(chapter: &'a Chapter, id: &str) -> Option<&'a Section> {
    chapter.sections.iter().find(|section| section.id == id)
}

fn chapter_names(key: &str) -> [&str; 3] {
    let base = file_name(key);
    [key, base, without_number(base)]
}

fn wanted_chapter(name: &str) -> Option<String> {
    Some(without_extension(trim(name)).to_lowercase()).filter(|wanted| !wanted.is_empty())
}

pub fn resolve_chapter_key(keys: &[&str], name: &str) -> Option<String> {
    let wanted = wanted_chapter(name)?;
    let named = |rank: usize| keys.iter().find(|key| chapter_names(key)[rank].to_lowercase() == wanted);
    (0..3).find_map(named).map(|key| (*key).to_owned())
}

pub fn renamed_chapter_name(keys: &[&str], name: &str, from_key: &str, to_key: &str) -> Option<String> {
    if resolve_chapter_key(keys, name)? != from_key {
        return None;
    }
    let core = trim(name);
    let lead = &name[..name.len() - trim_start(name).len()];
    let trail = &name[trim_end(name).len()..];
    let stem = without_extension(core);
    let extension = &core[stem.len()..];
    let wanted = stem.to_lowercase();
    let rank = chapter_names(from_key).iter().position(|alias| alias.to_lowercase() == wanted).unwrap_or(0);
    let after: Vec<&str> = keys.iter().map(|key| if *key == from_key { to_key } else { key }).collect();
    let same_form = chapter_names(to_key)[rank];
    let next = if resolve_chapter_key(&after, same_form).as_deref() == Some(to_key) { same_form } else { to_key };
    Some(format!("{lead}{next}{extension}{trail}"))
}
