// Run by an update (sync/business-card.ts, under `after`), from the version
// that was just copied in: changes the site's own files where a new version
// needs it. Each migration runs once, when the update crosses its version.
import { existsSync, readFileSync } from "node:fs";

const previous = process.env.SYNC_PREVIOUS_VERSION || "0.0.0";
const current = existsSync("sandbox/core/VERSION") ? readFileSync("sandbox/core/VERSION", "utf8").trim() : "0.0.0";

function compare(a: string, b: string): number {
  const pa = a.split(/[.-]/).map(Number);
  const pb = b.split(/[.-]/).map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}

const migrations: { version: string; run: () => void }[] = [
  // Example: { version: "0.3.0", run: () => renameLabelKey("logo", "logoLight") },
];
for (const migration of migrations) {
  if (compare(migration.version, previous) > 0 && compare(migration.version, current) <= 0) {
    process.stdout.write(`· migration ${migration.version}\n`);
    migration.run();
  }
}
