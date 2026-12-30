# Error reporting

When something goes wrong in someone's browser, the editor logs it to the console and reports it to PostHog. Without the settings below, it's only logged. Errors on the web server are only logged, where the site is hosted.

## Setting it up

The PostHog project is in the US region, with project id `856349`. Two keys are needed:

1. **The project token** starts with `phc_` and is in the [project's settings](https://us.posthog.com/settings/project). It can only be used to send things, and everyone who opens the site can see it.
2. **A key for uploading source maps**, which make the reports readable. It's best made for a [service account](https://us.posthog.com/settings/organization-service-accounts), which an admin of the organization can add. A [personal API key](https://us.posthog.com/settings/user-api-keys) works too. Give it only write access to error tracking (`error_tracking:write`). Keep this one secret.

Add these where the site is built, which is in the project's environment variables on Vercel. Then deploy again, as they're only read while building:

| Setting | Value |
| --- | --- |
| `VITE_POSTHOG_HOST` | `https://us.i.posthog.com` |
| `VITE_POSTHOG_KEY` | The project token |
| `POSTHOG_PROJECT_ID` | `856349` |
| `POSTHOG_SOURCE_MAP_UPLOAD_KEY` | The key for uploading source maps |

The first two turn on reporting. The last two need `VITE_POSTHOG_HOST` as well, and only make the reports readable: without them, or when the upload fails, the site is built all the same. A setting that can't be right, such as a project id that isn't a number, does stop the build, and so do missing or wrong ones that the site can't do without (`src/env-variables.ts`). Don't give the last one a name that starts with `VITE_`, which would put it in the site.

In PostHog's settings for the project, under **General**, set **IP data capture configuration** to discard IP addresses. The editor doesn't send one, but PostHog sees where each report comes from.

To check that it works, open the site and run this in the browser's console. `Error` then appears in PostHog under Error tracking, without the message:

```js
setTimeout(() => { throw new Error("Only a test") })
```

To see which files have source maps, look at the symbol sets in the settings of error tracking.

## What is sent

- The type of the error, such as `TypeError`, and of the errors that caused it
- Where in the editor's own files it happened: file, line and column
- A random id that's new each time the page is loaded, which tells whether errors belong together

Messages are never sent, as they can contain what someone wrote. Neither is the address of the page, which has the token in it for invites. `src/errors/describe.ts` picks out what may be known about an error, and `src/errors/posthog.ts` has the whole request. The editor doesn't use PostHog's own library, so nothing else is sent. The source maps contain the editor's source code, and go to PostHog but not on the site.

## In the code

`src/errors/errors.ts` has everything for this:

- `startRuntime` runs Effect services. Every defect in it is reported, also in work that's left to run. So is every failure, unless something in Effect is waiting for the result, which then has to handle it. `Effect.race` drops failures of the side that loses, so log them there if they matter.
- `Effect.logError` with a Cause reports it too, for what's handled but shouldn't happen.
- `guard` goes around what others call: callbacks of SpacetimeDB, timers and event handlers.
- `report` is for errors that are caught with `catch`.
- `ExpectedError` is for what can go wrong in normal use, with a message for the person. It's logged as a warning, and not reported. The same goes for what the server refuses, and for lost connections.
