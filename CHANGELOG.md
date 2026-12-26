# Changelog

Every version of Business-Card, newest first. Versions follow semver: a major
version lists here what a site must adjust, and an update does what it
can automatically. Each version is published as a tag `vX.Y.Z`.

## [Unreleased]

`MASTER_KEY` is no longer needed.

- Model keys, the Turnstile secret and the template's secrets are saved as typed in the site's database, without encryption of their own. Whoever can read the database can read them; the backoffice still shows only the last 4 characters.
- The key that signs the agent's sessions is random, created on first use and kept in the database. Open chats solve Turnstile once more after the update.
- **What a site must do:** nothing right away: values saved encrypted still open while `MASTER_KEY` is set. To remove it, first type again every model key, the Turnstile secret and every template secret.
- Updates can also run on GitHub, started by a web request: `.github/workflows/sync.yml`, created in the site by the next update when it is missing.

## [0.2.0] - 2026-12-22

Updates are now scripts in `sync/`, and `npm run update` is gone.

- `node sync/business-card.ts` updates Business-Card and `node sync/redoma.ts` only the engine. Each script lists everything its update writes (`replace`, `takeFields`, `never`, `after`), and `sync/sources.ts` says where each one downloads from. The folder is the site's: no update overwrites it.
- `--commit` commits the update when the checks pass. `--yes` and `--to` are gone: to pick a version, put it after the `#` in `sync/sources.ts`.
- An update now needs the whole repository committed, not only the template's files, and no longer prints the changelog between versions or the files of `sandbox/core/` edited in the site.
- **What a site must do:** run `npm run update` one last time. It brings this version, creates `sync/` and removes the old command.
- Redoma 0.5.0.

## [0.1.0] - 2026-12-21

First version.

- Template engine (a subset of Jinja) rendering every file of `sandbox/site/` on the server: routes from file names, `[param]` routes, layouts, includes, macros, filters, `fetch` with cache and opaque `secret()`.
- Backoffice at `/admin`, signed in through Chancela (`readAll`, `writeAll`, administrators): dashboard, analytics with cursor paging and CSV export, cache, template secrets, agent settings and APIs, settings and retention. In pt-BR, English and Spanish.
- Analytics of every request: one raw database per day, aggregates in `stats`, retention with distinct visitors kept.
- Public AI agent at `POST /api/agent` (OpenAI-compatible and Anthropic, primary and fallback), with token limits, Turnstile sessions bound to the address, rate limits, CORS, size limits, address blocks, the tools `list_files`, `read_file` and `call_api`, and a floating widget at `/_core/widget.js`.
- Updates from this repository, `npm run site:blank`, `npm run agent:eval`.
