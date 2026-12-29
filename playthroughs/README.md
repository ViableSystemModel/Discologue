# Playthroughs

These files say how a Conversation has to play: which Response Options are available, what choosing one changes, and when the Conversation ends. The editor's playtest is tested against them (`discologue-editor/src/playtest/playthroughs.test.ts`), and so are the rules the Godot plugin uses (`discologue-rules/tests/playthroughs.rs`) and the plugin itself (`godot/tests/playthroughs.gd`).

Each file has a `scene`, in the format the editor exports, and `playthroughs` with a name and steps. Each playthrough begins as a new one, with nothing carried over from the one before.

## Steps

| `do` | With | Meaning |
| --- | --- | --- |
| `start` | | A new playthrough: every value at its default, at the Entry Point. |
| `startAgain` | | The Conversation starts again in the same playthrough. |
| `startAt` | `passage` | Goes straight to a Passage. Values stay as they are. |
| `choose` | `option` | Selects a Response Option. |
| `set` | `variable`, `value` | The game changes a State Variable by itself. |

## What to expect

Anything a step doesn't mention isn't checked by it.

| Field | Meaning |
| --- | --- |
| `standing` | `open`: waits for a choice. `stuck`: every Response Option is unavailable, so the Conversation stays paused and the game decides. `ended`: the last choice ended it, or the Passage has no Response Options. `missing`: the Passage doesn't exist. |
| `passage` | The id of the current Passage, or `null` after a choice that ended the Conversation. |
| `available` | The ids of the Response Options that can be chosen, in order. |
| `locked` | The ids of those that can't be chosen but are shown to the player, in order. |
| `hidden` | The ids of those that can't be chosen and that the player doesn't see, in order. |
| `values` | Values by State Variable id. State Variables that aren't mentioned aren't checked. |
| `emits` | The Signals this step emits, in order. |
| `refused` | The step isn't possible, and changes nothing. `unavailable`: the Condition isn't met, whether the Response Option is locked or hidden. `absent`: the current Passage doesn't have the Response Option. `value`: the State Variable can't have this value. |

Numbers are 64-bit floating point. Text is compared without regard to upper and lower case.
