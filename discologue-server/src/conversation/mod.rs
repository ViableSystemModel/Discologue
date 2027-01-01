//! Conversations and everything in them.
//!
//! The tables are private to this module, and [`access`] is the only way to reach a row: it hands
//! over a Conversation or Node only once it knows who is asking and what they may do. Nothing
//! should look one up by itself, and nothing outside can.

mod access;
mod copy;
mod edit;
mod node;
mod rules;
mod scene;
mod sharing;
mod text;

pub use access::{NO_ACCESS, access_to, find_conversation, game_of, read_conversation, write_conversation, write_node};
pub use copy::{ConversationContent, conversations_of_team, copy_of, find_copy, keep_copy, read_content};

#[cfg(test)]
pub use {copy::NodeCopy, edit::*, node::*, rules::*, scene::*, sharing::*, text::*};
