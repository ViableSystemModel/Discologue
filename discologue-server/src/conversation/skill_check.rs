use spacetimedb::{SpacetimeType, ViewContext, table, view};

use super::access::read_conversation;
use super::passage::passage__view;
use super::passage_option::{Signal, StateMutation};
use crate::user_edit_event::UserEditEvent;

/// What a Skill Check is on. Each has one at most.
#[derive(SpacetimeType, Clone, Copy, Debug, PartialEq)]
pub enum SkillCheckOwner {
    Passage(u64),
    ResponseOption(u64),
}

#[derive(SpacetimeType, Clone, Copy, Debug, PartialEq)]
pub enum FailureTarget {
    /// The writer still has to choose. Ends the Conversation meanwhile.
    Unchosen,
    /// Ends the Conversation.
    End,
    /// Like a Response Option's target, it may be a deleted one.
    Passage(u64),
}

/// The game decides whether it succeeds. An Active one is attempted by selecting its Response Option,
/// and success leads where that does. A Passive one is attempted without anyone choosing it: that of a
/// Passage before it arrives, which it then does if it succeeds, and that of a Response Option to see
/// whether it's available.
#[derive(Clone)]
#[table(accessor = skill_check)]
pub struct SkillCheck {
    /// Made up at random by whoever creates it, like a Passage's. Saved games know it by this.
    #[primary_key]
    pub skill_check_id: u64,

    #[index(btree)]
    pub passage_id: u64,

    /// The one it's on, which has no other that isn't deleted. Empty when it's the Passage's own.
    pub passage_option_id: Option<u64>,

    /// What game code calls it. Unique within the Conversation, except among deleted ones.
    pub name: String,

    /// The Voice that is the skill. Empty while unfinished, which leaves the Response Option
    /// unavailable, or goes the way of failure for a Passage.
    pub skill: Option<u64>,

    /// Always true for a Passage's own.
    pub passive: bool,

    /// It gets a Check Lock as soon as it was attempted.
    pub once_only: bool,

    /// What it means is up to the game.
    pub difficulty: f64,

    pub success_mutations: Vec<StateMutation>,

    pub success_signals: Vec<Signal>,

    pub failure_mutations: Vec<StateMutation>,

    pub failure_signals: Vec<Signal>,

    /// Means nothing for a Passive one on a Response Option. It's kept for when that becomes Active.
    pub failure_target: FailureTarget,

    pub created: UserEditEvent,

    pub updated: Option<UserEditEvent>,

    pub deleted: Option<UserEditEvent>,

    /// The Skill Check that was added to the same thing at the same time by someone else,
    /// if that's why this one is deleted. Whoever undoes adding that one brings this one back.
    pub replaced_by: Option<u64>,
}

/// The Skill Checks in all of a Conversation's Passages. Includes deleted ones, since they can be
/// restored.
#[view(accessor = conversation_skill_checks, public)]
pub fn conversation_skill_checks(ctx: &ViewContext, conversation_id: u64) -> Vec<SkillCheck> {
    if read_conversation(ctx, conversation_id).is_none() {
        return vec![];
    }
    ctx.db
        .passage()
        .conversation_id()
        .filter(conversation_id)
        .flat_map(|passage| ctx.db.skill_check().passage_id().filter(passage.passage_id))
        .collect()
}
