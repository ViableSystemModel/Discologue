import { ExpectedError, report } from "../errors/errors";

/**
 * What the SDK says when it can't read or use something the server sent, such as with outdated
 * bindings. It has nothing better to go by: the class isn't exported, and other errors have a cause too.
 */
const UNREADABLE = "Invalid server message";

/** Reports why the connection broke if that's a bug, and only logs it if it's something like being offline. */
export function reportConnection(error: Error | undefined) {
  report(error?.message === UNREADABLE ? error : new ExpectedError("The connection to SpacetimeDB failed.", { cause: error }));
}
