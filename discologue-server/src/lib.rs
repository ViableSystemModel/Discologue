use spacetimedb::{ReducerContext, reducer};

mod access;
mod conversation;
mod game;
mod helpers;
mod identifier;
mod migration;
mod presence;
mod release;
mod state_variable;
mod team;
mod team_invite;
mod user;
mod user_edit_event;
mod user_identity;
mod voice;

#[cfg(test)]
mod tests;

use crate::user::UserWriteable;
use crate::user_identity::UserIdentityWriteable;

const AUTH_ISSUER_URL: &str = env!("AUTH_ISSUER_URL");

/// Recognises signed-in people. Anyone else stays connected, but every view is empty for them and
/// every reducer turns them away.
#[reducer(client_connected)]
pub fn identity_connected(ctx: &ReducerContext) {
    let jwt_claims = match ctx.sender_auth().jwt() {
        None => return,
        Some(claims) => claims
    };

    let issuer = jwt_claims.issuer();
    let subject = jwt_claims.subject();
    if issuer != AUTH_ISSUER_URL {
        if subject.starts_with("user_") {
            log::warn!("Detected Clerk token {} with unknown issuer {}", subject, issuer);
        }
        return;
    }

    let user = ctx.find_or_insert_user(subject.to_string(), ctx.timestamp);
    ctx.find_or_insert_user_identity(user.user_id, ctx.sender(), ctx.timestamp);
}

#[reducer(client_disconnected)]
pub fn identity_disconnected(ctx: &ReducerContext) {
    presence::forget_presence(ctx);
}
