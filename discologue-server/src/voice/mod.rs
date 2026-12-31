use spacetimedb::{
    CtxDbRead, FileId, FileUrl, ReducerContext, SpacetimeType, Table, Timestamp, ViewContext, reducer, table, view,
};

use crate::access::Access;
use crate::conversation::{game_of, read_conversation};
use crate::game::GameReadable;
use crate::helpers::{optional_text, required_name};
use crate::identifier::{checked_identifier, identifier_from};
use crate::release::is_portrait_released;
use crate::team::TeamReadable;
use crate::user::UserReadable;
use crate::user_edit_event::UserEditEvent;

mod portrait;

const NOT_FOUND: &str = "This Voice doesn't exist or you can't change it.";

/// Belongs to a Game, so all of its Teams write with the same ones.
#[derive(Clone)]
#[table(accessor = voice)]
pub struct Voice {
    #[primary_key]
    #[auto_inc]
    pub voice_id: u64,

    #[index(btree)]
    pub game_id: u64,

    /// Needn't be unique. A Game can have several called "Guard".
    pub name: String,

    /// What game code calls it. Unique within the Game, but for deleted ones.
    pub identifier: String,

    pub title: Option<String>,

    pub color: String,

    pub portrait: Option<FileId>,

    pub created: UserEditEvent,

    pub updated: Option<UserEditEvent>,

    pub deleted: Option<UserEditEvent>,
}

/// A Voice as the editor sees it.
#[derive(SpacetimeType, Debug)]
pub struct ConversationVoice {
    pub voice_id: u64,
    pub name: String,
    pub identifier: String,
    pub title: Option<String>,
    pub color: String,
    /// Where to download it, as a path on this server. Whoever has it can download the picture.
    pub portrait_path: Option<String>,
    pub deleted: bool,
}

#[derive(SpacetimeType, Clone, Debug)]
pub enum PortraitChange {
    Keep,
    Remove,
    Replace(Vec<u8>),
}

/// Only what someone changed, so that two people changing different things don't undo each other.
#[derive(SpacetimeType, Clone, Debug)]
pub struct VoiceChange {
    pub name: Option<String>,
    pub identifier: Option<String>,
    pub title: Option<String>,
    pub color: Option<String>,
    pub portrait: PortraitChange,
}

#[reducer]
pub fn create_voice(
    ctx: &ReducerContext,
    game_id: u64,
    name: String,
    // Made from the name when it's empty.
    identifier: Option<String>,
    title: Option<String>,
    color: String,
    portrait: Option<Vec<u8>>,
) -> Result<(), String> {
    let created = UserEditEvent::now(ctx)?;
    if ctx.access_to_game(game_id, created.by) != Some(Access::Write) {
        return Err("This Game doesn't exist or you can't add Voices to it.".to_string());
    }
    let name = required_name("Voice", &name)?;
    let identifier = match optional_text(identifier.as_deref()) {
        Some(typed) => checked_identifier(&typed)?,
        None => identifier_from(&name, "voice", |each| holder_of(ctx, game_id, each).is_some()),
    };
    require_free_identifier(ctx, game_id, 0, &identifier)?;
    ctx.db.voice().insert(Voice {
        voice_id: 0,
        game_id,
        name,
        identifier,
        title: optional_text(title.as_deref()),
        color: valid_color(color)?,
        portrait: portrait.map(|picture| portrait::store(ctx, picture)).transpose()?,
        created,
        updated: None,
        deleted: None,
    });
    Ok(())
}

#[reducer]
pub fn update_voice(ctx: &ReducerContext, voice_id: u64, change: VoiceChange) -> Result<(), String> {
    let (voice, edit) = write_voice(ctx, voice_id)?;
    let identifier = change.identifier.map_or(Ok(voice.identifier), |typed| checked_identifier(&typed))?;
    if voice.deleted.is_none() {
        require_free_identifier(ctx, voice.game_id, voice_id, &identifier)?;
    }
    let portrait = match change.portrait {
        PortraitChange::Keep => voice.portrait,
        PortraitChange::Remove => None,
        PortraitChange::Replace(picture) => Some(portrait::store(ctx, picture)?),
    };
    let replaced = voice.portrait.filter(|_| voice.portrait != portrait);
    if let Some(old) = replaced.filter(|old| !is_portrait_released(ctx, voice_id, *old)) {
        ctx.files().delete(old).map_err(|error| error.to_string())?;
    }
    ctx.db.voice().voice_id().update(Voice {
        name: change.name.map_or(Ok(voice.name), |name| required_name("Voice", &name))?,
        identifier,
        title: change.title.map_or(voice.title, |title| optional_text(Some(&title))),
        color: change.color.map_or(Ok(voice.color), valid_color)?,
        portrait,
        updated: Some(edit),
        ..voice
    });
    Ok(())
}

/// Passages keep pointing at it, and the State Variables that belong to it go away with it, until
/// it's restored.
#[reducer]
pub fn delete_voice(ctx: &ReducerContext, voice_id: u64) -> Result<(), String> {
    let (voice, edit) = write_voice(ctx, voice_id)?;
    if voice.deleted.is_none() {
        ctx.db.voice().voice_id().update(Voice { deleted: Some(edit), ..voice });
    }
    Ok(())
}

#[reducer]
pub fn restore_voice(ctx: &ReducerContext, voice_id: u64) -> Result<(), String> {
    let (voice, edit) = write_voice(ctx, voice_id)?;
    if voice.deleted.is_some() {
        require_free_identifier(ctx, voice.game_id, voice_id, &voice.identifier)?;
        ctx.db.voice().voice_id().update(Voice { deleted: None, updated: Some(edit), ..voice });
    }
    Ok(())
}

/// All of the Voices of a Conversation's Game. Includes deleted ones, since Passages may still use
/// them and they can be restored.
#[view(accessor = conversation_voices, public)]
pub fn conversation_voices(ctx: &ViewContext, conversation_id: u64) -> Vec<ConversationVoice> {
    let Some(game_id) = read_conversation(ctx, conversation_id).and_then(|reading| game_of(ctx, &reading.item)) else {
        return vec![];
    };
    ctx.db.voice().game_id().filter(game_id).map(|voice| seen(ctx, voice)).collect()
}

/// A Voice as people on its Game see it, whichever Conversations they have Access to.
#[derive(SpacetimeType, Debug)]
pub struct GameVoice {
    pub voice: ConversationVoice,
    /// The last time that anything about it did.
    pub changed_at: Timestamp,
}

/// All of a Game's Voices, for everyone on it. Includes deleted ones, since releases may still use
/// them.
#[view(accessor = game_voices, public)]
pub fn game_voices(ctx: &ViewContext, game_id: u64) -> Vec<GameVoice> {
    let Ok(user) = ctx.require_authed_user(ctx.sender()) else { return vec![] };
    if !ctx.is_on_game(game_id, user.user_id) {
        return vec![];
    }
    ctx.db
        .voice()
        .game_id()
        .filter(game_id)
        .map(|voice| GameVoice {
            changed_at: voice.deleted.as_ref().or(voice.updated.as_ref()).unwrap_or(&voice.created).at,
            voice: seen(ctx, voice),
        })
        .collect()
}

fn seen(ctx: &ViewContext, voice: Voice) -> ConversationVoice {
    ConversationVoice {
        voice_id: voice.voice_id,
        name: voice.name,
        identifier: voice.identifier,
        title: voice.title,
        color: voice.color,
        portrait_path: seen_as(ctx, voice.portrait),
        deleted: voice.deleted.is_some(),
    }
}

/// Where to download a portrait.
pub fn seen_as(ctx: &ViewContext, portrait: Option<FileId>) -> Option<String> {
    portrait.and_then(|file| ctx.files().reference(file)).map(|file| file.url())
}

/// Without asking who wants to know. Includes deleted ones.
pub fn voices_of_game(db: &impl CtxDbRead, game_id: u64) -> Vec<Voice> {
    db.db_read_only().voice().game_id().filter(game_id).collect()
}

/// A Voice the caller may change, deleted or not. Says the same whether it's missing or off limits.
pub fn write_voice(ctx: &ReducerContext, voice_id: u64) -> Result<(Voice, UserEditEvent), String> {
    let edit = UserEditEvent::now(ctx)?;
    find_voice(ctx, voice_id)
        .filter(|voice| ctx.access_to_game(voice.game_id, edit.by) == Some(Access::Write))
        .map(|voice| (voice, edit))
        .ok_or_else(|| NOT_FOUND.to_string())
}

/// Without asking who wants to know.
pub fn find_voice(db: &impl CtxDbRead, voice_id: u64) -> Option<Voice> {
    db.db_read_only().voice().voice_id().find(voice_id)
}

/// The Voice that uses an identifier. A deleted one gives up its own.
fn holder_of(ctx: &ReducerContext, game_id: u64, identifier: &str) -> Option<Voice> {
    ctx.db
        .voice()
        .game_id()
        .filter(game_id)
        .find(|voice| voice.deleted.is_none() && voice.identifier.eq_ignore_ascii_case(identifier))
}

fn require_free_identifier(ctx: &ReducerContext, game_id: u64, voice_id: u64, identifier: &str) -> Result<(), String> {
    match holder_of(ctx, game_id, identifier).filter(|holder| holder.voice_id != voice_id) {
        Some(holder) => Err(format!("The Voice \"{}\" already uses the identifier \"{}\".", holder.name, holder.identifier)),
        None => Ok(()),
    }
}

fn valid_color(color: String) -> Result<String, String> {
    let digits = color.strip_prefix('#').unwrap_or_default();
    if digits.len() == 6 && digits.chars().all(|digit| digit.is_ascii_hexdigit()) {
        Ok(color.to_ascii_lowercase())
    } else {
        Err("A color has to look like #5cb0d6".to_string())
    }
}
