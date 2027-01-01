use std::sync::Arc;

use discologue_rules::{CheckResult, Conversation, Place, Refusal, Step, answer, choose, look, proceed, settle};
use godot::global::push_error;
use godot::prelude::*;

use crate::check::DiscoCheck;
use crate::conversation::DiscoConversation;
use crate::discologue::Discologue;
use crate::passage::DiscoPassage;
use crate::variant::to_dictionary;

/// A Conversation that's going on, from `Discologue.start()`. It pauses at each Passage until the
/// game calls `choose()`, `go_to()` or `end()`, and at each Check until the game answers it.
#[derive(GodotClass)]
#[class(no_init, base=RefCounted)]
pub struct DiscoRun {
    #[var(no_set)]
    conversation: Gd<DiscoConversation>,
    /// The current one. Null while a Check comes before the first, when it no longer exists, and
    /// once the Conversation has ended.
    #[var(no_set)]
    passage: Option<Gd<DiscoPassage>>,
    /// The Check that it waits for, from when the game is asked for it. Null when it doesn't.
    /// Until the game has answered it, `passage` has no options, and is still the one before when the
    /// check comes before the next.
    #[var(get, no_set)]
    check: Option<Gd<DiscoCheck>>,

    content: Arc<Conversation>,
    /// The one it's part of.
    playthrough: u64,
    /// Even when the Passage doesn't exist. Always settled.
    at: Place,
    /// Whether the game got the current Passage since the player went there, or since the saved game
    /// was loaded.
    has_arrived: bool,
    phase: Phase,
    base: Base<RefCounted>,
}

#[derive(Clone, Debug, PartialEq)]
enum Phase {
    /// The game hasn't had the first Passage or Check yet, or those of a saved game. It gets it
    /// once it had time to connect to `passage_arrived`. Until then, values may still change what comes
    /// of where it starts `from`.
    Starting { from: Place, loaded: bool },
    Paused,
    /// Paused, but something changed that the game hasn't heard of yet. Until it does, values may still
    /// change what comes of where it was, `from`.
    Updated { from: Place },
    /// The game is getting the Signals of what was chosen or of how a Check went, and may still
    /// change values that what's next depends on.
    Leaving { to: Place },
    Over,
}

#[godot_api]
impl DiscoRun {
    /// The Conversation pauses at another Passage. One whose Check failed never gets here.
    #[signal]
    pub fn passage_arrived(passage: Gd<DiscoPassage>);

    /// Something changed which Response Options can be chosen while the Conversation is paused, or the
    /// game answered a Check that decides that. Gives the same Passage again, as it is now.
    #[signal]
    pub fn options_changed(passage: Gd<DiscoPassage>);

    /// The Conversation leads to a Passage that a writer deleted, or a saved game was at one. It's up
    /// to the game to `end()` it or `go_to()` another.
    #[signal]
    pub fn passage_missing();

    #[signal]
    pub fn ended();

    /// Selects a Response Option of the current Passage, by id. Its State Mutations apply, then the
    /// game gets its Signals, and then the next Passage arrives or the game is asked for a Check.
    /// Gives false, and changes nothing, when it can't be chosen.
    #[func(gd_self)]
    pub fn choose(mut this: Gd<Self>, option_id: GString) -> bool {
        Self::arrive_first(&mut this);
        Self::announce_update(&mut this);
        let phase = this.bind().phase.clone();
        match phase {
            Phase::Starting { .. } | Phase::Updated { .. } | Phase::Paused => {}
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
            Err(Refusal::Absent | Refusal::Unasked | Refusal::NotContinuing) => {
                return refuse("The current Passage doesn't have that Response Option.");
            }
        }
        true
    }

    /// Goes on from a Passage whose text has been shown because its own Check succeeded, to that
    /// Check's success target. Gives false, and changes nothing, when it isn't `is_continuing`.
    #[func(gd_self)]
    pub fn proceed(mut this: Gd<Self>) -> bool {
        Self::arrive_first(&mut this);
        Self::announce_update(&mut this);
        let phase = this.bind().phase.clone();
        match phase {
            Phase::Starting { .. } | Phase::Updated { .. } | Phase::Paused => {}
            Phase::Leaving { .. } => return refuse("The next Passage hasn't arrived yet. Proceed once it has."),
            Phase::Over => return refuse("The Conversation has ended."),
        }

        let step = Discologue::change(&mut Discologue::singleton(), |game, values| {
            let mut me = this.bind_mut();
            let step = proceed(&me.content, &me.at, game, values)?;
            me.phase = Phase::Leaving { to: step.to.clone() };
            Ok(step)
        });
        match step {
            Ok(step) => Self::take(&mut this, step),
            Err(Refusal::Waiting) => return refuse(WAITING),
            Err(_) => return refuse("Nothing is waiting to go on: the Passage's own Check hasn't succeeded with a success target."),
        }
        true
    }

    /// Goes straight to a Passage, by id, whose own Check comes first as always. Applies and
    /// emits nothing by itself. Gives false, and changes nothing, while the Conversation waits for a Check.
    #[func(gd_self)]
    pub fn go_to(mut this: Gd<Self>, passage_id: GString) -> bool {
        if this.bind().phase == Phase::Over {
            return refuse("The Conversation has ended.");
        }
        if this.bind().get_check().is_some() {
            return refuse(WAITING);
        }
        let to = this.bind().place().going_to(&passage_id.to_string());
        Self::arrive(&mut this, to);
        true
    }

    /// Ends the Conversation, wherever it is. After the last Passage, that's how the game says that
    /// the player is done with it.
    #[func(gd_self)]
    pub fn end(mut this: Gd<Self>) {
        if this.bind().phase == Phase::Over {
            return;
        }
        Self::stop(&this);
        this.signals().ended().emit();
    }

    /// The Conversation leads to a Passage that doesn't exist, and is paused.
    #[func]
    fn is_missing(&self) -> bool {
        self.phase != Phase::Over && !matches!(self.at, Place::End(_)) && self.passage.is_none() && self.check.is_none()
    }

    #[func]
    fn has_ended(&self) -> bool {
        self.phase == Phase::Over
    }

    /// Not before the game was asked for it. Otherwise one that starts to listen for Checks and
    /// looks for one that already waits would get the same one twice.
    #[func]
    fn get_check(&self) -> Option<Gd<DiscoCheck>> {
        self.check.clone().filter(|_| !matches!(self.phase, Phase::Starting { .. } | Phase::Updated { .. }))
    }
}

impl DiscoRun {
    /// What's first arrives at the end of the frame. The game can already look at a Passage.
    pub fn new(conversation: Gd<DiscoConversation>, content: Arc<Conversation>, from: Place, loaded: bool) -> Gd<Self> {
        let playthrough = Discologue::singleton().bind().playthrough();
        let mut run = Gd::from_init_fn(|base| {
            let (at, phase) = (from.clone(), Phase::Starting { from: from.clone(), loaded });
            DiscoRun { conversation, passage: None, check: None, content, playthrough, at, has_arrived: false, phase, base }
        });
        run.bind_mut().settle(from);
        run
    }

    pub fn content(&self) -> &Arc<Conversation> {
        &self.content
    }

    /// For a saved game: where it is, or is about to go.
    pub fn place(&self) -> &Place {
        match &self.phase {
            Phase::Leaving { to } => to,
            Phase::Starting { from, .. } | Phase::Updated { from } => from,
            Phase::Paused | Phase::Over => &self.at,
        }
    }

    /// The Passage and the Check know their run, so they'd keep each other in memory.
    pub fn let_go(&mut self) {
        self.passage = None;
        self.check = None;
    }

    /// Ends it without a word.
    pub fn stop(this: &Gd<Self>) {
        {
            let mut run = this.clone();
            let mut me = run.bind_mut();
            me.phase = Phase::Over;
            me.let_go();
        }
        Discologue::singleton().bind_mut().drop_run(this);
    }

    pub fn arrive_first(this: &mut Gd<Self>) {
        if matches!(this.bind().phase, Phase::Starting { .. }) {
            Self::announce(this);
        }
    }

    pub fn answer(mut this: Gd<Self>, mut check: Gd<DiscoCheck>, succeeded: bool) -> bool {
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
            // Unless the game began another playthrough when it heard of a value or a Signal. If it only
            // ended this Conversation, what was chosen still counts.
            if this.bind().playthrough != Discologue::singleton().bind().playthrough() {
                return;
            }
            let fields = to_dictionary(signal.fields.iter().map(|(name, value)| (name.as_str(), value)));
            Discologue::singleton().signals().signal_emitted().emit(&GString::from(signal.name.as_str()), &fields, &*this);
        }
        // Unless the game already sent the Conversation elsewhere when it got a Signal.
        let still_leaving = matches!(this.bind().phase, Phase::Leaving { .. });
        if still_leaving {
            Self::arrive(this, step.to);
        }
    }

    fn arrive(this: &mut Gd<Self>, at: Place) {
        this.bind_mut().settle(at);
        Self::announce(this);
    }

    /// Tells the game where the Conversation is now.
    fn announce(this: &mut Gd<Self>) {
        let (loaded, had_arrived, passage, check) = {
            let mut me = this.bind_mut();
            let loaded = matches!(me.phase, Phase::Starting { loaded: true, .. });
            me.phase = Phase::Paused;
            let had_arrived = me.has_arrived;
            me.has_arrived |= me.passage.is_some() && me.check.is_none();
            (loaded, had_arrived, me.passage.clone(), me.check.clone())
        };
        match (passage, check) {
            _ if matches!(this.bind().at, Place::End(_)) => Self::end(this.clone()),
            (_, Some(check)) => Discologue::ask(&check, loaded),
            (Some(passage), None) if had_arrived => this.signals().options_changed().emit(&passage),
            (Some(passage), None) => this.signals().passage_arrived().emit(&passage),
            (None, None) => this.signals().passage_missing().emit(),
        }
    }

    /// After values, results or Check Locks changed. That may also be what a Passive Check that
    /// wasn't attempted yet needed. The game hears of it later, in `announce_update`.
    pub fn update(&mut self) {
        let from = match &self.phase {
            Phase::Starting { from, .. } | Phase::Updated { from } => from.clone(),
            // What's asked stays asked, and nothing can be chosen until it's answered.
            Phase::Paused if self.check.is_none() => self.at.clone(),
            // Its Response Options no longer matter.
            Phase::Paused | Phase::Leaving { .. } | Phase::Over => return,
        };
        let before = self.passage.clone();
        self.settle(from.clone());
        let same = match (&before, &self.passage) {
            _ if self.check.is_some() => false,
            (Some(before), Some(now)) => now.bind().is_the_same_as(&before.bind()),
            (before, now) => before.is_none() && now.is_none(),
        };
        if same {
            self.passage = before;
        } else if self.phase == Phase::Paused {
            self.phase = Phase::Updated { from };
        }
    }

    /// Unless the game did something with this run since, when it heard of another.
    pub fn announce_update(this: &mut Gd<Self>) {
        let is_news = matches!(this.bind().phase, Phase::Updated { .. });
        if is_news {
            Self::announce(this);
        }
    }

    fn settle(&mut self, to: Place) {
        self.has_arrived &= matches!(&to, Place::Passage(visit) if visit.arrived);
        let content = self.content.clone();
        self.at = Discologue::singleton().bind_mut().with_values(|game, values| settle(&content, to, game, values));
        (self.passage, self.check) = self.look();
    }

    fn look(&self) -> (Option<Gd<DiscoPassage>>, Option<Gd<DiscoCheck>>) {
        let run = self.to_gd();
        Discologue::singleton().bind_mut().with_values(|game, values| {
            let look = look(&self.content, &self.at, game, values);
            // Those on the way to another Passage lead to that one.
            let led_here: &[CheckResult] = match &self.at {
                Place::Passage(visit) if visit.arrived => &visit.led_here,
                _ => &[],
            };
            let checks = || {
                let results = led_here.iter().filter_map(|result| {
                    let check = self.content.checks().find(|check| check.id == result.check_id)?;
                    Some(DiscoCheck::new(check, Some(result.succeeded), run.clone(), game))
                });
                results.collect()
            };
            let passage = look.passage.map(|passage| DiscoPassage::new(passage, &look, checks(), game, &run));
            (passage, look.asked.map(|asked| DiscoCheck::new(asked.check, None, run.clone(), game)))
        })
    }
}

const WAITING: &str = "The Conversation waits for a Check. Call answer() on the run's check first.";

fn refuse(reason: &str) -> bool {
    push_error(&[reason.to_variant()]);
    false
}
