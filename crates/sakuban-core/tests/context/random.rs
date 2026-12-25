pub struct Random(u64);

impl Random {
    pub const fn new(seed: u64) -> Self {
        Self(seed)
    }

    pub fn below(&mut self, limit: usize) -> usize {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut mixed = self.0;
        mixed = (mixed ^ (mixed >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        mixed = (mixed ^ (mixed >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        ((mixed ^ (mixed >> 31)) % limit as u64) as usize
    }

    pub fn chance(&mut self, percent: usize) -> bool {
        self.below(100) < percent
    }

    pub fn pick<'a, T>(&mut self, items: &'a [T]) -> &'a T {
        &items[self.below(items.len())]
    }
}

pub fn token(reference: &str) -> String {
    format!("token-{}.", reference.replace('#', "-"))
}

pub fn specification(random: &mut Random) -> Vec<(String, String)> {
    let chapters: Vec<(String, usize)> = (1..=1 + random.below(3)).map(|index| (format!("0{index}-chapter{index}"), 1 + random.below(4))).collect();
    let refs: Vec<String> = chapters.iter().flat_map(|(key, count)| (0..*count).map(move |index| format!("{key}#s{index}-{key}"))).collect();
    let link = |random: &mut Random| {
        let reference = random.pick(&refs).clone();
        let (key, id) = reference.split_once('#').unwrap();
        match random.below(5) {
            0 => format!("[[{reference}]]"),
            1 => format!("[[#{id}]]"),
            2 => format!("[[{key}]]"),
            3 => format!("[[{key}#Section {id}|the title]]"),
            _ => "[[nowhere#missing]]".to_owned(),
        }
    };
    let mut files = Vec::new();
    for (key, count) in &chapters {
        let mut text = "---\n".to_owned();
        if random.chance(30) {
            text.push_str("context: always\n");
        }
        if random.chance(50) {
            text.push_str(&format!("parent: \"[[{}]]\"\n", random.pick(&refs)));
        }
        text.push_str(&format!("title: Title of {key}\n---\n\nOpening of {key}.\n"));
        for index in 0..*count {
            let id = format!("s{index}-{key}");
            let pinned = if random.chance(25) { " context=\"always\"" } else { "" };
            let level = "#".repeat(1 + random.below(4));
            let links: Vec<String> = (0..random.below(3)).map(|_| link(random)).collect();
            text.push_str(&format!(
                "\n{level} Section {id} <!-- section:id=\"{id}\"{pinned} -->\n\n{}\n\n{}\n",
                token(&format!("{key}#{id}")),
                links.join(" ")
            ));
        }
        files.push((format!("{key}.md"), text));
    }
    files
}
