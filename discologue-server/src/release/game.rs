//! Copies of a whole Game: Team Releases, along with what the Game had a single version of then.

use std::collections::{BTreeMap, HashSet};

use spacetimedb::{
    CtxDbRead, FileId, ReducerContext, SpacetimeType, Table, Timestamp, ViewContext, reducer, table, view,
};

use super::described;
use super::team::{TeamRelease, find_team_release, release_now};
use crate::conversation::{copy_of, find_conversation, find_copy};
use crate::game::{Game, GameReadable};
use crate::state_variable::{StateValue, StateVariableOwner, StateVariableType, shared_state_variables};
use crate::team::TeamReadable;
use crate::user::{UserFindBy, UserReadable};
use crate::user_edit_event::UserEditEvent;
use crate::voice::{ConversationVoice, Voice, seen_as, voices_of_game};

const NOT_YOURS: &str = "This Game doesn't exist or you can't make its releases.";
const NOTHING: &str = "A Game Release needs at least one Team Release.";
const NOT_ITS_TEAM: &str = "That Team Release isn't from one of this Game's Teams.";
const TEAM_TWICE: &str = "A Game Release can have only one Team Release from each Team.";

/// Someone the Game's owner allows to make its releases. Only while they're on one of its Teams.
#[derive(Clone)]
#[table(accessor = game_releaser)]
pub struct GameReleaser {
    #[primary_key]
    #[auto_inc]
    pub game_releaser_id: u64,

    #[index(btree)]
    pub game_id: u64,

    #[index(btree)]
    pub user_id: u64,

    pub created: UserEditEvent,
}

/// Never deleted, and only its name and notes ever change.
#[derive(Clone)]
#[table(accessor = game_release)]
pub struct GameRelease {
    #[primary_key]
    #[auto_inc]
    pub game_release_id: u64,

    #[index(btree)]
    pub game_id: u64,

    /// Counts up from 1 within the Game.
    pub number: u32,

    pub name: Option<String>,

    pub notes: Option<String>,

    /// One from each Team it includes.
    pub team_release_ids: Vec<u64>,

    /// Every Conversation of those.
    pub conversations: Vec<IdentifiedCopy>,

    pub created: UserEditEvent,

    /// The name or notes.
    pub updated: Option<UserEditEvent>,
}

#[derive(SpacetimeType, Clone, Debug, PartialEq)]
pub struct IdentifiedCopy {
    pub conversation_copy_id: u64,
    /// What the game goes by: the one it had when the Game Release was made, and not when its Team
    /// released it.
    pub identifier: String,
}

#[derive(Clone)]
#[table(accessor = voice_copy)]
pub struct VoiceCopy {
    #[primary_key]
    #[auto_inc]
    pub voice_copy_id: u64,

    #[index(btree)]
    pub game_release_id: u64,

    #[index(btree)]
    pub voice_id: u64,

    pub name: String,

    pub identifier: String,

    pub title: Option<String>,

    pub color: String,

    /// The same file as the Voice had. It stays for as long as this does.
    pub portrait: Option<FileId>,

    /// It was already deleted then, but a Passage or Check still had it.
    pub deleted: bool,
}

/// One that belonged to the Game or one of its Voices. A Conversation's own are in its copy.
#[derive(Clone, Debug, PartialEq)]
#[table(accessor = game_state_variable_copy)]
pub struct GameStateVariableCopy {
    #[primary_key]
    #[auto_inc]
    pub game_state_variable_copy_id: u64,

    #[index(btree)]
    pub game_release_id: u64,

    pub state_variable_id: u64,

    pub belongs_to: StateVariableOwner,

    pub name: String,

    pub value_type: StateVariableType,

    pub enum_values: Vec<String>,

    pub default_value: StateValue,

    pub description: Option<String>,
}

/// A Game Release as everyone on its Game sees it.
#[derive(SpacetimeType, Debug)]
pub struct MyGameRelease {
    pub game_release_id: u64,
    pub game_id: u64,
    pub number: u32,
    pub name: Option<String>,
    pub notes: Option<String>,
    /// The name of who made it.
    pub made_by: String,
    pub made_at: Timestamp,
    pub team_release_ids: Vec<u64>,
    /// `released_conversation` has what's in them.
    pub conversations: Vec<IdentifiedCopy>,
}

/// What a Game Release has besides its Conversations.
#[derive(SpacetimeType, Debug)]
pub struct ReleasedDefinitions {
    pub game_release_id: u64,
    pub voices: Vec<ConversationVoice>,
    pub state_variables: Vec<GameStateVariableCopy>,
}

#[derive(SpacetimeType, Debug, PartialEq)]
pub struct MyGameReleaser {
    pub game_id: u64,
    pub user_id: u64,
    pub is_me: bool,
}

/// A Game whose releases the caller may make: its owner, and those on its Teams whom they allow.
fn require_releasable_game(db: &impl CtxDbRead, game_id: u64, user_id: u64) -> Result<Game, String> {
    db.find_game(game_id)
        .filter(|game| {
            game.owner_user_id == user_id
                || (find_releaser(db, game_id, user_id).is_some() && db.access_to_game(game_id, user_id).is_some())
        })
        .ok_or_else(|| NOT_YOURS.to_string())
}

fn find_releaser(db: &impl CtxDbRead, game_id: u64, user_id: u64) -> Option<GameReleaser> {
    db.db_read_only().game_releaser().user_id().filter(user_id).find(|releaser| releaser.game_id == game_id)
}

/// Lets someone on one of the Game's Teams make its releases, or no longer. Only its owner may, and
/// always can themselves.
#[reducer]
pub fn set_can_release_game(
    ctx: &ReducerContext,
    game_id: u64,
    member_user_id: u64,
    can_release: bool,
) -> Result<(), String> {
    let edit = UserEditEvent::now(ctx)?;
    ctx.find_game(game_id)
        .filter(|game| game.owner_user_id == edit.by)
        .ok_or("This Game doesn't exist or you don't own it.")?;
    ctx.access_to_game(game_id, member_user_id).ok_or("They aren't on any of this Game's Teams.")?;
    match find_releaser(ctx, game_id, member_user_id) {
        Some(releaser) if !can_release => _ = ctx.db.game_releaser().game_releaser_id().delete(releaser.game_releaser_id),
        None if can_release => {
            ctx.db.game_releaser().insert(GameReleaser {
                game_releaser_id: 0,
                game_id,
                user_id: member_user_id,
                created: edit,
            });
        }
        _ => {}
    }
    Ok(())
}

/// Call this when someone left a Team. Once it was their last in the Game, they may no longer make
/// its releases, also not when they join one again.
pub fn forget_releaser_without_team(ctx: &ReducerContext, game_id: u64, user_id: u64) {
    if ctx.access_to_game(game_id, user_id).is_none() {
        if let Some(releaser) = find_releaser(ctx, game_id, user_id) {
            ctx.db.game_releaser().game_releaser_id().delete(releaser.game_releaser_id);
        }
    }
}

/// Combines Team Releases with what the Game has now of what all its Teams share. Teams in
/// `release_now` are released along with it, which takes being allowed to for each of them.
#[reducer]
pub fn make_game_release(
    ctx: &ReducerContext,
    game_id: u64,
    name: Option<String>,
    notes: Option<String>,
    team_release_ids: Vec<u64>,
    release_now_team_ids: Vec<u64>,
) -> Result<(), String> {
    let created = UserEditEvent::now(ctx)?;
    let game = require_releasable_game(ctx, game_id, created.by)?;
    let (name, notes) = described(name, notes)?;
    let mut by_team: BTreeMap<u64, TeamRelease> = BTreeMap::new();
    for id in team_release_ids {
        let release = find_team_release(ctx, id).ok_or(NOT_ITS_TEAM)?;
        if by_team.insert(release.team_id, release).is_some() {
            return Err(TEAM_TWICE.to_string());
        }
    }
    for team_id in release_now_team_ids {
        if by_team.insert(team_id, release_now(ctx, team_id, created.clone())?).is_some() {
            return Err(TEAM_TWICE.to_string());
        }
    }
    if by_team.is_empty() {
        return Err(NOTHING.to_string());
    }
    if by_team.keys().any(|id| ctx.find_team(*id).is_none_or(|team| team.game_id != game.game_id)) {
        return Err(NOT_ITS_TEAM.to_string());
    }

    let copy_ids: Vec<u64> = by_team.values().flat_map(|release| &release.conversation_copy_ids).copied().collect();
    let identified = copy_ids.iter().filter_map(|id| {
        let copy = find_copy(ctx, *id)?;
        let now = find_conversation(ctx, copy.conversation_id);
        let identifier = now.map_or(copy.identifier, |conversation| conversation.identifier);
        Some(IdentifiedCopy { conversation_copy_id: *id, identifier })
    });
    let conversations = identified.collect();
    let game_release_id = ctx
        .db
        .game_release()
        .insert(GameRelease {
            game_release_id: 0,
            game_id,
            number: ctx.db.game_release().game_id().filter(game_id).map(|last| last.number).max().unwrap_or(0) + 1,
            name,
            notes,
            team_release_ids: by_team.values().map(|release| release.team_release_id).collect(),
            conversations,
            created,
            updated: None,
        })
        .game_release_id;
    copy_shared(ctx, game_id, game_release_id, &copy_ids);
    Ok(())
}

/// Keeps the Game's Voices and State Variables as they are. As in a Pull, deleted Voices only come
/// along while a Passage or Check still has them.
fn copy_shared(ctx: &ReducerContext, game_id: u64, game_release_id: u64, conversation_copy_ids: &[u64]) {
    let mut used: HashSet<u64> = HashSet::new();
    for content in conversation_copy_ids.iter().filter_map(|id| copy_of(ctx, *id)) {
        used.extend(content.passages.iter().filter_map(|passage| passage.voice_id));
        used.extend(content.checks.iter().filter_map(|check| check.voice_id));
    }
    let mut voices = voices_of_game(ctx, game_id);
    voices.sort_by_key(|voice| voice.voice_id);
    let deleted: HashSet<u64> = voices.iter().filter(|voice| voice.deleted.is_some()).map(|voice| voice.voice_id).collect();
    for voice in voices.into_iter().filter(|voice| voice.deleted.is_none() || used.contains(&voice.voice_id)) {
        ctx.db.voice_copy().insert(copy_voice(game_release_id, voice));
    }

    let mut variables = shared_state_variables(ctx, game_id);
    variables.sort_by_key(|variable| variable.state_variable_id);
    variables.retain(|variable| {
        let went_away = matches!(variable.belongs_to, StateVariableOwner::Voice(voice) if deleted.contains(&voice));
        variable.deleted.is_none() && !went_away
    });
    for variable in variables {
        ctx.db.game_state_variable_copy().insert(GameStateVariableCopy {
            game_state_variable_copy_id: 0,
            game_release_id,
            state_variable_id: variable.state_variable_id,
            belongs_to: variable.belongs_to,
            name: variable.name,
            value_type: variable.value_type,
            enum_values: variable.enum_values,
            default_value: variable.default_value,
            description: variable.description,
        });
    }
}

fn copy_voice(game_release_id: u64, voice: Voice) -> VoiceCopy {
    VoiceCopy {
        voice_copy_id: 0,
        game_release_id,
        voice_id: voice.voice_id,
        name: voice.name,
        identifier: voice.identifier,
        title: voice.title,
        color: voice.color,
        portrait: voice.portrait,
        deleted: voice.deleted.is_some(),
    }
}

/// Whether a Game Release has this picture of a Voice, so that it has to stay.
pub fn is_portrait_released(ctx: &ReducerContext, voice_id: u64, portrait: FileId) -> bool {
    ctx.db.voice_copy().voice_id().filter(voice_id).any(|copy| copy.portrait == Some(portrait))
}

/// Changes what a release is called and what's said about it. What's in it never changes.
#[reducer]
pub fn describe_game_release(
    ctx: &ReducerContext,
    game_release_id: u64,
    name: Option<String>,
    notes: Option<String>,
) -> Result<(), String> {
    let edit = UserEditEvent::now(ctx)?;
    let release = ctx.db.game_release().game_release_id().find(game_release_id).ok_or(NOT_YOURS)?;
    require_releasable_game(ctx, release.game_id, edit.by)?;
    let (name, notes) = described(name, notes)?;
    ctx.db.game_release().game_release_id().update(GameRelease { name, notes, updated: Some(edit), ..release });
    Ok(())
}

/// The Game Releases of every Game someone owns or has a Team in.
#[view(accessor = list_game_releases, public)]
pub fn list_game_releases(ctx: &ViewContext) -> Vec<MyGameRelease> {
    let Ok(user) = ctx.require_authed_user(ctx.sender()) else { return vec![] };
    ctx.games_for_user(user.user_id)
        .into_iter()
        .flat_map(|game| ctx.db.game_release().game_id().filter(game.game_id))
        .map(|release| MyGameRelease {
            made_by: ctx.find_user(UserFindBy::UserId(release.created.by)).map(|user| user.label()).unwrap_or_default(),
            made_at: release.created.at,
            game_release_id: release.game_release_id,
            game_id: release.game_id,
            number: release.number,
            name: release.name,
            notes: release.notes,
            team_release_ids: release.team_release_ids,
            conversations: release.conversations,
        })
        .collect()
}

/// The Voices and State Variables of a Game Release, for everyone on its Game.
#[view(accessor = released_definitions, public)]
pub fn released_definitions(ctx: &ViewContext, game_release_id: u64) -> Option<ReleasedDefinitions> {
    let user = ctx.require_authed_user(ctx.sender()).ok()?;
    let release = ctx.db.game_release().game_release_id().find(game_release_id)?;
    if !ctx.is_on_game(release.game_id, user.user_id) {
        return None;
    }
    let mut voices: Vec<_> = ctx.db.voice_copy().game_release_id().filter(game_release_id).collect();
    voices.sort_by_key(|copy| copy.voice_copy_id);
    let mut state_variables: Vec<_> = ctx.db.game_state_variable_copy().game_release_id().filter(game_release_id).collect();
    state_variables.sort_by_key(|copy| copy.game_state_variable_copy_id);
    let voices = voices.into_iter().map(|copy| ConversationVoice {
        voice_id: copy.voice_id,
        name: copy.name,
        identifier: copy.identifier,
        title: copy.title,
        color: copy.color,
        portrait_path: seen_as(ctx, copy.portrait),
        deleted: copy.deleted,
    });
    Some(ReleasedDefinitions { game_release_id, voices: voices.collect(), state_variables })
}

/// Whom owners allowed to make releases of their Games. Others only see whether they may themselves.
#[view(accessor = list_game_releasers, public)]
pub fn list_game_releasers(ctx: &ViewContext) -> Vec<MyGameReleaser> {
    let Ok(user) = ctx.require_authed_user(ctx.sender()) else { return vec![] };
    ctx.games_for_user(user.user_id)
        .into_iter()
        .flat_map(|game| {
            let releasers = ctx.db.game_releaser().game_id().filter(game.game_id);
            releasers.map(move |releaser| (game.owner_user_id, releaser))
        })
        .map(|(owner, releaser)| (owner, MyGameReleaser {
            game_id: releaser.game_id,
            user_id: releaser.user_id,
            is_me: releaser.user_id == user.user_id,
        }))
        .filter(|(owner, releaser)| *owner == user.user_id || releaser.is_me)
        .map(|(_, releaser)| releaser)
        .collect()
}
