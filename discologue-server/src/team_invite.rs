use rand::RngCore;
use spacetimedb::{ReducerContext, SpacetimeType, Table, Timestamp, ViewContext, reducer, table, view};

use crate::access::Access;
use crate::helpers::optional_text;
use crate::team::{TeamReadable, TeamRole, TeamWriteable};
use crate::user::UserReadable;
use crate::user_edit_event::UserEditEvent;

#[derive(SpacetimeType, Clone, Debug, PartialEq, Eq)]
pub enum TeamInviteStatus {
    Pending,
    Accepted,
    Revoked,
}

/// A link that lets one person onto a Team, once.
#[derive(Clone)]
#[table(accessor = team_invite)]
pub struct TeamInvite {
    #[primary_key]
    #[auto_inc]
    pub invite_id: u64,

    #[index(btree)]
    pub team_id: u64,

    #[unique]
    pub token: String,

    pub access: Access,

    pub recipient_label: Option<String>,

    pub status: TeamInviteStatus,

    pub created: UserEditEvent,

    pub accepted_by: Option<u64>,

    pub accepted_at: Option<Timestamp>,

    pub revoked: Option<UserEditEvent>,
}

#[derive(SpacetimeType, Debug)]
pub struct MyTeamInvite {
    pub invite_id: u64,
    pub team_id: u64,
    pub token: String,
    pub access: Access,
    pub recipient_label: Option<String>,
    pub status: TeamInviteStatus,
}

fn generate_token(ctx: &ReducerContext) -> String {
    let mut bytes = [0u8; 16];
    ctx.rng().fill_bytes(&mut bytes);
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

#[reducer]
pub fn create_team_invite(
    ctx: &ReducerContext,
    team_id: u64,
    access: Access,
    recipient_label: Option<String>,
) -> Result<(), String> {
    let created = UserEditEvent::now(ctx)?;
    let team = ctx.require_managed_team(team_id, created.by)?;
    ctx.db.team_invite().insert(TeamInvite {
        invite_id: 0,
        team_id: team.team_id,
        token: generate_token(ctx),
        access,
        recipient_label: optional_text(recipient_label.as_deref()),
        status: TeamInviteStatus::Pending,
        created,
        accepted_by: None,
        accepted_at: None,
        revoked: None,
    });
    Ok(())
}

#[reducer]
pub fn revoke_team_invite(ctx: &ReducerContext, invite_id: u64) -> Result<(), String> {
    let edit = UserEditEvent::now(ctx)?;
    let invite = ctx
        .db
        .team_invite()
        .invite_id()
        .find(invite_id)
        .filter(|invite| ctx.require_managed_team(invite.team_id, edit.by).is_ok())
        .ok_or("This invite doesn't exist or you can't manage its Team.")?;
    if invite.status != TeamInviteStatus::Pending {
        return Err("Only pending invites can be revoked".to_string());
    }
    ctx.db.team_invite().invite_id().update(TeamInvite {
        status: TeamInviteStatus::Revoked,
        revoked: Some(edit),
        ..invite
    });
    Ok(())
}

#[reducer]
pub fn accept_team_invite(ctx: &ReducerContext, token: String) -> Result<(), String> {
    let edit = UserEditEvent::now(ctx)?;
    let invite = ctx
        .db
        .team_invite()
        .token()
        .find(token.trim().to_string())
        .ok_or("Invite not found or invalid")?;
    match invite.status {
        TeamInviteStatus::Pending => {}
        TeamInviteStatus::Accepted => return Err("This invite has already been used".to_string()),
        TeamInviteStatus::Revoked => return Err("This invite has been revoked".to_string()),
    }
    let team = ctx.find_team(invite.team_id).ok_or("The Team for this invite no longer exists")?;
    let role = TeamRole::from(invite.access);
    // Leaves the invite unused, so someone checking their own link doesn't spend it.
    if ctx.find_team_member(team.team_id, edit.by).is_some_and(|member| member.role >= role) {
        return Err("You're already on this Team".to_string());
    }

    ctx.put_team_member(team.team_id, edit.by, role, edit.clone());
    ctx.db.team_invite().invite_id().update(TeamInvite {
        status: TeamInviteStatus::Accepted,
        accepted_by: Some(edit.by),
        accepted_at: Some(edit.at),
        ..invite
    });
    Ok(())
}

#[view(accessor = list_my_team_invites, public)]
pub fn list_my_team_invites(ctx: &ViewContext) -> Vec<MyTeamInvite> {
    let Ok(user) = ctx.require_authed_user(ctx.sender()) else { return vec![] };
    ctx.teams_in_users_games(user.user_id)
        .into_iter()
        .filter(|team| ctx.can_manage_team(team, user.user_id))
        .flat_map(|team| ctx.db.team_invite().team_id().filter(team.team_id))
        .map(|invite| MyTeamInvite {
            invite_id: invite.invite_id,
            team_id: invite.team_id,
            token: invite.token,
            access: invite.access,
            recipient_label: invite.recipient_label,
            status: invite.status,
        })
        .collect()
}
