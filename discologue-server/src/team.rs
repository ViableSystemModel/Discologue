use spacetimedb::{CtxDbRead, CtxDbWrite, ReducerContext, SpacetimeType, Table, ViewContext, reducer, table, view};

use crate::access::Access;
use crate::game::GameReadable;
use crate::helpers::required_name;
use crate::release::forget_releaser_without_team;
use crate::user::{UserFindBy, UserReadable};
use crate::user_edit_event::UserEditEvent;

const NOT_FOUND: &str = "This Team doesn't exist or you can't manage it.";

#[derive(Clone)]
#[table(accessor = team)]
pub struct Team {
    #[primary_key]
    #[auto_inc]
    pub team_id: u64,

    /// A Team belongs to exactly one Game, for good.
    #[index(btree)]
    pub game_id: u64,

    pub name: String,

    pub created: UserEditEvent,

    pub updated: Option<UserEditEvent>,

    pub deleted: Option<UserEditEvent>,
}

/// A member's place on a Team. Owners always have Write, and also manage the Team.
#[derive(SpacetimeType, Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum TeamRole {
    Reader,
    Writer,
    Owner,
}

impl TeamRole {
    pub fn access(self) -> Access {
        match self {
            Self::Reader => Access::Read,
            Self::Writer | Self::Owner => Access::Write,
        }
    }
}

impl From<Access> for TeamRole {
    fn from(access: Access) -> Self {
        match access {
            Access::Read => Self::Reader,
            Access::Write => Self::Writer,
        }
    }
}

#[derive(Clone)]
#[table(
    accessor = team_member,
    index(
        accessor = by_team_id_and_user_id,
        btree(columns = [team_id, user_id])
    ),
)]
pub struct TeamMember {
    #[primary_key]
    #[auto_inc]
    pub team_member_id: u64,

    #[index(btree)]
    pub team_id: u64,

    #[index(btree)]
    pub user_id: u64,

    pub role: TeamRole,

    pub created: UserEditEvent,

    pub updated: Option<UserEditEvent>,

    /// Whether they may make Team Releases, which owners always may.
    #[default(false)]
    pub can_release: bool,
}

impl TeamMember {
    pub fn may_release(&self) -> bool {
        self.can_release || self.role == TeamRole::Owner
    }
}

/// A Team in one of the caller's Games. `role` is empty when they aren't on it.
#[derive(SpacetimeType, Debug)]
pub struct MyTeam {
    pub team_id: u64,
    pub game_id: u64,
    pub name: String,
    pub role: Option<TeamRole>,
    pub can_manage: bool,
    pub can_release: bool,
}

#[derive(SpacetimeType, Debug)]
pub struct MyTeamMember {
    pub team_id: u64,
    pub user_id: u64,
    pub label: String,
    pub image_url: Option<String>,
    pub role: TeamRole,
    pub is_me: bool,
    /// Always true for owners.
    pub can_release: bool,
}

pub trait TeamReadable: CtxDbRead {
    fn find_team(&self, team_id: u64) -> Option<Team>;
    fn find_team_member(&self, team_id: u64, user_id: u64) -> Option<TeamMember>;

    /// The Teams someone is on, and their place on each.
    fn memberships(&self, user_id: u64) -> Vec<(Team, TeamRole)>;

    /// The highest Access any of someone's Teams in a Game gives them. It decides what they may do
    /// with what the whole Game shares, like its Voices.
    fn access_to_game(&self, game_id: u64, user_id: u64) -> Option<Access>;

    /// Every Team working on a Game.
    fn teams_of(&self, game_id: u64) -> Vec<Team>;

    /// Every Team in the Games someone owns or has a Team in.
    fn teams_in_users_games(&self, user_id: u64) -> Vec<Team>;

    /// Whether someone may invite, remove and change the members of a Team: its owners, and the
    /// owner of its Game.
    fn can_manage_team(&self, team: &Team, user_id: u64) -> bool;

    /// Whether someone may make a Team's releases. Nobody can without being on it, not even the
    /// owner of its Game.
    fn can_release_for(&self, team: &Team, user_id: u64) -> bool;

    /// A Team that someone may manage. Doesn't say which it is when they can't.
    fn require_managed_team(&self, team_id: u64, user_id: u64) -> Result<Team, String>;
}

pub trait TeamWriteable: CtxDbWrite {
    /// Adds a Team to a Game, with its creator as the first owner.
    fn add_team(&self, game_id: u64, name: String, created: UserEditEvent) -> Team;

    /// Puts someone on a Team, or changes their place on it.
    fn put_team_member(&self, team_id: u64, user_id: u64, role: TeamRole, edit: UserEditEvent);
}

impl<Db: CtxDbRead> TeamReadable for Db {
    fn find_team(&self, team_id: u64) -> Option<Team> {
        self.db_read_only()
            .team()
            .team_id()
            .find(team_id)
            .filter(|team| team.deleted.is_none())
    }

    fn find_team_member(&self, team_id: u64, user_id: u64) -> Option<TeamMember> {
        self.db_read_only()
            .team_member()
            .by_team_id_and_user_id()
            .filter((team_id, user_id))
            .next()
    }

    fn memberships(&self, user_id: u64) -> Vec<(Team, TeamRole)> {
        self.db_read_only()
            .team_member()
            .user_id()
            .filter(user_id)
            .filter_map(|member| self.find_team(member.team_id).map(|team| (team, member.role)))
            .collect()
    }

    fn access_to_game(&self, game_id: u64, user_id: u64) -> Option<Access> {
        self.memberships(user_id)
            .into_iter()
            .filter(|(team, _)| team.game_id == game_id)
            .map(|(_, role)| role.access())
            .max()
    }

    fn teams_of(&self, game_id: u64) -> Vec<Team> {
        self.db_read_only().team().game_id().filter(game_id).filter(|team| team.deleted.is_none()).collect()
    }

    fn teams_in_users_games(&self, user_id: u64) -> Vec<Team> {
        self.games_for_user(user_id).into_iter().flat_map(|game| self.teams_of(game.game_id)).collect()
    }

    fn can_manage_team(&self, team: &Team, user_id: u64) -> bool {
        self.find_team_member(team.team_id, user_id).is_some_and(|member| member.role == TeamRole::Owner)
            || self.find_game(team.game_id).is_some_and(|game| game.owner_user_id == user_id)
    }

    fn can_release_for(&self, team: &Team, user_id: u64) -> bool {
        self.find_team_member(team.team_id, user_id).is_some_and(|member| member.may_release())
    }

    fn require_managed_team(&self, team_id: u64, user_id: u64) -> Result<Team, String> {
        self.find_team(team_id)
            .filter(|team| self.can_manage_team(team, user_id))
            .ok_or_else(|| NOT_FOUND.to_string())
    }
}

impl<Db: CtxDbWrite> TeamWriteable for Db {
    fn add_team(&self, game_id: u64, name: String, created: UserEditEvent) -> Team {
        let team = self.db().team().insert(Team {
            team_id: 0,
            game_id,
            name,
            created: created.clone(),
            updated: None,
            deleted: None,
        });
        self.put_team_member(team.team_id, created.by, TeamRole::Owner, created);
        team
    }

    fn put_team_member(&self, team_id: u64, user_id: u64, role: TeamRole, edit: UserEditEvent) {
        match self.find_team_member(team_id, user_id) {
            Some(member) if member.role == role => {}
            Some(member) => {
                self.db().team_member().team_member_id().update(TeamMember {
                    role,
                    updated: Some(edit),
                    ..member
                });
            }
            None => {
                self.db().team_member().insert(TeamMember {
                    team_member_id: 0,
                    team_id,
                    user_id,
                    role,
                    created: edit,
                    updated: None,
                    can_release: false,
                });
            }
        }
    }
}

/// Only the Game's owner creates its Teams.
#[reducer]
pub fn create_team(ctx: &ReducerContext, game_id: u64, name: String) -> Result<(), String> {
    let name = required_name("Team", &name)?;
    let created = UserEditEvent::now(ctx)?;
    ctx.find_game(game_id)
        .filter(|game| game.owner_user_id == created.by)
        .ok_or("This Game doesn't exist or you don't own it.")?;
    ctx.add_team(game_id, name, created);
    Ok(())
}

/// Lets the Game's owner onto any of its Teams, so that no Team can be stranded without members.
#[reducer]
pub fn join_team(ctx: &ReducerContext, team_id: u64) -> Result<(), String> {
    let edit = UserEditEvent::now(ctx)?;
    let team = ctx
        .find_team(team_id)
        .filter(|team| ctx.find_game(team.game_id).is_some_and(|game| game.owner_user_id == edit.by))
        .ok_or("This Team doesn't exist or you don't own its Game.")?;
    ctx.put_team_member(team.team_id, edit.by, TeamRole::Owner, edit);
    Ok(())
}

#[reducer]
pub fn set_team_member_role(
    ctx: &ReducerContext,
    team_id: u64,
    member_user_id: u64,
    role: TeamRole,
) -> Result<(), String> {
    let edit = UserEditEvent::now(ctx)?;
    let team = ctx.require_managed_team(team_id, edit.by)?;
    ctx.find_team_member(team.team_id, member_user_id).ok_or("They aren't on this Team")?;
    ctx.put_team_member(team.team_id, member_user_id, role, edit);
    Ok(())
}

/// Lets a member make Team Releases, or no longer. It makes no difference for an owner, until they
/// aren't one anymore.
#[reducer]
pub fn set_team_member_can_release(
    ctx: &ReducerContext,
    team_id: u64,
    member_user_id: u64,
    can_release: bool,
) -> Result<(), String> {
    let edit = UserEditEvent::now(ctx)?;
    let team = ctx.require_managed_team(team_id, edit.by)?;
    let member = ctx.find_team_member(team.team_id, member_user_id).ok_or("They aren't on this Team")?;
    if member.can_release != can_release {
        ctx.db.team_member().team_member_id().update(TeamMember { can_release, updated: Some(edit), ..member });
    }
    Ok(())
}

/// Takes someone off a Team. Anyone may take themselves off.
#[reducer]
pub fn remove_team_member(ctx: &ReducerContext, team_id: u64, member_user_id: u64) -> Result<(), String> {
    let user = ctx.require_authed_user(ctx.sender())?;
    if member_user_id != user.user_id {
        ctx.require_managed_team(team_id, user.user_id)?;
    }
    let member = ctx.find_team_member(team_id, member_user_id).ok_or("They aren't on this Team")?;
    ctx.db.team_member().team_member_id().delete(member.team_member_id);
    if let Some(team) = ctx.find_team(team_id) {
        forget_releaser_without_team(ctx, team.game_id, member_user_id);
    }
    Ok(())
}

#[view(accessor = list_my_teams, public)]
pub fn list_my_teams(ctx: &ViewContext) -> Vec<MyTeam> {
    let Ok(user) = ctx.require_authed_user(ctx.sender()) else { return vec![] };
    ctx.teams_in_users_games(user.user_id)
        .into_iter()
        .map(|team| MyTeam {
            role: ctx.find_team_member(team.team_id, user.user_id).map(|member| member.role),
            can_manage: ctx.can_manage_team(&team, user.user_id),
            can_release: ctx.can_release_for(&team, user.user_id),
            team_id: team.team_id,
            game_id: team.game_id,
            name: team.name,
        })
        .collect()
}

/// Who is on a Team is only for its members and those who manage it.
#[view(accessor = list_my_team_members, public)]
pub fn list_my_team_members(ctx: &ViewContext) -> Vec<MyTeamMember> {
    let Ok(user) = ctx.require_authed_user(ctx.sender()) else { return vec![] };
    ctx.teams_in_users_games(user.user_id)
        .into_iter()
        .filter(|team| {
            ctx.find_team_member(team.team_id, user.user_id).is_some() || ctx.can_manage_team(team, user.user_id)
        })
        .flat_map(|team| ctx.db.team_member().team_id().filter(team.team_id))
        .filter_map(|member| {
            ctx.find_user(UserFindBy::UserId(member.user_id)).map(|person| MyTeamMember {
                team_id: member.team_id,
                user_id: member.user_id,
                label: person.label(),
                image_url: person.image_url,
                can_release: member.may_release(),
                role: member.role,
                is_me: member.user_id == user.user_id,
            })
        })
        .collect()
}
