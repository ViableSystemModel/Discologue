//! What Nodes say about a playthrough: Conditions, State Mutations and Signals.

use spacetimedb::SpacetimeType;

use crate::state_variable::StateValue;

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
    /// Empty while unfinished, which is never met.
    pub state_variable_id: Option<u64>,
    pub operator: CompareOperator,
    pub value: StateValue,
}

#[derive(SpacetimeType, Clone, Copy, Debug, PartialEq)]
pub enum CheckResult {
    NotAttempted,
    Succeeded,
    Failed,
}

/// How a Check of the same Conversation went the last time.
#[derive(SpacetimeType, Clone, Debug, PartialEq)]
pub struct ConditionCheck {
    /// It may be a deleted one, and then this is never met until that's restored.
    pub check_id: u64,
    pub result: CheckResult,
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
    Check(ConditionCheck),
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
    /// Gives a Check of the same Conversation a Check Lock. Changes nothing while that's deleted.
    Lock(u64),
    Unlock(u64),
}

#[derive(SpacetimeType, Clone, Debug, PartialEq)]
pub struct StateMutation {
    pub id: String,
    /// Empty while unfinished, which changes nothing, and when it's about a Check.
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
