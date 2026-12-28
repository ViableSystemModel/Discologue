//! Conversations and everything in them.
//!
//! The tables are private to this module, and [`access`] is the only way to reach a row: it hands
//! over a Conversation or Passage only once it knows who is asking and what they may do. Nothing
//! here should look one up by itself, and nothing outside can.

mod access;
mod cursor;
mod passage;
mod passage_option;
mod scene;
mod sharing;
mod text;

pub use cursor::forget_cursor;

#[cfg(test)]
pub use passage_option::passage_option as PassageOptionTable;
#[cfg(test)]
pub use {cursor::*, passage::*, passage_option::*, scene::*, sharing::*, text::*};
