import { defineCustom } from "./core/extend.ts";

// The place for this site's own code. Everything in core/ belongs to the
// template and is replaced by `npm run update`; this file is never touched.
// See /docs/estrutura and /docs/engine for what each hook does.
export default defineCustom({
  // routes({ route }) {
  //   route("GET", "/api/hello", () => Response.json({ hello: "world" }));
  // },
  filters: {
    // {{ 1234.5 | brl }} → R$ 1.234,50
    brl: (value) => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(Number(value) || 0),
  },
  globals: {},
  // beforeRender(request, vars) { vars.campaign = new URL(request.url).searchParams.get("utm_campaign"); },
});
