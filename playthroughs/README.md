# Playthroughs

These files say how a Conversation has to play: which Response Options are available, what choosing one changes, what Skill Checks do, and when the Conversation ends. The editor's playtest is tested against them (`discologue-editor/src/playtest/playthroughs.test.ts`), and so are the rules the Godot plugin uses (`discologue-rules/tests/playthroughs.rs`) and the plugin itself (`godot/tests/playthroughs.gd`).

Each file has a `scene`, in the format the editor exports, and `playthroughs` with a name and steps. Each playthrough begins as a new one, with nothing carried over from the one before.

## Steps

| `do` | With | Meaning |
| --- | --- | --- |
| `start` | | A new playthrough: every value at its default, at the Entry Point. |
| `startAgain` | | The Conversation starts again in the same playthrough. |
| `startAt` | `passage` | Goes straight to a Passage. Values stay as they are, and a Skill Check that was waited for is forgotten. A game can't do that with `go_to` in Godot, only by loading. |
| `choose` | `option` | Selects a Response Option. |
| `set` | `variable`, `value` | The game changes a State Variable by itself. |
| `answer` | `check`, `succeeded` | The game says how a Skill Check went. |
| `reload` | | The game is saved, and then loaded again. |

## What to expect

Anything a step doesn't mention isn't checked by it.

| Field | Meaning |
| --- | --- |
| `standing` | `open`: waits for a choice. `waiting`: waits for the game to answer a Skill Check. `stuck`: every Response Option is unavailable, so the Conversation stays paused and the game decides. `ended`: the last choice ended it, or the Passage has no Response Options. `missing`: the Passage doesn't exist. |
| `passage` | The id of the current Passage, or `null` after something that ended the Conversation. While it waits for a Skill Check, that's still the Passage where it was chosen. |
| `reachedBy` | The `check` that led to the current Passage and whether it `succeeded`, or `null` when none did. |
| `asks` | What the game is told of the Skill Check that the Conversation waits for: `check` is its id, `skill` that of a Voice, and then its `name` and `difficulty`. `null` when it doesn't wait. |
| `available` | The ids of the Response Options that can be chosen, in order. |
| `locked` | The ids of those that can't be chosen but are shown to the player, in order. |
| `hidden` | The ids of those that can't be chosen and that the player doesn't see, in order. |
| `values` | Values by State Variable id. State Variables that aren't mentioned aren't checked. |
| `results` | The latest result by Skill Check id: `true` when it succeeded, `false` when it failed, and `null` when it was never attempted. Those that aren't mentioned aren't checked. |
| `emits` | The Signals this step emits, in order. |
| `refused` | The step isn't possible, and changes nothing. `unavailable`: the Condition isn't met or the Skill Check is unfinished, whether the Response Option is locked or hidden. `absent`: the current Passage doesn't have the Response Option. `waiting`: nothing can be chosen while it waits for a Skill Check. `unasked`: it isn't waiting for this Skill Check. `value`: the State Variable can't have this value. |

Numbers are 64-bit floating point. Text is compared without regard to upper and lower case.
