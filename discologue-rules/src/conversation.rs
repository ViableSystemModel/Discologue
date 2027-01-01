use std::cmp::Ordering;

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

use crate::{Condition, Kind, Value};

const SCHEMA_VERSION: u32 = 10;

/// What a Conversation's file holds. An exported one has the Voices and State Variables it uses. A
/// pulled one has only its own State Variables, as the rest is in the Game's file.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Conversation {
    pub id: String,
    pub title: String,
    /// What game code calls it. Unique within the Game.
    pub identifier: String,
    /// The Node that it starts with. None when it ends at once.
    pub start: Target,
    pub state_variables: Vec<StateVariable>,
    pub voices: Vec<Voice>,
    /// Without Stacks and portals, which are only for writing.
    pub nodes: Vec<Node>,
}

/// The id of a Node to go to. None ends the Conversation.
pub type Target = Option<String>;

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

    pub fn node(&self, id: &str) -> Option<&Node> {
        self.nodes.iter().find(|node| node.id == id)
    }

    pub fn checks(&self) -> impl Iterator<Item = (&Node, &Check)> {
        self.nodes.iter().filter_map(|node| match &node.content {
            Content::Check(check) => Some((node, check)),
            _ => None,
        })
    }

    /// None when it was deleted.
    pub fn check(&self, id: &str) -> Option<&Check> {
        self.checks().find(|(node, _)| node.id == id).map(|(_, check)| check)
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
    /// Nodes may still have it.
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

/// Does one thing, and then goes on to another.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Node {
    pub id: String,
    /// What the writer calls it, if anything.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub name: String,
    #[serde(flatten)]
    pub content: Content,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Content {
    Passage(Passage),
    Options(Options),
    Check(Check),
    Branch(Branch),
    Sequence(Sequence),
    Effect(Effect),
}

/// One line.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Passage {
    /// None until a writer picks a Voice.
    pub voice_id: Option<String>,
    pub text: String,
    pub next: Target,
}

/// What the player can say.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Options {
    pub options: Vec<ResponseOption>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResponseOption {
    pub id: String,
    /// Empty for one that only continues.
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub condition: Option<Condition>,
    /// While it's unavailable, players don't see it at all. Otherwise they see it as locked.
    #[serde(default, skip_serializing_if = "is_false")]
    pub hide_when_unmet: bool,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub tone_tag: String,
    pub next: Target,
}

/// The game decides whether it succeeds.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Check {
    /// What game code calls it. Unique within the Conversation.
    pub code: String,
    /// It can be attempted once in a playthrough, whatever unlocks it.
    #[serde(default, skip_serializing_if = "is_false")]
    pub once_only: bool,
    /// Players hear nothing of it unless it succeeds.
    #[serde(default, skip_serializing_if = "is_false")]
    pub secret: bool,
    /// None unless a writer picks one.
    pub voice_id: Option<String>,
    /// What it means is up to the game.
    pub difficulty: f64,
    pub success: Target,
    pub failure: Target,
}

/// Goes the way of the first case whose Condition is met.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Branch {
    pub cases: Vec<Case>,
    pub otherwise: Target,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Case {
    pub id: String,
    /// None while unfinished. It's passed over then.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub condition: Option<Condition>,
    pub next: Target,
}

/// Goes another way each time it's reached in a playthrough.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Sequence {
    pub turns: Vec<Turn>,
    pub after: AfterLast,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Turn {
    pub id: String,
    pub next: Target,
}

/// What a Sequence does once it went every way.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AfterLast {
    /// The last way again, every time.
    Stay,
    /// All of them again, from the first.
    Loop,
}

/// Changes State Variables and Check Locks, and sends Signals.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Effect {
    pub mutations: Vec<Mutation>,
    pub signals: Vec<Signal>,
    pub next: Target,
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
