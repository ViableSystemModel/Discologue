# Playing Conversations in Godot

The plugin plays Conversations and keeps the values of State Variables. It has no interface of its own: the game shows Passages and Response Options however it likes. It needs Godot 4.5 or later. ADR-0005 says why it works this way, and `GLOSSARY.md` what the words mean.

## Installing it

```sh
./discocli godot-install <project folder>
```

This builds the plugin and copies it to `addons/discologue` in the project. For now that's only for the system it's built on.

Conversations go in a folder called `discologue` in the project, as `.disco` files. Until the plugin can Pull them, use Export in the editor. When these files change, the plugin writes `discologue/disco_state.gd` again, which has a constant for each State Variable. An exported game contains the `.disco` files unless its export settings leave out resources that no scene uses.

## Playing one

```gdscript
@export var conversation: DiscoConversation  # Drag a .disco file here.

func talk() -> void:
	var run := Discologue.start(conversation)
	run.passage_arrived.connect(show_passage)
	run.options_changed.connect(show_passage)
	run.ended.connect(hide)

func show_passage(passage: DiscoPassage) -> void:
	print(passage.voice.name if passage.voice else "", ": ", passage.text)
	for option in passage.options:
		print(option.text, " (locked)" if option.is_locked else "")
```

The first Passage arrives at the end of the frame, so there's time to connect. The Conversation then waits until the game calls one of these:

- `run.choose(option.id)` selects a Response Option.
- `run.end()` ends it. A Passage with `is_last` has no Response Options, and the Conversation goes on until the game calls this.
- `run.go_to(passage_id)` goes straight to a Passage.

Some things an interface should expect:

- `passage.voice` is null when the writer hasn't picked one.
- `option.text` is empty when there's nothing to say, only a way to continue.
- With `passage.is_stuck`, nothing can be chosen until a State Variable changes, and the game decides what to do.
- `run.passage_missing` is emitted instead of `passage_arrived` when the Passage was deleted. The game can end the Conversation or go elsewhere.

An interface that isn't what starts the Conversations can use `Discologue.conversation_started`, which gives the `run`.

## State Variables and Signals

```gdscript
Discologue.set_value(DiscoState.Voices.guard1.TRUST, 3)
Discologue.get_value(DiscoState.Game.DAYS_LEFT)
Discologue.value_changed.connect(func(id, value): ...)
Discologue.signal_emitted.connect(func(signal_name, fields, run): ...)
```

Numbers are always floats. `set_value` returns false, and changes nothing, when the State Variable can't have the value.

When something is chosen, its State Mutations apply first, then its Signals reach the game, and only then does the next Passage arrive. So a game can do a skill check when it gets a Signal, and set a State Variable that the Response Options of the next Passage depend on. The functions connected to `signal_emitted` have to do that right away, as the Passage doesn't wait for an `await`.

A name that Godot doesn't allow gets a `_` at the end, such as `DiscoState.Voices.self_`.

## Saved games

`Discologue.save_data()` gives a Dictionary with every value and where each Conversation is, for the game to put in its own file. `Discologue.load_data(data)` goes back to that, and starts those Conversations again through `conversation_started`. `Discologue.reset()` is for a new playthrough. What was said so far isn't part of it: an interface that shows it has to save it.

## Working on the plugin

`discologue-rules` decides how Conversations play and knows nothing of Godot. `discologue-client` is the plugin, and `godot` a project that tests it:

```sh
GODOT=~/path/to/godot ./discocli check-godot
```

Tests of what the plugin refuses print errors on purpose. What counts is the last line.
