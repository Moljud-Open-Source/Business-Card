// sandbox/env.json: which environment variables the site has. The repository
// decides the names, what each one is for and what it accepts; /admin/env only
// fills in the values. `npm run site:build` checks the file and packs it into
// site.gen.json, and refuses a page that uses a name the file does not have.
//
//   {
//     "API_URL": { "description": "Address of the events API", "type": "url" },
//     "THEME": { "description": "Colors of the home page", "options": ["light", "dark"], "default": "light" }
//   }
//
//   description  what it is for, shown in the backoffice
//   type         "text" (the default), "url" (http or https) or "number"
//   options      the only values accepted
//   default      the value while nobody fills one in; it is public in the
//                repository, so never a key
import { lex } from "./template/lexer.ts";

export const ENV_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;
export const MAX_ENV_VALUE = 8000;
const TYPES = ["text", "url", "number"] as const;
const FIELDS = ["description", "type", "options", "default"];

export interface EnvDeclaration {
  description: string;
  type: (typeof TYPES)[number];
  options?: string[];
  default?: string;
}
export type EnvSchema = Record<string, EnvDeclaration>;

/** Whether the declaration accepts this value. In a template every value is a text, a number included. */
export function accepts(declaration: Pick<EnvDeclaration, "type" | "options">, value: string): boolean {
  if (value === "" || value !== value.trim() || value.length > MAX_ENV_VALUE) return false;
  if (declaration.options && !declaration.options.includes(value)) return false;
  if (declaration.type === "number") return /^-?\d+(\.\d+)?$/.test(value);
  if (declaration.type === "url") return /^https?:\/\//i.test(value) && URL.canParse(value);
  return true;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** Checks the content of env.json. `problems` is empty when all of it is valid. */
export function parseEnvSchema(raw: unknown): { schema: EnvSchema; problems: string[] } {
  const schema: EnvSchema = {};
  const problems: string[] = [];
  if (!isObject(raw)) return { schema, problems: ['it must be one object: { "NAME": { "description": "..." } }.'] };
  for (const [name, entry] of Object.entries(raw)) {
    const problem = (text: string) => void problems.push(`${name}: ${text}`);
    if (!ENV_NAME.test(name)) {
      problem("a name has only CAPITALS, numbers and _, starts with a letter and has at most 64 characters.");
      continue;
    }
    if (!isObject(entry)) {
      problem('it must be an object, such as { "description": "..." }.');
      continue;
    }
    const before = problems.length;
    for (const field of Object.keys(entry)) if (!FIELDS.includes(field)) problem(`"${field}" is not a field (${FIELDS.join(", ")}). Values are filled in at /admin/env.`);
    const { description = "", type = "text", options, default: fallback } = entry;
    if (typeof description !== "string") problem('"description" must be a text.');
    if (!TYPES.includes(type as EnvDeclaration["type"])) problem(`"type" must be one of ${TYPES.join(", ")}.`);
    if (options !== undefined && (!Array.isArray(options) || options.length === 0 || !options.every((option) => typeof option === "string"))) problem('"options" must be a list of texts.');
    if (fallback !== undefined && typeof fallback !== "string") problem('"default" must be a text, in quotes.');
    if (problems.length > before) continue;

    const declaration = { description, type, ...(options ? { options } : {}), ...(fallback !== undefined ? { default: fallback } : {}) } as EnvDeclaration;
    for (const option of declaration.options ?? []) if (!accepts({ type: declaration.type }, option)) problem(`the option ${JSON.stringify(option)} is not a valid ${declaration.type}.`);
    if (declaration.default !== undefined && !accepts(declaration, declaration.default)) {
      problem(`the default ${JSON.stringify(declaration.default)} is not ${declaration.options ? "one of the options" : `a valid ${declaration.type}`}. For no default, leave the field out.`);
    }
    if (problems.length === before) schema[name] = declaration;
  }
  return { schema, problems };
}

/** The names a template uses, as env.NAME or env["NAME"]. Text, comments and {% raw %} do not count. */
export function envNames(source: string, file: string): string[] {
  const names = new Set<string>();
  let chunks: ReturnType<typeof lex>;
  try {
    chunks = lex(source, file);
  } catch {
    return []; // A broken template says so, with the line, when it is opened.
  }
  for (const chunk of chunks) {
    if (chunk.type === "text") continue;
    chunk.tokens.forEach((token, i) => {
      if (token.type !== "name" || token.value !== "env" || chunk.tokens[i - 1]?.value === ".") return;
      const [open, name] = [chunk.tokens[i + 1], chunk.tokens[i + 2]];
      const used = (open?.value === "." && name?.type === "name") || (open?.value === "[" && name?.type === "string" && chunk.tokens[i + 3]?.value === "]");
      if (used && ENV_NAME.test(name!.value)) names.add(name!.value);
    });
  }
  return [...names];
}
