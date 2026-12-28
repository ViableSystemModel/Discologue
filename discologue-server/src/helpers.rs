/// A name typed by a person: trimmed, and not empty.
pub fn required_name(what: &str, name: &str) -> Result<String, String> {
    optional_text(Some(name)).ok_or_else(|| format!("{what} name cannot be empty"))
}

/// Trimmed text, or nothing when it's blank.
pub fn optional_text(text: Option<&str>) -> Option<String> {
    text.map(str::trim).filter(|text| !text.is_empty()).map(str::to_string)
}
