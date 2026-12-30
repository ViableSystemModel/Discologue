//! From how the server stores dialogue to how files hold it. The editor has the same in
//! `discologue-editor/src/backend/dialogue.ts`.

use discologue_rules::{
    CompareOp, Condition, Deleted, Kind, LatestResult, Logic, Mutation, Outcome, Passage, ResponseOption, Scope, Signal, SignalField,
    SkillCheck, StateVariable, Value, Voice,
};

use crate::spacetime_bindings as stored;

pub fn variable(row: stored::StateVariable) -> StateVariable {
    let (scope, voice_id) = match row.belongs_to {
        stored::StateVariableOwner::Game => (Scope::Global, None),
        stored::StateVariableOwner::Voice(id) => (Scope::Character, Some(id.to_string())),
        stored::StateVariableOwner::Conversation(_) => (Scope::Conversation, None),
    };
    StateVariable {
        id: row.state_variable_id.to_string(),
        name: row.name,
        kind: match row.value_type {
            stored::StateVariableType::Boolean => Kind::Boolean,
            stored::StateVariableType::Number => Kind::Number,
            stored::StateVariableType::Text => Kind::Text,
            stored::StateVariableType::Enum => Kind::Enum,
        },
        scope,
        voice_id,
        default_value: value(row.default_value),
        enum_values: row.enum_values,
        description: row.description.unwrap_or_default(),
        auto_reset: row.auto_reset,
        deleted: row.deleted.map(|_| Deleted::Itself),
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

pub fn passage(
    row: stored::Passage,
    text: String,
    options: Vec<ResponseOption>,
    check: Option<stored::SkillCheck>,
) -> Passage {
    Passage {
        id: row.passage_id.to_string(),
        title: row.title,
        voice_id: row.voice_id.map(|id| id.to_string()),
        text,
        options,
        check: check.map(skill_check),
    }
}

pub fn option(row: stored::PassageOption, text: String, check: Option<stored::SkillCheck>) -> ResponseOption {
    ResponseOption {
        id: row.passage_option_id.to_string(),
        text,
        target_id: row.target_passage_id.map(|id| id.to_string()),
        condition: row.condition.map(condition),
        hide_when_unmet: row.hide_when_unmet,
        mutations: row.mutations.into_iter().map(mutation).collect(),
        signals: row.signals.into_iter().map(signal).collect(),
        tone_tag: row.tone_tag.unwrap_or_default(),
        check: check.map(skill_check),
    }
}

fn skill_check(row: stored::SkillCheck) -> SkillCheck {
    let outcome = |mutations: Vec<stored::StateMutation>, signals: Vec<stored::Signal>| Outcome {
        mutations: mutations.into_iter().map(mutation).collect(),
        signals: signals.into_iter().map(signal).collect(),
    };
    SkillCheck {
        id: row.skill_check_id.to_string(),
        name: row.name,
        skill_id: row.skill.map(|id| id.to_string()),
        difficulty: row.difficulty,
        passive: row.passive,
        once_only: row.once_only,
        success: outcome(row.success_mutations, row.success_signals),
        failure: outcome(row.failure_mutations, row.failure_signals),
        failure_target_id: match row.failure_target {
            stored::FailureTarget::Passage(id) => Some(id.to_string()),
            stored::FailureTarget::End | stored::FailureTarget::Unchosen => None,
        },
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
            stored::ConditionRule::SkillCheck(rule) => Condition::Check {
                check_id: rule.skill_check_id.to_string(),
                result: match rule.result {
                    stored::SkillCheckResult::NotAttempted => LatestResult::NotAttempted,
                    stored::SkillCheckResult::Succeeded => LatestResult::Succeeded,
                    stored::SkillCheckResult::Failed => LatestResult::Failed,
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
