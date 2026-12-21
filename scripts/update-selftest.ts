// npm run test:update
//
// The update, end to end, in a temporary folder: a template repository at
// version N and N+1 (made from this working tree), a site created from N with
// its own content, brand, custom.ts and data; then `npm run update` on the site.
// Checks that the core arrives, the site's files and data stay byte for byte,
// and the site's tests pass after the update. Not part of `npm run test`,
// because the update itself runs `npm run test`.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";

const ROOT = process.cwd();
const work = mkdtempSync(join(tmpdir(), "bc-update-"));
const template = join(work, "template");
const site = join(work, "site");
const run = (cwd: string, command: string, ...args: string[]) => execFileSync(command, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_AUTHOR_NAME: "test", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "test", GIT_COMMITTER_EMAIL: "test@example.com" } }).trim();
const git = (cwd: string, ...args: string[]) => run(cwd, "git", ...args);
const hash = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");
let failures = 0;
const check = (ok: boolean, text: string) => {
  process.stdout.write(`${ok ? "✓" : "✗"} ${text}\n`);
  if (!ok) failures++;
};

try {
  // The template at version N: this working tree, committed and tagged.
  mkdirSync(template);
  for (const file of git(ROOT, "ls-files", "-co", "--exclude-standard").split("\n").filter(Boolean)) {
    if (!existsSync(join(ROOT, file))) continue;
    mkdirSync(dirname(join(template, file)), { recursive: true });
    cpSync(join(ROOT, file), join(template, file));
  }
  const versionN = readFileSync(join(template, "sandbox/core/VERSION"), "utf8").trim();
  const [major, minor] = versionN.split(".").map(Number);
  const versionNext = `${major}.${minor! + 1}.0`;
  git(template, "init", "--quiet", "--initial-branch=main");
  git(template, "add", "-A");
  git(template, "commit", "--quiet", "-m", `v${versionN}`);
  git(template, "tag", `v${versionN}`);

  // A site made from N ("Use this template": the files, no history).
  mkdirSync(site);
  cpSync(template, site, { recursive: true, filter: (path) => !path.includes(`${join(template, ".git")}`) });
  const pkg = JSON.parse(readFileSync(join(site, "package.json"), "utf8"));
  pkg.name = "my-institution";
  pkg.template = { from: `file://${template}` };
  writeFileSync(join(site, "package.json"), `${JSON.stringify(pkg, null, 2)}\n`);
  // Its own site in place of the product's, as after `npm run site:blank`.
  for (const path of ["sandbox/site", "sandbox/agent", "sandbox/product-site.test.ts"]) rmSync(join(site, path), { recursive: true, force: true });
  mkdirSync(join(site, "sandbox/site"), { recursive: true });
  writeFileSync(join(site, "sandbox/site/index.html"), "<h1>Minha instituição</h1>\n");
  mkdirSync(join(site, "sandbox/agent"), { recursive: true });
  writeFileSync(join(site, "sandbox/agent/README.md"), "Você é o assistente da minha instituição.\n");
  writeFileSync(join(site, "sandbox/custom.ts"), readFileSync(join(site, "sandbox/custom.ts"), "utf8") + "// this site's own change\n");
  const label = JSON.parse(readFileSync(join(site, "sandbox/public/label/label.json"), "utf8"));
  writeFileSync(join(site, "sandbox/public/label/label.json"), `${JSON.stringify({ ...label, name: "Minha Instituição" }, null, 2)}\n`);
  mkdirSync(join(site, ".data"), { recursive: true });
  writeFileSync(join(site, ".data/marker"), "the site's data\n");
  writeFileSync(join(site, "README.md"), "# Minha instituição\n");
  run(site, process.execPath, "scripts/site-build.ts", "--quiet");
  git(site, "init", "--quiet", "--initial-branch=main");
  git(site, "add", "-A");
  git(site, "commit", "--quiet", "-m", "my site");
  symlinkSync(join(ROOT, "node_modules"), join(site, "node_modules"), "dir");

  const kept = ["sandbox/site/index.html", "sandbox/agent/README.md", "sandbox/custom.ts", "sandbox/main.ts", "sandbox/public/label/label.json", ".data/marker", "README.md", "AGENTS.md"];
  const before = Object.fromEntries(kept.filter((file) => existsSync(join(site, file))).map((file) => [file, hash(join(site, file))]));

  // The template moves to N+1: a change in the core and a new version.
  writeFileSync(join(template, "sandbox/core/VERSION"), `${versionNext}\n`);
  writeFileSync(join(template, "sandbox/core/app.ts"), readFileSync(join(template, "sandbox/core/app.ts"), "utf8") + `// arrived with ${versionNext}\n`);
  writeFileSync(join(template, "CHANGELOG.md"), readFileSync(join(template, "CHANGELOG.md"), "utf8").replace("## [", `## [${versionNext}] - test\n\n- A change for the update test.\n\n## [`));
  run(template, process.execPath, "scripts/site-build.ts", "--quiet");
  git(template, "add", "-A");
  git(template, "commit", "--quiet", "-m", `v${versionNext}`);
  git(template, "tag", `v${versionNext}`);

  // The update, as a person would run it (confirmed with --yes).
  let output = "";
  try {
    output = run(site, process.execPath, "scripts/template-update.ts", "--yes", "--skip-install");
  } catch (error) {
    output = String((error as { stdout?: string }).stdout ?? "") + String((error as { stderr?: string }).stderr ?? "");
    check(false, `the update ran:\n${output}`);
  }
  check(output.includes(`${versionN} → ${versionNext}`), "it showed the versions");
  check(output.includes("A change for the update test."), "it showed the CHANGELOG between them");
  check(output.includes("M sandbox/core/app.ts"), "it listed the core's changes");
  check(readFileSync(join(site, "sandbox/core/VERSION"), "utf8").trim() === versionNext, `the site is now at ${versionNext}`);
  check(readFileSync(join(site, "sandbox/core/app.ts"), "utf8").includes(`arrived with ${versionNext}`), "the core's change arrived");
  for (const [file, digest] of Object.entries(before)) check(hash(join(site, file)) === digest, `${file} was not touched`);
  const after = JSON.parse(readFileSync(join(site, "package.json"), "utf8"));
  check(after.name === "my-institution" && after.template.from === `file://${template}`, "package.json kept the site's name and source");
  check(output.includes("Updated to Business-Card"), "the site's tests passed after the update");
  const changed = [...git(site, "diff", "--name-only", "HEAD").split("\n"), ...git(site, "ls-files", "-o", "--exclude-standard").split("\n")].filter((path) => path && path !== "node_modules");
  check(changed.every((path) => /^(sandbox\/core\/|CHANGELOG\.md|package\.json|wrangler\.jsonc|scripts\/|sandbox\/site\.gen\.json)/.test(path)), `only the template's files changed: ${changed.join(", ")}`);

  // Editing core/ in a site is reported before it is lost.
  writeFileSync(join(site, "sandbox/core/http.ts"), readFileSync(join(site, "sandbox/core/http.ts"), "utf8") + "// edited by the site\n");
  git(site, "add", "-A");
  git(site, "commit", "--quiet", "-m", "updated; and an edit to core");
  let second = "";
  try {
    second = run(site, process.execPath, "scripts/template-update.ts", "--skip-install", "--skip-test", "--yes");
  } catch (error) {
    second = String((error as { stdout?: string }).stdout ?? "");
  }
  check(second.includes("were edited in this site") && second.includes("sandbox/core/http.ts"), "an edit to core/ is reported");
} finally {
  rmSync(work, { recursive: true, force: true });
}
if (failures) {
  process.stderr.write(`✗ ${failures} check(s) of the update failed.\n`);
  process.exit(1);
}
process.stdout.write("✓ The update works end to end.\n");
