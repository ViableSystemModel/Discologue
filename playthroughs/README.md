# Playthroughs

These files say how a Conversation has to play: which Response Options are available, what choosing one changes, what Checks do, and when the Conversation ends. The rules for playing are tested against them (`discologue-rules/tests/playthroughs.rs`), and so are the two that use those: the editor's playtest (`discologue-editor/src/playtest/playthroughs.test.ts`) and the Godot plugin (`godot/tests/playthroughs.gd`).

Each file has a `scene`, in the format the editor exports, and `playthroughs` with a name and steps. Each playthrough begins as a new one, with nothing carried over from the one before. The plugin reads all files as Conversations of one Game, so a Voice or State Variable that's in several files has to be the same in each.

## Steps

| `do` | With | Meaning |
| --- | --- | --- |
| `start` | | A new playthrough: every value at its default. It begins with the first Opening that can be used, or else at the Entry Point. |
| `startAgain` | | The Conversation starts again in the same playthrough, which decides anew how it begins. |
| `startAt` | `passage` | Goes straight to a Passage, whose own Check comes first as always. Values stay as they are, and a Check that was waited for is forgotten. While it waits for one, a game can't do that with `go_to` in Godot, only by loading. |
| `choose` | `option` | Selects a Response Option. |
| `proceed` | | The game goes on from a Passage whose text it has shown to the one that comes next without a choice. |
| `set` | `variable`, `value` | The game changes a State Variable by itself. |
| `answer` | `check`, `succeeded` | The game says how a Check went. |
| `lock`, `unlock` | `check` | The game gives a Check a Check Lock, or takes it away. The Check may be one that was deleted since. |
| `reload` | | The game is saved, and then loaded again. |
| `loadOld` | `passage` | The game loads a saved game from before there were Checks, which was at this Passage. Values stay as they are, and results and Check Locks are forgotten. |

## What to expect

Anything a step doesn't mention isn't checked by it.

| Field | Meaning |
| --- | --- |
| `standing` | `open`: waits for a choice. `continue`: another Passage comes next without a choice, because this one has no Response Options or its own Check succeeded and leads on. The game goes on with `proceed`. `waiting`: waits for the game to answer a Check. `stuck`: every Response Option is unavailable, so the Conversation stays paused and the game decides. `ended`: the last choice ended it, or the Passage has no Response Options and leads nowhere. `missing`: the Passage doesn't exist. |
| `passage` | The id of the current Passage, or `null` after something that ended the Conversation. A Passage only becomes that when it arrives, so while a Check comes before it, that's still the one before it, or `null` before the first. |
| `text` | The line that the current Passage has: that of the Alternate it arrived with, or its own. |
| `reachedBy` | The Checks that led from the Passage before to the current one, in order, each with its `check` and whether it `succeeded`. That can be an Active one, and then the own ones of Passages. Empty when none did, and until the Passage arrives. |
| `asks` | What the game is told of the Check that the Conversation waits for: `check` is its id, `voice` that of its Voice, or `null` when it has none or one that doesn't exist, and then its `name`, its `difficulty`, and whether it's `passive`. `null` when it doesn't wait. |
| `available` | The ids of the Response Options that can be chosen, in order. |
| `locked` | The ids of those that can't be chosen but are shown to the player, in order. |
| `hidden` | The ids of those that can't be chosen and that the player doesn't see, in order. |
| `values` | Values by State Variable id. State Variables that aren't mentioned aren't checked. |
| `results` | The latest result by Check id: `true` when it succeeded, `false` when it failed, and `null` when it was never attempted. Those that aren't mentioned aren't checked. |
| `checkLocks` | Whether each has a Check Lock, by Check id. Those that aren't mentioned aren't checked. |
| `emits` | The Signals this step emits, in order. |
| `refused` | The step isn't possible, and changes nothing. `unavailable`: the Condition isn't met, the Check has a Check Lock, or its Passive one failed, whether the Response Option is locked or hidden. `absent`: the current Passage doesn't have the Response Option. `waiting`: nothing can be chosen while it waits for a Check. `unasked`: it isn't waiting for this Check. `value`: the State Variable can't have this value. `notContinuing`: no Passage comes next without a choice, as `proceed` was used where the standing isn't `continue`. |

## Openings and Alternates

Both are tried in order, and the first whose Condition is met counts. One without a Condition is passed over, and so is an Opening that leads nowhere or to a Passage that doesn't exist. When none is left, the Conversation begins at its Entry Point, and a Passage has its own text.

How a Conversation begins is decided once, after State Variables with Auto-reset are back at their default. Which Alternate a Passage has is decided when it arrives, so after the Checks that come before it, and again at every visit. In between, it stays the same whatever changes, also in a saved game.

## Passive Checks

A Passage's own one comes before anything else, and then those of its Response Options in order, for as long as their Condition is met. Only then does the Passage arrive. When a later Check or the game changes a value, those that nobody attempted yet in this visit are looked at again, also after the Passage arrived. What's asked stays asked, even when its Condition isn't met anymore.

When a Passage's own one fails, the Passage never arrives, and the one that failure leads to is next. On the way from one Passage to the next, each one fails at most once: coming back to it ends the Conversation, as it could otherwise go round forever.

## Going on without a choice

A Passage without Response Options can have a `targetId` of its own: the Passage that comes next. It arrives with a standing of `continue`, and `proceed` goes on. When it has Response Options, that has no effect, also when all of them are unavailable. Without a `targetId`, the Conversation ends there.

Going on is a new way from one Passage to the next. So `reachedBy` is empty after it, unless the next one has a Check of its own, and a Check that failed on the way to the Passage before can be attempted again.

## Success targets

A Passage's own Check can also have a success target. When it succeeds, the Passage arrives and its text is shown, as always, with a standing of `continue`. Nothing can be chosen, and its Response Options aren't offered, even when it has some: the target wins. Then `proceed` goes on to the target, with that Check as what led there. When it fails, the Passage never arrives, as always, and the failure target is next, which is why the two are separate. Without a success target, the Passage arrives and goes on as it would without a Check.

## Check Locks

A Check with a Check Lock can't be attempted. The Response Option of an Active one is unavailable. A Passive one is passed over: the Response Option is unavailable, and a Passage's own goes the way of failure without anything being asked, changed or emitted. Its latest result stays. When a Passive one of a Response Option is unlocked while its Passage is there, it's attempted then, as when its Condition is met later. One that was attempted in this visit isn't attempted again, and stays as it went when it's locked or unlocked. What's asked still takes its answer, however it's locked.

On an answer, the result is recorded first. A Check that's Once Only can't be attempted again from then on, whatever the result, and whether or not it's unlocked. That isn't among `checkLocks`. Then come the State Mutations in order. Only then are Passive Checks looked at.

Results and Check Locks are kept when a Check is deleted. A Condition on a deleted one can't be worked out, so it's never met, not even negated. A State Mutation on one changes nothing.

Numbers are 64-bit floating point. Text is compared without regard to upper and lower case.
