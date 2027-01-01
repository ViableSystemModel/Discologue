use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Arc;

use discologue_rules::{CheckResult, Conversation, Game, Place, Spot, Value, Values, begin};
use godot::global::{push_error, push_warning};
use godot::prelude::*;

use crate::check::DiscoCheck;
use crate::conversation::{self, DiscoConversation};
use crate::run::DiscoRun;
use crate::variant::{from_variant, to_dictionary, to_variant};

const SAVE_VERSION: i64 = 3;

/// Plays Conversations, and holds the values of State Variables, the latest results and the Check
/// Locks of Checks, and how far Sequences are, for the whole playthrough.
/// `DiscoState` has the ids of those, and of Conversations and Voices.
#[derive(GodotClass)]
#[class(singleton, init, base=Object)]
pub struct Discologue {
    /// None until something needs it.
    library: Option<Library>,
    values: Values,
    /// How many times another began, by a reset or by loading a saved game.
    playthrough: u64,
    /// Those that haven't ended, in the order they started.
    runs: Vec<Gd<DiscoRun>>,
    base: Base<Object>,
}

/// The Conversations of the project, and what they share.
#[derive(Default)]
struct Library {
    game: Game,
    /// By id.
    conversations: BTreeMap<String, Gd<DiscoConversation>>,
    /// Those of every Conversation, by id.
    checks: HashMap<String, Listed>,
}

/// What a Check belongs to.
struct Listed {
    conversation_id: String,
    voice_id: Option<String>,
    once_only: bool,
}

#[godot_api]
impl Discologue {
    /// A Conversation started, or goes on from a saved game. What's first in it comes later, so
    /// there's time to connect to the signals of `run`.
    #[signal]
    pub fn conversation_started(run: Gd<DiscoRun>);

    /// The Conversation got to an Effect with a Signal. It goes on once every function connected to this
    /// has returned.
    #[signal]
    pub fn signal_emitted(name: GString, fields: VarDictionary, run: Gd<DiscoRun>);

    /// The Conversation got to a Check, or a saved game waits for one. It waits until the game calls `answer()` on it,
    /// now or later. A game that has Checks has to connect to this. If it does so only after
    /// loading a saved game, it may be too late for the one that's waited for, which is the run's
    /// `check`.
    #[signal]
    pub fn check_attempted(check: Gd<DiscoCheck>);

    /// By an Effect, by game code, or by loading a saved game.
    #[signal]
    pub fn value_changed(state_variable: GString, value: Variant);

    /// Starts a Conversation. What's first in it comes at the end of the frame, and depends on the values
    /// at that time. Several can go on at once, but the same one can't twice, and gives null.
    #[func(gd_self)]
    pub fn start(mut this: Gd<Self>, conversation: Option<Gd<DiscoConversation>>) -> Option<Gd<DiscoRun>> {
        let Some(conversation) = conversation else {
            push_error(&["There's no Conversation to start.".to_variant()]);
            return None;
        };
        let content = conversation.bind().content.clone();
        let Some(content) = content else {
            push_error(&["This Conversation is empty. Load one from a .disco file.".to_variant()]);
            return None;
        };
        let is_going_on = |this: &Gd<Self>| {
            let found = this.bind().run_of(&content.id).is_some();
            if found {
                push_error(&[format!("The Conversation \"{}\" is already going on.", content.identifier).to_variant()]);
            }
            found
        };
        if is_going_on(&this) {
            return None;
        }
        this.bind_mut().library().add(&conversation, &content);
        Self::change(&mut this, |_, values| values.start(&content));
        // The game may have started it itself when it heard of a value that Auto-reset put back.
        if is_going_on(&this) {
            return None;
        }
        let at = begin(&content);
        Some(Self::begin(&mut this, conversation, content, at, false))
    }

    /// The one for a Conversation that's going on, or null.
    #[func(gd_self)]
    pub fn get_run(this: Gd<Self>, conversation: Option<Gd<DiscoConversation>>) -> Option<Gd<DiscoRun>> {
        let content = conversation?.bind().content.clone()?;
        this.bind().run_of(&content.id)
    }

    /// Every Conversation that's going on.
    #[func]
    pub fn get_runs(&self) -> Array<Gd<DiscoRun>> {
        self.runs.iter().cloned().collect()
    }

    /// The current value of a State Variable: a bool, a float or a String. It doesn't matter whether
    /// the Conversation it belongs to is going on.
    #[func]
    pub fn get_value(&mut self, state_variable: GString) -> Variant {
        let id = state_variable.to_string();
        self.with_values(|game, values| match game.variable(&id) {
            Some(variable) => to_variant(values.current(variable)),
            None => {
                refuse_unknown("State Variable", &id);
                Variant::nil()
            }
        })
    }

    /// Gives false, and changes nothing, when the State Variable can't have the value.
    #[func(gd_self)]
    pub fn set_value(mut this: Gd<Self>, state_variable: GString, value: Variant) -> bool {
        let set = Self::change(&mut this, |game, values| {
            let id = state_variable.to_string();
            let variable = game.variable(&id).ok_or_else(|| unknown("State Variable", &id))?;
            let fits = from_variant(&value).is_some_and(|value| values.set(variable, value));
            fits.then_some(()).ok_or_else(|| format!("The State Variable \"{}\" can't be {}.", variable.name, quote(&value)))
        });
        if let Err(error) = &set {
            push_error(&[error.to_variant()]);
        }
        set.is_ok()
    }

    /// Whether a Check succeeded the last time, by id: true or false, and null when it was never
    /// attempted.
    #[func]
    pub fn get_check_result(&mut self, check: GString) -> Variant {
        let id = check.to_string();
        if !self.library().checks.contains_key(&id) {
            refuse_unknown("Check", &id);
            return Variant::nil();
        }
        self.values.result(&id).map(|succeeded| succeeded.to_variant()).unwrap_or_default()
    }

    /// Whether a Check can't be attempted, by id: it has a Check Lock, or it's Once Only and was
    /// attempted before.
    #[func]
    pub fn is_check_locked(&mut self, check: GString) -> bool {
        let id = check.to_string();
        let Some(once_only) = self.library().checks.get(&id).map(|check| check.once_only) else {
            return refuse_unknown("Check", &id);
        };
        self.values.is_locked(&id) || once_only && self.values.result(&id).is_some()
    }

    /// Gives a Check a Check Lock, by id, so that it can't be attempted until it's unlocked. The
    /// Conversation it belongs to doesn't have to be going on. One that waits for its answer still
    /// takes it. Gives false when there's no such Check.
    #[func(gd_self)]
    pub fn lock_check(mut this: Gd<Self>, check: GString) -> bool {
        Self::set_locked(&mut this, &check, true)
    }

    /// Takes away the Check Lock of a Check, by id. One that's Once Only still can't be attempted
    /// again. Gives false when there's no such Check.
    #[func(gd_self)]
    pub fn unlock_check(mut this: Gd<Self>, check: GString) -> bool {
        Self::set_locked(&mut this, &check, false)
    }

    /// Locks every Check in the project's Conversations, as `lock_check()` does.
    #[func(gd_self)]
    pub fn lock_all_checks(mut this: Gd<Self>) {
        Self::set_locks(&mut this, true, |_| true);
    }

    /// Unlocks every Check in the project's Conversations, also those that weren't locked together.
    #[func(gd_self)]
    pub fn unlock_all_checks(mut this: Gd<Self>) {
        Self::set_locks(&mut this, false, |_| true);
    }

    /// Locks every Check of a Conversation, by the id of that. Gives false when there's no such
    /// Conversation.
    #[func(gd_self)]
    pub fn lock_checks_in(mut this: Gd<Self>, conversation: GString) -> bool {
        Self::set_locks_in(&mut this, &conversation, true)
    }

    /// Unlocks every Check of a Conversation, by the id of that. Gives false when there's no such
    /// Conversation.
    #[func(gd_self)]
    pub fn unlock_checks_in(mut this: Gd<Self>, conversation: GString) -> bool {
        Self::set_locks_in(&mut this, &conversation, false)
    }

    /// Locks every Check with this Voice, in all Conversations, by the id of the Voice.
    /// Gives false when there's no such Voice.
    #[func(gd_self)]
    pub fn lock_checks_of(mut this: Gd<Self>, voice_id: GString) -> bool {
        Self::set_locks_of(&mut this, &voice_id, true)
    }

    /// Unlocks every Check with this Voice, in all Conversations, by the id of the Voice.
    /// Gives false when there's no such Voice.
    #[func(gd_self)]
    pub fn unlock_checks_of(mut this: Gd<Self>, voice_id: GString) -> bool {
        Self::set_locks_of(&mut this, &voice_id, false)
    }

    /// For a new playthrough: ends every Conversation, also those that the game starts when it hears of
    /// that, puts every value back at its default, forgets how Checks went, and unlocks them all.
    #[func(gd_self)]
    pub fn reset(mut this: Gd<Self>) {
        Self::replace(&mut this, Values::default());
    }

    /// Everything a saved game needs to go on from here: values, how Checks went, which are
    /// locked, how far Sequences are, and where each Conversation is. It can go in any kind of file,
    /// including JSON.
    #[func]
    pub fn save_data(&self) -> VarDictionary {
        let values = to_dictionary(self.values.saved());
        let mut conversations = VarDictionary::new();
        for run in &self.runs {
            let run = run.bind();
            if let Some(place) = save_place(run.place()) {
                conversations.set(run.content().id.as_str(), &place);
            }
        }
        let results: VarDictionary =
            self.values.saved_results().map(|(id, succeeded)| (GString::from(id).to_variant(), succeeded.to_variant())).collect();
        let visits: VarDictionary =
            self.values.saved_visits().map(|(id, count)| (GString::from(id).to_variant(), count.to_variant())).collect();
        // Of any type, like what comes out of JSON.
        let locked: VarArray = self.values.saved_locks().map(|id| GString::from(id).to_variant()).collect();
        vdict! {
            "version" => SAVE_VERSION,
            "values" => &values.to_variant(),
            "check_results" => &results.to_variant(),
            "locked_checks" => &locked.to_variant(),
            "visits" => &visits.to_variant(),
            "conversations" => &conversations.to_variant(),
        }
    }

    /// Goes back to what `save_data()` gave. Ends the Conversations that are going on, as `reset()`
    /// does, and starts those of the saved game. Gives false, and changes nothing, when the data isn't from there.
    #[func(gd_self)]
    pub fn load_data(mut this: Gd<Self>, data: VarDictionary) -> bool {
        let Some((values, places)) = parse(&data) else {
            push_error(&["This isn't a saved game that this version of the Discologue plugin can load.".to_variant()]);
            return false;
        };
        let playthrough = Self::replace(&mut this, values);
        for (id, place) in places {
            // The game may have started it when it heard of a value. The saved one counts.
            Self::end_all(&mut this, playthrough, |run| run.content().id == id);
            // Whatever the game hears of, it may begin yet another playthrough.
            if this.bind().playthrough != playthrough {
                break;
            }
            let found = this.bind_mut().library().conversations.get(&id).cloned();
            let content = found.as_ref().and_then(|conversation| conversation.bind().content.clone());
            match (found, content) {
                (Some(conversation), Some(content)) => {
                    Self::begin(&mut this, conversation, content, place, true);
                }
                _ => push_warning(&["The saved game was in a Conversation that no longer exists.".to_variant()]),
            }
        }
        true
    }
}

impl Discologue {
    pub fn with_values<T>(&mut self, look: impl FnOnce(&Game, &Values) -> T) -> T {
        self.library();
        let Discologue { library, values, .. } = self;
        look(&library.as_ref().expect("just loaded").game, values)
    }

    /// Changes values, results or Check Locks, then tells the game what became of them.
    pub fn change<T>(this: &mut Gd<Self>, change: impl FnOnce(&Game, &mut Values) -> T) -> T {
        let (result, changed, matters, runs) = {
            let mut me = this.bind_mut();
            me.library();
            let Discologue { library, values, runs, .. } = &mut *me;
            let game = &library.as_ref().expect("just loaded").game;
            let before = values.clone();
            let result = change(game, values);
            let mut changed: Vec<(String, Value)> = game
                .variables()
                .filter(|variable| before.current(variable) != values.current(variable))
                .map(|variable| (variable.id.clone(), values.current(variable).clone()))
                .collect();
            changed.sort_by(|(one, _), (other, _)| one.cmp(other));
            // How a Check went, or a Check Lock, can change what's available too.
            (result, changed, before != *values, runs.clone())
        };
        // All of them before the game hears of anything, so whatever it looks at then is up to date.
        if matters {
            for run in &runs {
                run.clone().bind_mut().update();
            }
        }
        for (id, value) in &changed {
            // When it heard of another, the game may have changed this one again, and heard of that.
            let is_current = this.bind_mut().with_values(|game, values| game.variable(id).is_some_and(|variable| values.current(variable) == value));
            if is_current {
                this.signals().value_changed().emit(&GString::from(id), &to_variant(value));
            }
        }
        if matters {
            for mut run in runs {
                DiscoRun::announce_update(&mut run);
            }
        }
        result
    }

    pub fn ask(check: &Gd<DiscoCheck>, was_loaded: bool) {
        let this = Discologue::singleton();
        // After loading, the game may still be changing scenes, and look at the run's check later. If it
        // doesn't handle any, it was told so before it saved.
        if !was_loaded && this.get_signal_connection_list("check_attempted").is_empty() {
            let name = check.bind().name();
            push_error(&[format!(
                "The Conversation waits for the Check \"{name}\", but nothing in the game decides those. Connect a function to \
                 Discologue.check_attempted, and call answer(true) or answer(false) on the check it gets."
            )
            .to_variant()]);
        }
        this.signals().check_attempted().emit(check);
    }

    pub fn drop_run(&mut self, ended: &Gd<DiscoRun>) {
        self.runs.retain(|run| run != ended);
    }

    /// When the game quits.
    pub fn forget(this: &mut Gd<Self>) {
        // Godot frees scripts before singletons, and crashes if one is still connected to a function
        // that's written where it's connected.
        for signal in ["conversation_started", "signal_emitted", "check_attempted", "value_changed"] {
            for connection in this.get_signal_connection_list(signal).iter_shared() {
                if let Some(callable) = connection.get("callable") {
                    this.disconnect(signal, &callable.to());
                }
            }
        }
        let mut me = this.bind_mut();
        me.library = None;
        for mut run in me.runs.drain(..) {
            run.bind_mut().let_go();
        }
    }

    fn set_locked(this: &mut Gd<Self>, check: &GString, locked: bool) -> bool {
        let id = check.to_string();
        if !this.bind_mut().library().checks.contains_key(&id) {
            return refuse_unknown("Check", &id);
        }
        Self::change(this, |_, values| values.set_locked(&id, locked));
        true
    }

    fn set_locks_in(this: &mut Gd<Self>, conversation: &GString, locked: bool) -> bool {
        let id = conversation.to_string();
        if !this.bind_mut().library().conversations.contains_key(&id) {
            return refuse_unknown("Conversation", &id);
        }
        Self::set_locks(this, locked, |check| check.conversation_id == id);
        true
    }

    fn set_locks_of(this: &mut Gd<Self>, voice_id: &GString, locked: bool) -> bool {
        let id = voice_id.to_string();
        // One that was deleted counts while something still has it. The files have it until then.
        if this.bind_mut().library().game.voice(&id).is_none() {
            return refuse_unknown("Voice", &id);
        }
        Self::set_locks(this, locked, |check| check.voice_id.as_ref() == Some(&id));
        true
    }

    /// Every one that fits at once, so what's on screen changes no more than once.
    fn set_locks(this: &mut Gd<Self>, locked: bool, fits: impl Fn(&Listed) -> bool) {
        let found: Vec<String> = {
            let mut me = this.bind_mut();
            me.library().checks.iter().filter(|(_, check)| fits(check)).map(|(id, _)| id.clone()).collect()
        };
        Self::change(this, |_, values| found.iter().for_each(|id| values.set_locked(id, locked)));
    }

    fn library(&mut self) -> &mut Library {
        self.library.get_or_insert_with(|| {
            let mut library = Library::default();
            // First, as an exported file may be older.
            match conversation::read_shared() {
                Ok(Some(shared)) => library.game.add(&shared.voices, &shared.state_variables),
                Ok(None) => {}
                Err(error) => push_error(&[error.to_variant()]),
            }
            // The ones that can't be loaded have already said why.
            for conversation in conversation::files().iter().filter_map(conversation::load) {
                let content = conversation.bind().content.clone();
                if let Some(content) = content {
                    library.add(&conversation, &content);
                }
            }
            library
        })
    }

    pub fn playthrough(&self) -> u64 {
        self.playthrough
    }

    fn run_of(&self, conversation_id: &str) -> Option<Gd<DiscoRun>> {
        self.runs.iter().find(|run| run.bind().content().id == conversation_id).cloned()
    }

    /// Begins another playthrough, and gives its number. If the game begins one itself when it hears
    /// that a Conversation ended, that's the one that counts.
    fn replace(this: &mut Gd<Self>, new: Values) -> u64 {
        this.bind_mut().playthrough += 1;
        let playthrough = this.bind().playthrough;
        Self::end_all(this, playthrough, |_| true);
        if this.bind().playthrough == playthrough {
            Self::change(this, |_, values| *values = new);
        }
        playthrough
    }

    /// Also those that the game starts meanwhile, unless it begins another playthrough.
    fn end_all(this: &mut Gd<Self>, playthrough: u64, fits: impl Fn(&DiscoRun) -> bool) {
        let mut ended = HashSet::new();
        while this.bind().playthrough == playthrough {
            let next = this.bind().runs.iter().find(|run| fits(&run.bind())).cloned();
            let Some(run) = next else { break };
            let is_first_time = ended.insert(run.bind().content().id.clone());
            // A game that starts one whenever another ends would otherwise go on forever.
            if is_first_time { DiscoRun::end(run) } else { DiscoRun::stop(&run) }
        }
    }

    fn begin(this: &mut Gd<Self>, conversation: Gd<DiscoConversation>, content: Arc<Conversation>, at: Place, loaded: bool) -> Gd<DiscoRun> {
        let mut run = DiscoRun::new(conversation, content, at, loaded);
        this.bind_mut().runs.push(run.clone());
        this.signals().conversation_started().emit(&run);
        run.run_deferred_gd(|mut run| DiscoRun::arrive_first(&mut run));
        run
    }
}

impl Library {
    fn add(&mut self, conversation: &Gd<DiscoConversation>, content: &Conversation) {
        if !self.conversations.contains_key(&content.id) {
            self.game.add(&content.voices, &content.state_variables);
            self.checks.extend(content.checks().map(|(node, check)| {
                let listed = Listed { conversation_id: content.id.clone(), voice_id: check.voice_id.clone(), once_only: check.once_only };
                (node.id.clone(), listed)
            }));
            self.conversations.insert(content.id.clone(), conversation.clone());
        }
    }
}

/// None when the Conversation is about to end. What's empty is left out.
fn save_place(place: &Place) -> Option<VarDictionary> {
    // Of any type, like what comes out of JSON.
    let result = |each: &CheckResult| vdict! { "check" => each.check_id.as_str(), "succeeded" => each.succeeded }.to_variant();
    let mut saved = match &place.spot {
        Spot::At { node_id } => vdict! { "at" => node_id.as_str() },
        Spot::Toward { target: Some(target) } => vdict! { "toward" => target.as_str() },
        Spot::Held { target, result: answered } => {
            let mut held = VarDictionary::new();
            if let Some(target) = target {
                held.set("toward", target.as_str());
            }
            if let Some(answered) = answered {
                held.set("result", &result(answered));
            }
            vdict! { "held" => &held.to_variant() }
        }
        Spot::Toward { target: None } | Spot::End { .. } => return None,
    };
    if let Some(line) = &place.line {
        saved.set("line", line.as_str());
    }
    if !place.led_here.is_empty() {
        let results: VarArray = place.led_here.iter().map(result).collect();
        saved.set("led_here", &results.to_variant());
    }
    if !place.passed.is_empty() {
        let passed: VarArray = place.passed.iter().map(|id| GString::from(id).to_variant()).collect();
        saved.set("passed", &passed.to_variant());
    }
    if place.is_ahead {
        saved.set("ahead", true);
    }
    Some(saved)
}

/// The values, and where each Conversation was, by its id.
fn parse(data: &VarDictionary) -> Option<(Values, Vec<(String, Place)>)> {
    // JSON has only floats.
    if from_variant(&data.get("version")?)? != Value::Number(SAVE_VERSION as f64) {
        return None;
    }
    let part = |name: &str| entries(&data.get(name)?);
    let values = part("values")?.into_iter().map(|(id, value)| Some((id, from_variant(&value)?)));
    let results = part("check_results")?.into_iter().map(|(id, succeeded)| Some((id, succeeded.try_to::<bool>().ok()?)));
    let visits = part("visits")?.into_iter().map(|(id, count)| match from_variant(&count)? {
        Value::Number(count) if count >= 0.0 && count.fract() == 0.0 => Some((id, count as u32)),
        _ => None,
    });
    let locked = texts(&data.get("locked_checks")?)?;
    let places = part("conversations")?.into_iter().map(|(id, place)| Some((id, parse_place(&place)?)));
    let values = Values::restore(
        values.collect::<Option<Vec<_>>>()?,
        results.collect::<Option<Vec<_>>>()?,
        locked,
        visits.collect::<Option<Vec<_>>>()?,
    );
    Some((values, places.collect::<Option<_>>()?))
}

fn parse_place(saved: &Variant) -> Option<Place> {
    let saved = saved.try_to::<VarDictionary>().ok()?;
    let id = |name: &str| saved.get(name).map(|id| id.stringify().to_string());
    let result = |each: Variant| {
        let each = each.try_to::<VarDictionary>().ok()?;
        Some(CheckResult { check_id: each.get("check")?.stringify().to_string(), succeeded: each.get("succeeded")?.try_to().ok()? })
    };
    let spot = match (id("at"), id("toward"), saved.get("held")) {
        (Some(node_id), None, None) => Spot::At { node_id },
        (None, target @ Some(_), None) => Spot::Toward { target },
        (None, None, Some(held)) => {
            let held = held.try_to::<VarDictionary>().ok()?;
            let result = match held.get("result") {
                None => None,
                Some(answered) => Some(result(answered)?),
            };
            Spot::Held { target: held.get("toward").map(|id| id.stringify().to_string()), result }
        }
        _ => return None,
    };
    let led_here = match saved.get("led_here") {
        None => vec![],
        Some(results) => results.try_to::<VarArray>().ok()?.iter_shared().map(result).collect::<Option<_>>()?,
    };
    let passed = saved.get("passed").map_or(Some(vec![]), |ids| texts(&ids))?;
    let is_ahead = saved.get("ahead").map_or(Some(false), |is_ahead| is_ahead.try_to().ok())?;
    Some(Place { spot, line: id("line"), led_here, passed, is_ahead })
}

fn texts(array: &Variant) -> Option<Vec<String>> {
    let text = |each: Variant| Some(each.try_to::<GString>().ok()?.to_string());
    array.try_to::<VarArray>().ok()?.iter_shared().map(text).collect()
}

fn entries(dictionary: &Variant) -> Option<Vec<(String, Variant)>> {
    let dictionary = dictionary.try_to::<VarDictionary>().ok()?;
    Some(dictionary.iter_shared().map(|(id, value)| (id.stringify().to_string(), value)).collect())
}

fn refuse_unknown(kind: &str, id: &str) -> bool {
    push_error(&[unknown(kind, id).to_variant()]);
    false
}

fn unknown(kind: &str, id: &str) -> String {
    format!("There's no {kind} with the id \"{id}\". DiscoState has those there are.")
}

fn quote(value: &Variant) -> String {
    match value.get_type() {
        VariantType::STRING | VariantType::STRING_NAME => format!("\"{value}\""),
        VariantType::NIL => "null".to_string(),
        _ => value.to_string(),
    }
}
