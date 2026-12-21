// A subset of CommonMark, with GitHub tables, for the docs. Raw HTML is never
// passed through: every character of the source is escaped. Headings get an
// `id` (their slug), so `/docs/engine#filters` works.
import { escapeHtml } from "./values.ts";

export interface Heading {
  level: number;
  text: string;
  id: string;
}

export function slugify(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[`*_~[\]()]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** The headings of a document, in order, with the ids `markdown` gives them. */
export function headings(source: string): Heading[] {
  const found: Heading[] = [];
  const used = new Map<string, number>();
  let fence: string | null = null;
  for (const line of source.replace(/\r\n?/g, "\n").split("\n")) {
    const fenceMatch = /^ {0,3}(```+|~~~+)/.exec(line);
    if (fenceMatch) {
      if (fence === null) fence = fenceMatch[1]![0]!;
      else if (fenceMatch[1]![0] === fence) fence = null;
      continue;
    }
    if (fence !== null) continue;
    const match = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (match) found.push({ level: match[1]!.length, text: plainText(match[2]!), id: uniqueId(slugify(plainText(match[2]!)) || "section", used) });
  }
  return found;
}

function uniqueId(base: string, used: Map<string, number>): string {
  const count = used.get(base) ?? 0;
  used.set(base, count + 1);
  return count === 0 ? base : `${base}-${count}`;
}

/** Inline markdown reduced to its text: `**a** [b](c)` → `a b`. */
function plainText(text: string): string {
  return text.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[`*_~]/g, "").replace(/\\(.)/g, "$1");
}

export function markdown(source: string): string {
  const lines = source.replace(/\r\n?/g, "\n").replace(/\t/g, "    ").split("\n");
  const used = new Map<string, number>();
  return blocks(lines, used).join("\n");
}

function blocks(lines: string[], used: Map<string, number>): string[] {
  const out: string[] = [];
  let i = 0;
  const isBlank = (line: string | undefined) => line === undefined || line.trim() === "";
  while (i < lines.length) {
    const line = lines[i]!;
    if (isBlank(line)) {
      i++;
      continue;
    }
    // Fenced code
    const fence = /^ {0,3}(```+|~~~+)\s*([\w+#.-]*)/.exec(line);
    if (fence) {
      const marker = fence[1]!;
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.trimStart().startsWith(marker)) body.push(lines[i++]!);
      i++;
      const lang = fence[2] ? ` class="language-${escapeHtml(fence[2])}"` : "";
      out.push(`<pre><code${lang}>${escapeHtml(body.join("\n"))}${body.length ? "\n" : ""}</code></pre>`);
      continue;
    }
    // Heading
    const heading = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      const level = heading[1]!.length;
      const id = uniqueId(slugify(plainText(heading[2]!)) || "section", used);
      out.push(`<h${level} id="${id}"><a class="anchor" href="#${id}" aria-hidden="true">#</a>${inline(heading[2]!)}</h${level}>`);
      i++;
      continue;
    }
    // Thematic break
    if (/^ {0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) {
      out.push("<hr>");
      i++;
      continue;
    }
    // Blockquote
    if (/^ {0,3}>/.test(line)) {
      const inner: string[] = [];
      while (i < lines.length && !isBlank(lines[i]) && (/^ {0,3}>/.test(lines[i]!) || inner.length > 0)) {
        if (!/^ {0,3}>/.test(lines[i]!) && startsBlock(lines[i]!)) break;
        inner.push(lines[i]!.replace(/^ {0,3}> ?/, ""));
        i++;
      }
      out.push(`<blockquote>\n${blocks(inner, used).join("\n")}\n</blockquote>`);
      continue;
    }
    // Lists
    const item = listItem(line);
    if (item) {
      const ordered = item.ordered;
      const items: string[][] = [];
      let loose = false;
      while (i < lines.length) {
        const current = listItem(lines[i]!);
        if (!current || current.ordered !== ordered || current.indent > item.indent + 1) break;
        const content = [current.text];
        const contentIndent = current.contentIndent;
        i++;
        while (i < lines.length) {
          const next = lines[i]!;
          if (isBlank(next)) {
            const following = lines[i + 1];
            if (following !== undefined && !isBlank(following) && indentOf(following) >= contentIndent) {
              content.push("");
              loose = true;
              i++;
              continue;
            }
            break;
          }
          if (indentOf(next) >= contentIndent) content.push(next.slice(contentIndent));
          else if (listItem(next) || startsBlock(next)) break;
          else content.push(next.trim()); // lazy continuation
          i++;
        }
        items.push(content);
        if (isBlank(lines[i]) && listItem(lines[i + 1] ?? "")?.ordered === ordered && (listItem(lines[i + 1] ?? "")?.indent ?? 99) <= item.indent + 1) {
          loose = true;
          i++;
        }
      }
      const tag = ordered ? "ol" : "ul";
      const start = ordered && item.number !== 1 ? ` start="${item.number}"` : "";
      const rendered = items.map((content) => {
        const inner = blocks(content, used);
        const tight = !loose && inner.length > 0 && inner[0]!.startsWith("<p>");
        if (tight) inner[0] = inner[0]!.slice(3, -4);
        return `<li>${inner.join("\n")}</li>`;
      });
      out.push(`<${tag}${start}>\n${rendered.join("\n")}\n</${tag}>`);
      continue;
    }
    // Table
    if (line.includes("|") && i + 1 < lines.length && /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(lines[i + 1]!)) {
      const head = cells(line);
      const aligns = cells(lines[i + 1]!).map((cell) => (cell.startsWith(":") && cell.endsWith(":") ? "center" : cell.endsWith(":") ? "right" : cell.startsWith(":") ? "left" : ""));
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && !isBlank(lines[i]) && lines[i]!.includes("|")) rows.push(cells(lines[i++]!));
      const align = (index: number) => (aligns[index] ? ` style="text-align:${aligns[index]}"` : "");
      out.push(
        `<table>\n<thead><tr>${head.map((cell, index) => `<th${align(index)}>${inline(cell)}</th>`).join("")}</tr></thead>\n<tbody>\n${rows
          .map((row) => `<tr>${head.map((_, index) => `<td${align(index)}>${inline(row[index] ?? "")}</td>`).join("")}</tr>`)
          .join("\n")}\n</tbody>\n</table>`,
      );
      continue;
    }
    // Paragraph
    const paragraph: string[] = [];
    while (i < lines.length && !isBlank(lines[i]) && (paragraph.length === 0 || !startsBlock(lines[i]!))) paragraph.push(lines[i++]!);
    out.push(`<p>${inline(paragraph.map((text) => text.trim()).join("\n"))}</p>`);
  }
  return out;
}

function indentOf(line: string): number {
  return /^ */.exec(line)![0].length;
}

function listItem(line: string): { ordered: boolean; number: number; indent: number; contentIndent: number; text: string } | null {
  const match = /^( {0,3})([-*+]|(\d{1,9})[.)])( +|$)(.*)$/.exec(line);
  if (!match) return null;
  if (/^ {0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) return null; // a thematic break, not a list
  const indent = match[1]!.length;
  const spaces = Math.min(match[4]!.length || 1, 4);
  return { ordered: match[3] !== undefined, number: Number(match[3] ?? 1), indent, contentIndent: indent + match[2]!.length + spaces, text: match[5]! };
}

function startsBlock(line: string): boolean {
  return /^ {0,3}(#{1,6}\s|```|~~~|>|([-*_])(\s*\2){2,}\s*$)/.test(line) || listItem(line) !== null;
}

function cells(line: string): string[] {
  let text = line.trim();
  if (text.startsWith("|")) text = text.slice(1);
  if (text.endsWith("|") && !text.endsWith("\\|")) text = text.slice(0, -1);
  return text.split(/(?<!\\)\|/).map((cell) => cell.trim().replace(/\\\|/g, "|"));
}

/** Only addresses that cannot run script: http(s), mailto, and paths or anchors of this site. */
export function safeUrl(url: string): string | null {
  const trimmed = url.trim();
  if (/^(https?:\/\/|mailto:)/i.test(trimmed)) return trimmed;
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return null;
  return trimmed;
}

const PLACEHOLDER = "\u0000";

export function inline(text: string): string {
  const stash: string[] = [];
  const keep = (html: string) => `${PLACEHOLDER}${stash.push(html) - 1}${PLACEHOLDER}`;
  let work = text;
  // Escapes first, so \* stays a star.
  work = work.replace(/\\([\\`*_{}[\]()#+\-.!|<>~])/g, (_, char: string) => keep(escapeHtml(char)));
  // Code spans
  work = work.replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, (_, _ticks: string, code: string) => keep(`<code>${escapeHtml(code.replace(/^ (.*) $/, "$1"))}</code>`));
  // Autolinks
  work = work.replace(/<(https?:\/\/[^\s<>]+)>/g, (_, url: string) => keep(`<a href="${escapeHtml(url)}">${escapeHtml(url)}</a>`));
  // Images and links
  work = work.replace(/(!?)\[([^\]]*)\]\(\s*([^\s)]+)(?:\s+"([^"]*)")?\s*\)/g, (whole, bang: string, label: string, url: string, title?: string) => {
    const safe = safeUrl(url);
    if (safe === null) return keep(escapeHtml(label));
    const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
    if (bang) return keep(`<img src="${escapeHtml(safe)}" alt="${escapeHtml(label)}"${titleAttr} loading="lazy">`);
    const external = /^https?:\/\//i.test(safe) ? ' rel="noopener"' : "";
    return keep(`<a href="${escapeHtml(safe)}"${titleAttr}${external}>${inline(label)}</a>`);
  });
  work = escapeHtml(work);
  // Emphasis (after escaping: the markers are not special characters for HTML)
  work = work.replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, "<strong>$2</strong>");
  work = work.replace(/(^|[^\w*])\*(?=\S)([\s\S]*?\S)\*(?!\*)/g, "$1<em>$2</em>");
  work = work.replace(/(^|[^\w_])_(?=\S)([\s\S]*?\S)_(?!\w)/g, "$1<em>$2</em>");
  work = work.replace(/~~(?=\S)([\s\S]*?\S)~~/g, "<del>$1</del>");
  // Hard line breaks
  work = work.replace(/( {2,}|&#92;)\n/g, "<br>\n");
  return work.replace(new RegExp(`${PLACEHOLDER}(\\d+)${PLACEHOLDER}`, "g"), (_, index: string) => stash[Number(index)]!);
}
