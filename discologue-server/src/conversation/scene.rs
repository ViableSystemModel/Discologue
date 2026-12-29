use std::collections::BTreeSet;

use spacetimedb::{ReducerContext, SpacetimeType, Table, ViewContext, reducer, table, view};

use super::access::{Reading, may_share, read_conversation};
use super::passage::{Passage, passage};
use super::sharing::{SharedTeam, conversation_share__view};
use crate::access::Access;
use crate::helpers::required_name;
use crate::team::TeamReadable;
use crate::user::UserReadable;
use crate::user_edit_event::UserEditEvent;

#[derive(Clone)]
#[table(accessor = conversation)]
pub struct Conversation {
    #[primary_key]
    #[auto_inc]
    pub conversation_id: u64,

    /// The one Team that owns it. Its Game is that Team's Game.
    #[index(btree)]
    pub team_id: u64,

    pub name: String,

    #[unique]
    pub entry_point: Option<u64>,

    pub created: UserEditEvent,

    pub updated: Option<UserEditEvent>,

    pub deleted: Option<UserEditEvent>,
}

/// A Conversation as the caller may see it.
#[derive(SpacetimeType, Debug)]
pub struct MyConversation {
    pub conversation_id: u64,
    pub game_id: u64,
    pub team_id: u64,
    pub name: String,
    pub entry_point: Option<u64>,
    pub access: Access,
    /// What the caller may do with what the whole Game shares, like its Voices.
    pub game_access: Access,
    pub can_share: bool,
    pub shared_with: Vec<SharedTeam>,
}

/// Creates a Conversation, owned by a Team the caller has Write on, with its first Passage.
#[reducer]
pub fn create_conversation(ctx: &ReducerContext, team_id: u64, name: String) -> Result<(), String> {
    let name = required_name("Conversation", &name)?;
    let created = UserEditEvent::now(ctx)?;
    let team = ctx
        .find_team(team_id)
        .filter(|team| {
            ctx.find_team_member(team.team_id, created.by)
                .is_some_and(|member| member.role.access() == Access::Write)
        })
        .ok_or("This Team doesn't exist or you can't add Conversations to it.")?;

    let conversation = ctx.db.conversation().insert(Conversation {
        conversation_id: 0,
        team_id: team.team_id,
        name,
        entry_point: None,
        created: created.clone(),
        updated: None,
        deleted: None,
    });
    let opening = ctx.db.passage().insert(Passage {
        passage_id: 0,
        conversation_id: conversation.conversation_id,
        title: "Opening".to_string(),
        voice_id: None,
        skill_check: None,
        position_x: 120.0,
        position_y: 220.0,
        created,
        updated: None,
        deleted: None,
    });
    ctx.db.conversation().conversation_id().update(Conversation {
        entry_point: Some(opening.passage_id),
        ..conversation
    });
    Ok(())
}

/// One Conversation, or nothing when it's missing or the caller has no Access to it.
#[view(accessor = open_conversation, public)]
pub fn open_conversation(ctx: &ViewContext, conversation_id: u64) -> Option<MyConversation> {
    let Reading { item: conversation, access, user_id } = read_conversation(ctx, conversation_id)?;
    let team = ctx.find_team(conversation.team_id)?;
    let shared_with = ctx
        .db
        .conversation_share()
        .conversation_id()
        .filter(conversation_id)
        .map(|share| SharedTeam { team_id: share.team_id, access: share.access })
        .collect();
    Some(MyConversation {
        game_access: ctx.access_to_game(team.game_id, user_id)?,
        can_share: may_share(ctx, &conversation, user_id),
        conversation_id,
        game_id: team.game_id,
        team_id: team.team_id,
        name: conversation.name,
        entry_point: conversation.entry_point,
        access,
        shared_with,
    })
}

/// Every Conversation the caller has Access to.
#[view(accessor = list_my_conversations, public)]
pub fn list_my_conversations(ctx: &ViewContext) -> Vec<MyConversation> {
    let Ok(user) = ctx.require_authed_user(ctx.sender()) else { return vec![] };
    ctx.memberships(user.user_id)
        .into_iter()
        .flat_map(|(team, _)| {
            let owned = ctx.db.conversation().team_id().filter(team.team_id).map(|owned| owned.conversation_id);
            let shared = ctx.db.conversation_share().team_id().filter(team.team_id).map(|share| share.conversation_id);
            owned.chain(shared).collect::<Vec<_>>()
        })
        .collect::<BTreeSet<_>>()
        .into_iter()
        .filter_map(|conversation_id| open_conversation(ctx, conversation_id))
        .collect()
}
