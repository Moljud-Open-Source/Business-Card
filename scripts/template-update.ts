// What is left of `npm run update`: updates are now the scripts in sync/
// (node sync/business-card.ts for the product, node sync/redoma.ts for the engine).
//
// A site that still has the old command runs it one last time. Its old code
// copies the new version in and calls this file with `--finish <old version>`:
// sync/ is created, the address the old command kept in package.json moves to
// sync/sources.ts, and Redoma finishes the update. The next version of
// Business-Card removes this file and scripts/sync-starter/.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";

const at = process.argv.indexOf("--finish");
if (at < 0) {
  process.stderr.write("✗ `npm run update` is now a script in sync/.\n→ Run `node sync/business-card.ts` to update Business-Card, or `node sync/redoma.ts` to update only the engine.\n");
  process.exit(1);
}

mkdirSync("sync", { recursive: true });
for (const file of readdirSync("scripts/sync-starter")) {
  if (!existsSync(`sync/${file}`)) copyFileSync(`scripts/sync-starter/${file}`, `sync/${file}`);
}

const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const from = typeof pkg.template?.from === "string" ? pkg.template.from.trim() : "";
// The old address had no "#..." when it followed the newest tag.
if (from && from !== "https://github.com/Moljud-Open-Source/Business-Card.git") {
  const address = from.includes("#") ? from : `${from}#latest-tag`;
  const sources = readFileSync("sync/sources.ts", "utf8");
  writeFileSync("sync/sources.ts", sources.replace(/(export const BUSINESS_CARD = )"[^"]*"/, `$1${JSON.stringify(address)}`));
  process.stdout.write(`Your update address (${address}) moved to sync/sources.ts.\n`);
}
delete pkg.template;
for (const name of ["update", "test:update"]) delete pkg.scripts?.[name];
writeFileSync("package.json", `${JSON.stringify(pkg, null, 2)}\n`);
process.stdout.write("`npm run update` is gone: from now on, update with `node sync/business-card.ts`.\n");

const job = { name: "Business-Card", previous: process.argv[at + 1] ?? "", version: "sandbox/core/VERSION", commit: "", after: ["node scripts/migrate.ts", "node scripts/site-build.ts"], commitWhenDone: false };
process.exit(spawnSync(process.execPath, ["redoma/sync/finish.ts", JSON.stringify(job)], { stdio: "inherit" }).status ?? 1);
