# Miracle GEO Auditor

**Score any page for AI-search readiness — from your agent, your terminal, or the web.**

Miracle GEO Auditor is an open-source MCP server and free web scanner that checks whether AI answer engines (ChatGPT, Perplexity, Claude, Google AI Overviews) can actually discover, read, and cite your pages. It runs deterministic checks on real fetched artifacts — no paid APIs, no LLM guessing — and returns a 0–100 score with concrete fixes.

## What it checks

| Check | Weight | What it verifies |
|---|---|---|
| AI citation crawlers | 20 | robots.txt rules for OAI-SearchBot, ChatGPT-User, Claude-SearchBot, Claude-User, PerplexityBot, Bingbot, Googlebot, Applebot — **plus a live fetch with an AI-bot user agent** to catch edge/WAF blocking that robots.txt alone misses |
| Citability | 13 | Opening definition sentence, lists/tables, concrete stats, short extractable paragraphs |
| Structured data | 12 | JSON-LD presence, parsed `@type` inventory (Product, FAQPage, Article, Organization, …) |
| Title, meta & Open Graph | 12 | Title length, description, canonical, og:*, twitter:card, viewport, lang |
| Sitemap | 8 | Discoverable via robots.txt or `/sitemap.xml`, `<loc>` count |
| FAQ structure | 8 | FAQPage schema, `<details>` blocks, question-style headings |
| llms.txt | 7 | Presence, size, link count |
| Heading hierarchy | 7 | Single H1, ordered H2/H3 outline |
| Fetch speed & weight | 7 | HTTPS, fetch time, HTML size |
| robots.txt | 3 | Present and parseable |
| hreflang | 3 | Alternate-language declarations |

Training bots (GPTBot, ClaudeBot, Google-Extended, CCBot, …) are reported separately for transparency — blocking them is a policy choice, not a GEO failure.

## Quick start (MCP)

```bash
npx -y @miracle-tools/geo-auditor
```

Claude Desktop / Cursor / any MCP client:

```json
{
  "mcpServers": {
    "miracle-geo-auditor": {
      "command": "npx",
      "args": ["-y", "@miracle-tools/geo-auditor"]
    }
  }
}
```

### Tools

- **`geo_audit(url)`** — full score, category breakdown, and the top 3 issues with fixes.
- **`geo_check_crawlers(url)`** — per-bot allow/block verdicts with the exact robots.txt rule that matched, plus edge-blocking detection.

Example prompt: *"Audit https://example.com for AI-search readiness and tell me the top fixes."*

## Free web scan

The same engine powers the free scanner (Cloudflare Worker in [`worker/`](worker/)): enter a URL, get your score and top 3 fixes in seconds.

## Free vs paid

This open-source package and the web scan are free and return the score, category breakdown, and top 3 fixes. The **full report** — every check with detailed fix guidance, per-bot tables, competitor comparison, and re-scan tracking — is the paid [Miracle GEO Auditor ($29)](https://l.creem.io/miracle-geo-auditor), part of [Miracle Tools](https://miracleai.studio/).

## Run it yourself

```bash
git clone https://github.com/VOLTASerena/miracle-geo-auditor
cd miracle-geo-auditor
node test/selftest.mjs https://your-site.com   # audit engine + MCP smoke test
node src/mcp-server.js                           # stdio MCP server
cd worker && npx wrangler deploy                 # web scanner + /api/audit
```

Requirements: Node 18+. Zero runtime dependencies.

## How scoring works

Every check is computed from fetched evidence (robots.txt parsing with longest-match rule resolution, JSON-LD parsing, heading/paragraph analysis, timed fetches). Weights sum to 100. A check is `pass` at ≥85% of its weight, `warn` at ≥45%, otherwise `fail`. Issues are ranked by points lost, so the top fix is always the highest-leverage one.

## License

MIT — see [LICENSE](LICENSE).
