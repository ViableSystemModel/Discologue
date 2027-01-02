use std::collections::{BTreeMap, BTreeSet, HashMap};

use serde::{Deserialize, Serialize};

use crate::{AfterLast, Check, Content, Conversation, Mutation, Node, Options, Passage, ResponseOption, Scope, Signal, StateVariable, Target, Value, Voice};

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

    /// Nodes may still have one that was deleted.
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

/// The values of State Variables in a playthrough, the latest results and the Check Locks of Checks, and
/// how far Sequences are, which all its Conversations share. Begins with every value at its default.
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
    /// How often each Sequence was reached, by id.
    visits: BTreeMap<String, u32>,
}

impl Values {
    /// As they were in a saved game. The State Variables may have changed since.
    pub fn restore(
        set: impl IntoIterator<Item = (String, Value)>,
        results: impl IntoIterator<Item = (String, bool)>,
        locked: impl IntoIterator<Item = String>,
        visits: impl IntoIterator<Item = (String, u32)>,
    ) -> Self {
        Values {
            set: set.into_iter().collect(),
            results: results.into_iter().collect(),
            locked: locked.into_iter().collect(),
            visits: visits.into_iter().collect(),
        }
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

    /// For a saved game: how often each Sequence was reached, by id.
    pub fn saved_visits(&self) -> impl Iterator<Item = (&str, u32)> {
        self.visits.iter().map(|(id, count)| (id.as_str(), *count))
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
    fn is_used_up(&self, id: &str, check: &Check) -> bool {
        check.once_only && self.results.contains_key(id)
    }

    fn can_attempt(&self, id: &str, check: &Check) -> bool {
        !self.is_locked(id) && !self.is_used_up(id, check)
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

    /// Whenever a Conversation starts, before its first Node.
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

/// Where a Conversation is, and how it got there.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Place {
    pub spot: Spot,
    /// The Passage that arrived last, which the player still sees at Options and Checks. None before the
    /// first, and once the Conversation has ended.
    pub line: Option<String>,
    /// The Checks that were answered since the last Passage or Options, in order.
    pub led_here: Vec<CheckResult>,
    /// The Nodes that it went through by itself since then. Coming back to one ends the Conversation, as
    /// it would otherwise go round and round.
    pub passed: Vec<String>,
    /// It went on from the line before the player has read it, to bring along what comes with it.
    pub is_ahead: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Spot {
    /// On its way. To `advance` from, until it's somewhere else.
    Toward { target: Target },
    /// Paused at a Passage, Options or a Check. It may have been deleted since.
    At { node_id: String },
    /// Paused at the line, and already further on than that. What's next has to wait until the player has read it.
    Held {
        target: Target,
        /// Of a Check that was answered on the way, and that leads to what's next.
        result: Option<CheckResult>,
    },
    /// Only for telling a writer: whether it ended because it came round without a pause.
    End { went_round: bool },
}

impl Default for Spot {
    fn default() -> Self {
        Spot::End { went_round: false }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckResult {
    pub check_id: String,
    pub succeeded: bool,
}

/// Why a Response Option can't be chosen.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Obstacle {
    /// Its Condition isn't met.
    Condition,
    /// The Check it leads to is Once Only, and was attempted before.
    UsedUp,
    /// The Check it leads to has a Check Lock.
    Locked,
}

impl Place {
    /// Leaves for another Node, whatever was going on.
    pub fn going_to(&self, node_id: &str) -> Self {
        self.leaving_for(Some(node_id.to_string()))
    }

    pub fn is_on_its_way(&self) -> bool {
        matches!(self.spot, Spot::Toward { .. })
    }

    fn leaving_for(&self, target: Target) -> Self {
        Place { spot: Spot::Toward { target }, line: self.line.clone(), ..Place::default() }
    }

    fn node_id(&self) -> Option<&str> {
        if let Spot::At { node_id } = &self.spot { Some(node_id) } else { None }
    }
}

/// Where a Conversation begins. To be done after `Values::start`.
pub fn begin(conversation: &Conversation) -> Place {
    Place::default().leaving_for(conversation.start.clone())
}

/// What a step does to get to another place.
#[derive(Clone, Debug)]
pub struct Step {
    /// To send to the game, in order.
    pub emitted: Vec<Emitted>,
    /// The Nodes that it went through, each with the outlet that it left by. Only for telling a writer.
    pub ways: Vec<Way>,
    /// When it got to a Passage: how many of `ways` came before that.
    pub line_after: Option<usize>,
    /// It may still be on its way, as the game has to get the Signals first.
    pub to: Place,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Emitted {
    pub name: String,
    pub fields: Vec<(String, Value)>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Way {
    pub node_id: String,
    /// The id of a case or turn, or the name of the field that has the target.
    pub outlet: String,
}

/// Goes on until the player has something to read or choose, the game has to answer a Check, or the
/// Conversation ends. It also stops, to be called again, once there are Signals to send: a game may
/// change values when it gets them, which decides where a Branch goes. Does nothing when it isn't on its
/// way.
pub fn advance(conversation: &Conversation, place: Place, game: &Game, values: &mut Values) -> Step {
    let mut step = Step { emitted: vec![], ways: vec![], line_after: None, to: place };
    while let Spot::Toward { target } = step.to.spot.clone() {
        let to = &mut step.to;
        let node = target.as_deref().and_then(|id| conversation.node(id));
        // What was to come along with the line may no longer do so, after what the game did when it got a
        // Signal. The player has to read the line first then.
        if to.is_ahead && !node.is_some_and(|node| comes_along(node, values) && !to.passed.contains(&node.id)) {
            (to.spot, to.passed, to.is_ahead) = (Spot::Held { target, result: None }, vec![], false);
            break;
        }
        let Some(id) = target else {
            step.to = Place::default();
            break;
        };
        let at = Spot::At { node_id: id.clone() };
        // One that doesn't exist is somewhere to be too: what happens then is up to the game.
        let Some(Node { content, .. }) = node else {
            to.spot = at;
            break;
        };
        match content {
            Content::Passage(passage) => {
                (step.line_after, to.line, to.passed) = (Some(step.ways.len()), Some(id), vec![]);
                to.is_ahead = brings_more(conversation, passage, game, values);
                to.spot = if to.is_ahead { Spot::Toward { target: passage.next.clone() } } else { at };
                continue;
            }
            Content::Options(_) => {
                (to.spot, to.passed, to.is_ahead) = (at, vec![], false);
                break;
            }
            _ => {}
        }
        if to.passed.contains(&id) {
            step.to = Place { spot: Spot::End { went_round: true }, ..Place::default() };
            break;
        }
        to.passed.push(id.clone());
        let Some((outlet, next)) = go_through(conversation, &id, content, game, values) else {
            to.spot = at;
            break;
        };
        step.ways.push(Way { node_id: id, outlet });
        to.spot = Spot::Toward { target: next };
        if let Content::Effect(effect) = content {
            step.emitted = effect.signals.iter().filter_map(emit).collect();
            if !step.emitted.is_empty() {
                break;
            }
        }
    }
    step
}

/// Does what a Node does by itself. Gives the outlet that it leaves by, and where that leads. None for one that
/// the player or the game has to do something with.
fn go_through(conversation: &Conversation, id: &str, content: &Content, game: &Game, values: &mut Values) -> Option<(String, Target)> {
    let (outlet, next): (&str, &Target) = match content {
        Content::Passage(_) | Content::Options(_) => return None,
        Content::Check(check) if values.can_attempt(id, check) => return None,
        Content::Check(check) => ("failure", &check.failure),
        Content::Branch(branch) => {
            // One without a Condition isn't finished, as it would leave nothing for what comes after it.
            let met = branch.cases.iter().find(|case| {
                case.condition.as_ref().is_some_and(|condition| condition.is_met(conversation, game, values))
            });
            met.map_or(("otherwise", &branch.otherwise), |case| (&case.id, &case.next))
        }
        Content::Sequence(sequence) => {
            let count = values.visits.entry(id.to_string()).or_default();
            let (reached, turns) = (*count as usize, sequence.turns.len());
            *count = count.saturating_add(1);
            let turn = match sequence.after {
                AfterLast::Stay => sequence.turns.get(reached).or(sequence.turns.last()),
                AfterLast::Loop => reached.checked_rem(turns).map(|turn| &sequence.turns[turn]),
            };
            turn.map_or(("next", &None), |turn| (&turn.id, &turn.next))
        }
        Content::Effect(effect) => {
            effect.mutations.iter().for_each(|mutation| values.mutate(conversation, game, mutation));
            ("next", &effect.next)
        }
    };
    Some((outlet.to_string(), next.clone()))
}

/// Whether this can happen before the player has read the line before it, as it says nothing new.
fn comes_along(node: &Node, values: &Values) -> bool {
    match &node.content {
        Content::Passage(_) => false,
        Content::Check(check) => check.secret || !values.can_attempt(&node.id, check),
        _ => true,
    }
}

/// Whether a line comes together with what's further on than right after it. Otherwise the player would
/// have to go on for nothing, before the same line gets its Response Options or turns out to be the last. That
/// would also give away a secret Check. So this is about what happens when those fail. What Effects do at the
/// end is probably meant for after the line, so that waits.
fn brings_more(conversation: &Conversation, passage: &Passage, game: &Game, values: &Values) -> bool {
    let mut values = values.clone();
    let mut passed: Vec<&str> = vec![];
    let mut has_effects = false;
    let mut next = passage.next.clone();
    while let Some(id) = next {
        let Some(node) = conversation.node(&id).filter(|node| comes_along(node, &values) && !passed.contains(&node.id.as_str())) else {
            return false;
        };
        // Right after the line, they're there without going anywhere.
        if matches!(node.content, Content::Options(_)) {
            return !passed.is_empty();
        }
        passed.push(&node.id);
        has_effects |= matches!(node.content, Content::Effect(_));
        next = match (go_through(conversation, &node.id, &node.content, game, &mut values), &node.content) {
            (Some((_, next)), _) => next,
            (None, Content::Check(check)) => {
                values.results.insert(id, false);
                check.failure.clone()
            }
            (None, _) => return false,
        };
    }
    !passed.is_empty() && !has_effects
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Standing {
    /// On its way. To `advance` from first.
    Leaving,
    /// Waits for a choice.
    Open,
    /// There's only the line to read, and something comes after it. The game goes on with `proceed`.
    Continue,
    /// Waits for the game to answer a Check. Nothing can be chosen until then.
    Waiting,
    /// Every Response Option is unavailable. The Conversation is still paused, and what happens next
    /// is up to the game.
    Stuck,
    /// What was chosen or how a Check went ended it, or nothing comes after the current line.
    Ended,
    /// What it's at was deleted, or never existed.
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
    /// What choosing it attempts.
    pub check: Option<Asked<'a>>,
}

/// A Check, for the game.
#[derive(Clone, Copy, Debug)]
pub struct Asked<'a> {
    pub id: &'a str,
    pub check: &'a Check,
    /// None when it has none, or when that doesn't exist.
    pub voice: Option<&'a Voice>,
}

/// A Passage, and the Node that it is.
#[derive(Clone, Copy, Debug)]
pub struct Line<'a> {
    pub node: &'a Node,
    pub passage: &'a Passage,
}

#[derive(Clone, Debug)]
pub struct Look<'a> {
    pub standing: Standing,
    /// What was said last. None before the first, once it has ended, and when it was deleted since.
    pub line: Option<Line<'a>>,
    /// The id of the Options that the choices are from. Those right after a line come with it.
    pub options_id: Option<&'a str>,
    pub choices: Vec<Choice<'a>>,
    /// Only while it waits.
    pub asked: Option<Asked<'a>>,
}

/// How a Conversation stands.
pub fn look<'a>(conversation: &'a Conversation, place: &Place, game: &'a Game, values: &Values) -> Look<'a> {
    let line = place.line.as_deref().and_then(|id| conversation.node(id)).and_then(|node| match &node.content {
        Content::Passage(passage) => Some(Line { node, passage }),
        _ => None,
    });
    let nothing = |standing| Look { standing, line, options_id: None, choices: vec![], asked: None };
    let at = match &place.spot {
        Spot::Toward { .. } => return nothing(Standing::Leaving),
        Spot::End { .. } | Spot::Held { target: None, .. } => return nothing(Standing::Ended),
        Spot::Held { .. } => return nothing(Standing::Continue),
        Spot::At { node_id } => conversation.node(node_id),
    };
    let options = match at.map(|node| (node, &node.content)) {
        Some((node, Content::Options(options))) => Some((node, options)),
        Some((_, Content::Passage(passage))) => match &passage.next {
            None => return nothing(Standing::Ended),
            Some(next) => match conversation.node(next) {
                Some(node @ Node { content: Content::Options(options), .. }) => Some((node, options)),
                _ => return nothing(Standing::Continue),
            },
        },
        Some((node, Content::Check(check))) => {
            return Look { asked: Some(Asked::new(node, check, game)), ..nothing(Standing::Waiting) };
        }
        _ => None,
    };
    let Some((node, Options { options })) = options else { return nothing(Standing::Missing) };
    let choices: Vec<Choice> = options.iter().map(|option| choice(option, conversation, game, values)).collect();
    let any = choices.iter().any(|choice| choice.availability == Availability::Available);
    let standing = if any { Standing::Open } else { Standing::Stuck };
    Look { options_id: Some(&node.id), choices, ..nothing(standing) }
}

impl<'a> Asked<'a> {
    /// One that was asked before. None when it was deleted since.
    pub fn find(conversation: &'a Conversation, id: &str, game: &'a Game) -> Option<Self> {
        conversation.checks().find(|(node, _)| node.id == id).map(|(node, check)| Asked::new(node, check, game))
    }

    fn new(node: &'a Node, check: &'a Check, game: &'a Game) -> Self {
        Asked { id: &node.id, check, voice: check.voice_id.as_deref().and_then(|id| game.voice(id)) }
    }
}

fn choice<'a>(option: &'a ResponseOption, conversation: &'a Conversation, game: &'a Game, values: &Values) -> Choice<'a> {
    let behind = check_behind(option, conversation, values);
    let met = option.condition.as_ref().is_none_or(|condition| condition.is_met(conversation, game, values));
    let obstacle = match behind {
        _ if !met => Some(Obstacle::Condition),
        Some((node, check, _)) if values.is_used_up(&node.id, check) => Some(Obstacle::UsedUp),
        Some((_, _, true)) => Some(Obstacle::Locked),
        _ => None,
    };
    let availability = match obstacle {
        None => Availability::Available,
        Some(_) if option.hide_when_unmet => Availability::Hidden,
        Some(_) => Availability::Locked,
    };
    Choice { option, availability, obstacle, check: behind.map(|(node, check, _)| Asked::new(node, check, game)) }
}

/// The Check that choosing this attempts, past any Effects on the way to it, and whether it's locked by
/// the time it's reached. None for a secret one, as anything that depends on it would give it away.
fn check_behind<'a>(option: &ResponseOption, conversation: &'a Conversation, values: &Values) -> Option<(&'a Node, &'a Check, bool)> {
    let mut passed: Vec<&Node> = vec![];
    let mut mutations: Vec<&Mutation> = vec![];
    let mut next = &option.next;
    loop {
        let node = conversation.node(next.as_deref()?)?;
        match &node.content {
            Content::Check(check) if !check.secret => {
                let changed = mutations.iter().rev().find_map(|mutation| match mutation {
                    Mutation::Lock { check_id } if *check_id == node.id => Some(true),
                    Mutation::Unlock { check_id } if *check_id == node.id => Some(false),
                    _ => None,
                });
                return Some((node, check, changed.unwrap_or_else(|| values.is_locked(&node.id))));
            }
            Content::Effect(effect) if !passed.iter().any(|each| each.id == node.id) => {
                passed.push(node);
                mutations.extend(&effect.mutations);
                next = &effect.next;
            }
            _ => return None,
        }
    }
}

/// Why something isn't possible.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Refusal {
    Unavailable,
    /// The current Options don't have this one, or there are none.
    Absent,
    /// Nothing can be chosen until the game has answered the Check.
    Waiting,
    /// It isn't waiting for this Check, or no longer.
    Unasked,
    /// There's something to choose, or nothing comes next.
    NotContinuing,
}

/// Selects a Response Option. Gives the place to `advance` from.
pub fn choose(conversation: &Conversation, place: &Place, option_id: &str, game: &Game, values: &Values) -> Result<Place, Refusal> {
    let Look { standing, choices, .. } = look(conversation, place, game, values);
    if standing == Standing::Waiting {
        return Err(Refusal::Waiting);
    }
    let choice = choices.iter().find(|choice| choice.option.id == option_id).ok_or(Refusal::Absent)?;
    if choice.availability != Availability::Available {
        return Err(Refusal::Unavailable);
    }
    Ok(place.leaving_for(choice.option.next.clone()))
}

/// Goes on from a line that has nothing to choose, once the game has shown it. Gives the place to
/// `advance` from.
pub fn proceed(conversation: &Conversation, place: &Place, game: &Game, values: &Values) -> Result<Place, Refusal> {
    if let Spot::Held { target: target @ Some(_), result } = &place.spot {
        return Ok(Place { led_here: result.iter().cloned().collect(), ..place.leaving_for(target.clone()) });
    }
    match look(conversation, place, game, values) {
        Look { standing: Standing::Waiting, .. } => Err(Refusal::Waiting),
        Look { standing: Standing::Continue, line: Some(Line { passage, .. }), .. } => Ok(place.leaving_for(passage.next.clone())),
        _ => Err(Refusal::NotContinuing),
    }
}

/// Says how the Check went that the Conversation waits for. Gives the place to `advance` from.
pub fn answer(conversation: &Conversation, place: &Place, check_id: &str, succeeded: bool, values: &mut Values) -> Result<Place, Refusal> {
    let check = place.node_id().filter(|id| *id == check_id).and_then(|id| conversation.check(id)).ok_or(Refusal::Unasked)?;
    values.results.insert(check_id.to_string(), succeeded);
    let target = if succeeded { &check.success } else { &check.failure };
    let is_noticed = succeeded || !check.secret;
    let result = is_noticed.then(|| CheckResult { check_id: check_id.to_string(), succeeded });
    if place.is_ahead && result.is_some() {
        let spot = Spot::Held { target: target.clone(), result };
        return Ok(Place { spot, line: place.line.clone(), led_here: place.led_here.clone(), ..Place::default() });
    }
    Ok(Place {
        spot: Spot::Toward { target: target.clone() },
        line: place.line.clone(),
        led_here: place.led_here.iter().cloned().chain(result).collect(),
        passed: place.passed.clone(),
        is_ahead: place.is_ahead,
    })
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
