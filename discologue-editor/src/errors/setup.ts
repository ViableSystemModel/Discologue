import { configureServerErrors, isServer } from "@solidjs/web";
import { configureClientErrors } from "solid-js";
import { alsoLogTo, report, reportUncaught } from "./errors";
import { createPostHogLogger } from "./posthog";

/** Hears of what nothing else catches, and sends errors to PostHog if both settings are there. */
export function startReporting({ key, host }: { key?: string; host?: string }) {
  // What goes wrong while drawing, which an ErrorBoundary would otherwise keep to itself.
  if (isServer) {
    configureServerErrors({ onError: report });
    return;
  }
  configureClientErrors({ onError: report });
  reportUncaught(window);
  if (!key || !host) return;
  try {
    alsoLogTo(createPostHogLogger({ key, host }));
  } catch (error) {
    // The editor works without it.
    report(error);
  }
}
