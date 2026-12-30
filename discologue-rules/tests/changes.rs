//! What becomes of a game that was saved while it waited, when a writer changed the Skill Check since.

use discologue_rules::{Attempt, Conversation, Game, Place, Standing, Step, Values, Visit, answer, choose, look, settle};

/// A Response Option with a Skill Check that's attempted once, unless its Condition isn't met.
fn conversation(passive: bool, talked: bool) -> Conversation {
    let nothing = r#"{"mutations": [], "signals": []}"#;
    Conversation::from_json(&format!(
        r##"{{"schemaVersion": 5, "id": "1", "title": "", "identifier": "gate", "subtitle": "", "startNodeId": "gate",
            "stateVariables": [{{"id": "2", "name": "talked", "type": "boolean", "scope": "global", "defaultValue": {talked}}}],
            "voices": [{{"id": "3", "name": "Logic", "identifier": "logic", "color": "#ffffff"}}],
            "nodes": [
                {{"id": "gate", "title": "", "voiceId": null, "text": "", "position": {{"x": 0, "y": 0}}, "options": [
                    {{"id": "leave", "text": "", "targetId": null, "mutations": [], "signals": []}},
                    {{"id": "talk", "text": "", "targetId": "yard", "mutations": [], "signals": [],
                        "condition": {{"kind": "compare", "variableId": "2", "op": "eq", "value": false}},
                        "check": {{"id": "4", "name": "talk", "passive": {passive}, "skillId": "3", "difficulty": 1,
                            "failureTargetId": "yard", "success": {nothing}, "failure": {nothing}}}}}
                ]}},
                {{"id": "yard", "title": "", "voiceId": null, "text": "", "position": {{"x": 0, "y": 0}}, "options": []}}
            ]}}"##
    ))
    .unwrap()
}

/// Where it waits for the only Skill Check there is.
fn waiting(chosen: bool) -> Place {
    let asks = Some(Attempt { check_id: "4".into(), chosen });
    Place::Passage(Visit { passage_id: "gate".into(), arrived: true, asks, ..Visit::default() })
}

fn loaded(conversation: &Conversation, saved: Place) -> (Game, Place) {
    let mut game = Game::default();
    game.add(&conversation.voices, &conversation.state_variables);
    let place = settle(conversation, saved, &game, &Values::default());
    (game, place)
}

#[test]
fn a_passive_one_that_became_active_has_to_be_chosen() {
    let now = conversation(false, false);
    let (game, place) = loaded(&now, waiting(false));
    let mut values = Values::default();
    let seen = look(&now, &place, &game, &values);
    assert_eq!((seen.standing, seen.choices.len()), (Standing::Open, 2));
    let Step { to, .. } = choose(&now, &place, "talk", &game, &mut values).unwrap();
    assert_eq!(to, waiting(true));
}

#[test]
fn an_active_one_that_became_passive_is_only_asked_if_its_condition_is_met() {
    // Choosing it may have changed that.
    let now = conversation(true, true);
    let (game, place) = loaded(&now, waiting(true));
    assert_eq!(look(&now, &place, &game, &Values::default()).standing, Standing::Open);

    let now = conversation(true, false);
    let (game, place) = loaded(&now, waiting(true));
    assert_eq!(place, waiting(false));
    let mut values = Values::default();
    let Step { to, .. } = answer(&now, &place, "4", false, &game, &mut values).unwrap();
    let to = settle(&now, to, &game, &values);
    // Failing it no longer leads anywhere.
    assert_eq!((to.passage_id(), look(&now, &to, &game, &values).standing), (Some("gate"), Standing::Open));
}
