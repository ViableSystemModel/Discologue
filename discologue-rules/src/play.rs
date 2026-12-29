use std::collections::HashMap;

use crate::{Conversation, Mutation, MutationOp, Passage, ResponseOption, Scope, Signal, StateVariable, Value, Voice};

/// The Voices and State Variables that Conversations share.
#[derive(Clone, Debug, Default)]
pub struct Game {
    voices: HashMap<String, Voice>,
    variables: HashMap<String, StateVariable>,
}

impl Game {
    /// Adds those that a Conversation uses. Where it disagrees with what's already there, that stays.
    pub fn add(&mut self, conversation: &Conversation) {
        for voice in &conversation.voices {
            self.voices.entry(voice.id.clone()).or_insert_with(|| voice.clone());
        }
        for variable in &conversation.state_variables {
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

    /// In no particular order, and without deleted ones.
    pub fn variables(&self) -> impl Iterator<Item = &StateVariable> {
        self.variables.values().filter(|variable| variable.deleted.is_none())
    }
}

/// The values of State Variables in a playthrough, which all its Conversations share. Begins with
/// every value at its default.
#[derive(Clone, Debug, Default)]
pub struct Values {
    /// By State Variable id, and only what was set. May hold some that no longer fit.
    set: HashMap<String, Value>,
}

impl Values {
    /// As they were in a saved game. The State Variables may have changed since.
    pub fn restore(set: impl IntoIterator<Item = (String, Value)>) -> Self {
        Values { set: set.into_iter().collect() }
    }

    /// For a saved game. State Variables that aren't among them are at their default.
    pub fn saved(&self) -> impl Iterator<Item = (&str, &Value)> {
        self.set.iter().map(|(id, value)| (id.as_str(), value))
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

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Standing {
    /// Waits for a choice.
    Open,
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

#[derive(Clone, Debug)]
pub struct Look<'a> {
    pub standing: Standing,
    pub passage: Option<&'a Passage>,
    pub choices: Vec<Choice<'a>>,
}

/// How a Conversation stands at a Passage, or at its end.
pub fn look<'a>(conversation: &'a Conversation, at: Option<&str>, game: &Game, values: &Values) -> Look<'a> {
    let Some(at) = at else { return Look { standing: Standing::Ended, passage: None, choices: vec![] } };
    let Some(passage) = conversation.passage(at) else {
        return Look { standing: Standing::Missing, passage: None, choices: vec![] };
    };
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
    Look { standing, passage: Some(passage), choices }
}

fn availability(option: &ResponseOption, game: &Game, values: &Values) -> Availability {
    match &option.condition {
        Some(condition) if !condition.is_met(game, values) => {
            if option.hide_when_unmet { Availability::Hidden } else { Availability::Locked }
        }
        _ => Availability::Available,
    }
}

/// Why a Response Option can't be chosen.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Refusal {
    Unavailable,
    /// The Passage doesn't have it.
    Absent,
}

/// What a choice leads to.
#[derive(Clone, Debug)]
pub struct Step {
    /// To send to the game, in order.
    pub emitted: Vec<Emitted>,
    /// The Passage to go to once the game has had the Signals. None at the end.
    pub to: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Emitted {
    pub name: String,
    pub fields: Vec<(String, Value)>,
}

/// Selects a Response Option of the Passage, which applies its State Mutations.
pub fn choose(
    conversation: &Conversation,
    at: Option<&str>,
    option_id: &str,
    game: &Game,
    values: &mut Values,
) -> Result<Step, Refusal> {
    let Look { choices, .. } = look(conversation, at, game, values);
    let choice = choices.iter().find(|choice| choice.option.id == option_id).ok_or(Refusal::Absent)?;
    if choice.availability != Availability::Available {
        return Err(Refusal::Unavailable);
    }
    for mutation in &choice.option.mutations {
        values.mutate(game, mutation);
    }
    Ok(Step { emitted: choice.option.signals.iter().filter_map(emit).collect(), to: choice.option.target_id.clone() })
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
