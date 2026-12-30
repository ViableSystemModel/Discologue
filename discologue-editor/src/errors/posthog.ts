import { Cause, Logger, LogLevel } from "effect";
import { describe, framesIn } from "./describe";

/** An error that keeps coming back, such as at every move of the pointer, is only sent this often. */
const MAX_REPEATS = 5;

/**
 * Sends logged errors to PostHog. That isn't done with its own library, so that this is all that
 * leaves the browser: there's nothing to turn off, and nothing that a new version could add.
 */
export function createPostHogLogger(to: { key: string; host: string }) {
  // Only says which errors came from the same visit. Nobody can be recognized by it.
  const visit = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
  const address = new URL("/i/v0/e/", to.host);
  const sent = new Map<string, number>();

  const send = (error: unknown) => {
    const chunks = readChunkIds();
    const exceptions = describe(error).map(({ type, frames }) => ({
      type,
      ...(frames.length > 0 && {
        stacktrace: {
          type: "raw",
          // PostHog wants the last call at the end.
          frames: [...frames].reverse().map(({ file, line, column }) => ({
            platform: "web:javascript", function: "?", filename: file, lineno: line, colno: column, in_app: true,
            chunk_id: chunks.get(file),
          })),
        },
      }),
    }));

    const kind = JSON.stringify(exceptions);
    const times = sent.get(kind) ?? 0;
    if (times >= MAX_REPEATS) return;
    sent.set(kind, times + 1);

    void fetch(address, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        api_key: to.key,
        event: "$exception",
        distinct_id: visit,
        properties: {
          $exception_list: exceptions,
          $exception_level: "error",
          $process_person_profile: false,
          $geoip_disable: true,
        },
      }),
      // Also when the page is being closed.
      keepalive: true,
      credentials: "omit",
      referrerPolicy: "no-referrer",
    }).catch(() => {
      // Offline, or blocked by an extension. The console has it.
    });
  };

  return Logger.make<unknown, void>(({ cause, logLevel }) => {
    if (LogLevel.isLessThan(logLevel, "Error")) return;
    for (const reason of cause.reasons) {
      if (Cause.isFailReason(reason)) send(reason.error);
      else if (Cause.isDieReason(reason)) send(reason.defect);
    }
  });
}

/**
 * What each file of the app is called in PostHog, for finding its source map. When these are
 * uploaded, the build makes each file note its id here, by a stack trace that begins in it.
 */
function readChunkIds(): Map<string, string> {
  const noted = (globalThis as { _posthogChunkIds?: Record<string, string> })._posthogChunkIds ?? {};
  return new Map(Object.entries(noted).flatMap(([stack, id]) => framesIn(stack).slice(0, 1).map(({ file }) => [file, id] as const)));
}
