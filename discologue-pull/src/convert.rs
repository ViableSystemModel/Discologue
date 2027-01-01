//! From how the server stores dialogue to how files hold it. The editor has the same in
//! `discologue-editor/src/backend/dialogue.ts`.

use std::collections::HashMap;

use discologue_rules::{
    Alternate, Check, CompareOp, Condition, Conversation, Kind, LatestResult, Logic, Mutation, Opening, Outcome, Passage, ResponseOption, Scope,
    Signal, SignalField, StateVariable, Value, Voice,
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
/// writers changed shows up as changed.
pub fn conversation(content: stored::ConversationContent, identifier: String) -> Conversation {
    let row = content.conversation;
    // By the Passage, and by the Response Option when it isn't the Passage's own.
    let mut checks: HashMap<_, _> =
        content.checks.into_iter().map(|check| ((check.passage_id, check.passage_option_id), check)).collect();
    let mut options: HashMap<u64, Vec<ResponseOption>> = HashMap::new();
    for row in content.options {
        let check = checks.remove(&(row.passage_id, Some(row.passage_option_id)));
        options.entry(row.passage_id).or_default().push(option(row, check));
    }
    let passages = content.passages.into_iter().map(|row| Passage {
        id: row.passage_id.to_string(),
        title: row.title,
        voice_id: row.voice_id.map(|id| id.to_string()),
        text: row.text,
        alternates: row.alternates.unwrap_or_default().into_iter().map(alternate).collect(),
        options: options.remove(&row.passage_id).unwrap_or_default(),
        check: checks.remove(&(row.passage_id, None)).map(check),
        target_id: row.target_passage_id.map(|id| id.to_string()),
    });
    Conversation {
        id: row.conversation_id.to_string(),
        title: row.name,
        identifier,
        start_node_id: row.entry_point.to_string(),
        openings: row.openings.unwrap_or_default().into_iter().map(opening).collect(),
        voices: vec![],
        passages: passages.collect(),
        state_variables: content.state_variables.into_iter().map(|each| own_variable(each, row.conversation_id)).collect(),
    }
}

fn opening(row: stored::Opening) -> Opening {
    Opening { id: row.id, condition: row.condition.map(condition), target_id: row.target_passage_id.map(|id| id.to_string()) }
}

fn alternate(row: stored::AlternateCopy) -> Alternate {
    Alternate { id: row.passage_alternate_id.to_string(), text: row.text, condition: row.condition.map(condition) }
}

fn option(row: stored::PassageOptionCopy, check: Option<stored::CheckCopy>) -> ResponseOption {
    ResponseOption {
        id: row.passage_option_id.to_string(),
        text: row.text,
        target_id: row.target_passage_id.map(|id| id.to_string()),
        condition: row.condition.map(condition),
        hide_when_unmet: row.hide_when_unmet,
        mutations: row.mutations.into_iter().map(mutation).collect(),
        signals: row.signals.into_iter().map(signal).collect(),
        tone_tag: row.tone_tag.unwrap_or_default(),
        check: check.map(self::check),
    }
}

fn check(row: stored::CheckCopy) -> Check {
    let outcome = |mutations: Vec<stored::StateMutation>, signals: Vec<stored::Signal>| Outcome {
        mutations: mutations.into_iter().map(mutation).collect(),
        signals: signals.into_iter().map(signal).collect(),
    };
    Check {
        id: row.check_id.to_string(),
        name: row.name,
        voice_id: row.voice_id.map(|id| id.to_string()),
        difficulty: row.difficulty,
        passive: row.passive,
        once_only: row.once_only,
        success: outcome(row.success_mutations, row.success_signals),
        failure: outcome(row.failure_mutations, row.failure_signals),
        failure_target_id: match row.failure_target {
            stored::FailureTarget::Passage(id) => Some(id.to_string()),
            stored::FailureTarget::End | stored::FailureTarget::Unchosen => None,
        },
        success_target_id: row.success_target.map(|id| id.to_string()),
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
}
