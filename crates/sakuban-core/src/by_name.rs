use std::collections::HashMap;
use std::fmt;
use std::marker::PhantomData;

use serde::de::{Deserialize, Deserializer, MapAccess, Visitor};
use serde::ser::{Serialize, Serializer};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ByName<T>(Vec<(String, T)>);

impl<T> Default for ByName<T> {
    fn default() -> Self {
        Self(Vec::new())
    }
}

impl<T> ByName<T> {
    pub fn get(&self, name: &str) -> Option<&T> {
        self.iter().find(|(known, _)| *known == name).map(|(_, value)| value)
    }

    pub fn iter(&self) -> impl ExactSizeIterator<Item = (&str, &T)> {
        self.0.iter().map(|(name, value)| (name.as_str(), value))
    }

    pub fn keys(&self) -> impl ExactSizeIterator<Item = &str> {
        self.iter().map(|(name, _)| name)
    }

    pub fn insert(&mut self, name: &str, value: T) {
        match self.0.iter_mut().find(|(known, _)| known == name) {
            Some((_, old)) => *old = value,
            None => {
                self.0.push((name.to_owned(), value));
                order_names(&mut self.0);
            }
        }
    }

    pub fn len(&self) -> usize {
        self.0.len()
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
}

impl<T> FromIterator<(String, T)> for ByName<T> {
    fn from_iter<I: IntoIterator<Item = (String, T)>>(entries: I) -> Self {
        let mut places: HashMap<String, usize> = HashMap::new();
        let mut kept: Vec<(String, T)> = Vec::new();
        for (name, value) in entries {
            match places.get(&name) {
                Some(&at) => kept[at].1 = value,
                None => {
                    places.insert(name.clone(), kept.len());
                    kept.push((name, value));
                }
            }
        }
        order_names(&mut kept);
        Self(kept)
    }
}

impl<T: Serialize> Serialize for ByName<T> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_map(self.iter())
    }
}

impl<'de, T: Deserialize<'de>> Deserialize<'de> for ByName<T> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct Entries<T>(PhantomData<T>);

        impl<'de, T: Deserialize<'de>> Visitor<'de> for Entries<T> {
            type Value = ByName<T>;

            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("an object")
            }

            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<ByName<T>, A::Error> {
                std::iter::from_fn(|| map.next_entry().transpose()).collect()
            }
        }

        deserializer.deserialize_map(Entries(PhantomData))
    }
}

pub fn order_names<T>(entries: &mut [(String, T)]) {
    entries.sort_by_key(|(name, _)| whole_number(name).unwrap_or(u32::MAX));
}

fn whole_number(name: &str) -> Option<u32> {
    let plain = !name.is_empty() && name.len() <= 10 && name.bytes().all(|byte| byte.is_ascii_digit()) && (name == "0" || !name.starts_with('0'));
    name.parse::<u32>().ok().filter(|&number| plain && number < u32::MAX)
}

#[cfg(test)]
mod tests {
    use super::ByName;
    use crate::RunUsage;

    #[test]
    fn names_are_listed_as_javascript_lists_the_keys_of_an_object() {
        let names = ["b", "10", "a", "4294967295", "4294967294", "01", "0", "-1", "b", "1.0"];
        let listed: ByName<usize> = names.iter().enumerate().map(|(at, name)| (name.to_string(), at)).collect();
        assert_eq!(listed.keys().collect::<Vec<_>>(), ["0", "10", "4294967294", "b", "a", "4294967295", "01", "-1", "1.0"]);
        assert_eq!((listed.get("b"), listed.get("c")), (Some(&8), None));
        let mut one_by_one = ByName::default();
        for (at, name) in names.iter().enumerate() {
            one_by_one.insert(name, at);
        }
        assert_eq!(one_by_one, listed);
    }

    const KEPT_BY_THE_OLD_PROGRAM: &str = r#"{
        "inputTokens": 1200.5, "outputTokens": -3, "cacheReadTokens": 1e3, "cacheWriteTokens": null, "reasoningTokens": 9007199254740993, "costUsd": 0.25,
        "turns": 1.5, "byModel": { "z": { "inputTokens": 0.4 }, "10": {}, "a": { "outputTokens": 2 }, "9": {}, "01": {} }, "complete": true, "costIsEstimate": false
    }"#;

    #[test]
    fn counts_the_old_program_kept_are_read_whatever_number_they_are() {
        let usage: RunUsage = serde_json::from_str(KEPT_BY_THE_OLD_PROGRAM).unwrap();
        let counts = &usage.counts;
        assert_eq!([counts.input_tokens, counts.output_tokens, counts.cache_read_tokens, counts.cache_write_tokens], [Some(1201), None, Some(1000), None]);
        assert_eq!((counts.reasoning_tokens, counts.cost_usd, usage.turns, usage.complete), (Some(9_007_199_254_740_993), Some(0.25), Some(2), true));
    }

    #[test]
    fn models_keep_the_order_they_were_written_in_with_whole_numbers_first() {
        let usage: RunUsage = serde_json::from_str(KEPT_BY_THE_OLD_PROGRAM).unwrap();
        let again = serde_json::to_string(&usage).unwrap();
        let places = ["\"9\"", "\"10\"", "\"z\"", "\"a\"", "\"01\""].map(|name| again.find(name).unwrap());
        assert!(places.is_sorted(), "{again}");
    }

    #[test]
    fn a_count_no_number_can_hold_is_unknown() {
        let counts = [1.4, 1e19, 1e20, 1e300, f64::INFINITY, f64::NAN, -1.0].map(crate::whole_count);
        assert_eq!(counts, [Some(1), Some(10_000_000_000_000_000_000), None, None, None, None, None]);
    }
}
