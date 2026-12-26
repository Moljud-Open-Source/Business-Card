# Redoma

This project is built with Redoma. Its rules for agents are in `redoma/AGENTS.md`: read and follow them before doing anything.

This file is yours: add your project's own instructions below. No update touches it.

## Business-Card

This project is Business-Card, a template for institutional sites built on Redoma. On top of Redoma's rules:

- **Where to write.** The site is `sandbox/site/` (pages), `sandbox/agent/` (what the public AI agent reads: `README.md` is its instructions, `docs/*.md` its knowledge, `eval.md` its test questions), `sandbox/env.json` (which environment variables exist) and `sandbox/public/label/` (brand: logo, colors, fonts). These belong to the project.
- **Do not edit** `sandbox/core/`, `scripts/` or `examples/`: they belong to Business-Card and an update (`node sync/business-card.ts`) replaces them, like `redoma/` and `deps/`. `sync/business-card.ts` lists everything that update writes. Changes there are made in the Business-Card repository, only when the user explicitly asks.
- **Templates.** Pages use a Jinja subset, documented in `sandbox/agent/docs/engine.md`; read it before writing a template. It has no `for ... if`, and in a page that uses `extends` only `set`, `import` and `macro` run outside blocks.
- **The manifest.** The Worker has no file system: `site/`, `agent/` and `env.json` travel in `sandbox/site.gen.json`. `npm run dev` and `npm run test` rebuild it; commit it with the change.
- **Secrets.** The platform's (`CHANCELA_URL`, `CHANCELA_API_KEY`, `PUBLIC_ORIGIN`) follow Redoma's rule "always ask, never assume": they are set with `npm run secret set NAME` and, for Git publishing, in the Cloudflare dashboard.
- **Environment variables.** The ones the pages and the agent's APIs use are declared in `sandbox/env.json` (name, `description`, `type`, `options`, `default`; see `sandbox/agent/docs/variaveis.md`) and used as `env.NAME` in a template, `{{ env.NAME }}` in an API. Declare a name before using it: the build refuses a page that uses another. An editor fills in the values at `/admin/env`: never put a key in `env.json`, not even as `default`. Never ask for a key's value in the chat, and never print a key on a page: pass it only to `fetch()`.
- **`sandbox/product-site.test.ts`** tests the product's own pages. When the user replaces the site with theirs, delete it (`npm run site:blank` does) and write tests for their pages instead.
- **The agent's answers** come from `sandbox/agent/docs/`. When a page's content changes, update the matching doc so the agent does not contradict the site, and run `npm run agent:eval` if the user has a model configured.
