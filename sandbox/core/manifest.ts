import raw from "../site.gen.json" with { type: "json" };
import type { EnvSchema } from "./env-schema.ts";

// The files of sandbox/site/ and sandbox/agent/, and sandbox/env.json, packed by `npm run site:build`
// (the Worker has no file system). Paths are relative to sandbox/:
// "site/index.html", "agent/docs/engine.md".

export interface Manifest {
  version: number;
  files: Record<string, string>;
  /** The environment variables the site has: sandbox/env.json, already checked. */
  env: EnvSchema;
}

export const MANIFEST: Manifest = {
  version: typeof raw.version === "number" ? raw.version : 1,
  files: (raw.files ?? {}) as Record<string, string>,
  env: (Array.isArray(raw.env) ? {} : (raw.env ?? {})) as unknown as EnvSchema,
};

/** Shell-style glob: `*` within a folder, `**` across folders, `?` one character. */
export function globToRegExp(glob: string): RegExp {
  let pattern = "";
  for (let i = 0; i < glob.length; i++) {
    const char = glob[i]!;
    if (char === "*" && glob[i + 1] === "*") {
      pattern += glob[i + 2] === "/" ? "(?:.*/)?" : ".*";
      i += glob[i + 2] === "/" ? 2 : 1;
    } else if (char === "*") pattern += "[^/]*";
    else if (char === "?") pattern += "[^/]";
    else pattern += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${pattern}$`);
}

/** Files under `folder` ("site" or "agent") matching `glob`, relative to that folder, sorted. */
export function listFiles(manifest: Manifest, folder: "site" | "agent", glob = "**"): string[] {
  const matcher = globToRegExp(glob.replace(/^\/+/, ""));
  const prefix = `${folder}/`;
  return Object.keys(manifest.files)
    .filter((path) => path.startsWith(prefix) && matcher.test(path.slice(prefix.length)))
    .map((path) => path.slice(prefix.length))
    .sort();
}

/** "template" holds the template's CHANGELOG.md. */
export function readFile(manifest: Manifest, folder: "site" | "agent" | "template", path: string): string | null {
  const clean = path.replace(/^\/+/, "");
  if (clean.split("/").some((part) => part === ".." || part === ".")) return null;
  const key = `${folder}/${clean}`;
  return Object.hasOwn(manifest.files, key) ? manifest.files[key]! : null;
}
