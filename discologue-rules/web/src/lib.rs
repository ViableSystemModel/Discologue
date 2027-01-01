//! The rules for the editor's playtest, which runs this as WebAssembly. It goes back and follows
//! edits by keeping everything itself, so nothing is kept here but the Conversation, which would
//! otherwise have to be read again for every step.
//!
//! JSON goes in and out. `discologue-editor/src/playtest/module.ts` is the other side of it. After a
//! change to this or to the library, build it with `./discocli build-rules`.

use std::cell::RefCell;
use std::collections::HashMap;

use discologue_rules::{
    Availability, Conversation, Emitted, Game, Obstacle, Opening, Passage, Place, Refusal, Standing, StateVariable, Value, Values, Verdict, Voice,
    answer, begin, choose, look, proceed, settle,
};
use serde::{Deserialize, Serialize, Serializer};

/// What the rules need of a Conversation.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Script {
    start_node_id: String,
    #[serde(default)]
    openings: Vec<Opening>,
    state_variables: Vec<StateVariable>,
    voices: Vec<Voice>,
    nodes: Vec<Passage>,
}

#[derive(Deserialize)]
struct Request {
    /// Null when it's about to start.
    at: Option<Place>,
    state: Values,
    step: Step,
}

#[derive(Deserialize)]
#[serde(tag = "do", rename_all = "camelCase", rename_all_fields = "camelCase")]
enum Step {
    Look,
    Choose { option_id: String },
    /// Goes on from a Passage whose own Check succeeded and leads on.
    Proceed,
    Answer { check_id: String, succeeded: bool },
    /// Goes straight to a Passage.
    GoTo { passage_id: String },
    Set { variable_id: String, value: Value },
    SetLocked { check_id: String, locked: bool },
    /// Puts every value back at its default, and forgets the results and Check Locks.
    Reset,
    /// The Conversation starts again.
    Start,
}

#[derive(Serialize)]
#[serde(untagged)]
enum Reply<'a> {
    Look(Seen<'a>),
    Took { at: Place, state: Values, emitted: Vec<Signal> },
    Refused { refused: Reason },
}

#[derive(Serialize)]
#[serde(untagged)]
enum Reason {
    Rules(Refusal),
    /// The State Variable can't have it, or is gone.
    Value(&'static str),
}

#[derive(Serialize)]
struct Signal {
    name: String,
    /// In the writer's order.
    #[serde(serialize_with = "as_object")]
    payload: Vec<(String, Value)>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Seen<'a> {
    /// Settled.
    at: &'a Place,
    standing: Standing,
    /// Also when it's missing.
    passage_id: Option<&'a str>,
    /// Null when it shows the Passage's own text.
    alternate_id: Option<&'a str>,
    /// In the order of the Passage's Response Options.
    choices: Vec<Choice>,
    asked: Option<Asked<'a>>,
    /// By id, of every State Variable that isn't deleted.
    values: HashMap<&'a str, &'a Value>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Choice {
    hidden: bool,
    obstacle: Option<Obstacle>,
    /// When its Condition is what's in the way.
    verdict: Option<Verdict>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Asked<'a> {
    check_id: &'a str,
    passage_id: &'a str,
    option_id: Option<&'a str>,
}

struct Loaded {
    conversation: Conversation,
    game: Game,
}

thread_local! {
    static LOADED: RefCell<Option<Loaded>> = const { RefCell::new(None) };
    static REPLY: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

/// Where to write JSON of this many bytes, for the next call of `load` or `take`.
#[unsafe(no_mangle)]
pub extern "C" fn room(length: usize) -> *mut u8 {
    Box::into_raw(vec![0u8; length].into_boxed_slice()).cast()
}

/// Where the reply is, until the next call.
#[unsafe(no_mangle)]
pub extern "C" fn reply() -> *const u8 {
    REPLY.with_borrow(|reply| reply.as_ptr())
}

/// Takes the Conversation that's played, as it is now. Gives the length of the reply, which is null,
/// or says what's wrong with it.
///
/// # Safety
/// `json` has to be from `room`, for the same length, and not used before.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn load(json: *mut u8, length: usize) -> usize {
    let script = serde_json::from_slice::<Script>(&unsafe { written(json, length) });
    let error = script.map(|script| LOADED.set(Some(read(script)))).err();
    give(&error.map(|error| error.to_string()))
}

/// Takes a step, or looks. Gives the length of the reply.
///
/// # Safety
/// `json` has to be from `room`, for the same length, and not used before.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn take(json: *mut u8, length: usize) -> usize {
    let request: Request = serde_json::from_slice(&unsafe { written(json, length) }).expect("the editor writes it");
    LOADED.with_borrow(|loaded| respond(request, loaded.as_ref().expect("a Conversation comes first")))
}

unsafe fn written(json: *mut u8, length: usize) -> Box<[u8]> {
    unsafe { Box::from_raw(std::ptr::slice_from_raw_parts_mut(json, length)) }
}

fn give(reply: &impl Serialize) -> usize {
    let reply = serde_json::to_vec(reply).expect("this only has what JSON can hold");
    let length = reply.len();
    REPLY.set(reply);
    length
}

fn as_object<S: Serializer>(fields: &[(String, Value)], serializer: S) -> Result<S::Ok, S::Error> {
    serializer.collect_map(fields.iter().map(|(name, value)| (name, value)))
}

fn read(Script { start_node_id, openings, state_variables, voices, nodes }: Script) -> Loaded {
    let mut game = Game::default();
    game.add(&voices, &state_variables);
    let (id, title, identifier) = Default::default();
    Loaded { conversation: Conversation { id, title, identifier, start_node_id, openings, state_variables, voices, passages: nodes }, game }
}

fn respond(Request { at, state: mut values, step }: Request, Loaded { conversation, game }: &Loaded) -> usize {
    let at = settle(conversation, at.unwrap_or_else(|| begin(conversation, game, &values)), game, &values);
    let mut emitted = vec![];
    let refuse = |why| give(&Reply::Refused { refused: why });
    let to = match step {
        Step::Look => return give(&Reply::Look(seen(&at, &values, conversation, game))),
        Step::Choose { option_id } => match choose(conversation, &at, &option_id, game, &mut values) {
            Ok(step) => {
                emitted = step.emitted;
                step.to
            }
            Err(refusal) => return refuse(Reason::Rules(refusal)),
        },
        Step::Proceed => match proceed(conversation, &at, game, &values) {
            Ok(step) => step.to,
            Err(refusal) => return refuse(Reason::Rules(refusal)),
        },
        Step::Answer { check_id, succeeded } => match answer(conversation, &at, &check_id, succeeded, game, &mut values) {
            Ok(step) => {
                emitted = step.emitted;
                step.to
            }
            Err(refusal) => return refuse(Reason::Rules(refusal)),
        },
        // Settled only when it's looked at, so that it follows edits until something else happens.
        Step::GoTo { passage_id } => return give(&Reply::Took { at: at.going_to(&passage_id), state: values, emitted: vec![] }),
        Step::Set { variable_id, value } => {
            if !game.variable(&variable_id).is_some_and(|variable| values.set(variable, value)) {
                return refuse(Reason::Value("value"));
            }
            at
        }
        Step::SetLocked { check_id, locked } => {
            values.set_locked(&check_id, locked);
            at
        }
        Step::Reset => {
            values = Values::default();
            at
        }
        Step::Start => {
            values.start(conversation);
            begin(conversation, game, &values)
        }
    };
    let at = settle(conversation, to, game, &values);
    let emitted = emitted.into_iter().map(|Emitted { name, fields }| Signal { name, payload: fields }).collect();
    give(&Reply::Took { at, state: values, emitted })
}

fn seen<'a>(at: &'a Place, values: &'a Values, conversation: &'a Conversation, game: &'a Game) -> Seen<'a> {
    let look = look(conversation, at, game, values);
    let choices = look.choices.iter().map(|choice| Choice {
        hidden: choice.availability == Availability::Hidden,
        obstacle: choice.obstacle,
        verdict: match &choice.option.condition {
            Some(condition) if choice.obstacle == Some(Obstacle::Condition) => Some(condition.work_out(conversation, game, values)),
            _ => None,
        },
    });
    let asked = match (&look.asked, at) {
        (Some(asked), Place::Passage(visit)) => Some(Asked {
            check_id: &asked.check.id,
            passage_id: &visit.passage_id,
            option_id: asked.option.map(|option| option.id.as_str()),
        }),
        _ => None,
    };
    Seen {
        at,
        standing: look.standing,
        passage_id: at.passage_id(),
        alternate_id: look.alternate.map(|alternate| alternate.id.as_str()),
        choices: choices.collect(),
        asked,
        values: game.variables().map(|variable| (variable.id.as_str(), values.current(variable))).collect(),
    }
}
