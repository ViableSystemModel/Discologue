use std::sync::{Arc, Mutex};

use discologue_rules::{Conversation, SharedDefinitions};
use godot::classes::file_access::ModeFlags;
use godot::classes::resource_loader::CacheMode;
use godot::classes::{FileAccess, IResourceFormatLoader, ResourceLoader};
use godot::global::{Error, push_error};
use godot::prelude::*;

pub const EXTENSION: &str = "disco";

/// A Conversation from a `.disco` file. Drag the file onto a property of this type, or use
/// `load()`, and give it to `Discologue.start()`.
#[derive(GodotClass)]
#[class(tool, init, base=Resource)]
pub struct DiscoConversation {
    /// None when it wasn't loaded from a file.
    pub content: Option<Arc<Conversation>>,
    /// What game code calls it.
    #[var(get, no_set)]
    identifier: PhantomVar<GString>,
    #[var(get, no_set)]
    title: PhantomVar<GString>,
}

#[godot_api]
impl DiscoConversation {
    #[func]
    fn get_identifier(&self) -> GString {
        self.content.as_ref().map(|content| content.identifier.as_str().into()).unwrap_or_default()
    }

    #[func]
    fn get_title(&self) -> GString {
        self.content.as_ref().map(|content| content.title.as_str().into()).unwrap_or_default()
    }
}

/// Fails with a message that says which file it is.
pub fn read(path: &GString) -> Result<Conversation, String> {
    read_as(path, Conversation::from_json)
}

/// What the Game's Conversations share. None when it was never Pulled, as exported files have their
/// own.
pub fn read_shared() -> Result<Option<SharedDefinitions>, String> {
    let path = GString::from(&format!("{FOLDER}game.json"));
    if FileAccess::file_exists(&path) { read_as(&path, SharedDefinitions::from_json).map(Some) } else { Ok(None) }
}

fn read_as<Content>(path: &GString, parse: impl FnOnce(&str) -> Result<Content, String>) -> Result<Content, String> {
    let file = FileAccess::open(path, ModeFlags::READ).ok_or_else(|| format!("{path}: can't be opened."))?;
    parse(&file.get_as_text().to_string()).map_err(|error| format!("{path}: {error}"))
}

/// Lets Godot treat `.disco` files as resources.
#[derive(GodotClass)]
#[class(tool, init, internal, base=ResourceFormatLoader)]
struct DiscoLoader {}

#[godot_api]
impl IResourceFormatLoader for DiscoLoader {
    fn get_recognized_extensions(&self) -> PackedStringArray {
        PackedStringArray::from(&[EXTENSION.into()])
    }

    fn handles_type(&self, kind: StringName) -> bool {
        kind == "Resource" || kind == "DiscoConversation"
    }

    fn get_resource_type(&self, path: GString) -> GString {
        if path.get_extension().to_lower() == EXTENSION { "DiscoConversation".into() } else { GString::new() }
    }

    fn load(&self, path: GString, _original_path: GString, _use_sub_threads: bool, _cache_mode: i32) -> Variant {
        match read(&path) {
            Ok(content) => {
                let mut resource = DiscoConversation::new_gd();
                resource.bind_mut().content = Some(Arc::new(content));
                resource.to_variant()
            }
            Err(error) => {
                push_error(&[error.to_variant()]);
                Error::ERR_FILE_CORRUPT.to_variant()
            }
        }
    }
}

static LOADER: Mutex<Option<InstanceId>> = Mutex::new(None);

pub fn register_loader() {
    let loader = DiscoLoader::new_gd();
    *LOADER.lock().unwrap() = Some(loader.instance_id());
    ResourceLoader::singleton().add_resource_format_loader(&loader);
}

pub fn unregister_loader() {
    if let Some(loader) = LOADER.lock().unwrap().take() {
        ResourceLoader::singleton().remove_resource_format_loader(&Gd::<DiscoLoader>::from_instance_id(loader));
    }
}

/// Every Conversation file in the folder that Conversations are kept in, and in those within it.
pub fn files() -> Vec<GString> {
    let (mut found, mut folders) = (vec![], vec![FOLDER.to_string()]);
    while let Some(folder) = folders.pop() {
        for name in ResourceLoader::singleton().list_directory(&folder).as_slice() {
            let path = format!("{folder}{name}");
            if path.ends_with('/') {
                folders.push(path);
            } else if name.get_extension().to_lower() == EXTENSION {
                found.push(path.as_str().into());
            }
        }
    }
    found.sort();
    found
}

pub const FOLDER: &str = "res://discologue/";

pub fn load(path: &GString) -> Option<Gd<DiscoConversation>> {
    ResourceLoader::singleton().load_ex(path).cache_mode(CacheMode::REUSE).done()?.try_cast().ok()
}
