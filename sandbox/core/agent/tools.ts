// The agent's tools: read the files of sandbox/agent/ and call the APIs
// registered in the backoffice. Nothing else: no site files, no settings, no
// environment variables.
import type { Ctx } from "../context.ts";
import { listFiles, readFile } from "../manifest.ts";
import { callApi, listApis, type AgentApi } from "./apis.ts";
import type { ToolCall, ToolSpec } from "./providers.ts";

const MAX_LISTED = 200;

export function toolSpecs(apis: AgentApi[]): ToolSpec[] {
  const tools: ToolSpec[] = [
    {
      name: "list_files",
      description: "Lists the files of the knowledge base (documentation and notes). Use a glob such as \"docs/*.md\" or \"**\" for all.",
      parameters: { type: "object", properties: { glob: { type: "string", description: "Glob relative to the knowledge base. Default \"**\"." } }, additionalProperties: false },
    },
    {
      name: "read_file",
      description: "Reads one file of the knowledge base, by the path list_files gave. Long files are cut; use offset to read further.",
      parameters: {
        type: "object",
        properties: { path: { type: "string" }, offset: { type: "integer", minimum: 0, description: "Character to start at. Default 0." } },
        required: ["path"],
        additionalProperties: false,
      },
    },
  ];
  if (apis.length > 0) {
    const listing = apis.map((api) => {
      const params = api.params.map((param) => `${param.name}${param.required ? " (required)" : ""}: ${param.description}`).join("; ");
      return `- ${api.name}: ${api.description}${api.paths.length ? ` Paths: ${api.paths.join(", ")}.` : ""}${params ? ` Params: ${params}.` : ""}${api.allowWrite ? ` Method ${api.method}, accepts a body.` : ""}`;
    }).join("\n");
    tools.push({
      name: "call_api",
      description: `Calls one of these APIs and returns its answer (cut when long):\n${listing}`,
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", enum: apis.map((api) => api.name) },
          path: { type: "string", description: "One of the API's paths, placeholders filled. Omit for the API's address." },
          params: { type: "object", description: "Query parameters, only the API's own.", additionalProperties: { type: ["string", "number", "boolean"] } },
          body: { description: "Only for APIs that accept one." },
        },
        required: ["name"],
        additionalProperties: false,
      },
    });
  }
  return tools;
}

export interface ToolRun {
  content: string;
  isError: boolean;
}

export interface ToolContext {
  ctx: Ctx;
  maxReadChars: number;
  apiCounts: Map<string, number>;
  local: boolean;
}

export async function runTool(tools: ToolContext, call: ToolCall): Promise<ToolRun> {
  const { ctx } = tools;
  switch (call.name) {
    case "list_files": {
      const glob = typeof call.args.glob === "string" && call.args.glob.trim() ? call.args.glob.trim().slice(0, 200) : "**";
      const files = listFiles(ctx.manifest, "agent", glob);
      const shown = files.slice(0, MAX_LISTED);
      const lines = shown.map((path) => `${path} (${ctx.manifest.files[`agent/${path}`]!.length} chars)`);
      if (files.length > shown.length) lines.push(`... and ${files.length - shown.length} more; use a narrower glob`);
      return { content: lines.join("\n") || "(no files match)", isError: false };
    }
    case "read_file": {
      const path = typeof call.args.path === "string" ? call.args.path : "";
      const text = path ? readFile(ctx.manifest, "agent", path) : null;
      if (text === null) return { content: `no such file: ${path.slice(0, 200)}`, isError: true };
      const offset = Math.max(0, Math.floor(Number(call.args.offset ?? 0)) || 0);
      const part = text.slice(offset, offset + tools.maxReadChars);
      const rest = text.length - offset - part.length;
      return { content: rest > 0 ? `${part}\n\n[cut: ${rest} more characters; read again with offset ${offset + part.length}]` : part, isError: false };
    }
    case "call_api": {
      const result = await callApi(ctx, call.args, tools.apiCounts, tools.local);
      if (!result.ok && result.body === undefined) return { content: `error: ${result.error}`, isError: true };
      const head = `status ${result.status}${result.cached ? " (cached)" : ""}${result.truncated ? " (cut)" : ""}`;
      return { content: `${head}\n${result.body ?? ""}`, isError: !result.ok };
    }
    default:
      return { content: `unknown tool ${call.name}`, isError: true };
  }
}

export async function agentTools(ctx: Ctx): Promise<{ specs: ToolSpec[] }> {
  return { specs: toolSpecs(await listApis(ctx, true)) };
}
