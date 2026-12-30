use std::collections::HashMap;

use crate::{Conversation, Mutation, MutationOp, Passage, ResponseOption, Scope, Signal, SkillCheck, StateVariable, Value, Voice};

/// The Voices and State Variables that Conversations share.
#[derive(Clone, Debug, Default)]
pub struct Game {
    voices: HashMap<String, Voice>,
    variables: HashMap<String, StateVariable>,
}

impl Game {
    /// Adds those from a file. Where it disagrees with what's already there, that stays.
    pub fn add(&mut self, voices: &[Voice], variables: &[StateVariable]) {
        for voice in voices {
            self.voices.entry(voice.id.clone()).or_insert_with(|| voice.clone());
        }
        for variable in variables {
            self.variables.entry(variable.id.clone()).or_insert_with(|| variable.clone());
        }
    }

    /// Passages may still have one that was deleted.
    pub fn voice(&self, id: &str) -> Option<&Voice> {
        self.voices.get(id)
    }

    /// None when it was deleted.
    pub fn variable(&self, id: &str) -> Option<&StateVariable> {
        self.variables.get(id).filter(|variable| variable.deleted.is_none())
    }

    /// The skill of a Skill Check. None while the check is unfinished: nobody chose one, or it was
    /// deleted.
    pub fn skill(&self, check: &SkillCheck) -> Option<&Voice> {
        check.skill_id.as_deref().and_then(|id| self.voice(id)).filter(|voice| !voice.deleted)
    }

    /// In no particular order, and without deleted ones.
    pub fn variables(&self) -> impl Iterator<Item = &StateVariable> {
        self.variables.values().filter(|variable| variable.deleted.is_none())
    }
}

/// The values of State Variables in a playthrough, and the latest results of Skill Checks, which all
/// its Conversations share. Begins with every value at its default.
#[derive(Clone, Debug, Default)]
pub struct Values {
    /// By State Variable id, and only what was set. May hold some that no longer fit.
    set: HashMap<String, Value>,
    /// Whether each succeeded, by Skill Check id. Only of those that were attempted.
    results: HashMap<String, bool>,
}

impl Values {
    /// As they were in a saved game. The State Variables may have changed since.
    pub fn restore(set: impl IntoIterator<Item = (String, Value)>, results: impl IntoIterator<Item = (String, bool)>) -> Self {
        Values { set: set.into_iter().collect(), results: results.into_iter().collect() }
    }

    /// For a saved game. State Variables that aren't among them are at their default.
    pub fn saved(&self) -> impl Iterator<Item = (&str, &Value)> {
        self.set.iter().map(|(id, value)| (id.as_str(), value))
    }

    /// For a saved game: whether each Skill Check that was attempted succeeded the last time, by id.
    pub fn saved_results(&self) -> impl Iterator<Item = (&str, bool)> {
        self.results.iter().map(|(id, succeeded)| (id.as_str(), *succeeded))
    }

    /// Whether a Skill Check succeeded the last time. None when it was never attempted.
    pub fn result(&self, check_id: &str) -> Option<bool> {
        self.results.get(check_id).copied()
    }

    /// One that no longer fits gives way to the default.
    pub fn current<'a>(&'a self, variable: &'a StateVariable) -> &'a Value {
        self.set.get(&variable.id).filter(|value| variable.allows(value)).unwrap_or(&variable.default_value)
    }

    /// Changes nothing, and gives false, when the State Variable can't have this value.
    #[must_use]
    pub fn set(&mut self, variable: &StateVariable, value: Value) -> bool {
        let allowed = variable.allows(&value);
        if allowed {
            self.set.insert(variable.id.clone(), value);
        }
        allowed
    }

    /// Whenever a Conversation starts, before its first Passage.
    pub fn start(&mut self, conversation: &Conversation) {
        for variable in &conversation.state_variables {
            if variable.scope == Scope::Conversation && variable.auto_reset {
                self.set.remove(&variable.id);
            }
        }
    }

    /// One that can't be applied changes nothing. The editor points it out.
    fn mutate(&mut self, game: &Game, mutation: &Mutation) {
        let Some(variable) = mutation.variable_id.as_deref().and_then(|id| game.variable(id)) else { return };
        let next = match (mutation.op, self.current(variable), &mutation.value) {
            (MutationOp::Set, _, value) => value.clone(),
            (MutationOp::Increment, Value::Number(current), Value::Number(by)) => Value::Number(current + by),
            (MutationOp::Toggle, Value::Boolean(current), _) => Value::Boolean(!current),
            _ => return,
        };
        let _ = self.set(variable, next);
    }
}

/// Where a Conversation is.
#[derive(Clone, Debug, PartialEq)]
pub enum Place {
    Passage {
        id: String,
        /// The Skill Check that led there, if one did.
        reached_by: Option<CheckResult>,
    },
    /// It waits for the game to answer a Skill Check, which was chosen at this Passage.
    Check { passage_id: String, check_id: String },
    End,
}

impl Place {
    /// Without anything having led there.
    pub fn at(passage_id: &str) -> Self {
        Place::Passage { id: passage_id.to_string(), reached_by: None }
    }

    fn from(target_id: Option<&str>, reached_by: Option<CheckResult>) -> Self {
        target_id.map_or(Place::End, |id| Place::Passage { id: id.to_string(), reached_by })
    }

    /// While it waits, that's still the one where the Skill Check was chosen.
    pub fn passage_id(&self) -> Option<&str> {
        match self {
            Place::Passage { id, .. } | Place::Check { passage_id: id, .. } => Some(id),
            Place::End => None,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct CheckResult {
    pub check_id: String,
    pub succeeded: bool,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Standing {
    /// Waits for a choice.
    Open,
    /// Waits for the game to answer a Skill Check. Nothing can be chosen until then.
    Waiting,
    /// Every Response Option is unavailable. The Conversation is still paused, and what happens next
    /// is up to the game.
    Stuck,
    /// The last Response Option ended it, or the Passage has none.
    Ended,
    /// The Passage was deleted, or never existed.
    Missing,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Availability {
    Available,
    /// The player sees that it can't be chosen.
    Locked,
    /// The player doesn't see it at all.
    Hidden,
}

#[derive(Clone, Copy, Debug)]
pub struct Choice<'a> {
    pub option: &'a ResponseOption,
    pub availability: Availability,
}

/// A Skill Check that the game has to answer.
#[derive(Clone, Copy, Debug)]
pub struct Asked<'a> {
    pub check: &'a SkillCheck,
    pub skill: &'a Voice,
    /// What was chosen.
    pub option: &'a ResponseOption,
}

#[derive(Clone, Debug)]
pub struct Look<'a> {
    pub standing: Standing,
    pub passage: Option<&'a Passage>,
    /// None while it waits.
    pub choices: Vec<Choice<'a>>,
    /// Only while it waits.
    pub asked: Option<Asked<'a>>,
}

/// How a Conversation stands. It may have changed since it got to this place, as in a saved game.
pub fn look<'a>(conversation: &'a Conversation, place: &Place, game: &'a Game, values: &Values) -> Look<'a> {
    let nowhere = |standing| Look { standing, passage: None, choices: vec![], asked: None };
    let Some(at) = place.passage_id() else { return nowhere(Standing::Ended) };
    let Some(passage) = conversation.passage(at) else { return nowhere(Standing::Missing) };
    if let Some(asked) = asked(passage, place, game) {
        return Look { standing: Standing::Waiting, passage: Some(passage), choices: vec![], asked: Some(asked) };
    }
    let choices: Vec<Choice> = passage
        .options
        .iter()
        .map(|option| Choice { option, availability: availability(option, game, values) })
        .collect();
    let standing = if choices.is_empty() {
        Standing::Ended
    } else if choices.iter().any(|choice| choice.availability == Availability::Available) {
        Standing::Open
    } else {
        Standing::Stuck
    };
    Look { standing, passage: Some(passage), choices, asked: None }
}

/// None when it doesn't wait, and when the game can't be asked anymore because a writer deleted the
/// Skill Check or its skill. The player then gets to choose again.
fn asked<'a>(passage: &'a Passage, place: &Place, game: &'a Game) -> Option<Asked<'a>> {
    let Place::Check { check_id, .. } = place else { return None };
    passage.options.iter().find_map(|option| {
        let check = option.check.as_ref().filter(|check| check.id == *check_id)?;
        Some(Asked { check, skill: game.skill(check)?, option })
    })
}

fn availability(option: &ResponseOption, game: &Game, values: &Values) -> Availability {
    let met = option.condition.as_ref().is_none_or(|condition| condition.is_met(game, values));
    let finished = option.check.as_ref().is_none_or(|check| game.skill(check).is_some());
    match met && finished {
        true => Availability::Available,
        false if option.hide_when_unmet => Availability::Hidden,
        false => Availability::Locked,
    }
}

/// Why something isn't possible.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Refusal {
    Unavailable,
    /// The Passage doesn't have this Response Option.
    Absent,
    /// Nothing can be chosen until the game has answered the Skill Check.
    Waiting,
    /// It isn't waiting for this Skill Check, or no longer.
    Unasked,
}

/// What a choice or an answer leads to.
#[derive(Clone, Debug)]
pub struct Step {
    /// To send to the game, in order.
    pub emitted: Vec<Emitted>,
    /// Where to go once the game has had the Signals.
    pub to: Place,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Emitted {
    pub name: String,
    pub fields: Vec<(String, Value)>,
}

/// Selects a Response Option of the current Passage, which applies its State Mutations. With a Skill
/// Check, the Conversation then waits.
pub fn choose(
    conversation: &Conversation,
    place: &Place,
    option_id: &str,
    game: &Game,
    values: &mut Values,
) -> Result<Step, Refusal> {
    let Look { standing, passage, choices, .. } = look(conversation, place, game, values);
    if standing == Standing::Waiting {
        return Err(Refusal::Waiting);
    }
    let passage = passage.ok_or(Refusal::Absent)?;
    let choice = choices.iter().find(|choice| choice.option.id == option_id).ok_or(Refusal::Absent)?;
    if choice.availability != Availability::Available {
        return Err(Refusal::Unavailable);
    }
    let ResponseOption { mutations, signals, check, target_id, .. } = choice.option;
    let to = match check {
        Some(check) => Place::Check { passage_id: passage.id.clone(), check_id: check.id.clone() },
        None => Place::from(target_id.as_deref(), None),
    };
    Ok(take(mutations, signals, to, game, values))
}

/// Says how the Skill Check went that the Conversation waits for.
pub fn answer(
    conversation: &Conversation,
    place: &Place,
    check_id: &str,
    succeeded: bool,
    game: &Game,
    values: &mut Values,
) -> Result<Step, Refusal> {
    let asked = look(conversation, place, game, values).asked.filter(|asked| asked.check.id == check_id);
    let Asked { check, option, .. } = asked.ok_or(Refusal::Unasked)?;
    values.results.insert(check.id.clone(), succeeded);
    let (outcome, target_id) =
        if succeeded { (&check.success, &option.target_id) } else { (&check.failure, &check.failure_target_id) };
    let to = Place::from(target_id.as_deref(), Some(CheckResult { check_id: check.id.clone(), succeeded }));
    Ok(take(&outcome.mutations, &outcome.signals, to, game, values))
}

fn take(mutations: &[Mutation], signals: &[Signal], to: Place, game: &Game, values: &mut Values) -> Step {
    for mutation in mutations {
        values.mutate(game, mutation);
    }
    Step { emitted: signals.iter().filter_map(emit).collect(), to }
}

/// None for a Signal nobody has named yet. The same goes for its fields, and of two with the same
/// name, the last counts.
fn emit(signal: &Signal) -> Option<Emitted> {
    let name = signal.name.trim();
    let mut fields: Vec<(String, Value)> = vec![];
    for field in &signal.fields {
        let name = field.name.trim();
        match fields.iter_mut().find(|(known, _)| known == name) {
            Some((_, value)) => *value = field.value.clone(),
            None if !name.is_empty() => fields.push((name.to_string(), field.value.clone())),
            None => {}
        }
    }
    (!name.is_empty()).then(|| Emitted { name: name.to_string(), fields })
}
