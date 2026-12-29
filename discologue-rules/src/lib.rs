//! How a Conversation plays. It knows nothing of Godot or the network, and `playthroughs/`, at the
//! root of the repository, describes what it has to do. The editor's playtest has the same rules in
//! `discologue-editor/src/playtest/rules.ts`.

mod condition;
mod conversation;
mod play;
mod value;

pub use condition::{CompareOp, Condition, Logic};
pub use conversation::{
    Conversation, Deleted, Mutation, MutationOp, Passage, ResponseOption, Scope, SharedDefinitions, Signal, SignalField, StateVariable, Voice,
};
pub use play::{Availability, Choice, Emitted, Game, Look, Refusal, Standing, Step, Values, choose, look};
pub use value::{Kind, Value};
