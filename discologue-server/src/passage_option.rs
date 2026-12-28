use spacetimedb::{SpacetimeType, table};
use crate::user_edit_event::{UserEditEvent};

#[derive(SpacetimeType, Clone)]
pub enum ConditionLogic { And, Or }

#[derive(SpacetimeType, Clone)]
pub enum CompareOperator { Eq, Neq, Gte, Gt, Lte, Lt }

#[derive(SpacetimeType, Clone)]
pub enum StatePrimitive { Boolean(bool), Number(f64), Text(String) }

#[derive(SpacetimeType, Clone)]
pub struct ConditionComparison {
    pub id: String,
    pub key: String,
    pub operator: CompareOperator,
    pub value: StatePrimitive,
}

#[derive(SpacetimeType, Clone)]
pub struct ConditionGroup {
    pub id: String,
    pub logic: ConditionLogic,
    pub rules: Vec<ConditionComparison>,
}

#[derive(SpacetimeType, Clone)]
pub enum MutationOperation { Set, Increment, Toggle }

#[derive(SpacetimeType, Clone)]
pub struct StateMutation {
    pub id: String,
    pub key: String,
    pub operation: MutationOperation,
    pub value: Option<StatePrimitive>,
}

#[derive(SpacetimeType, Clone)]
pub struct SignalField {
    pub key: String,
    pub value: StatePrimitive,
}

#[derive(SpacetimeType, Clone)]
pub struct SignalPayload { pub fields: Vec<SignalField> }

#[derive(SpacetimeType, Clone)]
pub struct SignalTrigger {
    pub id: String,
    pub name: String,
    pub payload: SignalPayload,
}

#[table(accessor = passage_option, public)]
pub struct PassageOption {
    #[primary_key]
    #[auto_inc]
    pub passage_option_id: u64,

    #[index(btree)]
    pub passage_id: u64,

    pub text: String,

    pub condition: Option<ConditionGroup>,

    pub mutations: Vec<StateMutation>,

    pub signals: Vec<SignalTrigger>,

    pub tone_tag: Option<String>,

    pub repeatable: bool,

    pub target_passage_id: Option<u64>,

    pub created: UserEditEvent,

    pub updated: Option<UserEditEvent>,

    pub deleted: Option<UserEditEvent>,
}
