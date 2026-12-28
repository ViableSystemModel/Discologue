use spacetimedb::{ReducerContext, SpacetimeType, Table, reducer, table};

use super::access;
use crate::access::Access;
use crate::team::TeamReadable;
use crate::user_edit_event::UserEditEvent;

/// A Conversation that its owning Team has opened to another Team in the same Game.
#[derive(Clone)]
#[table(
    accessor = conversation_share,
    index(
        accessor = by_conversation_id_and_team_id,
        btree(columns = [conversation_id, team_id])
    ),
)]
pub struct ConversationShare {
    #[primary_key]
    #[auto_inc]
    pub conversation_share_id: u64,

    #[index(btree)]
    pub conversation_id: u64,

    #[index(btree)]
    pub team_id: u64,

    pub access: Access,

    pub created: UserEditEvent,

    pub updated: Option<UserEditEvent>,
}

#[derive(SpacetimeType, Clone, Debug, PartialEq)]
pub struct SharedTeam {
    pub team_id: u64,
    pub access: Access,
}

/// Shares a Conversation with another Team, or changes the level it's already Shared at.
#[reducer]
pub fn share_conversation(
    ctx: &ReducerContext,
    conversation_id: u64,
    team_id: u64,
    access: Access,
) -> Result<(), String> {
    let sharing = access::share_conversation(ctx, conversation_id)?;
    if team_id == sharing.owner.team_id {
        return Err("This Team already owns the Conversation".to_string());
    }
    ctx.find_team(team_id)
        .filter(|team| team.game_id == sharing.owner.game_id)
        .ok_or("Conversations can only be shared with Teams in the same Game")?;

    let shares = ctx.db.conversation_share();
    match shares.by_conversation_id_and_team_id().filter((conversation_id, team_id)).next() {
        Some(share) => {
            shares.conversation_share_id().update(ConversationShare {
                access,
                updated: Some(sharing.edit),
                ..share
            });
        }
        None => {
            shares.insert(ConversationShare {
                conversation_share_id: 0,
                conversation_id: sharing.conversation.conversation_id,
                team_id,
                access,
                created: sharing.edit,
                updated: None,
            });
        }
    }
    Ok(())
}

#[reducer]
pub fn unshare_conversation(ctx: &ReducerContext, conversation_id: u64, team_id: u64) -> Result<(), String> {
    access::share_conversation(ctx, conversation_id)?;
    let shares = ctx.db.conversation_share();
    if let Some(share) = shares.by_conversation_id_and_team_id().filter((conversation_id, team_id)).next() {
        shares.conversation_share_id().delete(share.conversation_share_id);
    }
    Ok(())
}
