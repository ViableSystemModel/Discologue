//! How a Conversation plays. It knows nothing of Godot or the network, and `playthroughs/`, at the
//! root of the repository, describes what it has to do. The Godot plugin plays with it, and so does the
//! editor's playtest, through `web`.

mod condition;
mod conversation;
mod play;
mod value;

pub use condition::{CompareOp, Condition, LatestResult, Logic, Verdict};
pub use conversation::{
    Alternate, Check, Conversation, Deleted, Mutation, Opening, Outcome, Passage, ResponseOption, Scope, SharedDefinitions, Signal, SignalField,
    StateVariable, Voice, read_unchanging, to_json,
};
pub use play::{
    Asked, Attempt, Availability, CheckResult, Choice, Detours, Emitted, Game, Look, Obstacle, Place, Refusal, Standing, Step,
    Values, Visit, answer, begin, choose, look, proceed, settle,
};
pub use value::{Kind, Value};
