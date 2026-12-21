// Turns the chunks of the lexer into a tree. Expressions follow Jinja's
// precedence, from loosest to tightest:
//   a if c else b · or · and · not · comparisons, in, is · ~ · + - · * / // % · unary - · | filter · .attr [i] (call)
import { type Chunk, type Token, lex } from "./lexer.ts";
import { TemplateError } from "./values.ts";

export type Expr =
  | { k: "lit"; v: unknown; line: number }
  | { k: "name"; n: string; line: number }
  | { k: "attr"; o: Expr; n: string; line: number }
  | { k: "index"; o: Expr; i: Expr; line: number }
  | { k: "call"; f: Expr; args: Expr[]; kwargs: [string, Expr][]; line: number }
  | { k: "filter"; o: Expr; n: string; args: Expr[]; kwargs: [string, Expr][]; line: number }
  | { k: "bin"; op: string; a: Expr; b: Expr; line: number }
  | { k: "not"; a: Expr; line: number }
  | { k: "neg"; a: Expr; line: number }
  | { k: "test"; a: Expr; n: string; neg: boolean; args: Expr[]; line: number }
  | { k: "cond"; c: Expr; a: Expr; b: Expr | null; line: number }
  | { k: "list"; items: Expr[]; line: number }
  | { k: "dict"; entries: [Expr, Expr][]; line: number };

export type Node =
  | { k: "text"; v: string; line: number }
  | { k: "output"; e: Expr; line: number }
  | { k: "if"; branches: { c: Expr; body: Node[] }[]; else: Node[]; line: number }
  | { k: "for"; targets: string[]; iter: Expr; body: Node[]; else: Node[]; line: number }
  | { k: "set"; targets: string[]; e: Expr; line: number }
  | { k: "setblock"; target: string; body: Node[]; line: number }
  | { k: "include"; e: Expr; line: number }
  | { k: "extends"; e: Expr; line: number }
  | { k: "block"; name: string; body: Node[]; line: number }
  | { k: "macro"; name: string; params: { name: string; def: Expr | null }[]; body: Node[]; line: number }
  | { k: "import"; e: Expr; alias: string; line: number }
  | { k: "fromimport"; e: Expr; names: [string, string][]; line: number };

export interface Template {
  file: string;
  body: Node[];
  /** Set when the template starts with `{% extends %}`. */
  parent: Expr | null;
  blocks: Map<string, Node[]>;
  macros: Map<string, Extract<Node, { k: "macro" }>>;
}

export function parse(source: string, file: string): Template {
  const chunks = lex(source, file);
  const parser = new Parser(chunks, file);
  const body = parser.nodes([]);
  const template: Template = { file, body, parent: null, blocks: new Map(), macros: new Map() };
  const visit = (nodes: Node[], top: boolean) => {
    for (const node of nodes) {
      if (node.k === "extends") {
        if (!top) throw new TemplateError("{% extends %} must be at the top level of the template.", file, node.line);
        if (template.parent) throw new TemplateError("A template can extend only one other.", file, node.line);
        template.parent = node.e;
      } else if (node.k === "block") {
        if (template.blocks.has(node.name)) throw new TemplateError(`Block "${node.name}" is defined twice.`, file, node.line);
        template.blocks.set(node.name, node.body);
        visit(node.body, false);
      } else if (node.k === "macro") {
        if (top) template.macros.set(node.name, node);
      } else if (node.k === "if") {
        for (const branch of node.branches) visit(branch.body, false);
        visit(node.else, false);
      } else if (node.k === "for") {
        visit(node.body, false);
        visit(node.else, false);
      }
    }
  };
  visit(body, true);
  return template;
}

class Parser {
  #chunks: Chunk[];
  #at = 0;
  #file: string;
  constructor(chunks: Chunk[], file: string) {
    this.#chunks = chunks;
    this.#file = file;
  }

  error(message: string, line: number): never {
    throw new TemplateError(message, this.#file, line);
  }

  /** Parses nodes until one of the `ends` tags (which is left unconsumed) or the end. */
  nodes(ends: string[]): Node[] {
    const out: Node[] = [];
    while (this.#at < this.#chunks.length) {
      const chunk = this.#chunks[this.#at]!;
      if (chunk.type === "text") {
        out.push({ k: "text", v: chunk.value, line: chunk.line });
        this.#at++;
      } else if (chunk.type === "output") {
        const tokens = new Tokens(chunk.tokens, this.#file);
        const e = expression(tokens);
        tokens.end();
        out.push({ k: "output", e, line: chunk.line });
        this.#at++;
      } else {
        const name = chunk.tokens[0];
        if (!name || name.type !== "name") this.error("A tag needs a name, like {% if %} or {% for %}.", chunk.line);
        if (ends.includes(name.value)) return out;
        this.#at++;
        out.push(this.statement(name.value, new Tokens(chunk.tokens.slice(1), this.#file), chunk.line));
      }
    }
    if (ends.length > 0) this.error(`Missing {% ${ends.at(-1)} %}.`, this.#chunks.at(-1)?.line ?? 1);
    return out;
  }

  /** The current tag's name and its tokens; consumes it. */
  take(): { name: string; tokens: Tokens; line: number } {
    const chunk = this.#chunks[this.#at++] as Extract<Chunk, { type: "tag" }>;
    return { name: chunk.tokens[0]!.value, tokens: new Tokens(chunk.tokens.slice(1), this.#file), line: chunk.line };
  }

  statement(name: string, t: Tokens, line: number): Node {
    switch (name) {
      case "if": {
        const branches = [{ c: expression(t), body: [] as Node[] }];
        t.end();
        let otherwise: Node[] = [];
        for (;;) {
          branches.at(-1)!.body = this.nodes(["elif", "else", "endif"]);
          const next = this.take();
          if (next.name === "elif") {
            branches.push({ c: expression(next.tokens), body: [] });
            next.tokens.end();
            continue;
          }
          if (next.name === "else") {
            next.tokens.end();
            otherwise = this.nodes(["endif"]);
            this.take().tokens.end();
          } else next.tokens.end();
          break;
        }
        return { k: "if", branches, else: otherwise, line };
      }
      case "for": {
        const targets = [t.name()];
        while (t.accept(",")) targets.push(t.name());
        t.keyword("in");
        const iter = expression(t, false);
        t.end();
        const body = this.nodes(["else", "endfor"]);
        let otherwise: Node[] = [];
        const next = this.take();
        next.tokens.end();
        if (next.name === "else") {
          otherwise = this.nodes(["endfor"]);
          this.take().tokens.end();
        }
        return { k: "for", targets, iter, body, else: otherwise, line };
      }
      case "set": {
        const targets = [t.name()];
        while (t.accept(",")) targets.push(t.name());
        if (t.peek().type === "end") {
          if (targets.length > 1) this.error("A {% set %} block assigns one name.", line);
          const body = this.nodes(["endset"]);
          this.take().tokens.end();
          return { k: "setblock", target: targets[0]!, body, line };
        }
        t.expect("=");
        const e = expression(t);
        t.end();
        return { k: "set", targets, e, line };
      }
      case "include": {
        const e = expression(t);
        t.end();
        return { k: "include", e, line };
      }
      case "extends": {
        const e = expression(t);
        t.end();
        return { k: "extends", e, line };
      }
      case "block": {
        const blockName = t.name();
        t.end();
        const body = this.nodes(["endblock"]);
        const end = this.take();
        if (end.tokens.peek().type === "name" && end.tokens.name() !== blockName) this.error(`{% endblock %} closes "${blockName}" with another name.`, end.line);
        end.tokens.end();
        return { k: "block", name: blockName, body, line };
      }
      case "macro": {
        const macroName = t.name();
        const params: { name: string; def: Expr | null }[] = [];
        t.expect("(");
        if (!t.accept(")")) {
          do {
            const param = t.name();
            params.push({ name: param, def: t.accept("=") ? expression(t) : null });
          } while (t.accept(","));
          t.expect(")");
        }
        t.end();
        const body = this.nodes(["endmacro"]);
        this.take().tokens.end();
        return { k: "macro", name: macroName, params, body, line };
      }
      case "import": {
        const e = expression(t);
        t.keyword("as");
        const alias = t.name();
        t.end();
        return { k: "import", e, alias, line };
      }
      case "from": {
        const e = expression(t);
        t.keyword("import");
        const names: [string, string][] = [];
        do {
          const imported = t.name();
          names.push([imported, t.acceptKeyword("as") ? t.name() : imported]);
        } while (t.accept(","));
        t.end();
        return { k: "fromimport", e, names, line };
      }
      default:
        return this.error(`Unknown tag {% ${name} %}. Supported: if, for, set, include, extends, block, macro, import, from, raw.`, line);
    }
  }
}

class Tokens {
  #tokens: Token[];
  #at = 0;
  readonly file: string;
  constructor(tokens: Token[], file: string) {
    this.#tokens = tokens.length > 0 && tokens.at(-1)!.type === "end" ? tokens : [...tokens, { type: "end", value: "", line: tokens.at(-1)?.line ?? 1 }];
    this.file = file;
  }
  peek(offset = 0): Token {
    return this.#tokens[Math.min(this.#at + offset, this.#tokens.length - 1)]!;
  }
  next(): Token {
    const token = this.peek();
    if (this.#at < this.#tokens.length - 1) this.#at++;
    return token;
  }
  error(message: string): never {
    throw new TemplateError(message, this.file, this.peek().line);
  }
  accept(op: string): boolean {
    const token = this.peek();
    if (token.type === "op" && token.value === op) {
      this.#at++;
      return true;
    }
    return false;
  }
  acceptKeyword(word: string): boolean {
    const token = this.peek();
    if (token.type === "name" && token.value === word) {
      this.#at++;
      return true;
    }
    return false;
  }
  expect(op: string): void {
    if (!this.accept(op)) this.error(`Expected "${op}"${this.describe()}.`);
  }
  keyword(word: string): void {
    if (!this.acceptKeyword(word)) this.error(`Expected "${word}"${this.describe()}.`);
  }
  name(): string {
    const token = this.peek();
    if (token.type !== "name" || KEYWORDS.has(token.value)) this.error(`Expected a name${this.describe()}.`);
    this.#at++;
    return token.value;
  }
  end(): void {
    if (this.peek().type !== "end") this.error(`Unexpected ${JSON.stringify(this.peek().value)}.`);
  }
  describe(): string {
    const token = this.peek();
    return token.type === "end" ? " before the end of the tag" : `, found ${JSON.stringify(token.value)}`;
  }
}

const KEYWORDS = new Set(["and", "or", "not", "in", "is", "if", "else", "true", "false", "none", "True", "False", "None"]);

function expression(t: Tokens, allowConditional = true): Expr {
  const value = or(t);
  if (allowConditional && t.peek().type === "name" && t.peek().value === "if") {
    const line = t.next().line;
    const c = or(t);
    const b = t.acceptKeyword("else") ? expression(t) : null;
    return { k: "cond", c, a: value, b, line };
  }
  return value;
}

function or(t: Tokens): Expr {
  let left = and(t);
  while (t.peek().type === "name" && t.peek().value === "or") {
    const line = t.next().line;
    left = { k: "bin", op: "or", a: left, b: and(t), line };
  }
  return left;
}

function and(t: Tokens): Expr {
  let left = not(t);
  while (t.peek().type === "name" && t.peek().value === "and") {
    const line = t.next().line;
    left = { k: "bin", op: "and", a: left, b: not(t), line };
  }
  return left;
}

function not(t: Tokens): Expr {
  if (t.peek().type === "name" && t.peek().value === "not") {
    const line = t.next().line;
    return { k: "not", a: not(t), line };
  }
  return compare(t);
}

const COMPARISONS = new Set(["==", "!=", "<", ">", "<=", ">="]);

function compare(t: Tokens): Expr {
  let left = concat(t);
  for (;;) {
    const token = t.peek();
    if (token.type === "op" && COMPARISONS.has(token.value)) {
      t.next();
      left = { k: "bin", op: token.value, a: left, b: concat(t), line: token.line };
    } else if (token.type === "name" && token.value === "in") {
      t.next();
      left = { k: "bin", op: "in", a: left, b: concat(t), line: token.line };
    } else if (token.type === "name" && token.value === "not" && t.peek(1).type === "name" && t.peek(1).value === "in") {
      t.next();
      t.next();
      left = { k: "not", a: { k: "bin", op: "in", a: left, b: concat(t), line: token.line }, line: token.line };
    } else if (token.type === "name" && token.value === "is") {
      t.next();
      const neg = t.acceptKeyword("not");
      const nameToken = t.next();
      if (nameToken.type !== "name") t.error("Expected the name of a test after \"is\", like \"is defined\".");
      const args: Expr[] = [];
      if (t.accept("(")) {
        if (!t.accept(")")) {
          do args.push(expression(t));
          while (t.accept(","));
          t.expect(")");
        }
      }
      left = { k: "test", a: left, n: nameToken.value, neg, args, line: token.line };
    } else return left;
  }
}

function concat(t: Tokens): Expr {
  let left = additive(t);
  while (t.peek().type === "op" && t.peek().value === "~") {
    const line = t.next().line;
    left = { k: "bin", op: "~", a: left, b: additive(t), line };
  }
  return left;
}

function additive(t: Tokens): Expr {
  let left = multiplicative(t);
  while (t.peek().type === "op" && (t.peek().value === "+" || t.peek().value === "-")) {
    const token = t.next();
    left = { k: "bin", op: token.value, a: left, b: multiplicative(t), line: token.line };
  }
  return left;
}

function multiplicative(t: Tokens): Expr {
  let left = unary(t);
  while (t.peek().type === "op" && ["*", "/", "//", "%"].includes(t.peek().value)) {
    const token = t.next();
    left = { k: "bin", op: token.value, a: left, b: unary(t), line: token.line };
  }
  return left;
}

function unary(t: Tokens): Expr {
  if (t.peek().type === "op" && t.peek().value === "-") {
    const line = t.next().line;
    return { k: "neg", a: unary(t), line };
  }
  if (t.peek().type === "op" && t.peek().value === "+") {
    t.next();
    return unary(t);
  }
  return filtered(t);
}

function filtered(t: Tokens): Expr {
  let value = postfix(t);
  while (t.accept("|")) {
    const token = t.peek();
    const n = t.name();
    const { args, kwargs } = t.peek().type === "op" && t.peek().value === "(" ? callArgs(t) : { args: [], kwargs: [] };
    value = { k: "filter", o: value, n, args, kwargs, line: token.line };
  }
  return value;
}

function callArgs(t: Tokens): { args: Expr[]; kwargs: [string, Expr][] } {
  t.expect("(");
  const args: Expr[] = [];
  const kwargs: [string, Expr][] = [];
  if (!t.accept(")")) {
    do {
      if (t.peek().type === "op" && t.peek().value === ")") break; // trailing comma
      if (t.peek().type === "name" && t.peek(1).type === "op" && t.peek(1).value === "=") {
        const key = t.next().value;
        t.next();
        kwargs.push([key, expression(t)]);
      } else {
        if (kwargs.length > 0) t.error("Positional arguments must come before named ones.");
        args.push(expression(t));
      }
    } while (t.accept(","));
    t.expect(")");
  }
  return { args, kwargs };
}

function postfix(t: Tokens): Expr {
  let value = primary(t);
  for (;;) {
    const token = t.peek();
    if (token.type !== "op") return value;
    if (token.value === ".") {
      t.next();
      const nameToken = t.next();
      if (nameToken.type !== "name" && nameToken.type !== "number") t.error('Expected a name after ".".');
      value = { k: "attr", o: value, n: nameToken.value, line: token.line };
    } else if (token.value === "[") {
      t.next();
      const i = expression(t);
      t.expect("]");
      value = { k: "index", o: value, i, line: token.line };
    } else if (token.value === "(") {
      const { args, kwargs } = callArgs(t);
      value = { k: "call", f: value, args, kwargs, line: token.line };
    } else return value;
  }
}

function primary(t: Tokens): Expr {
  const token = t.next();
  const line = token.line;
  if (token.type === "number") return { k: "lit", v: Number(token.value), line };
  if (token.type === "string") {
    // Adjacent strings join, as in Jinja: "a" "b" is "ab".
    let value = token.value;
    while (t.peek().type === "string") value += t.next().value;
    return { k: "lit", v: value, line };
  }
  if (token.type === "name") {
    if (token.value === "true" || token.value === "True") return { k: "lit", v: true, line };
    if (token.value === "false" || token.value === "False") return { k: "lit", v: false, line };
    if (token.value === "none" || token.value === "None") return { k: "lit", v: null, line };
    if (KEYWORDS.has(token.value)) throw new TemplateError(`Unexpected "${token.value}".`, t.file, line);
    return { k: "name", n: token.value, line };
  }
  if (token.type === "op" && token.value === "(") {
    const value = expression(t);
    t.expect(")");
    return value;
  }
  if (token.type === "op" && token.value === "[") {
    const items: Expr[] = [];
    if (!t.accept("]")) {
      do {
        if (t.peek().type === "op" && t.peek().value === "]") break;
        items.push(expression(t));
      } while (t.accept(","));
      t.expect("]");
    }
    return { k: "list", items, line };
  }
  if (token.type === "op" && token.value === "{") {
    const entries: [Expr, Expr][] = [];
    if (!t.accept("}")) {
      do {
        if (t.peek().type === "op" && t.peek().value === "}") break;
        const key = expression(t);
        t.expect(":");
        entries.push([key, expression(t)]);
      } while (t.accept(","));
      t.expect("}");
    }
    return { k: "dict", entries, line };
  }
  throw new TemplateError(token.type === "end" ? "The expression ends too early." : `Unexpected ${JSON.stringify(token.value)}.`, t.file, line);
}
