//! Unchanging copies of Conversations, which releases are made of. A Conversation that nobody has
//! changed since keeps its copy, so many releases can have the same one.
//!
//! Only what isn't deleted is copied, and texts as what they were at that moment. Nothing here asks
//! who wants to know: that's up to `crate::release`.

use std::collections::HashMap;

use spacetimedb::{CtxDbRead, ReducerContext, SpacetimeType, Table, Timestamp, table};

use super::access::game_of;
use super::node::{Node, NodeContent, ResponseOption, StackPlace, node__view, response_option__view};
use super::rules::Condition;
use super::scene::{Conversation, Position, conversation__view};
use super::text::text_update__view;
use crate::state_variable::{StateValue, StateVariable, StateVariableType, state_variables_of_conversation};
use crate::user_edit_event::UserEditEvent;

#[derive(Clone, Debug, PartialEq)]
#[table(accessor = conversation_copy)]
pub struct ConversationCopy {
    /// 0 until it's stored, as in everything below.
    #[primary_key]
    #[auto_inc]
    pub conversation_copy_id: u64,

    #[index(btree)]
    pub conversation_id: u64,

    /// The one that owned it.
    pub team_id: u64,

    pub name: String,

    /// What it was then. Games go by the current one.
    pub identifier: String,

    pub start: Option<u64>,

    pub start_position: Position,

    /// The last time that anything in the Conversation was changed, deleted things and texts
    /// included.
    pub changed_at: Timestamp,
}

#[derive(SpacetimeType, Clone, Debug, PartialEq)]
pub struct ResponseOptionCopy {
    pub response_option_id: u64,
    pub text: String,
    pub damaged: bool,
    pub condition: Option<Condition>,
    pub hide_when_unmet: bool,
    pub tone_tag: Option<String>,
    pub next: Option<u64>,
}

/// As in a Node, but nothing leads to one that isn't there, or to one in a Stack rather than to the
/// Stack.
#[derive(Clone, Debug, PartialEq)]
#[table(accessor = node_copy)]
pub struct NodeCopy {
    #[primary_key]
    #[auto_inc]
    pub node_copy_id: u64,

    #[index(btree)]
    pub conversation_copy_id: u64,

    pub node_id: u64,

    pub name: String,

    pub position: Position,

    pub within: Option<StackPlace>,

    pub content: NodeContent,

    /// The Response Options of Options, in order.
    pub options: Vec<ResponseOptionCopy>,

    /// Of a Passage.
    pub text: String,

    /// Part of the text couldn't be read, and is missing from it.
    pub damaged: bool,

    pub created_at: Timestamp,

    #[default(false)]
    pub secret: bool,
}

/// Only those that belong to the Conversation itself.
#[derive(Clone, Debug, PartialEq)]
#[table(accessor = state_variable_copy)]
pub struct StateVariableCopy {
    #[primary_key]
    #[auto_inc]
    pub state_variable_copy_id: u64,

    #[index(btree)]
    pub conversation_copy_id: u64,

    pub state_variable_id: u64,

    pub name: String,

    pub value_type: StateVariableType,

    pub enum_values: Vec<String>,

    pub default_value: StateValue,

    pub auto_reset: bool,

    pub description: Option<String>,
}

/// Everything in a Conversation at one moment, each kind in an order that stays the same.
#[derive(SpacetimeType, Clone, Debug, PartialEq)]
pub struct ConversationContent {
    pub conversation: ConversationCopy,
    pub nodes: Vec<NodeCopy>,
    pub state_variables: Vec<StateVariableCopy>,
}

impl ConversationContent {
    /// Whether a copy of one would be the same as the other's. It isn't about when they changed.
    pub fn is_same(&self, other: &Self) -> bool {
        self.comparable() == other.comparable()
    }

    /// Whether a player would get the same from both. Where Nodes are on the canvas doesn't matter.
    pub fn plays_the_same(&self, other: &Self) -> bool {
        let unplaced = |content: &Self| {
            let mut content = content.comparable();
            const ANYWHERE: Position = Position { x: 0.0, y: 0.0 };
            content.conversation.start_position = ANYWHERE;
            content.nodes.iter_mut().for_each(|copy| copy.position = ANYWHERE);
            content
        };
        unplaced(self) == unplaced(other)
    }

    fn comparable(&self) -> Self {
        let mut content = self.clone();
        content.set_copy_id(0);
        content.conversation.changed_at = Timestamp::UNIX_EPOCH;
        content.nodes.iter_mut().for_each(|copy| copy.node_copy_id = 0);
        content.state_variables.iter_mut().for_each(|copy| copy.state_variable_copy_id = 0);
        content
    }

    fn set_copy_id(&mut self, id: u64) {
        self.conversation.conversation_copy_id = id;
        self.nodes.iter_mut().for_each(|copy| copy.conversation_copy_id = id);
        self.state_variables.iter_mut().for_each(|copy| copy.conversation_copy_id = id);
    }
}

/// Those a Team owns, in an order that stays the same.
pub fn conversations_of_team(db: &impl CtxDbRead, team_id: u64) -> Vec<Conversation> {
    let owned = db.db_read_only().conversation().team_id().filter(team_id);
    let mut owned: Vec<_> = owned.filter(|conversation| conversation.deleted.is_none()).collect();
    owned.sort_by_key(|conversation| conversation.conversation_id);
    owned
}

/// What a copy of a Conversation would be right now.
pub fn read_content(db: &impl CtxDbRead, conversation: Conversation) -> ConversationContent {
    let tables = db.db_read_only();
    let conversation_id = conversation.conversation_id;
    let mut changed_at = [&conversation.updated, &conversation.deleted]
        .into_iter()
        .flatten()
        .fold(conversation.created.at, |latest, edit| latest.max(edit.at));
    let mut saw = |created: &UserEditEvent, updated: &Option<UserEditEvent>, deleted: &Option<UserEditEvent>| {
        for edit in [Some(created), updated.as_ref(), deleted.as_ref()].into_iter().flatten() {
            changed_at = changed_at.max(edit.at);
        }
        deleted.is_none()
    };

    // Asks about everything, for when it was changed.
    let mut nodes = vec![];
    for node in tables.node().conversation_id().filter(conversation_id) {
        let mut updates: HashMap<Option<u64>, Vec<(u64, Vec<u8>)>> = HashMap::new();
        for row in tables.text_update().node_id().filter(node.node_id) {
            saw(&row.created, &None, &None);
            updates.entry(row.response_option_id).or_default().push((row.update_id, row.update));
        }
        let mut text = |of| discologue_text::merge(updates.remove(&of).unwrap_or_default());
        let mut options: Vec<_> = tables.response_option().node_id().filter(node.node_id).collect();
        options.retain(|option| saw(&option.created, &option.updated, &option.deleted));
        if saw(&node.created, &node.updated, &node.deleted) {
            options.sort_by(|one, other| {
                one.place.total_cmp(&other.place).then(one.response_option_id.cmp(&other.response_option_id))
            });
            let options = options.into_iter().map(|option| {
                let text = text(Some(option.response_option_id));
                copy_option(option, text)
            });
            let options = options.collect();
            nodes.push(copy_node(node, text(None), options));
        }
    }
    // By what leads to them: a Stack for what's in it, and a Node itself otherwise.
    let stacks: Vec<u64> =
        nodes.iter().filter(|node| matches!(node.content, NodeContent::Stack(_))).map(|node| node.node_id).collect();
    nodes.retain(|node| node.within.is_none_or(|within| stacks.contains(&within.stack_id)));
    let entries: HashMap<u64, u64> =
        nodes.iter().map(|node| (node.node_id, node.within.map_or(node.node_id, |within| within.stack_id))).collect();
    let still = |target: Option<u64>| target.and_then(|target| entries.get(&target).copied());
    for node in &mut nodes {
        node.content.retarget(still);
        node.options.iter_mut().for_each(|option| option.next = still(option.next));
    }

    let mut state_variables = vec![];
    if let Some(game_id) = game_of(db, &conversation) {
        for variable in state_variables_of_conversation(db, game_id, conversation_id) {
            if saw(&variable.created, &variable.updated, &variable.deleted) {
                state_variables.push(copy_state_variable(variable));
            }
        }
    }

    nodes.sort_by_key(|node| (node.created_at, node.node_id));
    state_variables.sort_by_key(|variable| variable.state_variable_id);
    ConversationContent {
        conversation: ConversationCopy {
            conversation_copy_id: 0,
            conversation_id,
            team_id: conversation.team_id,
            name: conversation.name,
            identifier: conversation.identifier,
            start: still(conversation.start),
            start_position: conversation.start_position,
            changed_at,
        },
        nodes,
        state_variables,
    }
}

/// A copy that was kept, with everything in it.
pub fn copy_of(db: &impl CtxDbRead, conversation_copy_id: u64) -> Option<ConversationContent> {
    let tables = db.db_read_only();
    let conversation = find_copy(db, conversation_copy_id)?;
    let mut nodes: Vec<_> = tables.node_copy().conversation_copy_id().filter(conversation_copy_id).collect();
    let mut state_variables: Vec<_> =
        tables.state_variable_copy().conversation_copy_id().filter(conversation_copy_id).collect();
    // They were stored in order.
    nodes.sort_by_key(|copy| copy.node_copy_id);
    state_variables.sort_by_key(|copy| copy.state_variable_copy_id);
    Some(ConversationContent { conversation, nodes, state_variables })
}

/// Only the copy's own row.
pub fn find_copy(db: &impl CtxDbRead, conversation_copy_id: u64) -> Option<ConversationCopy> {
    db.db_read_only().conversation_copy().conversation_copy_id().find(conversation_copy_id)
}

/// Stores a copy, unless the last one of that Conversation is the same, and says which it is.
pub fn keep_copy(ctx: &ReducerContext, mut content: ConversationContent) -> u64 {
    let copies = ctx.db.conversation_copy().conversation_id().filter(content.conversation.conversation_id);
    let last = copies.map(|copy| copy.conversation_copy_id).max().and_then(|id| copy_of(ctx, id));
    if let Some(last) = last.filter(|last| last.is_same(&content)) {
        return last.conversation.conversation_copy_id;
    }
    let id = ctx.db.conversation_copy().insert(content.conversation.clone()).conversation_copy_id;
    content.set_copy_id(id);
    content.nodes.into_iter().for_each(|copy| _ = ctx.db.node_copy().insert(copy));
    content.state_variables.into_iter().for_each(|copy| _ = ctx.db.state_variable_copy().insert(copy));
    id
}

fn copy_node(node: Node, text: discologue_text::Merged, options: Vec<ResponseOptionCopy>) -> NodeCopy {
    NodeCopy {
        node_copy_id: 0,
        conversation_copy_id: 0,
        node_id: node.node_id,
        name: node.name,
        position: node.position,
        within: node.within,
        content: node.content,
        options,
        text: text.text,
        damaged: text.damaged,
        created_at: node.created.at,
        secret: node.secret,
    }
}

fn copy_option(option: ResponseOption, text: discologue_text::Merged) -> ResponseOptionCopy {
    ResponseOptionCopy {
        response_option_id: option.response_option_id,
        text: text.text,
        damaged: text.damaged,
        condition: option.condition,
        hide_when_unmet: option.hide_when_unmet,
        tone_tag: option.tone_tag,
        next: option.next,
    }
}

fn copy_state_variable(variable: StateVariable) -> StateVariableCopy {
    StateVariableCopy {
        state_variable_copy_id: 0,
        conversation_copy_id: 0,
        state_variable_id: variable.state_variable_id,
        name: variable.name,
        value_type: variable.value_type,
        enum_values: variable.enum_values,
        default_value: variable.default_value,
        auto_reset: variable.auto_reset,
        description: variable.description,
    }
}
