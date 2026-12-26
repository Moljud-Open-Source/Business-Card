// npm run dev
//
// Builds sandbox/site.gen.json, starts Redoma's dev server, and rebuilds the
// manifest whenever a file of sandbox/site/, sandbox/agent/, sandbox/env.json or
// CHANGELOG.md changes. The dev server reloads by itself when site.gen.json changes, so
// saving a page shows it on the next refresh of the browser.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const build = () => spawnSync(process.execPath, [join(ROOT, "scripts", "site-build.ts"), "--quiet"], { cwd: ROOT, stdio: "inherit" }).status === 0;

if (!build()) process.exit(1);

// Polling, not fs.watch: editors that save by replacing the file make
// fs.watch lose it on Linux. The folders are small, so a scan is cheap.
const WATCHED = ["sandbox/site", "sandbox/agent", "sandbox/env.json", "CHANGELOG.md"].map((path) => join(ROOT, path));
function signature(path: string): string {
  if (!existsSync(path)) return "";
  const stat = statSync(path);
  if (!stat.isDirectory()) return `${path}:${stat.mtimeMs}:${stat.size}`;
  return readdirSync(path).sort().map((entry) => signature(join(path, entry))).join("|");
}
let last = WATCHED.map(signature).join("|");
setInterval(() => {
  const now = WATCHED.map(signature).join("|");
  if (now === last) return;
  last = now;
  if (build()) console.log("↻ site/ and agent/ rebuilt");
}, 400).unref();

const server = spawn(process.execPath, [join(ROOT, "redoma", "cli.js"), "dev", ...process.argv.slice(2)], { cwd: ROOT, stdio: "inherit" });
server.on("exit", (code) => process.exit(code ?? 0));
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => server.kill(signal));
