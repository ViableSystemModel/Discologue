use spacetimedb::{CtxDbRead, SpacetimeType};

use crate::conversation::conversation__view;
use crate::game::{Game, GameReadable};
use crate::game_access::{GameAccess, GameAccessType, game_access__view};
use crate::my_conversation::MyConversation;

#[derive(SpacetimeType)]
pub struct MyGame {
    pub game_id: u64,
    pub name: String,
    pub owned: bool,
    pub can_read: bool,
    pub can_write: bool,
    pub conversations: Vec<MyConversation>,
}

impl MyGame {
    pub fn from(game: &Game, access: &GameAccess) -> Result<Self, String> {
        if game.game_id != access.game_id {
            return Err(format!("Attempted to create a MyGame view from game {} with unrelated game_access {}", game.game_id, access.game_id));
        }

        Ok(MyGame {
            game_id: game.game_id,
            name: game.name.clone(),
            owned: game.owner_user_id == access.user_id,
            can_read: access.access_type.can_read(),
            can_write: access.access_type.can_write(),
            conversations: vec![],
        })
    }
}

pub trait MyGameReadable: CtxDbRead {
    fn user_owned_games(
        self: &Self,
        user_id: u64,
    ) -> Vec<MyGame>;

    fn find_my_game(
        self: &Self,
        user_id: u64,
        game_id: u64,
    ) -> Option<MyGame>;
}

impl<Db: CtxDbRead> MyGameReadable for Db {
    fn user_owned_games(
        self: &Self,
        user_id: u64,
    ) -> Vec<MyGame> {
        self.db_read_only()
            .game_access()
            .user_id()
            .filter(user_id)
            .filter(|ga| ga.access_type != GameAccessType::Revoked)
            .flat_map(|ga| self.find_game(ga.game_id)
                .and_then(|g| MyGame::from(&g, &ga).ok())
                .map(|mut my_game| {
                    my_game.conversations = self
                        .db_read_only()
                        .conversation()
                        .game_id()
                        .filter(my_game.game_id)
                        .filter(|c| c.deleted.is_none())
                        .map(MyConversation::from)
                        .collect();
                    my_game
                })
                .into_iter()
            )
            .collect()
    }

    fn find_my_game(
        self: &Self,
        user_id: u64,
        game_id: u64,
    ) -> Option<MyGame> {
        self.db_read_only()
            .game_access()
            .by_game_id_and_user_id()
            .filter((game_id, user_id))
            .filter(|ga| ga.access_type != GameAccessType::Revoked)
            .filter_map(|ga| self.find_game(ga.game_id).map(|g| (g, ga)))
            .filter_map(|(g, ga)| MyGame::from(&g, &ga)
                .map(Some)
                .unwrap_or_default()
            )
            .next()
    }
}
