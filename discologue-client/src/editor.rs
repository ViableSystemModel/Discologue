use godot::classes::file_access::ModeFlags;
use godot::classes::{ClassDb, DirAccess, EditorInterface, EditorPlugin, FileAccess, IEditorPlugin};
use godot::global::push_error;
use godot::prelude::*;

use crate::constants;
use crate::conversation::{self, FOLDER};

/// Works only in the Godot editor. Keeps `DiscoState` up to date with the Conversations.
#[derive(GodotClass)]
#[class(tool, init, internal, base=EditorPlugin)]
struct DiscoEditorPlugin {
    base: Base<EditorPlugin>,
}

#[godot_api]
impl IEditorPlugin for DiscoEditorPlugin {
    fn enter_tree(&mut self) {
        if let Some(mut files) = EditorInterface::singleton().get_resource_filesystem() {
            let update = self.base().callable("update_constants");
            files.connect("filesystem_changed", &update);
            // The other one misses files whose text changed. This comes each time Godot has looked for
            // changes, whatever it says about them.
            files.connect("sources_changed", &update.unbind(1));
        }
    }
}

#[godot_api]
impl DiscoEditorPlugin {
    #[func]
    fn update_constants(&self) {
        update_constants();
    }
}

fn update_constants() {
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
    if conversations.is_empty() && !FileAccess::file_exists(&path) {
        return;
    }
    let script = constants::script(&conversations, is_reserved);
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
