use spacetimedb::{CtxDbRead, CtxDbWrite, Identity, ReducerContext, Table, Timestamp, reducer, table};

use crate::helpers::optional_text;
use crate::user_identity::{UserIdentityReadable};

const MAX_DISPLAY_NAME_CHARS: usize = 80;
const MAX_IMAGE_URL_CHARS: usize = 2048;

#[derive(Clone)]
#[table(accessor = user)]
pub struct User {
    #[primary_key]
    #[auto_inc]
    pub user_id: u64,

    pub registered_at: Timestamp,

    #[unique]
    pub auth_subject: String,

    /// Chosen by the person, through their sign-in account.
    pub display_name: Option<String>,

    pub image_url: Option<String>,
}

impl User {
    /// The name other Developers see.
    pub fn label(&self) -> String {
        self.display_name.clone().unwrap_or_else(|| format!("Developer #{}", self.user_id))
    }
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
            None => Err("Sign in to do this".to_string()),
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
                display_name: None,
                image_url: None,
            }))
    }
}

/// Sets the caller's own name and picture, as other Developers see them.
#[reducer]
pub fn set_profile(
    ctx: &ReducerContext,
    display_name: Option<String>,
    image_url: Option<String>,
) -> Result<(), String> {
    let user = ctx.require_authed_user(ctx.sender())?;
    let display_name = optional_text(display_name.as_deref())
        .map(|name| name.chars().take(MAX_DISPLAY_NAME_CHARS).collect::<String>());
    let image_url = optional_text(image_url.as_deref())
        .filter(|url| url.starts_with("https://") && url.len() <= MAX_IMAGE_URL_CHARS);
    if user.display_name == display_name && user.image_url == image_url {
        return Ok(());
    }
    ctx.db.user().user_id().update(User { display_name, image_url, ..user });
    Ok(())
}
