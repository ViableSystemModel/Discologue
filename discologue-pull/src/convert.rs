//! From how the server stores dialogue to how files hold it. The editor has the same in
//! `discologue-editor/src/backend/dialogue.ts`.

use std::collections::{BTreeMap, HashMap, HashSet};

use discologue_rules::{
    AfterLast, Branch, Case, Check, CompareOp, Condition, Content, Conversation, Effect, Kind, LatestResult, Logic, Mutation, Node, Options,
    Passage, ResponseOption, Scope, Sequence, Signal, SignalField, StateVariable, Target, Turn, Value, Voice,
};

use crate::spacetime_bindings as stored;

/// One that the Game shares, as it is now.
pub fn variable(row: stored::StateVariable) -> StateVariable {
    StateVariable {
        auto_reset: row.auto_reset,
        ..state_variable(row.state_variable_id, row.belongs_to, row.name, row.value_type, row.enum_values, row.default_value, row.description)
    }
}

/// One that the Game shares, from a Game Release.
pub fn released_variable(row: stored::GameStateVariableCopy) -> StateVariable {
    state_variable(row.state_variable_id, row.belongs_to, row.name, row.value_type, row.enum_values, row.default_value, row.description)
}

fn own_variable(row: stored::StateVariableCopy, conversation_id: u64) -> StateVariable {
    let owner = stored::StateVariableOwner::Conversation(conversation_id);
    StateVariable {
        auto_reset: row.auto_reset,
        ..state_variable(row.state_variable_id, owner, row.name, row.value_type, row.enum_values, row.default_value, row.description)
    }
}

fn state_variable(
    id: u64,
    owner: stored::StateVariableOwner,
    name: String,
    kind: stored::StateVariableType,
    enum_values: Vec<String>,
    default_value: stored::StateValue,
    description: Option<String>,
) -> StateVariable {
    let (scope, voice_id) = match owner {
        stored::StateVariableOwner::Game => (Scope::Global, None),
        stored::StateVariableOwner::Voice(id) => (Scope::Character, Some(id.to_string())),
        stored::StateVariableOwner::Conversation(_) => (Scope::Conversation, None),
    };
    StateVariable {
        id: id.to_string(),
        name,
        kind: match kind {
            stored::StateVariableType::Boolean => Kind::Boolean,
            stored::StateVariableType::Number => Kind::Number,
            stored::StateVariableType::Text => Kind::Text,
            stored::StateVariableType::Enum => Kind::Enum,
        },
        scope,
        voice_id,
        default_value: value(default_value),
        enum_values,
        description: description.unwrap_or_default(),
        auto_reset: false,
        deleted: None,
    }
}

pub fn voice(row: stored::ConversationVoice, portrait: Option<String>) -> Voice {
    Voice {
        id: row.voice_id.to_string(),
        name: row.name,
        identifier: row.identifier,
        title: row.title.unwrap_or_default(),
        color: row.color,
        portrait,
        deleted: row.deleted,
    }
}

/// What was stored is already in the order it goes in the file, which stays the same, so that only what
/// writers changed shows up as changed. Stacks and portals are only for writing, so games get what's in
/// them and what they lead to.
pub fn conversation(content: stored::ConversationContent, identifier: String) -> Conversation {
    let row = content.conversation;
    let ways = Ways::of(&content.nodes);
    Conversation {
        id: row.conversation_id.to_string(),
        title: row.name,
        identifier,
        start: ways.entry(row.start),
        voices: vec![],
        nodes: content.nodes.into_iter().filter_map(|each| node(each, &ways)).collect(),
        state_variables: content.state_variables.into_iter().map(|each| own_variable(each, row.conversation_id)).collect(),
    }
}

/// Where links lead without Stacks and portals.
struct Ways {
    /// What's in a Node's place, if it's there.
    places: HashMap<u64, Way>,
    /// What comes after something in a Stack.
    after: HashMap<u64, Option<u64>>,
}

#[derive(Clone, Copy)]
enum Way {
    /// It's played itself.
    Here,
    /// It only leads on.
    On(Option<u64>),
}

impl Ways {
    fn of(nodes: &[stored::NodeCopy]) -> Self {
        let stacks: HashMap<_, _> = nodes
            .iter()
            .filter_map(|node| match &node.content {
                stored::NodeContent::Stack(stack) => Some((node.node_id, stack.next)),
                _ => None,
            })
            .collect();
        let mut items: BTreeMap<u64, Vec<(f64, u64)>> = BTreeMap::new();
        for node in nodes {
            if let Some(within) = &node.within {
                items.entry(within.stack_id).or_default().push((within.place, node.node_id));
            }
        }
        let (mut after, mut first) = (HashMap::new(), HashMap::new());
        for (stack, mut items) in items {
            // What's in a deleted Stack is gone with it.
            let Some(next) = stacks.get(&stack) else { continue };
            items.sort_by(|(one, a), (other, b)| one.total_cmp(other).then(a.cmp(b)));
            first.insert(stack, items[0].1);
            for (index, (_, id)) in items.iter().enumerate() {
                after.insert(*id, items.get(index + 1).map(|(_, id)| *id).or(*next));
            }
        }
        let places = nodes.iter().filter_map(|node| {
            let way = match &node.content {
                _ if node.within.is_some() => match after.contains_key(&node.node_id) {
                    true => Way::Here,
                    false => return None,
                },
                stored::NodeContent::Stack(stack) => Way::On(first.get(&node.node_id).copied().or(stack.next)),
                stored::NodeContent::Portal(portal) => Way::On(Some(portal.exit_id)),
                stored::NodeContent::Exit(exit) => Way::On(exit.next),
                _ => Way::Here,
            };
            Some((node.node_id, way))
        });
        Ways { places: places.collect(), after }
    }

    /// What a link to this leads to. One to something deleted ends the Conversation, as do portals that only
    /// lead to each other.
    fn entry(&self, target: Option<u64>) -> Target {
        let (mut at, mut seen) = (target?, HashSet::new());
        loop {
            match self.places.get(&at)? {
                Way::Here => return Some(at.to_string()),
                Way::On(next) if seen.insert(at) => at = (*next)?,
                Way::On(_) => return None,
            }
        }
    }

    /// What comes after this Passage or Effect, which has its own link only while it isn't in a Stack.
    fn next(&self, id: u64, own: Option<u64>) -> Target {
        self.entry(self.after.get(&id).copied().unwrap_or(own))
    }
}

/// None for what's only for writing, or gone with its Stack.
fn node(row: stored::NodeCopy, ways: &Ways) -> Option<Node> {
    let id = row.node_id;
    if !matches!(ways.places.get(&id)?, Way::Here) {
        return None;
    }
    let content = match row.content {
        stored::NodeContent::Passage(passage) => Content::Passage(Passage {
            voice_id: passage.voice_id.map(|id| id.to_string()),
            text: row.text,
            next: ways.next(id, passage.next),
        }),
        stored::NodeContent::Options => Content::Options(Options { options: row.options.into_iter().map(|each| option(each, ways)).collect() }),
        stored::NodeContent::Check(check) => Content::Check(Check {
            code: check.code,
            once_only: check.once_only,
            secret: row.secret,
            voice_id: check.voice_id.map(|id| id.to_string()),
            difficulty: check.difficulty,
            success: ways.entry(check.success),
            failure: ways.entry(check.failure),
        }),
        stored::NodeContent::Branch(branch) => {
            let case = |case: stored::BranchCase| Case {
                id: case.id.to_string(),
                condition: case.condition.map(condition),
                next: ways.entry(case.next),
            };
            Content::Branch(Branch { cases: branch.cases.into_iter().map(case).collect(), otherwise: ways.entry(branch.otherwise) })
        }
        stored::NodeContent::Sequence(sequence) => Content::Sequence(Sequence {
            turns: sequence.turns.into_iter().map(|turn| Turn { id: turn.id.to_string(), next: ways.entry(turn.next) }).collect(),
            after: match sequence.after_last {
                stored::AfterLast::Stay => AfterLast::Stay,
                stored::AfterLast::Loop => AfterLast::Loop,
            },
        }),
        stored::NodeContent::Effect(effect) => Content::Effect(Effect {
            mutations: effect.mutations.into_iter().map(mutation).collect(),
            signals: effect.signals.into_iter().map(signal).collect(),
            next: ways.next(id, effect.next),
        }),
        stored::NodeContent::Stack(_) | stored::NodeContent::Portal(_) | stored::NodeContent::Exit(_) => return None,
    };
    Some(Node { id: id.to_string(), name: row.name, content })
}

fn option(row: stored::ResponseOptionCopy, ways: &Ways) -> ResponseOption {
    ResponseOption {
        id: row.response_option_id.to_string(),
        text: row.text,
        condition: row.condition.map(condition),
        hide_when_unmet: row.hide_when_unmet,
        tone_tag: row.tone_tag.unwrap_or_default(),
        next: ways.entry(row.next),
    }
}

fn value(value: stored::StateValue) -> Value {
    match value {
        stored::StateValue::Boolean(value) => Value::Boolean(value),
        stored::StateValue::Number(value) => Value::Number(value),
        stored::StateValue::Text(value) => Value::Text(value),
    }
}

fn mutation(row: stored::StateMutation) -> Mutation {
    let variable_id = row.state_variable_id.map(|id| id.to_string());
    match row.change {
        stored::StateChange::Set(to) => Mutation::Set { variable_id, value: value(to) },
        stored::StateChange::Increment(by) => Mutation::Increment { variable_id, value: Value::Number(by) },
        stored::StateChange::Toggle => Mutation::Toggle { variable_id },
        stored::StateChange::Lock(id) => Mutation::Lock { check_id: id.to_string() },
        stored::StateChange::Unlock(id) => Mutation::Unlock { check_id: id.to_string() },
    }
}

fn signal(row: stored::Signal) -> Signal {
    let fields = row.fields.into_iter().map(|field| SignalField { name: field.name, value: value(field.value) });
    Signal { name: row.name, fields: fields.collect() }
}

/// The server has the parts in one list, where each says which group it's in. Every group comes
/// before what's in it.
fn condition(stored: stored::Condition) -> Condition {
    let mut groups: Vec<(usize, Vec<Condition>)> = vec![];
    let parts: Vec<_> = stored.parts.into_iter().enumerate().collect();
    let fits = parts.iter().all(|(position, part)| match part.within {
        None => *position == 0,
        Some(within) => {
            let within = within as usize;
            within < *position && matches!(parts[within].1.rule, stored::ConditionRule::Group(_))
        }
    });
    if parts.is_empty() || !fits {
        // Leaving a rule out could make something available that shouldn't be.
        return UNREADABLE;
    }
    // From the back, each group already has all of what's in it.
    for (position, part) in parts.into_iter().rev() {
        let rule = match part.rule {
            stored::ConditionRule::Comparison(comparison) => Condition::Compare {
                variable_id: comparison.state_variable_id.map(|id| id.to_string()),
                op: compare_op(comparison.operator),
                value: value(comparison.value),
            },
            stored::ConditionRule::Check(rule) => Condition::Check {
                check_id: rule.check_id.to_string(),
                result: match rule.result {
                    stored::CheckResult::NotAttempted => LatestResult::NotAttempted,
                    stored::CheckResult::Succeeded => LatestResult::Succeeded,
                    stored::CheckResult::Failed => LatestResult::Failed,
                },
            },
            stored::ConditionRule::Group(group) => {
                let known = groups.iter().position(|(of, _)| *of == position);
                let mut rules = known.map(|index| groups.swap_remove(index).1).unwrap_or_default();
                rules.reverse();
                let logic = match group.logic {
                    stored::ConditionLogic::And => Logic::And,
                    stored::ConditionLogic::Or => Logic::Or,
                };
                Condition::Group { logic, negate: group.negated, rules }
            }
        };
        let Some(within) = part.within.map(|within| within as usize) else { return rule };
        match groups.iter_mut().find(|(of, _)| *of == within) {
            Some((_, rules)) => rules.push(rule),
            None => groups.push((within, vec![rule])),
        }
    }
    UNREADABLE
}

/// An unfinished rule, which keeps a Response Option unavailable.
const UNREADABLE: Condition = Condition::Compare { variable_id: None, op: CompareOp::Eq, value: Value::Boolean(true) };

fn compare_op(operator: stored::CompareOperator) -> CompareOp {
    match operator {
        stored::CompareOperator::Eq => CompareOp::Eq,
        stored::CompareOperator::Neq => CompareOp::Neq,
        stored::CompareOperator::Gte => CompareOp::Gte,
        stored::CompareOperator::Gt => CompareOp::Gt,
        stored::CompareOperator::Lte => CompareOp::Lte,
        stored::CompareOperator::Lt => CompareOp::Lt,
        stored::CompareOperator::Contains => CompareOp::Contains,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn compare(within: Option<u32>, id: u64) -> stored::ConditionPart {
        let rule = stored::ConditionRule::Comparison(stored::ConditionComparison {
            state_variable_id: Some(id),
            operator: stored::CompareOperator::Gte,
            value: stored::StateValue::Number(id as f64),
        });
        stored::ConditionPart { within, rule }
    }

    fn group(within: Option<u32>, logic: stored::ConditionLogic, negated: bool) -> stored::ConditionPart {
        stored::ConditionPart { within, rule: stored::ConditionRule::Group(stored::ConditionGroup { logic, negated }) }
    }

    fn read(parts: Vec<stored::ConditionPart>) -> Condition {
        condition(stored::Condition { parts })
    }

    #[test]
    fn keeps_the_groups_of_a_condition() {
        use stored::ConditionLogic::{And, Or};
        let rule = |id: u64| Condition::Compare { variable_id: Some(id.to_string()), op: CompareOp::Gte, value: Value::Number(id as f64) };
        assert_eq!(read(vec![compare(None, 1)]), rule(1));
        let nested = read(vec![
            group(None, And, false),
            compare(Some(0), 1),
            group(Some(0), Or, true),
            compare(Some(2), 2),
            compare(Some(2), 3),
            compare(Some(0), 4),
            group(Some(0), Or, false),
        ]);
        let inner = Condition::Group { logic: Logic::Or, negate: true, rules: vec![rule(2), rule(3)] };
        let empty = Condition::Group { logic: Logic::Or, negate: false, rules: vec![] };
        assert_eq!(nested, Condition::Group { logic: Logic::And, negate: false, rules: vec![rule(1), inner, rule(4), empty] });
    }

    #[test]
    fn never_leaves_out_a_rule_it_cannot_place() {
        use stored::ConditionLogic::And;
        for parts in [
            vec![],
            vec![compare(None, 1), compare(None, 2)],
            vec![compare(None, 1), compare(Some(0), 2)],
            vec![group(None, And, false), compare(Some(1), 2)],
            vec![compare(Some(7), 1)],
        ] {
            assert_eq!(read(parts), UNREADABLE);
        }
    }

    fn stored_node(node_id: u64, content: stored::NodeContent) -> stored::NodeCopy {
        stored::NodeCopy {
            node_copy_id: node_id,
            conversation_copy_id: 1,
            node_id,
            name: String::new(),
            position: stored::Position { x: 0.0, y: 0.0 },
            within: None,
            content,
            options: vec![],
            text: String::new(),
            damaged: false,
            created_at: spacetimedb_sdk::Timestamp::UNIX_EPOCH,
            secret: false,
        }
    }

    fn passage(id: u64, next: Option<u64>) -> stored::NodeCopy {
        stored_node(id, stored::NodeContent::Passage(stored::PassageNode { voice_id: None, next }))
    }

    fn stack(id: u64, next: Option<u64>) -> stored::NodeCopy {
        stored_node(id, stored::NodeContent::Stack(stored::StackNode { next }))
    }

    fn portal(id: u64, exit_id: u64) -> stored::NodeCopy {
        stored_node(id, stored::NodeContent::Portal(stored::PortalNode { exit_id }))
    }

    fn exit(id: u64, next: Option<u64>) -> stored::NodeCopy {
        stored_node(id, stored::NodeContent::Exit(stored::ExitNode { color: 0, next }))
    }

    fn within(stack_id: u64, place: f64, node: stored::NodeCopy) -> stored::NodeCopy {
        stored::NodeCopy { within: Some(stored::StackPlace { stack_id, place }), ..node }
    }

    /// The start, and every Passage with what comes after it.
    fn played(start: u64, nodes: Vec<stored::NodeCopy>) -> String {
        let conversation = conversation(
            stored::ConversationContent {
                conversation: stored::ConversationCopy {
                    conversation_copy_id: 1,
                    conversation_id: 1,
                    team_id: 1,
                    name: "Pier".to_string(),
                    identifier: "pier".to_string(),
                    start: Some(start),
                    start_position: stored::Position { x: 0.0, y: 0.0 },
                    changed_at: spacetimedb_sdk::Timestamp::UNIX_EPOCH,
                },
                nodes,
                state_variables: vec![],
            },
            "pier".to_string(),
        );
        let or_end = |target: &Target| target.clone().unwrap_or_else(|| "end".to_string());
        let mut links = vec![or_end(&conversation.start)];
        for node in &conversation.nodes {
            let Content::Passage(passage) = &node.content else { panic!("only Passages are left") };
            links.push(format!("{}>{}", node.id, or_end(&passage.next)));
        }
        links.join(" ")
    }

    #[test]
    fn plays_what_is_in_a_stack_in_order() {
        // By their places, whatever else they were linked to before.
        let items = || vec![within(5, 2.0, passage(1, Some(2))), within(5, 1.0, passage(2, None)), within(5, 1.5, passage(3, Some(9)))];
        let with = |more: Vec<stored::NodeCopy>| items().into_iter().chain(more).collect::<Vec<_>>();
        assert_eq!(played(5, with(vec![stack(5, Some(4)), passage(4, Some(5))])), "2 1>4 2>3 3>1 4>2");
        // All of them are gone with a deleted Stack.
        assert_eq!(played(4, with(vec![passage(4, Some(5)), passage(6, Some(3))])), "4 4>end 6>end");
        // An empty one leads on.
        assert_eq!(played(5, vec![stack(5, Some(6)), stack(6, Some(4)), passage(4, None)]), "4 4>end");
    }

    #[test]
    fn goes_through_portals() {
        assert_eq!(played(1, vec![passage(1, Some(2)), portal(2, 3), exit(3, Some(4)), passage(4, None)]), "1 1>4 4>end");
        // From one to another, and into a Stack.
        let nodes = vec![passage(1, Some(2)), portal(2, 3), exit(3, Some(4)), portal(4, 5), exit(5, Some(6)), stack(6, Some(2)), within(6, 0.0, passage(7, None))];
        assert_eq!(played(2, nodes), "7 1>7 7>7");
        // Without an exit, and around in circles.
        assert_eq!(played(1, vec![passage(1, Some(2)), portal(2, 3)]), "1 1>end");
        assert_eq!(played(1, vec![passage(1, Some(2)), portal(2, 3), exit(3, Some(2))]), "1 1>end");
    }

    #[test]
    fn ends_at_what_was_deleted() {
        assert_eq!(played(9, vec![passage(1, Some(8)), passage(2, Some(1))]), "end 1>end 2>1");
    }
}
