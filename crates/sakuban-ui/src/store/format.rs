pub fn parse_time(_iso: &str) -> Option<i64> {
    todo!()
}

pub fn format_tokens(_value: Option<u64>) -> String {
    todo!()
}

pub fn format_exact(_value: Option<u64>) -> String {
    todo!()
}

pub fn format_cost(_usd: Option<f64>) -> String {
    todo!()
}

pub fn format_duration(_ms: Option<i64>) -> String {
    todo!()
}

pub fn format_ago(_iso: Option<&str>, _now_ms: i64) -> String {
    todo!()
}

pub fn format_date_time(_iso: Option<&str>) -> String {
    todo!()
}

pub fn plural(count: usize, singular: &str) -> String {
    plural_as(count, singular, &format!("{singular}s"))
}

pub fn plural_as(count: usize, singular: &str, plural_form: &str) -> String {
    format!("{count} {}", if count == 1 { singular } else { plural_form })
}
