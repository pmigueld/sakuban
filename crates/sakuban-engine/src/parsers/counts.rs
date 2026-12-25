use std::collections::HashMap;

use sakuban_core::{RunUsage, TokenCounts};

use super::js;
use super::json::{Json, Lookup};

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(super) struct Counts {
    pub input: Option<f64>,
    pub output: Option<f64>,
    pub cache_read: Option<f64>,
    pub cache_write: Option<f64>,
    pub reasoning: Option<f64>,
    pub cost: Option<f64>,
}

pub(super) fn plus(a: Option<f64>, b: Option<f64>) -> Option<f64> {
    match (a, b) {
        (Some(a), Some(b)) => Some(a + b),
        (a, b) => a.or(b),
    }
}

pub(super) fn whole(value: Option<f64>) -> Option<u64> {
    value.filter(|value| *value >= 0.0).map(|value| value.round() as u64)
}

impl Counts {
    pub(super) fn add(&mut self, from: &Self) {
        self.input = plus(self.input, from.input);
        self.output = plus(self.output, from.output);
        self.cache_read = plus(self.cache_read, from.cache_read);
        self.cache_write = plus(self.cache_write, from.cache_write);
        self.reasoning = plus(self.reasoning, from.reasoning);
        self.cost = plus(self.cost, from.cost);
    }

    pub(super) fn is_empty(&self) -> bool {
        *self == Self::default()
    }

    pub(super) fn tokens(&self) -> TokenCounts {
        TokenCounts {
            input_tokens: whole(self.input),
            output_tokens: whole(self.output),
            cache_read_tokens: whole(self.cache_read),
            cache_write_tokens: whole(self.cache_write),
            reasoning_tokens: whole(self.reasoning),
            cost_usd: self.cost,
        }
    }

    pub(super) fn of_step(tokens: Option<&Json>, cost: Option<&Json>) -> Self {
        let cache = tokens.field("cache");
        Self {
            input: tokens.field("input").number(),
            output: tokens.field("output").number(),
            cache_read: cache.field("read").number(),
            cache_write: cache.field("write").number(),
            reasoning: tokens.field("reasoning").number(),
            cost: cost.number(),
        }
    }
}

#[derive(Clone, Debug, Default)]
pub(super) struct PerModel {
    models: Vec<(String, Counts)>,
    places: HashMap<String, usize>,
}

impl PerModel {
    pub(super) fn of(&mut self, model: &str) -> &mut Counts {
        let at = self.places.get(model).copied().unwrap_or_else(|| {
            self.places.insert(model.to_owned(), self.models.len());
            self.models.push((model.to_owned(), Counts::default()));
            self.models.len() - 1
        });
        &mut self.models[at].1
    }

    pub(super) fn total(&self) -> Counts {
        let mut ordered = self.models.clone();
        js::order_keys(&mut ordered);
        let mut total = Counts::default();
        for (_, counts) in &ordered {
            total.add(counts);
        }
        total
    }

    pub(super) fn usage(&self, counts: &Counts) -> RunUsage {
        RunUsage {
            counts: counts.tokens(),
            by_model: self.models.iter().map(|(model, counts)| (model.clone(), counts.tokens())).collect(),
            ..RunUsage::default()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_count_that_cannot_be_one_is_unknown() {
        assert_eq!([Some(3.0), Some(-0.0), Some(-1.0), Some(1e300), None].map(whole), [Some(3), Some(0), None, Some(u64::MAX), None]);
    }
}
