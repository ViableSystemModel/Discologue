import { ExpectedError, report } from "../errors/errors";

/**
 * What the SDK says when it can't read or use something the server sent, such as with outdated
 * bindings. It has nothing better to go by: the class isn't exported, and other errors have a cause too.
 */
const UNREADABLE = "Invalid server message";

/** Tries again at least every few seconds. */
export const RECONNECT = { minDelayMs: 500, maxDelayMs: 5000 };

/** For when the SDK won't try to reconnect. */
export const lostForGood = (error: Error | undefined) =>
  `The connection was lost${error ? ` (${error.message})` : ""}. Reload the page to go on.`;

/** For when the first connection failed, which the SDK doesn't try again. */
export const neverConnected = (error: Error) => `SpacetimeDB connection failed: ${error.message}. Reload the page to try again.`;

/** Reports why the connection broke if that's a bug, and only logs it if it's something like being offline. */
export function reportConnection(error: Error | undefined) {
  report(error?.message === UNREADABLE ? error : new ExpectedError("The connection to SpacetimeDB failed.", { cause: error }));
}
