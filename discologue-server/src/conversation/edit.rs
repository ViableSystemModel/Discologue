use spacetimedb::{ReducerContext, SpacetimeType, Table, reducer};

use super::access::{NO_ACCESS, Writing, game_of, write_conversation};
use super::passage::{Passage, passage};
use super::passage_option::{Condition, ConditionRule, PassageOption, Signal, StateChange, StateMutation, passage_option};
use super::scene::{Conversation, conversation};
use super::text::{PassageTextUpdate, passage_text_update};
use crate::state_variable::{StateValue, StateVariableOwner, find_state_variable};
use crate::user_edit_event::UserEditEvent;
use crate::voice::find_voice;

// No real scene should come near these. They keep a broken or hostile editor from filling the
// database.
const MAX_LABEL_CHARS: usize = 200;
const MAX_OPTIONS: usize = 50;
const MAX_CONDITION_PARTS: usize = 100;
const MAX_EFFECTS: usize = 50;
/// The server can't read what's in an update, so the editor limits the length of the text itself.
const MAX_TEXT_UPDATE_BYTES: usize = 100_000;

/// One change to a Conversation. Each sets something to a value, whatever it was before, so making
/// the same one twice does no harm. The editor relies on that when it can't tell whether an edit
/// arrived before its connection broke.
#[derive(SpacetimeType, Clone, Debug)]
pub enum Edit {
    Rename(String),
    SetEntryPoint(u64),
    Passage(PassageEdit),
    ResponseOption(ResponseOptionEdit),
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct PassageEdit {
    pub passage_id: u64,
    pub change: PassageChange,
}

#[derive(SpacetimeType, Clone, Debug)]
pub enum PassageChange {
    /// An empty one, under an id that the editor made up.
    Create,
    Delete,
    Restore,
    Title(String),
    Voice(Option<u64>),
    SkillCheck(Option<String>),
    Position(Position),
    /// A Yjs update.
    Text(Vec<u8>),
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct Position {
    pub x: f64,
    pub y: f64,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct ResponseOptionEdit {
    pub passage_option_id: u64,
    pub change: ResponseOptionChange,
}

#[derive(SpacetimeType, Clone, Debug)]
pub enum ResponseOptionChange {
    /// An empty one in this Passage, under an id that the editor made up.
    Create(u64),
    Delete,
    Restore,
    /// Where it comes among the Passage's others, lowest first.
    Place(f64),
    Target(Option<u64>),
    ToneTag(Option<String>),
    Condition(Option<Condition>),
    Mutations(Vec<StateMutation>),
    Signals(Vec<Signal>),
    /// A Yjs update.
    Text(Vec<u8>),
    /// Whether players don't see it at all while its Condition isn't met, or see it as locked.
    HideWhenUnmet(bool),
}

/// The only way to change what's in a Conversation. Makes all of the edits, or none if any is
/// refused.
#[reducer]
pub fn edit_conversation(ctx: &ReducerContext, conversation_id: u64, edits: Vec<Edit>) -> Result<(), String> {
    let Writing { item: conversation, edit } = write_conversation(ctx, conversation_id)?;
    let editing = Editing { ctx, conversation_id, game_id: game_of(ctx, &conversation).ok_or(NO_ACCESS)?, now: edit };
    edits.into_iter().try_for_each(|edit| match edit {
        Edit::Rename(name) => editing.rename(name),
        Edit::SetEntryPoint(passage_id) => editing.set_entry_point(passage_id),
        Edit::Passage(PassageEdit { passage_id, change }) => editing.change_passage(passage_id, change),
        Edit::ResponseOption(ResponseOptionEdit { passage_option_id, change }) => {
            editing.change_option(passage_option_id, change)
        }
    })
}

/// Someone with Write changing one Conversation.
struct Editing<'a> {
    ctx: &'a ReducerContext,
    conversation_id: u64,
    game_id: u64,
    now: UserEditEvent,
}

impl Editing<'_> {
    /// Read again for each edit, as an earlier one may have changed it.
    fn conversation(&self) -> Result<Conversation, String> {
        self.ctx.db.conversation().conversation_id().find(self.conversation_id).ok_or_else(|| "Conversation is gone.".into())
    }

    fn update_conversation(&self, conversation: Conversation) {
        self.ctx
            .db
            .conversation()
            .conversation_id()
            .update(Conversation { updated: Some(self.now.clone()), ..conversation });
    }

    /// One of this Conversation's Passages, deleted or not.
    fn passage(&self, passage_id: u64) -> Result<Passage, String> {
        self.ctx
            .db
            .passage()
            .passage_id()
            .find(passage_id)
            .filter(|passage| passage.conversation_id == self.conversation_id)
            .ok_or_else(|| "This Passage isn't in this Conversation.".to_string())
    }

    fn option(&self, passage_option_id: u64) -> Result<PassageOption, String> {
        let option = self
            .ctx
            .db
            .passage_option()
            .passage_option_id()
            .find(passage_option_id)
            .ok_or("This Response Option doesn't exist.")?;
        self.passage(option.passage_id)?;
        Ok(option)
    }

    fn rename(&self, name: String) -> Result<(), String> {
        if name.trim().is_empty() {
            return Err("A Conversation needs a name.".to_string());
        }
        self.update_conversation(Conversation { name: label("name", name)?, ..self.conversation()? });
        Ok(())
    }

    fn set_entry_point(&self, passage_id: u64) -> Result<(), String> {
        if self.passage(passage_id)?.deleted.is_some() {
            return Err("A deleted Passage can't be the Entry Point.".to_string());
        }
        self.update_conversation(Conversation { entry_point: passage_id, ..self.conversation()? });
        Ok(())
    }

    fn change_passage(&self, passage_id: u64, change: PassageChange) -> Result<(), String> {
        if let PassageChange::Create = change {
            return self.create_passage(passage_id);
        }
        // Deleted ones too: they can be restored, and what someone changed before seeing it go
        // should then still be there.
        let mut passage = self.passage(passage_id)?;
        match change {
            PassageChange::Create => {}
            PassageChange::Delete => {
                if passage.deleted.is_some() {
                    return Ok(());
                }
                // So a Conversation always has a start, and never loses its last Passage.
                if self.conversation()?.entry_point == passage_id {
                    return Err("This Passage is the Entry Point. Choose another before deleting it.".to_string());
                }
                passage.deleted = Some(self.now.clone());
            }
            PassageChange::Restore => passage.deleted = None,
            PassageChange::Title(title) => passage.title = label("title", title)?,
            PassageChange::Voice(voice_id) => {
                if let Some(voice_id) = voice_id {
                    find_voice(self.ctx, voice_id)
                        .filter(|voice| voice.game_id == self.game_id)
                        .ok_or("This Voice isn't in this Game.")?;
                }
                passage.voice_id = voice_id;
            }
            PassageChange::SkillCheck(check) => {
                passage.skill_check = check.map(|check| label("Skill Check", check)).transpose()?;
            }
            PassageChange::Position(Position { x, y }) => {
                if !x.is_finite() || !y.is_finite() {
                    return Err("A Passage has to be somewhere.".to_string());
                }
                (passage.position_x, passage.position_y) = (x, y);
            }
            PassageChange::Text(update) => return self.add_text(passage_id, None, update),
        }
        self.ctx.db.passage().passage_id().update(Passage { updated: Some(self.now.clone()), ..passage });
        Ok(())
    }

    fn create_passage(&self, passage_id: u64) -> Result<(), String> {
        if self.ctx.db.passage().passage_id().find(passage_id).is_some() {
            return self.passage(passage_id).map(|_| ());
        }
        self.ctx.db.passage().insert(Passage::empty(passage_id, self.conversation_id, self.now.clone()));
        Ok(())
    }

    fn change_option(&self, passage_option_id: u64, change: ResponseOptionChange) -> Result<(), String> {
        if let ResponseOptionChange::Create(passage_id) = change {
            return self.create_option(passage_option_id, passage_id);
        }
        let mut option = self.option(passage_option_id)?;
        match change {
            ResponseOptionChange::Create(_) => {}
            ResponseOptionChange::Delete => {
                if option.deleted.is_none() {
                    option.deleted = Some(self.now.clone());
                }
            }
            ResponseOptionChange::Restore => {
                if option.deleted.is_some() {
                    self.require_room(option.passage_id)?;
                }
                option.deleted = None;
            }
            ResponseOptionChange::Place(place) => {
                if !place.is_finite() {
                    return Err("A Response Option has to be somewhere.".to_string());
                }
                option.place = place;
            }
            ResponseOptionChange::Target(target) => {
                if let Some(target) = target {
                    self.passage(target)?;
                }
                option.target_passage_id = target;
            }
            ResponseOptionChange::ToneTag(tag) => {
                option.tone_tag = tag.map(|tag| label("Tone Tag", tag)).transpose()?;
            }
            ResponseOptionChange::Condition(condition) => {
                if let Some(condition) = &condition {
                    self.check_condition(condition)?;
                }
                option.condition = condition;
            }
            ResponseOptionChange::HideWhenUnmet(hide) => option.hide_when_unmet = hide,
            ResponseOptionChange::Mutations(mutations) => {
                self.check_mutations(&mutations)?;
                option.mutations = mutations;
            }
            ResponseOptionChange::Signals(signals) => {
                check_signals(&signals)?;
                option.signals = signals;
            }
            ResponseOptionChange::Text(update) => {
                return self.add_text(option.passage_id, Some(passage_option_id), update);
            }
        }
        let updated = Some(self.now.clone());
        self.ctx.db.passage_option().passage_option_id().update(PassageOption { updated, ..option });
        Ok(())
    }

    fn create_option(&self, passage_option_id: u64, passage_id: u64) -> Result<(), String> {
        self.passage(passage_id)?;
        if self.ctx.db.passage_option().passage_option_id().find(passage_option_id).is_some() {
            return self.option(passage_option_id).map(|_| ());
        }
        self.require_room(passage_id)?;
        self.ctx.db.passage_option().insert(PassageOption {
            passage_option_id,
            passage_id,
            place: 0.0,
            condition: None,
            mutations: vec![],
            signals: vec![],
            tone_tag: None,
            target_passage_id: None,
            created: self.now.clone(),
            updated: None,
            deleted: None,
            hide_when_unmet: false,
        });
        Ok(())
    }

    fn require_room(&self, passage_id: u64) -> Result<(), String> {
        let options = self.ctx.db.passage_option().passage_id().filter(passage_id);
        if options.filter(|option| option.deleted.is_none()).count() >= MAX_OPTIONS {
            return Err(format!("A Passage can have up to {MAX_OPTIONS} Response Options."));
        }
        Ok(())
    }

    fn add_text(&self, passage_id: u64, passage_option_id: Option<u64>, update: Vec<u8>) -> Result<(), String> {
        if update.len() > MAX_TEXT_UPDATE_BYTES {
            return Err("That's too much text at once.".to_string());
        }
        self.ctx.db.passage_text_update().insert(PassageTextUpdate {
            update_id: 0,
            passage_id,
            passage_option_id,
            update,
            created: self.now.clone(),
        });
        Ok(())
    }

    /// One that this Conversation can use, deleted or not, or none while a rule is unfinished.
    fn check_state_variable(&self, state_variable_id: Option<u64>) -> Result<(), String> {
        let Some(state_variable_id) = state_variable_id else { return Ok(()) };
        find_state_variable(self.ctx, state_variable_id)
            .filter(|variable| match variable.belongs_to {
                StateVariableOwner::Conversation(owner) => owner == self.conversation_id,
                StateVariableOwner::Game | StateVariableOwner::Voice(_) => variable.game_id == self.game_id,
            })
            .map(|_| ())
            .ok_or_else(|| "This State Variable can't be used in this Conversation.".to_string())
    }

    fn check_condition(&self, condition: &Condition) -> Result<(), String> {
        const MISSHAPEN: &str = "This Condition isn't put together properly.";
        if condition.parts.is_empty() {
            return Err(MISSHAPEN.to_string());
        }
        if condition.parts.len() > MAX_CONDITION_PARTS {
            return Err(format!("A Condition can have up to {MAX_CONDITION_PARTS} rules."));
        }
        for (position, part) in condition.parts.iter().enumerate() {
            let in_a_group = match part.within {
                None => position == 0,
                Some(group) => {
                    let group = group as usize;
                    group < position && matches!(condition.parts[group].rule, ConditionRule::Group(_))
                }
            };
            if !in_a_group {
                return Err(MISSHAPEN.to_string());
            }
            if let ConditionRule::Comparison(comparison) = &part.rule {
                self.check_state_variable(comparison.state_variable_id)?;
                check_value(&comparison.value)?;
            }
        }
        Ok(())
    }

    fn check_mutations(&self, mutations: &[StateMutation]) -> Result<(), String> {
        if mutations.len() > MAX_EFFECTS {
            return Err(format!("A Response Option can have up to {MAX_EFFECTS} State Mutations."));
        }
        for mutation in mutations {
            check_label("id", &mutation.id)?;
            self.check_state_variable(mutation.state_variable_id)?;
            match &mutation.change {
                StateChange::Set(value) => check_value(value)?,
                StateChange::Increment(by) => check_value(&StateValue::Number(*by))?,
                StateChange::Toggle => {}
            }
        }
        Ok(())
    }
}

fn check_signals(signals: &[Signal]) -> Result<(), String> {
    if signals.len() > MAX_EFFECTS || signals.iter().any(|signal| signal.fields.len() > MAX_EFFECTS) {
        return Err(format!("A Response Option can have up to {MAX_EFFECTS} Signals, each with as many fields."));
    }
    for signal in signals {
        check_label("id", &signal.id)?;
        check_label("Signal name", &signal.name)?;
        for field in &signal.fields {
            check_label("field name", &field.name)?;
            check_value(&field.value)?;
        }
    }
    Ok(())
}

fn check_value(value: &StateValue) -> Result<(), String> {
    match value {
        StateValue::Boolean(_) => Ok(()),
        StateValue::Number(number) if number.is_finite() => Ok(()),
        StateValue::Number(_) => Err("A number has to be finite.".to_string()),
        StateValue::Text(text) => check_label("value", text),
    }
}

fn check_label(what: &str, text: &str) -> Result<(), String> {
    if text.chars().count() > MAX_LABEL_CHARS {
        return Err(format!("The {what} is too long. It can have up to {MAX_LABEL_CHARS} characters."));
    }
    Ok(())
}

/// Kept as typed. Tidying it would take away a space that someone is about to type more after.
fn label(what: &str, text: String) -> Result<String, String> {
    check_label(what, &text)?;
    Ok(text)
}
