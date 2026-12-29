//! `DiscoState`, the script with a constant for each State Variable.

use std::collections::BTreeMap;
use std::fmt::Write;

use discologue_rules::{Conversation, Game, Scope, SharedDefinitions, StateVariable};

/// Constant names and what they hold, with a comment.
type Constants = BTreeMap<String, (String, String)>;

/// The text of the script. `is_reserved` tells which names Godot doesn't allow.
///
/// A class can't have the name of another class in the project, such as `Game`, but a constant can.
/// So the classes have other names, and constants stand for them.
pub fn script(shared: Option<&SharedDefinitions>, conversations: &[Conversation], is_reserved: impl Fn(&str) -> bool) -> String {
    let mut game = Game::default();
    shared.iter().for_each(|shared| game.add(&shared.voices, &shared.state_variables));
    conversations.iter().for_each(|each| game.add(&each.voices, &each.state_variables));

    let mut global = vec![];
    let mut by_voice: BTreeMap<&str, Vec<&StateVariable>> = BTreeMap::new();
    for variable in game.variables() {
        match variable.scope {
            Scope::Global => global.push(variable),
            Scope::Character => {
                if let Some(voice) = variable.voice_id.as_deref().and_then(|id| game.voice(id)) {
                    by_voice.entry(&voice.identifier).or_default().push(variable);
                }
            }
            // Each is in the file of the Conversation it belongs to.
            Scope::Conversation => {}
        }
    }
    let mut by_conversation: BTreeMap<&str, Vec<&StateVariable>> = BTreeMap::new();
    for conversation in conversations {
        let own = conversation.state_variables.iter().filter_map(|variable| game.variable(&variable.id));
        let own: Vec<_> = own.filter(|variable| variable.scope == Scope::Conversation).collect();
        if !own.is_empty() {
            by_conversation.insert(&conversation.identifier, own);
        }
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
        for (identifier, variables) in members {
            let class = format!("{kind}{identifier}");
            names.insert(free_name(identifier, &names, &is_reserved), (String::new(), class.clone()));
            classes.push((class, ids(variables, &is_reserved)));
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

    fn conversation(identifier: &str, variables: &[String]) -> Conversation {
        Conversation::from_json(&format!(
            r##"{{"schemaVersion": 4, "id": "{identifier}", "title": "", "identifier": "{identifier}", "subtitle": "", "startNodeId": "1",
                "nodes": [], "stateVariables": [{}], "voices": [
                    {{"id": "7", "name": "Guard", "identifier": "guard1", "color": "#ffffff"}},
                    {{"id": "8", "name": "Self", "identifier": "self", "color": "#ffffff"}}
                ]}}"##,
            variables.join(",")
        ))
        .unwrap()
    }

    #[test]
    fn groups_state_variables_by_what_they_belong_to() {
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
        );
        let made = script(None, &[warehouse.clone(), conversation("pier", &[days])], |name| name == "OS");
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
	const self_ = _Voice_self


class _Voice_guard1:
	const TRUST = "2"


class _Voice_self:
	const TRUST = "3"


class _Conversations:
	const warehouse_intro = _Conversation_warehouse_intro


class _Conversation_warehouse_intro:
	const DOOR_OPEN = "4"
"#;
        assert_eq!(made, expected);

        // Pulled, with what they share in a file of its own.
        let (shared, own) = warehouse.state_variables.iter().cloned().partition(|each| each.scope != Scope::Conversation);
        let shared = SharedDefinitions { id: "1".into(), name: String::new(), state_variables: shared, voices: warehouse.voices.clone() };
        let warehouse = Conversation { state_variables: own, voices: vec![], ..warehouse };
        assert_eq!(script(Some(&shared), &[warehouse], |name| name == "OS"), expected);
    }
}
