use std::collections::BTreeSet;

use spacetimedb::{ReducerContext, SpacetimeType, Table, ViewContext, reducer, table, view};

use super::access::{NO_ACCESS, Reading, Writing, access_to, game_of, may_share, read_conversation, write_conversation};
use super::copy::{ConversationContent, read_content};
use super::node::{Node, NodeContent, PassageNode, conversation_nodes, conversation_response_options, node};
use super::sharing::{SharedTeam, conversation_share__view};
use crate::access::Access;
use crate::helpers::required_name;
use crate::identifier::{checked_identifier, identifier_from};
use crate::team::TeamReadable;
use crate::user::{UserFindBy, UserReadable};
use crate::user_edit_event::UserEditEvent;

#[derive(SpacetimeType, Clone, Debug, PartialEq)]
pub struct Position {
    pub x: f64,
    pub y: f64,
}

#[derive(Clone)]
#[table(accessor = conversation)]
pub struct Conversation {
    #[primary_key]
    #[auto_inc]
    pub conversation_id: u64,

    /// The one Team that owns it. Its Game is that Team's Game.
    #[index(btree)]
    pub team_id: u64,

    /// Needn't be unique.
    pub name: String,

    /// What game code calls it. Unique within the Game, across its Teams.
    pub identifier: String,

    /// The Node it starts with. Empty when it ends at once, as it also does while that Node is deleted.
    pub start: Option<u64>,

    /// Where its start is on the canvas.
    pub start_position: Position,

    pub created: UserEditEvent,

    pub updated: Option<UserEditEvent>,

    pub deleted: Option<UserEditEvent>,

    /// Who last chose another identifier. Empty while it's the first one.
    pub identified: Option<UserEditEvent>,
}

/// A Conversation as the caller may see it.
#[derive(SpacetimeType, Debug)]
pub struct MyConversation {
    pub conversation_id: u64,
    pub game_id: u64,
    pub team_id: u64,
    pub name: String,
    pub identifier: String,
    pub start: Option<u64>,
    pub start_position: Position,
    /// The caller.
    pub user_id: u64,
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

    // Within 63 bits, as in the editor, so that Godot can hold it too.
    let first = ctx.random::<u64>() >> 1;
    let conversation = ctx.db.conversation().insert(Conversation {
        conversation_id: 0,
        team_id: team.team_id,
        identifier: identifier_from(&name, "conversation", |each| holder_of(ctx, team.game_id, each).is_some()),
        name,
        start: Some(first),
        start_position: Position { x: 120.0, y: 220.0 },
        created: created.clone(),
        updated: None,
        deleted: None,
        identified: None,
    });
    ctx.db.node().insert(Node {
        node_id: first,
        conversation_id: conversation.conversation_id,
        name: String::new(),
        position: Position { x: 380.0, y: 220.0 },
        within: None,
        content: NodeContent::Passage(PassageNode { voice_id: None, next: None }),
        created,
        updated: None,
        deleted: None,
        secret: false,
    });
    Ok(())
}

/// Not one of the edits that can be undone, as it may no longer be free by then.
#[reducer]
pub fn set_conversation_identifier(ctx: &ReducerContext, conversation_id: u64, identifier: String) -> Result<(), String> {
    let Writing { item: conversation, edit } = write_conversation(ctx, conversation_id)?;
    let identifier = checked_identifier(&identifier)?;
    let game_id = game_of(ctx, &conversation).ok_or(NO_ACCESS)?;
    if let Some(holder) = holder_of(ctx, game_id, &identifier).filter(|holder| holder.conversation_id != conversation_id) {
        // Its name is only for those who can open it.
        return Err(match access_to(ctx, &holder, edit.by) {
            Some(_) => format!("The Conversation \"{}\" already uses the identifier \"{}\".", holder.name, holder.identifier),
            None => "This identifier is being used by another Team.".to_string(),
        });
    }
    if identifier == conversation.identifier {
        return Ok(());
    }
    ctx.db.conversation().conversation_id().update(Conversation {
        identifier,
        updated: Some(edit.clone()),
        identified: Some(edit),
        ..conversation
    });
    Ok(())
}

/// The Conversation that uses an identifier, whichever of the Game's Teams owns it.
fn holder_of(ctx: &ReducerContext, game_id: u64, identifier: &str) -> Option<Conversation> {
    ctx.teams_of(game_id)
        .into_iter()
        .flat_map(|team| ctx.db.conversation().team_id().filter(team.team_id))
        .find(|each| each.deleted.is_none() && each.identifier.eq_ignore_ascii_case(identifier))
}

/// Someone who made or changed something in a Conversation.
#[derive(SpacetimeType, Debug, PartialEq)]
pub struct ConversationEditor {
    pub user_id: u64,
    pub label: String,
}

/// Who is behind the edits to a Conversation, so that the editor can say whose they are.
#[view(accessor = conversation_editors, public)]
pub fn conversation_editors(ctx: &ViewContext, conversation_id: u64) -> Vec<ConversationEditor> {
    let nodes = conversation_nodes(ctx, conversation_id);
    let options = conversation_response_options(ctx, conversation_id);
    let of_nodes = nodes.into_iter().flat_map(|row| [Some(row.created), row.updated, row.deleted]);
    let of_options = options.into_iter().flat_map(|row| [Some(row.created), row.updated, row.deleted]);
    of_nodes
        .chain(of_options)
        .flatten()
        .map(|edit| edit.by)
        .collect::<BTreeSet<_>>()
        .into_iter()
        .filter_map(|user_id| ctx.find_user(UserFindBy::UserId(user_id)))
        .map(|user| ConversationEditor { user_id: user.user_id, label: user.label() })
        .collect()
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
        identifier: conversation.identifier,
        start: conversation.start,
        start_position: conversation.start_position,
        user_id,
        access,
        shared_with,
    })
}

/// Everything in a Conversation as it is now, as a release would have it, or nothing without Access to
/// it. It's for Pulls, which take only a moment: a view is made again in full whenever something it
/// read changes, so the editor uses those that have a part each.
#[view(accessor = conversation_content, public)]
pub fn conversation_content(ctx: &ViewContext, conversation_id: u64) -> Option<ConversationContent> {
    read_conversation(ctx, conversation_id).map(|reading| read_content(ctx, reading.item))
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
