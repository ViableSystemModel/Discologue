## Agent skills

### Issue tracker

Issues for this repo live in GitHub Issues. Use the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Use the default triage labels: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Use a single-context domain docs layout. See `docs/agents/domain.md`.

### Library skills

Official skills live in `.agents/skills/` (symlinked from `.claude/skills/`). Don't hand-edit them; re-copy from the source when upgrading the library.

- **SolidJS 2** (`discologue-editor`): `solid-2.0`, `solid-2.0-cheatsheet`, `reactivity-diagnostics`. Copied from `solid-js@2.0.5` (`node_modules/solid-js/skills/`).
- **SpacetimeDB 2**: `spacetimedb-rust-server` (`discologue-server`), `spacetimedb-typescript-client` (`discologue-editor`), `spacetimedb-concepts`, `spacetimedb-cli`. Copied from `skills/` in `clockworklabs/SpacetimeDB` at `5c35bf8d`; only the `name` field was changed, to add the `spacetimedb-` prefix.

The SpacetimeDB client skill's UI examples are for React (`spacetimedb/react`). This project uses Solid: don't copy its components, and check the `spacetimedb/solid` types in `node_modules/spacetimedb` for the equivalent APIs.

`node_modules/` paths in these skills are relative to `discologue-editor/`.

## Learning more about Effect

`discologue-editor` uses the Effect TypeScript library, v4.

Before writing any Effect code, first read `discologue-editor/node_modules/effect/AGENTS.md` **completely**, and follow the links in the file when required.

If you need to learn more about particular Effect APIs and concepts that the guide doesn't cover, search through the source code in `discologue-editor/node_modules/effect/src`.
