// node sync/business-card.ts [--commit]
//
// Updates this copy of Business-Card from Business-Card's repository. It brings the
// engine, the core of the product, the scripts and the examples. Your site
// (sandbox/site/, sandbox/agent/, sandbox/public/, sandbox/custom.ts) is yours.
//
// The lists below are everything this update writes; edit them to change what
// it touches. This file is yours: no update overwrites it. It refuses to run
// over uncommitted changes, shows every file that changes and asks before
// writing. Afterwards it runs npm install and npm run test (the full list is
// in redoma/sync/finish.ts). With --commit it also commits the result.
// .github/workflows/sync.yml runs it on GitHub when a web request asks for it.
import { update } from "../redoma/sync/update.ts";
import { BUSINESS_CARD } from "./sources.ts";

await update({
  name: "Business-Card",
  source: BUSINESS_CARD,
  version: "sandbox/core/VERSION",
  // Become exactly the source's. Anything you changed inside them is overwritten.
  replace: [
    "redoma",
    "deps",
    "scripts",
    "sandbox/core",
    "examples",
    "CHANGELOG.md",
    "LICENSE-BRAND.md",
    "tsconfig.json",
  ],
  // Only created when missing: the workflow that runs this update on GitHub.
  addOnly: [".github/workflows/sync.yml"],
  // package.json stays yours, except these fields, which come from the source.
  takeFields: { "package.json": ["scripts", "workspaces", "engines", "allowScripts", "type", "dependencies", "devDependencies"] },
  // Never touched, whatever the lists above say. Add the paths you want to keep.
  never: ["sandbox/site", "sandbox/agent", "sandbox/public", "sandbox/main.ts", "sandbox/custom.ts"],
  // Run after the files are written, before npm install.
  after: ["node scripts/migrate.ts", "node scripts/site-build.ts"],
});
