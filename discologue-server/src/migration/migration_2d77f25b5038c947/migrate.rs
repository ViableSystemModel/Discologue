//! Leaves out the text that Passages used to have for a Check, now that Response Options have
//! real ones. It keeps everything else.

use spacetimedb::{MigrationContext, Table};

use super::{Dropped, dropped};
use crate::conversation::{Passage, PassageTable};
use crate::user_edit_event::UserEditEvent;

pub(super) fn migrate(ctx: &MigrationContext<Dropped>) -> Result<(), String> {
    for old in ctx.dropped.passage().iter() {
        ctx.db.passage().insert(Passage {
            passage_id: old.passage_id,
            conversation_id: old.conversation_id,
            title: old.title,
            voice_id: old.voice_id,
            position_x: old.position_x,
            position_y: old.position_y,
            created: event(old.created),
            updated: old.updated.map(event),
            deleted: old.deleted.map(event),
            target_passage_id: None,
        });
    }
    Ok(())
}

fn event(old: dropped::UserEditEvent) -> UserEditEvent {
    UserEditEvent { by: old.by, at: old.at }
}
