use std::collections::HashSet;

use spacetimedb::{CtxDbRead, ReducerContext, SpacetimeType, Table, ViewContext, reducer, table, view};

use crate::access::Access;
use crate::conversation::{game_of, read_conversation, write_conversation};
use crate::game::GameReadable;
use crate::helpers::optional_text;
use crate::identifier::fits_in_code;
use crate::team::TeamReadable;
use crate::user::UserReadable;
use crate::user_edit_event::UserEditEvent;
use crate::voice::write_voice;

const NOT_FOUND: &str = "This State Variable doesn't exist or you can't change it.";

/// What a State Variable belongs to, which is also how far its name has to be unique.
#[derive(SpacetimeType, Clone, Debug, PartialEq)]
pub enum StateVariableOwner {
    Game,
    Voice(u64),
    Conversation(u64),
}

#[derive(SpacetimeType, Clone, Copy, Debug, PartialEq)]
pub enum StateVariableType {
    Boolean,
    Number,
    Text,
    /// Text that has to be one of the State Variable's `enum_values`.
    Enum,
}

#[derive(SpacetimeType, Clone, Debug, PartialEq)]
pub enum StateValue {
    Boolean(bool),
    Number(f64),
    Text(String),
}

/// Conditions and State Mutations refer to it by id, so that it can be renamed. What it belongs to
/// and its type never change, since what uses it relies on them.
#[derive(Clone)]
#[table(accessor = state_variable)]
pub struct StateVariable {
    #[primary_key]
    #[auto_inc]
    pub state_variable_id: u64,

    /// The Game that `belongs_to` is part of.
    #[index(btree)]
    pub game_id: u64,

    pub belongs_to: StateVariableOwner,

    pub name: String,

    pub value_type: StateVariableType,

    /// Empty for every type but Enum.
    pub enum_values: Vec<String>,

    pub default_value: StateValue,

    /// Returns to its default each time its Conversation starts. Only for one that belongs to a
    /// Conversation.
    pub auto_reset: bool,

    pub description: Option<String>,

    pub created: UserEditEvent,

    pub updated: Option<UserEditEvent>,

    pub deleted: Option<UserEditEvent>,
}

/// Only what someone changed, so that two people changing different things don't undo each other.
#[derive(SpacetimeType, Clone, Debug)]
pub struct StateVariableChange {
    pub name: Option<String>,
    pub enum_values: Option<Vec<String>>,
    pub default_value: Option<StateValue>,
    pub auto_reset: Option<bool>,
    pub description: Option<String>,
}

#[reducer]
pub fn create_state_variable(
    ctx: &ReducerContext,
    game_id: u64,
    belongs_to: StateVariableOwner,
    name: String,
    value_type: StateVariableType,
    enum_values: Vec<String>,
    default_value: StateValue,
    auto_reset: bool,
    description: Option<String>,
) -> Result<(), String> {
    let created = require_write(ctx, game_id, &belongs_to)?;
    if let StateVariableOwner::Voice(voice_id) = belongs_to {
        if write_voice(ctx, voice_id)?.0.deleted.is_some() {
            return Err("Restore the Voice before giving it State Variables.".to_string());
        }
    }
    let variable = checked(StateVariable {
        state_variable_id: 0,
        game_id,
        belongs_to,
        name,
        value_type,
        enum_values,
        default_value,
        auto_reset,
        description,
        created,
        updated: None,
        deleted: None,
    })?;
    require_free_name(ctx, &variable)?;
    ctx.db.state_variable().insert(variable);
    Ok(())
}

#[reducer]
pub fn update_state_variable(
    ctx: &ReducerContext,
    state_variable_id: u64,
    change: StateVariableChange,
) -> Result<(), String> {
    let (variable, edit) = write_state_variable(ctx, state_variable_id)?;
    let variable = checked(StateVariable {
        name: change.name.unwrap_or(variable.name),
        enum_values: change.enum_values.unwrap_or(variable.enum_values),
        default_value: change.default_value.unwrap_or(variable.default_value),
        auto_reset: change.auto_reset.unwrap_or(variable.auto_reset),
        description: change.description.or(variable.description),
        updated: Some(edit),
        ..variable
    })?;
    if variable.deleted.is_none() {
        require_free_name(ctx, &variable)?;
    }
    ctx.db.state_variable().state_variable_id().update(variable);
    Ok(())
}

/// Conditions and State Mutations keep pointing at it, so that it can be restored.
#[reducer]
pub fn delete_state_variable(ctx: &ReducerContext, state_variable_id: u64) -> Result<(), String> {
    let (variable, edit) = write_state_variable(ctx, state_variable_id)?;
    if variable.deleted.is_none() {
        ctx.db.state_variable().state_variable_id().update(StateVariable { deleted: Some(edit), ..variable });
    }
    Ok(())
}

#[reducer]
pub fn restore_state_variable(ctx: &ReducerContext, state_variable_id: u64) -> Result<(), String> {
    let (variable, edit) = write_state_variable(ctx, state_variable_id)?;
    if variable.deleted.is_some() {
        require_free_name(ctx, &variable)?;
        ctx.db.state_variable().state_variable_id().update(StateVariable {
            deleted: None,
            updated: Some(edit),
            ..variable
        });
    }
    Ok(())
}

/// The State Variables a Conversation can use: its own, and those of its Game and the Game's
/// Voices. Includes deleted ones, since Conditions may still use them and they can be restored.
#[view(accessor = conversation_state_variables, public)]
pub fn conversation_state_variables(ctx: &ViewContext, conversation_id: u64) -> Vec<StateVariable> {
    let Some(game_id) = read_conversation(ctx, conversation_id).and_then(|reading| game_of(ctx, &reading.item)) else {
        return vec![];
    };
    ctx.db
        .state_variable()
        .game_id()
        .filter(game_id)
        .filter(|variable| match variable.belongs_to {
            StateVariableOwner::Conversation(owner) => owner == conversation_id,
            StateVariableOwner::Game | StateVariableOwner::Voice(_) => true,
        })
        .collect()
}

/// The State Variables that a whole Game shares, for everyone on it: its own, and those of its
/// Voices. Includes deleted ones, since releases may still use them.
#[view(accessor = game_state_variables, public)]
pub fn game_state_variables(ctx: &ViewContext, game_id: u64) -> Vec<StateVariable> {
    let Ok(user) = ctx.require_authed_user(ctx.sender()) else { return vec![] };
    if !ctx.is_on_game(game_id, user.user_id) {
        return vec![];
    }
    shared_state_variables(ctx, game_id)
}

/// Those of the Game and its Voices, without asking who wants to know. Includes deleted ones.
pub fn shared_state_variables(db: &impl CtxDbRead, game_id: u64) -> Vec<StateVariable> {
    db.db_read_only()
        .state_variable()
        .game_id()
        .filter(game_id)
        .filter(|variable| !matches!(variable.belongs_to, StateVariableOwner::Conversation(_)))
        .collect()
}

/// Without asking who wants to know. Includes deleted ones.
pub fn state_variables_of_conversation(db: &impl CtxDbRead, game_id: u64, conversation_id: u64) -> Vec<StateVariable> {
    db.db_read_only()
        .state_variable()
        .game_id()
        .filter(game_id)
        .filter(|variable| variable.belongs_to == StateVariableOwner::Conversation(conversation_id))
        .collect()
}

/// A State Variable the caller may change, deleted or not. Says the same whether it's missing or
/// off limits.
pub fn write_state_variable(
    ctx: &ReducerContext,
    state_variable_id: u64,
) -> Result<(StateVariable, UserEditEvent), String> {
    let variable = find_state_variable(ctx, state_variable_id).ok_or(NOT_FOUND)?;
    let edit = require_write(ctx, variable.game_id, &variable.belongs_to).map_err(|_| NOT_FOUND)?;
    Ok((variable, edit))
}

/// Without asking who wants to know.
pub fn find_state_variable(db: &impl CtxDbRead, state_variable_id: u64) -> Option<StateVariable> {
    db.db_read_only().state_variable().state_variable_id().find(state_variable_id)
}

/// Whether the caller may change what belongs to this owner, and that the owner is in that Game.
fn require_write(ctx: &ReducerContext, game_id: u64, owner: &StateVariableOwner) -> Result<UserEditEvent, String> {
    let (owners_game, edit) = match owner {
        StateVariableOwner::Game => (Some(game_id), UserEditEvent::now(ctx)?),
        StateVariableOwner::Voice(voice_id) => {
            let (voice, edit) = write_voice(ctx, *voice_id)?;
            (Some(voice.game_id), edit)
        }
        StateVariableOwner::Conversation(conversation_id) => {
            let writing = write_conversation(ctx, *conversation_id)?;
            (game_of(ctx, &writing.item), writing.edit)
        }
    };
    if owners_game == Some(game_id) && ctx.access_to_game(game_id, edit.by) == Some(Access::Write) {
        Ok(edit)
    } else {
        Err("This Game doesn't exist or you can't add State Variables to it.".to_string())
    }
}

/// Tidies what was typed, and refuses what makes no sense.
fn checked(variable: StateVariable) -> Result<StateVariable, String> {
    let name = variable.name.trim().to_string();
    if !fits_in_code(&name) {
        return Err(
            "A State Variable's name can use letters, digits and underscores, and can't start with a digit.".to_string()
        );
    }

    let enum_values: Vec<_> = variable.enum_values.iter().filter_map(|value| optional_text(Some(value))).collect();
    if variable.value_type == StateVariableType::Enum {
        // Text is compared without regard to case, so two that differ only in that are the same.
        let distinct: HashSet<_> = enum_values.iter().map(|value| value.to_lowercase()).collect();
        if enum_values.is_empty() {
            return Err("An enum needs at least one value.".to_string());
        }
        if distinct.len() < enum_values.len() {
            return Err("Each of an enum's values has to be different.".to_string());
        }
    } else if !enum_values.is_empty() {
        return Err("Only an enum has a list of values.".to_string());
    }

    let fits = match (&variable.value_type, &variable.default_value) {
        (StateVariableType::Boolean, StateValue::Boolean(_)) | (StateVariableType::Text, StateValue::Text(_)) => true,
        (StateVariableType::Number, StateValue::Number(number)) => number.is_finite(),
        (StateVariableType::Enum, StateValue::Text(value)) => enum_values.contains(value),
        _ => false,
    };
    if !fits {
        return Err("The default value has to be one this State Variable can have.".to_string());
    }
    if variable.auto_reset && !matches!(variable.belongs_to, StateVariableOwner::Conversation(_)) {
        return Err("Only a conversation-scoped State Variable can Auto-reset.".to_string());
    }
    Ok(StateVariable {
        name,
        enum_values,
        description: optional_text(variable.description.as_deref()),
        ..variable
    })
}

/// A deleted State Variable gives up its name.
fn require_free_name(ctx: &ReducerContext, variable: &StateVariable) -> Result<(), String> {
    let taken = ctx.db.state_variable().game_id().filter(variable.game_id).any(|other| {
        other.state_variable_id != variable.state_variable_id
            && other.deleted.is_none()
            && other.belongs_to == variable.belongs_to
            && other.name.eq_ignore_ascii_case(&variable.name)
    });
    if taken {
        return Err(format!("There's already a State Variable called \"{}\" here. Rename one of them.", variable.name));
    }
    Ok(())
}
