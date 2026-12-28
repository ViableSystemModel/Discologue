use spacetimedb::{ReducerContext, SpacetimeType, Table, ViewContext, reducer, table, view};

use super::access::{read_passage, write_passage};
use crate::user_edit_event::UserEditEvent;

/// One Yjs update to a Passage's text. All of a Passage's updates together are its text, and none
/// can be left out: later ones build on earlier ones.
#[table(accessor = passage_text_update)]
pub struct PassageTextUpdate {
    #[primary_key]
    #[auto_inc]
    pub update_id: u64,

    #[index(btree)]
    pub passage_id: u64,

    pub update: Vec<u8>,

    pub created: UserEditEvent,
}

/// Leaves out who made the update and when, which is kept for the server only.
#[derive(SpacetimeType, Debug)]
pub struct PassageText {
    pub update_id: u64,
    pub passage_id: u64,
    pub update: Vec<u8>,
}

#[reducer]
pub fn append_passage_text_update(ctx: &ReducerContext, passage_id: u64, update: Vec<u8>) -> Result<(), String> {
    let writing = write_passage(ctx, passage_id)?;
    ctx.db.passage_text_update().insert(PassageTextUpdate {
        update_id: 0,
        passage_id: writing.item.passage_id,
        update,
        created: writing.edit,
    });
    Ok(())
}

/// One Passage's text. It's per Passage, not per Conversation, because a view is recomputed in
/// full whenever something it read changes: this way, typing re-reads only that Passage.
#[view(accessor = passage_text, public)]
pub fn passage_text(ctx: &ViewContext, passage_id: u64) -> Vec<PassageText> {
    if read_passage(ctx, passage_id).is_none() {
        return vec![];
    }
    ctx.db
        .passage_text_update()
        .passage_id()
        .filter(passage_id)
        .map(|row| PassageText { update_id: row.update_id, passage_id: row.passage_id, update: row.update })
        .collect()
}
