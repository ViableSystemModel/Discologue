//! What game code calls a Voice, a Conversation or a Skill Check.

const MAX_CHARS: usize = 64;
/// Leaves room for a number.
const MAX_BASE_CHARS: usize = MAX_CHARS - 8;

/// Something that can be a name in code: letters, digits and underscores, not starting with a digit.
pub fn fits_in_code(text: &str) -> bool {
    text.starts_with(|first: char| first.is_ascii_alphabetic() || first == '_')
        && text.chars().all(|each| each.is_ascii_alphanumeric() || each == '_')
}

/// One that a person typed. Whether it's free is up to whoever asks.
pub fn checked_identifier(text: &str) -> Result<String, String> {
    let text = text.trim();
    if !fits_in_code(text) {
        return Err("An identifier can use letters, digits and underscores, and can't start with a digit.".to_string());
    }
    if text.len() > MAX_CHARS {
        return Err(format!("An identifier can have up to {MAX_CHARS} characters."));
    }
    Ok(text.to_string())
}

/// A free one that resembles a name. The second "Guard" becomes `guard2`. `kind` is for names that
/// leave nothing to go by, such as "???".
pub fn identifier_from(name: &str, kind: &str, is_taken: impl Fn(&str) -> bool) -> String {
    free_identifier(in_code(name, kind), is_taken)
}

/// This one, or with a number after it when it's taken.
pub fn free_identifier(mut base: String, is_taken: impl Fn(&str) -> bool) -> String {
    if !is_taken(&base) {
        return base;
    }
    base.truncate(MAX_BASE_CHARS);
    let joint = if base.ends_with(|last: char| last.is_ascii_digit()) { "_" } else { "" };
    (2..).map(|number| format!("{base}{joint}{number}")).find(|each| !is_taken(each)).expect("numbers don't run out")
}

fn in_code(name: &str, kind: &str) -> String {
    let plain: String = name
        .chars()
        .filter(|each| !matches!(each, '\'' | '\u{2019}'))
        .map(|each| if each.is_ascii_alphanumeric() { each.to_ascii_lowercase() } else { '_' })
        .collect();
    let mut code = plain.split('_').filter(|word| !word.is_empty()).collect::<Vec<_>>().join("_");
    code.truncate(MAX_BASE_CHARS);
    let code = code.trim_end_matches('_');
    match code.chars().next() {
        None => kind.to_string(),
        Some(first) if first.is_ascii_digit() => format!("_{code}"),
        Some(_) => code.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resembles_the_name() {
        let long = "a".repeat(200);
        for (name, expected) in [
            ("Guard", "guard"),
            ("  Mara Venn ", "mara_venn"),
            ("Dockside: Night (2)", "dockside_night_2"),
            ("Mara's Echo", "maras_echo"),
            ("3rd Man", "_3rd_man"),
            ("???", "voice"),
            ("Мара", "voice"),
            (long.as_str(), &long[..56]),
        ] {
            let made = identifier_from(name, "voice", |_| false);
            assert_eq!(made, expected);
            assert_eq!(checked_identifier(&made), Ok(made.clone()));
        }
    }

    #[test]
    fn counts_on_when_taken() {
        let from = |name, taken: &[&str]| identifier_from(name, "voice", |each| taken.contains(&each));
        assert_eq!(from("Guard", &["guard"]), "guard2");
        assert_eq!(from("Guard", &["guard", "guard2"]), "guard3");
        assert_eq!(from("Room 3", &["room_3"]), "room_3_2");
        assert_eq!(from("???", &["voice"]), "voice2");

        let long = "a".repeat(MAX_CHARS);
        let numbered = free_identifier(long.clone(), |each| each == long);
        assert_eq!(checked_identifier(&numbered), Ok(format!("{}2", &long[..MAX_BASE_CHARS])));
    }

    #[test]
    fn refuses_what_code_could_not_use() {
        for typed in ["", " ", "1st", "mara venn", "mara-venn", "zoë", "a.b", &"a".repeat(65)] {
            assert!(checked_identifier(typed).is_err(), "accepted {typed:?}");
        }
        assert_eq!(checked_identifier(" Guard_1 "), Ok("Guard_1".to_string()));
    }
}
