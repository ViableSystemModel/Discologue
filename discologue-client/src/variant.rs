use discologue_rules::Value;
use godot::prelude::*;

pub fn to_variant(value: &Value) -> Variant {
    match value {
        Value::Boolean(value) => value.to_variant(),
        Value::Number(value) => value.to_variant(),
        Value::Text(value) => GString::from(value.as_str()).to_variant(),
    }
}

pub fn to_dictionary<'a>(entries: impl IntoIterator<Item = (&'a str, &'a Value)>) -> VarDictionary {
    entries.into_iter().map(|(name, value)| (GString::from(name).to_variant(), to_variant(value))).collect()
}

/// None for anything a State Variable can never hold.
pub fn from_variant(variant: &Variant) -> Option<Value> {
    match variant.get_type() {
        VariantType::BOOL => Some(Value::Boolean(variant.to())),
        VariantType::INT => Some(Value::Number(variant.to::<i64>() as f64)),
        VariantType::FLOAT => Some(Value::Number(variant.to())),
        VariantType::STRING | VariantType::STRING_NAME => Some(Value::Text(variant.stringify().to_string())),
        _ => None,
    }
}
