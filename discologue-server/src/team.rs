use spacetimedb::{CtxDbRead, CtxDbWrite, SpacetimeType, Table, Timestamp, table};
use crate::user_edit_event::UserEditEvent;

#[derive(Clone)]
#[table(accessor = team)]
pub struct Team {
    #[primary_key]
    #[auto_inc]
    pub team_id: u64,

    pub name: String,

    #[index(btree)]
    pub owner_user_id: u64,

    pub created: UserEditEvent,

    pub updated: Option<UserEditEvent>,

    pub deleted: Option<UserEditEvent>,
}

#[derive(SpacetimeType, PartialEq, Eq, Clone)]
pub enum TeamRole {
    Owner,
    Member,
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
}

#[derive(SpacetimeType)]
pub struct MyTeam {
    pub team_id: u64,
    pub name: String,
    pub owned: bool,
    pub role: TeamRole,
}

pub trait TeamReadable: CtxDbRead {
    fn find_team(&self, team_id: u64) -> Option<Team>;
    fn user_teams(&self, user_id: u64) -> Vec<MyTeam>;
}

pub trait TeamWriteable: CtxDbWrite {
    fn create_team(&self, name: String, owner_user_id: u64, created_at: Timestamp) -> Team;
    fn add_team_member(
        &self,
        team_id: u64,
        user_id: u64,
        role: TeamRole,
        created_at: Timestamp,
    ) -> TeamMember;
}

impl<Db: CtxDbRead> TeamReadable for Db {
    fn find_team(&self, team_id: u64) -> Option<Team> {
        self.db_read_only()
            .team()
            .team_id()
            .find(team_id)
            .filter(|team| team.deleted.is_none())
    }

    fn user_teams(&self, user_id: u64) -> Vec<MyTeam> {
        self.db_read_only()
            .team_member()
            .user_id()
            .filter(user_id)
            .filter_map(|member| {
                self.find_team(member.team_id).map(|team| MyTeam {
                    team_id: team.team_id,
                    name: team.name,
                    owned: team.owner_user_id == user_id,
                    role: member.role,
                })
            })
            .collect()
    }
}

impl<Db: CtxDbWrite> TeamWriteable for Db {
    fn create_team(&self, name: String, owner_user_id: u64, created_at: Timestamp) -> Team {
        self.db().team().insert(Team {
            team_id: 0,
            name,
            owner_user_id,
            created: UserEditEvent {
                by: owner_user_id,
                at: created_at,
            },
            updated: None,
            deleted: None,
        })
    }

    fn add_team_member(
        &self,
        team_id: u64,
        user_id: u64,
        role: TeamRole,
        created_at: Timestamp,
    ) -> TeamMember {
        if let Some(existing) = self
            .db()
            .team_member()
            .by_team_id_and_user_id()
            .filter((team_id, user_id))
            .next()
        {
            return existing;
        }
        self.db().team_member().insert(TeamMember {
            team_member_id: 0,
            team_id,
            user_id,
            role,
            created: UserEditEvent {
                by: user_id,
                at: created_at,
            },
            updated: None,
        })
    }
}
