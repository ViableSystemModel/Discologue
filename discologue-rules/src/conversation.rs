use std::cmp::Ordering;

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

use crate::{Condition, Kind, Value};

const SCHEMA_VERSION: u32 = 5;

/// What a Conversation's file holds. An exported one has the Voices and State Variables it uses. A
/// pulled one has only its own State Variables, as the rest is in the Game's file.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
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

/// What a pulled Game's own file holds: what its Conversations share.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedDefinitions {
    /// Of the Game, as is the name.
    pub id: String,
    pub name: String,
    pub state_variables: Vec<StateVariable>,
    pub voices: Vec<Voice>,
}

impl SharedDefinitions {
    /// Fails with a message for a developer.
    pub fn from_json(json: &str) -> Result<Self, String> {
        read(json, "This isn't a Game from Discologue")
    }

    pub fn to_json(&self) -> String {
        write(self)
    }
}

/// With the version of the format.
fn write(content: &impl Serialize) -> String {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Versioned<'a, Content> {
        schema_version: u32,
        #[serde(flatten)]
        content: &'a Content,
    }
    let text = serde_json::to_string_pretty(&Versioned { schema_version: SCHEMA_VERSION, content });
    text.expect("this only has what JSON can hold") + "\n"
}

fn read<Content: DeserializeOwned>(json: &str, otherwise: &str) -> Result<Content, String> {
    match version_of(json, otherwise)? {
        Version::Current => parse(json, otherwise),
        Version::Older => Err("This is from an older version of Discologue. Pull or export it again.".to_string()),
    }
}

/// Reads parts that no version has changed, also from a file that's too old to play. A Pull has to
/// know whose files it replaces.
pub fn read_unchanging<Part: DeserializeOwned>(json: &str) -> Result<Part, String> {
    let otherwise = "This isn't from Discologue";
    version_of(json, otherwise).and_then(|_| parse(json, otherwise))
}

enum Version {
    Current,
    Older,
}

/// Fails for a newer one, as nobody can know what that has.
fn version_of(json: &str, otherwise: &str) -> Result<Version, String> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Versioned {
        schema_version: u32,
    }
    let Versioned { schema_version } = parse(json, otherwise)?;
    match schema_version.cmp(&SCHEMA_VERSION) {
        Ordering::Equal => Ok(Version::Current),
        Ordering::Less => Ok(Version::Older),
        Ordering::Greater => Err("This is from a newer version of Discologue. Update the Discologue plugin.".to_string()),
    }
}

fn parse<Content: DeserializeOwned>(json: &str, otherwise: &str) -> Result<Content, String> {
    serde_json::from_str(json).map_err(|error| format!("{otherwise}: {error}"))
}

impl Conversation {
    /// Fails with a message for a developer.
    pub fn from_json(json: &str) -> Result<Self, String> {
        read(json, "This isn't a Conversation from Discologue")
    }

    pub fn to_json(&self) -> String {
        write(self)
    }

    pub fn passage(&self, id: &str) -> Option<&Passage> {
        self.passages.iter().find(|passage| passage.id == id)
    }

    /// Those of every Passage.
    pub fn skill_checks(&self) -> impl Iterator<Item = &SkillCheck> {
        self.passages.iter().flat_map(|passage| {
            let of_options = passage.options.iter().filter_map(|option| option.check.as_ref());
            passage.check.iter().chain(of_options)
        })
    }

    /// None when it was deleted, also with its Passage or Response Option.
    pub fn skill_check(&self, id: &str) -> Option<&SkillCheck> {
        self.skill_checks().find(|check| check.id == id)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Voice {
    pub id: String,
    /// Other Voices may have the same one.
    pub name: String,
    /// What game code calls it. Unique within the Game.
    pub identifier: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub title: String,
    /// Such as `#5cb0d6`.
    pub color: String,
    /// The picture's file, from the folder that the Game's file is in. Exported files don't have it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub portrait: Option<String>,
    /// Passages may still have it, but it can't be the skill of a Skill Check.
    #[serde(default, skip_serializing_if = "is_false")]
    pub deleted: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StateVariable {
    pub id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub kind: Kind,
    pub scope: Scope,
    /// The Voice it belongs to, when character-scoped.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub voice_id: Option<String>,
    pub default_value: Value,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub enum_values: Vec<String>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub description: String,
    /// Returns to its default each time the Conversation starts. Only when conversation-scoped.
    #[serde(default, skip_serializing_if = "is_false")]
    pub auto_reset: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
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

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Scope {
    Global,
    Character,
    Conversation,
}

/// Whether it was deleted by itself, or went away with its Voice.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Deleted {
    Itself,
    Voice,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Passage {
    pub id: String,
    pub title: String,
    /// None until a writer picks a Voice.
    pub voice_id: Option<String>,
    pub text: String,
    /// A Passive one, attempted before the Passage arrives. Success shows it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub check: Option<SkillCheck>,
    pub options: Vec<ResponseOption>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResponseOption {
    pub id: String,
    /// Empty for one that only continues.
    pub text: String,
    /// Where it leads, or where success leads when it has an Active Skill Check. None when that ends
    /// the Conversation.
    pub target_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub condition: Option<Condition>,
    /// While it's unavailable, players don't see it at all. Otherwise they see it as locked.
    #[serde(default, skip_serializing_if = "is_false")]
    pub hide_when_unmet: bool,
    pub mutations: Vec<Mutation>,
    pub signals: Vec<Signal>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub tone_tag: String,
    /// An Active one is attempted by selecting it, and a Passive one before its Passage arrives.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub check: Option<SkillCheck>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillCheck {
    pub id: String,
    /// Unique within the Conversation.
    pub name: String,
    /// Attempted without anyone choosing it. A Passage's own always is.
    #[serde(default, skip_serializing_if = "is_false")]
    pub passive: bool,
    /// It gets a Check Lock as soon as it was attempted.
    #[serde(default, skip_serializing_if = "is_false")]
    pub once_only: bool,
    /// The Voice that is the skill. None while unfinished.
    pub skill_id: Option<String>,
    /// What it means is up to the game.
    pub difficulty: f64,
    pub success: Outcome,
    pub failure: Outcome,
    /// None when failure ends the Conversation, also because nobody has chosen yet. Means nothing for a
    /// Passive one on a Response Option.
    pub failure_target_id: Option<String>,
}

/// What a result of a Skill Check does, besides leading somewhere.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Outcome {
    pub mutations: Vec<Mutation>,
    pub signals: Vec<Signal>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Mutation {
    /// Without a State Variable while unfinished, like the next two.
    Set { variable_id: Option<String>, value: Value },
    Increment { variable_id: Option<String>, value: Value },
    Toggle { variable_id: Option<String> },
    /// Gives a Skill Check of the same Conversation a Check Lock.
    Lock { check_id: String },
    Unlock { check_id: String },
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Signal {
    pub name: String,
    pub fields: Vec<SignalField>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SignalField {
    pub name: String,
    pub value: Value,
}

fn is_false(value: &bool) -> bool {
    !value
}
