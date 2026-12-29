//! Gives every Voice and Conversation an identifier, made from its name as for a new one.

use std::collections::{HashMap, HashSet};

use spacetimedb::{MigrationContext, Table};

use super::{Dropped, dropped};
use crate::conversation::{Conversation, conversation};
use crate::identifier::identifier_from;
use crate::team::team;
use crate::user_edit_event::UserEditEvent;
use crate::voice::{Voice, voice};

pub(super) fn migrate(ctx: &MigrationContext<Dropped>) -> Result<(), String> {
    let mut taken = Taken::default();
    let mut voices: Vec<_> = ctx.dropped.voice().iter().collect();
    // The oldest gets the plainest one. Deleted ones come last, but get their own too, so that they
    // can still be restored.
    voices.sort_by_key(|old| (old.deleted.is_some(), old.voice_id));
    for old in voices {
        ctx.db.voice().insert(Voice {
            voice_id: old.voice_id,
            game_id: old.game_id,
            identifier: taken.next(old.game_id, &old.name, "voice"),
            name: old.name,
            title: old.title,
            color: old.color,
            portrait: old.portrait,
            created: event(old.created),
            updated: old.updated.map(event),
            deleted: old.deleted.map(event),
        });
    }

    let mut taken = Taken::default();
    let mut conversations: Vec<_> = ctx.dropped.conversation().iter().collect();
    conversations.sort_by_key(|old| (old.deleted.is_some(), old.conversation_id));
    for old in conversations {
        let team = ctx
            .db
            .team()
            .team_id()
            .find(old.team_id)
            .ok_or_else(|| format!("Conversation {} has no Team.", old.conversation_id))?;
        ctx.db.conversation().insert(Conversation {
            conversation_id: old.conversation_id,
            team_id: old.team_id,
            identifier: taken.next(team.game_id, &old.name, "conversation"),
            name: old.name,
            entry_point: old.entry_point,
            created: event(old.created),
            updated: old.updated.map(event),
            deleted: old.deleted.map(event),
        });
    }
    Ok(())
}

/// The identifiers given out so far, by Game.
#[derive(Default)]
struct Taken(HashMap<u64, HashSet<String>>);

impl Taken {
    fn next(&mut self, game_id: u64, name: &str, kind: &str) -> String {
        let taken = self.0.entry(game_id).or_default();
        let identifier = identifier_from(name, kind, |each| taken.contains(each));
        taken.insert(identifier.clone());
        identifier
    }
}

fn event(old: dropped::UserEditEvent) -> UserEditEvent {
    UserEditEvent { by: old.by, at: old.at }
}
