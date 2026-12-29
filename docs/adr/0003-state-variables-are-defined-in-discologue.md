# State Variables are defined in Discologue

**Developers** define **State Variables** in Discologue: their name, type, default, and what they belong to. The running game holds their current values. This is the opposite of **Signal Hooks**, whose source of truth is the game's source code (ADR-0001), and the difference is on purpose.

A Signal Hook is only useful once a programmer has written code that handles it, so the code has to come first. A State Variable is useful as soon as a **Condition** or **State Mutation** mentions it, with no code at all. Sourcing them from the game would mean a writer needs a programmer whenever dialogue should remember something, which is the coordination ADR-0001 set out to avoid.

The cost is that game code reading a State Variable depends on something defined outside its own source. Conditions and State Mutations point at a State Variable itself and not at its name, so renaming one is safe within Discologue. Game code refers to one through a constant that holds its id (ADR-0005).
