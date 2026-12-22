# Redoma

This project is built with Redoma. Its rules for agents are in `redoma/AGENTS.md`: read and follow them before doing anything.

This file is yours: add your project's own instructions below. No update touches it.

## Business-Card

This project is Business-Card, a template for institutional sites built on Redoma. On top of Redoma's rules:

- **Where to write.** The site is `sandbox/site/` (pages), `sandbox/agent/` (what the public AI agent reads: `README.md` is its instructions, `docs/*.md` its knowledge, `eval.md` its test questions) and `sandbox/public/label/` (brand: logo, colors, fonts). These belong to the project.
- **Do not edit** `sandbox/core/`, `scripts/` or `examples/`: they belong to Business-Card and an update (`node sync/business-card.ts`) replaces them, like `redoma/` and `deps/`. `sync/business-card.ts` lists everything that update writes. Changes there are made in the Business-Card repository, only when the user explicitly asks.
- **Templates.** Pages use a Jinja subset, documented in `sandbox/agent/docs/engine.md`; read it before writing a template. It has no `for ... if`, and in a page that uses `extends` only `set`, `import` and `macro` run outside blocks.
- **The manifest.** The Worker has no file system: `site/` and `agent/` travel in `sandbox/site.gen.json`. `npm run dev` and `npm run test` rebuild it; commit it with the change.
- **Secrets.** Two kinds, both under Redoma's rule "always ask, never assume". Platform secrets (`CHANCELA_URL`, `CHANCELA_API_KEY`, `MASTER_KEY`, `PUBLIC_ORIGIN`) are set with `npm run secret set NAME` and, for Git publishing, in the Cloudflare dashboard. Template secrets, used as `secret("NAME")` inside `fetch()`, are created by an editor in `/admin/secrets`, never in code.
- **`sandbox/product-site.test.ts`** tests the product's own pages. When the user replaces the site with theirs, delete it (`npm run site:blank` does) and write tests for their pages instead.
- **The agent's answers** come from `sandbox/agent/docs/`. When a page's content changes, update the matching doc so the agent does not contradict the site, and run `npm run agent:eval` if the user has a model configured.
