import { Cause, Effect, Fiber, Layer, Logger, Schema } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { alsoLogTo, ExpectedError, guard, report, reportUncaught, startRuntime } from "./errors";
import { createPostHogLogger } from "./posthog";

const SITE = "https://discologue.example";
const TOKEN = "s3cret-token";
const TEXT = "The harbor sleeps.";

/** What was logged as an error. */
let errors: unknown[];
beforeEach(() => {
  errors = [];
  // The console has everything, which would only clutter the results.
  for (const method of ["log", "error", "group", "groupCollapsed", "groupEnd"] as const) vi.spyOn(console, method).mockImplementation(() => {});
  alsoLogTo(Logger.make(({ cause, logLevel }) => {
    if (logLevel === "Error") errors.push(...cause.reasons.map((reason) => Cause.squash(Cause.fromReasons([reason]))));
  }));
});
afterEach(() => {
  alsoLogTo(undefined);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Until everything that was left to run has ended and been reported. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

describe("work in Effect", () => {
  class Lost extends Schema.TaggedError<Lost>()("Lost", { name: Schema.String }) {}
  const lost = () => new Lost({ name: "Mara" });
  const broken = () => new TypeError(TEXT);

  it("reports a failure and a defect once, whoever hears of it first", async () => {
    const runtime = startRuntime(Layer.empty);
    const [failure, defect] = [lost(), broken()];
    guard(() => runtime.runSync(Effect.suspend(() => Effect.fail(failure))))();
    guard(() => runtime.runPromise(Effect.suspend(() => Effect.die(defect))))();
    await settle();
    expect(errors).toEqual([failure, defect]);
    expect(errors[0]).toBe(failure);
  });

  it("reports a failure and a defect once in work that's left to run", async () => {
    const runtime = startRuntime(Layer.empty);
    const [failure, defect, ofFork, ofDetached] = [lost(), broken(), lost(), broken()];
    runtime.runFork(Effect.fail(failure));
    runtime.runFork(Effect.sleep(1).pipe(Effect.andThen(Effect.die(defect))));
    await runtime.runPromise(Effect.gen(function* () {
      yield* Effect.forkDetach(Effect.die(ofDetached));
      yield* Effect.forkChild(Effect.fail(ofFork));
      yield* Effect.sleep(1);
    }));
    await settle();
    expect(errors).toHaveLength(4);
    expect(new Set(errors)).toEqual(new Set([failure, defect, ofFork, ofDetached]));
  });

  it("reports what services do by themselves", async () => {
    const defect = broken();
    startRuntime(Layer.effectDiscard(Effect.forkScoped(Effect.die(defect))));
    await settle();
    expect(errors).toEqual([defect]);
  });

  it("leaves what's handled, and what's stopped on purpose, alone", async () => {
    const runtime = startRuntime(Layer.empty);
    await runtime.runPromise(Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(Effect.fail(lost()));
      yield* Effect.ignore(Fiber.join(fiber));
      const slow = Effect.sleep(1).pipe(Effect.andThen(Effect.fail(lost())));
      yield* slow.pipe(Effect.timeout(1000), Effect.ignore);
      yield* Effect.forEach([1, 2], () => slow, { concurrency: 2 }).pipe(Effect.ignore);
    }));
    runtime.runFork(Effect.never);
    await runtime.dispose();
    await settle();
    expect(errors).toEqual([]);
  });

  it("reports an error that's logged with its Cause, and not again when it's thrown", async () => {
    const runtime = startRuntime(Layer.empty);
    const failure = lost();
    await runtime.runPromiseExit(Effect.sleep(1).pipe(
      Effect.andThen(Effect.fail(failure)),
      Effect.tapCause((cause) => Effect.logError("Saving failed", cause)),
    ));
    await settle();
    expect(errors).toEqual([failure]);
  });
});

describe("code called from outside Effect", () => {
  it("reports what's thrown in a callback, also after waiting, and lets the caller go on", async () => {
    const [now, later] = [new Error("now"), new Error("later")];
    guard(() => { throw now; })();
    guard(async () => {
      await settle();
      throw later;
    })();
    expect(errors).toEqual([now]);
    await settle();
    await settle();
    expect(errors).toEqual([now, later]);
  });

  it("only logs what's expected", () => {
    const refused = Object.assign(new Error("A Voice needs a name."), { name: "SenderError" });
    report(refused);
    report(new ExpectedError("The Conversation isn't open."));
    expect(errors).toEqual([]);
  });

  it("reports what nothing else caught", () => {
    const page = new EventTarget();
    reportUncaught(page as Window);
    const [thrown, rejected] = [new Error("thrown"), new Error("rejected")];
    page.dispatchEvent(Object.assign(new Event("error"), { error: thrown }));
    page.dispatchEvent(Object.assign(new Event("error"), { error: null }));
    page.dispatchEvent(Object.assign(new Event("unhandledrejection"), { reason: rejected }));
    expect(errors).toEqual([thrown, rejected]);
  });
});

describe("what leaves the browser", () => {
  const send = vi.fn((_url: URL, _request: RequestInit) => Promise.resolve(new Response()));
  beforeEach(() => {
    send.mockClear();
    vi.stubGlobal("fetch", send);
    vi.stubGlobal("location", new URL(`${SITE}/invites/${TOKEN}`));
    alsoLogTo(createPostHogLogger({ key: "phc_key", host: "https://posthog.example" }));
  });
  const sent = () => send.mock.calls.map(([, request]) => JSON.parse(request.body as string));
  const withStack = (error: Error, ...lines: string[]) => Object.assign(error, { stack: lines.join("\n") });

  it("is only what's on the list", () => {
    vi.stubGlobal("_posthogChunkIds", { [`Error\n    at ${SITE}/assets/app-1a_B.js:1:200\n    at ${SITE}/assets/other.js:9:9`]: "chunk-1" });
    const cause = withStack(new RangeError(TEXT), `RangeError: ${TEXT}`, `    at ${SITE}/assets/app-1a_B.js:5:6`);
    report(withStack(
      new TypeError(`Mara: ${TEXT}`, { cause }),
      `TypeError: Mara: ${TEXT}`,
      `    at Mara.say [as Mara] (${SITE}/assets/app-1a_B.js:3:40)`,
      `    at async Promise.all (index 0)`,
      `    at ${SITE}/invites/${TOKEN}:1:1282`,
      `    at https://clerk.example/${TOKEN}.js:1:2`,
      `    at show (${SITE}/assets/other.js?token=${TOKEN}:7:8)`,
    ));

    const place = { platform: "web:javascript", function: "?", in_app: true };
    const app = { ...place, filename: `${SITE}/assets/app-1a_B.js`, chunk_id: "chunk-1" };
    expect(sent()).toEqual([{
      api_key: "phc_key",
      event: "$exception",
      distinct_id: expect.stringMatching(/^[\da-f-]{36}$/),
      properties: {
        $exception_list: [
          { type: "TypeError", stacktrace: { type: "raw", frames: [
            { ...place, filename: `${SITE}/assets/other.js`, lineno: 7, colno: 8 },
            { ...app, lineno: 3, colno: 40 },
          ] } },
          { type: "RangeError", stacktrace: { type: "raw", frames: [{ ...app, lineno: 5, colno: 6 }] } },
        ],
        $exception_level: "error",
        $process_person_profile: false,
        $geoip_disable: true,
      },
    }]);
    const [url, request] = send.mock.calls[0];
    expect(String(url)).toBe("https://posthog.example/i/v0/e/");
    expect(request).toMatchObject({ referrerPolicy: "no-referrer", credentials: "omit" });
  });

  it("has nothing of a message that looks like a stack trace", () => {
    const message = `${TEXT}\n    at Mara (${SITE}/assets/TheKillerIsMara.js:1:2)`;
    report(withStack(new Error(message), `Error: ${message}`, `    at ${SITE}/assets/app.js:1:2`));
    expect(sent()[0].properties.$exception_list[0].stacktrace.frames).toHaveLength(1);
    expect(JSON.stringify(sent())).not.toMatch(/Mara|harbor/);
  });

  it("understands the stack traces of Firefox and Safari", () => {
    report(withStack(new Error("s"), `say@${SITE}/assets/app.js:3:40`, `@${SITE}/invites/${TOKEN}:1:2`, `${SITE}/assets/app.js:5:6`));
    expect(sent()[0].properties.$exception_list[0].stacktrace.frames).toMatchObject([{ lineno: 5, colno: 6 }, { lineno: 3, colno: 40 }]);
    expect(JSON.stringify(sent())).not.toContain(TOKEN);
  });

  it("has no names, whatever is thrown", () => {
    class VoiceMissing extends Schema.TaggedError<VoiceMissing>()("VoiceMissing", { name: Schema.String }) {}
    for (const thrown of ["Mara", { name: "Mara" }, { _tag: "Mara Venn" }, null, new VoiceMissing({ name: "Mara" }), Object.assign(new Error(), { name: "Mara" })]) {
      report(thrown);
    }
    expect(sent().map(({ properties }) => properties.$exception_list[0].type))
      .toEqual(["string", "object", "Error", "object", "VoiceMissing", "Error"]);
    expect(JSON.stringify(sent())).not.toContain("Mara");
  });

  it("stops repeating the same error after a while", () => {
    const again = (line: number) => report(withStack(new Error(), "Error", `    at ${SITE}/assets/app.js:${line}:1`));
    for (let time = 0; time < 20; time++) again(1);
    again(2);
    expect(send).toHaveBeenCalledTimes(6);
  });
});
