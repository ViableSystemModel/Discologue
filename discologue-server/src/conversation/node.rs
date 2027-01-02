use spacetimedb::{SpacetimeType, ViewContext, table, view};

use super::access::read_conversation;
use super::rules::{Condition, Signal, StateMutation};
use super::scene::Position;
use crate::user_edit_event::UserEditEvent;

/// One line from a Voice. Its text lives in `text_update`.
#[derive(SpacetimeType, Clone, Debug, PartialEq)]
pub struct PassageNode {
    /// Empty until someone picks a Voice.
    pub voice_id: Option<u64>,
    /// Like every outlet: the Node it leads to, or nothing when it ends the Conversation. It stays when
    /// that Node is deleted, which also ends the Conversation, so that restoring the Node repairs it.
    pub next: Option<u64>,
}

/// The game decides whether it succeeds.
#[derive(SpacetimeType, Clone, Debug, PartialEq)]
pub struct CheckNode {
    /// What game code calls it. Unique within the Conversation, except among deleted ones.
    pub code: String,
    /// Such as the skill that it takes. Empty unless the writer picks one.
    pub voice_id: Option<u64>,
    /// What it means is up to the game.
    pub difficulty: f64,
    /// It can be attempted only once in a playthrough, whatever unlocks it.
    pub once_only: bool,
    pub success: Option<u64>,
    pub failure: Option<u64>,
}

#[derive(SpacetimeType, Clone, Debug, PartialEq)]
pub struct BranchCase {
    pub id: u64,
    /// Empty while unfinished. It's never met then.
    pub condition: Option<Condition>,
    pub next: Option<u64>,
}

/// Goes the way of the first case whose Condition is met.
#[derive(SpacetimeType, Clone, Debug, PartialEq)]
pub struct BranchNode {
    pub cases: Vec<BranchCase>,
    pub otherwise: Option<u64>,
}

#[derive(SpacetimeType, Clone, Debug, PartialEq)]
pub struct SequenceTurn {
    pub id: u64,
    pub next: Option<u64>,
}

/// What a Sequence does once it went every way.
#[derive(SpacetimeType, Clone, Copy, Debug, PartialEq)]
pub enum AfterLast {
    /// The last way again, every time.
    Stay,
    /// All of them again, from the first.
    Loop,
}

/// Goes another way each time it's reached in a playthrough.
#[derive(SpacetimeType, Clone, Debug, PartialEq)]
pub struct SequenceNode {
    pub turns: Vec<SequenceTurn>,
    pub after_last: AfterLast,
}

/// Changes State Variables and Check Locks, and sends Signals.
#[derive(SpacetimeType, Clone, Debug, PartialEq)]
pub struct EffectNode {
    pub mutations: Vec<StateMutation>,
    pub signals: Vec<Signal>,
    pub next: Option<u64>,
}

/// Several Nodes that follow each other. They say themselves that they're in it. Only for writing.
#[derive(SpacetimeType, Clone, Debug, PartialEq)]
pub struct StackNode {
    pub next: Option<u64>,
}

/// Goes on at its exit, without a link that runs there. Only for writing.
#[derive(SpacetimeType, Clone, Debug, PartialEq)]
pub struct PortalNode {
    pub exit_id: u64,
}

#[derive(SpacetimeType, Clone, Debug, PartialEq)]
pub struct ExitNode {
    /// Which of the editor's colors tells it and its portals from others.
    pub color: u32,
    pub next: Option<u64>,
}

/// What a Node does, which never becomes another kind.
#[derive(SpacetimeType, Clone, Debug, PartialEq)]
pub enum NodeContent {
    Passage(PassageNode),
    /// What the player can say. They are `response_option`s.
    Options,
    Check(CheckNode),
    Branch(BranchNode),
    Sequence(SequenceNode),
    Effect(EffectNode),
    Stack(StackNode),
    Portal(PortalNode),
    Exit(ExitNode),
}

impl NodeContent {
    /// The same, with every outlet leading where `to` says.
    pub fn retarget(&mut self, mut to: impl FnMut(Option<u64>) -> Option<u64>) {
        match self {
            NodeContent::Passage(PassageNode { next, .. })
            | NodeContent::Effect(EffectNode { next, .. })
            | NodeContent::Stack(StackNode { next })
            | NodeContent::Exit(ExitNode { next, .. }) => *next = to(*next),
            NodeContent::Check(check) => {
                check.success = to(check.success);
                check.failure = to(check.failure);
            }
            NodeContent::Branch(branch) => {
                branch.cases.iter_mut().for_each(|case| case.next = to(case.next));
                branch.otherwise = to(branch.otherwise);
            }
            NodeContent::Sequence(sequence) => sequence.turns.iter_mut().for_each(|turn| turn.next = to(turn.next)),
            NodeContent::Options | NodeContent::Portal(_) => {}
        }
    }

    pub fn voice_id(&self) -> Option<u64> {
        match self {
            NodeContent::Passage(passage) => passage.voice_id,
            NodeContent::Check(check) => check.voice_id,
            _ => None,
        }
    }

    /// Whether it can be in a Stack: it does one thing, and then always goes on the same way.
    pub fn stacks(&self) -> bool {
        matches!(self, NodeContent::Passage(_) | NodeContent::Effect(_))
    }
}

/// Where a Node is in a Stack. What it leads to itself means nothing meanwhile.
#[derive(SpacetimeType, Clone, Copy, Debug, PartialEq)]
pub struct StackPlace {
    pub stack_id: u64,
    /// Where it comes among the Stack's others, lowest first.
    pub place: f64,
}

/// One Node, without its text and its Response Options.
#[derive(Clone, Debug)]
#[table(accessor = node)]
pub struct Node {
    /// Made up at random by whoever creates it, so that an editor can go on working with a new Node
    /// before the server has it. Saved games know Checks and Sequences by this.
    #[primary_key]
    pub node_id: u64,

    #[index(btree)]
    pub conversation_id: u64,

    /// What the writer calls it. Empty when it goes by what's in it.
    pub name: String,

    pub position: Position,

    /// Empty while it's by itself. In a Stack that's deleted, it's as good as deleted too.
    pub within: Option<StackPlace>,

    pub content: NodeContent,

    pub created: UserEditEvent,

    pub updated: Option<UserEditEvent>,

    pub deleted: Option<UserEditEvent>,

    /// Only a Check can be: players hear nothing of it unless it succeeds. Not in `CheckNode`, as what's
    /// already stored can only get another column.
    #[default(false)]
    pub secret: bool,
}

/// One Response Option, without its text, which lives in `text_update`.
#[derive(Clone, Debug)]
#[table(accessor = response_option)]
pub struct ResponseOption {
    /// Made up at random by whoever creates it, like a Node's.
    #[primary_key]
    pub response_option_id: u64,

    /// The Options it's one of.
    #[index(btree)]
    pub node_id: u64,

    /// Where it comes among the others, lowest first.
    pub place: f64,

    pub condition: Option<Condition>,

    /// While it's unavailable, players don't see it at all. Otherwise they see it as locked.
    pub hide_when_unmet: bool,

    /// Only shown.
    pub tone_tag: Option<String>,

    pub next: Option<u64>,

    pub created: UserEditEvent,

    pub updated: Option<UserEditEvent>,

    pub deleted: Option<UserEditEvent>,
}

/// A Conversation's Nodes. Includes deleted ones, since they can be restored.
#[view(accessor = conversation_nodes, public)]
pub fn conversation_nodes(ctx: &ViewContext, conversation_id: u64) -> Vec<Node> {
    if read_conversation(ctx, conversation_id).is_none() {
        return vec![];
    }
    ctx.db.node().conversation_id().filter(conversation_id).collect()
}

/// The Response Options in all of a Conversation's Options. Includes deleted ones, since they can be
/// restored.
#[view(accessor = conversation_response_options, public)]
pub fn conversation_response_options(ctx: &ViewContext, conversation_id: u64) -> Vec<ResponseOption> {
    if read_conversation(ctx, conversation_id).is_none() {
        return vec![];
    }
    ctx.db
        .node()
        .conversation_id()
        .filter(conversation_id)
        .filter(|node| node.content == NodeContent::Options)
        .flat_map(|node| ctx.db.response_option().node_id().filter(node.node_id))
        .collect()
}
