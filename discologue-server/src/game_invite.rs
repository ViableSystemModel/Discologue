use spacetimedb::{CtxDbRead, CtxDbWrite, SpacetimeType, Table, Timestamp, table};
use crate::game::GameReadable;
use crate::game_access::{GameAccessType, game_access__view};
use crate::user::UserReadable;
use crate::user_edit_event::UserEditEvent;

#[derive(SpacetimeType, PartialEq, Eq, Clone)]
pub enum GameInviteStatus {
    Pending,
    Accepted,
    Revoked,
}

#[derive(Clone)]
#[table(accessor = game_invite)]
pub struct GameInvite {
    #[primary_key]
    #[auto_inc]
    pub invite_id: u64,

    #[index(btree)]
    pub game_id: u64,

    #[unique]
    pub token: String,

    pub access_type: GameAccessType,

    pub recipient_label: Option<String>,

    pub status: GameInviteStatus,

    pub created: UserEditEvent,

    pub accepted_by: Option<u64>,

    pub accepted_at: Option<Timestamp>,

    pub revoked: Option<UserEditEvent>,
}

#[derive(SpacetimeType)]
pub struct MyGameInvite {
    pub invite_id: u64,
    pub game_id: u64,
    pub game_name: String,
    pub token: String,
    pub access_type: GameAccessType,
    pub recipient_label: Option<String>,
    pub status: GameInviteStatus,
    pub created_by_user_id: u64,
    pub accepted_by_user_id: Option<u64>,
}

#[derive(SpacetimeType)]
pub struct MyGameMember {
    pub game_id: u64,
    pub user_id: u64,
    pub auth_subject: String,
    pub access_type: GameAccessType,
    pub owned: bool,
}

pub trait GameInviteReadable: CtxDbRead {
    fn find_invite_by_id(&self, invite_id: u64) -> Option<GameInvite>;
    fn find_invite_by_token(&self, token: &str) -> Option<GameInvite>;
    fn game_invites_for_user(&self, user_id: u64) -> Vec<MyGameInvite>;
    fn game_members_for_user(&self, user_id: u64) -> Vec<MyGameMember>;
}

pub trait GameInviteWriteable: CtxDbWrite {
    fn insert_game_invite(
        &self,
        game_id: u64,
        token: String,
        access_type: GameAccessType,
        recipient_label: Option<String>,
        created_by: u64,
        created_at: Timestamp,
    ) -> GameInvite;

    fn update_game_invite(&self, invite: GameInvite) -> GameInvite;
}

impl<Db: CtxDbRead> GameInviteReadable for Db {
    fn find_invite_by_id(&self, invite_id: u64) -> Option<GameInvite> {
        self.db_read_only().game_invite().invite_id().find(invite_id)
    }

    fn find_invite_by_token(&self, token: &str) -> Option<GameInvite> {
        self.db_read_only()
            .game_invite()
            .token()
            .find(token.to_string())
    }

    fn game_invites_for_user(&self, user_id: u64) -> Vec<MyGameInvite> {
        self.db_read_only()
            .game_access()
            .user_id()
            .filter(user_id)
            .filter(|ga| ga.access_type.can_write())
            .filter_map(|ga| self.find_game(ga.game_id))
            .flat_map(|game| {
                self.db_read_only()
                    .game_invite()
                    .game_id()
                    .filter(game.game_id)
                    .map(move |invite| MyGameInvite {
                        invite_id: invite.invite_id,
                        game_id: invite.game_id,
                        game_name: game.name.clone(),
                        token: invite.token,
                        access_type: invite.access_type,
                        recipient_label: invite.recipient_label,
                        status: invite.status,
                        created_by_user_id: invite.created.by,
                        accepted_by_user_id: invite.accepted_by,
                    })
                    .collect::<Vec<_>>()
            })
            .collect()
    }

    fn game_members_for_user(&self, user_id: u64) -> Vec<MyGameMember> {
        self.db_read_only()
            .game_access()
            .user_id()
            .filter(user_id)
            .filter(|ga| ga.access_type.can_read())
            .filter_map(|ga| self.find_game(ga.game_id))
            .flat_map(|game| {
                self.db_read_only()
                    .game_access()
                    .game_id()
                    .filter(game.game_id)
                    .filter_map(move |member_access| {
                        self.find_user(crate::user::UserFindBy::UserId(member_access.user_id))
                            .map(|member_user| MyGameMember {
                                game_id: game.game_id,
                                user_id: member_user.user_id,
                                auth_subject: member_user.auth_subject,
                                access_type: member_access.access_type,
                                owned: game.owner_user_id == member_user.user_id,
                            })
                    })
                    .collect::<Vec<_>>()
            })
            .collect()
    }
}

impl<Db: CtxDbWrite> GameInviteWriteable for Db {
    fn insert_game_invite(
        &self,
        game_id: u64,
        token: String,
        access_type: GameAccessType,
        recipient_label: Option<String>,
        created_by: u64,
        created_at: Timestamp,
    ) -> GameInvite {
        self.db().game_invite().insert(GameInvite {
            invite_id: 0,
            game_id,
            token,
            access_type,
            recipient_label,
            status: GameInviteStatus::Pending,
            created: UserEditEvent {
                by: created_by,
                at: created_at,
            },
            accepted_by: None,
            accepted_at: None,
            revoked: None,
        })
    }

    fn update_game_invite(&self, invite: GameInvite) -> GameInvite {
        self.db().game_invite().invite_id().update(invite)
    }
}
