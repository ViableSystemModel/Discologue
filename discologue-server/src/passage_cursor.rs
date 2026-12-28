use spacetimedb::{ConnectionId, ReducerContext, Table, reducer, table};

#[table(accessor = passage_cursor_presence, public, index(accessor = connection_id, btree(columns = [connection_id])))]
pub struct PassageCursorPresence {
    #[primary_key]
    pub connection_id: ConnectionId,
    pub passage_id: u64,
    pub session_id: String,
    pub label: String,
    pub color: String,
    pub anchor: u32,
    pub head: u32,
    #[default(None)]
    pub image_url: Option<String>,
}

#[table(accessor = passage_cursor_event, public, event)]
pub struct PassageCursorEvent {
    #[primary_key]
    #[auto_inc]
    pub event_id: u64,
    pub passage_id: u64,
    pub session_id: String,
    pub label: String,
    pub color: String,
    pub anchor: u32,
    pub head: u32,
    pub active: bool,
    pub image_url: Option<String>,
}

#[reducer]
pub fn publish_passage_cursor(
    ctx: &ReducerContext,
    passage_id: u64,
    session_id: String,
    label: String,
    image_url: Option<String>,
    color: String,
    anchor: u32,
    head: u32,
    active: bool,
) {
    let Some(connection_id) = ctx.connection_id() else { return };
    let presence_table = ctx.db.passage_cursor_presence();
    let existing = presence_table.connection_id().find(connection_id);
    if let Some(existing) = existing {
        if !active {
            ctx.db.passage_cursor_event().insert(PassageCursorEvent {
                event_id: 0, passage_id: existing.passage_id, session_id: existing.session_id,
                label: existing.label, image_url: existing.image_url, color: existing.color, anchor: existing.anchor, head: existing.head, active: false,
            });
            presence_table.connection_id().delete(&connection_id);
            return;
        }
    } else if !active {
        return;
    }
    if active {
        if let Some(existing) = presence_table.connection_id().find(connection_id) {
            if existing.passage_id != passage_id {
                ctx.db.passage_cursor_event().insert(PassageCursorEvent {
                    event_id: 0, passage_id: existing.passage_id, session_id: existing.session_id,
                    label: existing.label, image_url: existing.image_url, color: existing.color, anchor: existing.anchor, head: existing.head, active: false,
                });
            }
        }
        let presence = PassageCursorPresence {
            connection_id,
            passage_id,
            session_id: session_id.clone(),
            label: label.clone(),
            image_url: image_url.clone(),
            color: color.clone(),
            anchor,
            head,
        };
        if presence_table.connection_id().find(connection_id).is_some() {
            presence_table.connection_id().update(presence);
        } else {
            presence_table.insert(presence);
        }
    }
    ctx.db.passage_cursor_event().insert(PassageCursorEvent {
        event_id: 0, passage_id, session_id, label, image_url, color, anchor, head, active,
    });
}

#[reducer(client_disconnected)]
pub fn on_client_disconnected(ctx: &ReducerContext) -> Result<(), String> {
    let Some(connection_id) = ctx.connection_id() else { return Ok(()) };
    if let Some(presence) = ctx.db.passage_cursor_presence().connection_id().find(connection_id) {
        ctx.db.passage_cursor_event().insert(PassageCursorEvent {
            event_id: 0, passage_id: presence.passage_id, session_id: presence.session_id,
            label: presence.label, image_url: presence.image_url, color: presence.color, anchor: presence.anchor, head: presence.head, active: false,
        });
        ctx.db.passage_cursor_presence().connection_id().delete(&connection_id);
    }
    Ok(())
}
