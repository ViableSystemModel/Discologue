//! Plays every file in `playthroughs/`. Its README describes the format.

use std::collections::HashMap;
use std::fs;
use std::path::Path;

use discologue_rules::{Availability, Conversation, Game, Place, Refusal, Standing, Value, Values, Visit, answer, begin, choose, look, proceed, settle, to_json};
use serde::Deserialize;
use serde::de::Deserializer;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct File {
    scene: serde_json::Value,
    playthroughs: Vec<Playthrough>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Playthrough {
    name: String,
    steps: Vec<Step>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Step {
    r#do: Action,
    passage: Option<String>,
    option: Option<String>,
    variable: Option<String>,
    value: Option<Value>,
    check: Option<String>,
    succeeded: Option<bool>,
    #[serde(default)]
    expect: Expected,
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Action {
    Start,
    StartAgain,
    StartAt,
    Choose,
    Proceed,
    Set,
    Answer,
    Lock,
    Unlock,
    Reload,
    LoadOld,
}

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Expected {
    standing: Option<String>,
    #[serde(default, deserialize_with = "mentioned")]
    passage: Option<Option<String>>,
    text: Option<String>,
    reached_by: Option<Vec<Reached>>,
    #[serde(default, deserialize_with = "mentioned")]
    asks: Option<Option<Asks>>,
    available: Option<Vec<String>>,
    locked: Option<Vec<String>>,
    hidden: Option<Vec<String>>,
    #[serde(default)]
    values: HashMap<String, Value>,
    #[serde(default)]
    results: HashMap<String, Option<bool>>,
    #[serde(default)]
    check_locks: HashMap<String, bool>,
    emits: Option<Vec<Emits>>,
    refused: Option<String>,
}

#[derive(Debug, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
struct Reached {
    check: String,
    succeeded: bool,
}

#[derive(Debug, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
struct Asks {
    check: String,
    name: String,
    passive: bool,
    voice: Option<String>,
    difficulty: f64,
}

#[derive(Debug, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
struct Emits {
    name: String,
    payload: HashMap<String, Value>,
}

/// Tells `null` apart from a field that isn't there.
fn mentioned<'de, D: Deserializer<'de>, T: Deserialize<'de>>(deserializer: D) -> Result<Option<Option<T>>, D::Error> {
    Option::deserialize(deserializer).map(Some)
}

#[test]
fn plays_every_playthrough() {
    let folder = Path::new(env!("CARGO_MANIFEST_DIR")).join("../playthroughs");
    let mut played = 0;
    for entry in fs::read_dir(folder).unwrap() {
        let path = entry.unwrap().path();
        if path.extension().is_none_or(|extension| extension != "json") {
            continue;
        }
        let file: File = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        let conversation = Conversation::from_json(&file.scene.to_string()).unwrap();
        assert_eq!(Conversation::from_json(&to_json(&conversation)), Ok(conversation.clone()), "written and read again");
        for playthrough in &file.playthroughs {
            play(&conversation, playthrough, &format!("{}, {:?}", path.display(), playthrough.name));
            played += 1;
        }
    }
    assert!(played >= 150, "found only {played}");
}

fn play(conversation: &Conversation, playthrough: &Playthrough, label: &str) {
    let mut game = Game::default();
    game.add(&conversation.voices, &conversation.state_variables);
    let mut values = Values::default();
    let mut place = begin(conversation, &game, &values);

    for (index, step) in playthrough.steps.iter().enumerate() {
        let label = format!("{label}, step {}: {:?}", index + 1, step.r#do);
        let mut emitted = vec![];
        let mut refused = None;
        let mut take = |outcome: Result<discologue_rules::Step, Refusal>, place: &mut Place| match outcome {
            Ok(next) => (emitted, *place) = (next.emitted, next.to),
            Err(Refusal::Unavailable) => refused = Some("unavailable"),
            Err(Refusal::Absent) => refused = Some("absent"),
            Err(Refusal::Waiting) => refused = Some("waiting"),
            Err(Refusal::Unasked) => refused = Some("unasked"),
            Err(Refusal::NotContinuing) => refused = Some("notContinuing"),
        };
        match step.r#do {
            Action::Start => {
                values = Values::default();
                place = begin(conversation, &game, &values);
            }
            Action::StartAgain => {
                values.start(conversation);
                place = begin(conversation, &game, &values);
            }
            Action::StartAt => place = place.going_to(step.passage.as_ref().unwrap()),
            Action::Choose => {
                take(choose(conversation, &place, step.option.as_ref().unwrap(), &game, &mut values), &mut place);
            }
            Action::Proceed => {
                take(proceed(conversation, &place, &game, &values), &mut place);
            }
            Action::Answer => {
                let (check, succeeded) = (step.check.as_ref().unwrap(), step.succeeded.unwrap());
                take(answer(conversation, &place, check, succeeded, &game, &mut values), &mut place);
            }
            Action::Lock | Action::Unlock => {
                values.set_locked(step.check.as_ref().unwrap(), matches!(step.r#do, Action::Lock));
            }
            Action::Reload => {
                let set: Vec<_> = values.saved().map(|(id, value)| (id.to_string(), value.clone())).collect();
                let results: Vec<_> = values.saved_results().map(|(id, succeeded)| (id.to_string(), succeeded)).collect();
                let locked: Vec<_> = values.saved_locks().map(str::to_string).collect();
                values = Values::restore(set, results, locked);
            }
            Action::LoadOld => {
                let set: Vec<_> = values.saved().map(|(id, value)| (id.to_string(), value.clone())).collect();
                values = Values::restore(set, [], []);
                place = Place::Passage(Visit { passage_id: step.passage.clone().unwrap(), arrived: true, ..Visit::default() });
            }
            Action::Set => {
                let variable = game.variable(step.variable.as_ref().unwrap());
                if !variable.is_some_and(|variable| values.set(variable, step.value.clone().unwrap())) {
                    refused = Some("value");
                }
            }
        }

        place = settle(conversation, place, &game, &values);
        let now = look(conversation, &place, &game, &values);
        let options = |availability| -> Vec<String> {
            now.choices.iter().filter(|each| each.availability == availability).map(|each| each.option.id.clone()).collect()
        };
        let expect = &step.expect;
        assert_eq!(refused, expect.refused.as_deref(), "{label}");
        if let Some(standing) = &expect.standing {
            let actual = match now.standing {
                Standing::Open => "open",
                Standing::Continue => "continue",
                Standing::Waiting => "waiting",
                Standing::Stuck => "stuck",
                Standing::Ended => "ended",
                Standing::Missing => "missing",
            };
            assert_eq!(actual, standing, "{label}");
        }
        if let Some(passage) = &expect.passage {
            assert_eq!(place.passage_id(), passage.as_deref(), "{label}");
        }
        if let Some(text) = &expect.text {
            assert_eq!(now.text(), Some(text.as_str()), "{label}");
        }
        if let Some(expected) = &expect.reached_by {
            let results = match &place {
                Place::Passage(visit) if visit.arrived => visit.led_here.as_slice(),
                _ => &[],
            };
            let actual: Vec<_> = results.iter().map(|each| Reached { check: each.check_id.clone(), succeeded: each.succeeded }).collect();
            assert_eq!(&actual, expected, "{label}");
        }
        if let Some(expected) = &expect.asks {
            let actual = now.asked.map(|asked| Asks {
                check: asked.check.id.clone(),
                name: asked.check.name.clone(),
                passive: asked.check.passive,
                voice: asked.voice.map(|voice| voice.id.clone()),
                difficulty: asked.check.difficulty,
            });
            assert_eq!(&actual, expected, "{label}");
        }
        for (availability, expected) in [
            (Availability::Available, &expect.available),
            (Availability::Locked, &expect.locked),
            (Availability::Hidden, &expect.hidden),
        ] {
            if let Some(expected) = expected {
                assert_eq!(&options(availability), expected, "{label}: {availability:?}");
            }
        }
        for (id, expected) in &expect.values {
            assert_eq!(values.current(game.variable(id).unwrap()), expected, "{label}: {id}");
        }
        for (id, expected) in &expect.results {
            assert_eq!(&values.result(id), expected, "{label}: {id}");
        }
        for (id, expected) in &expect.check_locks {
            assert_eq!(&values.is_locked(id), expected, "{label}: lock of {id}");
        }
        if let Some(expected) = &expect.emits {
            let actual: Vec<Emits> = emitted
                .into_iter()
                .map(|signal| Emits { name: signal.name, payload: signal.fields.into_iter().collect() })
                .collect();
            assert_eq!(&actual, expected, "{label}");
        }
    }
}

#[test]
fn says_what_is_wrong_with_a_file() {
    let refused = |json: &str| Conversation::from_json(json).unwrap_err();
    assert!(refused(r#"{"name": "something else"}"#).starts_with("This isn't a Conversation from Discologue"));
    assert!(refused(r#"{"schemaVersion": 5}"#).contains("export it again"));
    assert!(refused(r#"{"schemaVersion": 9}"#).contains("Update the Discologue plugin"));
    assert!(refused(r#"{"schemaVersion": 8}"#).contains("missing field"));
}
