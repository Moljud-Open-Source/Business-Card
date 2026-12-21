// The interpreter. It walks the tree from the parser; there is no code
// generation, so it runs where `eval` and `new Function` are not allowed.
//
// Templates are read through `load(path)`, a path relative to the site folder
// ("_layouts/base.html"). Values from the outside are plain JSON-like data:
// attributes are read only from an object's own keys, never from prototypes.
import { type Expr, type Node, type Template, parse } from "./parser.ts";
import { RenderFailure, SECRET_MISUSE, SafeString, type SecretPart, SecretValue, TemplateError, escapeHtml, holdsSecret } from "./values.ts";

/** Where a function or filter is being called from, and the state of the current render. */
export interface CallContext {
  file: string;
  line: number;
  /** Whatever the caller of `render` passed as `state` (for example, counters shared by `fetch`). */
  state: unknown;
  env: Environment;
}

export type Filter = (value: unknown, args: unknown[], kwargs: Record<string, unknown>, ctx: CallContext) => unknown;

/** A function a template can call. Only functions marked `acceptsSecrets` receive opaque secrets. */
export class TemplateFunction {
  readonly name: string;
  readonly fn: (args: unknown[], kwargs: Record<string, unknown>, ctx: CallContext) => unknown;
  readonly acceptsSecrets: boolean;
  constructor(name: string, fn: (args: unknown[], kwargs: Record<string, unknown>, ctx: CallContext) => unknown, acceptsSecrets = false) {
    this.name = name;
    this.fn = fn;
    this.acceptsSecrets = acceptsSecrets;
  }
}

class Macro {
  readonly node: Extract<Node, { k: "macro" }>;
  readonly file: string;
  readonly scope: Scope;
  constructor(node: Extract<Node, { k: "macro" }>, file: string, scope: Scope) {
    this.node = node;
    this.file = file;
    this.scope = scope;
  }
}

class Scope {
  readonly vars = new Map<string, unknown>();
  readonly parent: Scope | null;
  constructor(parent: Scope | null) {
    this.parent = parent;
  }
  get(name: string): unknown {
    for (let scope: Scope | null = this; scope; scope = scope.parent) if (scope.vars.has(name)) return scope.vars.get(name);
    return undefined;
  }
  has(name: string): boolean {
    for (let scope: Scope | null = this; scope; scope = scope.parent) if (scope.vars.has(name)) return true;
    return false;
  }
}

export interface EnvironmentOptions {
  /** The source of a template, or null when there is no such file. */
  load: (path: string) => string | null;
  filters?: Record<string, Filter>;
  /** Values and functions every template sees. */
  globals?: Record<string, unknown>;
  /** How deep include, extends and import may nest. */
  maxDepth?: number;
}

const MAX_LOOP_STEPS = 200_000;
const MAX_OUTPUT = 8 * 1024 * 1024;

interface Run {
  state: unknown;
  depth: number;
  steps: number;
  size: number;
}

/** How `{{ }}` escapes in a template: HTML for markup files, nothing for CSS, JS, JSON and text. */
export function escapeMode(path: string): "html" | "none" {
  return /\.(html?|xml|svg)$/i.test(path) ? "html" : "none";
}

export class Environment {
  readonly filters: Record<string, Filter>;
  readonly globals: Record<string, unknown>;
  readonly maxDepth: number;
  #load: (path: string) => string | null;
  #cache = new Map<string, Template>();

  constructor(options: EnvironmentOptions) {
    this.#load = options.load;
    this.filters = { ...(options.filters ?? {}) };
    this.globals = { ...(options.globals ?? {}) };
    this.maxDepth = options.maxDepth ?? 10;
  }

  /** The parsed template at `path`, or a TemplateError naming the file that asked for it. */
  template(path: string, from = path, line = 0): Template {
    const clean = normalize(path);
    if (clean === null) throw new TemplateError(`"${path}" is not a valid template path.`, from, line);
    const cached = this.#cache.get(clean);
    if (cached) return cached;
    const source = this.#load(clean);
    if (source === null) throw new TemplateError(`Template "${clean}" not found.`, from, line, "TEMPLATE_NOT_FOUND");
    const parsed = parse(source, clean);
    this.#cache.set(clean, parsed);
    return parsed;
  }

  exists(path: string): boolean {
    const clean = normalize(path);
    return clean !== null && (this.#cache.has(clean) || this.#load(clean) !== null);
  }

  /** Render the template at `path` with `vars` on top of the globals. */
  async render(path: string, vars: Record<string, unknown> = {}, state: unknown = null): Promise<string> {
    const template = this.template(path);
    const run: Run = { state, depth: 0, steps: 0, size: 0 };
    const scope = new Scope(this.#globalScope());
    for (const [key, value] of Object.entries(vars)) scope.vars.set(key, value);
    return this.#renderTemplate(template, scope, run, new Map());
  }

  /** Render a template given as text (used by tests and by the live examples of the docs). */
  async renderString(source: string, vars: Record<string, unknown> = {}, name = "inline.html", state: unknown = null): Promise<string> {
    const template = parse(source, name);
    const run: Run = { state, depth: 0, steps: 0, size: 0 };
    const scope = new Scope(this.#globalScope());
    for (const [key, value] of Object.entries(vars)) scope.vars.set(key, value);
    return this.#renderTemplate(template, scope, run, new Map());
  }

  #globalScope(): Scope {
    const scope = new Scope(null);
    for (const [key, value] of Object.entries(this.globals)) scope.vars.set(key, value);
    return scope;
  }

  /** Renders a template, following its chain of `extends`. `blocks` holds the overrides from the children, child first. */
  async #renderTemplate(template: Template, scope: Scope, run: Run, blocks: Map<string, { body: Node[]; file: string }[]>): Promise<string> {
    if (run.depth > this.maxDepth) throw new TemplateError(`Templates nest more than ${this.maxDepth} levels (include, extends or import).`, template.file, 1, "TEMPLATE_TOO_DEEP");
    const merged = new Map(blocks);
    for (const [name, body] of template.blocks) merged.set(name, [...(merged.get(name) ?? []), { body, file: template.file }]);
    if (template.parent) {
      // A child renders nothing of its own outside blocks; its sets, imports and macros still run.
      for (const node of template.body) {
        if (node.k === "set" || node.k === "import" || node.k === "fromimport" || node.k === "macro") await this.#node(node, template.file, scope, run, merged, []);
      }
      const parentPath = await this.#eval(template.parent, template.file, scope, run);
      if (typeof parentPath !== "string") throw new TemplateError("{% extends %} needs a template path in quotes.", template.file, 1);
      const parent = this.template(parentPath, template.file, 1);
      run.depth++;
      try {
        return await this.#renderTemplate(parent, scope, run, merged);
      } finally {
        run.depth--;
      }
    }
    const out: string[] = [];
    await this.#nodes(template.body, template.file, scope, run, merged, out);
    return out.join("");
  }

  async #nodes(nodes: Node[], file: string, scope: Scope, run: Run, blocks: Map<string, { body: Node[]; file: string }[]>, out: string[]): Promise<void> {
    for (const node of nodes) await this.#node(node, file, scope, run, blocks, out);
  }

  #write(out: string[], text: string, run: Run, file: string, line: number): void {
    run.size += text.length;
    if (run.size > MAX_OUTPUT) throw new TemplateError("The page grew past 8 MB.", file, line, "TEMPLATE_TOO_LARGE");
    out.push(text);
  }

  async #node(node: Node, file: string, scope: Scope, run: Run, blocks: Map<string, { body: Node[]; file: string }[]>, out: string[]): Promise<void> {
    try {
      switch (node.k) {
        case "text":
          this.#write(out, node.v, run, file, node.line);
          return;
        case "output": {
          const value = await this.#eval(node.e, file, scope, run);
          this.#write(out, this.print(value, escapeMode(file)), run, file, node.line);
          return;
        }
        case "if": {
          for (const branch of node.branches) {
            if (truthy(await this.#eval(branch.c, file, scope, run))) return await this.#nodes(branch.body, file, scope, run, blocks, out);
          }
          return await this.#nodes(node.else, file, scope, run, blocks, out);
        }
        case "for": {
          const iterable = await this.#eval(node.iter, file, scope, run);
          if (holdsSecret(iterable)) throw new RenderFailure(SECRET_MISUSE, "SECRET_MISUSE");
          const items = toList(iterable);
          if (items.length === 0) return await this.#nodes(node.else, file, scope, run, blocks, out);
          for (let index = 0; index < items.length; index++) {
            if (++run.steps > MAX_LOOP_STEPS) throw new RenderFailure(`Loops ran more than ${MAX_LOOP_STEPS} times in one page.`, "TEMPLATE_TOO_LONG");
            const inner = new Scope(scope);
            const item = items[index];
            if (node.targets.length === 1) inner.vars.set(node.targets[0]!, item);
            else {
              const parts = Array.isArray(item) ? item : [];
              node.targets.forEach((target, i) => inner.vars.set(target, parts[i]));
            }
            inner.vars.set("loop", {
              index: index + 1, index0: index, revindex: items.length - index, revindex0: items.length - index - 1,
              first: index === 0, last: index === items.length - 1, length: items.length,
              previtem: index > 0 ? items[index - 1] : undefined, nextitem: index < items.length - 1 ? items[index + 1] : undefined,
            });
            await this.#nodes(node.body, file, inner, run, blocks, out);
          }
          return;
        }
        case "set": {
          const value = await this.#eval(node.e, file, scope, run);
          if (holdsSecret(value)) throw new RenderFailure(SECRET_MISUSE, "SECRET_MISUSE");
          if (node.targets.length === 1) scope.vars.set(node.targets[0]!, value);
          else {
            const parts = Array.isArray(value) ? value : [];
            node.targets.forEach((target, i) => scope.vars.set(target, parts[i]));
          }
          return;
        }
        case "setblock": {
          const inner: string[] = [];
          await this.#nodes(node.body, file, scope, run, blocks, inner);
          scope.vars.set(node.target, new SafeString(inner.join("")));
          return;
        }
        case "include": {
          const path = await this.#eval(node.e, file, scope, run);
          if (typeof path !== "string") throw new RenderFailure("{% include %} needs a template path in quotes.");
          const template = this.template(path, file, node.line);
          run.depth++;
          try {
            this.#write(out, await this.#renderTemplate(template, new Scope(scope), run, new Map()), run, file, node.line);
          } finally {
            run.depth--;
          }
          return;
        }
        case "extends":
          return; // handled by #renderTemplate
        case "block": {
          const chain = blocks.get(node.name) ?? [{ body: node.body, file }];
          await this.#block(chain, 0, scope, run, blocks, out);
          return;
        }
        case "macro":
          scope.vars.set(node.name, new Macro(node, file, scope));
          return;
        case "import": {
          scope.vars.set(node.alias, await this.#import(node.e, file, node.line, scope, run));
          return;
        }
        case "fromimport": {
          const namespace = await this.#import(node.e, file, node.line, scope, run);
          for (const [name, alias] of node.names) {
            if (!Object.hasOwn(namespace, name)) throw new RenderFailure(`"${name}" is not defined in the imported template.`);
            scope.vars.set(alias, namespace[name]);
          }
          return;
        }
      }
    } catch (error) {
      throw located(error, file, node.line);
    }
  }

  async #block(chain: { body: Node[]; file: string }[], level: number, scope: Scope, run: Run, blocks: Map<string, { body: Node[]; file: string }[]>, out: string[]): Promise<void> {
    const entry = chain[level]!;
    const inner = new Scope(scope);
    if (level + 1 < chain.length) {
      inner.vars.set("super", new TemplateFunction("super", async () => {
        const parentOut: string[] = [];
        await this.#block(chain, level + 1, scope, run, blocks, parentOut);
        return new SafeString(parentOut.join(""));
      }));
    }
    await this.#nodes(entry.body, entry.file, inner, run, blocks, out);
  }

  async #import(e: Expr, file: string, line: number, scope: Scope, run: Run): Promise<Record<string, unknown>> {
    const path = await this.#eval(e, file, scope, run);
    if (typeof path !== "string") throw new RenderFailure("{% import %} needs a template path in quotes.");
    const template = this.template(path, file, line);
    const own = new Scope(this.#globalScope());
    run.depth++;
    try {
      if (run.depth > this.maxDepth) throw new RenderFailure(`Templates nest more than ${this.maxDepth} levels.`, "TEMPLATE_TOO_DEEP");
      for (const node of template.body) {
        if (node.k === "macro" || node.k === "set" || node.k === "import" || node.k === "fromimport") await this.#node(node, template.file, own, run, new Map(), []);
      }
    } finally {
      run.depth--;
    }
    return Object.fromEntries(own.vars);
  }

  /** A value as text in the output. Opaque secrets never reach it. */
  print(value: unknown, mode: "html" | "none"): string {
    if (value instanceof SafeString) return value.value;
    if (holdsSecret(value)) throw new RenderFailure(SECRET_MISUSE, "SECRET_MISUSE");
    const text = stringify(value);
    return mode === "html" ? escapeHtml(text) : text;
  }

  async #eval(e: Expr, file: string, scope: Scope, run: Run): Promise<unknown> {
    try {
      return await this.#evaluate(e, file, scope, run);
    } catch (error) {
      throw located(error, file, e.line);
    }
  }

  async #evaluate(e: Expr, file: string, scope: Scope, run: Run): Promise<unknown> {
    switch (e.k) {
      case "lit":
        return e.v;
      case "name":
        return scope.get(e.n);
      case "attr":
        return getAttr(await this.#eval(e.o, file, scope, run), e.n);
      case "index": {
        const target = await this.#eval(e.o, file, scope, run);
        const key = await this.#eval(e.i, file, scope, run);
        if (typeof key === "number" && (Array.isArray(target) || typeof target === "string")) {
          const at = key < 0 ? target.length + key : key;
          return Array.isArray(target) ? target[at] : target[at];
        }
        if (holdsSecret(key)) throw new RenderFailure(SECRET_MISUSE, "SECRET_MISUSE");
        return getAttr(target, String(key));
      }
      case "list": {
        const items: unknown[] = [];
        for (const item of e.items) items.push(await this.#eval(item, file, scope, run));
        return items;
      }
      case "dict": {
        const dict: Record<string, unknown> = {};
        for (const [key, value] of e.entries) {
          const name = await this.#eval(key, file, scope, run);
          if (holdsSecret(name)) throw new RenderFailure(SECRET_MISUSE, "SECRET_MISUSE");
          Object.defineProperty(dict, stringify(name), { value: await this.#eval(value, file, scope, run), enumerable: true, writable: true, configurable: true });
        }
        return dict;
      }
      case "not": {
        const value = await this.#eval(e.a, file, scope, run);
        return !truthy(value);
      }
      case "neg": {
        const value = await this.#eval(e.a, file, scope, run);
        if (holdsSecret(value)) throw new RenderFailure(SECRET_MISUSE, "SECRET_MISUSE");
        return -toNumber(value);
      }
      case "cond":
        return truthy(await this.#eval(e.c, file, scope, run)) ? this.#eval(e.a, file, scope, run) : e.b ? this.#eval(e.b, file, scope, run) : undefined;
      case "bin": {
        if (e.op === "and") {
          const left = await this.#eval(e.a, file, scope, run);
          return truthy(left) ? this.#eval(e.b, file, scope, run) : left;
        }
        if (e.op === "or") {
          const left = await this.#eval(e.a, file, scope, run);
          return truthy(left) ? left : this.#eval(e.b, file, scope, run);
        }
        return binary(e.op, await this.#eval(e.a, file, scope, run), await this.#eval(e.b, file, scope, run));
      }
      case "test": {
        const value = await this.#eval(e.a, file, scope, run);
        const args: unknown[] = [];
        for (const arg of e.args) args.push(await this.#eval(arg, file, scope, run));
        const result = test(e.n, value, args);
        return e.neg ? !result : result;
      }
      case "filter": {
        const filter = this.filters[e.n];
        if (!filter) throw new RenderFailure(`Unknown filter "${e.n}".`);
        const value = await this.#eval(e.o, file, scope, run);
        const args: unknown[] = [];
        for (const arg of e.args) args.push(await this.#eval(arg, file, scope, run));
        const kwargs: Record<string, unknown> = {};
        for (const [key, arg] of e.kwargs) kwargs[key] = await this.#eval(arg, file, scope, run);
        if (holdsSecret(value) || holdsSecret(args) || holdsSecret(kwargs)) throw new RenderFailure(SECRET_MISUSE, "SECRET_MISUSE");
        return await filter(value, args, kwargs, { file, line: e.line, state: run.state, env: this });
      }
      case "call": {
        const callee = await this.#eval(e.f, file, scope, run);
        const args: unknown[] = [];
        for (const arg of e.args) args.push(await this.#eval(arg, file, scope, run));
        const kwargs: Record<string, unknown> = {};
        for (const [key, arg] of e.kwargs) kwargs[key] = await this.#eval(arg, file, scope, run);
        if (callee instanceof TemplateFunction) {
          if (!callee.acceptsSecrets && (holdsSecret(args) || holdsSecret(kwargs))) throw new RenderFailure(SECRET_MISUSE, "SECRET_MISUSE");
          return await callee.fn(args, kwargs, { file, line: e.line, state: run.state, env: this });
        }
        if (callee instanceof Macro) {
          if (holdsSecret(args) || holdsSecret(kwargs)) throw new RenderFailure(SECRET_MISUSE, "SECRET_MISUSE");
          return this.#callMacro(callee, args, kwargs, run);
        }
        throw new RenderFailure(callee === undefined ? "Calling something that is not defined." : "Calling something that is not a function or macro.");
      }
    }
  }

  async #callMacro(macro: Macro, args: unknown[], kwargs: Record<string, unknown>, run: Run): Promise<SafeString> {
    const { node } = macro;
    const scope = new Scope(macro.scope);
    if (args.length > node.params.length) throw new RenderFailure(`Macro "${node.name}" takes at most ${node.params.length} arguments.`);
    for (let i = 0; i < node.params.length; i++) {
      const param = node.params[i]!;
      if (i < args.length) scope.vars.set(param.name, args[i]);
      else if (Object.hasOwn(kwargs, param.name)) scope.vars.set(param.name, kwargs[param.name]);
      else scope.vars.set(param.name, param.def ? await this.#eval(param.def, macro.file, macro.scope, run) : undefined);
    }
    for (const key of Object.keys(kwargs)) {
      if (!node.params.some((param) => param.name === key)) throw new RenderFailure(`Macro "${node.name}" has no argument "${key}".`);
    }
    run.depth++;
    try {
      if (run.depth > this.maxDepth * 5) throw new RenderFailure("Macros call each other too deeply.", "TEMPLATE_TOO_DEEP");
      const out: string[] = [];
      await this.#nodes(node.body, macro.file, scope, run, new Map(), out);
      return new SafeString(out.join(""));
    } finally {
      run.depth--;
    }
  }
}

function located(error: unknown, file: string, line: number): unknown {
  if (error instanceof TemplateError) return error;
  if (error instanceof RenderFailure) return new TemplateError(error.message, file, line, error.code);
  if (error instanceof Error) return new TemplateError(error.message, file, line);
  return new TemplateError(String(error), file, line);
}

/** "a/../b" and absolute paths are refused; a leading "/" is ignored. */
function normalize(path: string): string | null {
  const clean = path.replace(/^\/+/, "");
  if (clean === "" || clean.split("/").some((part) => part === ".." || part === "." || part === "") || clean.includes("\\")) return null;
  return clean;
}

export function stringify(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (value instanceof SafeString) return value.value;
  if (value instanceof Date) return value.toISOString();
  if (value instanceof TemplateFunction || value instanceof Macro) return "";
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return "";
  }
}

export function truthy(value: unknown): boolean {
  if (value instanceof SecretValue) throw new RenderFailure(SECRET_MISUSE, "SECRET_MISUSE");
  if (value instanceof SafeString) return value.value !== "";
  if (Array.isArray(value)) return value.length > 0;
  if (value !== null && typeof value === "object") return Object.keys(value).length > 0 || value instanceof TemplateFunction || value instanceof Macro;
  return Boolean(value);
}

function toNumber(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (value instanceof SafeString) value = value.value;
  if (typeof value === "string" && value.trim() !== "" && !Number.isNaN(Number(value))) return Number(value);
  throw new RenderFailure(`${JSON.stringify(stringify(value))} is not a number.`);
}

export function toList(value: unknown): unknown[] {
  if (value === undefined || value === null) return [];
  if (Array.isArray(value)) return value;
  if (typeof value === "string") return [...value];
  if (value instanceof SafeString) return [...value.value];
  if (typeof value === "object") return Object.keys(value);
  throw new RenderFailure("This value cannot be looped over.");
}

function plain(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) && !(value instanceof SafeString) && !(value instanceof SecretValue) && !(value instanceof TemplateFunction) && !(value instanceof Macro);
}

/** Reads `name` of `target`: own keys of data, plus a few methods of strings, lists and dicts. */
export function getAttr(target: unknown, name: string): unknown {
  if (target === undefined || target === null) return undefined;
  if (target instanceof SecretValue) throw new RenderFailure(SECRET_MISUSE, "SECRET_MISUSE");
  if (target instanceof SafeString) target = target.value;
  if (typeof target === "string") {
    if (name === "length") return target.length;
    return STRING_METHODS[name] ? method(name, (args) => STRING_METHODS[name]!(target as string, args)) : undefined;
  }
  if (Array.isArray(target)) {
    if (name === "length") return target.length;
    if (/^\d+$/.test(name)) return target[Number(name)];
    return undefined;
  }
  if (plain(target)) {
    if (Object.hasOwn(target, name)) return target[name];
    const dict = target;
    switch (name) {
      case "items": return method(name, () => Object.entries(dict));
      case "keys": return method(name, () => Object.keys(dict));
      case "values": return method(name, () => Object.values(dict));
      case "get": return method(name, (args) => (Object.hasOwn(dict, String(args[0])) ? dict[String(args[0])] : args[1]));
    }
  }
  return undefined;
}

function method(name: string, run: (args: unknown[]) => unknown): TemplateFunction {
  return new TemplateFunction(name, (args) => run(args));
}

const STRING_METHODS: Record<string, (text: string, args: unknown[]) => unknown> = {
  upper: (text) => text.toUpperCase(),
  lower: (text) => text.toLowerCase(),
  strip: (text) => text.trim(),
  startswith: (text, args) => text.startsWith(String(args[0] ?? "")),
  endswith: (text, args) => text.endsWith(String(args[0] ?? "")),
  split: (text, args) => (args[0] === undefined || args[0] === null ? text.trim().split(/\s+/).filter(Boolean) : text.split(String(args[0]))),
  replace: (text, args) => text.split(String(args[0] ?? "")).join(String(args[1] ?? "")),
};

function equals(a: unknown, b: unknown): boolean {
  if (a instanceof SafeString) a = a.value;
  if (b instanceof SafeString) b = b.value;
  if (a === b) return true;
  if ((a === undefined || a === null) && (b === undefined || b === null)) return true;
  if (typeof a === "object" && typeof b === "object" && a !== null && b !== null) return stringify(a) === stringify(b);
  return false;
}

function binary(op: string, a: unknown, b: unknown): unknown {
  if (op === "~") {
    if (a instanceof SecretValue || b instanceof SecretValue) {
      const parts: SecretPart[] = [];
      for (const side of [a, b]) {
        if (side instanceof SecretValue) parts.push(...side.parts);
        else if (holdsSecret(side) || (side !== null && typeof side === "object" && !(side instanceof SafeString))) throw new RenderFailure(SECRET_MISUSE, "SECRET_MISUSE");
        else parts.push({ text: stringify(side) });
      }
      return new SecretValue(parts);
    }
    return stringify(a) + stringify(b);
  }
  if (holdsSecret(a) || holdsSecret(b)) throw new RenderFailure(SECRET_MISUSE, "SECRET_MISUSE");
  if (a instanceof SafeString) a = a.value;
  if (b instanceof SafeString) b = b.value;
  switch (op) {
    case "==": return equals(a, b);
    case "!=": return !equals(a, b);
    case "<": case ">": case "<=": case ">=": {
      const left = typeof a === "string" && typeof b === "string" ? a : toNumber(a);
      const right = typeof a === "string" && typeof b === "string" ? b : toNumber(b);
      return op === "<" ? left < right : op === ">" ? left > right : op === "<=" ? left <= right : left >= right;
    }
    case "in": {
      if (typeof b === "string") return b.includes(stringify(a));
      if (Array.isArray(b)) return b.some((item) => equals(item, a));
      if (plain(b)) return Object.hasOwn(b, stringify(a));
      return false;
    }
    case "+": {
      if (typeof a === "string" && typeof b === "string") return a + b;
      if (Array.isArray(a) && Array.isArray(b)) return [...a, ...b];
      return toNumber(a) + toNumber(b);
    }
    case "-": return toNumber(a) - toNumber(b);
    case "*": return toNumber(a) * toNumber(b);
    case "/": {
      const divisor = toNumber(b);
      if (divisor === 0) throw new RenderFailure("Division by zero.");
      return toNumber(a) / divisor;
    }
    case "//": {
      const divisor = toNumber(b);
      if (divisor === 0) throw new RenderFailure("Division by zero.");
      return Math.floor(toNumber(a) / divisor);
    }
    case "%": {
      const divisor = toNumber(b);
      if (divisor === 0) throw new RenderFailure("Division by zero.");
      const left = toNumber(a);
      return ((left % divisor) + divisor) % divisor;
    }
  }
  throw new RenderFailure(`Unknown operator "${op}".`);
}

function test(name: string, value: unknown, args: unknown[]): boolean {
  if (value instanceof SecretValue && name !== "defined" && name !== "undefined") throw new RenderFailure(SECRET_MISUSE, "SECRET_MISUSE");
  switch (name) {
    case "defined": return value !== undefined;
    case "undefined": return value === undefined;
    case "none": return value === null;
    case "true": return value === true;
    case "false": return value === false;
    case "odd": return toNumber(value) % 2 !== 0;
    case "even": return toNumber(value) % 2 === 0;
    case "divisibleby": return toNumber(value) % toNumber(args[0]) === 0;
    case "string": return typeof value === "string" || value instanceof SafeString;
    case "number": return typeof value === "number";
    case "mapping": return plain(value);
    case "sequence": case "iterable": return Array.isArray(value) || typeof value === "string" || plain(value);
    case "empty": return !truthy(value);
    case "sameas": return value === args[0];
    case "eq": case "equalto": return equals(value, args[0]);
    case "startingwith": return typeof value === "string" && value.startsWith(stringify(args[0]));
  }
  throw new RenderFailure(`Unknown test "is ${name}".`);
}
