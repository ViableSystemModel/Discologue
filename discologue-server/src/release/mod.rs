//! Releases: unchanging copies of what Teams own, and of a whole Game. ADR-0007 has the design.

mod game;
mod team;

pub use game::{forget_releaser_without_team, is_portrait_released};

#[cfg(test)]
pub use {game::*, team::*};

use crate::helpers::optional_text;

const MAX_NAME_CHARS: usize = 80;
const MAX_NOTES_CHARS: usize = 5000;

/// The name and notes to store for a release.
fn described(name: Option<String>, notes: Option<String>) -> Result<(Option<String>, Option<String>), String> {
    let (name, notes) = (optional_text(name.as_deref()), optional_text(notes.as_deref()));
    for (what, text, most) in [("name", &name, MAX_NAME_CHARS), ("notes", &notes, MAX_NOTES_CHARS)] {
        if text.as_ref().is_some_and(|text| text.chars().count() > most) {
            return Err(format!("A release's {what} can have up to {most} characters."));
        }
    }
    Ok((name, notes))
}
