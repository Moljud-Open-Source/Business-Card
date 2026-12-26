// Run by an update (sync/business-card.ts, under `after`), from the version
// that was just copied in: changes the site's own files where a new version
// needs it. Each migration runs once, when the update crosses its version.
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { envNames } from "../sandbox/core/env-schema.ts";

const previous = process.env.SYNC_PREVIOUS_VERSION || "0.0.0";
const current = existsSync("sandbox/core/VERSION") ? readFileSync("sandbox/core/VERSION", "utf8").trim() : "0.0.0";

function compare(a: string, b: string): number {
  const pa = a.split(/[.-]/).map(Number);
  const pb = b.split(/[.-]/).map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}

/** The template's secrets became environment variables: secret("NAME") is now env.NAME. */
function secretsToEnv(): void {
  if (!existsSync("sandbox/site")) return;
  for (const name of readdirSync("sandbox/site", { recursive: true, encoding: "utf8" })) {
    const path = join("sandbox/site", name);
    if (!/\.(html?|xml|svg|css|m?js|json|txt|md|webmanifest|csv|ics)$/i.test(name)) continue;
    const before = readFileSync(path, "utf8");
    const after = before.replace(/\bsecret\(\s*(["'])([A-Z][A-Z0-9_]*)\1\s*\)/g, "env.$2");
    if (after === before) continue;
    writeFileSync(path, after);
    process.stdout.write(`  ${path}: secret("NAME") is now env.NAME\n`);
  }
}

/** Variables are now declared in sandbox/env.json: creates it with the names the pages use. */
function declareEnv(): void {
  if (existsSync("sandbox/env.json")) return;
  const names = new Set<string>();
  for (const name of existsSync("sandbox/site") ? readdirSync("sandbox/site", { recursive: true, encoding: "utf8" }) : []) {
    const path = join("sandbox/site", name);
    if (statSync(path).isFile()) for (const used of envNames(readFileSync(path, "utf8"), name)) names.add(used);
  }
  const schema = Object.fromEntries([...names].sort().map((name) => [name, { description: "" }]));
  writeFileSync("sandbox/env.json", `${JSON.stringify(schema, null, 2)}\n`);
  process.stdout.write(`  sandbox/env.json: created with ${names.size === 0 ? "no variables" : [...names].sort().join(", ")}. Add the ones only the agent's APIs use: /admin/env lists them.\n`);
}

const migrations: { version: string; run: () => void }[] = [
  { version: "0.3.0", run: secretsToEnv },
  { version: "0.3.0", run: declareEnv },
];
for (const migration of migrations) {
  if (compare(migration.version, previous) > 0 && compare(migration.version, current) <= 0) {
    process.stdout.write(`· migration ${migration.version}\n`);
    migration.run();
  }
}
