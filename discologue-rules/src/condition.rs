use serde::{Deserialize, Serialize};

use crate::{Conversation, Game, Kind, Value, Values};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Condition {
    Compare {
        /// None while unfinished.
        variable_id: Option<String>,
        op: CompareOp,
        value: Value,
    },
    /// How a Skill Check of the same Conversation went the last time.
    Check { check_id: String, result: LatestResult },
    Group { logic: Logic, negate: bool, rules: Vec<Condition> },
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CompareOp {
    Eq,
    Neq,
    Lt,
    Lte,
    Gt,
    Gte,
    Contains,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LatestResult {
    NotAttempted,
    Succeeded,
    Failed,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Logic {
    And,
    Or,
}

impl Condition {
    pub(crate) fn is_met(&self, conversation: &Conversation, game: &Game, values: &Values) -> bool {
        self.work_out(conversation, game, values).unwrap_or(false)
    }

    /// None when any part of it can't be worked out. Negating that doesn't make it true.
    fn work_out(&self, conversation: &Conversation, game: &Game, values: &Values) -> Option<bool> {
        match self {
            Condition::Compare { variable_id, op, value } => {
                let variable = game.variable(variable_id.as_deref()?)?;
                let fits = op.works_on(variable.kind) && variable.kind.holds(value);
                fits.then(|| op.compare(values.current(variable), value))
            }
            Condition::Check { check_id, result } => {
                let check = conversation.skill_check(check_id)?;
                let latest = match values.result(&check.id) {
                    None => LatestResult::NotAttempted,
                    Some(true) => LatestResult::Succeeded,
                    Some(false) => LatestResult::Failed,
                };
                Some(latest == *result)
            }
            Condition::Group { logic, negate, rules } => {
                let met: Vec<bool> = rules.iter().map(|rule| rule.work_out(conversation, game, values)).collect::<Option<_>>()?;
                let met = match logic {
                    Logic::And => met.iter().all(|each| *each),
                    // An empty group is met, whichever it is.
                    Logic::Or => met.is_empty() || met.contains(&true),
                };
                Some(met != *negate)
            }
        }
    }
}

impl CompareOp {
    fn works_on(self, kind: Kind) -> bool {
        match self {
            CompareOp::Eq | CompareOp::Neq => true,
            CompareOp::Lt | CompareOp::Lte | CompareOp::Gt | CompareOp::Gte => kind == Kind::Number,
            CompareOp::Contains => kind == Kind::Text,
        }
    }

    /// Only for values of the same type, which it works on.
    fn compare(self, actual: &Value, expected: &Value) -> bool {
        match (actual, expected) {
            (Value::Number(actual), Value::Number(expected)) => match self {
                CompareOp::Lt => actual < expected,
                CompareOp::Lte => actual <= expected,
                CompareOp::Gt => actual > expected,
                CompareOp::Gte => actual >= expected,
                _ => self.is_eq() == (actual == expected),
            },
            // Without regard to upper and lower case.
            (Value::Text(actual), Value::Text(expected)) => {
                let (actual, expected) = (actual.to_lowercase(), expected.to_lowercase());
                match self {
                    CompareOp::Contains => actual.contains(&expected),
                    _ => self.is_eq() == (actual == expected),
                }
            }
            _ => self.is_eq() == (actual == expected),
        }
    }

    fn is_eq(self) -> bool {
        self == CompareOp::Eq
    }
}
