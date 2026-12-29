use std::fmt;

use serde::{Deserialize, Serialize};

/// What a State Variable or a field of a Signal can hold.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Value {
    Boolean(bool),
    Number(f64),
    Text(String),
}

impl fmt::Display for Value {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        match self {
            Value::Boolean(value) => value.fmt(f),
            Value::Number(value) => value.fmt(f),
            Value::Text(value) => write!(f, "{value:?}"),
        }
    }
}

/// The type of a State Variable.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Boolean,
    Number,
    #[serde(rename = "string")]
    Text,
    Enum,
}

impl Kind {
    /// Whether it's the right type of value. An enum allows only some of those that are.
    pub(crate) fn holds(self, value: &Value) -> bool {
        match value {
            Value::Boolean(_) => self == Kind::Boolean,
            Value::Number(number) => self == Kind::Number && number.is_finite(),
            Value::Text(_) => matches!(self, Kind::Text | Kind::Enum),
        }
    }
}
