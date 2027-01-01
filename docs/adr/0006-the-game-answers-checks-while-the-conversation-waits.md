# The game answers Checks while the Conversation waits

A **Check** is written in Discologue, with its difficulty and what follows success and failure. When one is attempted, the **Conversation** waits until the game says how it went. The game does the rolling, and works out any bonuses and the chance of success. This keeps game-specific checks in the game (ADR-0001), and leaves it time for an animation.

Until now, a check was put together from a **Signal** and a **State Variable** (ADR-0005). The game had to answer within the Signal's handler, as the next **Passage** didn't wait, and nobody could see in Discologue that it was a check. Letting Discologue roll was the alternative. Every game would then have had to use its idea of skills and dice.

**There is no new kind of node.** A Check belongs to a **Response Option** or a Passage, also when it is **Passive**. Conversations stay graphs of Passages, and don't turn into a visual programming language. Only the start has since become a card of its own (ADR-0008).

**It's a Check, and not a Skill Check, and needn't have a Voice.** Not every game has skills. Those that do can make each one a **Voice** and give a Check that Voice. Others tell their Checks apart by name.

**Results and Check Locks are part of the running game's values**, next to those of State Variables, and are saved with them. **Conditions** can use the results, and **State Mutations** can lock and unlock. Both reach only the Checks of their own Conversation, because writers may have no **Access** to others. A State Variable carries a result further.

The cost is that a Conversation with Checks can't go on in a game that doesn't answer them, and that the playtest can't say how likely a result is. There, the writer picks it.
