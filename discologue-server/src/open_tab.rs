use spacetimedb::{CtxDbRead, SpacetimeType, table};

use crate::conversation::conversation__view;
use crate::my_conversation::MyConversation;
use crate::my_game::{MyGame, MyGameReadable};


#[table(accessor = open_tab)]
pub struct OpenTab {
    #[primary_key]
    #[auto_inc]
    pub open_tab_id: u64,

    #[index(btree)]
    pub user_id: u64,

    pub entity_type: OpenTabEntityType,

    pub entity_id: u64,
}

#[derive(SpacetimeType)]
pub enum OpenTabEntityType {
    Game,
    Conversation,
}

pub struct MyOpenTab {
    pub open_tab_id: u64,

    pub entity: OpenTabEntity,
}

#[derive(SpacetimeType)]
pub enum OpenTabEntity {
    Game(MyGame),
    Conversation(MyConversation),
}

pub trait MyOpenTabReadable: CtxDbRead {
    fn find_open_tab_entity(
        self: &Self,
        open_tab: &OpenTab,
    ) -> Option<OpenTabEntity>;

    fn open_tabs_for_user(
        self: &Self,
        user_id: u64,
    ) -> Vec<MyOpenTab>;
}

impl<Db: CtxDbRead> MyOpenTabReadable for Db {
    fn find_open_tab_entity(
        self: &Self,
        open_tab: &OpenTab,
    ) -> Option<OpenTabEntity> {
        match open_tab.entity_type {
            OpenTabEntityType::Game => self
                .find_my_game(open_tab.user_id, open_tab.entity_id)
                .map(OpenTabEntity::Game),
            OpenTabEntityType::Conversation => self
                .db_read_only()
                .conversation()
                .conversation_id()
                .find(open_tab.entity_id)
                .filter(|conversation| conversation.deleted.is_none())
                .map(|conversation| OpenTabEntity::Conversation(MyConversation::from(conversation))),
        }
    }

    fn open_tabs_for_user(
        self: &Self,
        user_id: u64,
    ) -> Vec<MyOpenTab> {
        self.db_read_only()
            .open_tab()
            .user_id()
            .filter(user_id)
            .filter_map(|open_tab| self.find_open_tab_entity(&open_tab).map(|entity| MyOpenTab {
                open_tab_id: open_tab.open_tab_id,
                entity,
            }))
            .collect()
    }
}
