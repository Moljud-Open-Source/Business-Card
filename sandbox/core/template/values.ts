// The special values of the template engine.
//
// - SafeString: text that is already markup. Printing it does not escape it.
// - SecretValue: what `secret("NAME")` returns. It is opaque: the only thing a
//   template may do with it is join it to text with `~` (the result is opaque
//   too) and hand it to `fetch`, which opens it to build the request.
// - TemplateError: an error with the file and line where it happened.

export class SafeString {
  readonly value: string;
  constructor(value: string) {
    this.value = value;
  }
  toString(): string {
    return this.value;
  }
}

/** One piece of an opaque value: plain text, or the name of a secret to fill in later. */
export type SecretPart = { text: string } | { secret: string };

export class SecretValue {
  readonly parts: readonly SecretPart[];
  constructor(parts: readonly SecretPart[]) {
    this.parts = parts;
  }
  /** The names of the secrets inside this value. */
  names(): string[] {
    return this.parts.flatMap((part) => ("secret" in part ? [part.secret] : []));
  }
  /** Never the value: a secret printed by accident shows this marker, and only in an error. */
  toString(): string {
    return "[secret]";
  }
}

export class TemplateError extends Error {
  readonly file: string;
  readonly line: number;
  /** A code for the kinds of error a caller may want to tell apart. */
  readonly code: string;
  constructor(message: string, file: string, line: number, code = "TEMPLATE_ERROR") {
    super(`${file}:${line}: ${message}`);
    this.file = file;
    this.line = line;
    this.code = code;
  }
}

/** Thrown inside the engine where the position is not known yet; the interpreter adds it. */
export class RenderFailure extends Error {
  readonly code: string;
  constructor(message: string, code = "TEMPLATE_ERROR") {
    super(message);
    this.code = code;
  }
}

export const SECRET_MISUSE =
  'secret() is opaque: it can only be joined to text with ~ and passed to fetch() in headers, query or body. It cannot be printed, filtered, compared or stored with set.';

/** Whether a value holds an opaque secret anywhere inside it (lists and dicts included). */
export function holdsSecret(value: unknown, depth = 0): boolean {
  if (value instanceof SecretValue) return true;
  if (depth > 20 || value === null || typeof value !== "object" || value instanceof SafeString) return false;
  if (Array.isArray(value)) return value.some((item) => holdsSecret(item, depth + 1));
  return Object.values(value).some((item) => holdsSecret(item, depth + 1));
}

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}
