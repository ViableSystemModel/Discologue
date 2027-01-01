use std::collections::HashSet;

use spacetimedb::{ReducerContext, SpacetimeType, Table, reducer};

use super::alternate::{PassageAlternate, passage_alternate};
use super::access::{NO_ACCESS, Writing, game_of, write_conversation};
use super::passage::{Passage, passage};
use super::passage_option::{Condition, ConditionRule, PassageOption, Signal, StateChange, StateMutation, passage_option};
use super::scene::{Conversation, Opening, Position, conversation};
use super::check::{FailureTarget, Check, CheckOwner, check};
use super::text::{PassageTextUpdate, passage_text_update};
use crate::identifier::{checked_identifier, free_identifier, identifier_from};
use crate::state_variable::{StateValue, StateVariableOwner, find_state_variable};
use crate::user_edit_event::UserEditEvent;
use crate::voice::find_voice;

// No real scene should come near these. They keep a broken or hostile editor from filling the
// database.
const MAX_LABEL_CHARS: usize = 200;
const MAX_OPTIONS: usize = 50;
const MAX_ALTERNATES: usize = 50;
const MAX_OPENINGS: usize = 50;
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
    Check(CheckEdit),
    /// All of them, in the order they're tried.
    SetOpenings(Vec<Opening>),
    /// Where its start is on the canvas.
    SetStartPosition(Option<Position>),
    Alternate(AlternateEdit),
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
    Position(Position),
    /// A Yjs update.
    Text(Vec<u8>),
    /// The Passage that comes next when it has no Response Options.
    Target(Option<u64>),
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
    /// Whether players don't see it at all while it's unavailable, or see it as locked.
    HideWhenUnmet(bool),
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct AlternateEdit {
    pub passage_alternate_id: u64,
    pub change: AlternateChange,
}

#[derive(SpacetimeType, Clone, Debug)]
pub enum AlternateChange {
    /// An empty one in this Passage, under an id that the editor made up.
    Create(u64),
    Delete,
    Restore,
    /// Where it comes among the Passage's others, lowest first.
    Place(f64),
    Condition(Option<Condition>),
    /// A Yjs update.
    Text(Vec<u8>),
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct CheckEdit {
    pub check_id: u64,
    pub change: CheckChange,
}

#[derive(SpacetimeType, Clone, Debug)]
pub enum CheckChange {
    /// An empty one, under an id that the editor made up. Replaces any that's there. It's Passive
    /// on a Passage, and Active on a Response Option.
    Create(CheckOwner),
    Delete,
    /// Replaces any that's there now.
    Restore,
    /// Gets a number when another in this Conversation has it.
    Name(String),
    Voice(Option<u64>),
    Difficulty(f64),
    SuccessMutations(Vec<StateMutation>),
    SuccessSignals(Vec<Signal>),
    FailureMutations(Vec<StateMutation>),
    FailureSignals(Vec<Signal>),
    FailureTarget(FailureTarget),
    /// Only a Passage's own Check has one. Nothing is wrong with a Response Option's Check not having one.
    SuccessTarget(Option<u64>),
    /// Whether it's attempted without anyone choosing it. A Passage's own always is.
    Passive(bool),
    /// Whether it can be attempted only once in a playthrough, whatever unlocks it.
    OnceOnly(bool),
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
        Edit::Check(CheckEdit { check_id, change }) => editing.change_check(check_id, change),
        Edit::SetOpenings(openings) => editing.set_openings(openings),
        Edit::SetStartPosition(position) => editing.set_start_position(position),
        Edit::Alternate(AlternateEdit { passage_alternate_id, change }) => {
            editing.change_alternate(passage_alternate_id, change)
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

    fn set_openings(&self, openings: Vec<Opening>) -> Result<(), String> {
        if openings.len() > MAX_OPENINGS {
            return Err(format!("A Conversation can have up to {MAX_OPENINGS} Openings."));
        }
        for Opening { id, condition, target_passage_id } in &openings {
            check_label("id", id)?;
            if let Some(condition) = condition {
                self.check_condition(condition)?;
            }
            if let Some(target) = target_passage_id {
                self.passage(*target)?;
            }
        }
        let openings = (!openings.is_empty()).then_some(openings);
        self.update_conversation(Conversation { openings, ..self.conversation()? });
        Ok(())
    }

    fn set_start_position(&self, start_position: Option<Position>) -> Result<(), String> {
        if start_position.as_ref().is_some_and(|Position { x, y }| !x.is_finite() || !y.is_finite()) {
            return Err("The start has to be somewhere.".to_string());
        }
        self.update_conversation(Conversation { start_position, ..self.conversation()? });
        Ok(())
    }

    fn change_passage(&self, passage_id: u64, change: PassageChange) -> Result<(), String> {
        if let PassageChange::Create = change {
            return self.create_passage(passage_id);
        }
        // Deleted ones too: they can be restored, and what someone changed before seeing it go
        // should then still be there.
        let mut passage = self.passage(passage_id)?;
        let restored = matches!(change, PassageChange::Restore);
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
                self.check_voice(voice_id)?;
                passage.voice_id = voice_id;
            }
            PassageChange::Position(Position { x, y }) => {
                if !x.is_finite() || !y.is_finite() {
                    return Err("A Passage has to be somewhere.".to_string());
                }
                (passage.position_x, passage.position_y) = (x, y);
            }
            PassageChange::Target(target) => {
                if let Some(target) = target {
                    self.passage(target)?;
                }
                passage.target_passage_id = target;
            }
            PassageChange::Text(update) => return self.add_text(passage_id, None, None, update),
        }
        self.ctx.db.passage().passage_id().update(Passage { updated: Some(self.now.clone()), ..passage });
        if restored {
            self.free_names(passage_id);
        }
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
        let restored = matches!(change, ResponseOptionChange::Restore);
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
                return self.add_text(option.passage_id, Some(passage_option_id), None, update);
            }
        }
        let updated = Some(self.now.clone());
        let option = self.ctx.db.passage_option().passage_option_id().update(PassageOption { updated, ..option });
        if restored {
            self.free_names(option.passage_id);
        }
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

    fn alternate(&self, passage_alternate_id: u64) -> Result<PassageAlternate, String> {
        let alternate = self
            .ctx
            .db
            .passage_alternate()
            .passage_alternate_id()
            .find(passage_alternate_id)
            .ok_or("This Alternate doesn't exist.")?;
        self.passage(alternate.passage_id)?;
        Ok(alternate)
    }

    fn change_alternate(&self, passage_alternate_id: u64, change: AlternateChange) -> Result<(), String> {
        if let AlternateChange::Create(passage_id) = change {
            return self.create_alternate(passage_alternate_id, passage_id);
        }
        let mut alternate = self.alternate(passage_alternate_id)?;
        match change {
            AlternateChange::Create(_) => {}
            AlternateChange::Delete => {
                if alternate.deleted.is_none() {
                    alternate.deleted = Some(self.now.clone());
                }
            }
            AlternateChange::Restore => {
                if alternate.deleted.is_some() {
                    self.require_room_for_alternate(alternate.passage_id)?;
                }
                alternate.deleted = None;
            }
            AlternateChange::Place(place) => {
                if !place.is_finite() {
                    return Err("An Alternate has to be somewhere.".to_string());
                }
                alternate.place = place;
            }
            AlternateChange::Condition(condition) => {
                if let Some(condition) = &condition {
                    self.check_condition(condition)?;
                }
                alternate.condition = condition;
            }
            AlternateChange::Text(update) => {
                return self.add_text(alternate.passage_id, None, Some(passage_alternate_id), update);
            }
        }
        let updated = Some(self.now.clone());
        self.ctx.db.passage_alternate().passage_alternate_id().update(PassageAlternate { updated, ..alternate });
        Ok(())
    }

    fn create_alternate(&self, passage_alternate_id: u64, passage_id: u64) -> Result<(), String> {
        self.passage(passage_id)?;
        if self.ctx.db.passage_alternate().passage_alternate_id().find(passage_alternate_id).is_some() {
            return self.alternate(passage_alternate_id).map(|_| ());
        }
        self.require_room_for_alternate(passage_id)?;
        self.ctx.db.passage_alternate().insert(PassageAlternate {
            passage_alternate_id,
            passage_id,
            place: 0.0,
            condition: None,
            created: self.now.clone(),
            updated: None,
            deleted: None,
        });
        Ok(())
    }

    fn require_room_for_alternate(&self, passage_id: u64) -> Result<(), String> {
        let alternates = self.ctx.db.passage_alternate().passage_id().filter(passage_id);
        if alternates.filter(|alternate| alternate.deleted.is_none()).count() >= MAX_ALTERNATES {
            return Err(format!("A Passage can have up to {MAX_ALTERNATES} Alternates."));
        }
        Ok(())
    }

    fn check(&self, check_id: u64) -> Result<Check, String> {
        let check = self
            .ctx
            .db
            .check()
            .check_id()
            .find(check_id)
            .ok_or("This Check doesn't exist.")?;
        self.passage(check.passage_id)?;
        Ok(check)
    }

    fn change_check(&self, check_id: u64, change: CheckChange) -> Result<(), String> {
        if let CheckChange::Create(owner) = change {
            return self.create_check(check_id, owner);
        }
        let mut check = self.check(check_id)?;
        match change {
            CheckChange::Create(_) => {}
            CheckChange::Delete => {
                if check.deleted.is_none() {
                    check.deleted = Some(self.now.clone());
                }
            }
            CheckChange::Restore => {
                self.make_way(&check);
                check.name = self.free_name(&check, check.name.clone());
                check.deleted = None;
                check.replaced_by = None;
            }
            CheckChange::Name(name) => check.name = self.free_name(&check, checked_identifier(&name)?),
            CheckChange::Voice(voice_id) => {
                self.check_voice(voice_id)?;
                check.voice_id = voice_id;
            }
            CheckChange::Difficulty(difficulty) => {
                check_value(&StateValue::Number(difficulty))?;
                check.difficulty = difficulty;
            }
            CheckChange::SuccessMutations(mutations) => {
                self.check_mutations(&mutations)?;
                check.success_mutations = mutations;
            }
            CheckChange::SuccessSignals(signals) => {
                check_signals(&signals)?;
                check.success_signals = signals;
            }
            CheckChange::FailureMutations(mutations) => {
                self.check_mutations(&mutations)?;
                check.failure_mutations = mutations;
            }
            CheckChange::FailureSignals(signals) => {
                check_signals(&signals)?;
                check.failure_signals = signals;
            }
            CheckChange::FailureTarget(target) => {
                if let FailureTarget::Passage(target) = target {
                    self.passage(target)?;
                }
                check.failure_target = target;
            }
            CheckChange::SuccessTarget(target) => {
                if check.passage_option_id.is_some() {
                    return Err("Only a Passage's own Check has a success target.".into());
                }
                if let Some(target) = target {
                    self.passage(target)?;
                }
                check.success_target = target;
            }
            CheckChange::Passive(passive) => {
                if !passive && check.passage_option_id.is_none() {
                    return Err("A Passage's own Check is always Passive.".into());
                }
                check.passive = passive;
            }
            CheckChange::OnceOnly(once_only) => check.once_only = once_only,
        }
        self.ctx.db.check().check_id().update(Check { updated: Some(self.now.clone()), ..check });
        Ok(())
    }

    fn create_check(&self, check_id: u64, owner: CheckOwner) -> Result<(), String> {
        let (passage_id, passage_option_id) = match owner {
            CheckOwner::Passage(id) => (self.passage(id)?.passage_id, None),
            CheckOwner::ResponseOption(id) => (self.option(id)?.passage_id, Some(id)),
        };
        if self.ctx.db.check().check_id().find(check_id).is_some() {
            return self.check(check_id).map(|_| ());
        }
        let taken = self.taken_check_names(check_id);
        let check = Check {
            check_id,
            passage_id,
            passage_option_id,
            name: identifier_from("", "check", |each| taken.contains(&each.to_ascii_lowercase())),
            voice_id: None,
            passive: passage_option_id.is_none(),
            once_only: false,
            difficulty: 0.0,
            success_mutations: vec![],
            success_signals: vec![],
            failure_mutations: vec![],
            failure_signals: vec![],
            failure_target: if passage_option_id.is_none() { FailureTarget::Unchosen } else { FailureTarget::End },
            success_target: None,
            created: self.now.clone(),
            updated: None,
            deleted: None,
            replaced_by: None,
        };
        self.make_way(&check);
        self.ctx.db.check().insert(check);
        Ok(())
    }

    /// Deletes the other Check of the same Passage or Response Option, as it can have only one. Refusing
    /// instead would cost whoever was second everything they did since. The editor tells whoever made
    /// the other one.
    fn make_way(&self, check: &Check) {
        for other in self.ctx.db.check().passage_id().filter(check.passage_id).collect::<Vec<_>>() {
            let same_owner = other.passage_option_id == check.passage_option_id;
            if same_owner && other.check_id != check.check_id && other.deleted.is_none() {
                self.ctx.db.check().check_id().update(Check {
                    deleted: Some(self.now.clone()),
                    replaced_by: Some(check.check_id),
                    ..other
                });
            }
        }
    }

    /// Two people may pick the same name at once, or restore something whose name was given away. That
    /// shouldn't cost them their edit either.
    fn free_name(&self, check: &Check, name: String) -> String {
        let taken = self.taken_check_names(check.check_id);
        free_identifier(name, |each| taken.contains(&each.to_ascii_lowercase()))
    }

    /// For the Checks that came back with a Passage or Response Option.
    fn free_names(&self, passage_id: u64) {
        for check in self.live_checks(passage_id) {
            let name = self.free_name(&check, check.name.clone());
            if name != check.name {
                self.ctx.db.check().check_id().update(Check { name, ..check });
            }
        }
    }

    /// In lowercase, as names that differ only in that are the same.
    fn taken_check_names(&self, by_other_than: u64) -> HashSet<String> {
        let passages = self.ctx.db.passage().conversation_id().filter(self.conversation_id);
        passages
            .flat_map(|passage| self.live_checks(passage.passage_id))
            .filter(|check| check.check_id != by_other_than)
            .map(|check| check.name.to_ascii_lowercase())
            .collect()
    }

    /// Those that a player could meet.
    fn live_checks(&self, passage_id: u64) -> Vec<Check> {
        if self.passage(passage_id).map_or(true, |passage| passage.deleted.is_some()) {
            return vec![];
        }
        let checks = self.ctx.db.check().passage_id().filter(passage_id);
        checks
            .filter(|check| check.deleted.is_none())
            .filter(|check| {
                let option = check.passage_option_id.and_then(|id| self.ctx.db.passage_option().passage_option_id().find(id));
                option.is_none_or(|option| option.deleted.is_none())
            })
            .collect()
    }

    /// One of this Game's, deleted or not, or none.
    fn check_voice(&self, voice_id: Option<u64>) -> Result<(), String> {
        let Some(voice_id) = voice_id else { return Ok(()) };
        find_voice(self.ctx, voice_id)
            .filter(|voice| voice.game_id == self.game_id)
            .map(|_| ())
            .ok_or_else(|| "This Voice isn't in this Game.".to_string())
    }

    /// To the Passage's own, unless it's that of a Response Option or an Alternate.
    fn add_text(
        &self,
        passage_id: u64,
        passage_option_id: Option<u64>,
        passage_alternate_id: Option<u64>,
        update: Vec<u8>,
    ) -> Result<(), String> {
        // No Yjs update is empty, and this would damage the text. An editor from before Checks
        // that's still connected sends one when someone moves a Passage, as its changes are numbered otherwise.
        if update.is_empty() {
            return Err("That isn't a text.".to_string());
        }
        if update.len() > MAX_TEXT_UPDATE_BYTES {
            return Err("That's too much text at once.".to_string());
        }
        self.ctx.db.passage_text_update().insert(PassageTextUpdate {
            update_id: 0,
            passage_id,
            passage_option_id,
            update,
            created: self.now.clone(),
            passage_alternate_id,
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
            match &part.rule {
                ConditionRule::Group(_) => {}
                ConditionRule::Comparison(comparison) => {
                    self.check_state_variable(comparison.state_variable_id)?;
                    check_value(&comparison.value)?;
                }
                // One of this Conversation's, deleted or not.
                ConditionRule::Check(rule) => {
                    self.check(rule.check_id)?;
                }
            }
        }
        Ok(())
    }

    fn check_mutations(&self, mutations: &[StateMutation]) -> Result<(), String> {
        if mutations.len() > MAX_EFFECTS {
            return Err(format!("There can be up to {MAX_EFFECTS} State Mutations."));
        }
        for mutation in mutations {
            check_label("id", &mutation.id)?;
            self.check_state_variable(mutation.state_variable_id)?;
            match &mutation.change {
                StateChange::Set(value) => check_value(value)?,
                StateChange::Increment(by) => check_value(&StateValue::Number(*by))?,
                StateChange::Toggle => {}
                StateChange::Lock(check_id) | StateChange::Unlock(check_id) => {
                    self.check(*check_id)?;
                }
            }
        }
        Ok(())
    }
}

fn check_signals(signals: &[Signal]) -> Result<(), String> {
    if signals.len() > MAX_EFFECTS || signals.iter().any(|signal| signal.fields.len() > MAX_EFFECTS) {
        return Err(format!("There can be up to {MAX_EFFECTS} Signals, each with as many fields."));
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
