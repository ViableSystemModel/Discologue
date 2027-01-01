use std::collections::{BTreeMap, BTreeSet, HashMap};

use serde::{Deserialize, Serialize};

use crate::{Alternate, Condition, Conversation, Mutation, Passage, ResponseOption, Scope, Signal, Check, StateVariable, Value, Voice};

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

    /// Passages and Checks may still have one that was deleted.
    pub fn voice(&self, id: &str) -> Option<&Voice> {
        self.voices.get(id)
    }

    /// In no particular order, and without deleted ones.
    pub fn voices(&self) -> impl Iterator<Item = &Voice> {
        self.voices.values().filter(|voice| !voice.deleted)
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

/// The values of State Variables in a playthrough, and the latest results and the Check Locks of
/// Checks, which all its Conversations share. Begins with every value at its default, and nothing
/// locked.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Values {
    /// By State Variable id, and only what was set. May hold some that no longer fit.
    #[serde(rename = "values")]
    set: BTreeMap<String, Value>,
    /// Whether each succeeded, by Check id. Only of those that were attempted.
    results: BTreeMap<String, bool>,
    /// The ids of the Checks with a Check Lock. Like results, they stay when a writer deletes the
    /// Check, who may restore it.
    locked: BTreeSet<String>,
}

impl Values {
    /// As they were in a saved game. The State Variables may have changed since.
    pub fn restore(
        set: impl IntoIterator<Item = (String, Value)>,
        results: impl IntoIterator<Item = (String, bool)>,
        locked: impl IntoIterator<Item = String>,
    ) -> Self {
        Values { set: set.into_iter().collect(), results: results.into_iter().collect(), locked: locked.into_iter().collect() }
    }

    /// For a saved game. State Variables that aren't among them are at their default.
    pub fn saved(&self) -> impl Iterator<Item = (&str, &Value)> {
        self.set.iter().map(|(id, value)| (id.as_str(), value))
    }

    /// For a saved game: whether each Check that was attempted succeeded the last time, by id.
    pub fn saved_results(&self) -> impl Iterator<Item = (&str, bool)> {
        self.results.iter().map(|(id, succeeded)| (id.as_str(), *succeeded))
    }

    /// For a saved game: the ids of the Checks with a Check Lock.
    pub fn saved_locks(&self) -> impl Iterator<Item = &str> {
        self.locked.iter().map(String::as_str)
    }

    /// Whether a Check succeeded the last time. None when it was never attempted.
    pub fn result(&self, check_id: &str) -> Option<bool> {
        self.results.get(check_id).copied()
    }

    /// Whether a Check has a Check Lock, so that it can't be attempted.
    pub fn is_locked(&self, check_id: &str) -> bool {
        self.locked.contains(check_id)
    }

    pub fn set_locked(&mut self, check_id: &str, locked: bool) {
        if locked {
            self.locked.insert(check_id.to_string());
        } else {
            self.locked.remove(check_id);
        }
    }

    /// A Once Only Check that was attempted. Unlocking doesn't change that.
    fn is_used_up(&self, check: &Check) -> bool {
        check.once_only && self.results.contains_key(&check.id)
    }

    fn can_attempt(&self, check: &Check) -> bool {
        !self.is_locked(&check.id) && !self.is_used_up(check)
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
    fn mutate(&mut self, conversation: &Conversation, game: &Game, mutation: &Mutation) {
        let variable_id = match mutation {
            Mutation::Set { variable_id, .. } | Mutation::Increment { variable_id, .. } | Mutation::Toggle { variable_id } => variable_id,
            Mutation::Lock { check_id } | Mutation::Unlock { check_id } => {
                if conversation.check(check_id).is_some() {
                    self.set_locked(check_id, matches!(mutation, Mutation::Lock { .. }));
                }
                return;
            }
        };
        let Some(variable) = variable_id.as_deref().and_then(|id| game.variable(id)) else { return };
        let next = match (mutation, self.current(variable)) {
            (Mutation::Set { value, .. }, _) => value.clone(),
            (Mutation::Increment { value: Value::Number(by), .. }, Value::Number(current)) => Value::Number(current + by),
            (Mutation::Toggle { .. }, Value::Boolean(current)) => Value::Boolean(!current),
            _ => return,
        };
        let _ = self.set(variable, next);
    }
}

/// Where a Conversation is.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Place {
    Passage(Visit),
    End(Detours),
}

/// Being at a Passage, or on the way to it. What a choice or an answer leads to has to be settled
/// before it's looked at.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Visit {
    pub passage_id: String,
    /// Nothing is left to attempt before the game gets it.
    pub arrived: bool,
    /// Once it has: the Alternate that it arrived with, by id. None for the Passage's own text. It
    /// stays the same until the next visit, whatever changes.
    pub alternate: Option<String>,
    /// Until it has: the Passage that arrived before it, if one did.
    pub before: Option<String>,
    /// What that one arrived with.
    pub before_alternate: Option<String>,
    /// The Checks that led from there to here, in order. That can be an Active one, and then the
    /// own ones of Passages, of which all but the last failed.
    pub led_here: Vec<CheckResult>,
    /// The Passive ones of its Response Options that were attempted in this visit.
    pub tried: Vec<CheckResult>,
    /// It waits for the game to answer this one.
    pub asks: Option<Attempt>,
    /// The names of the Checks whose Check Lock kept their Passage from arriving. Only for telling a
    /// writer.
    pub skipped: Vec<String>,
}

/// What happened on the way to the end without the game being asked. Only for telling a writer.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Detours {
    pub skipped: Vec<String>,
    /// It ended because failure led round again.
    pub went_round: bool,
}

/// Why a Response Option can't be chosen.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Obstacle {
    /// The Condition isn't met.
    Condition,
    /// The Passive Check failed in this visit.
    Failed,
    /// The Check is Once Only, and was attempted before.
    UsedUp,
    /// The Check has a Check Lock.
    Locked,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckResult {
    pub check_id: String,
    pub succeeded: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Attempt {
    pub check_id: String,
    /// By selecting its Response Option, as opposed to a Passive one.
    pub chosen: bool,
}

impl Place {
    /// On the way to a Passage, without anything having led there.
    pub fn toward(passage_id: &str) -> Self {
        Place::Passage(Visit { passage_id: passage_id.to_string(), ..Visit::default() })
    }

    /// Leaves for another Passage, whatever was going on.
    pub fn going_to(&self, passage_id: &str) -> Self {
        match self {
            Place::Passage(visit) => visit.leading_to(Some(passage_id), vec![]),
            Place::End(_) => Place::toward(passage_id),
        }
    }

    /// The current one, which is the last that arrived while a Check comes before the next.
    pub fn passage_id(&self) -> Option<&str> {
        match self {
            Place::Passage(visit) if visit.asks.is_some() && !visit.arrived => visit.before.as_deref(),
            Place::Passage(visit) => Some(&visit.passage_id),
            Place::End(_) => None,
        }
    }
}

impl Visit {
    fn leading_to(&self, target_id: Option<&str>, led_here: Vec<CheckResult>) -> Place {
        let (before, before_alternate) = if self.arrived {
            (Some(self.passage_id.clone()), self.alternate.clone())
        } else {
            (self.before.clone(), self.before_alternate.clone())
        };
        target_id.map_or(Place::End(Detours::default()), |id| {
            Place::Passage(Visit { passage_id: id.to_string(), before, before_alternate, led_here, ..Visit::default() })
        })
    }
}

/// Where a Conversation starts: with the first Opening that can be used, or else at its Entry Point. To
/// be done after `Values::start`. What changes later doesn't change how it began.
pub fn begin(conversation: &Conversation, game: &Game, values: &Values) -> Place {
    let opening = conversation.openings.iter().find_map(|opening| {
        let target_id = opening.target_id.as_deref().filter(|id| conversation.passage(id).is_some())?;
        applies(&opening.condition, conversation, game, values).then_some(target_id)
    });
    Place::toward(opening.unwrap_or(&conversation.start_node_id))
}

/// Whether an Opening or an Alternate does. One without a Condition isn't finished, as it would leave
/// nothing for what comes after it.
fn applies(condition: &Option<Condition>, conversation: &Conversation, game: &Game, values: &Values) -> bool {
    condition.as_ref().is_some_and(|condition| condition.is_met(conversation, game, values))
}

/// How one of these Checks went, if it's among them.
fn result_in(results: &[CheckResult], check: &Check) -> Option<bool> {
    results.iter().find(|result| result.check_id == check.id).map(|result| result.succeeded)
}

/// Goes on for as long as that doesn't take the game: until it has to answer a Check, or the
/// Passage arrives. To be done whenever the place or a value changes, as Conditions decide whether a
/// Passive Check is attempted. What was asked already stays asked.
///
/// A Check with a Check Lock isn't attempted. A Passage's own then goes the way of failure.
///
/// On the way from one Passage to the next, each one's own Check fails at most once. Coming back
/// to it ends the Conversation, as it would otherwise go round and round.
pub fn settle(conversation: &Conversation, place: Place, game: &Game, values: &Values) -> Place {
    let Place::Passage(mut visit) = place else { return place };
    let mut passed_over: Vec<String> = vec![];
    loop {
        let Some(passage) = conversation.passage(&visit.passage_id) else {
            return Place::Passage(Visit { asks: None, ..visit });
        };
        if asked(passage, &visit, game).is_some() {
            return Place::Passage(visit);
        }
        visit.asks = None;

        let own = passage.check.as_ref().filter(|_| !visit.arrived);
        if let Some(check) = own {
            match result_in(&visit.led_here, check) {
                Some(true) => {}
                Some(false) => return Place::End(Detours { skipped: visit.skipped, went_round: true }),
                None => {
                    if values.can_attempt(check) {
                        visit.asks = Some(Attempt { check_id: check.id.clone(), chosen: false });
                        return Place::Passage(visit);
                    }
                    passed_over.push(passage.id.clone());
                    visit.skipped.push(check.name.clone());
                    match &check.failure_target_id {
                        Some(target) if !passed_over.contains(target) => visit.passage_id = target.clone(),
                        target => return Place::End(Detours { skipped: visit.skipped, went_round: target.is_some() }),
                    }
                    continue;
                }
            }
        }

        // Once its own Check has led on, nothing it has can be chosen, so its Checks aren't needed.
        let due = passage.options.iter().find_map(|option| {
            let check = option.check.as_ref().filter(|check| check.passive && values.can_attempt(check))?;
            (led_on(passage, &visit).is_none() && is_met(option, conversation, game, values) && result_in(&visit.tried, check).is_none()).then_some(check)
        });
        match due {
            Some(check) => visit.asks = Some(Attempt { check_id: check.id.clone(), chosen: false }),
            None if visit.arrived => {}
            None => {
                let alternate = passage.alternates.iter().find(|each| applies(&each.condition, conversation, game, values));
                visit.alternate = alternate.map(|alternate| alternate.id.clone());
                (visit.arrived, visit.before, visit.before_alternate) = (true, None, None);
            }
        }
        return Place::Passage(visit);
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Standing {
    /// Waits for a choice.
    Open,
    /// Another Passage comes next without a choice, as this one has no Response Options or its own Check
    /// succeeded and leads on. Its text is all there is to show, and the game goes on with `proceed`.
    Continue,
    /// Waits for the game to answer a Check. Nothing can be chosen until then.
    Waiting,
    /// Every Response Option is unavailable. The Conversation is still paused, and what happens next
    /// is up to the game.
    Stuck,
    /// What was chosen or how a Check went ended it, or the Passage has no Response Options and leads
    /// nowhere.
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
    /// None when it's available. The first of them, when there are several.
    pub obstacle: Option<Obstacle>,
    /// How its Passive Check went. None when it has none that was attempted in this visit.
    pub tried: Option<bool>,
}

/// A Check that the game has to answer.
#[derive(Clone, Copy, Debug)]
pub struct Asked<'a> {
    pub check: &'a Check,
    /// None when it has none, or when that doesn't exist.
    pub voice: Option<&'a Voice>,
    /// The Response Option that it belongs to. None when it's the Passage's own.
    pub option: Option<&'a ResponseOption>,
}

#[derive(Clone, Debug)]
pub struct Look<'a> {
    pub standing: Standing,
    /// None when it doesn't exist, and while a Check comes before the first one.
    pub passage: Option<&'a Passage>,
    /// The one that the Passage arrived with. None when that's its own text, also because the Alternate
    /// was deleted since.
    pub alternate: Option<&'a Alternate>,
    /// None while it waits.
    pub choices: Vec<Choice<'a>>,
    /// Only while it waits.
    pub asked: Option<Asked<'a>>,
}

impl<'a> Look<'a> {
    /// The line that the player gets.
    pub fn text(&self) -> Option<&'a str> {
        Some(self.alternate.map_or(&self.passage?.text, |alternate| &alternate.text))
    }
}

/// How a Conversation stands. It may have changed since it got to this place, as in a saved game, so
/// that has to be settled first.
pub fn look<'a>(conversation: &'a Conversation, place: &Place, game: &'a Game, values: &Values) -> Look<'a> {
    let nowhere = |standing| Look { standing, passage: None, alternate: None, choices: vec![], asked: None };
    let Place::Passage(visit) = place else { return nowhere(Standing::Ended) };
    let Some(passage) = conversation.passage(&visit.passage_id) else { return nowhere(Standing::Missing) };
    let alternate = |of: &'a Passage, id: &Option<String>| of.alternates.iter().find(|each| Some(&each.id) == id.as_ref());
    if let Some(asked) = asked(passage, visit, game) {
        let shown = place.passage_id().and_then(|id| conversation.passage(id));
        let arrived_with = if visit.arrived { &visit.alternate } else { &visit.before_alternate };
        let alternate = shown.and_then(|shown| alternate(shown, arrived_with));
        return Look { standing: Standing::Waiting, passage: shown, alternate, choices: vec![], asked: Some(asked) };
    }
    if visit.arrived && next(passage, visit).is_some() {
        return Look { standing: Standing::Continue, passage: Some(passage), alternate: alternate(passage, &visit.alternate), choices: vec![], asked: None };
    }
    let choices: Vec<Choice> = passage.options.iter().map(|option| choice(option, visit, conversation, game, values)).collect();
    let standing = if choices.is_empty() {
        Standing::Ended
    } else if choices.iter().any(|choice| choice.availability == Availability::Available) {
        Standing::Open
    } else {
        Standing::Stuck
    };
    Look { standing, passage: Some(passage), alternate: alternate(passage, &visit.alternate), choices, asked: None }
}

/// The success target of a Passage's own Check, if that succeeded and has one. It wins over the
/// Passage's Response Options, which are then never offered.
fn led_on<'a>(passage: &'a Passage, visit: &Visit) -> Option<&'a str> {
    let check = passage.check.as_ref().filter(|check| result_in(&visit.led_here, check) == Some(true))?;
    check.success_target_id.as_deref()
}

/// The Passage that comes after this one without a choice, if one does.
fn next<'a>(passage: &'a Passage, visit: &Visit) -> Option<&'a str> {
    led_on(passage, visit).or_else(|| passage.target_id.as_deref().filter(|_| passage.options.is_empty()))
}

/// None when it doesn't wait, and when the game can't be asked anymore because a writer deleted the
/// Check, or made it Active or Passive. It then goes on without it, and what was
/// chosen can be chosen again. A Check Lock comes too late for it.
fn asked<'a>(passage: &'a Passage, visit: &Visit, game: &'a Game) -> Option<Asked<'a>> {
    let Attempt { check_id, chosen } = visit.asks.as_ref()?;
    let own = passage.check.iter().filter(|_| !visit.arrived).map(|check| (check, None));
    let of_options = passage.options.iter().filter_map(|option| Some((option.check.as_ref()?, Some(option))));
    let (check, option) = own.chain(of_options.filter(|(check, _)| check.passive != *chosen)).find(|(check, _)| check.id == *check_id)?;
    Some(Asked { check, voice: check.voice_id.as_deref().and_then(|id| game.voice(id)), option })
}

fn is_met(option: &ResponseOption, conversation: &Conversation, game: &Game, values: &Values) -> bool {
    option.condition.as_ref().is_none_or(|condition| condition.is_met(conversation, game, values))
}

fn choice<'a>(option: &'a ResponseOption, visit: &Visit, conversation: &Conversation, game: &Game, values: &Values) -> Choice<'a> {
    let passive = option.check.as_ref().filter(|check| check.passive);
    let tried = passive.and_then(|check| result_in(&visit.tried, check));
    let obstacle = match &option.check {
        _ if !is_met(option, conversation, game, values) => Some(Obstacle::Condition),
        Some(check) if check.passive => match tried {
            // One that succeeded and got locked since doesn't take back what it made available.
            Some(true) => None,
            Some(false) => Some(Obstacle::Failed),
            // It would have been attempted before the Passage arrived.
            None if values.is_used_up(check) => Some(Obstacle::UsedUp),
            None => Some(Obstacle::Locked),
        },
        Some(check) if values.is_used_up(check) => Some(Obstacle::UsedUp),
        Some(check) => values.is_locked(&check.id).then_some(Obstacle::Locked),
        None => None,
    };
    let availability = match obstacle {
        None => Availability::Available,
        Some(_) if option.hide_when_unmet => Availability::Hidden,
        Some(_) => Availability::Locked,
    };
    Choice { option, availability, obstacle, tried }
}

/// Why something isn't possible.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Refusal {
    Unavailable,
    /// The Passage doesn't have this Response Option.
    Absent,
    /// Nothing can be chosen until the game has answered the Check.
    Waiting,
    /// It isn't waiting for this Check, or no longer.
    Unasked,
    /// No Passage comes next without a choice.
    NotContinuing,
}

/// What a choice or an answer leads to.
#[derive(Clone, Debug)]
pub struct Step {
    /// To send to the game, in order.
    pub emitted: Vec<Emitted>,
    /// Where to go once the game has had the Signals. To be settled then, as it may have changed values.
    pub to: Place,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Emitted {
    pub name: String,
    pub fields: Vec<(String, Value)>,
}

/// Selects a Response Option of the current Passage, which applies its State Mutations. With an Active
/// Check, the Conversation then waits.
pub fn choose(
    conversation: &Conversation,
    place: &Place,
    option_id: &str,
    game: &Game,
    values: &mut Values,
) -> Result<Step, Refusal> {
    let Look { standing, choices, .. } = look(conversation, place, game, values);
    if standing == Standing::Waiting {
        return Err(Refusal::Waiting);
    }
    let Place::Passage(visit) = place else { return Err(Refusal::Absent) };
    let choice = choices.iter().find(|choice| choice.option.id == option_id).ok_or(Refusal::Absent)?;
    if choice.availability != Availability::Available {
        return Err(Refusal::Unavailable);
    }
    let ResponseOption { mutations, signals, check, target_id, .. } = choice.option;
    let to = match check.as_ref().filter(|check| !check.passive) {
        Some(check) => Place::Passage(Visit { asks: Some(Attempt { check_id: check.id.clone(), chosen: true }), ..visit.clone() }),
        None => visit.leading_to(target_id.as_deref(), vec![]),
    };
    Ok(take(mutations, signals, to, conversation, game, values))
}

/// Goes on to the Passage that comes next without a choice, once the game has shown the text of this
/// one. Nothing is changed for it, as the outcome of its own Check was applied when that was answered.
pub fn proceed(conversation: &Conversation, place: &Place, game: &Game, values: &Values) -> Result<Step, Refusal> {
    let Look { standing, passage, .. } = look(conversation, place, game, values);
    if standing == Standing::Waiting {
        return Err(Refusal::Waiting);
    }
    let (Standing::Continue, Some(passage), Place::Passage(visit)) = (standing, passage, place) else {
        return Err(Refusal::NotContinuing);
    };
    // Only its own Check can have led on from here. What led to this Passage is over once it arrived,
    // so that a Check that failed on the way here can be attempted again.
    let led_on = led_on(passage, visit).and(passage.check.as_ref()).map(|check| CheckResult { check_id: check.id.clone(), succeeded: true });
    Ok(Step { emitted: vec![], to: visit.leading_to(next(passage, visit), led_on.into_iter().collect()) })
}

/// Says how the Check went that the Conversation waits for.
pub fn answer(
    conversation: &Conversation,
    place: &Place,
    check_id: &str,
    succeeded: bool,
    game: &Game,
    values: &mut Values,
) -> Result<Step, Refusal> {
    let asked = look(conversation, place, game, values).asked.filter(|asked| asked.check.id == check_id);
    let (Some(Asked { check, option, .. }), Place::Passage(visit)) = (asked, place) else { return Err(Refusal::Unasked) };
    values.results.insert(check.id.clone(), succeeded);
    let outcome = if succeeded { &check.success } else { &check.failure };
    let with = |results: &[CheckResult]| [results, &[CheckResult { check_id: check.id.clone(), succeeded }]].concat();
    let to = match option {
        Some(_) if check.passive => Place::Passage(Visit { tried: with(&visit.tried), asks: None, ..visit.clone() }),
        Some(option) => {
            let target_id = if succeeded { &option.target_id } else { &check.failure_target_id };
            visit.leading_to(target_id.as_deref(), with(&[]))
        }
        None if succeeded => Place::Passage(Visit { led_here: with(&visit.led_here), asks: None, ..visit.clone() }),
        None => match visit.leading_to(check.failure_target_id.as_deref(), with(&visit.led_here)) {
            // Still on the way.
            Place::Passage(next) => Place::Passage(Visit { skipped: visit.skipped.clone(), ..next }),
            Place::End(_) => Place::End(Detours { skipped: visit.skipped.clone(), went_round: false }),
        },
    };
    Ok(take(&outcome.mutations, &outcome.signals, to, conversation, game, values))
}

fn take(
    mutations: &[Mutation],
    signals: &[Signal],
    to: Place,
    conversation: &Conversation,
    game: &Game,
    values: &mut Values,
) -> Step {
    for mutation in mutations {
        values.mutate(conversation, game, mutation);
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
