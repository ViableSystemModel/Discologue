//! Conversations and everything in them.
//!
//! The tables are private to this module, and [`access`] is the only way to reach a row: it hands
//! over a Conversation or Passage only once it knows who is asking and what they may do. Nothing
//! should look one up by itself, and nothing outside can.

mod access;
mod alternate;
mod copy;
mod edit;
mod passage;
mod passage_option;
mod scene;
mod sharing;
mod check;
mod text;

pub use access::{NO_ACCESS, access_to, find_conversation, game_of, read_conversation, write_conversation, write_passage};
pub use copy::{ConversationContent, conversations_of_team, copy_of, find_copy, keep_copy, read_content};

// Only for `crate::migration`, and to be removed with it.
pub(crate) use passage::{Passage, passage as PassageTable};

#[cfg(test)]
pub use {alternate::*, edit::*, passage::*, passage_option::*, scene::*, sharing::*, check::*, text::*};
