use spacetimedb::{CtxDbRead, CtxDbWrite, SpacetimeType, Table, Timestamp, table};
use crate::user_edit_event::UserEditEvent;
use crate::helpers::{OrErr};

#[derive(Clone)]
#[table(
    accessor = game_access,
    index(
        accessor = by_game_id_and_user_id,
        btree(columns = [game_id, user_id])
    ),
)]
pub struct GameAccess {
    #[primary_key]
    #[auto_inc]
    pub game_access_id: u64,

    #[index(btree)]
    pub game_id: u64,

    #[index(btree)]
    pub user_id: u64,

    pub access_type: GameAccessType,

    pub created: UserEditEvent,

    pub updated: Option<UserEditEvent>,
}

#[derive(SpacetimeType, PartialEq, Eq, Clone)]
pub enum GameAccessType {
    Write,  // both read and write
    Read,  // just read
    Revoked,
}

impl GameAccessType {
    pub fn can_read(&self) -> bool {
        match self {
            Self::Write => true,
            Self::Read => true,
            Self::Revoked => false,
        }
    }

    pub fn can_write(&self) -> bool {
        match self {
            Self::Write => true,
            Self::Read => false,
            Self::Revoked => false,
        }
    }
}

pub trait GameAccessReadable: CtxDbRead {
    fn find_game_access(
        self: &Self,
        game_id: u64,
        user_id: u64,
    ) -> Option<GameAccess>;

    fn require_game_read_access(
        self: &Self,
        game_id: u64,
        user_id: u64,
    ) -> Result<GameAccess, String>;

    fn require_game_write_access(
        self: &Self,
        game_id: u64,
        user_id: u64,
    ) -> Result<GameAccess, String>;
}

pub trait GameAccessWriteable: CtxDbWrite {
    fn upsert_game_access(
        self: &Self,
        game_id: u64,
        user_id: u64,
        type_: GameAccessType,
        timestamp: Timestamp,
    ) -> GameAccess;
}

impl<Db: CtxDbRead> GameAccessReadable for Db {
    fn find_game_access(
        self: &Self,
        game_id: u64,
        user_id: u64,
    ) -> Option<GameAccess> {
        self.db_read_only()
            .game_access()
            .by_game_id_and_user_id()
            .filter((game_id, user_id))
            .next()
    }

    fn require_game_read_access(
        self: &Self,
        game_id: u64,
        user_id: u64,
    ) -> Result<GameAccess, String> {
        self.find_game_access(game_id, user_id)
            .or_err(|| "User has no access to this game".to_string())
            .and_then(|access| if access.access_type.can_read() {
                Ok(access)
            } else {
                Err(format!("User {} needs read access for game {}, but their access was revoked", user_id, game_id))
            })
    }

    fn require_game_write_access(
        self: &Self,
        game_id: u64,
        user_id: u64,
    ) -> Result<GameAccess, String> {
        self.find_game_access(game_id, user_id)
            .or_err(|| "User has no access to this game".to_string())
            .and_then(|access| if access.access_type.can_write() {
                Ok(access)
            } else {
                Err(format!("User {} needs write access for game {}", user_id, game_id))
            })
    }
}

impl<Db: CtxDbWrite> GameAccessWriteable for Db {
    fn upsert_game_access(
        self: &Self,
        game_id: u64,
        user_id: u64,
        type_: GameAccessType,
        timestamp: Timestamp,
    ) -> GameAccess {
        let existing = self.find_game_access(game_id, user_id);
        let no_updates_necessary = existing
            .as_ref()
            .map(|ga| ga.access_type == type_)
            .unwrap_or_default();
        if no_updates_necessary {
            return existing.unwrap();
        }

        let edit_event = UserEditEvent {
            by: user_id,
            at: timestamp,
        };
        let (created, updated) = (
            existing.as_ref().map(|ga| ga.created.clone()).unwrap_or(edit_event.clone()),
            existing.as_ref().and_then(|_| Some(edit_event.clone())),
        );
        let game_access_id = existing.as_ref()
            .map(|ga| ga.game_access_id)
            .unwrap_or(0);

        self.db().game_access().insert(GameAccess {
            game_access_id: game_access_id,
            game_id: game_id,
            user_id: user_id,
            access_type: type_,
            created: created,
            updated: updated,
        })
    }
}
