use spacetimedb::{ConnectionId, ReducerContext, SpacetimeType, Table, ViewContext, reducer, table, view};

use super::access::{access_to, read_conversation, write_passage};
use crate::access::Access;
use crate::user::{UserFindBy, UserReadable};

/// Where someone is editing right now. One per open editor.
#[derive(Clone)]
#[table(accessor = passage_cursor_presence)]
pub struct PassageCursorPresence {
    #[primary_key]
    pub connection_id: ConnectionId,

    #[index(btree)]
    pub conversation_id: u64,

    pub passage_id: u64,

    pub user_id: u64,

    pub anchor: u32,

    pub head: u32,
}

#[derive(SpacetimeType, Debug)]
pub struct PassageCursor {
    pub connection_id: ConnectionId,
    pub passage_id: u64,
    pub label: String,
    pub image_url: Option<String>,
    pub anchor: u32,
    pub head: u32,
}

/// Shows the caller's cursor to others, which takes Write.
#[reducer]
pub fn publish_passage_cursor(
    ctx: &ReducerContext,
    passage_id: u64,
    anchor: u32,
    head: u32,
) -> Result<(), String> {
    let writing = write_passage(ctx, passage_id)?;
    let connection_id = ctx.connection_id().ok_or("Only an open editor has a cursor")?;
    let presence = PassageCursorPresence {
        connection_id,
        conversation_id: writing.item.conversation_id,
        passage_id,
        user_id: writing.edit.by,
        anchor,
        head,
    };
    let cursors = ctx.db.passage_cursor_presence();
    if cursors.connection_id().find(connection_id).is_some() {
        cursors.connection_id().update(presence);
    } else {
        cursors.insert(presence);
    }
    Ok(())
}

/// Hides the caller's cursor, for when their editor goes away.
pub fn forget_cursor(ctx: &ReducerContext) {
    if let Some(connection_id) = ctx.connection_id() {
        ctx.db.passage_cursor_presence().connection_id().delete(connection_id);
    }
}

/// The cursors in a Conversation, of those who still have Write to it. Someone who loses it while
/// connected keeps a row until they disconnect, but it's no longer shown.
#[view(accessor = conversation_cursors, public)]
pub fn conversation_cursors(ctx: &ViewContext, conversation_id: u64) -> Vec<PassageCursor> {
    let Some(reading) = read_conversation(ctx, conversation_id) else { return vec![] };
    ctx.db
        .passage_cursor_presence()
        .conversation_id()
        .filter(conversation_id)
        .filter(|cursor| access_to(ctx, &reading.item, cursor.user_id) == Some(Access::Write))
        .filter_map(|cursor| {
            ctx.find_user(UserFindBy::UserId(cursor.user_id)).map(|person| PassageCursor {
                connection_id: cursor.connection_id,
                passage_id: cursor.passage_id,
                label: person.label(),
                image_url: person.image_url,
                anchor: cursor.anchor,
                head: cursor.head,
            })
        })
        .collect()
}
