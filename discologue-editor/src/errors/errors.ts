import { Cause, Effect, Exit, type Fiber, Layer, Logger, LogLevel, ManagedRuntime, Predicate, Supervisor } from "effect";

/** Something that can go wrong in normal use, with a message for the person. Isn't reported. */
export class ExpectedError extends Error {}

/** What the SpacetimeDB SDK says when the server refuses something, or the connection is gone. */
const EXPECTED_FROM_SERVER = ["SenderError", "DisconnectedError", "UnknownCallResultError"];

const isExpected = (error: unknown) =>
  error instanceof ExpectedError || (error instanceof Error && EXPECTED_FROM_SERVER.includes(error.name));

const errorIn = (reason: Cause.Reason<unknown>) =>
  Cause.isFailReason(reason) ? reason.error : Cause.isDieReason(reason) ? reason.defect : undefined;

let destination: Logger.Logger<unknown, void> | undefined;
/**
 * Passes what's logged on to this logger too, from now on. Errors are what's logged at the level of
 * an error, with a Cause.
 */
export const alsoLogTo = (logger: Logger.Logger<unknown, void> | undefined) => { destination = logger; };

const toConsole = Logger.consolePretty();
/** The same error can come by several times: when Effect throws it, and when the page then catches it. */
const known = new WeakSet<object>();
/** Strings and such look the same each time, so only what comes by right after is taken for the same error. */
const justSeen = new Set<unknown>();
const MOMENT_MS = 100;

const isNews = (reason: Cause.Reason<unknown>) => {
  if (Cause.isInterruptReason(reason)) return false;
  const error = errorIn(reason);
  if (Predicate.isObjectKeyword(error)) {
    if (known.has(error)) return false;
    known.add(error);
    return true;
  }
  if (justSeen.has(error)) return false;
  justSeen.add(error);
  setTimeout(() => justSeen.delete(error), MOMENT_MS);
  return true;
};

/** So that one logger that fails doesn't keep the others from hearing of something. */
function pass(entry: Logger.Options<unknown>, logger: Logger.Logger<unknown, void>) {
  try {
    logger.log(entry);
  } catch (error) {
    console.error("A logger failed:", error);
  }
}

const loggers = new Set([Logger.make<unknown, void>((entry) => {
  if (entry.cause.reasons.length === 0 || LogLevel.isLessThan(entry.logLevel, "Error")) {
    pass(entry, toConsole);
    if (destination) pass(entry, destination);
    return;
  }
  const news = Cause.fromReasons(entry.cause.reasons.filter(isNews));
  // With a message, there's something new to read even when the error itself isn't.
  const hasMessage = !Array.isArray(entry.message) || entry.message.length > 0;
  if (hasMessage) pass(entry, toConsole);
  if (news.reasons.length === 0) return;
  if (!hasMessage) pass({ ...entry, cause: news }, toConsole);
  if (destination) pass({ ...entry, cause: news }, destination);
})]);

function reportCause(cause: Cause.Cause<unknown>) {
  const reasons = cause.reasons.filter((reason) => !Cause.isInterruptReason(reason));
  if (reasons.length === 0) return;
  const log = reasons.every((reason) => isExpected(errorIn(reason))) ? Effect.logWarning : Effect.logError;
  // Never throws, as this is where errors end up.
  Effect.runSyncExit(Effect.provideService(log(cause), Logger.CurrentLoggers, loggers));
}

/** Logs an error that was caught outside of Effect, and reports it unless it's expected. */
export const report = (error: unknown): void => reportCause(Cause.die(error));

/**
 * For what others call: callbacks, timers and event handlers. Reports what goes wrong in it, also
 * after waiting for something, and lets the caller go on.
 */
export const guard = <Args extends unknown[]>(work: (...args: Args) => unknown) => (...args: Args): void => {
  try {
    const result = work(...args);
    if (Predicate.isPromiseLike(result)) result.then(undefined, report);
  } catch (error) {
    report(error);
  }
};

/** The last resort: what nothing else caught. */
export function reportUncaught(page: Window) {
  page.addEventListener("error", (event) => {
    // Without one there's only a message, such as the harmless ones about ResizeObserver.
    if (event.error != null) report(event.error);
  });
  page.addEventListener("unhandledrejection", (event) => report(event.reason));
}

/**
 * Reports how work ended when nobody in Effect is waiting for it, as nobody would hear of it
 * otherwise. If someone is, a failure is theirs to handle, and it's reported if that fails too.
 * Defects are always reported: they're bugs, and a race that someone else wins drops them.
 */
function createWatcher(): Supervisor.Supervisor {
  const waits = new Map<Fiber.Fiber<unknown, unknown>, object>();
  const isAwaited = (fiber: Fiber.Fiber<unknown, unknown>) => [...waits.values()].some((on) =>
    on === fiber || (on instanceof Set && on.has(fiber)) || (Array.isArray(on) && on.includes(fiber)));
  return {
    onStart: () => {},
    onBlock: (fiber, on) => { if (on) waits.set(fiber, on); },
    onUnblock: (fiber) => { waits.delete(fiber); },
    onEnd: (fiber, exit) => {
      if (Exit.isSuccess(exit)) return;
      const lost = isAwaited(fiber) ? exit.cause.reasons.filter(Cause.isDieReason) : exit.cause.reasons;
      // Effect doesn't allow running anything from here.
      queueMicrotask(() => reportCause(Cause.fromReasons(lost)));
    },
  };
}

/**
 * Runs Effect services for code that isn't written with Effect, and reports what goes wrong in it:
 * every defect, and failures that nothing in Effect is waiting for. A failure on the losing side of
 * a race isn't reported, so log it there if it matters.
 */
export function startRuntime<Services, E>(services: Layer.Layer<Services, E>) {
  const reporting = Layer.mergeAll(
    Layer.succeed(Logger.CurrentLoggers, loggers),
    Supervisor.layer(createWatcher()),
  );
  const runtime = ManagedRuntime.make(Layer.provideMerge(services, reporting));
  // Only what runs once it's built is watched.
  runtime.runSync(Effect.void);
  return runtime;
}
