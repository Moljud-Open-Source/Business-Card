import type { Deps } from "../deps/index.ts";
import { createApp } from "./core/app.ts";
import custom from "./custom.ts";

// The entry point. Everything is in core/ (the template's) and custom.ts (this site's).
export default function main(deps: Deps) {
  createApp(deps, custom);
}
