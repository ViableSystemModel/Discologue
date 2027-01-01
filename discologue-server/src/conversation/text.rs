use spacetimedb::{SpacetimeType, ViewContext, table, view};

use super::access::read_node;
use crate::user_edit_event::UserEditEvent;

/// One Yjs update to the text of a Passage or Response Option. All of the updates to a text together
/// are that text, and none can be left out: later ones build on earlier ones.
#[table(accessor = text_update)]
pub struct TextUpdate {
    #[primary_key]
    #[auto_inc]
    pub update_id: u64,

    /// The Passage, or the Options that the Response Option is one of.
    #[index(btree)]
    pub node_id: u64,

    /// Empty for the text of a Passage.
    pub response_option_id: Option<u64>,

    pub update: Vec<u8>,

    pub created: UserEditEvent,
}

/// Leaves out who made the update and when, which is kept for the server only.
#[derive(SpacetimeType, Debug)]
pub struct NodeText {
    pub update_id: u64,
    pub node_id: u64,
    pub response_option_id: Option<u64>,
    pub update: Vec<u8>,
}

/// The texts of one Node. It's per Node, not per Conversation, because a view is recomputed in full
/// whenever something it read changes: this way, typing re-reads only that Node.
#[view(accessor = node_text, public)]
pub fn node_text(ctx: &ViewContext, node_id: u64) -> Vec<NodeText> {
    if read_node(ctx, node_id).is_none() {
        return vec![];
    }
    ctx.db
        .text_update()
        .node_id()
        .filter(node_id)
        .map(|row| NodeText {
            update_id: row.update_id,
            node_id: row.node_id,
            response_option_id: row.response_option_id,
            update: row.update,
        })
        .collect()
}
