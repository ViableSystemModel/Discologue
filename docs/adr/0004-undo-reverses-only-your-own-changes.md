# Undo reverses only your own changes

Several **Developers** edit a **Conversation** at once, and every change is saved as it is made. Undo takes back only what the person themselves did, one step at a time. If someone else has changed the same thing since, that step is skipped with a note saying who. The alternative, going back to an earlier picture of the whole scene, would silently throw away what everyone else did in the meantime.

This is why an editor never sends the server a scene. It sends the individual edits that were made, each setting one thing to a value, and the server makes all of them or none. For anything but text, the last edit of a thing wins. Text in a **Passage** or **Response Option** is merged instead (Yjs), since two people often write in the same one. What the screen shows is always the server's state plus the person's own edits that haven't arrived yet.

The editor picks the ids of new Passages and Response Options, as long random numbers, and the server doesn't number them. A new Passage can then be shown, linked to, and edited before the server has answered. It also makes every edit safe to send twice, which matters after a lost connection, when the editor can't tell whether its last edits arrived.

The cost is that Passages and Response Options are never really removed, only marked as deleted: undoing a deletion has to bring back what was there, including what others wrote. A person's history lasts until they close the page.
