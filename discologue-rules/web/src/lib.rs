//! The rules for the editor's playtest, which runs this as WebAssembly. It goes back and follows
//! edits by keeping everything itself, so nothing is kept here but the Conversation, which would
//! otherwise have to be read again for every step.
//!
//! JSON goes in and out. `discologue-editor/src/playtest/module.ts` is the other side of it. After a
//! change to this or to the library, build it with `./discocli build-rules`.

use std::cell::RefCell;
use std::collections::HashMap;

use discologue_rules::{
    Availability, Conversation, Game, Node, Obstacle, Place, Refusal, Standing, StateVariable, Target, Value, Values, Verdict, Voice, Way,
    advance, answer, begin, choose, look, proceed,
};
use serde::{Deserialize, Serialize, Serializer};

/// What the rules need of a Conversation.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Script {
    start: Target,
    state_variables: Vec<StateVariable>,
    voices: Vec<Voice>,
    nodes: Vec<Node>,
}

#[derive(Deserialize)]
struct Request {
    at: Place,
    state: Values,
    step: Step,
}

#[derive(Deserialize)]
#[serde(tag = "do", rename_all = "camelCase", rename_all_fields = "camelCase")]
enum Step {
    Look,
    Choose { option_id: String },
    /// Goes on from a line that has nothing to choose.
    Proceed,
    Answer { check_id: String, succeeded: bool },
    /// Goes straight to a Node.
    GoTo { node_id: String },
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
    #[serde(rename_all = "camelCase")]
    Took { at: Place, state: Values, ways: Vec<Way>, line_after: Option<usize>, emitted: Vec<Signal> },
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
#[serde(rename_all = "camelCase")]
struct Signal {
    /// The Effect that it's from.
    node_id: String,
    name: String,
    /// In the writer's order.
    #[serde(serialize_with = "as_object")]
    payload: Vec<(String, Value)>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Seen<'a> {
    standing: Standing,
    /// What was said last, unless that's gone.
    line_id: Option<&'a str>,
    /// The Options that the choices are from.
    options_id: Option<&'a str>,
    /// In the order of those.
    choices: Vec<Choice<'a>>,
    /// The Check that it waits for.
    asked_id: Option<&'a str>,
    /// By id, of every State Variable that isn't deleted.
    values: HashMap<&'a str, &'a Value>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Choice<'a> {
    hidden: bool,
    obstacle: Option<Obstacle>,
    /// When its Condition is what's in the way.
    verdict: Option<Verdict>,
    /// The Check that it attempts.
    check_id: Option<&'a str>,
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

fn read(Script { start, state_variables, voices, nodes }: Script) -> Loaded {
    let mut game = Game::default();
    game.add(&voices, &state_variables);
    let (id, title, identifier) = Default::default();
    Loaded { conversation: Conversation { id, title, identifier, start, state_variables, voices, nodes }, game }
}

fn respond(Request { at, state: mut values, step }: Request, Loaded { conversation, game }: &Loaded) -> usize {
    let refuse = |why| give(&Reply::Refused { refused: why });
    let to = match step {
        Step::Look => return give(&Reply::Look(seen(&at, &values, conversation, game))),
        Step::Choose { option_id } => choose(conversation, &at, &option_id, game, &values),
        Step::Proceed => proceed(conversation, &at, game, &values),
        Step::Answer { check_id, succeeded } => answer(conversation, &at, &check_id, succeeded, &mut values),
        Step::GoTo { node_id } => Ok(at.going_to(&node_id)),
        Step::Set { variable_id, value } => {
            if !game.variable(&variable_id).is_some_and(|variable| values.set(variable, value)) {
                return refuse(Reason::Value("value"));
            }
            Ok(at)
        }
        Step::SetLocked { check_id, locked } => {
            values.set_locked(&check_id, locked);
            Ok(at)
        }
        Step::Reset => {
            values = Values::default();
            Ok(at)
        }
        Step::Start => {
            values.start(conversation);
            Ok(begin(conversation))
        }
    };
    let mut at = match to {
        Ok(to) => to,
        Err(refusal) => return refuse(Reason::Rules(refusal)),
    };
    let (mut ways, mut line_after, mut emitted) = (vec![], None, vec![]);
    while at.is_on_its_way() {
        let step = advance(conversation, at, game, &mut values);
        line_after = step.line_after.map(|count| ways.len() + count).or(line_after);
        ways.extend(step.ways);
        // It stops right after the Effect that they're from.
        let node_id = ways.last().map(|way| way.node_id.clone()).unwrap_or_default();
        emitted.extend(step.emitted.into_iter().map(|each| Signal { node_id: node_id.clone(), name: each.name, payload: each.fields }));
        at = step.to;
    }
    give(&Reply::Took { at, state: values, ways, line_after, emitted })
}

fn seen<'a>(at: &Place, values: &'a Values, conversation: &'a Conversation, game: &'a Game) -> Seen<'a> {
    let look = look(conversation, at, game, values);
    let choices = look.choices.iter().map(|choice| Choice {
        hidden: choice.availability == Availability::Hidden,
        obstacle: choice.obstacle,
        verdict: match &choice.option.condition {
            Some(condition) if choice.obstacle == Some(Obstacle::Condition) => Some(condition.work_out(conversation, game, values)),
            _ => None,
        },
        check_id: choice.check.map(|asked| asked.id),
    });
    Seen {
        standing: look.standing,
        line_id: look.line.map(|line| line.node.id.as_str()),
        options_id: look.options_id,
        choices: choices.collect(),
        asked_id: look.asked.map(|asked| asked.id),
        values: game.variables().map(|variable| (variable.id.as_str(), values.current(variable))).collect(),
    }
}
