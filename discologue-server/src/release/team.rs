//! Copies of everything a Team owns.

use std::collections::HashMap;

use spacetimedb::{
    CtxDbRead, ProcedureContext, ReducerContext, SpacetimeType, Table, Timestamp, ViewContext, procedure, reducer,
    table, view,
};

use crate::conversation::{
    ConversationContent, conversations_of_team, copy_of, find_conversation, find_copy, keep_copy, read_content,
};
use super::described;
use crate::game::GameReadable;
use crate::team::{Team, TeamReadable};
use crate::user::{UserFindBy, UserReadable};
use crate::user_edit_event::UserEditEvent;

const NOT_YOURS: &str = "This Team doesn't exist or you can't make its releases.";
const NOTHING: &str = "This Team has no Conversations to release yet.";

/// Every Conversation of a Team, as they were when it was made. Never deleted, and only its name and
/// notes ever change.
#[derive(Clone)]
#[table(accessor = team_release)]
pub struct TeamRelease {
    #[primary_key]
    #[auto_inc]
    pub team_release_id: u64,

    #[index(btree)]
    pub team_id: u64,

    /// Counts up from 1 within the Team.
    pub number: u32,

    pub name: Option<String>,

    pub notes: Option<String>,

    pub conversation_copy_ids: Vec<u64>,

    pub created: UserEditEvent,

    /// The name or notes.
    pub updated: Option<UserEditEvent>,
}

/// A Team Release as everyone on its Game sees it.
#[derive(SpacetimeType, Debug)]
pub struct MyTeamRelease {
    pub team_release_id: u64,
    pub team_id: u64,
    pub number: u32,
    pub name: Option<String>,
    pub notes: Option<String>,
    /// The name of who made it.
    pub made_by: String,
    pub made_at: Timestamp,
    pub conversations: Vec<ReleasedConversation>,
}

#[derive(SpacetimeType, Debug)]
pub struct ReleasedConversation {
    /// What `released_conversation` needs to find it.
    pub conversation_copy_id: u64,
    pub conversation_id: u64,
    pub name: String,
    /// When it was released.
    pub identifier: String,
    /// What games go by now. Empty when the Conversation no longer exists.
    pub current_identifier: Option<String>,
    /// When someone last chose another one.
    pub identified_at: Option<Timestamp>,
}

#[derive(SpacetimeType, Clone, Copy, Debug, PartialEq)]
pub enum SinceLastRelease {
    New,
    Changed,
    Unchanged,
}

/// A Conversation as it would be in a release made now.
#[derive(SpacetimeType, Debug)]
pub struct Unreleased {
    pub content: ConversationContent,
    pub since_last_release: SinceLastRelease,
}

/// A Team whose releases the caller may make.
fn require_releasable_team(db: &impl CtxDbRead, team_id: u64, user_id: u64) -> Result<Team, String> {
    db.find_team(team_id)
        .filter(|team| db.can_release_for(team, user_id))
        .ok_or_else(|| NOT_YOURS.to_string())
}

pub(super) fn find_team_release(db: &impl CtxDbRead, team_release_id: u64) -> Option<TeamRelease> {
    db.db_read_only().team_release().team_release_id().find(team_release_id)
}

fn last_release(db: &impl CtxDbRead, team_id: u64) -> Option<TeamRelease> {
    db.db_read_only().team_release().team_id().filter(team_id).max_by_key(|release| release.number)
}

/// Copies every Conversation the Team owns, all from the same moment. Those Shared with it are up to
/// the Teams that own them.
#[reducer]
pub fn make_team_release(
    ctx: &ReducerContext,
    team_id: u64,
    name: Option<String>,
    notes: Option<String>,
) -> Result<(), String> {
    let created = UserEditEvent::now(ctx)?;
    let team = require_releasable_team(ctx, team_id, created.by)?;
    let (name, notes) = described(name, notes)?;
    let contents = contents_of(ctx, &team)?;
    let number = last_release(ctx, team.team_id).map_or(1, |last| last.number + 1);
    ctx.db.team_release().insert(TeamRelease { name, notes, ..new_release(ctx, team, number, contents, created) });
    Ok(())
}

/// What a Game Release has of a Team that's released along with it. That's the last Team Release
/// when nothing a player would notice changed since, so that nobody has to tell two of the same apart.
pub(super) fn release_now(ctx: &ReducerContext, team_id: u64, created: UserEditEvent) -> Result<TeamRelease, String> {
    let team = require_releasable_team(ctx, team_id, created.by)?;
    let contents = contents_of(ctx, &team)?;
    let last = last_release(ctx, team.team_id);
    let number = last.as_ref().map_or(1, |last| last.number + 1);
    if let Some(last) = last {
        let before: Vec<_> = last.conversation_copy_ids.iter().filter_map(|id| copy_of(ctx, *id)).collect();
        if before.len() == contents.len() && before.iter().zip(&contents).all(|(old, new)| old.plays_the_same(new)) {
            return Ok(last);
        }
    }
    Ok(ctx.db.team_release().insert(new_release(ctx, team, number, contents, created)))
}

/// Everything a Team owns, as it is now.
fn contents_of(ctx: &ReducerContext, team: &Team) -> Result<Vec<ConversationContent>, String> {
    let contents: Vec<_> =
        conversations_of_team(ctx, team.team_id).into_iter().map(|conversation| read_content(ctx, conversation)).collect();
    if contents.is_empty() { Err(NOTHING.to_string()) } else { Ok(contents) }
}

fn new_release(
    ctx: &ReducerContext,
    team: Team,
    number: u32,
    contents: Vec<ConversationContent>,
    created: UserEditEvent,
) -> TeamRelease {
    TeamRelease {
        team_release_id: 0,
        team_id: team.team_id,
        number,
        name: None,
        notes: None,
        conversation_copy_ids: contents.into_iter().map(|content| keep_copy(ctx, content)).collect(),
        created,
        updated: None,
    }
}

/// Changes what a release is called and what's said about it. What's in it never changes.
#[reducer]
pub fn describe_team_release(
    ctx: &ReducerContext,
    team_release_id: u64,
    name: Option<String>,
    notes: Option<String>,
) -> Result<(), String> {
    let edit = UserEditEvent::now(ctx)?;
    let release = ctx.db.team_release().team_release_id().find(team_release_id).ok_or(NOT_YOURS)?;
    require_releasable_team(ctx, release.team_id, edit.by)?;
    let (name, notes) = described(name, notes)?;
    ctx.db.team_release().team_release_id().update(TeamRelease { name, notes, updated: Some(edit), ..release });
    Ok(())
}

/// What a Team Release made now would have, for those who may make one. It's not a view, because that
/// would put every text together again whenever anyone on the Team types.
#[procedure]
pub fn preview_team_release(ctx: &mut ProcedureContext, team_id: u64) -> Result<Vec<Unreleased>, String> {
    ctx.try_with_tx(|tx| {
        let user = tx.require_authed_user(tx.sender())?;
        let team = require_releasable_team(&**tx, team_id, user.user_id)?;
        let before: HashMap<u64, ConversationContent> = last_release(&**tx, team.team_id)
            .into_iter()
            .flat_map(|last| last.conversation_copy_ids)
            .filter_map(|id| copy_of(&**tx, id))
            .map(|content| (content.conversation.conversation_id, content))
            .collect();
        let conversations = conversations_of_team(&**tx, team.team_id).into_iter();
        Ok(conversations
            .map(|conversation| {
                let content = read_content(&**tx, conversation);
                let since_last_release = match before.get(&content.conversation.conversation_id) {
                    None => SinceLastRelease::New,
                    Some(before) if before.plays_the_same(&content) => SinceLastRelease::Unchanged,
                    Some(_) => SinceLastRelease::Changed,
                };
                Unreleased { content, since_last_release }
            })
            .collect())
    })
}

/// The Team Releases in every Game someone owns or has a Team in.
#[view(accessor = list_team_releases, public)]
pub fn list_team_releases(ctx: &ViewContext) -> Vec<MyTeamRelease> {
    let Ok(user) = ctx.require_authed_user(ctx.sender()) else { return vec![] };
    ctx.teams_in_users_games(user.user_id)
        .into_iter()
        .flat_map(|team| ctx.db.team_release().team_id().filter(team.team_id))
        .map(|release| MyTeamRelease {
            made_by: ctx.find_user(UserFindBy::UserId(release.created.by)).map(|user| user.label()).unwrap_or_default(),
            made_at: release.created.at,
            conversations: release.conversation_copy_ids.iter().filter_map(|id| released(ctx, *id)).collect(),
            team_release_id: release.team_release_id,
            team_id: release.team_id,
            number: release.number,
            name: release.name,
            notes: release.notes,
        })
        .collect()
}

fn released(ctx: &ViewContext, conversation_copy_id: u64) -> Option<ReleasedConversation> {
    let copy = find_copy(ctx, conversation_copy_id)?;
    let current = find_conversation(ctx, copy.conversation_id);
    Some(ReleasedConversation {
        conversation_copy_id,
        conversation_id: copy.conversation_id,
        name: copy.name,
        identifier: copy.identifier,
        identified_at: current.as_ref().and_then(|current| current.identified.as_ref()).map(|edit| edit.at),
        current_identifier: current.map(|current| current.identifier),
    })
}

/// Everything in a Conversation as it was released, for everyone on its Game. That needs no Access to
/// the Conversation: the Team that released it decided so.
#[view(accessor = released_conversation, public)]
pub fn released_conversation(ctx: &ViewContext, conversation_copy_id: u64) -> Option<ConversationContent> {
    let user = ctx.require_authed_user(ctx.sender()).ok()?;
    let copy = find_copy(ctx, conversation_copy_id)?;
    let team = ctx.find_team(copy.team_id)?;
    ctx.is_on_game(team.game_id, user.user_id).then(|| copy_of(ctx, conversation_copy_id))?
}
