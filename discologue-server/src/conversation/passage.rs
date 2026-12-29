use spacetimedb::{ReducerContext, ViewContext, reducer, table, view};

use super::access::{read_conversation, write_passage};
use crate::user_edit_event::UserEditEvent;

/// One Passage, without its text, which lives in `passage_text_update`.
#[derive(Clone)]
#[table(accessor = passage)]
pub struct Passage {
    #[primary_key]
    #[auto_inc]
    pub passage_id: u64,

    #[index(btree)]
    pub conversation_id: u64,

    pub title: String,

    /// Empty until someone picks a Voice.
    pub voice_id: Option<u64>,

    /// Only shown. The game does any actual check.
    pub skill_check: Option<String>,

    pub position_x: f64,

    pub position_y: f64,

    pub created: UserEditEvent,

    pub updated: Option<UserEditEvent>,

    pub deleted: Option<UserEditEvent>,
}

#[reducer]
pub fn delete_passage(ctx: &ReducerContext, passage_id: u64) -> Result<(), String> {
    let writing = write_passage(ctx, passage_id)?;
    if writing.item.deleted.is_none() {
        ctx.db.passage().passage_id().update(Passage { deleted: Some(writing.edit), ..writing.item });
    }
    Ok(())
}

#[reducer]
pub fn restore_passage(ctx: &ReducerContext, passage_id: u64) -> Result<(), String> {
    let writing = write_passage(ctx, passage_id)?;
    if writing.item.deleted.is_some() {
        ctx.db.passage().passage_id().update(Passage {
            deleted: None,
            updated: Some(writing.edit),
            ..writing.item
        });
    }
    Ok(())
}

/// A Conversation's Passages. Includes deleted ones, since they can be restored.
#[view(accessor = conversation_passages, public)]
pub fn conversation_passages(ctx: &ViewContext, conversation_id: u64) -> Vec<Passage> {
    if read_conversation(ctx, conversation_id).is_none() {
        return vec![];
    }
    ctx.db.passage().conversation_id().filter(conversation_id).collect()
}
