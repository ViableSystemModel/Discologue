use spacetimedb::{SpacetimeType, Timestamp};

#[derive(SpacetimeType, Clone)]
pub struct UserEditEvent {
    pub by: u64,
    pub at: Timestamp,
}