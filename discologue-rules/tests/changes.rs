//! What becomes of a game that was saved when a writer changed the Conversation since.

use discologue_rules::{Conversation, Game, Place, Refusal, Spot, Standing, Values, answer, choose, look, proceed};

fn conversation(nodes: &str) -> Conversation {
    Conversation::from_json(&format!(
        r#"{{"schemaVersion": 10, "id": "1", "title": "", "identifier": "gate", "start": null, "stateVariables": [], "voices": [], "nodes": [{nodes}]}}"#
    ))
    .unwrap()
}

fn saved_at(node_id: &str) -> Place {
    Place { spot: Spot::At { node_id: node_id.into() }, line: Some("line".into()), ..Place::default() }
}

const LINE: &str = r#"{"kind": "passage", "id": "line", "voiceId": null, "text": "Well?", "next": null}"#;

#[test]
fn what_it_waited_for_can_be_gone() {
    let now = conversation(LINE);
    let (game, mut values) = (Game::default(), Values::default());
    let place = saved_at("check");
    let seen = look(&now, &place, &game, &values);
    assert_eq!((seen.standing, seen.line.map(|line| line.node.id.as_str())), (Standing::Missing, Some("line")));
    assert_eq!(answer(&now, &place, "check", true, &mut values), Err(Refusal::Unasked));
    assert_eq!(choose(&now, &place, "option", &game, &values), Err(Refusal::Absent));
    assert_eq!(proceed(&now, &place, &game, &values), Err(Refusal::NotContinuing));
    assert_eq!(values, Values::default());
}

#[test]
fn the_line_can_be_gone_while_what_came_after_it_is_there() {
    let now = conversation(r#"{"kind": "options", "id": "ways", "options": [{"id": "leave", "text": "Leave.", "next": null}]}"#);
    let (game, values) = (Game::default(), Values::default());
    let place = saved_at("ways");
    let seen = look(&now, &place, &game, &values);
    assert_eq!((seen.standing, seen.line.is_none(), seen.choices.len()), (Standing::Open, true, 1));
    assert!(choose(&now, &place, "leave", &game, &values).is_ok());
}
