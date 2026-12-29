use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, TryRecvError};
use std::thread::{self, JoinHandle};

use discologue_pull::{BrowserSignIn, GameChoice, Login, Report, Server, linked_game, list_games, pull, write};
use godot::classes::text_server::AutowrapMode;
use godot::classes::{Button, EditorInterface, IVBoxContainer, Label, OptionButton, Os, ProjectSettings, VBoxContainer};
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
    /// How the last thing went.
    news: String,
    work: Option<Work>,

    #[init(node = "Status")]
    status: OnReady<Gd<Label>>,
    #[init(node = "Games")]
    games: OnReady<Gd<OptionButton>>,
    #[init(node = "Act")]
    act: OnReady<Gd<Button>>,
    #[init(node = "SignOut")]
    sign_out: OnReady<Gd<Button>>,
    #[init(node = "News")]
    news_label: OnReady<Gd<Label>>,
    base: Base<VBoxContainer>,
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
    Pulled(String, Report),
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
        for (name, pressed) in [("Status", None), ("Games", None), ("Act", Some("act")), ("SignOut", Some("sign_out")), ("News", None)] {
            let mut control: Gd<godot::classes::Control> = match (name, pressed) {
                ("Games", _) => OptionButton::new_alloc().upcast(),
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
        self.news.clear();
        if !self.login().is_signed_in() {
            self.sign_in();
        } else {
            match (self.linked(), &self.choices) {
                // Looks at the file again, that's all.
                (Err(_), _) => {}
                (Ok(Some(game)), _) => self.pull(game),
                (Ok(None), Some(choices)) => {
                    let chosen = usize::try_from(self.games.get_selected()).ok().and_then(|index| choices.get(index));
                    match chosen.cloned() {
                        Some(game) => self.pull(game),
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
        self.choices = None;
        self.news.clear();
        self.start("Signing out…", move |_| login.sign_out().map(|()| Outcome::SignedOut));
        self.show_state();
    }

    #[func]
    fn show_state(&mut self) {
        let (signed_in, linked) = (self.login().is_signed_in(), self.linked());
        let choosing = signed_in && self.choices.is_some() && matches!(linked, Ok(None));
        let (status, act) = match (&self.work, &linked) {
            (Some(work), _) => (work.doing.to_string(), "Cancel"),
            (None, Err(error)) => (error.clone(), "Try again"),
            (None, Ok(_)) if !signed_in => ("Sign in to Pull your Game's Conversations into this project.".to_string(), "Sign in"),
            (None, Ok(Some(game))) => (format!("This project's Game is \"{}\".", game.name), "Pull"),
            (None, Ok(None)) if choosing => ("Which Game is this project for?".to_string(), "Pull"),
            (None, Ok(None)) => ("This project has no Game yet.".to_string(), "Choose a Game"),
        };
        let idle = self.work.is_none();
        self.status.set_text(&status);
        self.act.set_text(act);
        self.games.set_visible(idle && choosing);
        self.sign_out.set_visible(idle && signed_in);
        self.news_label.set_text(&self.news);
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

    fn pull(&mut self, game: GameChoice) {
        let (server, login) = (self.server.clone(), self.login());
        self.start("Pulling…", move |cancelled| {
            let pulled = pull(&server, &login.token()?, &game.id, cancelled)?;
            let report = write(&folder(), &pulled)?;
            Ok(Outcome::Pulled(pulled.shared.name, report))
        });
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
                if let Ok(None) = self.linked() {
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
            Outcome::Pulled(game, report) => {
                self.news = describe(&game, &report);
                self.choices = None;
                // Finds the new files, imports portraits, and then `DiscoState` is made from them.
                if let Some(mut files) = EditorInterface::singleton().get_resource_filesystem() {
                    files.scan();
                }
            }
            Outcome::Failed(error) => self.news = error,
        }
    }

    fn linked(&self) -> Result<Option<GameChoice>, String> {
        linked_game(&folder())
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

fn describe(game: &str, report: &Report) -> String {
    let mut lines = vec![format!("Pulled \"{game}\".")];
    for (label, names) in [("New", &report.added), ("Changed", &report.changed)] {
        if !names.is_empty() {
            lines.push(format!("{label}: {}.", names.join(", ")));
        }
    }
    if report.added.is_empty() && report.changed.is_empty() {
        lines.push("No Conversation has changed.".to_string());
    }
    if !report.left_alone.is_empty() {
        lines.push(format!(
            "These files are as they were, because you have no Access to their Conversations or those no longer exist: {}.",
            report.left_alone.join(", ")
        ));
    }
    lines.join("\n")
}
