// The core's own static files, served by the Worker under /_core/ so that an
// update of core/ brings them along (sandbox/public/ is the site's).
//
//   /_core/admin.css   the backoffice's layout (colors come from /label/theme.css)
//   /_core/admin.js    the backoffice's small behaviors: confirm, autosubmit
//   /_core/widget.js   the agent's floating chat, for any page:
//                      <script src="/_core/widget.js" defer></script>
//   /_core/widget.css  its look, loaded by widget.js
import type { Route } from "../app.ts";
import { ADMIN_CSS, ADMIN_JS } from "./admin-assets.ts";
import { WIDGET_CSS, WIDGET_JS } from "./widget-assets.ts";

const FILES: Record<string, { body: string; type: string }> = {
  "/_core/admin.css": { body: ADMIN_CSS, type: "text/css; charset=utf-8" },
  "/_core/admin.js": { body: ADMIN_JS, type: "text/javascript; charset=utf-8" },
  "/_core/widget.css": { body: WIDGET_CSS, type: "text/css; charset=utf-8" },
  "/_core/widget.js": { body: WIDGET_JS, type: "text/javascript; charset=utf-8" },
};

export function coreFiles(route: Route): void {
  for (const [path, file] of Object.entries(FILES)) {
    route("GET", path, () => new Response(file.body, {
      headers: {
        "Content-Type": file.type,
        "Cache-Control": "public, max-age=300",
        "X-Content-Type-Options": "nosniff",
        // The widget may be embedded by other sites listed in /admin/agent/abuse.
        ...(path.startsWith("/_core/widget") ? { "Access-Control-Allow-Origin": "*", "Cross-Origin-Resource-Policy": "cross-origin" } : {}),
      },
    }));
  }
}
