// npm run site:blank [-- --yes]
//
// Replaces the example site (the product's own site and docs) with a minimal
// skeleton: a layout, the home page, a 404 page, a generic agent/README.md
// and an env.json with no variables, copied from examples/blank/. For a site that starts from scratch. It also
// removes sandbox/product-site.test.ts, which tests the product's pages.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";

const ROOT = process.cwd();
const BLANK = join(ROOT, "examples", "blank");
const say = (text: string) => process.stdout.write(`${text}\n`);

if (!existsSync(BLANK)) {
  process.stderr.write("✗ examples/blank/ is missing. Run `node sync/business-card.ts` to get it back.\n");
  process.exit(1);
}
try {
  const dirty = execFileSync("git", ["status", "--porcelain", "--", "sandbox/site", "sandbox/agent", "sandbox/env.json", "sandbox/product-site.test.ts"], { encoding: "utf8" }).trim();
  if (dirty) {
    process.stderr.write(`✗ Commit or discard the changes to the site first (git is the undo):\n${dirty}\n`);
    process.exit(1);
  }
} catch {
  // Not a git repository: the confirmation below is the only safeguard.
}
if (!process.argv.includes("--yes")) {
  if (!process.stdin.isTTY) {
    process.stderr.write("✗ Run it at a terminal to confirm, or add --yes (npm run site:blank -- --yes).\n");
    process.exit(1);
  }
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await prompt.question("Replace sandbox/site/, sandbox/agent/ and sandbox/env.json with a blank skeleton? [y/N] ")).trim().toLowerCase();
  prompt.close();
  if (!["y", "yes", "s", "sim"].includes(answer)) {
    say("Nothing was changed.");
    process.exit(0);
  }
}
for (const folder of ["site", "agent"]) {
  rmSync(join(ROOT, "sandbox", folder), { recursive: true, force: true });
  cpSync(join(BLANK, folder), join(ROOT, "sandbox", folder), { recursive: true });
}
cpSync(join(BLANK, "env.json"), join(ROOT, "sandbox", "env.json"));
// The product site's own tests go with it.
rmSync(join(ROOT, "sandbox", "product-site.test.ts"), { force: true });
execFileSync(process.execPath, ["scripts/site-build.ts"], { stdio: "inherit" });
say("✓ The site is now a blank skeleton. Edit sandbox/site/ and sandbox/agent/, then run `npm run dev`.");
