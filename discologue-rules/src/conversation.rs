use std::cmp::Ordering;

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

use crate::{Condition, Kind, Value};

const SCHEMA_VERSION: u32 = 8;

/// What a Conversation's file holds. An exported one has the Voices and State Variables it uses. A
/// pulled one has only its own State Variables, as the rest is in the Game's file.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Conversation {
    pub id: String,
    pub title: String,
    /// What game code calls it. Unique within the Game.
    pub identifier: String,
    /// The Entry Point, for when no Opening can be used.
    pub start_node_id: String,
    /// In the order they're tried.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub openings: Vec<Opening>,
    pub state_variables: Vec<StateVariable>,
    pub voices: Vec<Voice>,
    #[serde(rename = "nodes")]
    pub passages: Vec<Passage>,
}

/// A way for the Conversation to begin that isn't its Entry Point.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Opening {
    pub id: String,
    /// None while unfinished. It's passed over then, as it is without somewhere to go.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub condition: Option<Condition>,
    /// May have been deleted.
    pub target_id: Option<String>,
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
}

/// What a file with this holds. It adds the version of the format, and a Pull adds what games have no
/// use for.
pub fn to_json(content: &impl Serialize) -> String {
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

    pub fn passage(&self, id: &str) -> Option<&Passage> {
        self.passages.iter().find(|passage| passage.id == id)
    }

    /// Those of every Passage.
    pub fn checks(&self) -> impl Iterator<Item = &Check> {
        self.passages.iter().flat_map(|passage| {
            let of_options = passage.options.iter().filter_map(|option| option.check.as_ref());
            passage.check.iter().chain(of_options)
        })
    }

    /// None when it was deleted, also with its Passage or Response Option.
    pub fn check(&self, id: &str) -> Option<&Check> {
        self.checks().find(|check| check.id == id)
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
    /// Passages and Checks may still have it.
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
    /// For when none of its Alternates can be used.
    pub text: String,
    /// In the order they're tried.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub alternates: Vec<Alternate>,
    /// A Passive one, attempted before the Passage arrives. Success shows it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub check: Option<Check>,
    /// The Passage that comes next, with `proceed`, when it has no Response Options. None when the
    /// Conversation ends then. Means nothing while it has some.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_id: Option<String>,
    pub options: Vec<ResponseOption>,
}

/// Another version of a Passage's line.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Alternate {
    pub id: String,
    pub text: String,
    /// None while unfinished. It's passed over then.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub condition: Option<Condition>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResponseOption {
    pub id: String,
    /// Empty for one that only continues.
    pub text: String,
    /// Where it leads, or where success leads when it has an Active Check. None when that ends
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
    pub check: Option<Check>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Check {
    pub id: String,
    /// Unique within the Conversation.
    pub name: String,
    /// Attempted without anyone choosing it. A Passage's own always is.
    #[serde(default, skip_serializing_if = "is_false")]
    pub passive: bool,
    /// It can be attempted once in a playthrough, whatever unlocks it.
    #[serde(default, skip_serializing_if = "is_false")]
    pub once_only: bool,
    /// None unless a writer picks one.
    pub voice_id: Option<String>,
    /// What it means is up to the game.
    pub difficulty: f64,
    pub success: Outcome,
    pub failure: Outcome,
    /// None when failure ends the Conversation, also because nobody has chosen yet. Means nothing for a
    /// Passive one on a Response Option.
    pub failure_target_id: Option<String>,
    /// Only for a Passage's own Check. Where success leads once the Passage has been shown, with
    /// `proceed`. Failure doesn't show the Passage. None lets it go on as it would without a Check.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub success_target_id: Option<String>,
}

/// What a result of a Check does, besides leading somewhere.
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
    /// Gives a Check of the same Conversation a Check Lock.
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
