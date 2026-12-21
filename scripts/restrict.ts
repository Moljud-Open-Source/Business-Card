// npm run restrict on | off | status
//
// Redoma's restrict mode, plus the product's own rule: with the lock on, Claude
// Code is also denied edits to sandbox/core/ and scripts/ (the template's, replaced
// on every update) and running the update. A site changes code only in
// sandbox/custom.ts. Redoma keeps deny rules it did not write, so these stay.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const SETTINGS = join(process.cwd(), ".claude", "settings.json");
const RULES = ["Edit(/sandbox/core/**)", "Edit(/scripts/**)", "Edit(/examples/**)", "Bash(node scripts/template-update.ts *)", "Bash(node scripts/restrict.ts *)"];

function read(): Record<string, any> {
  return existsSync(SETTINGS) ? JSON.parse(readFileSync(SETTINGS, "utf8")) : {};
}
function write(settings: Record<string, any>): void {
  mkdirSync(dirname(SETTINGS), { recursive: true });
  writeFileSync(SETTINGS, `${JSON.stringify(settings, null, 2)}\n`);
}
const restricted = () => JSON.parse(readFileSync("package.json", "utf8")).redoma?.restrict === true;

const action = process.argv[2];
const run = spawnSync(process.execPath, ["redoma/cli.js", "restrict", ...process.argv.slice(2)], { stdio: "inherit" });
if (run.status !== 0) process.exit(run.status ?? 1);

const settings = read();
const deny: string[] = settings.permissions?.deny ?? [];
if (action === "on" && restricted()) {
  settings.permissions = { ...(settings.permissions ?? {}), deny: [...new Set([...deny, ...RULES])] };
  write(settings);
  process.stdout.write("✓ Also protected: sandbox/core/, scripts/ and examples/ (the template's). Change code in sandbox/custom.ts.\n");
} else if (action === "off" && !restricted()) {
  settings.permissions = { ...(settings.permissions ?? {}), deny: deny.filter((rule) => !RULES.includes(rule)) };
  write(settings);
} else if (action === "status" && restricted()) {
  const missing = RULES.filter((rule) => !deny.includes(rule));
  if (missing.length) process.stdout.write(`! .claude/settings.json no longer protects sandbox/core/: run \`npm run restrict off\` and \`on\` again.\n`);
}
