import raw from "../public/label/label.json" with { type: "json" };

// The brand of the installation, as in the finance-manager. An organization
// changes only the files in `sandbox/public/label/` (label.json, theme.css,
// logo.svg, logo-dark.svg and favicon.svg) and no code. Anything missing or
// invalid falls back to a neutral default. Templates see all of label.json as
// `label`; the backoffice uses the fields below.
//
//   name     the site's name: titles of the backoffice, the agent's widget
//   product  the short tag shown next to the logo
//   logo     the logo for light backgrounds; logoDark, for dark ones
//   favicon  the browser tab icon

const data: Record<string, unknown> = typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};

const text = (value: unknown, fallback: string) => (typeof value === "string" && value.trim() !== "" ? value.trim() : fallback);
/** A local path such as "/label/logo.svg": never an address on another site. */
const path = (value: unknown, fallback: string) => (typeof value === "string" && /^\/[^/\\]/.test(value) ? value : fallback);

export const LABEL = {
  name: text(data.name, "Business-Card"),
  product: text(data.product, "Site"),
  logo: path(data.logo, "/label/logo.svg"),
  logoDark: path(data.logoDark, path(data.logo, "/label/logo-dark.svg")),
  favicon: path(data.favicon, "/label/favicon.svg"),
} as const;

/** Everything in label.json, with the checked fields above, for templates. */
export const LABEL_DATA: Record<string, unknown> = { ...structuredClone(data), ...LABEL };
