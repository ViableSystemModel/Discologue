use spacetimedb::SpacetimeType;

/// What a Developer may do in a Conversation. Ordered, so that the lower or higher of two is
/// `min` or `max`: Write includes Read.
#[derive(SpacetimeType, Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Access {
    Read,
    Write,
}
