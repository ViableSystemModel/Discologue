//! How a Conversation plays. It knows nothing of Godot or the network, and `playthroughs/`, at the
//! root of the repository, describes what it has to do. The Godot plugin plays with it, and so does the
//! editor's playtest, through `web`.

mod condition;
mod conversation;
mod play;
mod value;

pub use condition::{CompareOp, Condition, LatestResult, Logic, Verdict};
pub use conversation::{
    AfterLast, Branch, Case, Check, Content, Conversation, Deleted, Effect, Mutation, Node, Options, Passage, ResponseOption, Scope,
    Sequence, SharedDefinitions, Signal, SignalField, StateVariable, Target, Turn, Voice, read_unchanging, to_json,
};
pub use play::{
    Asked, Availability, CheckResult, Choice, Emitted, Game, Line, Look, Obstacle, Place, Refusal, Spot, Standing, Step, Values, Way,
    advance, answer, begin, choose, look, proceed,
};
pub use value::{Kind, Value};
