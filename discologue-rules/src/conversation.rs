use serde::Deserialize;

use crate::{Condition, Kind, Value};

const SCHEMA_VERSION: u32 = 4;

/// What a file holds: a Conversation, with the Voices and State Variables it uses.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Conversation {
    pub id: String,
    pub title: String,
    /// What game code calls it. Unique within the Game.
    pub identifier: String,
    /// The Entry Point.
    pub start_node_id: String,
    pub state_variables: Vec<StateVariable>,
    pub voices: Vec<Voice>,
    #[serde(rename = "nodes")]
    pub passages: Vec<Passage>,
}

impl Conversation {
    /// Fails with a message for a developer.
    pub fn from_json(json: &str) -> Result<Self, String> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Version {
            schema_version: u32,
        }
        let not_ours = |error: serde_json::Error| format!("This isn't a Conversation from Discologue: {error}");
        let Version { schema_version } = serde_json::from_str(json).map_err(not_ours)?;
        match schema_version {
            SCHEMA_VERSION => serde_json::from_str(json).map_err(not_ours),
            older if older < SCHEMA_VERSION => Err("This is from an older version of Discologue. Export it again.".to_string()),
            _ => Err("This is from a newer version of Discologue. Update the Discologue plugin.".to_string()),
        }
    }

    pub fn passage(&self, id: &str) -> Option<&Passage> {
        self.passages.iter().find(|passage| passage.id == id)
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Voice {
    pub id: String,
    /// Other Voices may have the same one.
    pub name: String,
    /// What game code calls it. Unique within the Game.
    pub identifier: String,
    #[serde(default)]
    pub title: String,
    /// Such as `#5cb0d6`.
    pub color: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StateVariable {
    pub id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub kind: Kind,
    pub scope: Scope,
    /// The Voice it belongs to, when character-scoped.
    pub voice_id: Option<String>,
    pub default_value: Value,
    #[serde(default)]
    pub enum_values: Vec<String>,
    #[serde(default)]
    pub description: String,
    /// Returns to its default each time the Conversation starts. Only when conversation-scoped.
    #[serde(default)]
    pub auto_reset: bool,
    pub deleted: Option<Deleted>,
}

impl StateVariable {
    pub fn allows(&self, value: &Value) -> bool {
        self.kind.holds(value)
            && match (self.kind, value) {
                (Kind::Enum, Value::Text(value)) => self.enum_values.contains(value),
                _ => true,
            }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Scope {
    Global,
    Character,
    Conversation,
}

/// Whether it was deleted by itself, or went away with its Voice.
#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Deleted {
    Itself,
    Voice,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Passage {
    pub id: String,
    pub title: String,
    /// None until a writer picks a Voice.
    pub voice_id: Option<String>,
    pub text: String,
    /// Only a label.
    #[serde(default)]
    pub skill_check: String,
    pub options: Vec<ResponseOption>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResponseOption {
    pub id: String,
    /// Empty for one that only continues.
    pub text: String,
    /// None when it ends the Conversation.
    pub target_id: Option<String>,
    pub condition: Option<Condition>,
    /// While its Condition isn't met, players don't see it at all. Otherwise they see it as locked.
    #[serde(default)]
    pub hide_when_unmet: bool,
    pub mutations: Vec<Mutation>,
    pub signals: Vec<Signal>,
    #[serde(default)]
    pub tone_tag: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Mutation {
    /// None while unfinished.
    pub variable_id: Option<String>,
    pub op: MutationOp,
    /// Means nothing for a toggle.
    pub value: Value,
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MutationOp {
    Set,
    Increment,
    Toggle,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Signal {
    pub name: String,
    pub fields: Vec<SignalField>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct SignalField {
    pub name: String,
    pub value: Value,
}
