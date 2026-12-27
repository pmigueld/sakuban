use std::ops::Range;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum DiffKind {
    Same,
    Added,
    Removed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DiffPart {
    pub kind: DiffKind,
    pub count: usize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum MergeChoice {
    Mine,
    Theirs,
    Both,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MergeConflict {
    pub base: String,
    pub mine: String,
    pub theirs: String,
    pub mine_deleted: bool,
    pub theirs_deleted: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum MergeResult {
    Clean(String),
    Conflicts(Vec<MergeConflict>),
}

struct Region {
    base: Range<usize>,
    side: Range<usize>,
}

struct Group {
    base: Range<usize>,
    mine: Vec<Region>,
    theirs: Vec<Region>,
}

enum Piece<'a> {
    Settled(Vec<&'a str>),
    Conflict { base: Vec<&'a str>, mine: Vec<&'a str>, theirs: Vec<&'a str> },
}

const TRACE_LIMIT: usize = 1 << 25;

struct TraceRow {
    lowest: isize,
    start: usize,
}

#[derive(Default)]
struct Trace {
    rows: Vec<TraceRow>,
    added: Vec<u64>,
    len: usize,
}

impl Trace {
    fn begin_row(&mut self, lowest: isize) {
        self.rows.push(TraceRow { lowest, start: self.len });
    }

    fn push(&mut self, added: bool) -> Option<()> {
        if self.len == TRACE_LIMIT {
            return None;
        }
        if self.len.is_multiple_of(64) {
            self.added.push(0);
        }
        self.added[self.len / 64] |= u64::from(added) << (self.len % 64);
        self.len += 1;
        Some(())
    }

    fn steps(&self, mut diagonal: isize) -> Vec<DiffKind> {
        let mut steps = Vec::with_capacity(self.rows.len());
        for row in self.rows.iter().rev() {
            let at = row.start + diagonal.abs_diff(row.lowest) / 2;
            if self.added[at / 64] >> (at % 64) & 1 == 1 {
                steps.push(DiffKind::Added);
                diagonal += 1;
            } else {
                steps.push(DiffKind::Removed);
                diagonal -= 1;
            }
        }
        steps.reverse();
        steps
    }
}

fn common<T: PartialEq>(old: &[T], new: &[T], from_old: usize, from_new: usize) -> usize {
    old[from_old..].iter().zip(&new[from_new..]).take_while(|(a, b)| a == b).count()
}

fn common_end<T: PartialEq>(old: &[T], new: &[T]) -> usize {
    old.iter().rev().zip(new.iter().rev()).take_while(|(a, b)| a == b).count()
}

fn shortest_edits<T: PartialEq>(old: &[T], new: &[T], start: usize) -> Option<Vec<DiffKind>> {
    let longest = old.len() + new.len();
    let slot = |diagonal: isize| (new.len() + 1).wrapping_add_signed(diagonal);
    let mut reached: Vec<Option<usize>> = vec![None; longest + 3];
    reached[slot(0)] = Some(start);
    let mut trace = Trace::default();
    let (mut lowest, mut highest) = (isize::MIN, isize::MAX);

    for edits in 1..=longest {
        let reach = edits as isize;
        let mut diagonal = lowest.max(-reach);
        trace.begin_row(diagonal);
        while diagonal <= highest.min(reach) {
            let removing = reached[slot(diagonal - 1)].take().filter(|at| *at < old.len());
            let adding = reached[slot(diagonal + 1)].filter(|at| at.wrapping_add_signed(-diagonal) <= new.len());
            let added = adding.is_some_and(|adding| removing.is_none_or(|removing| removing < adding));
            trace.push(added)?;
            let Some(mut at_old) = (if added { adding } else { removing.map(|at| at + 1) }) else {
                reached[slot(diagonal)] = None;
                diagonal += 2;
                continue;
            };
            let mut at_new = at_old.wrapping_add_signed(-diagonal);
            let same = common(old, new, at_old, at_new);
            at_old += same;
            at_new += same;
            if at_old == old.len() && at_new == new.len() {
                return Some(trace.steps(diagonal));
            }
            reached[slot(diagonal)] = Some(at_old);
            if at_old == old.len() {
                highest = highest.min(diagonal - 1);
            }
            if at_new == new.len() {
                lowest = lowest.max(diagonal + 1);
            }
            diagonal += 2;
        }
    }
    unreachable!("removing every old item and adding every new one is always a way through")
}

pub fn diff_slices<T: PartialEq>(old: &[T], new: &[T]) -> Vec<DiffPart> {
    let mut parts: Vec<DiffPart> = Vec::new();
    let mut push = |kind: DiffKind, count: usize| match parts.last_mut() {
        _ if count == 0 => {}
        Some(last) if last.kind == kind => last.count += count,
        _ => parts.push(DiffPart { kind, count }),
    };
    let start = common(old, new, 0, 0);
    push(DiffKind::Same, start);
    let one_side_is_used_up = start == old.len() || start == new.len();
    let steps = if one_side_is_used_up { None } else { shortest_edits(old, new, start) };
    let Some(steps) = steps else {
        let end = common_end(&old[start..], &new[start..]);
        push(DiffKind::Removed, old.len() - start - end);
        push(DiffKind::Added, new.len() - start - end);
        push(DiffKind::Same, end);
        return parts;
    };
    let (mut at_old, mut at_new) = (start, start);
    for step in steps {
        push(step, 1);
        match step {
            DiffKind::Added => at_new += 1,
            _ => at_old += 1,
        }
        let same = common(old, new, at_old, at_new);
        push(DiffKind::Same, same);
        at_old += same;
        at_new += same;
    }
    parts
}

fn lines_of(text: &str) -> Vec<&str> {
    if text.is_empty() { Vec::new() } else { text.split('\n').collect() }
}

fn changes(base: &[&str], side: &[&str]) -> Vec<Region> {
    let mut found: Vec<Region> = Vec::new();
    let mut open: Option<Region> = None;
    let (mut at_base, mut at_side) = (0, 0);
    for part in diff_slices(base, side) {
        if part.kind == DiffKind::Same {
            found.extend(open.take());
            at_base += part.count;
            at_side += part.count;
            continue;
        }
        let region = open.get_or_insert(Region { base: at_base..at_base, side: at_side..at_side });
        if part.kind == DiffKind::Removed {
            at_base += part.count;
        } else {
            at_side += part.count;
        }
        region.base.end = at_base;
        region.side.end = at_side;
    }
    found.extend(open);
    found
}

impl Group {
    fn joins(&self, region: &Region) -> bool {
        let (group, region) = (&self.base, &region.base);
        if group.is_empty() {
            return region.is_empty() && region.start == group.start;
        }
        if region.is_empty() {
            return group.start < region.start && region.start < group.end;
        }
        region.start < group.end && group.start < region.end
    }

    fn cover(&mut self, region: &Region) {
        self.base = self.base.start.min(region.base.start)..self.base.end.max(region.base.end);
    }
}

fn mine_goes_first(mine: Option<&Region>, theirs: Option<&Region>) -> bool {
    match (mine, theirs) {
        (Some(mine), Some(theirs)) if mine.base.start == theirs.base.start => mine.base.is_empty() || !theirs.base.is_empty(),
        (Some(mine), Some(theirs)) => mine.base.start < theirs.base.start,
        (mine, _) => mine.is_some(),
    }
}

fn groups_of(mine: Vec<Region>, theirs: Vec<Region>) -> Vec<Group> {
    let mut groups = Vec::new();
    let (mut mine, mut theirs) = (mine.into_iter().peekable(), theirs.into_iter().peekable());
    loop {
        let from_mine = mine_goes_first(mine.peek(), theirs.peek());
        let Some(first) = (if from_mine { mine.next() } else { theirs.next() }) else {
            return groups;
        };
        let mut group = Group { base: first.base.clone(), mine: Vec::new(), theirs: Vec::new() };
        if from_mine {
            group.mine.push(first)
        } else {
            group.theirs.push(first)
        }
        loop {
            let ours = mine.next_if(|region| group.joins(region));
            if let Some(region) = &ours {
                group.cover(region);
            }
            let yours = theirs.next_if(|region| group.joins(region));
            if let Some(region) = &yours {
                group.cover(region);
            }
            if ours.is_none() && yours.is_none() {
                break;
            }
            group.mine.extend(ours);
            group.theirs.extend(yours);
        }
        groups.push(group);
    }
}

fn side_lines<'a>(base: &[&'a str], side: &[&'a str], regions: &[Region], within: &Range<usize>) -> Vec<&'a str> {
    let mut out = Vec::new();
    let mut at = within.start;
    for region in regions {
        if region.base.start > at {
            out.extend_from_slice(&base[at..region.base.start]);
        }
        out.extend_from_slice(&side[region.side.clone()]);
        at = at.max(region.base.end);
    }
    out.extend_from_slice(&base[at..within.end]);
    out
}

fn plan<'a>(base_text: &'a str, mine_text: &'a str, theirs_text: &'a str) -> Vec<Piece<'a>> {
    if mine_text == base_text {
        return vec![Piece::Settled(lines_of(theirs_text))];
    }
    if theirs_text == base_text || mine_text == theirs_text {
        return vec![Piece::Settled(lines_of(mine_text))];
    }
    let (base, mine, theirs) = (lines_of(base_text), lines_of(mine_text), lines_of(theirs_text));
    let mut pieces = Vec::new();
    let mut at = 0;
    for group in groups_of(changes(&base, &mine), changes(&base, &theirs)) {
        pieces.push(Piece::Settled(base[at..group.base.start].to_vec()));
        let ours = side_lines(&base, &mine, &group.mine, &group.base);
        let yours = side_lines(&base, &theirs, &group.theirs, &group.base);
        pieces.push(if group.mine.is_empty() {
            Piece::Settled(yours)
        } else if group.theirs.is_empty() || ours == yours {
            Piece::Settled(ours)
        } else {
            Piece::Conflict { base: base[group.base.clone()].to_vec(), mine: ours, theirs: yours }
        });
        at = group.base.end;
    }
    pieces.push(Piece::Settled(base[at..].to_vec()));
    pieces
}

pub fn merge(base: &str, mine: &str, theirs: &str) -> MergeResult {
    let mut lines = Vec::new();
    let mut conflicts = Vec::new();
    for piece in plan(base, mine, theirs) {
        match piece {
            Piece::Settled(settled) => lines.extend(settled),
            Piece::Conflict { base, mine, theirs } => conflicts.push(MergeConflict {
                base: base.join("\n"),
                mine: mine.join("\n"),
                theirs: theirs.join("\n"),
                mine_deleted: mine.is_empty(),
                theirs_deleted: theirs.is_empty(),
            }),
        }
    }
    if conflicts.is_empty() { MergeResult::Clean(lines.join("\n")) } else { MergeResult::Conflicts(conflicts) }
}

pub fn resolve_merge(base: &str, mine: &str, theirs: &str, choices: &[MergeChoice]) -> String {
    let mut lines = Vec::new();
    let mut choices = choices.iter();
    for piece in plan(base, mine, theirs) {
        match piece {
            Piece::Settled(settled) => lines.extend(settled),
            Piece::Conflict { mine, theirs, .. } => {
                let choice = choices.next().expect("Every overlapping part needs a choice.");
                if *choice != MergeChoice::Theirs {
                    lines.extend(mine);
                }
                if *choice != MergeChoice::Mine {
                    lines.extend(theirs);
                }
            }
        }
    }
    assert!(choices.next().is_none(), "There are more choices than overlapping parts.");
    lines.join("\n")
}
