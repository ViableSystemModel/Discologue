use discologue_rules::{Availability, Choice, Game, Line, Look, Standing, Voice};
use godot::classes::{ResourceLoader, Texture2D};
use godot::prelude::*;

use crate::check::DiscoCheck;
use crate::conversation::FOLDER;
use crate::run::DiscoRun;

/// What the game shows while a Conversation is paused: the line that was said last, and what the player
/// can say now. It doesn't change: when its Response Options do, the game gets another one.
#[derive(GodotClass)]
#[class(no_init, base=RefCounted)]
pub struct DiscoPassage {
    /// Empty when there are Response Options before anything was said.
    #[var(no_set)]
    id: GString,
    /// What writers call it. Often empty, and not for players.
    #[var(no_set)]
    title: GString,
    /// Null when the writer hasn't picked one.
    #[var(no_set)]
    voice: Option<Gd<DiscoVoice>>,
    #[var(no_set)]
    text: GString,
    /// The Checks that led here since the player last read or chose something, in order, with how they
    /// went. Often empty. A secret one is only there when it succeeded.
    #[var(no_set)]
    checks: Array<Gd<DiscoCheck>>,
    /// What the player sees, including those that are locked. Empty while the Conversation waits for
    /// a Check, or for `DiscoRun.proceed()`.
    #[var(no_set)]
    options: Array<Gd<DiscoOption>>,
    /// What the player doesn't see, because the writer chose to hide it while it's unavailable. Only
    /// useful for debugging.
    #[var(no_set)]
    hidden_options: Array<Gd<DiscoOption>>,
    /// Nothing comes after it. The Conversation ends when the game calls `end()`.
    #[var(no_set)]
    is_last: bool,
    /// There are Response Options, but none can be chosen for now. The Conversation stays paused
    /// until a State Variable or a Check Lock changes that, or the game ends it.
    #[var(no_set)]
    is_stuck: bool,
    /// Something comes next without a choice, so its text is all there is to show for now. That's how most
    /// lines are. The game goes on with `DiscoRun.proceed()`.
    #[var(no_set)]
    is_continuing: bool,

    availability: Vec<Availability>,
}

impl DiscoPassage {
    pub fn new(look: &Look, checks: Array<Gd<DiscoCheck>>, game: &Game, run: &Gd<DiscoRun>) -> Gd<Self> {
        let options = |hidden: bool| {
            look.choices
                .iter()
                .filter(|choice| (choice.availability == Availability::Hidden) == hidden)
                .map(|choice| DiscoOption::new(choice, run))
                .collect()
        };
        let line = look.line.as_ref();
        let text = |read: for<'a> fn(&'a Line<'a>) -> &'a str| line.map(|line| read(line).into()).unwrap_or_default();
        Gd::from_object(DiscoPassage {
            id: text(|line| &line.node.id),
            title: text(|line| &line.node.name),
            voice: line.and_then(|line| line.passage.voice_id.as_deref()).and_then(|id| game.voice(id)).map(DiscoVoice::new),
            text: text(|line| &line.passage.text),
            checks,
            options: options(false),
            hidden_options: options(true),
            is_last: look.standing == Standing::Ended,
            is_stuck: look.standing == Standing::Stuck,
            is_continuing: look.standing == Standing::Continue,
            availability: look.choices.iter().map(|choice| choice.availability).collect(),
        })
    }

    pub fn offers_the_same_as(&self, other: &Self) -> bool {
        self.availability == other.availability
    }
}

/// A Response Option.
#[derive(GodotClass)]
#[class(no_init, base=RefCounted)]
pub struct DiscoOption {
    /// For `DiscoRun.choose()`.
    #[var(no_set)]
    id: GString,
    /// Empty when there's nothing to say, only a way to continue.
    #[var(no_set)]
    text: GString,
    /// It can't be chosen for now.
    #[var(no_set)]
    is_locked: bool,
    /// Hints at its skill or tone. Often empty.
    #[var(no_set)]
    tone_tag: GString,
    /// The one that's attempted when the player chooses this, also when Effects come before it. Null when
    /// it has none, or a secret one. Its `succeeded` is null here. This is locked or hidden while it can't be
    /// attempted.
    #[var(no_set)]
    check: Option<Gd<DiscoCheck>>,
}

impl DiscoOption {
    fn new(choice: &Choice, run: &Gd<DiscoRun>) -> Gd<Self> {
        Gd::from_object(DiscoOption {
            id: choice.option.id.as_str().into(),
            text: choice.option.text.as_str().into(),
            is_locked: choice.availability != Availability::Available,
            tone_tag: choice.option.tone_tag.as_str().into(),
            check: choice.check.as_ref().map(|check| DiscoCheck::new(check, None, run.clone())),
        })
    }
}

/// Who says a Passage.
#[derive(GodotClass)]
#[class(no_init, base=RefCounted)]
pub struct DiscoVoice {
    #[var(no_set)]
    id: GString,
    /// What game code calls it. No other Voice has the same.
    #[var(no_set)]
    identifier: GString,
    /// What players see. Other Voices may have the same.
    #[var(no_set)]
    name: GString,
    /// Often empty.
    #[var(no_set)]
    title: GString,
    #[var(no_set)]
    color: Color,
    /// Null when it has none, or the Conversation was exported instead of Pulled.
    #[var(get, no_set)]
    portrait: PhantomVar<Option<Gd<Texture2D>>>,

    portrait_file: Option<String>,
}

#[godot_api]
impl DiscoVoice {
    #[func]
    fn get_portrait(&self) -> Option<Gd<Texture2D>> {
        let path = format!("{FOLDER}{}", self.portrait_file.as_ref()?);
        ResourceLoader::singleton().load(&path)?.try_cast().ok()
    }
}

impl DiscoVoice {
    pub fn new(voice: &Voice) -> Gd<Self> {
        Gd::from_object(DiscoVoice {
            id: voice.id.as_str().into(),
            identifier: voice.identifier.as_str().into(),
            name: voice.name.as_str().into(),
            title: voice.title.as_str().into(),
            color: Color::from_html(&voice.color).unwrap_or(Color::WHITE),
            portrait: PhantomVar::default(),
            portrait_file: voice.portrait.clone(),
        })
    }
}
