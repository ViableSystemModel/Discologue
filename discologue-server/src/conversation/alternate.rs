use spacetimedb::{ViewContext, table, view};

use super::access::read_conversation;
use super::passage::passage__view;
use super::passage_option::Condition;
use crate::user_edit_event::UserEditEvent;

/// Another version of a Passage's line, without its text, which lives in `passage_text_update`. Of
/// those whose Condition is met, the player gets the first.
#[derive(Clone)]
#[table(accessor = passage_alternate)]
pub struct PassageAlternate {
    /// Made up at random by whoever creates it, like a Passage's.
    #[primary_key]
    pub passage_alternate_id: u64,

    #[index(btree)]
    pub passage_id: u64,

    /// Where it comes among the Passage's others, lowest first.
    pub place: f64,

    /// Empty while unfinished. It's never used then.
    pub condition: Option<Condition>,

    pub created: UserEditEvent,

    pub updated: Option<UserEditEvent>,

    pub deleted: Option<UserEditEvent>,
}

/// The Alternates of all of a Conversation's Passages. Includes deleted ones, since they can be
/// restored.
#[view(accessor = conversation_passage_alternates, public)]
pub fn conversation_passage_alternates(ctx: &ViewContext, conversation_id: u64) -> Vec<PassageAlternate> {
    if read_conversation(ctx, conversation_id).is_none() {
        return vec![];
    }
    ctx.db
        .passage()
        .conversation_id()
        .filter(conversation_id)
        .flat_map(|passage| ctx.db.passage_alternate().passage_id().filter(passage.passage_id))
        .collect()
}
