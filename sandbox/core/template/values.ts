// The special values of the template engine.
//
// - SafeString: text that is already markup. Printing it does not escape it.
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

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}
