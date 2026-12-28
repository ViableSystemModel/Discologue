import type { DbConnection } from "../spacetime_bindings";

/** How someone wants other Developers to see them. */
export type Profile = { displayName?: string; imageUrl?: string };

/** Tells the server, which passes it on in cursors and member lists. */
export function sendProfile(conn: DbConnection, profile: Profile) {
  void conn.reducers
    .setProfile({ displayName: profile.displayName, imageUrl: profile.imageUrl })
    .catch((error: unknown) => console.warn("Could not update your name:", error));
}
