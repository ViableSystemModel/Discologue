use std::collections::BTreeMap;
use std::sync::Arc;

use discologue_rules::{Conversation, Game, Value, Values};
use godot::global::{push_error, push_warning};
use godot::prelude::*;

use crate::conversation::{self, DiscoConversation};
use crate::run::DiscoRun;
use crate::variant::{from_variant, to_dictionary, to_variant};

const SAVE_VERSION: i64 = 1;

/// Plays Conversations, and holds the values of State Variables for the whole playthrough.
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
}

#[godot_api]
impl Discologue {
    /// A Conversation started, or goes on from a saved game. Its Passage arrives later, so there's
    /// time to connect to the signals of `run`.
    #[signal]
    pub fn conversation_started(run: Gd<DiscoRun>);

    /// A Signal that a writer gave to the Response Option that was just chosen. The next Passage
    /// arrives once every function connected to this has returned.
    #[signal]
    pub fn signal_emitted(name: GString, fields: VarDictionary, run: Gd<DiscoRun>);

    /// By a choice, by game code, or by loading a saved game.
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
        let at = content.start_node_id.clone();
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

    /// For a new playthrough: ends every Conversation, and puts every value back at its default.
    #[func(gd_self)]
    pub fn reset(mut this: Gd<Self>) {
        Self::replace(&mut this, Values::default());
    }

    /// Everything a saved game needs to go on from here: values, and where each Conversation is. It
    /// can go in any kind of file, including JSON.
    #[func]
    pub fn save_data(&self) -> VarDictionary {
        let values = to_dictionary(self.values.saved());
        let mut conversations = VarDictionary::new();
        for run in &self.runs {
            let run = run.bind();
            if let Some(place) = run.place() {
                conversations.set(run.content().id.as_str(), place);
            }
        }
        vdict! { "version" => SAVE_VERSION, "values" => &values.to_variant(), "conversations" => &conversations.to_variant() }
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

    pub fn drop_run(&mut self, ended: &Gd<DiscoRun>) {
        self.runs.retain(|run| run != ended);
    }

    /// When the game quits.
    pub fn forget(this: &mut Gd<Self>) {
        // Godot frees scripts before singletons, and crashes if one is still connected to a function
        // that's written where it's connected.
        for signal in ["conversation_started", "signal_emitted", "value_changed"] {
            for connection in this.get_signal_connection_list(signal).iter_shared() {
                if let Some(callable) = connection.get("callable") {
                    this.disconnect(signal, &callable.to());
                }
            }
        }
        let mut me = this.bind_mut();
        me.library = None;
        me.runs.clear();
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

    fn begin(this: &mut Gd<Self>, conversation: Gd<DiscoConversation>, content: Arc<Conversation>, at: String) -> Gd<DiscoRun> {
        let mut run = DiscoRun::new(conversation, content, at);
        run.bind_mut().prepare();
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
            self.conversations.insert(content.id.clone(), conversation.clone());
        }
    }
}

/// The values, and the id of the Passage each Conversation was at, by Conversation id.
fn parse(data: &VarDictionary) -> Option<(Values, Vec<(String, String)>)> {
    // JSON has only floats.
    let version = from_variant(&data.get("version")?)?;
    if version != Value::Number(SAVE_VERSION as f64) {
        return None;
    }
    let part = |name: &str| data.get(name)?.try_to::<VarDictionary>().ok();
    let values = part("values")?
        .iter_shared()
        .map(|(id, value)| Some((id.stringify().to_string(), from_variant(&value)?)))
        .collect::<Option<Vec<_>>>()?;
    let places = part("conversations")?
        .iter_shared()
        .map(|(id, place)| (id.stringify().to_string(), place.stringify().to_string()))
        .collect();
    Some((Values::restore(values), places))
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
