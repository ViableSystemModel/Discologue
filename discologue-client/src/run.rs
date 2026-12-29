use std::sync::Arc;

use discologue_rules::{Conversation, Refusal, Standing, choose, look};
use godot::global::push_error;
use godot::prelude::*;

use crate::conversation::DiscoConversation;
use crate::discologue::Discologue;
use crate::passage::DiscoPassage;
use crate::variant::to_dictionary;

/// A Conversation that's going on, from `Discologue.start()`. It pauses at each Passage until the
/// game calls `choose()`, `go_to()` or `end()`.
#[derive(GodotClass)]
#[class(no_init, base=RefCounted)]
pub struct DiscoRun {
    #[var(no_set)]
    conversation: Gd<DiscoConversation>,
    /// The current one. Null when it no longer exists, and once the Conversation has ended.
    #[var(no_set)]
    passage: Option<Gd<DiscoPassage>>,

    content: Arc<Conversation>,
    /// The id of the current Passage, even when that doesn't exist.
    at: String,
    phase: Phase,
    base: Base<RefCounted>,
}

#[derive(Clone, Debug, PartialEq)]
enum Phase {
    /// The game hasn't had the first Passage yet. It gets it once it had time to connect to
    /// `passage_arrived`.
    Starting,
    Paused,
    /// The game is getting the Signals of what was chosen, and may still change values that the next
    /// Passage depends on. None when there isn't one.
    Leaving { to: Option<String> },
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
    /// game gets its Signals, and then the next Passage arrives. Gives false, and changes nothing,
    /// when it can't be chosen.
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
            let step = choose(&me.content, Some(&me.at), &option_id.to_string(), game, values)?;
            me.phase = Phase::Leaving { to: step.to.clone() };
            Ok(step)
        });
        let step = match step {
            Ok(step) => step,
            Err(Refusal::Unavailable) => return refuse("That Response Option is unavailable."),
            Err(Refusal::Absent) => return refuse("The current Passage doesn't have that Response Option."),
        };

        for signal in &step.emitted {
            let fields = to_dictionary(signal.fields.iter().map(|(name, value)| (name.as_str(), value)));
            Discologue::singleton().signals().signal_emitted().emit(&GString::from(signal.name.as_str()), &fields, &this);
        }

        // Unless the game already sent the Conversation elsewhere when it got a Signal.
        let still_leaving = matches!(this.bind().phase, Phase::Leaving { .. });
        match step.to {
            _ if !still_leaving => {}
            Some(to) => Self::arrive(&mut this, to),
            None => Self::end(this),
        }
        true
    }

    /// Goes straight to a Passage, by id. Applies and emits nothing.
    #[func(gd_self)]
    pub fn go_to(mut this: Gd<Self>, passage_id: GString) -> bool {
        if this.bind().phase == Phase::Over {
            return refuse("The Conversation has ended.");
        }
        Self::arrive(&mut this, passage_id.to_string());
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
            me.passage = None;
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
    /// The first Passage arrives at the end of the frame.
    pub fn new(conversation: Gd<DiscoConversation>, content: Arc<Conversation>, at: String) -> Gd<Self> {
        Gd::from_init_fn(|base| DiscoRun { conversation, passage: None, content, at, phase: Phase::Starting, base })
    }

    pub fn content(&self) -> &Arc<Conversation> {
        &self.content
    }

    /// For a saved game: the id of the current Passage, or of the next one if that's about to arrive.
    /// None when the Conversation is about to end.
    pub fn place(&self) -> Option<&str> {
        match &self.phase {
            Phase::Leaving { to } => to.as_deref(),
            Phase::Starting | Phase::Paused | Phase::Over => Some(&self.at),
        }
    }

    pub fn arrive_first(this: &mut Gd<Self>) {
        let first = match &*this.bind() {
            DiscoRun { phase: Phase::Starting, at, .. } => at.clone(),
            _ => return,
        };
        Self::arrive(this, first);
    }

    fn arrive(this: &mut Gd<Self>, at: String) {
        let passage = {
            let mut me = this.bind_mut();
            me.phase = Phase::Paused;
            me.at = at;
            me.passage = me.look();
            me.passage.clone()
        };
        match passage {
            Some(passage) => this.signals().passage_arrived().emit(&passage),
            None => this.signals().passage_missing().emit(),
        }
    }

    /// After values changed.
    pub fn check_options(this: &mut Gd<Self>) {
        let changed = {
            let mut me = this.bind_mut();
            // While it's leaving, its Response Options no longer matter.
            if !matches!(me.phase, Phase::Starting | Phase::Paused) {
                return;
            }
            let (Some(now), Some(before)) = (me.look(), me.passage.take()) else { return };
            let same = now.bind().offers_the_same_as(&before.bind());
            me.passage = Some(if same { before } else { now.clone() });
            (!same && me.phase == Phase::Paused).then_some(now)
        };
        if let Some(passage) = changed {
            this.signals().options_changed().emit(&passage);
        }
    }

    /// So that the game can look at the first Passage before it arrives.
    pub fn prepare(&mut self) {
        self.passage = self.look();
    }

    fn look(&self) -> Option<Gd<DiscoPassage>> {
        Discologue::singleton().bind_mut().with_values(|game, values| {
            let look = look(&self.content, Some(&self.at), game, values);
            debug_assert_eq!(look.passage.is_none(), look.standing == Standing::Missing);
            look.passage.map(|passage| DiscoPassage::new(passage, &look, game))
        })
    }
}

fn refuse(reason: &str) -> bool {
    push_error(&[reason.to_variant()]);
    false
}
