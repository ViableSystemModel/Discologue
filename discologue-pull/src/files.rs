use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use discologue_rules::{Conversation, SharedDefinitions, read_unchanging, to_json};
use serde::{Deserialize, Serialize};
use spacetimedb_sdk::Timestamp;

use crate::{GameChoice, Pulled, PulledConversation, Source, TeamReleaseUsed};

const SHARED: &str = "game.json";
const EXTENSION: &str = "disco";

/// What became of the Conversations. Files are named from the folder that everything goes in.
#[derive(Debug, Default, PartialEq)]
pub struct Report {
    pub added: Vec<String>,
    /// Including those that only got another identifier.
    pub changed: Vec<String>,
    pub unchanged: usize,
    /// Files that weren't part of the Pull, as they are in the project.
    pub left_out: Vec<String>,
    /// Files that may be newer than the Team Release that has their Conversation, and stay for that.
    pub newer: Vec<String>,
    /// Files that can't be read, or have the same Conversation as another. They stay too.
    pub unclear: Vec<String>,
}

/// The Game's own file. Games only use what its Conversations share.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SharedFile<'a> {
    /// None for Latest.
    #[serde(skip_serializing_if = "Option::is_none")]
    release: Option<ReleaseInFile>,
    #[serde(skip_serializing_if = "<[_]>::is_empty")]
    team_releases: &'a [TeamReleaseUsed],
    #[serde(flatten)]
    shared: &'a SharedDefinitions,
}

#[derive(Serialize, Deserialize)]
struct ReleaseInFile {
    id: String,
    number: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ConversationFile<'a> {
    /// The last time that anything in the Conversation was. Never when it was Pulled, as every Pull
    /// would change every file then.
    changed_at: String,
    #[serde(flatten)]
    content: &'a Conversation,
}

/// What it has to know of the files that are there. They may be from before the plugin was updated.
#[derive(Deserialize)]
struct SharedBefore {
    id: String,
    name: String,
    voices: Vec<VoiceBefore>,
    release: Option<ReleaseInFile>,
}

#[derive(Deserialize)]
struct VoiceBefore {
    portrait: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ConversationBefore {
    id: String,
    changed_at: Option<String>,
}

/// The Game that a project's folder already has, and what it has of it.
pub fn linked(folder: &Path) -> Result<Option<(GameChoice, Source)>, String> {
    let shared = read_shared(folder)?;
    Ok(shared.map(|shared| {
        let source = shared.release.map_or(Source::Latest, |ReleaseInFile { id, number }| Source::GameRelease { id, number });
        (GameChoice { id: shared.id, name: shared.name }, source)
    }))
}

/// Writes what differs, and nothing else, so that git and Godot see only that.
pub fn write(folder: &Path, pulled: &Pulled) -> Result<Report, String> {
    let before = read_shared(folder)?;
    let existing = existing(folder)?;
    let mut report = Report::default();

    // Each Conversation keeps its file, and stays in the folder someone moved it to.
    let mut files: HashMap<&str, &Existing> = HashMap::new();
    let mut taken: HashSet<PathBuf> = HashSet::new();
    for file in &existing {
        let conversation = file.id.as_deref().map(|id| (id, pulled.conversations.iter().find(|each| each.content.id == id)));
        let left = match conversation {
            None => &mut report.unclear,
            Some((_, None)) => &mut report.left_out,
            Some((id, Some(_))) if files.contains_key(id) => &mut report.unclear,
            Some((id, Some(conversation))) => {
                files.insert(id, file);
                if !stays(file, conversation) {
                    continue;
                }
                &mut report.newer
            }
        };
        left.push(file.path.strip_prefix(folder).unwrap_or(&file.path).display().to_string());
        taken.insert(lowercase(&file.path));
    }

    let mut moved = vec![];
    let mut texts = vec![];
    for conversation in &pulled.conversations {
        let PulledConversation { content, changed_at, .. } = conversation;
        let file = files.get(content.id.as_str()).copied();
        if file.is_some_and(|file| stays(file, conversation)) {
            continue;
        }
        let name = safe(&content.identifier)?;
        let within = file.and_then(|file| file.path.parent()).map_or_else(|| folder.join("conversations"), Path::to_path_buf);
        let mut path = within.join(format!("{name}.{EXTENSION}"));
        if taken.contains(&lowercase(&path)) {
            // Someone else's Conversation used to have this identifier.
            path = within.join(format!("{name}_{}.{EXTENSION}", safe(&content.id)?));
        }
        match file {
            None => report.added.push(content.identifier.clone()),
            Some(file) if file.path != path => {
                report.changed.push(content.identifier.clone());
                // Scenes find the file by this, whatever it's called.
                moved.push((&file.path, uid_of(&path), read(&uid_of(&file.path))?));
            }
            Some(file) if has_same(file, content) => {
                report.unchanged += 1;
                // Something may have changed that isn't in the file, such as where a Passage is on the
                // canvas. That's no reason to touch it.
                if file.changed_at.is_some() {
                    continue;
                }
            }
            Some(_) => report.changed.push(content.identifier.clone()),
        }
        let changed_at = changed_at.to_rfc3339().map_err(|error| format!("Can't write the file of \"{}\": {error}", content.title))?;
        texts.push((path, to_json(&ConversationFile { changed_at, content })));
    }
    // All of them first, as one may take the name that another had.
    for (path, ..) in &moved {
        remove(path)?;
        remove(&uid_of(path))?;
    }
    for (_, uid, text) in moved {
        if let Some(text) = text {
            put(&uid, text.as_bytes())?;
        }
    }
    for (path, text) in texts {
        put(&path, text.as_bytes())?;
    }

    for (name, picture) in &pulled.portraits {
        put(&folder.join(safe_portrait(name)?), picture)?;
    }
    for name in before.iter().flat_map(|before| &before.voices).filter_map(|voice| voice.portrait.as_deref()) {
        if !pulled.portraits.contains_key(name) && let Ok(name) = safe_portrait(name) {
            remove(&folder.join(name))?;
            remove(&folder.join(format!("{name}.import")))?;
        }
    }
    // Last, so that a Pull that fails halfway doesn't look finished.
    let release = match &pulled.source {
        Source::Latest => None,
        Source::GameRelease { id, number } => Some(ReleaseInFile { id: id.clone(), number: *number }),
    };
    let shared = SharedFile { release, team_releases: &pulled.team_releases, shared: &pulled.shared };
    put(&folder.join(SHARED), to_json(&shared).as_bytes())?;
    Ok(report)
}

/// Whether a file is to stay as it is, because someone with Access may have Pulled what's newer than a
/// Team Release. A file from before they said when they changed might be.
fn stays(file: &Existing, pulled: &PulledConversation) -> bool {
    let may_be_newer = file.changed_at.is_none_or(|changed_at| changed_at > pulled.changed_at);
    pulled.may_be_outdated && may_be_newer && !has_same(file, &pulled.content)
}

/// Whatever it says of when that changed.
fn has_same(file: &Existing, content: &Conversation) -> bool {
    let known = |json: &str| {
        let mut content: serde_json::Value = serde_json::from_str(json).ok()?;
        content.as_object_mut()?.remove("changedAt");
        Some(content)
    };
    known(&file.text) == known(&to_json(content))
}

struct Existing {
    path: PathBuf,
    /// None when it can't be read as a Conversation.
    id: Option<String>,
    /// None when it doesn't say so, or not in a way that can be read.
    changed_at: Option<Timestamp>,
    text: String,
}

fn existing(folder: &Path) -> Result<Vec<Existing>, String> {
    let (mut found, mut folders) = (vec![], vec![folder.to_path_buf()]);
    while let Some(folder) = folders.pop() {
        let entries = match fs::read_dir(&folder) {
            Err(error) if error.kind() == ErrorKind::NotFound => continue,
            entries => entries.map_err(|error| unusable(&folder, error))?,
        };
        for entry in entries {
            let path = entry.map_err(|error| unusable(&folder, error))?.path();
            if path.is_dir() {
                folders.push(path);
            } else if path.extension().is_some_and(|extension| extension == EXTENSION) {
                let text = fs::read(&path).map_err(|error| unusable(&path, error))?;
                let text = String::from_utf8_lossy(&text).into_owned();
                let (id, changed_at) = match read_unchanging(&text) {
                    Ok(ConversationBefore { id, changed_at }) => (Some(id), changed_at),
                    Err(_) => (None, None),
                };
                let changed_at = changed_at.and_then(|at| Timestamp::parse_from_rfc3339(&at).ok());
                found.push(Existing { path, id, changed_at, text });
            }
        }
    }
    found.sort_by(|one, other| one.path.cmp(&other.path));
    Ok(found)
}

fn read_shared(folder: &Path) -> Result<Option<SharedBefore>, String> {
    let path = folder.join(SHARED);
    let Some(text) = read(&path)? else { return Ok(None) };
    read_unchanging(&text).map(Some).map_err(|error| format!("{}: {error}", path.display()))
}

fn read(path: &Path) -> Result<Option<String>, String> {
    match fs::read_to_string(path) {
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        text => text.map(Some).map_err(|error| unusable(path, error)),
    }
}

fn put(path: &Path, content: &[u8]) -> Result<(), String> {
    if fs::read(path).is_ok_and(|before| before == content) {
        return Ok(());
    }
    let folder = path.parent().expect("it's in a folder");
    fs::create_dir_all(folder).and_then(|()| fs::write(path, content)).map_err(|error| unusable(path, error))
}

fn remove(path: &Path) -> Result<(), String> {
    match fs::remove_file(path) {
        Err(error) if error.kind() != ErrorKind::NotFound => Err(unusable(path, error)),
        _ => Ok(()),
    }
}

fn uid_of(path: &Path) -> PathBuf {
    let mut uid = path.as_os_str().to_owned();
    uid.push(".uid");
    uid.into()
}

/// Some systems don't tell upper from lower case in file names.
fn lowercase(path: &Path) -> PathBuf {
    path.to_string_lossy().to_lowercase().into()
}

/// The server only allows these too. A file name with anything else could lead out of the folder.
fn safe(name: &str) -> Result<&str, String> {
    let fits = !name.is_empty() && name.chars().all(|each| each.is_ascii_alphanumeric() || each == '_');
    fits.then_some(name).ok_or_else(|| format!("\"{name}\" can't be the name of a file."))
}

fn safe_portrait(name: &str) -> Result<&str, String> {
    let parts = name.strip_prefix("portraits/").and_then(|file| file.split_once('.'));
    let (whose, kind) = parts.ok_or_else(|| format!("\"{name}\" can't be the name of a file."))?;
    safe(whose).and(safe(kind)).map(|_| name)
}

fn unusable(path: &Path, error: std::io::Error) -> String {
    format!("Can't use {}: {error}", path.display())
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use discologue_rules::{Conversation, SharedDefinitions, Voice};

    use super::*;

    fn conversation(id: &str, identifier: &str, title: &str) -> Conversation {
        Conversation {
            id: id.to_string(),
            title: title.to_string(),
            identifier: identifier.to_string(),
            start_node_id: "1".to_string(),
            openings: vec![],
            state_variables: vec![],
            voices: vec![],
            passages: vec![],
        }
    }

    fn pulled(conversations: &[Conversation], portraits: &[&str]) -> Pulled {
        let voice = |name: &&str| Voice {
            id: "7".to_string(),
            name: "Mara".to_string(),
            identifier: "mara".to_string(),
            title: String::new(),
            color: "#5cb0d6".to_string(),
            portrait: Some(name.to_string()),
            deleted: false,
        };
        Pulled {
            source: Source::Latest,
            team_releases: vec![],
            shared: SharedDefinitions {
                id: "3".to_string(),
                name: "Harbor Lights".to_string(),
                state_variables: vec![],
                voices: portraits.iter().map(voice).collect(),
            },
            conversations: conversations.iter().map(|content| at(1, content)).collect(),
            portraits: portraits.iter().map(|name| (name.to_string(), b"picture".to_vec())).collect::<BTreeMap<_, _>>(),
            releases: vec![],
        }
    }

    /// As it is now, and last changed at that minute.
    fn at(minute: i64, content: &Conversation) -> PulledConversation {
        let changed_at = Timestamp::from_micros_since_unix_epoch(minute * 60_000_000);
        PulledConversation { content: content.clone(), changed_at, may_be_outdated: false }
    }

    /// From a Team Release, in Latest.
    fn released(minute: i64, content: &Conversation) -> PulledConversation {
        PulledConversation { may_be_outdated: true, ..at(minute, content) }
    }

    fn name_of(folder: &Path) -> Option<String> {
        linked(folder).unwrap().map(|(game, _)| game.name)
    }

    fn names(names: &[&str]) -> Vec<String> {
        names.iter().map(|name| name.to_string()).collect()
    }

    /// Every file in the folder, and what's in it.
    fn all(folder: &Path) -> BTreeMap<String, String> {
        let (mut found, mut folders) = (BTreeMap::new(), vec![folder.to_path_buf()]);
        while let Some(next) = folders.pop() {
            for entry in fs::read_dir(next).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    folders.push(path);
                } else {
                    let name = path.strip_prefix(folder).unwrap().to_string_lossy().replace('\\', "/");
                    found.insert(name, fs::read_to_string(&path).unwrap());
                }
            }
        }
        found
    }

    #[test]
    fn writes_only_what_differs() {
        let temporary = tempfile::tempdir().unwrap();
        let folder = temporary.path().join("discologue");
        assert_eq!(linked(&folder), Ok(None));
        let [gate, pier] = [conversation("1", "gate", "Gate"), conversation("2", "pier", "Pier")];
        let report = write(&folder, &pulled(&[gate.clone(), pier.clone()], &["portraits/mara.png"])).unwrap();
        assert_eq!(report, Report { added: names(&["gate", "pier"]), ..Report::default() });
        assert_eq!(name_of(&folder).unwrap(), "Harbor Lights");
        let files = all(&folder);
        assert_eq!(files.keys().collect::<Vec<_>>(), ["conversations/gate.disco", "conversations/pier.disco", "game.json", "portraits/mara.png"]);

        fs::write(folder.join("portraits/mara.png.import"), "settings").unwrap();
        let time = |name: &str| fs::metadata(folder.join(name)).unwrap().modified().unwrap();
        let before = [time("conversations/gate.disco"), time("game.json"), time("portraits/mara.png")];
        let pier = conversation("2", "pier", "The pier");
        let report = write(&folder, &pulled(&[gate, pier], &["portraits/mara.png"])).unwrap();
        assert_eq!(report, Report { changed: names(&["pier"]), unchanged: 1, ..Report::default() });
        assert_eq!([time("conversations/gate.disco"), time("game.json"), time("portraits/mara.png")], before);

        write(&folder, &pulled(&[], &[])).unwrap();
        assert!(!folder.join("portraits/mara.png").exists() && !folder.join("portraits/mara.png.import").exists());
    }

    #[test]
    fn follows_a_conversation_that_got_another_identifier() {
        let temporary = tempfile::tempdir().unwrap();
        let folder = temporary.path();
        write(folder, &pulled(&[conversation("1", "gate", "Gate"), conversation("2", "pier", "Pier")], &[])).unwrap();
        // Someone put one in a folder of their own, and Godot knows both.
        fs::create_dir(folder.join("act_two")).unwrap();
        fs::rename(folder.join("conversations/pier.disco"), folder.join("act_two/pier.disco")).unwrap();
        fs::write(folder.join("conversations/gate.disco.uid"), "uid://gate").unwrap();
        fs::write(folder.join("act_two/pier.disco.uid"), "uid://pier").unwrap();

        // They swap, which makes each take the name that the other had.
        let report = write(folder, &pulled(&[conversation("1", "pier", "Gate"), conversation("2", "gate", "Pier")], &[])).unwrap();
        assert_eq!(report, Report { changed: names(&["pier", "gate"]), ..Report::default() });
        let files = all(folder);
        assert_eq!(files["conversations/pier.disco.uid"], "uid://gate");
        assert_eq!(files["act_two/gate.disco.uid"], "uid://pier");
        assert!(files["act_two/gate.disco"].contains("\"title\": \"Pier\""));
        assert_eq!(files.len(), 5, "{files:?}");
    }

    #[test]
    fn replaces_files_from_before_the_plugin_was_updated() {
        let temporary = tempfile::tempdir().unwrap();
        let folder = temporary.path();
        let all_of_it = pulled(&[conversation("1", "gate", "Gate")], &["portraits/mara.png"]);
        write(folder, &all_of_it).unwrap();
        let new = all(folder);
        let set_version = |version: &str| {
            for name in ["game.json", "conversations/gate.disco"] {
                fs::write(folder.join(name), new[name].replace("\"schemaVersion\": 7", &format!("\"schemaVersion\": {version}"))).unwrap();
            }
        };
        set_version("5");
        assert_eq!(linked(folder).unwrap().unwrap().0.id, "3");
        let report = write(folder, &all_of_it).unwrap();
        assert_eq!(report, Report { changed: names(&["gate"]), ..Report::default() });
        assert_eq!(all(folder), new);

        // Someone else on the project has a newer plugin. This one would undo what theirs wrote.
        set_version("8");
        assert!(write(folder, &all_of_it).unwrap_err().contains("newer version"));
    }

    #[test]
    fn leaves_conversations_alone_that_were_not_pulled() {
        let temporary = tempfile::tempdir().unwrap();
        let folder = temporary.path();
        write(folder, &pulled(&[conversation("1", "gate", "Gate"), conversation("2", "pier", "Pier")], &[])).unwrap();
        fs::write(folder.join("conversations/broken.disco"), "<<<<<<< HEAD").unwrap();
        let before = all(folder);

        let report = write(folder, &pulled(&[conversation("3", "Pier", "Another pier")], &[])).unwrap();
        let left_out = names(&["conversations/gate.disco", "conversations/pier.disco"]);
        let unclear = names(&["conversations/broken.disco"]);
        assert_eq!(report, Report { added: names(&["Pier"]), left_out, unclear, ..Report::default() });
        let after = all(folder);
        assert!(before.iter().filter(|(name, _)| *name != "game.json").all(|(name, text)| *text == after[name]));
        assert!(after["conversations/Pier_3.disco"].contains("Another pier"));
    }

    #[test]
    fn leaves_what_may_be_newer_than_a_team_release() {
        let temporary = tempfile::tempdir().unwrap();
        let folder = temporary.path();
        let file = || all(folder)["conversations/gate.disco"].clone();
        let pull = |conversation| write(folder, &Pulled { conversations: vec![conversation], ..pulled(&[], &[]) }).unwrap();
        let [old, new] = [conversation("1", "gate", "Gate"), conversation("1", "gate", "The gate")];
        pull(at(3, &old));
        assert!(file().contains("\"changedAt\": \"1970-01-01T00:03:00+00:00\""), "{}", file());
        let newer = || Report { newer: names(&["conversations/gate.disco"]), ..Report::default() };
        assert_eq!(pull(released(2, &new)), newer());
        assert!(file().contains("\"Gate\""));
        assert_eq!(pull(released(4, &new)), Report { changed: names(&["gate"]), ..Report::default() });
        // Someone with Access gets it as it is, whatever the file says.
        assert_eq!(pull(at(1, &old)), Report { changed: names(&["gate"]), ..Report::default() });

        // From before files said when they changed, or damaged.
        for text in [file().replace("changedAt", "unknown"), file().replace("1970", "x")] {
            fs::write(folder.join("conversations/gate.disco"), text).unwrap();
            assert_eq!(pull(released(9, &new)), newer());
        }
        // Another one can't take its name meanwhile.
        let other = conversation("2", "gate", "Another gate");
        let both = Pulled { conversations: vec![released(9, &conversation("1", "pier", "")), at(9, &other)], ..pulled(&[], &[]) };
        assert_eq!(write(folder, &both).unwrap(), Report { added: names(&["gate"]), ..newer() });
        assert!(all(folder)["conversations/gate_2.disco"].contains("Another gate"));
        assert_eq!(pull(at(1, &new)).changed, names(&["gate"]));
    }

    #[test]
    fn touches_no_file_when_only_the_time_differs() {
        let temporary = tempfile::tempdir().unwrap();
        let folder = temporary.path();
        let gate = conversation("1", "gate", "Gate");
        let pull = |conversation| write(folder, &Pulled { conversations: vec![conversation], ..pulled(&[], &[]) }).unwrap();
        pull(at(3, &gate));
        let before = all(folder);
        let unchanged = Report { unchanged: 1, ..Report::default() };
        for again in [at(3, &gate), at(5, &gate), released(1, &gate), released(5, &gate)] {
            assert_eq!(pull(again), unchanged);
            assert_eq!(all(folder), before);
        }
        // It's added to files that never had one.
        let file = folder.join("conversations/gate.disco");
        fs::write(&file, to_json(&gate)).unwrap();
        assert_eq!(pull(at(3, &gate)), unchanged);
        assert_eq!(all(folder), before);
    }

    #[test]
    fn says_in_the_games_file_what_was_pulled() {
        let temporary = tempfile::tempdir().unwrap();
        let folder = temporary.path();
        let source = || linked(folder).unwrap().unwrap().1;
        let game = || all(folder)["game.json"].clone();
        write(folder, &pulled(&[], &[])).unwrap();
        assert_eq!(source(), Source::Latest);
        assert!(!game().contains("elease"));

        let quests = TeamReleaseUsed { id: "7".to_string(), team: "Quests".to_string(), number: 2 };
        write(folder, &Pulled { team_releases: vec![quests], ..pulled(&[], &[]) }).unwrap();
        assert_eq!(source(), Source::Latest);
        assert!(game().contains("\"teamReleases\": [\n    {\n      \"id\": \"7\",\n      \"team\": \"Quests\",\n      \"number\": 2"), "{}", game());

        let release = Source::GameRelease { id: "5".to_string(), number: 3 };
        write(folder, &Pulled { source: release.clone(), ..pulled(&[], &[]) }).unwrap();
        assert_eq!(source(), release);
        assert!(SharedDefinitions::from_json(&game()).is_ok());
    }

    #[test]
    fn never_writes_outside_of_the_folder() {
        let temporary = tempfile::tempdir().unwrap();
        let folder = temporary.path().join("discologue");
        assert!(write(&folder, &pulled(&[conversation("1", "../gate", "")], &[])).is_err());
        assert!(write(&folder, &pulled(&[], &["portraits/../../mara.png"])).is_err());
        assert_eq!(fs::read_dir(temporary.path()).unwrap().count(), 0);
    }
}
