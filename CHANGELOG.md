# Changelog

Every version of Business-Card, newest first. Versions follow semver: a major
version lists here what a site must adjust, and an update does what it
can automatically. Each version is published as a tag `vX.Y.Z`.

## [Unreleased]

`MASTER_KEY` is no longer needed, a model can be tested before saving, the agent's protection page is gone, and secrets became environment variables, declared in `sandbox/env.json`.

- `/admin/secrets` is gone. In its place, `/admin/env` has environment variables: values that take the place of `env.NAME` in the templates (`{{ env.PHONE }}`, `fetch(env.API_URL ~ "/posts")`) and of `{{ env.NAME }}` in the address, headers and fixed parameters of the agent's APIs.
- `sandbox/env.json` decides which variables exist, each with an optional `description`, `type` (`text`, `url`, `number`), `options` and `default`. `/admin/env` only fills in values the file accepts: it cannot create a variable. `npm run site:build` checks the file and refuses a page that uses a name it does not declare.
- They are ordinary values: a template can print them, there is no list of allowed hosts and no test button. People with `writeAll` see the values; people with only `readAll` see the names.
- The update keeps every secret as a variable with the same name, value and history, and rewrites `{secret:NAME}` as `{{ env.NAME }}` in the agent's APIs and `secret("NAME")` as `env.NAME` in `sandbox/site/`. It creates `sandbox/env.json` with the names the pages use.
- A `fetch` whose address is not valid no longer stops the page: it answers `ok: false`, `error: "FETCH_BAD_URL"`. The errors `SECRET_NOT_CONFIGURED` and `SECRET_HOST_NOT_ALLOWED` are gone: a variable that is missing is empty.
- The cache of `fetch` and of the agent's APIs now tells apart calls with different headers.
- **What a site must do:** declare in `sandbox/env.json` the variables only the agent's APIs use: until then those APIs are not called. `/admin/env` lists them under "Outside env.json", with their values kept.
- **What a site must do:** saved secrets become visible to everyone with `writeAll`; replace or delete the ones they should not see before updating. Then check that no page prints a key: `{{ env.API_KEY }}` on a page is public.
- Removed `/admin/agent/abuse` and all it configured: Turnstile, signed sessions (`POST /api/agent/session`), requests per minute and hour, message size limits, address blocks and allowed origins. The daily token limits, for everyone and per address, stay in `/admin/agent/limits`. The update deletes the saved protection settings, the Turnstile secret and the blocks.
- The chat works only on the site itself: other sites can no longer embed it.
- Fixed: every form of the backoffice was refused with `FORBIDDEN_ORIGIN` in browsers, because its pages asked for no referrer.
- Everything about the agent is one item of the backoffice menu, with tabs: overview, models, limits, texts and APIs.
- `/admin/agent/models`: the button **Test** of each model asks it a short question with the values typed, without saving, and shows the answer or why it failed. It needs `writeAll`, and its tokens do not count towards the agent's limits.
- Model keys and environment variables are saved as typed in the site's database, without encryption of their own. Whoever can read the database can read them. Of a model key, the backoffice still shows only the last 4 characters.
- **What a site must do:** nothing right away: values saved encrypted still open while `MASTER_KEY` is set. To remove it, first type again every model key and every environment variable. If another site embeds the chat, remove it there; code that calls `POST /api/agent` no longer asks for a session.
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
