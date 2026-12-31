use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, TryRecvError};
use std::thread::{self, JoinHandle};

use discologue_pull::{
    BrowserSignIn, GameChoice, Login, Pulled, ReleaseChoice, Report, Server, Source, linked, list_games, list_releases, pull, write,
};
use godot::classes::text_server::{AutowrapMode, OverrunBehavior};
use godot::classes::{Button, EditorInterface, IVBoxContainer, Label, OptionButton, Os, ProjectSettings, VBoxContainer};
use godot::global::Error;
use godot::prelude::*;

use crate::conversation::FOLDER;

/// The panel in the Godot editor for signing in and Pulling. The work happens on another thread, so
/// the editor doesn't freeze.
#[derive(GodotClass)]
#[class(tool, init, internal, base=VBoxContainer)]
pub struct DiscoPanel {
    #[init(val = Server::from_environment())]
    server: Server,
    /// To choose from, for a project that doesn't have a Game yet. None until we asked.
    choices: Option<Vec<GameChoice>>,
    /// The Game Releases of the project's Game. None until we know.
    releases: Option<Releases>,
    /// The Game whose Game Releases we last asked for by ourselves, so that it's once each.
    asked_about: Option<String>,
    /// What the list has.
    offered: Vec<(Source, String)>,
    /// What someone chose from it since the last Pull.
    picked: Option<Source>,
    /// Files that aren't in the Game Release that was just Pulled.
    left_out: Vec<String>,
    /// How the last thing went.
    news: String,
    work: Option<Work>,

    #[init(node = "Status")]
    status: OnReady<Gd<Label>>,
    #[init(node = "Games")]
    games: OnReady<Gd<OptionButton>>,
    #[init(node = "Sources")]
    sources: OnReady<Gd<OptionButton>>,
    #[init(node = "Act")]
    act: OnReady<Gd<Button>>,
    #[init(node = "SignOut")]
    sign_out: OnReady<Gd<Button>>,
    #[init(node = "News")]
    news_label: OnReady<Gd<Label>>,
    #[init(node = "Remove")]
    remove: OnReady<Gd<Button>>,
    base: Base<VBoxContainer>,
}

struct Releases {
    game_id: String,
    /// Newest first.
    all: Vec<ReleaseChoice>,
}

struct Work {
    /// What to show while it goes on.
    doing: &'static str,
    cancelled: Arc<AtomicBool>,
    outcome: Receiver<Outcome>,
    thread: Option<JoinHandle<()>>,
}

impl Drop for Work {
    /// Godot may be about to unload the plugin, and the thread has to be done with it by then.
    fn drop(&mut self) {
        self.cancelled.store(true, Ordering::Relaxed);
        let _ = self.thread.take().map(JoinHandle::join);
    }
}

enum Outcome {
    SignedIn,
    SignedOut,
    Games(Vec<GameChoice>),
    Releases(Releases),
    Pulled(Box<Pulled>, Report),
    Failed(String),
}

#[godot_api]
impl IVBoxContainer for DiscoPanel {
    fn enter_tree(&mut self) {
        // A panel that's moved to another place comes here again.
        if self.base().get_child_count() > 0 {
            return;
        }
        let this = self.to_gd();
        for (name, pressed) in [
            ("Status", None),
            ("Games", None),
            ("Sources", None),
            ("Act", Some("act")),
            ("SignOut", Some("sign_out")),
            ("News", None),
            ("Remove", Some("remove_left_out")),
        ] {
            let mut control: Gd<godot::classes::Control> = match (name, pressed) {
                ("Games" | "Sources", _) => {
                    let mut list = OptionButton::new_alloc();
                    // A long name doesn't make the whole dock wider.
                    list.set_fit_to_longest_item(false);
                    list.set_text_overrun_behavior(OverrunBehavior::TRIM_ELLIPSIS);
                    if name == "Sources" {
                        list.connect("item_selected", &this.callable("pick"));
                    }
                    list.upcast()
                }
                (_, Some(method)) => {
                    let mut button = Button::new_alloc();
                    button.connect("pressed", &this.callable(method));
                    button.upcast()
                }
                _ => {
                    let mut label = Label::new_alloc();
                    label.set_autowrap_mode(AutowrapMode::WORD_SMART);
                    label.upcast()
                }
            };
            control.set_name(name);
            self.base_mut().add_child(&control);
        }
    }

    fn ready(&mut self) {
        self.sign_out.set_text("Sign out");
        self.remove.set_text("Remove these files");
        let shown = self.base().callable("shown_or_hidden");
        self.base_mut().connect("visibility_changed", &shown);
        self.show_state();
    }

    fn process(&mut self, _delta: f64) {
        let Some(work) = &self.work else { return };
        let outcome = match work.outcome.try_recv() {
            Ok(outcome) => outcome,
            Err(TryRecvError::Empty) => return,
            Err(TryRecvError::Disconnected) => Outcome::Failed("Something went wrong. Godot's output says more.".to_string()),
        };
        self.work = None;
        self.receive(outcome);
        self.show_state();
    }
}

#[godot_api]
impl DiscoPanel {
    /// What the first button does depends on what there is to do.
    #[func]
    fn act(&mut self) {
        if let Some(work) = &self.work {
            work.cancelled.store(true, Ordering::Relaxed);
            return;
        }
        self.clear_news();
        if !self.login().is_signed_in() {
            self.sign_in();
        } else {
            match (linked(&folder()), &self.choices) {
                // Looks at the file again, that's all.
                (Err(_), _) => {}
                (Ok(Some((game, source))), _) => self.pull(game, self.picked.clone().unwrap_or(source)),
                (Ok(None), Some(choices)) => {
                    let chosen = usize::try_from(self.games.get_selected()).ok().and_then(|index| choices.get(index));
                    match chosen.cloned() {
                        Some(game) => self.pull(game, Source::Latest),
                        None => self.ask_for_games(),
                    }
                }
                (Ok(None), None) => self.ask_for_games(),
            }
        }
        self.show_state();
    }

    #[func]
    fn sign_out(&mut self) {
        let login = self.login();
        (self.choices, self.releases, self.asked_about, self.picked) = (None, None, None, None);
        self.clear_news();
        self.start("Signing out…", move |_| login.sign_out().map(|()| Outcome::SignedOut));
        self.show_state();
    }

    #[func]
    fn pick(&mut self, index: i64) {
        self.picked = usize::try_from(index).ok().and_then(|index| self.offered.get(index)).map(|(source, _)| source.clone());
    }

    /// To the system's trash, so it can be undone.
    #[func]
    fn remove_left_out(&mut self) {
        let mut failed = vec![];
        for name in std::mem::take(&mut self.left_out) {
            for path in [format!("{FOLDER}{name}"), format!("{FOLDER}{name}.uid")] {
                let path = ProjectSettings::singleton().globalize_path(&path);
                if PathBuf::from(path.to_string()).exists() && Os::singleton().move_to_trash(&path) != Error::OK {
                    failed.push(name.clone());
                }
            }
        }
        self.news = if failed.is_empty() {
            "Moved those files to the trash.".to_string()
        } else {
            format!("These files couldn't be moved to the trash: {}. Delete them yourself.", failed.join(", "))
        };
        look_for_changes();
        self.show_state();
    }

    #[func]
    fn shown_or_hidden(&mut self) {
        if self.releases.is_none() {
            // It may not have worked the last time.
            self.asked_about = None;
        }
        self.show_state();
    }

    #[func]
    fn show_state(&mut self) {
        let (signed_in, linked) = (self.login().is_signed_in(), linked(&folder()));
        if let Ok(Some((game, _))) = &linked && signed_in {
            self.look_up_releases(game);
        }
        let choosing = signed_in && self.choices.is_some() && matches!(linked, Ok(None));
        let (status, act) = match (&self.work, &linked) {
            (Some(work), _) => (work.doing.to_string(), "Cancel"),
            (None, Err(error)) => (error.clone(), "Try again"),
            (None, Ok(_)) if !signed_in => ("Sign in to Pull your Game's Conversations into this project.".to_string(), "Sign in"),
            (None, Ok(Some((game, source)))) => (self.describe_project(game, source), "Pull"),
            (None, Ok(None)) if choosing => ("Which Game is this project for?".to_string(), "Pull"),
            (None, Ok(None)) => ("This project has no Game yet.".to_string(), "Choose a Game"),
        };
        let idle = self.work.is_none();
        self.status.set_text(&status);
        self.act.set_text(act);
        self.games.set_visible(idle && choosing);
        if let Ok(Some((game, source))) = &linked {
            self.offer(game, source);
        }
        self.sources.set_visible(idle && signed_in && matches!(linked, Ok(Some(_))));
        self.sign_out.set_visible(idle && signed_in);
        self.news_label.set_text(&self.news);
        self.remove.set_visible(idle && !self.left_out.is_empty());
    }
}

impl DiscoPanel {
    fn sign_in(&mut self) {
        let attempt = match BrowserSignIn::begin(&self.server.accounts) {
            Ok(attempt) => attempt,
            Err(error) => return self.news = error,
        };
        let url = attempt.url();
        let login = self.login();
        self.start("Go on in your browser.", move |cancelled| attempt.finish(&login, cancelled).map(|()| Outcome::SignedIn));
        Os::singleton().shell_open(&url);
    }

    fn ask_for_games(&mut self) {
        let (server, login) = (self.server.clone(), self.login());
        self.start("Looking up your Games…", move |cancelled| {
            list_games(&server, &login.token()?, cancelled).map(Outcome::Games)
        });
    }

    fn pull(&mut self, game: GameChoice, source: Source) {
        let (server, login) = (self.server.clone(), self.login());
        self.start("Pulling…", move |cancelled| {
            let release = match &source {
                Source::Latest => None,
                Source::GameRelease { id, .. } => Some(id.as_str()),
            };
            let pulled = pull(&server, &login.token()?, &game.id, release, cancelled)?;
            let report = write(&folder(), &pulled)?;
            Ok(Outcome::Pulled(Box::new(pulled), report))
        });
    }

    /// Once someone looks at the panel. After that, every Pull brings them.
    fn look_up_releases(&mut self, game: &GameChoice) {
        let asked = self.asked_about.as_ref() == Some(&game.id) || self.releases_of(game).is_some();
        if asked || self.work.is_some() || !self.base().is_visible_in_tree() {
            return;
        }
        self.asked_about = Some(game.id.clone());
        let (server, login, game_id) = (self.server.clone(), self.login(), game.id.clone());
        self.start("Looking for Game Releases…", move |cancelled| {
            let all = list_releases(&server, &login.token()?, &game_id, cancelled)?;
            Ok(Outcome::Releases(Releases { game_id, all }))
        });
    }

    fn releases_of(&self, game: &GameChoice) -> Option<&[ReleaseChoice]> {
        self.releases.as_ref().filter(|releases| releases.game_id == game.id).map(|releases| &*releases.all)
    }

    /// Fills the list, with what the project has chosen unless someone picked another.
    fn offer(&mut self, game: &GameChoice, chosen: &Source) {
        let known = self.releases_of(game).unwrap_or_default().iter().map(|release| (source_of(release), label_of(release)));
        let mut offered: Vec<_> = std::iter::once((Source::Latest, "Latest".to_string())).chain(known).collect();
        if !offered.iter().any(|(source, _)| source == chosen) {
            offered.push((chosen.clone(), name_of(chosen)));
        }
        if self.offered != offered {
            self.sources.clear();
            for (index, (_, label)) in (0..).zip(&offered) {
                self.sources.add_item(label);
                self.sources.set_item_tooltip(index, label);
            }
            self.offered = offered;
        }
        let picked = self.picked.as_ref().and_then(|picked| self.offered.iter().position(|(source, _)| source == picked));
        if picked.is_none() {
            self.picked = None;
        }
        let selected = picked.or_else(|| self.offered.iter().position(|(source, _)| source == chosen));
        self.sources.select(selected.map_or(0, |index| index as i32));
    }

    fn describe_project(&self, game: &GameChoice, source: &Source) -> String {
        let mut status = format!("This project has {} of \"{}\".", name_of(source), game.name);
        let newest = self.releases_of(game).and_then(|releases| releases.first());
        if let (Source::GameRelease { number, .. }, Some(newest)) = (source, newest) && newest.number > *number {
            status += &format!("\nThere's a newer one: {}.", label_of(newest));
        }
        status
    }

    fn clear_news(&mut self) {
        self.news.clear();
        self.left_out.clear();
    }

    fn start(&mut self, doing: &'static str, work: impl FnOnce(&AtomicBool) -> Result<Outcome, String> + Send + 'static) {
        let cancelled = Arc::new(AtomicBool::new(false));
        let (tell, outcome) = mpsc::channel();
        let thread = thread::spawn({
            let cancelled = cancelled.clone();
            move || _ = tell.send(work(&cancelled).unwrap_or_else(Outcome::Failed))
        });
        self.work = Some(Work { doing, cancelled, outcome, thread: Some(thread) });
    }

    fn receive(&mut self, outcome: Outcome) {
        match outcome {
            Outcome::SignedIn => {
                self.asked_about = None;
                if let Ok(None) = linked(&folder()) {
                    self.ask_for_games();
                }
            }
            Outcome::SignedOut => {}
            Outcome::Games(games) if games.is_empty() => self.news = "You don't have a Game in Discologue yet.".to_string(),
            Outcome::Games(games) => {
                self.games.clear();
                for game in &games {
                    self.games.add_item(&game.name);
                }
                self.choices = Some(games);
            }
            Outcome::Releases(releases) => self.releases = Some(releases),
            Outcome::Pulled(pulled, report) => {
                self.news = describe(&pulled, &report);
                (self.choices, self.picked) = (None, None);
                // With Latest, someone else may have them because of their Access.
                self.left_out = if pulled.source == Source::Latest { vec![] } else { report.left_out };
                self.releases = Some(Releases { game_id: pulled.shared.id, all: pulled.releases });
                look_for_changes();
            }
            Outcome::Failed(error) => self.news = error,
        }
    }

    /// Outside of the project, as it's about who uses this computer.
    fn login(&self) -> Login {
        let paths = EditorInterface::singleton().get_editor_paths();
        let settings = paths.map(|paths| paths.get_config_dir().to_string()).unwrap_or_default();
        let accounts = &self.server.accounts;
        let whose = accounts.issuer.replace("https://", "").replace(|each: char| !each.is_ascii_alphanumeric(), "_");
        Login::new(accounts, PathBuf::from(settings).join(format!("discologue_sign_in_{whose}.json")))
    }
}

fn folder() -> PathBuf {
    ProjectSettings::singleton().globalize_path(FOLDER).to_string().into()
}

/// Finds new files, imports portraits, and then `DiscoState` is made from them.
fn look_for_changes() {
    if let Some(mut files) = EditorInterface::singleton().get_resource_filesystem() {
        files.scan();
    }
}

fn source_of(release: &ReleaseChoice) -> Source {
    Source::GameRelease { id: release.id.clone(), number: release.number }
}

fn name_of(source: &Source) -> String {
    match source {
        Source::Latest => "Latest".to_string(),
        Source::GameRelease { number, .. } => format!("Game Release {number}"),
    }
}

fn label_of(release: &ReleaseChoice) -> String {
    let name = release.name.as_ref().map(|name| format!(": {name}")).unwrap_or_default();
    format!("Game Release {}{name} ({}, {})", release.number, release.made_at.format("%Y-%m-%d %H:%M"), release.made_by)
}

fn describe(pulled: &Pulled, report: &Report) -> String {
    let source = name_of(&pulled.source);
    let mut lines = vec![format!("Pulled {source} of \"{}\".", pulled.shared.name)];
    for (label, names) in [("New", &report.added), ("Changed", &report.changed)] {
        if !names.is_empty() {
            lines.push(format!("{label}: {}.", names.join(", ")));
        }
    }
    if report.added.is_empty() && report.changed.is_empty() {
        lines.push("No Conversation has changed.".to_string());
    }
    let left_out = if pulled.source == Source::Latest {
        "These files are as they were, because you have no Access to their Conversations and no Team has released them, or they no longer exist".to_string()
    } else {
        format!("These files are for Conversations that aren't in {source}. Until you remove them, an exported game has them too")
    };
    let newer = "These files are as they were, because they may be newer than what their Teams have released".to_string();
    let unclear = "These files are as they were, because they can't be read or another has the same Conversation".to_string();
    for (why, names) in [(left_out, &report.left_out), (newer, &report.newer), (unclear, &report.unclear)] {
        if !names.is_empty() {
            lines.push(format!("{why}: {}.", names.join(", ")));
        }
    }
    lines.join("\n")
}
