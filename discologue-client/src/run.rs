use std::sync::Arc;

use discologue_rules::{Conversation, Place, Refusal, Standing, Step, answer, choose, look};
use godot::global::push_error;
use godot::prelude::*;

use crate::check::DiscoCheck;
use crate::conversation::DiscoConversation;
use crate::discologue::Discologue;
use crate::passage::DiscoPassage;
use crate::variant::to_dictionary;

/// A Conversation that's going on, from `Discologue.start()`. It pauses at each Passage until the
/// game calls `choose()`, `go_to()` or `end()`, and at each Skill Check until the game answers it.
#[derive(GodotClass)]
#[class(no_init, base=RefCounted)]
pub struct DiscoRun {
    #[var(no_set)]
    conversation: Gd<DiscoConversation>,
    /// The current one. Null when it no longer exists, and once the Conversation has ended.
    #[var(no_set)]
    passage: Option<Gd<DiscoPassage>>,
    /// The Skill Check that it waits for. Null when it doesn't. Until the game has answered it,
    /// `passage` is still the one where it was chosen.
    #[var(no_set)]
    check: Option<Gd<DiscoCheck>>,

    content: Arc<Conversation>,
    /// Even when the Passage doesn't exist.
    at: Place,
    phase: Phase,
    base: Base<RefCounted>,
}

#[derive(Clone, Debug, PartialEq)]
enum Phase {
    /// The game hasn't had the first Passage yet, or the Skill Check that a saved game waits for. It
    /// gets it once it had time to connect to `passage_arrived`.
    Starting,
    Paused,
    /// The game is getting the Signals of what was chosen or of how a Skill Check went, and may still
    /// change values that what's next depends on.
    Leaving { to: Place },
    Over,
}

#[godot_api]
impl DiscoRun {
    /// The Conversation pauses at another Passage.
    #[signal]
    pub fn passage_arrived(passage: Gd<DiscoPassage>);

    /// Something changed which Response Options can be chosen while the Conversation is paused.
    /// Gives the same Passage again, as it is now.
    #[signal]
    pub fn options_changed(passage: Gd<DiscoPassage>);

    /// The Conversation leads to a Passage that a writer deleted, or a saved game was at one. It's up
    /// to the game to `end()` it or `go_to()` another.
    #[signal]
    pub fn passage_missing();

    #[signal]
    pub fn ended();

    /// Selects a Response Option of the current Passage, by id. Its State Mutations apply, then the
    /// game gets its Signals, and then the next Passage arrives or the game is asked for a Skill
    /// Check. Gives false, and changes nothing, when it can't be chosen.
    #[func(gd_self)]
    pub fn choose(mut this: Gd<Self>, option_id: GString) -> bool {
        Self::arrive_first(&mut this);
        let phase = this.bind().phase.clone();
        match phase {
            Phase::Starting | Phase::Paused => {}
            Phase::Leaving { .. } => return refuse("The next Passage hasn't arrived yet. Choose once it has."),
            Phase::Over => return refuse("The Conversation has ended."),
        }

        let step = Discologue::change(&mut Discologue::singleton(), |game, values| {
            let mut me = this.bind_mut();
            let step = choose(&me.content, &me.at, &option_id.to_string(), game, values)?;
            me.phase = Phase::Leaving { to: step.to.clone() };
            Ok(step)
        });
        match step {
            Ok(step) => Self::take(&mut this, step),
            Err(Refusal::Unavailable) => return refuse("That Response Option is unavailable."),
            Err(Refusal::Waiting) => return refuse(WAITING),
            Err(Refusal::Absent | Refusal::Unasked) => return refuse("The current Passage doesn't have that Response Option."),
        }
        true
    }

    /// Goes straight to a Passage, by id. Applies and emits nothing. Gives false, and changes nothing,
    /// while the Conversation waits for a Skill Check.
    #[func(gd_self)]
    pub fn go_to(mut this: Gd<Self>, passage_id: GString) -> bool {
        if this.bind().phase == Phase::Over {
            return refuse("The Conversation has ended.");
        }
        if this.bind().check.is_some() {
            return refuse(WAITING);
        }
        Self::arrive(&mut this, Place::at(&passage_id.to_string()));
        true
    }

    /// Ends the Conversation, wherever it is. After the last Passage, that's how the game says that
    /// the player is done with it.
    #[func(gd_self)]
    pub fn end(mut this: Gd<Self>) {
        if this.bind().phase == Phase::Over {
            return;
        }
        {
            let mut me = this.bind_mut();
            me.phase = Phase::Over;
            me.let_go();
        }
        Discologue::singleton().bind_mut().drop_run(&this);
        this.signals().ended().emit();
    }

    /// The Conversation leads to a Passage that doesn't exist, and is paused.
    #[func]
    fn is_missing(&self) -> bool {
        self.phase != Phase::Over && self.passage.is_none()
    }

    #[func]
    fn has_ended(&self) -> bool {
        self.phase == Phase::Over
    }
}

impl DiscoRun {
    /// The first Passage arrives at the end of the frame. The game can already look at it.
    pub fn new(conversation: Gd<DiscoConversation>, content: Arc<Conversation>, at: Place) -> Gd<Self> {
        let mut run = Gd::from_init_fn(|base| {
            let phase = Phase::Starting;
            DiscoRun { conversation, passage: None, check: None, content, at: at.clone(), phase, base }
        });
        run.bind_mut().settle(at);
        run
    }

    pub fn content(&self) -> &Arc<Conversation> {
        &self.content
    }

    /// For a saved game: where it is, or is about to go.
    pub fn place(&self) -> &Place {
        match &self.phase {
            Phase::Leaving { to } => to,
            Phase::Starting | Phase::Paused | Phase::Over => &self.at,
        }
    }

    /// The Passage and the Skill Check know their run, so they'd keep each other in memory.
    pub fn let_go(&mut self) {
        self.passage = None;
        self.check = None;
    }

    pub fn arrive_first(this: &mut Gd<Self>) {
        if this.bind().phase == Phase::Starting {
            Self::announce(this);
        }
    }

    pub fn answer(mut this: Gd<Self>, mut check: Gd<DiscoCheck>, succeeded: bool) -> bool {
        Self::arrive_first(&mut this);
        if this.bind().check.as_ref() != Some(&check) {
            // Nothing's wrong: the player may have loaded a saved game while the dice were rolling.
            return false;
        }
        let id = check.bind().id();
        check.bind_mut().set_result(succeeded);
        let step = Discologue::change(&mut Discologue::singleton(), |game, values| {
            let mut me = this.bind_mut();
            let step = answer(&me.content, &me.at, &id, succeeded, game, values)?;
            me.check = None;
            me.phase = Phase::Leaving { to: step.to.clone() };
            Ok::<_, Refusal>(step)
        });
        Self::take(&mut this, step.expect("it waits for this one"));
        true
    }

    fn take(this: &mut Gd<Self>, step: Step) {
        for signal in &step.emitted {
            let fields = to_dictionary(signal.fields.iter().map(|(name, value)| (name.as_str(), value)));
            Discologue::singleton().signals().signal_emitted().emit(&GString::from(signal.name.as_str()), &fields, &*this);
        }
        // Unless the game already sent the Conversation elsewhere when it got a Signal.
        let still_leaving = matches!(this.bind().phase, Phase::Leaving { .. });
        match step.to {
            _ if !still_leaving => {}
            Place::End => Self::end(this.clone()),
            to => Self::arrive(this, to),
        }
    }

    fn arrive(this: &mut Gd<Self>, at: Place) {
        this.bind_mut().settle(at);
        Self::announce(this);
    }

    fn announce(this: &mut Gd<Self>) {
        let (was_loaded, passage, check) = {
            let mut me = this.bind_mut();
            // Otherwise it would start with a Passage.
            let was_loaded = me.phase == Phase::Starting;
            me.phase = Phase::Paused;
            (was_loaded, me.passage.clone(), me.check.clone())
        };
        match (passage, check) {
            (_, Some(check)) => Discologue::ask(&check, was_loaded),
            (Some(passage), None) => this.signals().passage_arrived().emit(&passage),
            (None, None) => this.signals().passage_missing().emit(),
        }
    }

    /// After values changed.
    pub fn check_options(this: &mut Gd<Self>) {
        let changed = {
            let mut me = this.bind_mut();
            // While it's leaving, its Response Options no longer matter, and while it waits for a Skill
            // Check, none can be chosen.
            if !matches!(me.phase, Phase::Starting | Phase::Paused) || me.check.is_some() {
                return;
            }
            let ((Some(now), _), Some(before)) = (me.look(), me.passage.take()) else { return };
            let same = now.bind().offers_the_same_as(&before.bind());
            me.passage = Some(if same { before } else { now.clone() });
            (!same && me.phase == Phase::Paused).then_some(now)
        };
        if let Some(passage) = changed {
            this.signals().options_changed().emit(&passage);
        }
    }

    fn settle(&mut self, at: Place) {
        self.at = at;
        (self.passage, self.check) = self.look();
        if let (Place::Check { passage_id, .. }, None) = (&self.at, &self.check) {
            // A saved game waited for a Skill Check that can no longer be asked.
            self.at = Place::at(passage_id);
        }
    }

    fn look(&self) -> (Option<Gd<DiscoPassage>>, Option<Gd<DiscoCheck>>) {
        Discologue::singleton().bind_mut().with_values(|game, values| {
            let look = look(&self.content, &self.at, game, values);
            debug_assert_eq!(look.passage.is_none(), look.standing == Standing::Missing);
            let led_here = match &self.at {
                Place::Passage { reached_by: Some(result), .. } => self
                    .content
                    .skill_checks()
                    .find(|check| check.id == result.check_id)
                    .map(|check| DiscoCheck::new(check, Some(result.succeeded), self.to_gd(), game)),
                _ => None,
            };
            let passage = look.passage.map(|passage| DiscoPassage::new(passage, &look, led_here, game));
            (passage, look.asked.map(|asked| DiscoCheck::new(asked.check, None, self.to_gd(), game)))
        })
    }
}

const WAITING: &str = "The Conversation waits for a Skill Check. Call answer() on the run's check first.";

fn refuse(reason: &str) -> bool {
    push_error(&[reason.to_variant()]);
    false
}
