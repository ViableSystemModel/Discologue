use std::cell::Cell;
use std::cmp::Reverse;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver};
use std::thread;
use std::time::{Duration, Instant};

use chrono::{DateTime, Local};
use discologue_rules::{Conversation, SharedDefinitions};
use spacetimedb_sdk::{DbContext, Table, Timestamp};

use crate::spacetime_bindings::*;
use crate::{GameChoice, Server, Source, TeamReleaseUsed, convert, http};

/// For any one step.
const PATIENCE: Duration = Duration::from_secs(60);

/// A Game Release to choose.
#[derive(Clone, Debug, PartialEq)]
pub struct ReleaseChoice {
    pub id: String,
    pub number: u32,
    pub name: Option<String>,
    pub made_by: String,
    pub made_at: DateTime<Local>,
}

/// Everything there is to write.
#[derive(Debug)]
pub struct Pulled {
    pub source: Source,
    /// Those that Latest has Conversations from.
    pub team_releases: Vec<TeamReleaseUsed>,
    pub shared: SharedDefinitions,
    pub conversations: Vec<PulledConversation>,
    /// By file name, from the folder that everything goes in.
    pub portraits: BTreeMap<String, Vec<u8>>,
    /// What else there is to choose, newest first.
    pub releases: Vec<ReleaseChoice>,
}

#[derive(Clone, Debug)]
pub struct PulledConversation {
    pub content: Conversation,
    /// The last time that anything in it was.
    pub changed_at: Timestamp,
    /// Someone with Access may have Pulled what's newer. That's so for a Team Release in Latest.
    pub may_be_outdated: bool,
}

/// The Games someone owns or has a Team in.
pub fn list_games(server: &Server, token: &str, cancelled: &AtomicBool) -> Result<Vec<GameChoice>, String> {
    let connection = Connection::open(server, token, cancelled)?;
    connection.load(&["SELECT * FROM list_my_games".to_string()])?;
    let mut games: Vec<MyGame> = connection.db().list_my_games().iter().collect();
    games.sort_by_key(|game| (game.name.to_lowercase(), game.game_id));
    Ok(games.into_iter().map(|game| GameChoice { id: game.game_id.to_string(), name: game.name }).collect())
}

/// The Game Releases of a Game, newest first.
pub fn list_releases(server: &Server, token: &str, game_id: &str, cancelled: &AtomicBool) -> Result<Vec<ReleaseChoice>, String> {
    let connection = Connection::open(server, token, cancelled)?;
    connection.load(&["SELECT * FROM list_my_games".to_string(), "SELECT * FROM list_game_releases".to_string()])?;
    let game = connection.game(game_id)?;
    Ok(connection.releases(game.game_id))
}

/// A whole Game: a Game Release, or Latest as it is at one moment.
pub fn pull(server: &Server, token: &str, game_id: &str, release_id: Option<&str>, cancelled: &AtomicBool) -> Result<Pulled, String> {
    let connection = Connection::open(server, token, cancelled)?;
    connection.load(&["SELECT * FROM list_my_games".to_string(), "SELECT * FROM list_game_releases".to_string()])?;
    let game = connection.game(game_id)?;
    let Content { source, team_releases, conversations, voices, state_variables } = match release_id {
        None => connection.latest(&game)?,
        Some(id) => connection.release(&game, id)?,
    };
    let releases = connection.releases(game.game_id);
    connection.close();

    // Deleted Voices only while a Passage or a Check still has one, as the player sees it.
    let contents = || conversations.iter().map(|each| &each.content);
    let passages = contents().flat_map(|each| &each.passages).map(|passage| &passage.voice_id);
    let used: HashSet<&str> =
        passages.chain(contents().flat_map(Conversation::checks).map(|check| &check.voice_id)).flatten().map(String::as_str).collect();
    let voices = voices.into_iter().filter(|voice| !voice.deleted || used.contains(voice.voice_id.to_string().as_str()));
    let (voices, portraits) = with_portraits(server, voices.collect(), cancelled)?;
    let shared = SharedDefinitions { id: game.game_id.to_string(), name: game.name, state_variables, voices };
    Ok(Pulled { source, team_releases, shared, conversations, portraits, releases })
}

/// What a Pull gets, before it looks at portraits.
struct Content {
    source: Source,
    team_releases: Vec<TeamReleaseUsed>,
    conversations: Vec<PulledConversation>,
    voices: Vec<ConversationVoice>,
    state_variables: Vec<discologue_rules::StateVariable>,
}

/// A Conversation from a release, by the id of its copy, and what game code calls it.
struct Copy {
    id: u64,
    identifier: String,
}

/// What Latest has at some moment.
struct Latest {
    /// With Access, as they are now.
    live: Vec<MyConversation>,
    /// The others.
    released: Vec<Copy>,
    team_releases: Vec<TeamReleaseUsed>,
}

impl Connection<'_> {
    fn game(&self, game_id: &str) -> Result<MyGame, String> {
        let game = self.db().list_my_games().iter().find(|game| game.game_id.to_string() == game_id);
        game.ok_or_else(|| "This project's Game doesn't exist in Discologue, or you're not on any of its Teams.".to_string())
    }

    fn releases(&self, game_id: u64) -> Vec<ReleaseChoice> {
        let mut releases: Vec<_> = self.db().list_game_releases().iter().filter(|release| release.game_id == game_id).collect();
        releases.sort_by_key(|release| Reverse(release.number));
        let releases = releases.into_iter().map(|release| ReleaseChoice {
            id: release.game_release_id.to_string(),
            number: release.number,
            name: release.name,
            made_by: release.made_by,
            made_at: DateTime::from(release.made_at.to_system_time()),
        });
        releases.collect()
    }

    fn release(&self, game: &MyGame, release_id: &str) -> Result<Content, String> {
        let release = self
            .db()
            .list_game_releases()
            .iter()
            .find(|release| release.game_id == game.game_id && release.game_release_id.to_string() == release_id)
            .ok_or_else(|| format!("\"{}\" doesn't have the Game Release that this project is on. Choose another.", game.name))?;
        let copies: Vec<_> = release
            .conversations
            .iter()
            .map(|each| Copy { id: each.conversation_copy_id, identifier: each.identifier.clone() })
            .collect();
        let mut queries: Vec<_> = copies.iter().map(Copy::query).collect();
        queries.push(format!("SELECT * FROM released_definitions({})", release.game_release_id));
        self.load(&queries)?;
        let definitions = self.db().released_definitions().iter().next().ok_or(INCOMPLETE)?;
        Ok(Content {
            source: Source::GameRelease { id: release.game_release_id.to_string(), number: release.number },
            team_releases: vec![],
            conversations: in_order(self.copied(copies, false)?),
            voices: definitions.voices,
            state_variables: definitions.state_variables.into_iter().map(convert::released_variable).collect(),
        })
    }

    fn latest(&self, game: &MyGame) -> Result<Content, String> {
        self.load(&[
            "SELECT * FROM list_my_conversations".to_string(),
            "SELECT * FROM list_my_teams".to_string(),
            "SELECT * FROM list_team_releases".to_string(),
            format!("SELECT * FROM game_voices({})", game.game_id),
            format!("SELECT * FROM game_state_variables({})", game.game_id),
        ])?;
        // What was loaded stays up to date, so once nothing is missing, all of it is from one moment.
        let mut asked = HashSet::new();
        let Latest { live, released, team_releases } = loop {
            let latest = self.latest_now(game.game_id);
            let live = latest.live.iter().map(|each| format!("SELECT * FROM conversation_content({})", each.conversation_id));
            let queries = live.chain(latest.released.iter().map(Copy::query));
            let missing: Vec<_> = queries.filter(|query| asked.insert(query.clone())).collect();
            if missing.is_empty() {
                break latest;
            }
            self.load(&missing)?;
        };
        if live.is_empty() && released.is_empty() {
            return Err(format!(
                "There's nothing in \"{}\" to Pull yet: no Conversations that you have Access to, and no Team Releases with others.",
                game.name
            ));
        }

        let mut contents: HashMap<u64, ConversationContent> =
            self.db().conversation_content().iter().map(|row| (row.conversation.conversation_id, row)).collect();
        let mut conversations = self.copied(released, true)?;
        for conversation in live {
            let content = contents.remove(&conversation.conversation_id).ok_or(INCOMPLETE)?;
            if let Some(whose) = damaged(&content) {
                return Err(format!(
                    "Can't read the Conversation \"{}\". The text of {whose} is damaged. Look it over and edit it in Discologue, then pull again.",
                    conversation.name
                ));
            }
            conversations.push(PulledConversation {
                changed_at: content.conversation.changed_at,
                content: convert::conversation(content, conversation.identifier),
                may_be_outdated: false,
            });
        }

        let voices: BTreeMap<u64, ConversationVoice> =
            self.db().game_voices().iter().map(|row| (row.voice.voice_id, row.voice)).collect();
        let mut variables: Vec<StateVariable> = self
            .db()
            .game_state_variables()
            .iter()
            .filter(|variable| variable.deleted.is_none())
            .filter(|variable| match variable.belongs_to {
                StateVariableOwner::Voice(voice) => voices.get(&voice).is_some_and(|voice| !voice.deleted),
                StateVariableOwner::Game | StateVariableOwner::Conversation(_) => true,
            })
            .collect();
        variables.sort_by_key(|variable| variable.state_variable_id);
        Ok(Content {
            source: Source::Latest,
            team_releases,
            conversations: in_order(conversations),
            voices: voices.into_values().collect(),
            state_variables: variables.into_iter().map(convert::variable).collect(),
        })
    }

    fn latest_now(&self, game_id: u64) -> Latest {
        let db = self.db();
        let live: Vec<MyConversation> = db.list_my_conversations().iter().filter(|each| each.game_id == game_id).collect();
        let accessible: HashSet<u64> = live.iter().map(|each| each.conversation_id).collect();
        let teams: BTreeMap<u64, MyTeam> =
            db.list_my_teams().iter().filter(|team| team.game_id == game_id).map(|team| (team.team_id, team)).collect();
        let mut newest: BTreeMap<u64, MyTeamRelease> = BTreeMap::new();
        for release in db.list_team_releases().iter().filter(|release| teams.contains_key(&release.team_id)) {
            if newest.get(&release.team_id).is_none_or(|known| known.number < release.number) {
                newest.insert(release.team_id, release);
            }
        }
        let (mut released, mut team_releases) = (vec![], vec![]);
        for (team_id, mut release) in newest {
            release.conversations.retain(|each| !accessible.contains(&each.conversation_id));
            if release.conversations.is_empty() {
                continue;
            }
            team_releases.push(TeamReleaseUsed {
                id: release.team_release_id.to_string(),
                team: teams[&team_id].name.clone(),
                number: release.number,
            });
            // They always go by the current identifier, as another Conversation may have the old one by now.
            released.extend(release.conversations.into_iter().map(|each| Copy {
                id: each.conversation_copy_id,
                identifier: each.current_identifier.unwrap_or(each.identifier),
            }));
        }
        Latest { live, released, team_releases }
    }

    /// Once they're loaded. What's damaged in them stays so, as nobody can change a release.
    fn copied(&self, copies: Vec<Copy>, may_be_outdated: bool) -> Result<Vec<PulledConversation>, String> {
        let mut contents: HashMap<u64, ConversationContent> =
            self.db().released_conversation().iter().map(|row| (row.conversation.conversation_copy_id, row)).collect();
        let copies = copies.into_iter().map(|copy| {
            let content = contents.remove(&copy.id).ok_or(INCOMPLETE)?;
            let changed_at = content.conversation.changed_at;
            Ok(PulledConversation { content: convert::conversation(content, copy.identifier), changed_at, may_be_outdated })
        });
        copies.collect()
    }
}

impl Copy {
    fn query(&self) -> String {
        format!("SELECT * FROM released_conversation({})", self.id)
    }
}

const INCOMPLETE: &str = "Discologue didn't send everything. Try again.";

fn in_order(mut conversations: Vec<PulledConversation>) -> Vec<PulledConversation> {
    conversations.sort_by_key(|each| each.content.identifier.to_lowercase());
    conversations
}

/// Whose text can't be read in full, if any.
fn damaged(content: &ConversationContent) -> Option<String> {
    let title = |id| content.passages.iter().find(|passage| passage.passage_id == id).map(|passage| &*passage.title).unwrap_or_default();
    let passage = content.passages.iter().find(|passage| passage.damaged).map(|passage| format!("\"{}\"", passage.title));
    passage.or_else(|| {
        let option = content.options.iter().find(|option| option.damaged)?;
        Some(format!("a Response Option in \"{}\"", title(option.passage_id)))
    })
    .or_else(|| {
        let passage = content.passages.iter().find(|each| each.alternates.iter().flatten().any(|alternate| alternate.damaged))?;
        Some(format!("an Alternate of \"{}\"", passage.title))
    })
}

type Voices = (Vec<discologue_rules::Voice>, BTreeMap<String, Vec<u8>>);

fn with_portraits(server: &Server, rows: Vec<ConversationVoice>, cancelled: &AtomicBool) -> Result<Voices, String> {
    let http = http()?;
    let (mut voices, mut portraits) = (vec![], BTreeMap::new());
    for row in rows {
        let mut file = None;
        if let Some(path) = &row.portrait_path {
            go_on(cancelled)?;
            let failed = |why: String| format!("Can't download the portrait of \"{}\": {why}", row.name);
            let picture = http
                .get(format!("{}/{}", server.uri.trim_end_matches('/'), path.trim_start_matches('/')))
                .send()
                .and_then(|answer| answer.error_for_status()?.bytes())
                .map_err(|error| failed(error.without_url().to_string()))?;
            let kind = match &picture[..] {
                [0x89, b'P', b'N', b'G', ..] => "png",
                [0xff, 0xd8, ..] => "jpg",
                [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => "webp",
                _ => return Err(failed("it isn't a kind of picture that Godot knows.".to_string())),
            };
            // Another Voice may have got the identifier of a deleted one.
            let whose = if row.deleted { format!("{}_{}", row.identifier, row.voice_id) } else { row.identifier.clone() };
            let name = format!("portraits/{whose}.{kind}");
            portraits.insert(name.clone(), picture.to_vec());
            file = Some(name);
        }
        voices.push(convert::voice(row, file));
    }
    Ok((voices, portraits))
}

fn go_on(cancelled: &AtomicBool) -> Result<(), String> {
    if cancelled.load(Ordering::Relaxed) { Err("Cancelled.".to_string()) } else { Ok(()) }
}

/// Handles what the server sends only while it waits for something, so nothing changes in between.
struct Connection<'a> {
    cancelled: &'a AtomicBool,
    imp: DbConnection,
    problems: Receiver<String>,
    closed: Cell<bool>,
}

impl<'a> Connection<'a> {
    fn open(server: &Server, token: &str, cancelled: &'a AtomicBool) -> Result<Self, String> {
        let (tell, problems) = mpsc::channel();
        let (connected, ready) = mpsc::channel();
        let lost = tell.clone();
        let imp = DbConnection::builder()
            .with_uri(server.uri.as_str())
            .with_database_name(server.database.as_str())
            .with_token(Some(token))
            .on_connect(move |_, _, _| _ = connected.send(()))
            .on_connect_error(move |_, error, _| _ = tell.send(format!("Can't connect to Discologue: {error}")))
            .on_disconnect(move |_, error, _| {
                let why = error.map(|error| format!(": {error}")).unwrap_or_default();
                _ = lost.send(format!("The connection to Discologue was lost{why}"));
            })
            .build()
            .map_err(|error| format!("Can't connect to Discologue: {error}"))?;
        let connection = Connection { cancelled, imp, problems, closed: Cell::new(false) };
        connection.wait_for(&ready)?;
        Ok(connection)
    }

    fn db(&self) -> &RemoteTables {
        self.imp.db()
    }

    /// Asks for rows, waits for them, and keeps them up to date from then on.
    fn load(&self, queries: &[String]) -> Result<(), String> {
        let (done, applied) = mpsc::channel();
        let failed = done.clone();
        self.imp
            .subscription_builder()
            .on_applied(move |_| _ = done.send(Ok(())))
            .on_error(move |_, error| _ = failed.send(Err(error.to_string())))
            .subscribe(queries.to_vec());
        self.wait_for(&applied)?.map_err(|error| {
            format!("Discologue didn't understand the plugin. There may be a newer version of it. ({error})")
        })
    }

    fn wait_for<T>(&self, answer: &Receiver<T>) -> Result<T, String> {
        let started = Instant::now();
        loop {
            let advanced = self.imp.frame_tick();
            if let Ok(answer) = answer.try_recv() {
                return Ok(answer);
            }
            if let Ok(problem) = self.problems.try_recv() {
                return Err(problem);
            }
            advanced.map_err(|error| format!("The connection to Discologue was lost: {error}"))?;
            go_on(self.cancelled)?;
            if started.elapsed() > PATIENCE {
                return Err("Discologue doesn't answer. Try again later.".to_string());
            }
            thread::sleep(Duration::from_millis(5));
        }
    }

    fn close(&self) {
        if !self.closed.replace(true) {
            let _ = self.imp.disconnect();
        }
    }
}

impl Drop for Connection<'_> {
    fn drop(&mut self) {
        self.close();
    }
}
