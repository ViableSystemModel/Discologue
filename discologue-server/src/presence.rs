use spacetimedb::{ConnectionId, ReducerContext, SpacetimeType, Table, ViewContext, reducer, table, view};

use crate::access::Access;
use crate::conversation::{NO_ACCESS, access_to, find_conversation, game_of, read_conversation, write_conversation, write_passage};
use crate::state_variable::{StateVariableOwner, write_state_variable};
use crate::team::TeamReadable;
use crate::user::{UserFindBy, UserReadable};
use crate::voice::write_voice;

const MAX_FIELD_CHARS: usize = 40;

/// Something with fields that people edit.
#[derive(SpacetimeType, Clone, Debug, PartialEq)]
pub enum PresenceSubject {
    Passage(u64),
    Voice(u64),
    StateVariable(u64),
    /// How it begins. What's in it has subjects of its own.
    Conversation(u64),
}

/// The field someone is in, and what they have selected there if it's text.
#[derive(SpacetimeType, Clone, Debug, PartialEq)]
pub struct Place {
    pub subject: PresenceSubject,
    pub field: String,
    pub anchor: u32,
    pub head: u32,
}

/// Where someone is editing right now. One per open editor.
#[derive(Clone)]
#[table(
    accessor = presence,
    index(accessor = by_game_id_and_game_wide, btree(columns = [game_id, game_wide])),
)]
pub struct Presence {
    #[primary_key]
    pub connection_id: ConnectionId,

    /// The Conversation they have open.
    #[index(btree)]
    pub conversation_id: u64,

    pub game_id: u64,

    /// Whether the whole Game shares what they're editing, and not just the Conversation.
    pub game_wide: bool,

    pub user_id: u64,

    pub place: Place,
}

/// Leaves out which Conversation they have open, as the caller may have no Access to it.
#[derive(SpacetimeType, Debug)]
pub struct ConversationPresence {
    pub connection_id: ConnectionId,
    pub label: String,
    pub image_url: Option<String>,
    pub place: Place,
}

/// Shows others where the caller is, which takes Write to what they're in. No place hides them.
#[reducer]
pub fn publish_presence(ctx: &ReducerContext, conversation_id: u64, place: Option<Place>) -> Result<(), String> {
    let connection_id = ctx.connection_id().ok_or("Only an open editor can show where you are")?;
    let Some(place) = place else {
        forget_presence(ctx);
        return Ok(());
    };
    if place.field.is_empty() || place.field.len() > MAX_FIELD_CHARS {
        return Err("There's no such field".to_string());
    }

    // Someone who only has Read here may still have Write to what the whole Game shares.
    let user = ctx.require_authed_user(ctx.sender())?;
    let conversation = find_conversation(ctx, conversation_id)
        .filter(|conversation| access_to(ctx, conversation, user.user_id).is_some())
        .ok_or(NO_ACCESS)?;
    let game_id = game_of(ctx, &conversation).ok_or(NO_ACCESS)?;
    let (game_wide, belongs_here) = match place.subject {
        PresenceSubject::Passage(passage_id) => {
            (false, write_passage(ctx, passage_id)?.item.conversation_id == conversation_id)
        }
        PresenceSubject::Conversation(id) => {
            (false, write_conversation(ctx, id)?.item.conversation_id == conversation_id)
        }
        PresenceSubject::Voice(voice_id) => (true, write_voice(ctx, voice_id)?.0.game_id == game_id),
        PresenceSubject::StateVariable(state_variable_id) => {
            let (variable, _) = write_state_variable(ctx, state_variable_id)?;
            match variable.belongs_to {
                StateVariableOwner::Conversation(owner) => (false, owner == conversation_id),
                StateVariableOwner::Game | StateVariableOwner::Voice(_) => (true, variable.game_id == game_id),
            }
        }
    };
    if !belongs_here {
        return Err(NO_ACCESS.to_string());
    }

    let presence = Presence { connection_id, conversation_id, game_id, game_wide, user_id: user.user_id, place };
    let everyone = ctx.db.presence();
    if everyone.connection_id().find(connection_id).is_some() {
        everyone.connection_id().update(presence);
    } else {
        everyone.insert(presence);
    }
    Ok(())
}

/// Hides the caller, also for when their editor goes away.
pub fn forget_presence(ctx: &ReducerContext) {
    if let Some(connection_id) = ctx.connection_id() {
        ctx.db.presence().connection_id().delete(connection_id);
    }
}

/// Who is editing something this Conversation uses: its own content, or what the whole Game shares.
/// Only those who still have Write to it. Someone who loses that while connected keeps a row until
/// they disconnect, but it's no longer shown.
#[view(accessor = conversation_presence, public)]
pub fn conversation_presence(ctx: &ViewContext, conversation_id: u64) -> Vec<ConversationPresence> {
    let Some(reading) = read_conversation(ctx, conversation_id) else { return vec![] };
    let Some(game_id) = game_of(ctx, &reading.item) else { return vec![] };
    let here = ctx
        .db
        .presence()
        .conversation_id()
        .filter(conversation_id)
        .filter(|presence| !presence.game_wide)
        .filter(|presence| access_to(ctx, &reading.item, presence.user_id) == Some(Access::Write));
    let game_wide = ctx
        .db
        .presence()
        .by_game_id_and_game_wide()
        .filter((game_id, true))
        .filter(|presence| ctx.access_to_game(game_id, presence.user_id) == Some(Access::Write));
    here.chain(game_wide)
        .filter_map(|presence| {
            ctx.find_user(UserFindBy::UserId(presence.user_id)).map(|person| ConversationPresence {
                connection_id: presence.connection_id,
                label: person.label(),
                image_url: person.image_url,
                place: presence.place,
            })
        })
        .collect()
}
