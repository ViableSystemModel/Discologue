use spacetimedb::{ReducerContext, SpacetimeType, Timestamp};

use crate::user::UserReadable;

/// Who changed something, and when.
#[derive(SpacetimeType, Clone, Debug, PartialEq)]
pub struct UserEditEvent {
    pub by: u64,
    pub at: Timestamp,
}

impl UserEditEvent {
    /// The caller, now. Fails when they aren't signed in.
    pub fn now(ctx: &ReducerContext) -> Result<Self, String> {
        let user = ctx.require_authed_user(ctx.sender())?;
        Ok(UserEditEvent { by: user.user_id, at: ctx.timestamp })
    }
}
