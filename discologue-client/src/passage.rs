use discologue_rules::{Availability, Choice, Game, Look, Passage, Standing, Voice};
use godot::classes::{ResourceLoader, Texture2D};
use godot::prelude::*;

use crate::check::DiscoCheck;
use crate::conversation::FOLDER;
use crate::run::DiscoRun;

/// What the game shows while a Conversation is paused. It doesn't change: when its Response Options
/// do, the game gets another one. Its text stays the same until the player gets here again.
#[derive(GodotClass)]
#[class(no_init, base=RefCounted)]
pub struct DiscoPassage {
    #[var(no_set)]
    id: GString,
    /// What writers call it. Not for players.
    #[var(no_set)]
    title: GString,
    /// Null when the writer hasn't picked one.
    #[var(no_set)]
    voice: Option<Gd<DiscoVoice>>,
    /// That of the Alternate whose Condition was met when it arrived, if it has one.
    #[var(no_set)]
    text: GString,
    /// The Checks that led here from the Passage before, in order, with how they went. Those are
    /// the one that the player chose, those of Passages that never arrived because they failed, and
    /// this Passage's own. Often empty.
    #[var(no_set)]
    checks: Array<Gd<DiscoCheck>>,
    /// What the player sees, including those that are locked. Empty while the Conversation waits for
    /// a Check.
    #[var(no_set)]
    options: Array<Gd<DiscoOption>>,
    /// What the player doesn't see, because the writer chose to hide it while it's unavailable. Only
    /// useful for debugging.
    #[var(no_set)]
    hidden_options: Array<Gd<DiscoOption>>,
    /// Nothing comes after it: it has no Response Options, and no other Passage is next. The Conversation
    /// ends when the game calls `end()`.
    #[var(no_set)]
    is_last: bool,
    /// There are Response Options, but none can be chosen for now. The Conversation stays paused
    /// until a State Variable or a Check Lock changes that, or the game ends it.
    #[var(no_set)]
    is_stuck: bool,
    /// Another Passage comes next without a choice, so its text is all there is to show. That's how most
    /// lines are. The game goes on with `DiscoRun.proceed()`.
    #[var(no_set)]
    is_continuing: bool,

    availability: Vec<Availability>,
}

impl DiscoPassage {
    pub fn new(passage: &Passage, look: &Look, checks: Array<Gd<DiscoCheck>>, game: &Game, run: &Gd<DiscoRun>) -> Gd<Self> {
        let options = |hidden: bool| {
            look.choices
                .iter()
                .filter(|choice| (choice.availability == Availability::Hidden) == hidden)
                .map(|choice| DiscoOption::new(choice, game, run))
                .collect()
        };
        Gd::from_object(DiscoPassage {
            id: passage.id.as_str().into(),
            title: passage.title.as_str().into(),
            voice: passage.voice_id.as_deref().and_then(|id| game.voice(id)).map(DiscoVoice::new),
            text: look.text().unwrap_or_default().into(),
            checks,
            options: options(false),
            hidden_options: options(true),
            is_last: look.standing == Standing::Ended,
            is_stuck: look.standing == Standing::Stuck,
            is_continuing: look.standing == Standing::Continue,
            availability: look.choices.iter().map(|choice| choice.availability).collect(),
        })
    }

    pub fn is_the_same_as(&self, other: &Self) -> bool {
        // Until it has arrived, it can still get another Alternate.
        self.availability == other.availability && self.text == other.text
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
    /// Null when it has none. An Active one is attempted when the player chooses this, so its
    /// `succeeded` is null here. That of a Passive one is how it went since the player got to this
    /// Passage, or null when it wasn't attempted. This is locked or hidden then, and also when it failed.
    #[var(no_set)]
    check: Option<Gd<DiscoCheck>>,
}

impl DiscoOption {
    fn new(choice: &Choice, game: &Game, run: &Gd<DiscoRun>) -> Gd<Self> {
        Gd::from_object(DiscoOption {
            id: choice.option.id.as_str().into(),
            text: choice.option.text.as_str().into(),
            is_locked: choice.availability != Availability::Available,
            tone_tag: choice.option.tone_tag.as_str().into(),
            check: choice.option.check.as_ref().map(|check| DiscoCheck::new(check, choice.tried, run.clone(), game)),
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
