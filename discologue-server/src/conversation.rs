use spacetimedb::{table};
use crate::user_edit_event::{UserEditEvent};

#[table(accessor = conversation, public)]
pub struct Conversation {
    #[primary_key]
    #[auto_inc]
    pub conversation_id: u64,

    #[index(btree)]
    pub game_id: u64,

    pub name: String,

    #[unique]
    pub entry_point: Option<u64>,

    pub created: UserEditEvent,

    pub updated: Option<UserEditEvent>,

    pub deleted: Option<UserEditEvent>,
}
