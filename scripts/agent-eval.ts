// npm run agent:eval [-- --url http://localhost:8787] [--out report.md]
//
// Asks the public agent of a running site every question of
// sandbox/agent/eval.md (the lines that start with "- " under "## Questions"),
// and prints the answers for a person to review. It goes through the real
// /api/agent, so it uses the model, the limits and the files configured there.
// On a local server (npm run dev) Turnstile uses Cloudflare's test keys. It
// spends tokens of the configured model; it is not part of `npm run test`.
import { readFileSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const option = (name: string, fallback: string) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1]! : fallback;
};
const base = option("--url", "http://localhost:8787").replace(/\/+$/, "");
const out = option("--out", "");

const text = readFileSync("sandbox/agent/eval.md", "utf8");
const section = text.split(/^## /m).find((part) => /^(Questions|Perguntas)/i.test(part)) ?? text;
const questions = section.split("\n").filter((line) => line.startsWith("- ")).map((line) => line.slice(2).trim()).filter(Boolean);
if (questions.length === 0) {
  process.stderr.write("✗ No questions in sandbox/agent/eval.md (lines starting with \"- \" under \"## Questions\").\n");
  process.exit(1);
}

const config = (await (await fetch(`${base}/api/agent/config`)).json()) as { enabled: boolean; challenge: boolean };
if (!config.enabled) {
  process.stderr.write(`✗ The agent at ${base} is off or has no model. Configure it in ${base}/admin/agent.\n`);
  process.exit(1);
}
const session = await fetch(`${base}/api/agent/session`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ turnstile: "XXXX.DUMMY.TOKEN.XXXX" }) });
if (!session.ok) {
  process.stderr.write(`✗ No session (${session.status}). Against a published site, run it locally instead: npm run dev, then npm run agent:eval.\n`);
  process.exit(1);
}
const { token } = (await session.json()) as { token: string };

const report: string[] = [`# Agent eval: ${base}`, "", `${new Date().toISOString()}`, ""];
for (const [index, question] of questions.entries()) {
  process.stdout.write(`(${index + 1}/${questions.length}) ${question}\n`);
  const started = Date.now();
  const response = await fetch(`${base}/api/agent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ messages: [{ role: "user", content: question }] }),
  });
  let answer = "";
  const tools: string[] = [];
  if (!response.ok) answer = `(refused: ${response.status} ${await response.text()})`;
  else {
    for (const block of (await response.text()).split("\n\n")) {
      const event = /^event: (.*)$/m.exec(block)?.[1];
      const data = JSON.parse(/^data: (.*)$/m.exec(block)?.[1] ?? "{}");
      if (event === "text") answer += (answer ? "\n\n" : "") + data.text;
      if (event === "tool") tools.push(data.name);
      if (event === "error") answer += `\n\n(error: ${data.code})`;
    }
  }
  report.push(`## ${question}`, "", answer || "(no answer)", "", `_${((Date.now() - started) / 1000).toFixed(1)} s · tools: ${tools.join(", ") || "none"}_`, "");
}
const result = report.join("\n");
if (out) {
  writeFileSync(out, result);
  process.stdout.write(`✓ Answers written to ${out}. Review them.\n`);
} else process.stdout.write(`\n${result}\n`);
