use discologue_rules::Asked;
use godot::prelude::*;

use crate::passage::DiscoVoice;
use crate::run::DiscoRun;

/// A Check that can be attempted, or one attempt at it. The game decides how that goes.
#[derive(GodotClass)]
#[class(no_init, base=RefCounted)]
pub struct DiscoCheck {
    /// `DiscoState` has a constant for it.
    #[var(no_set)]
    id: GString,
    /// The code that it has in the editor. No other one in the Conversation has the same.
    #[var(no_set)]
    name: GString,
    /// Such as the skill that it takes. Null when the writer picked none, or when it's no longer in the
    /// project's files.
    #[var(no_set)]
    voice: Option<Gd<DiscoVoice>>,
    /// What it means is up to the game.
    #[var(no_set)]
    difficulty: f64,
    /// Players should hear nothing of it unless it succeeds. So don't show that it's attempted, and only
    /// show the result when it's a success.
    #[var(no_set)]
    secret: bool,
    #[var(no_set)]
    run: Gd<DiscoRun>,
    /// How this attempt went: true or false, and null until the game has answered.
    #[var(no_set)]
    succeeded: Variant,
}

#[godot_api]
impl DiscoCheck {
    /// Says how it went, right away or whenever the game is ready. The Conversation then goes on. Only
    /// the first answer counts: gives false, and changes nothing, when the Conversation no longer
    /// waits for this attempt.
    #[func(gd_self)]
    fn answer(this: Gd<Self>, succeeded: bool) -> bool {
        let run = this.bind().run.clone();
        DiscoRun::answer(run, this, succeeded)
    }
}

impl DiscoCheck {
    pub fn new(Asked { id, check, voice }: &Asked, succeeded: Option<bool>, run: Gd<DiscoRun>) -> Gd<Self> {
        Gd::from_object(DiscoCheck {
            id: (*id).into(),
            name: check.code.as_str().into(),
            voice: voice.map(DiscoVoice::new),
            difficulty: check.difficulty,
            secret: check.secret,
            run,
            succeeded: succeeded.map(|succeeded| succeeded.to_variant()).unwrap_or_default(),
        })
    }

    pub fn id(&self) -> String {
        self.id.to_string()
    }

    pub fn name(&self) -> String {
        self.name.to_string()
    }

    pub fn set_result(&mut self, succeeded: bool) {
        self.succeeded = succeeded.to_variant();
    }
}
