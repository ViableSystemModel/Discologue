use std::cell::Cell;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver};
use std::thread;
use std::time::{Duration, Instant};

use discologue_rules::{Conversation, Scope, SharedDefinitions};
use spacetimedb_sdk::{DbContext, Table};
use yrs::updates::decoder::Decode;
use yrs::{Doc, GetString, IdSet, ReadTxn, StateVector, Transact, Update};

use crate::spacetime_bindings::*;
use crate::{Server, convert, http};

/// For any one step.
const PATIENCE: Duration = Duration::from_secs(60);

#[derive(Clone, Debug, PartialEq)]
pub struct GameChoice {
    pub id: String,
    pub name: String,
}

/// Everything there is to write.
#[derive(Debug)]
pub struct Pulled {
    pub shared: SharedDefinitions,
    /// Those the person has Access to.
    pub conversations: Vec<Conversation>,
    /// By file name, from the folder that everything goes in.
    pub portraits: BTreeMap<String, Vec<u8>>,
}

/// The Games someone owns or has a Team in.
pub fn list_games(server: &Server, token: &str, cancelled: &AtomicBool) -> Result<Vec<GameChoice>, String> {
    let connection = Connection::open(server, token, cancelled)?;
    connection.load(&["SELECT * FROM list_my_games".to_string()])?;
    let mut games = connection.rows(|db| db.list_my_games().iter().collect());
    games.sort_by_key(|game: &MyGame| (game.name.to_lowercase(), game.game_id));
    Ok(games.into_iter().map(|game| GameChoice { id: game.game_id.to_string(), name: game.name }).collect())
}

/// The whole Game as it is at one moment.
pub fn pull(server: &Server, token: &str, game_id: &str, cancelled: &AtomicBool) -> Result<Pulled, String> {
    let connection = Connection::open(server, token, cancelled)?;
    connection.load(&["SELECT * FROM list_my_games".to_string(), "SELECT * FROM list_my_conversations".to_string()])?;
    let game = connection.db().list_my_games().iter().find(|game| game.game_id.to_string() == game_id);
    let Some(game) = game else {
        return Err("This project's Game doesn't exist in Discologue, or you're not on any of its Teams.".to_string());
    };

    // What was loaded stays up to date, so once nothing is missing, all of it is from one moment.
    let mut asked = HashSet::new();
    let (conversations, passages) = loop {
        let conversations: Vec<MyConversation> =
            connection.rows(|db| db.list_my_conversations().iter().filter(|each| each.game_id == game.game_id).collect());
        let passages: Vec<Passage> =
            connection.rows(|db| db.conversation_passages().iter().filter(|each| each.deleted.is_none()).collect());
        let views = [
            "conversation_passages",
            "conversation_passage_options",
            "conversation_checks",
            "conversation_voices",
            "conversation_state_variables",
        ];
        let of_conversations = conversations
            .iter()
            .flat_map(|each| views.map(|view| format!("SELECT * FROM {view}({})", each.conversation_id)));
        let of_passages = passages.iter().map(|each| format!("SELECT * FROM passage_text({})", each.passage_id));
        let missing: Vec<String> = of_conversations.chain(of_passages).filter(|query| asked.insert(query.clone())).collect();
        if missing.is_empty() {
            break (conversations, passages);
        }
        connection.load(&missing)?;
    };
    if conversations.is_empty() {
        return Err(format!("There are no Conversations in \"{}\" that you have Access to.", game.name));
    }

    let mut texts = Texts::default();
    connection.db().passage_text().iter().for_each(|row| texts.receive(row));
    let mut options: HashMap<u64, Vec<PassageOption>> = HashMap::new();
    for option in connection.db().conversation_passage_options().iter().filter(|option| option.deleted.is_none()) {
        options.entry(option.passage_id).or_default().push(option);
    }
    // By the Passage, and by the Response Option when it isn't the Passage's own.
    let mut checks: HashMap<(u64, Option<u64>), Check> = connection
        .db()
        .conversation_checks()
        .iter()
        .filter(|check| check.deleted.is_none())
        .map(|check| ((check.passage_id, check.passage_option_id), check))
        .collect();
    // In an order that stays the same, so that only what writers changed shows up as changed.
    let mut passages_by_conversation: HashMap<u64, Vec<Passage>> = HashMap::new();
    for passage in passages {
        passages_by_conversation.entry(passage.conversation_id).or_default().push(passage);
    }
    let voices: BTreeMap<u64, ConversationVoice> =
        connection.db().conversation_voices().iter().map(|voice| (voice.voice_id, voice)).collect();
    let variables: BTreeMap<u64, StateVariable> = connection
        .db()
        .conversation_state_variables()
        .iter()
        .filter(|variable| variable.deleted.is_none())
        .filter(|variable| match variable.belongs_to {
            StateVariableOwner::Voice(voice) => voices.get(&voice).is_some_and(|voice| !voice.deleted),
            StateVariableOwner::Game | StateVariableOwner::Conversation(_) => true,
        })
        .map(|variable| (variable.state_variable_id, variable))
        .collect();
    connection.close();

    let mut pulled = vec![];
    for conversation in conversations {
        let id = conversation.conversation_id;
        let mut own = passages_by_conversation.remove(&id).unwrap_or_default();
        own.sort_by_key(|passage| (passage.created.at, passage.passage_id));
        let passages = own.into_iter().map(|passage| {
            let title = passage.title.clone();
            let damaged = |whose: &str| {
                format!("The text of {whose}\"{title}\" is damaged. Look it over and edit it in Discologue, then pull again.")
            };
            let mut own = options.remove(&passage.passage_id).unwrap_or_default();
            own.sort_by(|one, other| {
                one.place.total_cmp(&other.place).then(one.passage_option_id.cmp(&other.passage_option_id))
            });
            let own = own.into_iter().map(|option| {
                let text = texts.read(option.passage_id, Some(option.passage_option_id));
                let text = text.ok_or_else(|| damaged("a Response Option in "))?;
                let check = checks.remove(&(option.passage_id, Some(option.passage_option_id)));
                Ok(convert::option(option, text, check))
            });
            let own = own.collect::<Result<_, String>>()?;
            let text = texts.read(passage.passage_id, None).ok_or_else(|| damaged(""))?;
            let check = checks.remove(&(passage.passage_id, None));
            Ok(convert::passage(passage, text, own, check))
        });
        let passages = passages.collect::<Result<_, String>>();
        let passages = passages.map_err(|error| format!("Can't read the Conversation \"{}\". {error}", conversation.name))?;
        let own_variables = variables.values().filter(|each| each.belongs_to == StateVariableOwner::Conversation(id));
        pulled.push(Conversation {
            id: id.to_string(),
            title: conversation.name,
            identifier: conversation.identifier,
            start_node_id: conversation.entry_point.to_string(),
            state_variables: own_variables.cloned().map(convert::variable).collect(),
            voices: vec![],
            passages,
        });
    }
    pulled.sort_by_key(|conversation| conversation.identifier.to_lowercase());

    // Deleted Voices only while a Passage or a Check still has one, as the player sees it.
    let passages = pulled.iter().flat_map(|each| &each.passages).map(|passage| &passage.voice_id);
    let used: HashSet<&str> =
        passages.chain(pulled.iter().flat_map(Conversation::checks).map(|check| &check.voice_id)).flatten().map(String::as_str).collect();
    let voices = voices.into_values().filter(|voice| !voice.deleted || used.contains(voice.voice_id.to_string().as_str()));
    let (voices, portraits) = with_portraits(server, voices.collect(), cancelled)?;
    let shared = variables.into_values().map(convert::variable).filter(|variable| variable.scope != Scope::Conversation);
    let shared = SharedDefinitions { id: game_id.to_string(), name: game.name, state_variables: shared.collect(), voices };
    Ok(Pulled { shared, conversations: pulled, portraits })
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

/// The server has each text as the edits that made it.
#[derive(Default)]
struct Texts {
    /// By Passage, and Response Option unless it's the text of the Passage itself.
    updates: HashMap<(u64, Option<u64>), Vec<PassageText>>,
}

impl Texts {
    fn receive(&mut self, row: PassageText) {
        self.updates.entry((row.passage_id, row.passage_option_id)).or_default().push(row);
    }

    /// None if part of it can't be read and nobody has edited it since, which is when the editor says so too.
    fn read(&mut self, passage_id: u64, option_id: Option<u64>) -> Option<String> {
        let mut updates = self.updates.remove(&(passage_id, option_id)).unwrap_or_default();
        updates.sort_by_key(|row| row.update_id);
        let doc = Doc::new();
        let text = doc.get_or_insert_text("text");
        let mut edits = doc.transact_mut();
        let mut is_whole = true;
        for row in updates {
            is_whole = Update::decode_v1(&row.update).is_ok_and(|update| {
                let touched = [update.insertions(true), update.delete_set().clone()];
                edits.apply_update(update).is_ok() && touched.iter().all(|ids| is_here(ids, &edits.state_vector()))
            });
        }
        is_whole.then(|| text.get_string(&edits))
    }
}

/// Whether nothing that these build on is missing.
fn is_here(ids: &IdSet, state: &StateVector) -> bool {
    ids.iter().all(|(client, ranges)| ranges.iter().all(|range| range.end <= state.get(client)))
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

    fn rows<Row>(&self, read: impl FnOnce(&RemoteTables) -> Vec<Row>) -> Vec<Row> {
        read(self.db())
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

#[cfg(test)]
mod tests {
    use yrs::Text;

    use super::*;

    /// What each of these edits added to a text, by one writer.
    fn typed(client: u64, start: &Doc, parts: &[&str]) -> Vec<Vec<u8>> {
        let doc = Doc::with_client_id(client);
        let text = doc.get_or_insert_text("text");
        let known = start.transact().encode_state_as_update_v1(&StateVector::default());
        doc.transact_mut().apply_update(Update::decode_v1(&known).unwrap()).unwrap();
        let add = |part: &&str| {
            let mut edits = doc.transact_mut();
            let end = text.len(&edits);
            text.insert(&mut edits, end, part);
            edits.encode_update_v1()
        };
        parts.iter().map(add).collect()
    }

    fn read(updates: &[Vec<u8>]) -> Option<String> {
        let mut texts = Texts::default();
        // The server doesn't promise an order.
        for (at, update) in updates.iter().enumerate().rev() {
            let update_id = at as u64;
            texts.receive(PassageText { update_id, passage_id: 1, passage_option_id: None, update: update.clone() });
        }
        texts.read(1, None)
    }

    #[test]
    fn a_text_is_damaged_until_someone_edits_it() {
        let [one, two, three] = &typed(1, &Doc::new(), &["Fog", " and", " rain"])[..] else { panic!() };
        let all = |parts: &[&Vec<u8>]| parts.iter().map(|part| part.to_vec()).collect::<Vec<_>>();
        assert_eq!(read(&[]).as_deref(), Some(""));
        assert_eq!(read(&all(&[one, two, three])).as_deref(), Some("Fog and rain"));

        let garbage = vec![9, 9, 9];
        for damage in [&garbage, &vec![]] {
            assert_eq!(read(&all(&[one, damage])), None);
            assert_eq!(read(&all(&[one, damage, two])).as_deref(), Some("Fog and"));
        }
        // What the same writer went on with needs the part that's missing.
        assert_eq!(read(&all(&[one, &garbage, three])), None);
        assert_eq!(read(&all(&[one, three])), None);

        let left = Doc::new();
        left.transact_mut().apply_update(Update::decode_v1(one).unwrap()).unwrap();
        let [repair] = &typed(2, &left, &[" rolls in"])[..] else { panic!() };
        assert_eq!(read(&all(&[one, &garbage, three, repair])).as_deref(), Some("Fog rolls in"));
    }
}
