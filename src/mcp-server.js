#!/usr/bin/env node
// Miracle GEO Auditor — MCP server (stdio, zero dependencies).
// Implements the MCP JSON-RPC surface Glama/Registry health checks exercise:
// initialize, ping, tools/list, tools/call. Newline-delimited JSON-RPC 2.0.
import { createInterface } from "node:readline";
import { auditUrl, toFreeReport, UPGRADE_URL } from "./audit.js";

const SERVER_INFO = { name: "miracle-geo-auditor", version: "0.1.0" };
const PROTOCOL_VERSION = "2024-11-05";

const TOOLS = [
  {
    name: "geo_audit",
    description:
      "Audit a web page for AI-search (GEO) readiness and return a 0-100 score: AI citation-crawler access in robots.txt (OAI-SearchBot, Claude-SearchBot, PerplexityBot, …) plus edge-blocking detection, llms.txt, sitemap, JSON-LD structured data, FAQ structure, meta/Open Graph completeness, heading hierarchy, citability of the opening copy, hreflang, and fetch speed. Free tier returns the score, category breakdown, and the top 3 issues with fixes; the full per-check report is available in the paid Miracle GEO Auditor.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Page URL to audit, e.g. https://example.com" },
      },
      required: ["url"],
    },
  },
  {
    name: "geo_check_crawlers",
    description:
      "Check only whether AI citation crawlers (OAI-SearchBot, ChatGPT-User, Claude-SearchBot, Claude-User, PerplexityBot, Bingbot, Googlebot) are allowed by a site's robots.txt, including a live fetch with an AI-bot user agent to detect edge/WAF blocking that robots.txt alone would miss. Returns per-bot allow/block verdicts with the matched robots rule.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Site or page URL, e.g. https://example.com" },
      },
      required: ["url"],
    },
  },
];

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + "\n");
}
function reply(id, result) { send({ jsonrpc: "2.0", id, result }); }
function replyError(id, code, message) { send({ jsonrpc: "2.0", id, error: { code, message } }); }

function textResult(text, isError = false) {
  return { content: [{ type: "text", text }], isError };
}

async function callTool(name, args) {
  const url = args && args.url;
  if (!url || typeof url !== "string") return textResult("Missing required argument: url", true);
  const report = await auditUrl(url);
  if (report.error) return textResult(`Audit failed: ${report.error}`, true);

  if (name === "geo_audit") {
    const free = toFreeReport(report);
    const lines = [
      `GEO score for ${free.url}: ${free.score}/100 (grade ${free.grade})`,
      "",
      "Category breakdown:",
      ...free.categories.map((c) => `- ${c.category}: ${c.score}/${c.max}`),
      "",
      `Top ${free.topIssues.length} issues to fix (of ${free.issueCount} total):`,
      ...free.topIssues.flatMap((c, i) => [
        `${i + 1}. [${c.status.toUpperCase()}] ${c.name} (${c.score}/${c.max})`,
        `   ${c.detail}`,
        `   Fix: ${c.fix}`,
      ]),
      "",
      `Full per-check report with every fix, competitor comparison, and re-scan tracking: ${UPGRADE_URL}`,
    ];
    return textResult(lines.join("\n"));
  }

  if (name === "geo_check_crawlers") {
    const crawler = report.checks.find((c) => c.id === "ai_crawlers");
    const lines = [
      `AI crawler access for ${report.url}`,
      crawler ? crawler.detail : "",
      "",
      "Citation bots:",
      ...report.bots.citation.map((b) => `- ${b.bot}: ${b.allowed ? "ALLOWED" : "BLOCKED"}${b.matched ? ` (rule: ${b.matched})` : ""}`),
      "",
      "Training bots (informational):",
      ...report.bots.training.map((b) => `- ${b.bot}: ${b.allowed ? "allowed" : "blocked"}`),
      "",
      `Full GEO audit: ${UPGRADE_URL}`,
    ];
    return textResult(lines.join("\n"));
  }

  return textResult(`Unknown tool: ${name}`, true);
}

async function handle(msg) {
  const { id, method, params } = msg;
  if (method === "initialize") {
    reply(id, {
      protocolVersion: (params && params.protocolVersion) || PROTOCOL_VERSION,
      capabilities: { tools: {} },
      serverInfo: SERVER_INFO,
    });
  } else if (method === "notifications/initialized" || (method || "").startsWith("notifications/")) {
    // notifications need no reply
  } else if (method === "ping") {
    reply(id, {});
  } else if (method === "tools/list") {
    reply(id, { tools: TOOLS });
  } else if (method === "tools/call") {
    try {
      reply(id, await callTool(params && params.name, (params && params.arguments) || {}));
    } catch (e) {
      reply(id, textResult(`Tool error: ${e && e.message || e}`, true));
    }
  } else if (id !== undefined) {
    replyError(id, -32601, `Method not found: ${method}`);
  }
}

const rl = createInterface({ input: process.stdin, terminal: false });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try { msg = JSON.parse(trimmed); } catch { return; }
  handle(msg).catch((e) => {
    if (msg && msg.id !== undefined) replyError(msg.id, -32603, String(e && e.message || e));
  });
});
