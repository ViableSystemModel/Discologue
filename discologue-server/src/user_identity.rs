use spacetimedb::{CtxDbRead, CtxDbWrite, Identity, Table, Timestamp, table};

#[table(
    accessor = user_identity,
    index(
        accessor = by_user_id_and_identity,
        btree(columns = [user_id, identity])
    )
)]
pub struct UserIdentity {
    #[index(btree)]
    pub user_id: u64,

    #[unique]
    pub identity: Identity,

    pub created_at: Timestamp,
}

pub trait UserIdentityReadable: CtxDbRead {
    fn find_user_identity(
        self: &Self,
        identity: Identity,
        user_id: Option<u64>,
    ) -> Option<UserIdentity>;
}

pub trait UserIdentityWriteable: CtxDbWrite {
    fn find_or_insert_user_identity(
        self: &Self,
        user_id: u64,
        identity: Identity,
        created_at: Timestamp,
    ) -> UserIdentity;
}

impl<Db: CtxDbRead> UserIdentityReadable for Db {
    fn find_user_identity(
        self: &Self,
        identity: Identity,
        user_id: Option<u64>,
    ) -> Option<UserIdentity> {
        match user_id {
            Some(uid) => {
                self.db_read_only()
                    .user_identity()
                    .by_user_id_and_identity()
                    .filter((uid, identity))
                    .next()
            },
            None => {
                self.db_read_only()
                    .user_identity()
                    .identity()
                    .find(identity)
            },
        }
    }
}


impl<Db: CtxDbWrite> UserIdentityWriteable for Db {
    fn find_or_insert_user_identity(
        self: &Self,
        user_id: u64,
        identity: Identity,
        created_at: Timestamp,
    ) -> UserIdentity {
        self.find_user_identity(identity, Some(user_id))
            .unwrap_or_else(|| self.db().user_identity().insert(UserIdentity {
                user_id: user_id,
                identity: identity,
                created_at: created_at,
            }))
    }
}