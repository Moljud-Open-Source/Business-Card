// Splits a template into text, `{{ output }}` and `{% tags %}`, and splits
// what is inside them into tokens. Comments `{# #}` disappear here. A dash on
// the inside of a delimiter (`{%-`, `-%}`, `{{-`, `-}}`, `{#-`, `-#}`) removes
// the white space on that side. `{% raw %}…{% endraw %}` is kept as text.
import { TemplateError } from "./values.ts";

export type Chunk =
  | { type: "text"; value: string; line: number }
  | { type: "output"; tokens: Token[]; line: number }
  | { type: "tag"; tokens: Token[]; line: number };

export type TokenType = "name" | "number" | "string" | "op" | "end";
export interface Token {
  type: TokenType;
  value: string;
  line: number;
}

const OPEN = /\{\{|\{%|\{#/g;

export function lex(source: string, file: string): Chunk[] {
  const chunks: Chunk[] = [];
  let index = 0;
  let line = 1;
  let trimNext = false;

  const pushText = (text: string, at: number) => {
    if (trimNext) text = text.replace(/^\s+/, "");
    trimNext = false;
    if (text !== "") chunks.push({ type: "text", value: text, line: at });
  };
  const trimLast = () => {
    const last = chunks.at(-1);
    if (last?.type === "text") {
      last.value = last.value.replace(/\s+$/, "");
      if (last.value === "") chunks.pop();
    }
  };
  const countLines = (text: string) => {
    for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) line++;
  };

  while (index < source.length) {
    OPEN.lastIndex = index;
    const found = OPEN.exec(source);
    if (!found) {
      pushText(source.slice(index), line);
      break;
    }
    const before = source.slice(index, found.index);
    const textLine = line;
    countLines(before);
    const kind = found[0];
    const close = kind === "{{" ? "}}" : kind === "{%" ? "%}" : "#}";
    const innerStart = found.index + 2;
    const end = kind === "{#" ? source.indexOf(close, innerStart) : closingIndex(source, innerStart, close);
    if (end < 0) throw new TemplateError(`"${kind}" is never closed with "${close}".`, file, line);
    let inner = source.slice(innerStart, end);
    const tagLine = line;
    const trimBefore = inner.startsWith("-");
    const trimAfter = inner.endsWith("-") && inner.length > 1;
    if (trimBefore) inner = inner.slice(1);
    if (trimAfter) inner = inner.slice(0, -1);

    pushText(before, textLine);
    if (trimBefore) trimLast();
    countLines(source.slice(innerStart, end + 2));
    index = end + 2;

    if (kind === "{#") {
      trimNext = trimAfter;
      continue;
    }
    const tokens = tokenize(inner, file, tagLine);
    if (kind === "{%" && tokens[0]?.value === "raw" && tokens.length === 2) {
      // Everything up to {% endraw %} is text, unparsed.
      const closing = /\{%-?\s*endraw\s*-?%\}/g;
      closing.lastIndex = index;
      const endRaw = closing.exec(source);
      if (!endRaw) throw new TemplateError('{% raw %} is never closed with {% endraw %}.', file, tagLine);
      let body = source.slice(index, endRaw.index);
      if (trimAfter) body = body.replace(/^\s+/, "");
      if (endRaw[0].startsWith("{%-")) body = body.replace(/\s+$/, "");
      if (body !== "") chunks.push({ type: "text", value: body, line });
      countLines(source.slice(index, endRaw.index + endRaw[0].length));
      index = endRaw.index + endRaw[0].length;
      trimNext = endRaw[0].endsWith("-%}");
      continue;
    }
    chunks.push({ type: kind === "{{" ? "output" : "tag", tokens, line: tagLine });
    trimNext = trimAfter;
  }
  return chunks;
}

/** Where `close` ends a tag that starts at `from`, skipping quoted text and balanced brackets. -1 if never. */
function closingIndex(source: string, from: number, close: string): number {
  let depth = 0;
  for (let i = from; i < source.length; i++) {
    const char = source[i]!;
    if (char === '"' || char === "'") {
      for (i++; i < source.length && source[i] !== char; i++) if (source[i] === "\\") i++;
      continue;
    }
    if (depth === 0 && source.startsWith(close, i)) return i;
    if (char === "{" || char === "[" || char === "(") depth++;
    else if ((char === "}" || char === "]" || char === ")") && depth > 0) depth--;
  }
  return -1;
}

const OPERATORS = ["==", "!=", "<=", ">=", "//", "+", "-", "*", "/", "%", "~", "<", ">", "(", ")", "[", "]", "{", "}", ",", ".", ":", "|", "="];

export function tokenize(text: string, file: string, startLine: number): Token[] {
  const tokens: Token[] = [];
  let line = startLine;
  let i = 0;
  while (i < text.length) {
    const char = text[i]!;
    if (char === "\n") {
      line++;
      i++;
      continue;
    }
    if (/\s/.test(char)) {
      i++;
      continue;
    }
    if (/[A-Za-z_]/.test(char)) {
      const match = /^[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(i))!;
      tokens.push({ type: "name", value: match[0], line });
      i += match[0].length;
      continue;
    }
    if (/[0-9]/.test(char)) {
      const match = /^[0-9]+(\.[0-9]+)?/.exec(text.slice(i))!;
      tokens.push({ type: "number", value: match[0], line });
      i += match[0].length;
      continue;
    }
    if (char === '"' || char === "'") {
      let value = "";
      let j = i + 1;
      for (; j < text.length && text[j] !== char; j++) {
        if (text[j] === "\\" && j + 1 < text.length) {
          const next = text[++j]!;
          value += next === "n" ? "\n" : next === "t" ? "\t" : next;
        } else {
          if (text[j] === "\n") line++;
          value += text[j];
        }
      }
      if (j >= text.length) throw new TemplateError("A text in quotes is never closed.", file, line);
      tokens.push({ type: "string", value, line });
      i = j + 1;
      continue;
    }
    const op = OPERATORS.find((candidate) => text.startsWith(candidate, i));
    if (!op) throw new TemplateError(`Unexpected character ${JSON.stringify(char)}.`, file, line);
    tokens.push({ type: "op", value: op, line });
    i += op.length;
  }
  tokens.push({ type: "end", value: "", line });
  return tokens;
}
