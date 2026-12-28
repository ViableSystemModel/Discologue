use spacetimedb::{CtxDbRead, CtxDbWrite, Identity, Table, Timestamp, table};

use crate::user_identity::{UserIdentityReadable};

#[table(accessor = user)]
pub struct User {
    #[primary_key]
    #[auto_inc]
    pub user_id: u64,

    pub registered_at: Timestamp,

    #[unique]
    pub auth_subject: String,
}

pub enum UserFindBy {
    UserId(u64),
    AuthSubject(String),
    Identity(Identity),
}

pub trait UserReadable: CtxDbRead {
    fn find_user(
        self: &Self,
        by: UserFindBy,
    ) -> Option<User>;

    fn require_authed_user(
        self: &Self,
        sender: Identity,
    ) -> Result<User, String>;
}

pub trait UserWriteable: CtxDbWrite {
    fn find_or_insert_user(
        self: &Self,
        auth_subject: String,
        registered_at: Timestamp,
    ) -> User;
}

impl<Db: CtxDbRead> UserReadable for Db {
    fn find_user(
        self: &Self,
        by: UserFindBy,
    ) -> Option<User> {
        match by {
            UserFindBy::UserId(uid) => {
                self.db_read_only().user().user_id().find(uid)
            },
            UserFindBy::AuthSubject(auth_subject) => {
                self.db_read_only().user().auth_subject().find(auth_subject)
            },
            UserFindBy::Identity(identity) => {
                let user_identity = self.find_user_identity(identity, None);
                match user_identity {
                    None => return None,
                    Some(ui) => self.find_user(UserFindBy::UserId(ui.user_id)),
                }
            },
        }
    }

    fn require_authed_user(
        self: &Self,
        sender: Identity,
    ) -> Result<User, String> {
        match self.find_user(UserFindBy::Identity(sender)) {
            None => Err(format!("User not found for identity {}", sender)),
            Some(user) => Ok(user),
        }
    }
}

impl<Db: CtxDbWrite> UserWriteable for Db {
    fn find_or_insert_user(
        self: &Self,
        auth_subject: String,
        registered_at: Timestamp,
    ) -> User {
        self.find_user(UserFindBy::AuthSubject(auth_subject.clone()))
            .unwrap_or_else(|| self.db().user().insert(User {
                user_id: 0,
                registered_at: registered_at,
                auth_subject: auth_subject.clone(),
            }))
    }
}

