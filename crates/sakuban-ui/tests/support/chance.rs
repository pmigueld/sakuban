pub struct Chance(u64);

impl Chance {
    pub fn each(rounds: u64, mut check: impl FnMut(&mut Self)) {
        for round in 1..=rounds {
            check(&mut Self(round.wrapping_mul(0x9e37_79b9_7f4a_7c15)));
        }
    }

    pub fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }

    pub fn below(&mut self, limit: usize) -> usize {
        (self.next() % limit as u64) as usize
    }

    pub fn between(&mut self, low: usize, high: usize) -> usize {
        low + self.below(high - low + 1)
    }

    pub fn yes(&mut self) -> bool {
        self.next().is_multiple_of(2)
    }

    pub fn pick<'a, T>(&mut self, choices: &'a [T]) -> &'a T {
        &choices[self.below(choices.len())]
    }

    pub fn maybe<T>(&mut self, value: impl FnOnce(&mut Self) -> T) -> Option<T> {
        self.yes().then(|| value(self))
    }

    pub fn many<T>(&mut self, low: usize, high: usize, mut value: impl FnMut(&mut Self) -> T) -> Vec<T> {
        (0..self.between(low, high)).map(|_| value(self)).collect()
    }

    pub fn words(&mut self, low: usize, high: usize) -> String {
        const WORDS: [&str; 10] = ["runs", "branch", "a1", "shelf", "saves", "x", "terms", "engine", "of", "9"];
        self.many(low, high, |chance| *chance.pick(&WORDS)).join(" ")
    }
}
