use std::collections::BTreeSet;

use spacetimedb::{CtxDbRead, ReducerContext, SpacetimeType, Table, ViewContext, reducer, table, view};

use crate::helpers::required_name;
use crate::team::{TeamReadable, TeamWriteable};
use crate::user::UserReadable;
use crate::user_edit_event::UserEditEvent;

const FIRST_TEAM_NAME: &str = "Main Team";

#[derive(Clone)]
#[table(accessor = game)]
pub struct Game {
    #[primary_key]
    #[auto_inc]
    pub game_id: u64,

    pub name: String,

    /// Creates the Game's Teams. Doesn't by itself give Access to its Conversations.
    #[index(btree)]
    pub owner_user_id: u64,

    pub created: UserEditEvent,

    pub updated: Option<UserEditEvent>,

    pub deleted: Option<UserEditEvent>,
}

#[derive(SpacetimeType, Debug)]
pub struct MyGame {
    pub game_id: u64,
    pub name: String,
    pub owned: bool,
}

pub trait GameReadable: CtxDbRead {
    fn find_game(&self, game_id: u64) -> Option<Game>;

    /// The Games someone owns or has a Team in.
    fn games_for_user(&self, user_id: u64) -> Vec<Game>;

    /// Whether someone owns a Game or is on any of its Teams, and so may see what's released.
    fn is_on_game(&self, game_id: u64, user_id: u64) -> bool;
}

impl<Db: CtxDbRead> GameReadable for Db {
    fn find_game(&self, game_id: u64) -> Option<Game> {
        self.db_read_only()
            .game()
            .game_id()
            .find(game_id)
            .filter(|game| game.deleted.is_none())
    }

    fn games_for_user(&self, user_id: u64) -> Vec<Game> {
        let owned = self.db_read_only().game().owner_user_id().filter(user_id).map(|game| game.game_id);
        let joined = self.memberships(user_id).into_iter().map(|(team, _)| team.game_id);
        owned
            .chain(joined)
            .collect::<BTreeSet<_>>()
            .into_iter()
            .filter_map(|game_id| self.find_game(game_id))
            .collect()
    }

    fn is_on_game(&self, game_id: u64, user_id: u64) -> bool {
        self.find_game(game_id).is_some_and(|game| game.owner_user_id == user_id)
            || self.access_to_game(game_id, user_id).is_some()
    }
}

/// Creates a Game along with its first Team, so its owner can start writing straight away.
#[reducer]
pub fn create_game(ctx: &ReducerContext, name: String) -> Result<(), String> {
    let name = required_name("Game", &name)?;
    let created = UserEditEvent::now(ctx)?;
    let game = ctx.db.game().insert(Game {
        game_id: 0,
        name,
        owner_user_id: created.by,
        created: created.clone(),
        updated: None,
        deleted: None,
    });
    ctx.add_team(game.game_id, FIRST_TEAM_NAME.to_string(), created);
    Ok(())
}

#[view(accessor = list_my_games, public)]
pub fn list_my_games(ctx: &ViewContext) -> Vec<MyGame> {
    let Ok(user) = ctx.require_authed_user(ctx.sender()) else { return vec![] };
    ctx.games_for_user(user.user_id)
        .into_iter()
        .map(|game| MyGame {
            owned: game.owner_user_id == user.user_id,
            game_id: game.game_id,
            name: game.name,
        })
        .collect()
}
