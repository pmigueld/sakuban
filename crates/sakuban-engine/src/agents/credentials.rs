const HIDDEN: &str = "<hidden>";
const NAMES: [&str; 11] = ["apikey", "accesskey", "token", "secret", "password", "passwd", "passphrase", "credential", "credentials", "auth", "authorization"];
const SHORT_NAMES: [&str; 4] = ["key", "pass", "pwd", "bearer"];

const FIRST_WORDS: [&str; 2] = ["api", "access"];

fn words_of(name: &str) -> Vec<String> {
    let mut words = vec![String::new()];
    let mut after_small = false;
    for letter in name.chars() {
        let parts = !letter.is_ascii_alphanumeric();
        if parts || (after_small && letter.is_ascii_uppercase()) {
            words.push(String::new());
        }
        if !parts {
            words.last_mut().unwrap_or(&mut String::new()).push(letter.to_ascii_lowercase());
        }
        after_small = letter.is_ascii_lowercase();
    }
    words.retain(|word| !word.is_empty());
    words
}

fn names_a_credential(name: &str) -> bool {
    let words = words_of(name);
    let named = |word: &String| SHORT_NAMES.contains(&word.as_str()) || NAMES.iter().any(|name| word.ends_with(name));
    let last = words.iter().rfind(|word| !word.bytes().all(|byte| byte.is_ascii_digit()));
    words.first().is_some_and(|word| word != "no") && last.is_some_and(named)
}

fn without_user(arg: &str) -> String {
    let (mut shown, mut rest) = (String::new(), arg);
    while let Some(at) = rest.find("://") {
        let (before, after) = rest.split_at(at + 3);
        let end = after.find(|letter: char| letter.is_whitespace() || "/?#\"'".contains(letter)).unwrap_or(after.len());
        shown.push_str(before);
        rest = after;
        if let Some(user) = after[..end].rfind('@') {
            shown.push_str(HIDDEN);
            rest = &after[user..];
        }
    }
    shown + rest
}

enum Seen {
    Nothing,
    ValueFrom(usize),
    ValueNext,
}

fn is_part(letter: char) -> bool {
    letter.is_ascii_alphanumeric() || "-_.".contains(letter)
}

fn is_only_a_flag(arg: &str) -> bool {
    let name = &arg[..arg.find(|letter| !is_part(letter)).unwrap_or(arg.len())];
    let known = |word: &String| [NAMES.as_slice(), &SHORT_NAMES, &FIRST_WORDS].concat().contains(&word.as_str());
    name.starts_with('-') && names_a_credential(name) && words_of(name).iter().all(known)
}

fn look(arg: &str) -> Seen {
    let mut at = 0;
    while let Some(start) = arg[at..].find(is_part).map(|found| at + found) {
        let end = arg[start..].find(|letter| !is_part(letter)).map_or(arg.len(), |length| start + length);
        let (name, rest) = (&arg[start..end], &arg[end..]);
        at = end;
        if !names_a_credential(name) {
            continue;
        }
        if rest.is_empty() && name.starts_with('-') {
            return Seen::ValueNext;
        }
        let quotes = |letter: char| "\"'\\".contains(letter);
        let blank = |letter: char| letter.is_whitespace() || quotes(letter);
        let assigned = rest.trim_start_matches(quotes).trim_start().strip_prefix(['=', ':']).map(|value| value.trim_start_matches(blank));
        let spaced = || Some(rest.trim_start()).filter(|value| name.starts_with('-') && value.len() < rest.len() && !is_only_a_flag(value));
        if let Some(value) = assigned.or_else(spaced).filter(|value| !value.is_empty()) {
            return Seen::ValueFrom(arg.len() - value.len());
        }
    }
    Seen::Nothing
}

pub fn without_credentials(line: &[String]) -> Vec<String> {
    let mut follows = false;
    let hidden = line.iter().map(|arg| {
        if std::mem::take(&mut follows) && !is_only_a_flag(arg) {
            follows = matches!(look(arg), Seen::ValueNext);
            return HIDDEN.to_owned();
        }
        let arg = without_user(arg);
        match look(&arg) {
            Seen::Nothing => arg,
            Seen::ValueFrom(at) => format!("{}{HIDDEN}", &arg[..at]),
            Seen::ValueNext => {
                follows = true;
                arg
            }
        }
    });
    hidden.collect()
}

#[cfg(test)]
mod tests {
    use super::without_credentials;

    fn shown(line: &[&str]) -> Vec<String> {
        without_credentials(&line.iter().map(|&arg| arg.to_owned()).collect::<Vec<_>>())
    }

    #[test]
    fn values_of_credentials_are_hidden_however_they_are_given() {
        let cases: [(&[&str], &[&str]); 16] = [
            (&["a", "--api-key", "S", "-v"], &["a", "--api-key", "<hidden>", "-v"]),
            (&["a", "--api-key", "-S"], &["a", "--api-key", "<hidden>"]),
            (&["a", "--apiKey=S"], &["a", "--apiKey=<hidden>"]),
            (&["a", "-token", "S"], &["a", "-token", "<hidden>"]),
            (&["env", "OPENAI_API_KEY=S", "KEY_2=S", "a"], &["env", "OPENAI_API_KEY=<hidden>", "KEY_2=<hidden>", "a"]),
            (&["a", "-c", "providers.x.api_key=\"S\""], &["a", "-c", "providers.x.api_key=\"<hidden>"]),
            (&["a", "-H", "Authorization: Bearer S"], &["a", "-H", "Authorization: <hidden>"]),
            (&["a", "-H", "x-goog-api-key:S"], &["a", "-H", "x-goog-api-key:<hidden>"]),
            (&["a", r#"{"env":{"AUTH_TOKEN": "S"}}"#], &["a", r#"{"env":{"AUTH_TOKEN": "<hidden>"#]),
            (&["a", r#"{\"password\":\"S\"}"#], &["a", r#"{\"password\":\"<hidden>"#]),
            (&["sh", "-c", "A_TOKEN='S S' a --quiet"], &["sh", "-c", "A_TOKEN='<hidden>"]),
            (&["sh", "-c", "a --secret S"], &["sh", "-c", "a --secret <hidden>"]),
            (&["sh", "-c", "a --use-auth --secret S"], &["sh", "-c", "a --use-auth --secret <hidden>"]),
            (&["a", "https://me:S@example.com/x"], &["a", "https://<hidden>@example.com/x"]),
            (&["a", "https://example.com/?api_key=S&b=1"], &["a", "https://example.com/?api_key=<hidden>"]),
            (&["a", "--password", "--token", "S"], &["a", "--password", "--token", "<hidden>"]),
        ];
        for (line, hidden) in cases {
            assert_eq!(shown(line), hidden);
            assert_eq!(shown(hidden), hidden);
        }
    }

    #[test]
    fn a_value_that_looks_like_a_flag_is_hidden_all_the_same() {
        let cases: [(&[&str], &[&str]); 6] = [
            (&["a", "--api-key", "--p9Xq_1", "-v"], &["a", "--api-key", "<hidden>", "-v"]),
            (&["a", "--api-key", "--p9Xq-token", "-v"], &["a", "--api-key", "<hidden>", "<hidden>"]),
            (&["a", "--password", "--other-api-key", "S"], &["a", "--password", "<hidden>", "<hidden>"]),
            (&["a", "--api-key", "--"], &["a", "--api-key", "<hidden>"]),
            (&["a", "--password", "--api-key", "--p9Xq_1"], &["a", "--password", "--api-key", "<hidden>"]),
            (&["sh", "-c", "a --api-key --p9Xq_1 -v"], &["sh", "-c", "a --api-key <hidden>"]),
        ];
        for (line, hidden) in cases {
            assert_eq!(shown(line), hidden);
            assert_eq!(shown(hidden), hidden);
        }
    }

    #[test]
    fn a_line_without_credentials_is_shown_whole() {
        let line = [
            "/opt/my-token/a",
            "--max-tokens",
            "4000",
            "--api-key-env",
            "OPENAI_API_KEY",
            "--key-file",
            "/etc/key",
            "--password-stdin",
            "--no-auth",
            "model",
            "--keyboard",
            "monkey=1",
            "token",
            "https://example.com/a@b",
            "OPENAI_API_KEY=",
            "Größe: 3",
            "<context>",
            "--token",
        ];
        assert_eq!(shown(&line), line);
        assert_eq!(shown(&[]), Vec::<String>::new());
    }
}
