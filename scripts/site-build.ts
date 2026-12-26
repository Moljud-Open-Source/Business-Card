// npm run site:build
//
// The Worker has no file system, so the files of sandbox/site/ and
// sandbox/agent/ travel inside the app as one generated JSON file,
// sandbox/site.gen.json, imported like label.json. This script writes it, and
// also core/i18n/languages.gen.ts (the list of translation files). The
// environment variables declared in sandbox/env.json travel in it too.
//
// It also checks what a test cannot see from inside the app: no file in a
// reserved folder of site/, a valid env.json that declares every env.NAME used
// in site/, the three translations with the same keys and
// placeholders, and every key the core's code uses present in them.
//
//   node scripts/site-build.ts           write the files when they changed
//   node scripts/site-build.ts --check   change nothing; fail if they are out of date
//
// `npm run test` runs it first, so the manifest is always current before the
// tests. Commit sandbox/site.gen.json whenever it changes: it is what deploys.
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { type EnvSchema, envNames, parseEnvSchema } from "../sandbox/core/env-schema.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SANDBOX = join(ROOT, "sandbox");
const MANIFEST = join(SANDBOX, "site.gen.json");
const ENV_FILE = join(SANDBOX, "env.json");
const I18N = join(SANDBOX, "core", "i18n");
const LANGUAGES_FILE = join(I18N, "languages.gen.ts");
const VERSION_FILE = join(SANDBOX, "core", "VERSION");
const VERSION_MODULE = join(SANDBOX, "core", "version.gen.ts");

/** Folders of site/ whose routes belong to the core. */
export const RESERVED = ["admin", "api", "label", "_core"];
const MAX_FILE = 1024 * 1024;
const MAX_TOTAL = 20 * 1024 * 1024;

const check = process.argv.includes("--check");
const quiet = process.argv.includes("--quiet");
const problems: string[] = [];

function walk(folder: string): string[] {
  if (!existsSync(folder)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(folder).sort()) {
    if (entry === ".DS_Store" || entry === "Thumbs.db") continue;
    const path = join(folder, entry);
    if (statSync(path).isDirectory()) out.push(...walk(path));
    else out.push(path);
  }
  return out;
}

const posix = (path: string) => path.split(sep).join("/");

// 1. The manifest
const files: Record<string, string> = {};
/** Each env.NAME used in site/, with the files that use it. */
const envUses = new Map<string, string[]>();
let total = 0;
for (const folder of ["site", "agent"]) {
  for (const path of walk(join(SANDBOX, folder))) {
    const name = posix(relative(SANDBOX, path));
    const first = name.split("/")[1] ?? "";
    if (folder === "site" && RESERVED.includes(first)) {
      problems.push(`sandbox/${name}: site/${first}/ is reserved for the core (${RESERVED.map((r) => `/${r}`).join(", ")}). Move it to another folder.`);
      continue;
    }
    const bytes = readFileSync(path);
    if (bytes.length > MAX_FILE) problems.push(`sandbox/${name} is larger than 1 MB. Put big files in sandbox/public/assets/, which is served as it is.`);
    const text = bytes.toString("utf8");
    if (text.includes("\u0000") || text.includes("\uFFFD")) {
      problems.push(`sandbox/${name} is not text (UTF-8). Binary files (images, fonts, PDFs) go in sandbox/public/assets/.`);
      continue;
    }
    total += bytes.length;
    files[name] = text.replace(/\r\n/g, "\n");
    if (folder === "site") for (const used of envNames(files[name]!, name)) envUses.set(used, [...(envUses.get(used) ?? []), `sandbox/${name}`]);
  }
}
// The template's CHANGELOG, for read("CHANGELOG.md", "template") (the /changelog page's fallback).
if (existsSync(join(ROOT, "CHANGELOG.md"))) files["template/CHANGELOG.md"] = readFileSync(join(ROOT, "CHANGELOG.md"), "utf8").replace(/\r\n/g, "\n");
if (total > MAX_TOTAL) problems.push(`site/ and agent/ add up to more than 20 MB. Move big files to sandbox/public/assets/.`);
// The environment variables: only the ones of env.json exist.
let env: EnvSchema = {};
if (existsSync(ENV_FILE)) {
  try {
    const parsed = parseEnvSchema(JSON.parse(readFileSync(ENV_FILE, "utf8")));
    env = parsed.schema;
    for (const problem of parsed.problems) problems.push(`sandbox/env.json: ${problem}`);
    // A name with a problem of its own is not reported again as missing.
    if (parsed.problems.length > 0) envUses.clear();
  } catch (error) {
    problems.push(`sandbox/env.json is not valid JSON: ${(error as Error).message}`);
    envUses.clear();
  }
}
for (const [name, paths] of envUses) {
  if (!Object.hasOwn(env, name)) problems.push(`env.${name} is used in ${paths.join(", ")} but sandbox/env.json does not declare it. Add "${name}": { "description": "..." } to that file.`);
}
const manifest = `${JSON.stringify({ version: 1, files, env }, null, 1)}\n`;

// 2. The languages
const languages = readdirSync(I18N).filter((name) => name.endsWith(".json")).sort();
const dictionaries = new Map<string, Record<string, string>>();
for (const file of languages) {
  try {
    const parsed = JSON.parse(readFileSync(join(I18N, file), "utf8")) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed) || Object.values(parsed).some((value) => typeof value !== "string")) {
      throw new Error("it must be one object of texts");
    }
    dictionaries.set(file.slice(0, -5), parsed as Record<string, string>);
  } catch (error) {
    problems.push(`sandbox/core/i18n/${file}: ${(error as Error).message}`);
  }
}
const identifier = (lang: string) => `lang_${lang.replace(/[^A-Za-z0-9]/g, "_")}`;
const languagesSource = `// Generated by \`npm run site:build\` from the files in this folder. Do not edit.
${[...dictionaries.keys()].map((lang) => `import ${identifier(lang)} from "./${lang}.json" with { type: "json" };`).join("\n")}

export const LANGUAGE_FILES: Record<string, Record<string, string>> = {
${[...dictionaries.keys()].map((lang) => `  ${JSON.stringify(lang)}: ${identifier(lang)},`).join("\n")}
};
`;

const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort().join(",");
const base = dictionaries.get("pt-BR");
if (!base) problems.push("sandbox/core/i18n/pt-BR.json is missing: it is the default language.");
else {
  for (const [lang, dictionary] of dictionaries) {
    if (lang === "pt-BR") continue;
    for (const key of Object.keys(base)) {
      if (!Object.hasOwn(dictionary, key)) problems.push(`i18n: "${key}" is in pt-BR.json but not in ${lang}.json.`);
      else if (placeholders(base[key]!) !== placeholders(dictionary[key]!)) problems.push(`i18n: "${key}" has placeholders {${placeholders(base[key]!)}} in pt-BR.json but {${placeholders(dictionary[key]!)}} in ${lang}.json.`);
    }
    for (const key of Object.keys(dictionary)) if (!Object.hasOwn(base, key)) problems.push(`i18n: "${key}" is in ${lang}.json but not in pt-BR.json.`);
  }
  // Keys the core's code names literally: t("…"), translate(x, "…"), tr("…").
  for (const path of walk(join(SANDBOX, "core"))) {
    if (!path.endsWith(".ts") || path.endsWith(".gen.ts")) continue;
    const source = readFileSync(path, "utf8");
    for (const match of source.matchAll(/(?:\bt|\btr|\btranslate\([^,()]+,)\(?\s*"([a-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_-]+)+)"/g)) {
      if (!Object.hasOwn(base, match[1]!)) problems.push(`i18n: ${posix(relative(ROOT, path))} uses "${match[1]}", which is not in pt-BR.json.`);
    }
  }
}

if (problems.length > 0) {
  process.stderr.write(`✗ site:build found ${problems.length} problem${problems.length === 1 ? "" : "s"}:\n`);
  for (const problem of problems.slice(0, 40)) process.stderr.write(`  ${problem}\n`);
  if (problems.length > 40) process.stderr.write(`  ...and ${problems.length - 40} more\n`);
  process.exit(1);
}

// 3. The version of the template, for the backoffice's About page.
const version = existsSync(VERSION_FILE) ? readFileSync(VERSION_FILE, "utf8").trim() : "0.0.0";
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) problems.push(`sandbox/core/VERSION must be a semver version such as 1.2.3 (found ${JSON.stringify(version)}).`);
const versionSource = `// Generated by \`npm run site:build\` from core/VERSION. Do not edit.\nexport const VERSION = ${JSON.stringify(version)};\n`;

if (problems.length > 0) {
  process.stderr.write(`✗ site:build found ${problems.length} problem${problems.length === 1 ? "" : "s"}:\n`);
  for (const problem of problems.slice(0, 40)) process.stderr.write(`  ${problem}\n`);
  process.exit(1);
}

const outputs: [string, string][] = [[MANIFEST, manifest], [LANGUAGES_FILE, languagesSource], [VERSION_MODULE, versionSource]];
const stale = outputs.filter(([path, content]) => !existsSync(path) || readFileSync(path, "utf8") !== content);
if (check) {
  if (stale.length > 0) {
    process.stderr.write(`✗ Out of date: ${stale.map(([path]) => posix(relative(ROOT, path))).join(", ")}.\n→ Run \`npm run site:build\` and commit the result.\n`);
    process.exit(1);
  }
} else {
  for (const [path, content] of stale) writeFileSync(path, content);
}
if (!quiet || stale.length > 0) {
  const count = Object.keys(files).length;
  const what = `${count} file${count === 1 ? "" : "s"} of site/ and agent/, ${dictionaries.size} languages`;
  process.stdout.write(stale.length > 0 && !check
    ? `✓ site:build: ${what}. Updated ${stale.map(([path]) => posix(relative(ROOT, path))).join(", ")}: commit it.\n`
    : `✓ site:build: ${what}, up to date.\n`);
}
