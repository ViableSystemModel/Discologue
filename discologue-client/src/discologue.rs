use std::collections::{BTreeMap, HashSet};
use std::sync::Arc;

use discologue_rules::{CheckResult, Conversation, Game, Place, Value, Values};
use godot::global::{push_error, push_warning};
use godot::prelude::*;

use crate::check::DiscoCheck;
use crate::conversation::{self, DiscoConversation};
use crate::run::DiscoRun;
use crate::variant::{from_variant, to_dictionary, to_variant};

const SAVE_VERSION: i64 = 2;

/// Plays Conversations, and holds the values of State Variables and the latest results of Skill Checks
/// for the whole playthrough.
/// `DiscoState` has the ids of those.
#[derive(GodotClass)]
#[class(singleton, init, base=Object)]
pub struct Discologue {
    /// None until something needs it.
    library: Option<Library>,
    values: Values,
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
    /// Their ids.
    skill_checks: HashSet<String>,
}

#[godot_api]
impl Discologue {
    /// A Conversation started, or goes on from a saved game. Its Passage arrives later, so there's
    /// time to connect to the signals of `run`.
    #[signal]
    pub fn conversation_started(run: Gd<DiscoRun>);

    /// A Signal that a writer gave to the Response Option that was just chosen, or to how its Skill
    /// Check went. The Conversation goes on once every function connected to this has returned.
    #[signal]
    pub fn signal_emitted(name: GString, fields: VarDictionary, run: Gd<DiscoRun>);

    /// The player chose a Response Option with a Skill Check, or a saved game waits for one. The
    /// Conversation waits until the game calls `answer()` on it, now or later. A game that has Skill
    /// Checks has to connect to this. If it does so only after loading a saved game, it may be too
    /// late for the one that's waited for, which is the run's `check`.
    #[signal]
    pub fn check_attempted(check: Gd<DiscoCheck>);

    /// By a choice, by how a Skill Check went, by game code, or by loading a saved game.
    #[signal]
    pub fn value_changed(state_variable: GString, value: Variant);

    /// Starts a Conversation at its Entry Point. Several can go on at once, but the same one can't
    /// twice, and gives null.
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
        if Self::get_run(this.clone(), Some(conversation.clone())).is_some() {
            push_error(&[format!("The Conversation \"{}\" is already going on.", content.identifier).to_variant()]);
            return None;
        }
        this.bind_mut().library().add(&conversation, &content);
        Self::change(&mut this, |_, values| values.start(&content));
        let at = Place::at(&content.start_node_id);
        Some(Self::begin(&mut this, conversation, content, at))
    }

    /// The one for a Conversation that's going on, or null.
    #[func(gd_self)]
    pub fn get_run(this: Gd<Self>, conversation: Option<Gd<DiscoConversation>>) -> Option<Gd<DiscoRun>> {
        let content = conversation?.bind().content.clone()?;
        this.bind().runs.iter().find(|run| run.bind().content().id == content.id).cloned()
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
        self.with_values(|game, values| match game.variable(&state_variable.to_string()) {
            Some(variable) => to_variant(values.current(variable)),
            None => {
                push_error(&[unknown(&state_variable).to_variant()]);
                Variant::nil()
            }
        })
    }

    /// Gives false, and changes nothing, when the State Variable can't have the value.
    #[func(gd_self)]
    pub fn set_value(mut this: Gd<Self>, state_variable: GString, value: Variant) -> bool {
        let set = Self::change(&mut this, |game, values| {
            let variable = game.variable(&state_variable.to_string()).ok_or_else(|| unknown(&state_variable))?;
            let fits = from_variant(&value).is_some_and(|value| values.set(variable, value));
            fits.then_some(()).ok_or_else(|| format!("The State Variable \"{}\" can't be {}.", variable.name, quote(&value)))
        });
        if let Err(error) = &set {
            push_error(&[error.to_variant()]);
        }
        set.is_ok()
    }

    /// Whether a Skill Check succeeded the last time, by id: true or false, and null when it was never
    /// attempted.
    #[func]
    pub fn get_check_result(&mut self, skill_check: GString) -> Variant {
        let id = skill_check.to_string();
        if !self.library().skill_checks.contains(&id) {
            push_error(&[format!("There's no Skill Check with the id \"{id}\". DiscoState has those there are.").to_variant()]);
            return Variant::nil();
        }
        self.values.result(&id).map(|succeeded| succeeded.to_variant()).unwrap_or_default()
    }

    /// For a new playthrough: ends every Conversation, puts every value back at its default, and
    /// forgets how Skill Checks went.
    #[func(gd_self)]
    pub fn reset(mut this: Gd<Self>) {
        Self::replace(&mut this, Values::default());
    }

    /// Everything a saved game needs to go on from here: values, how Skill Checks went, and where
    /// each Conversation is. It can go in any kind of file, including JSON.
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
        vdict! {
            "version" => SAVE_VERSION,
            "values" => &values.to_variant(),
            "check_results" => &results.to_variant(),
            "conversations" => &conversations.to_variant(),
        }
    }

    /// Goes back to what `save_data()` gave. Ends the Conversations that are going on, and starts
    /// those of the saved game. Gives false, and changes nothing, when the data isn't from there.
    #[func(gd_self)]
    pub fn load_data(mut this: Gd<Self>, data: VarDictionary) -> bool {
        let Some((values, places)) = parse(&data) else {
            push_error(&["This isn't a saved game that this version of the Discologue plugin can load.".to_variant()]);
            return false;
        };
        Self::replace(&mut this, values);
        for (id, place) in places {
            let found = this.bind_mut().library().conversations.get(&id).cloned();
            let content = found.as_ref().and_then(|conversation| conversation.bind().content.clone());
            match (found, content) {
                (Some(conversation), Some(content)) => {
                    Self::begin(&mut this, conversation, content, place);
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

    /// Changes values, then tells the game what became of them.
    pub fn change<T>(this: &mut Gd<Self>, change: impl FnOnce(&Game, &mut Values) -> T) -> T {
        let (result, changed, runs) = {
            let mut me = this.bind_mut();
            me.library();
            let Discologue { library, values, runs, .. } = &mut *me;
            let game = &library.as_ref().expect("just loaded").game;
            let before = values.clone();
            let result = change(game, values);
            let mut changed: Vec<(GString, Variant)> = game
                .variables()
                .filter(|variable| before.current(variable) != values.current(variable))
                .map(|variable| (variable.id.as_str().into(), to_variant(values.current(variable))))
                .collect();
            changed.sort_by(|(one, _), (other, _)| one.cmp(other));
            (result, changed, runs.clone())
        };
        for (id, value) in &changed {
            this.signals().value_changed().emit(id, value);
        }
        if !changed.is_empty() {
            for mut run in runs {
                DiscoRun::check_options(&mut run);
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
                "The Conversation waits for the Skill Check \"{name}\", but nothing in the game decides those. Connect a function to \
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

    fn replace(this: &mut Gd<Self>, new: Values) {
        let runs = this.bind().runs.clone();
        for run in runs {
            DiscoRun::end(run);
        }
        Self::change(this, |_, values| *values = new);
    }

    fn begin(this: &mut Gd<Self>, conversation: Gd<DiscoConversation>, content: Arc<Conversation>, at: Place) -> Gd<DiscoRun> {
        let mut run = DiscoRun::new(conversation, content, at);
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
            self.skill_checks.extend(content.skill_checks().map(|check| check.id.clone()));
            self.conversations.insert(content.id.clone(), conversation.clone());
        }
    }
}

/// None when the Conversation is about to end.
fn save_place(place: &Place) -> Option<VarDictionary> {
    let mut saved = vdict! { "passage" => place.passage_id()? };
    match place {
        Place::Check { check_id, .. } => saved.set("waits_for", check_id.as_str()),
        Place::Passage { reached_by: Some(CheckResult { check_id, succeeded }), .. } => {
            saved.set("reached_by", check_id.as_str());
            saved.set("succeeded", *succeeded);
        }
        _ => {}
    }
    Some(saved)
}

/// The values, and where each Conversation was, by its id.
fn parse(data: &VarDictionary) -> Option<(Values, Vec<(String, Place)>)> {
    // JSON has only floats.
    let version = from_variant(&data.get("version")?)?;
    // The first one had no Skill Checks, and only the id of the Passage each Conversation was at.
    let is_first = version == Value::Number(1.0);
    if !is_first && version != Value::Number(SAVE_VERSION as f64) {
        return None;
    }
    let part = |name: &str| entries(&data.get(name)?);
    let values = part("values")?.into_iter().map(|(id, value)| Some((id, from_variant(&value)?)));
    let results = if is_first { vec![] } else { part("check_results")? };
    let results = results.into_iter().map(|(id, succeeded)| Some((id, succeeded.try_to::<bool>().ok()?)));
    let places = part("conversations")?.into_iter().map(|(id, place)| {
        Some((id, if is_first { Place::at(&place.stringify().to_string()) } else { parse_place(&place)? }))
    });
    let values = Values::restore(values.collect::<Option<Vec<_>>>()?, results.collect::<Option<Vec<_>>>()?);
    Some((values, places.collect::<Option<_>>()?))
}

fn parse_place(saved: &Variant) -> Option<Place> {
    let saved = saved.try_to::<VarDictionary>().ok()?;
    let id = |name: &str| saved.get(name).map(|id| id.stringify().to_string());
    let passage_id = id("passage")?;
    if let Some(check_id) = id("waits_for") {
        return Some(Place::Check { passage_id, check_id });
    }
    let reached_by = match id("reached_by") {
        Some(check_id) => Some(CheckResult { check_id, succeeded: saved.get("succeeded")?.try_to().ok()? }),
        None => None,
    };
    Some(Place::Passage { id: passage_id, reached_by })
}

fn entries(dictionary: &Variant) -> Option<Vec<(String, Variant)>> {
    let dictionary = dictionary.try_to::<VarDictionary>().ok()?;
    Some(dictionary.iter_shared().map(|(id, value)| (id.stringify().to_string(), value)).collect())
}

fn unknown(id: &GString) -> String {
    format!("There's no State Variable with the id \"{id}\". DiscoState has those there are.")
}

fn quote(value: &Variant) -> String {
    match value.get_type() {
        VariantType::STRING | VariantType::STRING_NAME => format!("\"{value}\""),
        VariantType::NIL => "null".to_string(),
        _ => value.to_string(),
    }
}
