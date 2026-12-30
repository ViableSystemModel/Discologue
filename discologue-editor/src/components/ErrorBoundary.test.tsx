// @vitest-environment happy-dom
import { render } from "@solidjs/web";
import { Logger } from "effect";
import { configureClientErrors, createSignal, flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { alsoLogTo, report } from "~/errors/errors";
import { ErrorBoundary } from "./ErrorBoundary";

afterEach(() => {
  alsoLogTo(undefined);
  configureClientErrors({});
  vi.restoreAllMocks();
});

it("shows a message and a way to reload when something can't be drawn", () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "groupCollapsed").mockImplementation(() => {});
  const reports: unknown[] = [];
  alsoLogTo(Logger.make((entry) => { reports.push(...entry.cause.reasons); }));
  configureClientErrors({ onError: report });
  const reload = vi.spyOn(window.location, "reload").mockImplementation(() => {});

  const [name, setName] = createSignal<string | undefined>("Mara");
  const dispose = render(() => <ErrorBoundary><p>{name()!.toUpperCase()}</p></ErrorBoundary>, document.body);
  flush();
  expect(document.body.textContent).toBe("MARA");

  setName(undefined);
  flush();
  expect(document.querySelector("[role=alert]")?.textContent).toContain("Something went wrong");
  expect(document.body.textContent).not.toContain("MARA");
  expect(reports).toMatchObject([{ defect: expect.any(TypeError) }]);

  document.querySelector("button")!.click();
  expect(reload).toHaveBeenCalledOnce();
  dispose();
});
