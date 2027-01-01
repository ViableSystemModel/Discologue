# Playthroughs

These files say how a Conversation has to play: which Response Options are available, where each kind of Node goes on, what Checks do, and when the Conversation ends. The rules for playing are tested against them (`discologue-rules/tests/playthroughs.rs`), and so are the two that use those: the editor's playtest (`discologue-editor/src/playtest/playthroughs.test.ts`) and the Godot plugin (`godot/tests/playthroughs.gd`).

Each file has a `scene`, in the format the editor exports, and `playthroughs` with a name and steps. Each playthrough begins as a new one, with nothing carried over from the one before. The plugin reads all files as Conversations of one Game, so a Voice or State Variable that's in several files has to be the same in each.

## Steps

| `do` | With | Meaning |
| --- | --- | --- |
| `start` | | A new playthrough: every value at its default. |
| `startAgain` | | The Conversation starts again in the same playthrough. |
| `startAt` | `node` | Goes straight to a Node. Values and the current line stay as they are, and a Check that was waited for is forgotten. While it waits for one, a game can't do that with `go_to` in Godot, only by loading. |
| `choose` | `option` | Selects a Response Option. |
| `proceed` | | The game goes on from a line that it has shown, when there's nothing to choose. |
| `set` | `variable`, `value` | The game changes a State Variable by itself. |
| `answer` | `check`, `succeeded` | The game says how a Check went. |
| `lock`, `unlock` | `check` | The game gives a Check a Check Lock, or takes it away. The Check may be one that was deleted since. |
| `reload` | | The game is saved, and then loaded again. |

## What to expect

Anything a step doesn't mention isn't checked by it.

| Field | Meaning |
| --- | --- |
| `standing` | `open`: waits for a choice. `continue`: there's only the line to read, and something comes after it. The game goes on with `proceed`. `waiting`: waits for the game to answer a Check. `stuck`: every Response Option is unavailable, so the Conversation stays paused and the game decides. `ended`: it ended, or nothing comes after the current line. `missing`: what it's at doesn't exist. |
| `passage` | The id of the Passage that arrived last, whose line the player still sees, or `null` before the first one and after something that ended the Conversation. |
| `text` | What that one says. |
| `options` | The id of the Options that can be chosen from now. |
| `reachedBy` | The Checks that were answered since the last Passage or Options before this, in order, each with its `check` and whether it `succeeded`. |
| `asks` | What the game is told of the Check that the Conversation waits for: `check` is its id, `voice` that of its Voice, or `null` when it has none or one that doesn't exist, and then its `code` and its `difficulty`. `null` when it doesn't wait. |
| `available` | The ids of the Response Options that can be chosen, in order. |
| `locked` | The ids of those that can't be chosen but are shown to the player, in order. |
| `hidden` | The ids of those that can't be chosen and that the player doesn't see, in order. |
| `values` | Values by State Variable id. State Variables that aren't mentioned aren't checked. |
| `results` | The latest result by Check id: `true` when it succeeded, `false` when it failed, and `null` when it was never attempted. Those that aren't mentioned aren't checked. |
| `checkLocks` | Whether each has a Check Lock, by Check id. Those that aren't mentioned aren't checked. |
| `visits` | How often each Sequence was reached, by its id. Those that aren't mentioned aren't checked. |
| `emits` | The Signals this step emits, in order. |
| `refused` | The step isn't possible, and changes nothing. `unavailable`: the Condition isn't met, or the Check that it leads to can't be attempted, whether the Response Option is locked or hidden. `absent`: there's no such Response Option to choose now. `waiting`: nothing can be chosen while it waits for a Check. `unasked`: it isn't waiting for this Check. `value`: the State Variable can't have this value. `notContinuing`: there's something to choose, or nothing comes next. |

## Going on

Every outlet leads to one Node, or ends the Conversation. From there it goes on by itself, through Branches, Sequences, Effects and Checks that can't be attempted, until it's at a Passage, Options or a Check that the game has to answer. When it comes back to one of those that it went through since the last Passage or Options, the Conversation ends, as it could otherwise go round forever. That includes Checks that were answered.

Options right after a Passage come along with it: the player gets the line and the choices at once. Anything in between, such as an Effect, makes that two steps: first the line, and after `proceed` the Options. These don't replace the line, so the last one that was said stays. The same goes for a Check.

- A **Branch** goes the way of the first case whose Condition is met when it's reached, or else the other way. A case without a Condition is passed over.
- A **Sequence** counts how often it was reached in the whole playthrough, and goes another way each time. After the last, it goes that way again, or begins from the first. One without turns ends the Conversation.
- An **Effect** applies its State Mutations in order, and then emits its Signals. The game gets those before anything else happens, so what it changes then counts for what comes after. These files can't describe that.

## Checks

On an answer, the result is recorded first. A Check that's Once Only can't be attempted again from then on, whatever the result, and whether or not it's unlocked. That isn't among `checkLocks`. One with a Check Lock can't be attempted either.

A Response Option that leads to a Check is unavailable while that can't be attempted. Effects on the way to it don't matter for that, except for those that lock or unlock it. When anything else leads to such a Check, it goes the way of failure, without anything being asked or recorded. What's asked still takes its answer, however it's locked.

Results and Check Locks are kept when a Check is deleted. A Condition on a deleted one can't be worked out, so it's never met, not even negated. A State Mutation on one changes nothing.

Numbers are 64-bit floating point. Text is compared without regard to upper and lower case.
