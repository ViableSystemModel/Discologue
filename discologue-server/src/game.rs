use spacetimedb::{CtxDbRead, CtxDbWrite, Table, Timestamp, table};
use crate::user_edit_event::UserEditEvent;
use crate::game_access::{GameAccess, GameAccessType, GameAccessWriteable};

#[derive(Clone)]
#[table(accessor = game)]
pub struct Game {
    #[primary_key]
    #[auto_inc]
    pub game_id: u64,

    pub name: String,

    #[index(btree)]
    pub owner_user_id: u64,

    pub created: UserEditEvent,

    pub updated: Option<UserEditEvent>,

    pub deleted: Option<UserEditEvent>,
}

pub trait GameReadable: CtxDbRead {
    fn find_game(
        self: &Self,
        game_id: u64,
    ) -> Option<Game>;
}

pub trait GameWriteable: CtxDbWrite {
    fn create_game(
        self: &Self,
        name: String,
        owner_user_id: u64,
        created_at: Timestamp,
    ) -> Game;

    fn add_game_ownership(
        self: &Self,
        game: &Game,
        user_id: u64,
        type_: GameAccessType,
        created_at: Timestamp,
    ) -> Result<GameAccess, String>;
}

impl<Db: CtxDbRead> GameReadable for Db {
    fn find_game(
        self: &Self,
        game_id: u64,
    ) -> Option<Game> {
        self.db_read_only()
            .game()
            .game_id()
            .find(game_id)
            .filter(|game| game.deleted.is_none())
    }
}

impl<Db: CtxDbWrite> GameWriteable for Db {
    fn create_game(
        self: &Self,
        name: String,
        owner_user_id: u64,
        created_at: Timestamp,
    ) -> Game {
        self.db().game().insert(Game {
            game_id: 0,
            name: name,
            owner_user_id: owner_user_id,
            created: UserEditEvent {
                by: owner_user_id,
                at: created_at,
            },
            updated: None,
            deleted: None,
        })
    }

    fn add_game_ownership(
        self: &Self,
        game: &Game,
        user_id: u64,
        type_: GameAccessType,
        created_at: Timestamp,
    ) -> Result<GameAccess, String> {
        if game.owner_user_id != user_id {
            Err(format!("Attempted to add ownership to user {}, but game owner was already set as {}", user_id, game.owner_user_id))
        } else {
            Ok(self.upsert_game_access(game.game_id, user_id, type_, created_at))
        }
    }
}
