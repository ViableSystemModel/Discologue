use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use discologue_rules::read_unchanging;
use serde::Deserialize;

use crate::{GameChoice, Pulled};

const SHARED: &str = "game.json";
const EXTENSION: &str = "disco";

/// What became of the Conversations.
#[derive(Debug, Default, PartialEq)]
pub struct Report {
    pub added: Vec<String>,
    /// Including those that only got another identifier.
    pub changed: Vec<String>,
    pub unchanged: usize,
    /// Files that weren't part of the Pull, as they are in the project.
    pub left_alone: Vec<String>,
}

/// What it has to know of the files that are there. They may be from before the plugin was updated.
#[derive(Deserialize)]
struct SharedBefore {
    id: String,
    name: String,
    voices: Vec<VoiceBefore>,
}

#[derive(Deserialize)]
struct VoiceBefore {
    portrait: Option<String>,
}

#[derive(Deserialize)]
struct ConversationBefore {
    id: String,
}

/// The Game that a project's folder already has.
pub fn linked_game(folder: &Path) -> Result<Option<GameChoice>, String> {
    let shared = read_shared(folder)?;
    Ok(shared.map(|shared| GameChoice { id: shared.id, name: shared.name }))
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
        let known = file.id.as_deref().filter(|id| pulled.conversations.iter().any(|each| each.id == *id));
        match known {
            Some(id) if !files.contains_key(id) => _ = files.insert(id, file),
            _ => {
                taken.insert(lowercase(&file.path));
                report.left_alone.push(file.path.strip_prefix(folder).unwrap_or(&file.path).display().to_string());
            }
        }
    }

    let mut moved = vec![];
    let mut texts = vec![];
    for conversation in &pulled.conversations {
        let file = files.get(conversation.id.as_str()).copied();
        let name = safe(&conversation.identifier)?;
        let within = file.and_then(|file| file.path.parent()).map_or_else(|| folder.join("conversations"), Path::to_path_buf);
        let mut path = within.join(format!("{name}.{EXTENSION}"));
        if taken.contains(&lowercase(&path)) {
            // Someone else's Conversation used to have this identifier.
            path = within.join(format!("{name}_{}.{EXTENSION}", safe(&conversation.id)?));
        }
        let text = conversation.to_json();
        match file {
            None => report.added.push(conversation.identifier.clone()),
            Some(file) if file.path != path => {
                report.changed.push(conversation.identifier.clone());
                // Scenes find the file by this, whatever it's called.
                moved.push((&file.path, uid_of(&path), read(&uid_of(&file.path))?));
            }
            Some(file) if file.text == text => {
                report.unchanged += 1;
                continue;
            }
            Some(_) => report.changed.push(conversation.identifier.clone()),
        }
        texts.push((path, text));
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
    put(&folder.join(SHARED), pulled.shared.to_json().as_bytes())?;
    report.left_alone.sort();
    Ok(report)
}

struct Existing {
    path: PathBuf,
    /// None when it can't be read as a Conversation.
    id: Option<String>,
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
                found.push(Existing { id: read_unchanging(&text).ok().map(|each: ConversationBefore| each.id), path, text });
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
            shared: SharedDefinitions {
                id: "3".to_string(),
                name: "Harbor Lights".to_string(),
                state_variables: vec![],
                voices: portraits.iter().map(voice).collect(),
            },
            conversations: conversations.to_vec(),
            portraits: portraits.iter().map(|name| (name.to_string(), b"picture".to_vec())).collect::<BTreeMap<_, _>>(),
        }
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
        assert_eq!(linked_game(&folder), Ok(None));
        let [gate, pier] = [conversation("1", "gate", "Gate"), conversation("2", "pier", "Pier")];
        let report = write(&folder, &pulled(&[gate.clone(), pier.clone()], &["portraits/mara.png"])).unwrap();
        assert_eq!(report, Report { added: names(&["gate", "pier"]), ..Report::default() });
        assert_eq!(linked_game(&folder).unwrap().unwrap().name, "Harbor Lights");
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
                fs::write(folder.join(name), new[name].replace("\"schemaVersion\": 5", &format!("\"schemaVersion\": {version}"))).unwrap();
            }
        };
        set_version("4");
        assert_eq!(linked_game(folder).unwrap().unwrap().id, "3");
        let report = write(folder, &all_of_it).unwrap();
        assert_eq!(report, Report { changed: names(&["gate"]), ..Report::default() });
        assert_eq!(all(folder), new);

        // Someone else on the project has a newer plugin. This one would undo what theirs wrote.
        set_version("6");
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
        let left = ["conversations/broken.disco", "conversations/gate.disco", "conversations/pier.disco"];
        assert_eq!(report, Report { added: names(&["Pier"]), left_alone: names(&left), ..Report::default() });
        let after = all(folder);
        assert!(left.iter().all(|name| before[*name] == after[*name]));
        assert!(after["conversations/Pier_3.disco"].contains("Another pier"));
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
