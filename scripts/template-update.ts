// npm run update [-- --yes] [--to <tag-or-commit>]
//
// Brings this site up to a newer Business-Card: the engine (redoma/, deps/),
// the product (sandbox/core/), the scripts (scripts/) and the examples
// (examples/), from the template's repository. The site's own files are never
// touched: sandbox/site/, sandbox/agent/, sandbox/public/, sandbox/main.ts,
// sandbox/custom.ts, README.md, AGENTS.md, CLAUDE.md and the data in .data/.
//
// Step 1 (this file, the version installed now): check, download, show what
// changes, ask, replace, merge package.json. Step 2 runs from the NEW copy of
// this file (`--finish <old version>`), so the new version decides the
// migrations it needs; then site:build, npm install and npm run test.
//
// Where from: package.json → "template": { "from": "<git url>[#tag-or-commit]" }.
// Without "#...", the newest tag vX.Y.Z. `--to` picks another tag or commit.
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { createInterface } from "node:readline/promises";

const ROOT = process.cwd();
/** Replaced whole. */
const TEMPLATE_PATHS = ["redoma", "deps", "scripts", "sandbox/core", "examples"];
/** Single files of the template, replaced too. */
const TEMPLATE_FILES = ["CHANGELOG.md", "LICENSE-BRAND.md", "tsconfig.json"];
const NEVER = ["sandbox/site", "sandbox/agent", "sandbox/public", "sandbox/main.ts", "sandbox/custom.ts", "README.md", "AGENTS.md", "CLAUDE.md", ".data"];
const DEFAULT_FROM = "https://github.com/Moljud-Open-Source/Business-Card.git";

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const option = (name: string) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};

function say(text: string): void {
  process.stdout.write(`${text}\n`);
}
function die(text: string): never {
  process.stderr.write(`✗ ${text}\n`);
  process.exit(1);
}
function git(cwd: string, ...gitArgs: string[]): string {
  return execFileSync("git", gitArgs, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}
function readJson(path: string): Record<string, any> {
  return JSON.parse(readFileSync(path, "utf8"));
}
function versionOf(root: string): string {
  const path = join(root, "sandbox/core/VERSION");
  return existsSync(path) ? readFileSync(path, "utf8").trim() : "0.0.0";
}
function compare(a: string, b: string): number {
  const pa = a.split(/[.-]/).map(Number);
  const pb = b.split(/[.-]/).map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}

/** Every file under `dir` (relative to it), skipping node_modules. */
function walk(dir: string, base = dir): string[] {
  if (!existsSync(dir)) return [];
  if (statSync(dir).isFile()) return [relative(base, dir)];
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === ".git") continue;
    out.push(...walk(join(dir, name), base));
  }
  return out.sort();
}

/** "M path", "A path", "D path" for the template's paths between two trees. */
function changes(from: string, to: string): string[] {
  const out: string[] = [];
  for (const path of [...TEMPLATE_PATHS, ...TEMPLATE_FILES]) {
    const before = new Set(walk(join(from, path)).map((file) => join(path, file)));
    const after = new Set(walk(join(to, path)).map((file) => join(path, file)));
    for (const file of after) {
      if (!before.has(file)) out.push(`A ${file}`);
      else if (!readFileSync(join(from, file)).equals(readFileSync(join(to, file)))) out.push(`M ${file}`);
    }
    for (const file of before) if (!after.has(file)) out.push(`D ${file}`);
  }
  return out.map((line) => line.replace(/\\/g, "/")).sort((a, b) => a.slice(2).localeCompare(b.slice(2)));
}

/** The CHANGELOG sections after `current` up to `next`. */
function changelogBetween(text: string, current: string, next: string): string {
  const sections = text.split(/^(?=## )/m);
  return sections.filter((section) => {
    const match = /^## \[?v?(\d+\.\d+\.\d+)/.exec(section);
    return match && compare(match[1]!, current) > 0 && compare(match[1]!, next) <= 0;
  }).join("").trim();
}

function splitFrom(from: string): { url: string; ref: string | null } {
  const index = from.lastIndexOf("#");
  return index > 0 ? { url: from.slice(0, index), ref: from.slice(index + 1) || null } : { url: from, ref: null };
}

/** The newest vX.Y.Z tag of the repository, or null. */
function newestTag(url: string): string | null {
  const out = execFileSync("git", ["ls-remote", "--tags", "--refs", url], { encoding: "utf8" });
  const tags = out.split("\n").map((line) => /refs\/tags\/(v\d+\.\d+\.\d+)$/.exec(line.trim())?.[1]).filter((tag): tag is string => Boolean(tag));
  return tags.sort((a, b) => compare(a.slice(1), b.slice(1))).at(-1) ?? null;
}

/** Clones `url` at `ref` (a tag, branch or commit) into a new temporary folder. */
function download(url: string, ref: string | null): string {
  const dir = mkdtempSync(join(tmpdir(), "business-card-"));
  if (ref && /^[0-9a-f]{7,40}$/.test(ref)) {
    git(tmpdir(), "clone", "--quiet", url, dir);
    git(dir, "checkout", "--quiet", ref);
  } else {
    git(tmpdir(), "clone", "--quiet", "--depth", "1", ...(ref ? ["--branch", ref] : []), url, dir);
  }
  return dir;
}

/** package.json: the template's scripts, workspaces, engines and allowScripts; the site's name, data and choices. */
function mergePackage(local: Record<string, any>, incoming: Record<string, any>, pinned: string | null): Record<string, any> {
  const merged: Record<string, any> = { ...local };
  merged.scripts = { ...(local.scripts ?? {}), ...(incoming.scripts ?? {}) };
  for (const key of ["workspaces", "engines", "allowScripts", "type"]) if (incoming[key] !== undefined) merged[key] = incoming[key];
  for (const key of ["dependencies", "devDependencies"]) if (incoming[key]) merged[key] = { ...(local[key] ?? {}), ...incoming[key] };
  const from = splitFrom(local.template?.from ?? DEFAULT_FROM);
  merged.template = { ...(local.template ?? {}), from: pinned && from.ref ? `${from.url}#${pinned}` : (local.template?.from ?? DEFAULT_FROM) };
  return merged;
}

async function confirm(question: string): Promise<boolean> {
  if (flag("--yes")) return true;
  if (!process.stdin.isTTY) die("Run it at a terminal to confirm, or add --yes (npm run update -- --yes).");
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await prompt.question(`${question} [y/N] `)).trim().toLowerCase();
  prompt.close();
  return answer === "y" || answer === "yes" || answer === "s" || answer === "sim";
}

const UNDO = `git checkout -- ${[...TEMPLATE_PATHS, ...TEMPLATE_FILES, "package.json", "package-lock.json", "wrangler.jsonc"].join(" ")} && git clean -fd ${TEMPLATE_PATHS.join(" ")}`;

// ---------------------------------------------------------------- step 2

if (flag("--finish")) {
  const previous = option("--finish") ?? "0.0.0";
  const current = versionOf(ROOT);
  // Migrations of the site's files, by version. Each runs once, when crossing it.
  const migrations: { version: string; run: () => void }[] = [
    // Example: { version: "0.2.0", run: () => renameLabelKey("logo", "logoLight") },
  ];
  for (const migration of migrations) {
    if (compare(migration.version, previous) > 0 && compare(migration.version, current) <= 0) {
      say(`· migration ${migration.version}`);
      migration.run();
    }
  }
  const steps: [string, string[]][] = flag("--skip-install") ? [] : [["npm", ["install", "--no-audit", "--no-fund"]]];
  steps.push(["node", ["scripts/site-build.ts"]]);
  if (!flag("--skip-test")) steps.push(["npm", ["run", "test"]]);
  for (const [command, commandArgs] of steps) {
    say(`· ${command} ${commandArgs.join(" ")}`);
    const run = spawnSync(command, commandArgs, { cwd: ROOT, stdio: "inherit", shell: process.platform === "win32" });
    if (run.status !== 0) {
      die(`\`${command} ${commandArgs.join(" ")}\` failed after the update to ${current}.\nFix it, or undo the update with:\n  ${UNDO}`);
    }
  }
  say(`✓ Updated to Business-Card ${current}. Review the changes and commit them.`);
  process.exit(0);
}

// ---------------------------------------------------------------- step 1

if (!existsSync(join(ROOT, "package.json")) || !existsSync(join(ROOT, "sandbox"))) die("Run this from the project's folder.");
try {
  git(ROOT, "rev-parse", "--is-inside-work-tree");
} catch {
  die("The project is not a git repository: git is how an update is undone. Run `git init` and commit first.");
}
const dirty = git(ROOT, "status", "--porcelain", "--", ...TEMPLATE_PATHS.filter((path) => existsSync(join(ROOT, path))), "package.json");
if (dirty) die(`Commit or discard these changes first (git is the undo of the update):\n${dirty}`);

const local = readJson(join(ROOT, "package.json"));
const source = splitFrom(option("--from") ?? local.template?.from ?? DEFAULT_FROM);
const wanted = option("--to") ?? source.ref ?? newestTag(source.url);
const current = versionOf(ROOT);
say(`· downloading ${source.url}${wanted ? `#${wanted}` : " (default branch: no vX.Y.Z tag yet)"}`);
let incoming: string;
try {
  incoming = download(source.url, wanted);
} catch (error) {
  die(`Could not download the template: ${error instanceof Error ? error.message.split("\n")[0] : error}`);
}
const next = versionOf(incoming);

// Edits made to core/ are lost on update: say which, comparing with the template at the installed version.
let edited: string[] = [];
try {
  const installed = download(source.url, `v${current}`);
  edited = changes(installed, ROOT).filter((line) => line.startsWith("M sandbox/core/") || line.startsWith("A sandbox/core/")).map((line) => line.slice(2)).filter((path) => !path.endsWith(".gen.ts"));
  rmSync(installed, { recursive: true, force: true });
} catch {
  // No tag for the installed version (a site made from the default branch): nothing to compare with.
}

const list = changes(ROOT, incoming);
say(`\nBusiness-Card ${current} → ${next}`);
if (compare(next, current) < 0) say("! The version downloaded is OLDER than the one installed.");
const notes = changelogBetween(existsSync(join(incoming, "CHANGELOG.md")) ? readFileSync(join(incoming, "CHANGELOG.md"), "utf8") : "", current, next);
if (notes) say(`\n${notes}\n`);
say(list.length ? `${list.length} file(s) change:\n${list.map((line) => `  ${line}`).join("\n")}` : "No file of the template changes.");
if (edited.length) say(`\n! These files of sandbox/core/ were edited in this site and will be replaced (move the change to sandbox/custom.ts):\n${edited.map((path) => `  ${path}`).join("\n")}`);
say(`\nNever touched: ${NEVER.join(", ")}.`);

if (!(await confirm("\nApply the update?"))) {
  rmSync(incoming, { recursive: true, force: true });
  say("Nothing was changed.");
  process.exit(0);
}

for (const path of TEMPLATE_PATHS) {
  rmSync(join(ROOT, path), { recursive: true, force: true });
  if (existsSync(join(incoming, path))) cpSync(join(incoming, path), join(ROOT, path), { recursive: true });
}
for (const file of TEMPLATE_FILES) if (existsSync(join(incoming, file))) cpSync(join(incoming, file), join(ROOT, file));
const merged = mergePackage(local, readJson(join(incoming, "package.json")), option("--to") ?? null);
writeFileSync(join(ROOT, "package.json"), `${JSON.stringify(merged, null, 2)}\n`);
rmSync(incoming, { recursive: true, force: true });
say(`· replaced ${TEMPLATE_PATHS.join("/, ")}/ and merged package.json`);

// Step 2, from the new code.
const finish = spawnSync(process.execPath, ["scripts/template-update.ts", "--finish", current, ...args.filter((arg) => arg.startsWith("--skip-"))], { cwd: ROOT, stdio: "inherit" });
process.exit(finish.status ?? 1);
