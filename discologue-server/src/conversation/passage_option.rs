use spacetimedb::{SpacetimeType, ViewContext, table, view};

use super::access::read_conversation;
use super::passage::passage__view;
use crate::state_variable::StateValue;
use crate::user_edit_event::UserEditEvent;

/// Whether all of a group's rules have to hold, or any one of them.
#[derive(SpacetimeType, Clone, Debug, PartialEq)]
pub enum ConditionLogic {
    And,
    Or,
}

#[derive(SpacetimeType, Clone, Debug, PartialEq)]
pub enum CompareOperator {
    Eq,
    Neq,
    Gte,
    Gt,
    Lte,
    Lt,
    Contains,
}

#[derive(SpacetimeType, Clone, Debug, PartialEq)]
pub struct ConditionComparison {
    /// Empty while unfinished, which leaves the Response Option unavailable.
    pub state_variable_id: Option<u64>,
    pub operator: CompareOperator,
    pub value: StateValue,
}

#[derive(SpacetimeType, Clone, Copy, Debug, PartialEq)]
pub enum SkillCheckResult {
    NotAttempted,
    Succeeded,
    Failed,
}

/// How a Skill Check of the same Conversation went the last time.
#[derive(SpacetimeType, Clone, Debug, PartialEq)]
pub struct ConditionSkillCheck {
    /// It may be a deleted one, which leaves the Response Option unavailable until it's restored.
    pub skill_check_id: u64,
    pub result: SkillCheckResult,
}

#[derive(SpacetimeType, Clone, Debug, PartialEq)]
pub struct ConditionGroup {
    pub logic: ConditionLogic,
    pub negated: bool,
}

#[derive(SpacetimeType, Clone, Debug, PartialEq)]
pub enum ConditionRule {
    Group(ConditionGroup),
    Comparison(ConditionComparison),
    SkillCheck(ConditionSkillCheck),
}

/// A rule, and the group it's in, as a position in the same list. That group always comes earlier.
#[derive(SpacetimeType, Clone, Debug, PartialEq)]
pub struct ConditionPart {
    /// Empty for the first part only, which holds all the others.
    pub within: Option<u32>,
    pub rule: ConditionRule,
}

/// Groups can be in groups to any depth, but a column can't hold a type that contains itself. So
/// this is a list, with each group ahead of what's in it.
#[derive(SpacetimeType, Clone, Debug, PartialEq)]
pub struct Condition {
    pub parts: Vec<ConditionPart>,
}

#[derive(SpacetimeType, Clone, Debug, PartialEq)]
pub enum StateChange {
    Set(StateValue),
    Increment(f64),
    Toggle,
    /// Gives a Skill Check of the same Conversation a Check Lock. Changes nothing while that's deleted.
    Lock(u64),
    Unlock(u64),
}

#[derive(SpacetimeType, Clone, Debug, PartialEq)]
pub struct StateMutation {
    pub id: String,
    /// Empty while unfinished, which changes nothing, and when it's about a Skill Check.
    pub state_variable_id: Option<u64>,
    pub change: StateChange,
}

#[derive(SpacetimeType, Clone, Debug, PartialEq)]
pub struct SignalField {
    pub name: String,
    pub value: StateValue,
}

#[derive(SpacetimeType, Clone, Debug, PartialEq)]
pub struct Signal {
    pub id: String,
    pub name: String,
    pub fields: Vec<SignalField>,
}

/// One Response Option, without its text, which lives in `passage_text_update`.
#[derive(Clone)]
#[table(accessor = passage_option)]
pub struct PassageOption {
    /// Made up at random by whoever creates it, like a Passage's.
    #[primary_key]
    pub passage_option_id: u64,

    #[index(btree)]
    pub passage_id: u64,

    /// Where it comes among the Passage's others, lowest first.
    pub place: f64,

    pub condition: Option<Condition>,

    pub mutations: Vec<StateMutation>,

    pub signals: Vec<Signal>,

    /// Only shown.
    pub tone_tag: Option<String>,

    /// Where success leads when it has a Skill Check. Empty when it ends the Conversation. It stays when the Passage it leads to is deleted, so that
    /// restoring that one repairs it.
    pub target_passage_id: Option<u64>,

    pub created: UserEditEvent,

    pub updated: Option<UserEditEvent>,

    pub deleted: Option<UserEditEvent>,

    /// While it's unavailable, players don't see it at all. Otherwise they see it as locked.
    #[default(false)]
    pub hide_when_unmet: bool,
}

/// The Response Options of all of a Conversation's Passages. Includes deleted ones, since they can
/// be restored.
#[view(accessor = conversation_passage_options, public)]
pub fn conversation_passage_options(ctx: &ViewContext, conversation_id: u64) -> Vec<PassageOption> {
    if read_conversation(ctx, conversation_id).is_none() {
        return vec![];
    }
    ctx.db
        .passage()
        .conversation_id()
        .filter(conversation_id)
        .flat_map(|passage| ctx.db.passage_option().passage_id().filter(passage.passage_id))
        .collect()
}
