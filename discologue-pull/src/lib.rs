//! Copies a Game from Discologue into the files that Godot plays it from. It knows nothing of Godot,
//! and only the plugin in the Godot editor uses it: finished games don't have it.
//!
//! Everything here blocks, so it needs a thread of its own.

use serde::Serialize;

mod convert;
mod fetch;
mod files;
mod sign_in;
#[path = "../spacetime_bindings/mod.rs"]
mod spacetime_bindings;

pub use fetch::{Pulled, PulledConversation, ReleaseChoice, list_games, list_releases, pull};
pub use files::{Report, linked, write};
pub use sign_in::{BrowserSignIn, Login};

#[derive(Clone, Debug, PartialEq)]
pub struct GameChoice {
    pub id: String,
    pub name: String,
}

/// What a project has of its Game.
#[derive(Clone, Debug, PartialEq)]
pub enum Source {
    Latest,
    GameRelease { id: String, number: u32 },
}

/// The Team Release that Latest has a Team's Conversations from, for someone without Access to them.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct TeamReleaseUsed {
    pub id: String,
    pub team: String,
    pub number: u32,
}

/// Where Discologue is.
#[derive(Clone, Debug)]
pub struct Server {
    pub uri: String,
    pub database: String,
    pub accounts: Accounts,
}

/// Where people sign in.
#[derive(Clone, Debug)]
pub struct Accounts {
    pub issuer: String,
    /// Identifies the plugin, and isn't secret.
    pub client_id: String,
}

impl Server {
    /// The one everybody uses, unless these say otherwise, such as for one on this computer.
    pub fn from_environment() -> Self {
        let live = Self::live();
        let or = |name: &str, otherwise: String| std::env::var(name).unwrap_or(otherwise);
        Server {
            uri: or("DISCOLOGUE_URI", live.uri),
            database: or("DISCOLOGUE_DATABASE", live.database),
            accounts: Accounts {
                issuer: or("DISCOLOGUE_ISSUER", live.accounts.issuer),
                client_id: or("DISCOLOGUE_CLIENT_ID", live.accounts.client_id),
            },
        }
    }

    pub fn live() -> Self {
        Server {
            uri: "https://maincloud.spacetimedb.com".to_string(),
            database: "discologue".to_string(),
            accounts: Accounts {
                issuer: "https://clerk.discologue.dev".to_string(),
                client_id: "6uqK9zsAipI4rT6W".to_string(),
            },
        }
    }
}

fn http() -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|error| format!("Can't connect to the internet: {error}"))
}
