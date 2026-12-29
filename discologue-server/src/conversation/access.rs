use spacetimedb::{CtxDbRead, ReducerContext, ViewContext};

use super::passage::{Passage, passage__view};
use super::scene::{Conversation, conversation__view};
use super::sharing::conversation_share__view;
use crate::access::Access;
use crate::team::{Team, TeamReadable};
use crate::user::UserReadable;
use crate::user_edit_event::UserEditEvent;

/// Says the same whether it's missing or off limits, so nobody can probe for what exists.
pub const NO_ACCESS: &str = "This Conversation doesn't exist or you don't have access to it.";
const READ_ONLY: &str = "You can read this Conversation, but not change it.";
const NOT_YOURS_TO_SHARE: &str = "Only members of the owning Team with Write can share this Conversation.";

/// Something the caller may read, and what else they may do with it.
pub struct Reading<T> {
    pub item: T,
    pub access: Access,
    pub user_id: u64,
}

/// Something the caller may change, and the record of them doing so.
pub struct Writing<T> {
    pub item: T,
    pub edit: UserEditEvent,
}

/// A Conversation the caller may share, and the Team that owns it.
pub struct Sharing {
    pub conversation: Conversation,
    pub owner: Team,
    pub edit: UserEditEvent,
}

pub fn read_conversation(ctx: &ViewContext, conversation_id: u64) -> Option<Reading<Conversation>> {
    let user_id = ctx.require_authed_user(ctx.sender()).ok()?.user_id;
    let item = find_conversation(ctx, conversation_id)?;
    let access = access_to(ctx, &item, user_id)?;
    Some(Reading { item, access, user_id })
}

pub fn read_passage(ctx: &ViewContext, passage_id: u64) -> Option<Reading<Passage>> {
    let item = ctx.db.passage().passage_id().find(passage_id)?;
    let Reading { access, user_id, .. } = read_conversation(ctx, item.conversation_id)?;
    Some(Reading { item, access, user_id })
}

pub fn write_conversation(ctx: &ReducerContext, conversation_id: u64) -> Result<Writing<Conversation>, String> {
    let edit = UserEditEvent::now(ctx)?;
    let item = find_conversation(ctx, conversation_id).ok_or(NO_ACCESS)?;
    require_write(ctx, &item, edit.by)?;
    Ok(Writing { item, edit })
}

/// Deleted Passages can still be written to. They can be restored, and text typed into one by
/// someone who hadn't yet seen it go is part of its history.
pub fn write_passage(ctx: &ReducerContext, passage_id: u64) -> Result<Writing<Passage>, String> {
    let edit = UserEditEvent::now(ctx)?;
    let item = ctx.db_read_only().passage().passage_id().find(passage_id).ok_or(NO_ACCESS)?;
    let conversation = find_conversation(ctx, item.conversation_id).ok_or(NO_ACCESS)?;
    require_write(ctx, &conversation, edit.by)?;
    Ok(Writing { item, edit })
}

fn require_write(db: &impl CtxDbRead, conversation: &Conversation, user_id: u64) -> Result<(), String> {
    match access_to(db, conversation, user_id) {
        Some(Access::Write) => Ok(()),
        Some(Access::Read) => Err(READ_ONLY.to_string()),
        None => Err(NO_ACCESS.to_string()),
    }
}

pub fn share_conversation(ctx: &ReducerContext, conversation_id: u64) -> Result<Sharing, String> {
    let edit = UserEditEvent::now(ctx)?;
    let conversation = find_conversation(ctx, conversation_id).ok_or(NO_ACCESS)?;
    access_to(ctx, &conversation, edit.by).ok_or(NO_ACCESS)?;
    let owner = ctx
        .find_team(conversation.team_id)
        .filter(|_| may_share(ctx, &conversation, edit.by))
        .ok_or(NOT_YOURS_TO_SHARE)?;
    Ok(Sharing { conversation, owner, edit })
}

/// Whether someone may choose which other Teams can access a Conversation.
pub fn may_share(db: &impl CtxDbRead, conversation: &Conversation, user_id: u64) -> bool {
    access_through(db, conversation.team_id, user_id) == Some(Access::Write)
}

/// The rule itself. Someone has the Access their place on the owning Team gives them. On a Team
/// it's Shared with, they have the lower of their place there and the level it was Shared at.
/// Through several Teams, they have the highest that any one gives.
pub fn access_to(db: &impl CtxDbRead, conversation: &Conversation, user_id: u64) -> Option<Access> {
    let owned = access_through(db, conversation.team_id, user_id);
    let shared = db
        .db_read_only()
        .conversation_share()
        .conversation_id()
        .filter(conversation.conversation_id)
        .filter_map(|share| access_through(db, share.team_id, user_id).map(|access| access.min(share.access)));
    shared.chain(owned).max()
}

/// The Game a Conversation is part of: that of the Team owning it.
pub fn game_of(db: &impl CtxDbRead, conversation: &Conversation) -> Option<u64> {
    db.find_team(conversation.team_id).map(|team| team.game_id)
}

fn access_through(db: &impl CtxDbRead, team_id: u64, user_id: u64) -> Option<Access> {
    let team = db.find_team(team_id)?;
    db.find_team_member(team.team_id, user_id).map(|member| member.role.access())
}

/// Without asking who wants to know. Only for deciding what they may see or do.
pub fn find_conversation(db: &impl CtxDbRead, conversation_id: u64) -> Option<Conversation> {
    db.db_read_only()
        .conversation()
        .conversation_id()
        .find(conversation_id)
        .filter(|conversation| conversation.deleted.is_none())
}
