use spacetimedb::{ViewContext, table, view};

use super::access::read_conversation;
use super::passage::passage__view;
use super::passage_option::{Signal, StateMutation};
use crate::user_edit_event::UserEditEvent;

/// An Active Skill Check, which the player attempts by selecting a Response Option. The game decides
/// whether it succeeds. Success leads where the Response Option does.
#[derive(Clone)]
#[table(accessor = skill_check)]
pub struct SkillCheck {
    /// Made up at random by whoever creates it, like a Passage's. Saved games know it by this.
    #[primary_key]
    pub skill_check_id: u64,

    #[index(btree)]
    pub passage_id: u64,

    /// The one that attempts it, which has no other that isn't deleted. Always there for now. A
    /// Passive one will belong to the Passage itself.
    pub passage_option_id: Option<u64>,

    /// What game code calls it. Unique within the Conversation, except among deleted ones.
    pub name: String,

    /// The Voice that is the skill. Empty while unfinished, which leaves the Response Option
    /// unavailable.
    pub skill: Option<u64>,

    /// What it means is up to the game.
    pub difficulty: f64,

    pub success_mutations: Vec<StateMutation>,

    pub success_signals: Vec<Signal>,

    pub failure_mutations: Vec<StateMutation>,

    pub failure_signals: Vec<Signal>,

    /// Empty when failure ends the Conversation. Like a Response Option's, it may be a deleted one.
    pub failure_target: Option<u64>,

    pub created: UserEditEvent,

    pub updated: Option<UserEditEvent>,

    pub deleted: Option<UserEditEvent>,

    /// The Skill Check that was added to the same Response Option at the same time by someone else,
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
