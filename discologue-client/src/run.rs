use std::sync::Arc;

use discologue_rules::{Asked, CheckResult, Conversation, Emitted, Place, Refusal, Spot, Standing, advance, answer, choose, look, proceed};
use godot::global::push_error;
use godot::prelude::*;

use crate::check::DiscoCheck;
use crate::conversation::DiscoConversation;
use crate::discologue::Discologue;
use crate::passage::DiscoPassage;
use crate::variant::to_dictionary;

/// A Conversation that's going on, from `Discologue.start()`. It pauses at each Passage and at Options until
/// the game calls `proceed()`, `choose()`, `go_to()` or `end()`, and at each Check until the game answers it.
#[derive(GodotClass)]
#[class(no_init, base=RefCounted)]
pub struct DiscoRun {
    #[var(no_set)]
    conversation: Gd<DiscoConversation>,
    /// The line that was said last, and what the player can say now. Null before the first arrives, and
    /// once the Conversation has ended.
    #[var(no_set)]
    passage: Option<Gd<DiscoPassage>>,
    /// The Check that it waits for, from when the game is asked for it. Null when it doesn't.
    /// Until the game has answered it, `passage` is what was said last, without options. That's new when the
    /// Check is a secret one: `passage_arrived` then waits for the answer, which decides what comes with it.
    #[var(get, no_set)]
    check: Option<Gd<DiscoCheck>>,

    content: Arc<Conversation>,
    /// The one it's part of.
    playthrough: u64,
    /// For a saved game: where it is, or is about to go.
    at: Place,
    /// As it was at the last look.
    standing: Standing,
    /// Whether the game got `passage` since it was said, or since the saved game was loaded.
    has_arrived: bool,
    phase: Phase,
    /// How many times it left for somewhere. What the game does when it hears of something on the way
    /// may send it elsewhere.
    journey: u64,
    base: Base<RefCounted>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Phase {
    /// The game hasn't had anything yet, or nothing since the saved game was loaded. It gets that once it
    /// had time to connect to `passage_arrived`.
    Starting { loaded: bool },
    Paused,
    /// Paused, but what can be chosen changed and the game hasn't heard of it yet.
    Updated,
    /// On its way. The game may be getting Signals, and still change values that what's next depends on.
    Leaving,
    Over,
}

#[godot_api]
impl DiscoRun {
    /// Somebody says something, and the Conversation pauses. Its Response Options are there already when
    /// they come right after it.
    #[signal]
    pub fn passage_arrived(passage: Gd<DiscoPassage>);

    /// The player can choose between other Response Options than before: the Conversation got to some without
    /// anything new being said, or something changed which of them are available. Gives the same Passage
    /// again, as it is now.
    #[signal]
    pub fn options_changed(passage: Gd<DiscoPassage>);

    /// The Conversation leads to something that a writer deleted, or a saved game was at it. It's up
    /// to the game to `end()` it or `go_to()` another Node.
    #[signal]
    pub fn passage_missing();

    #[signal]
    pub fn ended();

    /// Selects one of the current Response Options, by id. The Conversation then goes on. Gives false, and
    /// changes nothing, when it can't be chosen.
    #[func(gd_self)]
    pub fn choose(mut this: Gd<Self>, option_id: GString) -> bool {
        let to = match Self::hurry(&mut this, "The Conversation is on its way to what's next. Choose once it's there.") {
            Ok(()) => {
                let me = this.bind();
                Discologue::singleton().bind_mut().with_values(|game, values| choose(&me.content, &me.at, &option_id.to_string(), game, values))
            }
            Err(reason) => return refuse(reason),
        };
        match to {
            Ok(to) => Self::travel(&mut this, to, false),
            Err(Refusal::Unavailable) => return refuse("That Response Option is unavailable."),
            Err(Refusal::Waiting) => return refuse(WAITING),
            Err(Refusal::Absent | Refusal::Unasked | Refusal::NotContinuing) => {
                return refuse("There's no such Response Option to choose now.");
            }
        }
        true
    }

    /// Goes on to what comes next without a choice, once the text of the current Passage has
    /// been shown. Gives false, and changes nothing, when that isn't `is_continuing`.
    #[func(gd_self)]
    pub fn proceed(mut this: Gd<Self>) -> bool {
        let to = match Self::hurry(&mut this, "The Conversation is on its way to what's next. Proceed once it's there.") {
            Ok(()) => {
                let me = this.bind();
                Discologue::singleton().bind_mut().with_values(|game, values| proceed(&me.content, &me.at, game, values))
            }
            Err(reason) => return refuse(reason),
        };
        match to {
            Ok(to) => Self::travel(&mut this, to, false),
            Err(Refusal::Waiting) => return refuse(WAITING),
            Err(_) => return refuse("Nothing comes next without a choice. Look at is_continuing first."),
        }
        true
    }

    /// Goes straight to a Node, by id, and on from there. That's for a game that has to, such as when
    /// what comes next is missing. Gives false, and changes nothing, while the Conversation waits for a Check.
    #[func(gd_self)]
    pub fn go_to(mut this: Gd<Self>, node_id: GString) -> bool {
        if this.bind().phase == Phase::Over {
            return refuse(OVER);
        }
        if this.bind().get_check().is_some() {
            return refuse(WAITING);
        }
        let to = this.bind().at.going_to(&node_id.to_string());
        Self::travel(&mut this, to, false);
        true
    }

    /// Ends the Conversation, wherever it is. After the last Passage, that's how the game says that
    /// the player is done with it.
    #[func(gd_self)]
    pub fn end(this: Gd<Self>) {
        if this.bind().phase == Phase::Over {
            return;
        }
        Self::stop(&this);
        this.signals().ended().emit();
    }

    /// The Conversation leads to something that doesn't exist, and is paused.
    #[func]
    fn is_missing(&self) -> bool {
        self.phase != Phase::Over && self.standing == Standing::Missing
    }

    #[func]
    fn has_ended(&self) -> bool {
        self.phase == Phase::Over
    }

    /// Not before the game was asked for it. Otherwise one that starts to listen for Checks and
    /// looks for one that already waits would get the same one twice.
    #[func]
    fn get_check(&self) -> Option<Gd<DiscoCheck>> {
        self.check.clone().filter(|_| !matches!(self.phase, Phase::Starting { .. }))
    }
}

impl DiscoRun {
    /// What's first arrives at the end of the frame. The game can already look at where a saved game was.
    pub fn new(conversation: Gd<DiscoConversation>, content: Arc<Conversation>, at: Place, loaded: bool) -> Gd<Self> {
        let playthrough = Discologue::singleton().bind().playthrough();
        let mut run = Gd::from_init_fn(|base| DiscoRun {
            conversation,
            passage: None,
            check: None,
            content,
            playthrough,
            at,
            standing: Standing::Leaving,
            has_arrived: false,
            phase: Phase::Starting { loaded },
            journey: 0,
            base,
        });
        run.bind_mut().refresh();
        run
    }

    pub fn content(&self) -> &Arc<Conversation> {
        &self.content
    }

    pub fn place(&self) -> &Place {
        &self.at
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
        let Phase::Starting { loaded } = this.bind().phase else { return };
        let at = this.bind().at.clone();
        if at.is_on_its_way() { Self::travel(this, at, loaded) } else { Self::announce(this, loaded) }
    }

    pub fn answer(mut this: Gd<Self>, mut check: Gd<DiscoCheck>, succeeded: bool) -> bool {
        if this.bind().check.as_ref() != Some(&check) {
            // Nothing's wrong: the player may have loaded a saved game while the dice were rolling.
            return false;
        }
        let id = check.bind().id();
        check.bind_mut().set_result(succeeded);
        let journey = Discologue::change(&mut Discologue::singleton(), |_, values| {
            let mut me = this.bind_mut();
            let to = answer(&me.content, &me.at, &id, succeeded, values).expect("it waits for this one");
            me.leave(to)
        });
        Self::go_on(&mut this, journey, false);
        true
    }

    /// Makes sure that the game had all there is so far. It may say or do something before it's sent elsewhere.
    fn hurry(this: &mut Gd<Self>, on_its_way: &'static str) -> Result<(), &'static str> {
        Self::arrive_first(this);
        Self::announce_update(this);
        match this.bind().phase {
            Phase::Leaving => Err(on_its_way),
            Phase::Over => Err(OVER),
            Phase::Starting { .. } | Phase::Updated | Phase::Paused => Ok(()),
        }
    }

    fn travel(this: &mut Gd<Self>, to: Place, loaded: bool) {
        let journey = this.bind_mut().leave(to);
        Self::go_on(this, journey, loaded);
    }

    /// Gives the number of this journey.
    fn leave(&mut self, to: Place) -> u64 {
        self.at = to;
        self.check = None;
        self.phase = Phase::Leaving;
        self.journey += 1;
        self.journey
    }

    /// Until there's something for the player or the game to do, or the game sends it elsewhere.
    fn go_on(this: &mut Gd<Self>, journey: u64, loaded: bool) {
        let is_going = |this: &Gd<Self>| {
            let me = this.bind();
            me.phase == Phase::Leaving && me.journey == journey
        };
        while is_going(this) && this.bind().at.is_on_its_way() {
            let emitted = Discologue::change(&mut Discologue::singleton(), |game, values| {
                let mut me = this.bind_mut();
                let step = advance(&me.content, me.at.clone(), game, values);
                me.at = step.to;
                if step.line_after.is_some() {
                    me.has_arrived = false;
                }
                step.emitted
            });
            Self::emit_all(this, &emitted);
        }
        if is_going(this) {
            Self::announce(this, loaded);
        }
    }

    fn emit_all(this: &Gd<Self>, emitted: &[Emitted]) {
        for signal in emitted {
            // Unless the game began another playthrough when it heard of a value or a Signal. If it only
            // ended this Conversation, what was chosen still counts.
            if this.bind().playthrough != Discologue::singleton().bind().playthrough() {
                return;
            }
            let fields = to_dictionary(signal.fields.iter().map(|(name, value)| (name.as_str(), value)));
            Discologue::singleton().signals().signal_emitted().emit(&GString::from(signal.name.as_str()), &fields, this);
        }
    }

    /// Tells the game where the Conversation is now.
    fn announce(this: &mut Gd<Self>, loaded: bool) {
        if matches!(this.bind().at.spot, Spot::End { .. }) {
            return Self::end(this.clone());
        }
        let (had_arrived, standing, passage, check) = {
            let mut me = this.bind_mut();
            me.phase = Phase::Paused;
            me.refresh();
            let had_arrived = me.has_arrived;
            me.has_arrived = had_arrived || me.check.is_none() && me.standing != Standing::Missing;
            (had_arrived, me.standing, me.passage.clone(), me.check.clone())
        };
        match (passage, check) {
            _ if standing == Standing::Missing => this.signals().passage_missing().emit(),
            (_, Some(check)) => Discologue::ask(&check, loaded),
            (Some(passage), None) if had_arrived => this.signals().options_changed().emit(&passage),
            (Some(passage), None) => this.signals().passage_arrived().emit(&passage),
            (None, None) => unreachable!("it's at something"),
        }
    }

    /// After values, results or Check Locks changed, which can change what's available. The game hears of it
    /// later, in `announce_update`.
    pub fn update(&mut self) {
        // What's asked stays asked, and what it leaves no longer matters.
        if matches!(self.phase, Phase::Leaving | Phase::Over) || self.check.is_some() {
            return;
        }
        let before = self.passage.clone();
        self.refresh();
        let is_same = match (&before, &self.passage) {
            (Some(before), Some(now)) => now.bind().offers_the_same_as(&before.bind()),
            (before, now) => before.is_none() && now.is_none(),
        };
        if is_same {
            self.passage = before;
        } else if self.phase == Phase::Paused {
            self.phase = Phase::Updated;
        }
    }

    /// Unless the game did something with this run since, when it heard of another.
    pub fn announce_update(this: &mut Gd<Self>) {
        let is_news = this.bind().phase == Phase::Updated;
        if is_news {
            Self::announce(this, false);
        }
    }

    fn refresh(&mut self) {
        let run = self.to_gd();
        (self.standing, self.passage, self.check) = Discologue::singleton().bind_mut().with_values(|game, values| {
            let look = look(&self.content, &self.at, game, values);
            // Until it's there, they lead to what's next.
            let led_here: &[CheckResult] = match look.standing {
                Standing::Leaving | Standing::Waiting | Standing::Missing => &[],
                _ => &self.at.led_here,
            };
            let results = led_here.iter().filter_map(|result| {
                let check = Asked::find(&self.content, &result.check_id, game)?;
                Some(DiscoCheck::new(&check, Some(result.succeeded), run.clone()))
            });
            let is_something = look.line.is_some() || look.options_id.is_some();
            let passage = is_something.then(|| DiscoPassage::new(&look, results.collect(), game, &run));
            (look.standing, passage, look.asked.map(|asked| DiscoCheck::new(&asked, None, run.clone())))
        });
    }
}

const WAITING: &str = "The Conversation waits for a Check. Call answer() on the run's check first.";
const OVER: &str = "The Conversation has ended.";

fn refuse(reason: &str) -> bool {
    push_error(&[reason.to_variant()]);
    false
}
