use std::cell::RefCell;
use std::collections::{HashMap, HashSet};

use spacetimedb::{ReducerContext, SpacetimeType, Table, reducer};

use super::access::{NO_ACCESS, Writing, game_of, write_conversation};
use super::node::{
    AfterLast, BranchCase, BranchNode, CheckNode, EffectNode, ExitNode, Node, NodeContent, PassageNode, PortalNode,
    ResponseOption, SequenceNode, SequenceTurn, StackNode, StackPlace, node, response_option,
};
use super::rules::{Condition, ConditionRule, Signal, StateChange, StateMutation};
use super::scene::{Conversation, Position, conversation};
use super::text::{TextUpdate, text_update};
use crate::identifier::{checked_identifier, free_identifier};
use crate::state_variable::{StateValue, StateVariableOwner, find_state_variable};
use crate::user_edit_event::UserEditEvent;
use crate::voice::find_voice;

// No real scene should come near these. They keep a broken or hostile editor from filling the
// database.
const MAX_LABEL_CHARS: usize = 200;
/// Response Options in one list, cases of a Branch, and turns of a Sequence.
const MAX_WAYS: usize = 50;
const MAX_CONDITION_PARTS: usize = 100;
const MAX_EFFECTS: usize = 50;
/// The server can't read what's in an update, so the editor limits the length of the text itself.
const MAX_TEXT_UPDATE_BYTES: usize = 100_000;

/// One change to a Conversation. Each sets something to a value, whatever it was before, so making
/// the same one twice does no harm. The editor relies on that when it can't tell whether an edit
/// arrived before its connection broke.
#[derive(SpacetimeType, Clone, Debug)]
pub enum Edit {
    Rename(String),
    /// The Node that it starts with. Without one, it ends at once.
    SetStart(Option<u64>),
    /// Where its start is on the canvas.
    SetStartPosition(Position),
    Node(NodeEdit),
    ResponseOption(ResponseOptionEdit),
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct NodeEdit {
    pub node_id: u64,
    pub change: NodeChange,
}

#[derive(SpacetimeType, Clone, Debug)]
pub enum NodeChange {
    /// Under an id that the editor made up.
    Create(NewNode),
    Delete,
    Restore,
    Name(String),
    Position(Position),
    /// Puts a Passage or Effect in a Stack, moves it in there, or takes it out.
    Within(Option<StackPlace>),
    Link(NodeLink),
    /// Where a portal goes on.
    Exit(u64),
    /// Of a Passage or Check.
    Voice(Option<u64>),
    /// A Yjs update to the text of a Passage.
    Text(Vec<u8>),
    /// What game code calls a Check. Gets a number when another in this Conversation has it.
    Code(String),
    Difficulty(f64),
    OnceOnly(bool),
    /// All of a Branch's, in the order they're tried. Those that it had before still lead to the same, as
    /// someone else may have just linked them. Only `Link` changes that.
    Cases(Vec<BranchCase>),
    /// All of a Sequence's, in order. What they lead to goes like it does for cases.
    Turns(Vec<SequenceTurn>),
    AfterLast(AfterLast),
    Mutations(Vec<StateMutation>),
    Signals(Vec<Signal>),
    /// Whether players hear nothing of a Check unless it succeeds.
    Secret(bool),
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct NewNode {
    pub position: Position,
    pub within: Option<StackPlace>,
    pub content: NodeContent,
}

/// Where one of a Node's outlets leads. Those of Options are their Response Options'.
#[derive(SpacetimeType, Clone, Debug)]
pub struct NodeLink {
    pub outlet: Outlet,
    pub target: Option<u64>,
}

#[derive(SpacetimeType, Clone, Copy, Debug, PartialEq)]
pub enum Outlet {
    /// The only one of a Passage, Effect, Stack or exit.
    Next,
    Success,
    Failure,
    Otherwise,
    /// A case of a Branch or a turn of a Sequence.
    Way(u64),
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct ResponseOptionEdit {
    pub response_option_id: u64,
    pub change: ResponseOptionChange,
}

#[derive(SpacetimeType, Clone, Debug)]
pub enum ResponseOptionChange {
    /// An empty one in these Options, under an id that the editor made up.
    Create(u64),
    Delete,
    Restore,
    /// Where it comes among the others, lowest first.
    Place(f64),
    Next(Option<u64>),
    ToneTag(Option<String>),
    Condition(Option<Condition>),
    /// A Yjs update.
    Text(Vec<u8>),
    /// Whether players don't see it at all while it's unavailable, or see it as locked.
    HideWhenUnmet(bool),
}

/// The only way to change what's in a Conversation. Makes all of the edits, or none if any is
/// refused.
#[reducer]
pub fn edit_conversation(ctx: &ReducerContext, conversation_id: u64, edits: Vec<Edit>) -> Result<(), String> {
    let Writing { item: conversation, edit } = write_conversation(ctx, conversation_id)?;
    let editing = Editing {
        ctx,
        conversation_id,
        game_id: game_of(ctx, &conversation).ok_or(NO_ACCESS)?,
        now: edit,
        mentioned: RefCell::default(),
    };
    edits.into_iter().try_for_each(|edit| match edit {
        Edit::Rename(name) => editing.rename(name),
        Edit::SetStart(target) => editing.set_start(target),
        Edit::SetStartPosition(position) => editing.set_start_position(position),
        Edit::Node(NodeEdit { node_id, change }) => editing.change_node(node_id, change),
        Edit::ResponseOption(ResponseOptionEdit { response_option_id, change }) => {
            editing.change_option(response_option_id, change)
        }
    })?;
    editing.check_mentioned()
}

/// What one Node needs another to be.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Role {
    /// Something to lead to.
    Target,
    Check,
    Exit,
    Stack,
}

/// Someone with Write changing one Conversation.
struct Editing<'a> {
    ctx: &'a ReducerContext,
    conversation_id: u64,
    game_id: u64,
    now: UserEditEvent,
    /// The Nodes that others now refer to. Looked up only once all edits are made, as Nodes that come
    /// together can refer to each other.
    mentioned: RefCell<HashSet<(u64, Role)>>,
}

impl Editing<'_> {
    /// Read again for each edit, as an earlier one may have changed it.
    fn conversation(&self) -> Result<Conversation, String> {
        self.ctx.db.conversation().conversation_id().find(self.conversation_id).ok_or_else(|| "Conversation is gone.".into())
    }

    fn update_conversation(&self, conversation: Conversation) {
        self.ctx
            .db
            .conversation()
            .conversation_id()
            .update(Conversation { updated: Some(self.now.clone()), ..conversation });
    }

    /// One of this Conversation's Nodes, deleted or not.
    fn node(&self, node_id: u64) -> Result<Node, String> {
        self.ctx
            .db
            .node()
            .node_id()
            .find(node_id)
            .filter(|node| node.conversation_id == self.conversation_id)
            .ok_or_else(|| "This Node isn't in this Conversation.".to_string())
    }

    fn option(&self, response_option_id: u64) -> Result<ResponseOption, String> {
        let option = self
            .ctx
            .db
            .response_option()
            .response_option_id()
            .find(response_option_id)
            .ok_or("This Response Option doesn't exist.")?;
        self.node(option.node_id)?;
        Ok(option)
    }

    fn mention(&self, node_id: u64, role: Role) {
        self.mentioned.borrow_mut().insert((node_id, role));
    }

    /// Deleted ones will do, as they can be restored.
    fn check_mentioned(&self) -> Result<(), String> {
        for (node_id, role) in self.mentioned.borrow().iter() {
            let content = self.node(*node_id)?.content;
            let fits = match role {
                // An exit is only led to by its portals.
                Role::Target => !matches!(content, NodeContent::Exit(_)),
                Role::Check => matches!(content, NodeContent::Check(_)),
                Role::Exit => matches!(content, NodeContent::Exit(_)),
                Role::Stack => matches!(content, NodeContent::Stack(_)),
            };
            if !fits {
                return Err("This Node can't be used like that.".to_string());
            }
        }
        Ok(())
    }

    fn rename(&self, name: String) -> Result<(), String> {
        if name.trim().is_empty() {
            return Err("A Conversation needs a name.".to_string());
        }
        self.update_conversation(Conversation { name: label("name", name)?, ..self.conversation()? });
        Ok(())
    }

    fn set_start(&self, start: Option<u64>) -> Result<(), String> {
        self.check_target(start);
        self.update_conversation(Conversation { start, ..self.conversation()? });
        Ok(())
    }

    fn set_start_position(&self, start_position: Position) -> Result<(), String> {
        check_position(&start_position)?;
        self.update_conversation(Conversation { start_position, ..self.conversation()? });
        Ok(())
    }

    fn change_node(&self, node_id: u64, change: NodeChange) -> Result<(), String> {
        if let NodeChange::Create(new) = change {
            return self.create_node(node_id, new);
        }
        // Deleted ones too: they can be restored, and what someone changed before seeing it go
        // should then still be there.
        let mut node = self.node(node_id)?;
        let content = &mut node.content;
        match change {
            NodeChange::Create(_) => {}
            NodeChange::Delete => {
                if node.deleted.is_none() {
                    node.deleted = Some(self.now.clone());
                }
            }
            NodeChange::Restore => {
                // Its name may have been given away.
                if let (Some(_), NodeContent::Check(check)) = (&node.deleted, content) {
                    check.code = self.free_code(node_id, check.code.clone());
                }
                node.deleted = None;
            }
            NodeChange::Name(name) => node.name = label("name", name)?,
            NodeChange::Position(position) => {
                check_position(&position)?;
                node.position = position;
            }
            NodeChange::Within(within) => {
                self.check_within(content, &within)?;
                node.within = within;
            }
            NodeChange::Link(NodeLink { outlet, target }) => {
                self.check_target(target);
                set_outlet(content, outlet, target)?;
            }
            NodeChange::Exit(to) => {
                self.mention(to, Role::Exit);
                let NodeContent::Portal(PortalNode { exit_id }) = content else { return Err(wrong_kind()) };
                *exit_id = to;
            }
            NodeChange::Voice(voice) => {
                self.check_voice(voice)?;
                match content {
                    NodeContent::Passage(PassageNode { voice_id, .. }) | NodeContent::Check(CheckNode { voice_id, .. }) => {
                        *voice_id = voice;
                    }
                    _ => return Err(wrong_kind()),
                }
            }
            NodeChange::Text(update) => {
                if !matches!(content, NodeContent::Passage(_)) {
                    return Err(wrong_kind());
                }
                return self.add_text(node_id, None, update);
            }
            NodeChange::Code(code) => check_in(content)?.code = self.free_code(node_id, checked_identifier(&code)?),
            NodeChange::Difficulty(difficulty) => {
                check_value(&StateValue::Number(difficulty))?;
                check_in(content)?.difficulty = difficulty;
            }
            NodeChange::OnceOnly(once_only) => check_in(content)?.once_only = once_only,
            NodeChange::Cases(all) => {
                self.check_cases(&all)?;
                let NodeContent::Branch(BranchNode { cases, .. }) = content else { return Err(wrong_kind()) };
                let known: HashMap<_, _> = cases.iter().map(|case| (case.id, case.next)).collect();
                *cases = all.into_iter().map(|case| BranchCase { next: *known.get(&case.id).unwrap_or(&case.next), ..case }).collect();
            }
            NodeChange::Turns(all) => {
                self.check_turns(&all)?;
                let NodeContent::Sequence(SequenceNode { turns, .. }) = content else { return Err(wrong_kind()) };
                let known: HashMap<_, _> = turns.iter().map(|turn| (turn.id, turn.next)).collect();
                *turns = all.into_iter().map(|turn| SequenceTurn { next: *known.get(&turn.id).unwrap_or(&turn.next), ..turn }).collect();
            }
            NodeChange::AfterLast(then) => {
                let NodeContent::Sequence(SequenceNode { after_last, .. }) = content else { return Err(wrong_kind()) };
                *after_last = then;
            }
            NodeChange::Mutations(all) => {
                self.check_mutations(&all)?;
                let NodeContent::Effect(EffectNode { mutations, .. }) = content else { return Err(wrong_kind()) };
                *mutations = all;
            }
            NodeChange::Signals(all) => {
                check_signals(&all)?;
                let NodeContent::Effect(EffectNode { signals, .. }) = content else { return Err(wrong_kind()) };
                *signals = all;
            }
            NodeChange::Secret(secret) => {
                check_in(content)?;
                node.secret = secret;
            }
        }
        self.ctx.db.node().node_id().update(Node { updated: Some(self.now.clone()), ..node });
        Ok(())
    }

    fn create_node(&self, node_id: u64, NewNode { position, within, mut content }: NewNode) -> Result<(), String> {
        if self.ctx.db.node().node_id().find(node_id).is_some() {
            return self.node(node_id).map(|_| ());
        }
        check_position(&position)?;
        self.check_within(&content, &within)?;
        self.check_voice(content.voice_id())?;
        content.retarget(|target| {
            self.check_target(target);
            target
        });
        match &mut content {
            NodeContent::Check(check) => {
                check_value(&StateValue::Number(check.difficulty))?;
                check.code = self.free_code(node_id, checked_identifier(&check.code)?);
            }
            NodeContent::Branch(branch) => self.check_cases(&branch.cases)?,
            NodeContent::Sequence(sequence) => self.check_turns(&sequence.turns)?,
            NodeContent::Effect(effect) => {
                self.check_mutations(&effect.mutations)?;
                check_signals(&effect.signals)?;
            }
            NodeContent::Portal(PortalNode { exit_id }) => self.mention(*exit_id, Role::Exit),
            NodeContent::Passage(_) | NodeContent::Options | NodeContent::Stack(_) | NodeContent::Exit(_) => {}
        }
        self.ctx.db.node().insert(Node {
            node_id,
            conversation_id: self.conversation_id,
            name: String::new(),
            position,
            within,
            content,
            created: self.now.clone(),
            updated: None,
            deleted: None,
            secret: false,
        });
        Ok(())
    }

    fn change_option(&self, response_option_id: u64, change: ResponseOptionChange) -> Result<(), String> {
        if let ResponseOptionChange::Create(node_id) = change {
            return self.create_option(response_option_id, node_id);
        }
        let mut option = self.option(response_option_id)?;
        match change {
            ResponseOptionChange::Create(_) => {}
            ResponseOptionChange::Delete => {
                if option.deleted.is_none() {
                    option.deleted = Some(self.now.clone());
                }
            }
            ResponseOptionChange::Restore => {
                if option.deleted.is_some() {
                    self.require_room(option.node_id)?;
                }
                option.deleted = None;
            }
            ResponseOptionChange::Place(place) => {
                check_place(place)?;
                option.place = place;
            }
            ResponseOptionChange::Next(next) => {
                self.check_target(next);
                option.next = next;
            }
            ResponseOptionChange::ToneTag(tag) => {
                option.tone_tag = tag.map(|tag| label("Tone Tag", tag)).transpose()?;
            }
            ResponseOptionChange::Condition(condition) => {
                if let Some(condition) = &condition {
                    self.check_condition(condition)?;
                }
                option.condition = condition;
            }
            ResponseOptionChange::HideWhenUnmet(hide) => option.hide_when_unmet = hide,
            ResponseOptionChange::Text(update) => return self.add_text(option.node_id, Some(response_option_id), update),
        }
        let updated = Some(self.now.clone());
        self.ctx.db.response_option().response_option_id().update(ResponseOption { updated, ..option });
        Ok(())
    }

    fn create_option(&self, response_option_id: u64, node_id: u64) -> Result<(), String> {
        if self.node(node_id)?.content != NodeContent::Options {
            return Err(wrong_kind());
        }
        if self.ctx.db.response_option().response_option_id().find(response_option_id).is_some() {
            return self.option(response_option_id).map(|_| ());
        }
        self.require_room(node_id)?;
        self.ctx.db.response_option().insert(ResponseOption {
            response_option_id,
            node_id,
            place: 0.0,
            condition: None,
            hide_when_unmet: false,
            tone_tag: None,
            next: None,
            created: self.now.clone(),
            updated: None,
            deleted: None,
        });
        Ok(())
    }

    fn require_room(&self, node_id: u64) -> Result<(), String> {
        let options = self.ctx.db.response_option().node_id().filter(node_id);
        check_count(options.filter(|option| option.deleted.is_none()).count() + 1, "Response Options")
    }

    fn check_target(&self, target: Option<u64>) {
        if let Some(target) = target {
            self.mention(target, Role::Target);
        }
    }

    fn check_within(&self, content: &NodeContent, within: &Option<StackPlace>) -> Result<(), String> {
        let Some(StackPlace { stack_id, place }) = within else { return Ok(()) };
        if !content.stacks() {
            return Err("Only Passages and Effects can be in a Stack.".to_string());
        }
        self.mention(*stack_id, Role::Stack);
        check_place(*place)
    }

    fn check_cases(&self, cases: &[BranchCase]) -> Result<(), String> {
        check_count(cases.len(), "cases")?;
        check_different(cases.iter().map(|case| case.id))?;
        for case in cases {
            self.check_target(case.next);
            if let Some(condition) = &case.condition {
                self.check_condition(condition)?;
            }
        }
        Ok(())
    }

    fn check_turns(&self, turns: &[SequenceTurn]) -> Result<(), String> {
        check_count(turns.len(), "turns")?;
        check_different(turns.iter().map(|turn| turn.id))?;
        turns.iter().for_each(|turn| self.check_target(turn.next));
        Ok(())
    }

    /// Two people may pick the same name at once, or restore something whose name was given away. That
    /// shouldn't cost them their edit. Names that differ only in case are the same.
    fn free_code(&self, node_id: u64, code: String) -> String {
        let nodes = self.ctx.db.node().conversation_id().filter(self.conversation_id);
        let taken: HashSet<String> = nodes
            .filter(|node| node.node_id != node_id && node.deleted.is_none())
            .filter_map(|node| match node.content {
                NodeContent::Check(check) => Some(check.code.to_ascii_lowercase()),
                _ => None,
            })
            .collect();
        free_identifier(code, |each| taken.contains(&each.to_ascii_lowercase()))
    }

    /// One of this Game's, deleted or not, or none.
    fn check_voice(&self, voice_id: Option<u64>) -> Result<(), String> {
        let Some(voice_id) = voice_id else { return Ok(()) };
        find_voice(self.ctx, voice_id)
            .filter(|voice| voice.game_id == self.game_id)
            .map(|_| ())
            .ok_or_else(|| "This Voice isn't in this Game.".to_string())
    }

    /// To the text of a Passage, or that of a Response Option.
    fn add_text(&self, node_id: u64, response_option_id: Option<u64>, update: Vec<u8>) -> Result<(), String> {
        // No Yjs update is empty, and this would damage the text.
        if update.is_empty() {
            return Err("That isn't a text.".to_string());
        }
        if update.len() > MAX_TEXT_UPDATE_BYTES {
            return Err("That's too much text at once.".to_string());
        }
        let created = self.now.clone();
        self.ctx.db.text_update().insert(TextUpdate { update_id: 0, node_id, response_option_id, update, created });
        Ok(())
    }

    /// One that this Conversation can use, deleted or not, or none while a rule is unfinished.
    fn check_state_variable(&self, state_variable_id: Option<u64>) -> Result<(), String> {
        let Some(state_variable_id) = state_variable_id else { return Ok(()) };
        find_state_variable(self.ctx, state_variable_id)
            .filter(|variable| match variable.belongs_to {
                StateVariableOwner::Conversation(owner) => owner == self.conversation_id,
                StateVariableOwner::Game | StateVariableOwner::Voice(_) => variable.game_id == self.game_id,
            })
            .map(|_| ())
            .ok_or_else(|| "This State Variable can't be used in this Conversation.".to_string())
    }

    fn check_condition(&self, condition: &Condition) -> Result<(), String> {
        const MISSHAPEN: &str = "This Condition isn't put together properly.";
        if condition.parts.is_empty() {
            return Err(MISSHAPEN.to_string());
        }
        if condition.parts.len() > MAX_CONDITION_PARTS {
            return Err(format!("A Condition can have up to {MAX_CONDITION_PARTS} rules."));
        }
        for (position, part) in condition.parts.iter().enumerate() {
            let in_a_group = match part.within {
                None => position == 0,
                Some(group) => {
                    let group = group as usize;
                    group < position && matches!(condition.parts[group].rule, ConditionRule::Group(_))
                }
            };
            if !in_a_group {
                return Err(MISSHAPEN.to_string());
            }
            match &part.rule {
                ConditionRule::Group(_) => {}
                ConditionRule::Comparison(comparison) => {
                    self.check_state_variable(comparison.state_variable_id)?;
                    check_value(&comparison.value)?;
                }
                ConditionRule::Check(rule) => self.mention(rule.check_id, Role::Check),
            }
        }
        Ok(())
    }

    fn check_mutations(&self, mutations: &[StateMutation]) -> Result<(), String> {
        if mutations.len() > MAX_EFFECTS {
            return Err(format!("There can be up to {MAX_EFFECTS} State Mutations."));
        }
        for mutation in mutations {
            check_label("id", &mutation.id)?;
            self.check_state_variable(mutation.state_variable_id)?;
            match &mutation.change {
                StateChange::Set(value) => check_value(value)?,
                StateChange::Increment(by) => check_value(&StateValue::Number(*by))?,
                StateChange::Toggle => {}
                StateChange::Lock(check_id) | StateChange::Unlock(check_id) => self.mention(*check_id, Role::Check),
            }
        }
        Ok(())
    }
}

fn wrong_kind() -> String {
    "This kind of Node doesn't have that.".to_string()
}

fn check_in(content: &mut NodeContent) -> Result<&mut CheckNode, String> {
    if let NodeContent::Check(check) = content { Ok(check) } else { Err(wrong_kind()) }
}

/// Does nothing when someone else just deleted the case or turn.
fn set_outlet(content: &mut NodeContent, outlet: Outlet, target: Option<u64>) -> Result<(), String> {
    match (content, outlet) {
        (
            NodeContent::Passage(PassageNode { next, .. })
            | NodeContent::Effect(EffectNode { next, .. })
            | NodeContent::Stack(StackNode { next })
            | NodeContent::Exit(ExitNode { next, .. }),
            Outlet::Next,
        ) => *next = target,
        (NodeContent::Check(check), Outlet::Success) => check.success = target,
        (NodeContent::Check(check), Outlet::Failure) => check.failure = target,
        (NodeContent::Branch(branch), Outlet::Otherwise) => branch.otherwise = target,
        (NodeContent::Branch(branch), Outlet::Way(id)) => {
            branch.cases.iter_mut().filter(|case| case.id == id).for_each(|case| case.next = target);
        }
        (NodeContent::Sequence(sequence), Outlet::Way(id)) => {
            sequence.turns.iter_mut().filter(|turn| turn.id == id).for_each(|turn| turn.next = target);
        }
        _ => return Err(wrong_kind()),
    }
    Ok(())
}

fn check_count(count: usize, what: &str) -> Result<(), String> {
    if count > MAX_WAYS { Err(format!("There can be up to {MAX_WAYS} {what}.")) } else { Ok(()) }
}

fn check_different(ids: impl Iterator<Item = u64>) -> Result<(), String> {
    let mut seen = HashSet::new();
    for id in ids {
        if !seen.insert(id) {
            return Err("Each way needs an id of its own.".to_string());
        }
    }
    Ok(())
}

fn check_place(place: f64) -> Result<(), String> {
    if place.is_finite() { Ok(()) } else { Err("It has to come somewhere.".to_string()) }
}

fn check_position(Position { x, y }: &Position) -> Result<(), String> {
    if x.is_finite() && y.is_finite() { Ok(()) } else { Err("It has to be somewhere.".to_string()) }
}

fn check_signals(signals: &[Signal]) -> Result<(), String> {
    if signals.len() > MAX_EFFECTS || signals.iter().any(|signal| signal.fields.len() > MAX_EFFECTS) {
        return Err(format!("There can be up to {MAX_EFFECTS} Signals, each with as many fields."));
    }
    for signal in signals {
        check_label("id", &signal.id)?;
        check_label("Signal name", &signal.name)?;
        for field in &signal.fields {
            check_label("field name", &field.name)?;
            check_value(&field.value)?;
        }
    }
    Ok(())
}

fn check_value(value: &StateValue) -> Result<(), String> {
    match value {
        StateValue::Boolean(_) => Ok(()),
        StateValue::Number(number) if number.is_finite() => Ok(()),
        StateValue::Number(_) => Err("A number has to be finite.".to_string()),
        StateValue::Text(text) => check_label("value", text),
    }
}

fn check_label(what: &str, text: &str) -> Result<(), String> {
    if text.chars().count() > MAX_LABEL_CHARS {
        return Err(format!("The {what} is too long. It can have up to {MAX_LABEL_CHARS} characters."));
    }
    Ok(())
}

/// Kept as typed. Tidying it would take away a space that someone is about to type more after.
fn label(what: &str, text: String) -> Result<String, String> {
    check_label(what, &text)?;
    Ok(text)
}
