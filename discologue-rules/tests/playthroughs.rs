//! Plays every file in `playthroughs/`. Its README describes the format.

use std::collections::HashMap;
use std::fs;
use std::path::Path;

use discologue_rules::{
    Availability, Conversation, Game, Place, Refusal, Standing, Value, Values, advance, answer, begin, choose, look, proceed, to_json,
};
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
    node: Option<String>,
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
}

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Expected {
    standing: Option<String>,
    #[serde(default, deserialize_with = "mentioned")]
    passage: Option<Option<String>>,
    text: Option<String>,
    options: Option<String>,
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
    #[serde(default)]
    visits: HashMap<String, u32>,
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
    code: String,
    voice: Option<String>,
    difficulty: f64,
    #[serde(default)]
    secret: bool,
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
    assert!(played >= 60, "found only {played}");
}

fn play(conversation: &Conversation, playthrough: &Playthrough, label: &str) {
    let mut game = Game::default();
    game.add(&conversation.voices, &conversation.state_variables);
    let mut values = Values::default();
    let mut place = Place::default();

    for (index, step) in playthrough.steps.iter().enumerate() {
        let label = format!("{label}, step {}: {:?}", index + 1, step.r#do);
        let mut refused = None;
        let mut take = |outcome: Result<Place, Refusal>, place: &mut Place| match outcome {
            Ok(next) => *place = next,
            Err(Refusal::Unavailable) => refused = Some("unavailable"),
            Err(Refusal::Absent) => refused = Some("absent"),
            Err(Refusal::Waiting) => refused = Some("waiting"),
            Err(Refusal::Unasked) => refused = Some("unasked"),
            Err(Refusal::NotContinuing) => refused = Some("notContinuing"),
        };
        match step.r#do {
            Action::Start => {
                values = Values::default();
                place = begin(conversation);
            }
            Action::StartAgain => {
                values.start(conversation);
                place = begin(conversation);
            }
            Action::StartAt => place = place.going_to(step.node.as_ref().unwrap()),
            Action::Choose => take(choose(conversation, &place, step.option.as_ref().unwrap(), &game, &values), &mut place),
            Action::Proceed => take(proceed(conversation, &place, &game, &values), &mut place),
            Action::Answer => {
                let (check, succeeded) = (step.check.as_ref().unwrap(), step.succeeded.unwrap());
                take(answer(conversation, &place, check, succeeded, &mut values), &mut place);
            }
            Action::Lock | Action::Unlock => {
                values.set_locked(step.check.as_ref().unwrap(), matches!(step.r#do, Action::Lock));
            }
            Action::Reload => {
                let set: Vec<_> = values.saved().map(|(id, value)| (id.to_string(), value.clone())).collect();
                let results: Vec<_> = values.saved_results().map(|(id, succeeded)| (id.to_string(), succeeded)).collect();
                let locked: Vec<_> = values.saved_locks().map(str::to_string).collect();
                let visits: Vec<_> = values.saved_visits().map(|(id, count)| (id.to_string(), count)).collect();
                values = Values::restore(set, results, locked, visits);
                place = serde_json::from_str(&serde_json::to_string(&place).unwrap()).unwrap();
            }
            Action::Set => {
                let variable = game.variable(step.variable.as_ref().unwrap());
                if !variable.is_some_and(|variable| values.set(variable, step.value.clone().unwrap())) {
                    refused = Some("value");
                }
            }
        }

        let mut emitted = vec![];
        while place.is_on_its_way() {
            let step = advance(conversation, place, &game, &mut values);
            emitted.extend(step.emitted);
            place = step.to;
        }
        let now = look(conversation, &place, &game, &values);
        let options = |availability| -> Vec<String> {
            now.choices.iter().filter(|each| each.availability == availability).map(|each| each.option.id.clone()).collect()
        };
        let expect = &step.expect;
        assert_eq!(refused, expect.refused.as_deref(), "{label}");
        if let Some(standing) = &expect.standing {
            let actual = match now.standing {
                Standing::Leaving => "leaving",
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
            assert_eq!(place.line.as_deref(), passage.as_deref(), "{label}");
        }
        if let Some(text) = &expect.text {
            assert_eq!(now.line.map(|line| &line.passage.text), Some(text), "{label}");
        }
        if let Some(options) = &expect.options {
            assert_eq!(now.options_id, Some(options.as_str()), "{label}");
        }
        if let Some(expected) = &expect.reached_by {
            let actual: Vec<_> = place.led_here.iter().map(|each| Reached { check: each.check_id.clone(), succeeded: each.succeeded }).collect();
            assert_eq!(&actual, expected, "{label}");
        }
        if let Some(expected) = &expect.asks {
            let actual = now.asked.map(|asked| Asks {
                check: asked.id.to_string(),
                code: asked.check.code.clone(),
                voice: asked.voice.map(|voice| voice.id.clone()),
                difficulty: asked.check.difficulty,
                secret: asked.check.secret,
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
        for (id, expected) in &expect.visits {
            let visits = values.saved_visits().find(|(sequence, _)| sequence == id).map_or(0, |(_, count)| count);
            assert_eq!(&visits, expected, "{label}: visits of {id}");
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
    assert!(refused(r#"{"schemaVersion": 8}"#).contains("export it again"));
    assert!(refused(r#"{"schemaVersion": 11}"#).contains("Update the Discologue plugin"));
    assert!(refused(r#"{"schemaVersion": 10}"#).contains("missing field"));
}

#[test]
fn a_game_can_change_where_it_goes_when_it_gets_a_signal() {
    let mutation = r#"{"op": "set", "variableId": "v", "value": 1}"#;
    let signal = r#"{"name": "knock", "fields": []}"#;
    let condition = r#"{"kind": "compare", "variableId": "v", "op": "eq", "value": 2}"#;
    let json = format!(
        r#"{{
            "schemaVersion": 10, "id": "c", "title": "", "identifier": "c", "start": "effect", "voices": [],
            "stateVariables": [{{"id": "v", "name": "v", "type": "number", "scope": "global", "defaultValue": 0}}],
            "nodes": [
                {{"kind": "effect", "id": "effect", "mutations": [{mutation}], "signals": [{signal}], "next": "branch"}},
                {{"kind": "branch", "id": "branch", "cases": [{{"id": "two", "condition": {condition}, "next": "opened"}}], "otherwise": null}},
                {{"kind": "passage", "id": "opened", "voiceId": null, "text": "Come in.", "next": null}}
            ]
        }}"#
    );
    let conversation = Conversation::from_json(&json).unwrap();
    let mut game = Game::default();
    game.add(&[], &conversation.state_variables);
    let mut values = Values::default();

    let knocked = advance(&conversation, begin(&conversation), &game, &mut values);
    assert_eq!((knocked.emitted.len(), knocked.to.is_on_its_way()), (1, true));
    assert_eq!(look(&conversation, &knocked.to, &game, &values).standing, Standing::Leaving);
    assert!(values.set(game.variable("v").unwrap(), Value::Number(2.0)));
    let after = advance(&conversation, knocked.to, &game, &mut values);
    assert_eq!(after.ways.iter().map(|way| way.outlet.as_str()).collect::<Vec<_>>(), ["two"]);
    assert_eq!(after.to.line.as_deref(), Some("opened"));
}

/// The line would come with its Response Options, if it weren't for what the game does about the Signal.
#[test]
fn a_game_can_keep_what_was_to_come_along_with_a_line_from_doing_so() {
    let signal = r#"{"name": "knock", "fields": []}"#;
    let condition = r#"{"kind": "compare", "variableId": "v", "op": "eq", "value": 2}"#;
    let json = format!(
        r#"{{
            "schemaVersion": 10, "id": "c", "title": "", "identifier": "c", "start": "line", "voices": [],
            "stateVariables": [{{"id": "v", "name": "v", "type": "number", "scope": "global", "defaultValue": 0}}],
            "nodes": [
                {{"kind": "passage", "id": "line", "voiceId": null, "text": "Who's there?", "next": "effect"}},
                {{"kind": "effect", "id": "effect", "mutations": [], "signals": [{signal}], "next": "branch"}},
                {{"kind": "branch", "id": "branch", "cases": [{{"id": "two", "condition": {condition}, "next": "opened"}}], "otherwise": "options"}},
                {{"kind": "passage", "id": "opened", "voiceId": null, "text": "Come in.", "next": null}},
                {{"kind": "options", "id": "options", "options": [{{"id": "wait", "text": "Wait.", "next": null}}]}}
            ]
        }}"#
    );
    let conversation = Conversation::from_json(&json).unwrap();
    let mut game = Game::default();
    game.add(&[], &conversation.state_variables);
    for (value, standing) in [(0.0, Standing::Open), (2.0, Standing::Continue)] {
        let mut values = Values::default();
        let knocked = advance(&conversation, begin(&conversation), &game, &mut values);
        assert_eq!((knocked.emitted.len(), knocked.line_after, knocked.ways.len()), (1, Some(0), 1));
        assert!(values.set(game.variable("v").unwrap(), Value::Number(value)));
        let after = advance(&conversation, knocked.to, &game, &mut values);
        // It isn't skipped.
        assert_eq!(after.to.line.as_deref(), Some("line"));
        assert_eq!(look(&conversation, &after.to, &game, &values).standing, standing);
        if standing == Standing::Continue {
            let on = advance(&conversation, proceed(&conversation, &after.to, &game, &values).unwrap(), &game, &mut values);
            assert_eq!(on.to.line.as_deref(), Some("opened"));
        }
    }
}
