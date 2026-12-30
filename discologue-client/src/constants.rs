//! `DiscoState`, the script with a constant for each State Variable, Skill Check, Conversation and Voice.

use std::collections::BTreeMap;
use std::fmt::Write;

use discologue_rules::{Conversation, Game, Scope, SharedDefinitions, StateVariable};

/// Constant names and what they hold, with a comment.
type Constants = BTreeMap<String, (String, String)>;

/// A Voice or a Conversation, with what belongs to it.
struct Group<'a> {
    id: &'a str,
    variables: Vec<&'a StateVariable>,
    checks: Constants,
}

impl<'a> Group<'a> {
    fn new(id: &'a str) -> Self {
        Group { id, variables: vec![], checks: Constants::new() }
    }
}

/// The text of the script. `is_reserved` tells which names Godot doesn't allow.
///
/// A class can't have the name of another class in the project, such as `Game`, but a constant can.
/// So the classes have other names, and constants stand for them.
pub fn script(shared: Option<&SharedDefinitions>, conversations: &[Conversation], is_reserved: impl Fn(&str) -> bool) -> String {
    let mut game = Game::default();
    shared.iter().for_each(|shared| game.add(&shared.voices, &shared.state_variables));
    conversations.iter().for_each(|each| game.add(&each.voices, &each.state_variables));

    // Those without State Variables are there too: a game uses the id of a Voice to lock Skill Checks.
    let mut by_voice: BTreeMap<&str, Group> = BTreeMap::new();
    for voice in game.voices() {
        by_voice.insert(&voice.identifier, Group::new(&voice.id));
    }
    let mut global = vec![];
    for variable in game.variables() {
        match variable.scope {
            Scope::Global => global.push(variable),
            Scope::Character => {
                if let Some(voice) = variable.voice_id.as_deref().and_then(|id| game.voice(id)) {
                    by_voice.entry(&voice.identifier).or_insert_with(|| Group::new(&voice.id)).variables.push(variable);
                }
            }
            // Each is in the file of the Conversation it belongs to.
            Scope::Conversation => {}
        }
    }
    let mut by_conversation: BTreeMap<&str, Group> = BTreeMap::new();
    for conversation in conversations {
        let own = conversation.state_variables.iter().filter_map(|variable| game.variable(&variable.id));
        let variables = own.filter(|variable| variable.scope == Scope::Conversation).collect();
        let checks = check_ids(conversation, &is_reserved);
        by_conversation.insert(&conversation.identifier, Group { id: &conversation.id, variables, checks });
    }

    let mut text = String::from(
        "# Made by the Discologue plugin from the files in this folder. Changes to it are lost.\n\
         class_name DiscoState\n\n\n\
         const Game = _Game\nconst Voices = _Voices\nconst Conversations = _Conversations\n",
    );
    write_class(&mut text, "_Game", &ids(global, &is_reserved));
    for (group, kind, members) in [("_Voices", "_Voice_", by_voice), ("_Conversations", "_Conversation_", by_conversation)] {
        let mut names = Constants::new();
        let mut classes = vec![];
        for (identifier, Group { id, variables, checks }) in members {
            let class = format!("{kind}{identifier}");
            names.insert(free_name(identifier, &names, &is_reserved), (String::new(), class.clone()));
            let mut constants = ids(variables, &is_reserved);
            // State Variables are in capitals, so these are free.
            constants.insert("Id".to_string(), (String::new(), format!("\"{id}\"")));
            if !checks.is_empty() {
                constants.insert("Checks".to_string(), (String::new(), format!("_Checks_{identifier}")));
            }
            classes.push((class, constants));
            if !checks.is_empty() {
                classes.push((format!("_Checks_{identifier}"), checks));
            }
        }
        write_class(&mut text, group, &names);
        for (class, constants) in classes {
            write_class(&mut text, &class, &constants);
        }
    }
    text
}

fn ids(mut variables: Vec<&StateVariable>, is_reserved: impl Fn(&str) -> bool) -> Constants {
    // Names differ in more than case, so this always gives the same order.
    variables.sort_by_key(|variable| variable.name.to_uppercase());
    let mut constants = Constants::new();
    for variable in variables {
        let name = free_name(&variable.name.to_uppercase(), &constants, &is_reserved);
        constants.insert(name, (variable.description.clone(), format!("\"{}\"", variable.id)));
    }
    constants
}

fn check_ids(conversation: &Conversation, is_reserved: impl Fn(&str) -> bool) -> Constants {
    let mut checks: Vec<_> = conversation.skill_checks().collect();
    checks.sort_by_key(|check| check.name.to_uppercase());
    let mut constants = Constants::new();
    for check in checks {
        let name = free_name(&check.name.to_uppercase(), &constants, &is_reserved);
        constants.insert(name, (String::new(), format!("\"{}\"", check.id)));
    }
    constants
}

fn free_name(wanted: &str, taken: &Constants, is_reserved: impl Fn(&str) -> bool) -> String {
    let mut name = wanted.to_string();
    while KEYWORDS.contains(&name.as_str()) || is_reserved(&name) || taken.contains_key(&name) {
        name.push('_');
    }
    name
}

fn write_class(text: &mut String, name: &str, constants: &Constants) {
    write!(text, "\n\nclass {name}:\n").unwrap();
    if constants.is_empty() {
        text.push_str("\tpass\n");
    }
    for (constant, (comment, value)) in constants {
        for line in comment.lines() {
            writeln!(text, "\t## {line}").unwrap();
        }
        writeln!(text, "\tconst {constant} = {value}").unwrap();
    }
}

/// What GDScript refuses as the name of a constant, besides Godot's own classes.
const KEYWORDS: &[&str] = &[
    "_", "and", "as", "assert", "await", "bool", "break", "breakpoint", "class", "class_name", "const", "continue", "elif",
    "else", "enum", "extends", "false", "float", "for", "func", "if", "in", "int", "is", "namespace", "not", "null", "or",
    "pass", "preload", "return", "script", "self", "signal", "static", "super", "trait", "true", "var", "void", "while",
    "yield",
];

/// Other tools may read the names, so they're checked here and not only by Godot.
#[cfg(test)]
mod tests {
    use super::*;

    fn variable(id: &str, name: &str, scope: &str, more: &str) -> String {
        format!(r#"{{"id": "{id}", "name": "{name}", "type": "number", "scope": "{scope}", "defaultValue": 0{more}}}"#)
    }

    /// The first Skill Check is the Passage's own.
    fn conversation(identifier: &str, variables: &[String], checks: &[(&str, &str)]) -> Conversation {
        let check = |(id, name): &(&str, &str)| {
            format!(
                r#""check": {{
                    "id": "{id}", "name": "{name}", "passive": true, "skillId": null, "difficulty": 1, "failureTargetId": null,
                    "success": {{"mutations": [], "signals": []}}, "failure": {{"mutations": [], "signals": []}}
                }}"#
            )
        };
        let option = |of: &(&str, &str)| {
            format!(r#"{{"id": "1", "text": "", "targetId": null, "mutations": [], "signals": [], {}}}"#, check(of))
        };
        let own = checks.first().map(|first| check(first) + ",").unwrap_or_default();
        Conversation::from_json(&format!(
            r##"{{"schemaVersion": 5, "id": "{identifier}", "title": "", "identifier": "{identifier}", "subtitle": "", "startNodeId": "1",
                "nodes": [{{"id": "1", "title": "", "voiceId": null, "text": "", "position": {{"x": 0, "y": 0}}, {own} "options": [{}]}}],
                "stateVariables": [{}], "voices": [
                    {{"id": "7", "name": "Guard", "identifier": "guard1", "color": "#ffffff"}},
                    {{"id": "8", "name": "Self", "identifier": "self", "color": "#ffffff"}},
                    {{"id": "10", "name": "Rhetoric", "identifier": "rhetoric", "color": "#ffffff"}},
                    {{"id": "14", "name": "Gone", "identifier": "gone", "color": "#ffffff", "deleted": true}}
                ]}}"##,
            checks.iter().skip(1).map(option).collect::<Vec<_>>().join(","),
            variables.join(",")
        ))
        .unwrap()
    }

    #[test]
    fn groups_ids_by_what_they_belong_to() {
        let days = variable("1", "days_left", "global", r#", "description": "Until the ship leaves.\nCounts down.""#);
        let warehouse = conversation(
            "warehouse_intro",
            &[
                days.clone(),
                variable("2", "trust", "character", r#", "voiceId": "7""#),
                variable("3", "trust", "character", r#", "voiceId": "8""#),
                variable("4", "door_open", "conversation", ""),
                variable("5", "gone", "global", r#", "deleted": "itself""#),
                variable("6", "os", "global", ""),
                variable("9", "os_", "global", ""),
            ],
            &[("11", "pick_lock"), ("12", "os")],
        );
        // It only has Skill Checks of its own, and the identifier of a Voice.
        let guard = conversation("guard1", &[], &[("13", "persuade")]);
        let pier = conversation("pier", &[days], &[]);
        let made = script(None, &[warehouse.clone(), guard.clone(), pier.clone()], |name| name == "OS");
        let expected = r#"# Made by the Discologue plugin from the files in this folder. Changes to it are lost.
class_name DiscoState


const Game = _Game
const Voices = _Voices
const Conversations = _Conversations


class _Game:
	## Until the ship leaves.
	## Counts down.
	const DAYS_LEFT = "1"
	const OS_ = "6"
	const OS__ = "9"


class _Voices:
	const guard1 = _Voice_guard1
	const rhetoric = _Voice_rhetoric
	const self_ = _Voice_self


class _Voice_guard1:
	const Id = "7"
	const TRUST = "2"


class _Voice_rhetoric:
	const Id = "10"


class _Voice_self:
	const Id = "8"
	const TRUST = "3"


class _Conversations:
	const guard1 = _Conversation_guard1
	const pier = _Conversation_pier
	const warehouse_intro = _Conversation_warehouse_intro


class _Conversation_guard1:
	const Checks = _Checks_guard1
	const Id = "guard1"


class _Checks_guard1:
	const PERSUADE = "13"


class _Conversation_pier:
	const Id = "pier"


class _Conversation_warehouse_intro:
	const Checks = _Checks_warehouse_intro
	const DOOR_OPEN = "4"
	const Id = "warehouse_intro"


class _Checks_warehouse_intro:
	const OS_ = "12"
	const PICK_LOCK = "11"
"#;
        assert_eq!(made, expected);

        // Pulled, with what they share in a file of its own.
        let (shared, own) = warehouse.state_variables.iter().cloned().partition(|each| each.scope != Scope::Conversation);
        let shared = SharedDefinitions { id: "1".into(), name: String::new(), state_variables: shared, voices: warehouse.voices.clone() };
        let warehouse = Conversation { state_variables: own, voices: vec![], ..warehouse };
        assert_eq!(script(Some(&shared), &[warehouse, guard, pier], |name| name == "OS"), expected);
    }
}
