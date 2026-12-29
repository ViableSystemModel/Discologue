use godot::classes::file_access::ModeFlags;
use godot::classes::editor_plugin::DockSlot;
use godot::classes::{ClassDb, DirAccess, EditorInterface, EditorPlugin, FileAccess, IEditorPlugin};
use godot::global::push_error;
use godot::prelude::*;

use crate::constants;
use crate::conversation::{self, FOLDER};
use crate::panel::DiscoPanel;

/// Keeps `DiscoState` up to date with the Conversations, and has the panel that Pulls them.
#[derive(GodotClass)]
#[class(tool, init, internal, base=EditorPlugin)]
struct DiscoEditorPlugin {
    panel: Option<Gd<DiscoPanel>>,
    base: Base<EditorPlugin>,
}

#[godot_api]
impl IEditorPlugin for DiscoEditorPlugin {
    fn enter_tree(&mut self) {
        let mut panel = DiscoPanel::new_alloc();
        // What its tab says.
        panel.set_name("Discologue");
        self.base_mut().add_control_to_dock(DockSlot::RIGHT_UL, &panel);
        self.panel = Some(panel);
        if let Some(mut files) = EditorInterface::singleton().get_resource_filesystem() {
            let update = self.base().callable("update_constants");
            files.connect("filesystem_changed", &update);
            // The other one misses files whose text changed. This comes each time Godot has looked for
            // changes, whatever it says about them.
            files.connect("sources_changed", &update.unbind(1));
        }
    }

    fn exit_tree(&mut self) {
        if let Some(panel) = self.panel.take() {
            self.base_mut().remove_control_from_docks(&panel);
            panel.free();
        }
    }
}

#[godot_api]
impl DiscoEditorPlugin {
    #[func]
    fn update_constants(&self) {
        update_constants();
        // The project may have got another Game, such as from git.
        // Later, as it may be the panel that made Godot look.
        if let Some(mut panel) = self.panel.clone() {
            panel.call_deferred("show_state", &[]);
        }
    }
}

fn update_constants() {
    let shared = match conversation::read_shared() {
        Ok(shared) => shared,
        Err(error) => return push_error(&[error.to_variant()]),
    };
    let mut conversations = vec![];
    for file in conversation::files() {
        match conversation::read(&file) {
            Ok(conversation) => conversations.push(conversation),
            // Constants that aren't there would break the project's own scripts.
            Err(error) => return push_error(&[error.to_variant()]),
        }
    }
    let path = format!("{FOLDER}disco_state.gd");
    // Someone who has the plugin but no Conversations doesn't need it.
    if conversations.is_empty() && shared.is_none() && !FileAccess::file_exists(&path) {
        return;
    }
    let script = constants::script(shared.as_ref(), &conversations, is_reserved);
    if FileAccess::get_file_as_string(&path).to_string() == script {
        return;
    }
    let _ = DirAccess::make_dir_recursive_absolute(FOLDER);
    let Some(mut file) = FileAccess::open(&path, ModeFlags::WRITE) else {
        return push_error(&[format!("{path}: can't be written.").to_variant()]);
    };
    file.store_string(&script);
    file.close();
    if let Some(mut files) = EditorInterface::singleton().get_resource_filesystem() {
        files.update_file(&path);
    }
}

fn is_reserved(name: &str) -> bool {
    // A constant can't be called like a class, a built-in type, or something every object has.
    let class_db = ClassDb::singleton();
    class_db.class_exists(name)
        || class_db.class_has_integer_constant("Object", name)
        || (0..VariantType::MAX.ord()).any(|kind| godot::global::type_string(kind as i64) == name)
}
