# Playing Conversations in Godot

The plugin plays Conversations and keeps the values of State Variables. It has no interface of its own: the game shows Passages and Response Options however it likes. It needs Godot 4.5 or later. ADR-0005 says why it works this way, and `GLOSSARY.md` what the words mean.

## Installing it

```sh
./discocli godot-install <project folder>
```

This builds the plugin and copies it to `addons/discologue` in the project. For now that's only for the system it's built on.

After an update, the plugin may say that a file is from an older version. Pull again, or export the Conversation again.

In the version where Conversations got Nodes of several kinds, this changed for scripts. Godot only notices most of it when they run:

- `run.passage` is null until the first Passage arrives, at the end of the frame in which the Conversation started. Use `passage_arrived`, which gives it.
- `options_changed` also comes when the Conversation got to other Response Options without anything new being said.
- `check.is_passive` is gone. There's one kind of Check.
- Saved games from before can't be loaded.

Since then, a game with [secret Checks](#secret-checks) has to look at `check.secret`.

## Getting the Conversations

The plugin adds a panel called Discologue to the Godot editor:

1. **Sign in** opens your browser. You stay signed in on this computer, for every project. That's kept with Godot's own settings, never in the project.
2. **Choose a Game** the first time. The project remembers it, for everyone who works on it.
3. **Pull** gets Latest the first time. The panel lists the Conversations that are new or changed.
4. After that, choose between [Latest and a Game Release](#latest-or-a-game-release) before you Pull.

A Pull writes to the folder `discologue` in the project. Commit it with the rest of the project, but don't edit it, as the next Pull overwrites what you did.

| File | What it has |
| --- | --- |
| `game.json` | Which Game it is, whether the project has Latest or a Game Release, the Game's Voices, and the State Variables that Conversations share |
| `conversations/<identifier>.disco` | A Conversation. You can move it to another folder inside `discologue`, and Pulls will find it there. |
| `portraits/` | The portraits of Voices |
| `disco_state.gd` | A constant with the id of each State Variable, Check, Conversation and Voice. The plugin writes it again when the other files change. |

### Latest or a Game Release

**Latest** is for working on the game. It has the Conversations you have Access to as they are now, without anyone making a release. All others come from the newest Team Release of the Team that owns them, and `game.json` lists which ones those are.

So people on different Teams get different things from Latest. When they share a project, it doesn't undo what others Pulled:

- Each `.disco` file says when its Conversation last changed. When that's later than what a Team released, or the file doesn't say, the file stays and the panel names it.
- `.disco` files of Conversations that you can't get stay too. The panel names them, because it can't tell a deleted Conversation from one you can't see. Delete the file yourself if you know it's gone.

A **Game Release** is for a finished game. Everyone gets the same from it, and later changes in Discologue never reach it. It replaces every file of its Conversations, also newer ones.

`.disco` files of Conversations that aren't in it stay at first, because scenes may refer to them. An exported game would have them too, so the panel lists them after the Pull, with a button that moves them to the trash.

The choice is kept in `game.json`, so whoever gets that file from git is on the same one. When there's a newer Game Release, the panel says so, but never switches by itself.

Everyone who Pulls into a project should have the same version of the plugin. One from before there were Game Releases always Pulls what you have Access to, and takes the choice out of `game.json`.

A single Conversation that was exported from Discologue works too, as a `.disco` file in the same folder. It has its own copy of what it shares, without portraits.

A finished game doesn't connect to Discologue. It contains these files unless its export settings leave out resources that no scene uses. The plugin is left out then too, and the game can't start. If you export selected scenes or resources only, add `addons/discologue/*.gdextension, discologue/*` to the filter for exporting other files.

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
	# Most lines have nothing to choose. Show a way to go on, which calls run.proceed().
	continue_button.visible = passage.is_continuing
	for option in passage.options:
		print(option.text, " (locked)" if option.is_locked else "")
```

The first Passage arrives at the end of the frame, so there's time to connect. `run.passage` is null until then. A writer can let a Conversation begin differently, such as for a first visit and a later one. That's decided by the values and results of Checks at the end of that frame, and doesn't change afterwards.

The Conversation then waits until the game calls one of these:

- `run.choose(option.id)` selects a Response Option.
- `run.proceed()` goes on from a Passage with `passage.is_continuing` to what comes next. Most lines are like that: there's nothing to choose yet.
- `run.end()` ends it. After a Passage with `is_last` comes nothing, and the Conversation goes on until the game calls this.
- `run.go_to(node_id)` goes straight to a Node, and on from there.

Of the Nodes in the editor, a game only notices three: a Passage arrives, Options come along with it or after it, and [a Check](#checks) has to be answered. The Conversation goes through the others by itself. Effects change [State Variables and send Signals](#state-variables-and-signals) on the way.

`passage_arrived` comes whenever something is said. When the Passage leads to Options, `passage.options` has them already, also when Branches, Sequences or Effects are in between. What those Effects change and send reaches the game just before the Passage does. Effects between two Passages, or after the last one, wait for `proceed()`.

Otherwise Options come later, with `options_changed`: after a Check that came after the Passage, or when a choice or a Check led to Options without anyone saying something. What was said last stays, so the game gets the same Passage again, with these options.

Some things an interface should expect:

- `passage.voice` is null when the writer hasn't picked one, and `passage.voice.portrait` when it has no portrait.
- `passage.id` and `passage.text` are empty when a Conversation begins with Options, before anyone said something.
- `option.text` is empty when there's nothing to say, only a way to continue.
- With `passage.is_stuck`, nothing can be chosen until a State Variable or a [Check Lock](#check-locks) changes, and the game decides what to do.
- With `passage.is_continuing`, there's nothing to choose, and the game calls `run.proceed()` when it's ready, such as when the player presses a key. It gives false, and changes nothing, when nothing comes next without a choice.
- `run.passage` is null while a Check comes before the first Passage.
- `run.passage_missing` is emitted when what comes next was deleted. The game can end the Conversation or go elsewhere.

An interface that isn't what starts the Conversations can use `Discologue.conversation_started`, which gives the `run`.

## State Variables and Signals

```gdscript
Discologue.set_value(DiscoState.Voices.guard1.TRUST, 3)
Discologue.get_value(DiscoState.Game.DAYS_LEFT)
Discologue.value_changed.connect(func(id, value): ...)
Discologue.signal_emitted.connect(func(signal_name, fields, run): ...)
```

Numbers are always floats. `set_value` returns false, and changes nothing, when the State Variable can't have the value.

When a Conversation gets to an Effect, its State Mutations apply first, then its Signals reach the game, and only then does the Conversation go on. So when it gets a Signal, a game can still set a State Variable that decides what comes next. The functions connected to `signal_emitted` have to do that right away, as the Conversation doesn't wait for an `await`. If the game calls `run.end()` or `run.go_to()` meanwhile, that happens at once, and the remaining Signals of that Effect still arrive after it.

`value_changed` gives the value that a State Variable has at that moment. When a function connected to it changes one that the game hasn't heard of yet, the game only hears of the new value.

After `Discologue.reset()` or `Discologue.load_data()`, no other Signals or values of the old playthrough arrive. But when several functions are connected to `signal_emitted` or `value_changed`, and one of them calls it, Godot still calls the others for the same Signal or value. To let all of them hear of everything first, use `Discologue.reset.call_deferred()`.

A name that Godot doesn't allow gets a `_` at the end, such as `DiscoState.Voices.self_`. Each Conversation and Voice also has its own id, such as `DiscoState.Voices.guard1.Id`, for [locking Checks](#check-locks).

## Checks

A Check has a difficulty, and leads somewhere on success and somewhere else on failure. It can also have a Voice, such as the skill that it takes. Whether the player succeeds is up to the game. It knows what the player is good at, what the difficulty means, and how to roll dice.

```gdscript
func _ready() -> void:
	Discologue.check_attempted.connect(decide)

func decide(check: DiscoCheck) -> void:
	var total := randi_range(1, 6) + randi_range(1, 6)
	if check.voice:
		total += skill_level(check.voice.identifier)
	await show_dice(total, check.difficulty)
	check.answer(total >= check.difficulty)
```

A game with Checks has to connect to `check_attempted`. If nothing does, the plugin prints an error and the Conversation keeps waiting.

`check.voice` is null when the writer gave the Check no Voice, which a new one doesn't have yet. `check.name` is the code that the Check has in the editor, and is always there.

The game gets `check_attempted` when the Conversation gets to a Check. It waits until the game calls `check.answer(true)` or `check.answer(false)`, right away or much later. Until then `run.check` is the Check, `run.passage` is still what was said last, and nothing can be chosen. What's asked stays asked, whatever changes meanwhile. Several Checks can follow each other, and one can come before the first Passage.

### Checks that the player chooses

When a Response Option leads to a Check, `option.check` is that one, also when there's an Effect on the way to it. Otherwise it's null. The game can show what the player is in for:

```gdscript
for option in passage.options:
	if option.check:
		print(option.check.voice.name if option.check.voice else option.check.name, " ", option.check.difficulty)
```

`option.check.succeeded` is null, as this attempt hasn't begun. [`get_check_result`](#answers-and-results) has how the last one went, and `is_check_locked` whether a [Check Lock](#check-locks) is why the Response Option can't be chosen. Only the Check that `check_attempted` gives can be answered.

Any other Check is attempted without the player asking for it. A game may want to show those differently, for example without dice. It can tell them apart by remembering `option.check.id` when the player chooses.

### Secret Checks

A writer can make a Check secret, for something that players should only hear of when it succeeds. The game still gets `check_attempted` and has to answer, but shouldn't show that:

```gdscript
func decide(check: DiscoCheck) -> void:
	var succeeded := roll(check)
	if not check.secret:
		await show_dice(check, succeeded)
	check.answer(succeeded)
```

The plugin keeps the rest quiet. A secret Check that failed isn't in `passage.checks`. A Response Option that leads to a secret one has no `option.check`, and can be chosen even while the Check can't be attempted, which then goes the way of failure. `get_check_result` and `is_check_locked` do know, as they're for the game.

Answer it right away. When a secret Check comes after a Passage, and failure leads on to Response Options or to the end, the game is asked before that Passage arrives. Once it has answered, `passage_arrived` comes with the Response Options as if there had been no Check, or with `is_continuing` when it succeeded and there's more to read. Meanwhile `run.passage` is already the new one, without options.

### What led to a Passage

`passage.checks` has the Checks that led there since the player last read or chose something, in order, without secret ones that failed. An interface can use it to show "Persuasion: Success". It's empty when none did.

```gdscript
for check in passage.checks:
	print(check.voice.name if check.voice else check.name, ": ", "Success" if check.succeeded else "Failure")
```

### Going round

Failure can lead round to a Check that was already answered, without anything to read or choose in between. The Conversation ends then, as it could go on forever otherwise. The editor points out such loops.

### Answers and results

Only the first answer to an attempt counts. `answer` returns false, and changes nothing, when the Conversation no longer waits for that attempt: it was answered already, the Conversation ended, or the player loaded a saved game while the dice were still rolling. While it waits, `run.end()` works, but `run.go_to()` doesn't.

The plugin remembers the latest result of each Check:

```gdscript
Discologue.get_check_result(DiscoState.Conversations.gate.Checks.FORCE_DOOR)  # true, false, or null if never attempted
```

`check.id` is the same as that constant, so a game can treat a particular one differently. If a writer changes its code, the name of the constant changes too, but not the id, so saved games keep working.

Writers can use the latest result in the Conditions of the same Conversation, without the game doing anything for it.

### Check Locks

A Check with a Check Lock can't be attempted. A Response Option that leads to it is locked or hidden meanwhile, as the writer chose. When the Conversation gets to it in any other way, it goes the way of failure, but without `check_attempted`. Nothing was attempted, so the latest result stays what it was.

`option.is_locked` is something else: the player sees that Response Option but can't choose it, for whichever reason.

A writer can also make a Check **Once Only**. As soon as the game has answered it, whether it succeeded or failed, it's locked for the rest of the playthrough, and nothing unlocks it.

Other locks come from two places:

- A writer's Effects can lock and unlock Checks of the same Conversation.
- The game can lock and unlock any of them, whether or not their Conversation is going on:

| To lock | To unlock | Which |
| --- | --- | --- |
| `Discologue.lock_check(id)` | `Discologue.unlock_check(id)` | One Check |
| `Discologue.lock_checks_of(voice_id)` | `Discologue.unlock_checks_of(voice_id)` | All with one Voice, in every Conversation of the project |
| `Discologue.lock_checks_in(conversation_id)` | `Discologue.unlock_checks_in(conversation_id)` | All in one Conversation |
| `Discologue.lock_all_checks()` | `Discologue.unlock_all_checks()` | All in every Conversation of the project |

They reach the Checks that the project's files have at that moment. A Conversation that a Pull left out, because you have no Access to it, isn't among them. Those that take an id print an error and return false when nothing has it.

For example, while the lights are out, nothing that takes Observation can be attempted:

```gdscript
func turn_lights_off() -> void:
	Discologue.lock_checks_of(DiscoState.Voices.observation.Id)

func turn_lights_on() -> void:
	Discologue.unlock_checks_of(DiscoState.Voices.observation.Id)
```

A Check is either locked or not, and the plugin doesn't remember who locked it. So `turn_lights_on` also unlocks one that a writer had locked. It doesn't give the player another attempt at a Once Only one. After locking several at once, a single one can be unlocked:

```gdscript
Discologue.lock_checks_in(DiscoState.Conversations.gate.Id)
Discologue.unlock_check(DiscoState.Conversations.gate.Checks.FORCE_DOOR)
Discologue.is_check_locked(DiscoState.Conversations.gate.Checks.FORCE_DOOR)  # false
```

What's on screen follows at once: the game gets `options_changed`. A Check that waits for its answer still takes it, also when it's locked meanwhile.

No signal says that a lock changed, whether Once Only, an Effect or the game did it. If the game shows locks somewhere else, such as in a journal, it can ask `is_check_locked` when it needs to know. When a writer's lock should be news to the game, the writer can add a Signal to the same Effect.

## Saved games

`Discologue.save_data()` gives a Dictionary with every value, the latest result of each Check, which ones are locked, how far Sequences are, and where each Conversation is, for the game to put in its own file. `Discologue.load_data(data)` goes back to that, and starts those Conversations again through `conversation_started`. `Discologue.reset()` is for a new playthrough: it ends every Conversation, also those that the game starts when it hears `ended`, puts the values back at their defaults, forgets the results, unlocks every Check, and lets Sequences begin again. If the game starts the same Conversation again whenever it ends, that second run stops without `ended`, as it would go on forever otherwise. An interface that stays open until then can close when `run.has_ended()`. What was said so far isn't part of it: an interface that shows it has to save it.

Saved games keep working when the Conversations change. A Check that's new in an update of the game isn't locked in them, even if the game had locked all others like it. When that matters, lock them again after `load_data`. When something that a saved game was at is gone, the game gets `passage_missing`.

A game can be saved while a Conversation waits for a Check. After loading, it gets `check_attempted` for it again instead of a Passage. `run.passage` is what was said last. What was already answered isn't asked again.

That happens at the end of the frame in which the game calls `load_data`. If what handles Checks may only connect later, for example because the game changes scenes after loading, it has to look for one that's already waiting:

```gdscript
func _ready() -> void:
	Discologue.check_attempted.connect(decide)
	for run in Discologue.get_runs():
		if run.check:
			decide(run.check)
```

This works at any time, also right after `load_data` or `start`: `run.check` stays null until the game was asked, so `decide` never gets the same Check twice.

## Working on the plugin

`discologue-rules` decides how Conversations play, and `discologue-pull` signs in and Pulls. Neither knows anything of Godot. The editor's playtest uses `discologue-rules` too, so after changing it, run `./discocli build-rules` and commit what that builds. `discologue-client` is the plugin. Its `editor` feature has everything that finished games leave out, including `discologue-pull`. `godot` is a project that tests it:

```sh
GODOT=~/path/to/godot ./discocli check-godot
```

Tests of what the plugin refuses print errors on purpose. What counts is the last line.

`check-live` Pulls from a throwaway server and compares the files with what the editor shows. With `GODOT` it also uses the panel, with a stand-in for signing in.

To use the panel with another server, start Godot with `DISCOLOGUE_URI`, `DISCOLOGUE_DATABASE`, `DISCOLOGUE_ISSUER` and `DISCOLOGUE_CLIENT_ID`.
