//! The Discologue plugin for Godot, which plays Conversations. How they play is up to
//! `discologue-rules`; this gives a game a way to use that.

mod check;
#[cfg(feature = "editor")]
mod constants;
mod conversation;
mod discologue;
#[cfg(feature = "editor")]
mod editor;
#[cfg(feature = "editor")]
mod panel;
mod passage;
mod run;
mod variant;

use godot::init::InitStage;
use godot::prelude::*;

use crate::discologue::Discologue;

struct DiscologueExtension;

#[gdextension]
unsafe impl ExtensionLibrary for DiscologueExtension {
    fn on_stage_init(stage: InitStage) {
        if stage == InitStage::Scene {
            conversation::register_loader();
        }
    }

    fn on_stage_deinit(stage: InitStage) {
        match stage {
            // Later, Godot would complain that resources are still in use.
            InitStage::MainLoop => Discologue::forget(&mut Discologue::singleton()),
            InitStage::Scene => conversation::unregister_loader(),
            _ => {}
        }
    }
}
