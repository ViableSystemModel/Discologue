use spacetimedb::{SpacetimeType};

#[derive(SpacetimeType)]
pub struct MyPassage {
    pub passage_id: u64,
    pub conversation_id: u64,
    pub name: String,
    pub content: String,
}