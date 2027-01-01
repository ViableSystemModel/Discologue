use spacetimedb::{ViewContext, table, view};

use super::access::read_conversation;
use crate::user_edit_event::UserEditEvent;

/// One Passage, without its text, which lives in `passage_text_update`.
#[derive(Clone)]
#[table(accessor = passage)]
pub struct Passage {
    /// Made up at random by whoever creates it, so that an editor can go on working with a new
    /// Passage before the server has it.
    #[primary_key]
    pub passage_id: u64,

    #[index(btree)]
    pub conversation_id: u64,

    pub title: String,

    /// Empty until someone picks a Voice.
    pub voice_id: Option<u64>,

    pub position_x: f64,

    pub position_y: f64,

    pub created: UserEditEvent,

    pub updated: Option<UserEditEvent>,

    pub deleted: Option<UserEditEvent>,

    /// The Passage that comes next when this one has no Response Options. None ends the Conversation
    /// then. Kept, but without effect, while it has some or success of its own Check leads on. Last, so that publishing adds a column
    /// rather than reordering the table.
    #[default(None::<u64>)]
    pub target_passage_id: Option<u64>,
}

impl Passage {
    /// As it is before anyone writes in it.
    pub fn empty(passage_id: u64, conversation_id: u64, created: UserEditEvent) -> Self {
        Passage {
            passage_id,
            conversation_id,
            title: String::new(),
            voice_id: None,
            position_x: 0.0,
            position_y: 0.0,
            created,
            updated: None,
            deleted: None,
            target_passage_id: None,
        }
    }
}

/// A Conversation's Passages. Includes deleted ones, since they can be restored.
#[view(accessor = conversation_passages, public)]
pub fn conversation_passages(ctx: &ViewContext, conversation_id: u64) -> Vec<Passage> {
    if read_conversation(ctx, conversation_id).is_none() {
        return vec![];
    }
    ctx.db.passage().conversation_id().filter(conversation_id).collect()
}
