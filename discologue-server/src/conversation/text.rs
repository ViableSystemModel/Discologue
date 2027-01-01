use spacetimedb::{SpacetimeType, ViewContext, table, view};

use super::access::read_passage;
use crate::user_edit_event::UserEditEvent;

/// One Yjs update to the text of a Passage, or of one of its Response Options or Alternates. All of the updates to
/// a text together are that text, and none can be left out: later ones build on earlier ones.
#[table(accessor = passage_text_update)]
pub struct PassageTextUpdate {
    #[primary_key]
    #[auto_inc]
    pub update_id: u64,

    #[index(btree)]
    pub passage_id: u64,

    /// Empty for the text of the Passage itself, as is the one below.
    pub passage_option_id: Option<u64>,

    pub update: Vec<u8>,

    pub created: UserEditEvent,

    #[default(None::<u64>)]
    pub passage_alternate_id: Option<u64>,
}

/// Leaves out who made the update and when, which is kept for the server only.
#[derive(SpacetimeType, Debug)]
pub struct PassageText {
    pub update_id: u64,
    pub passage_id: u64,
    pub passage_option_id: Option<u64>,
    pub passage_alternate_id: Option<u64>,
    pub update: Vec<u8>,
}

/// The text of one Passage, its Response Options and its Alternates. It's per Passage, not per Conversation, because a view is recomputed in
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
        .map(|row| PassageText {
            update_id: row.update_id,
            passage_id: row.passage_id,
            passage_option_id: row.passage_option_id,
            passage_alternate_id: row.passage_alternate_id,
            update: row.update,
        })
        .collect()
}
