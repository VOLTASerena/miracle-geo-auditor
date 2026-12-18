// Miracle GEO Auditor — core audit engine.
// Deterministic checks only: every check below is computed from real fetched
// artifacts (robots.txt, llms.txt, sitemap, HTML). No paid APIs, no LLM calls.
// Runs unchanged on Node 18+ and Cloudflare Workers (global fetch).

export const UPGRADE_URL = "https://l.creem.io/miracle-geo-auditor";

const UA = "MiracleGEOAuditor/0.1 (+https://miracleai.studio/products/geo-auditor.html)";
const BOT_UA = "Mozilla/5.0 (compatible; OAI-SearchBot/1.0; +https://openai.com/searchbot)";

// Bots whose access decides whether AI answer engines can cite the page.
export const CITATION_BOTS = [
  "OAI-SearchBot", "ChatGPT-User", "Claude-SearchBot", "Claude-User",
  "PerplexityBot", "Perplexity-User", "Bingbot", "Googlebot", "Applebot",
];
// Training / corpus bots: reported for transparency, not scored as failures.
export const TRAINING_BOTS = [
  "GPTBot", "ClaudeBot", "Google-Extended", "CCBot", "Applebot-Extended",
  "Amazonbot", "Meta-ExternalAgent", "Bytespider", "cohere-ai",
];

async function fetchWithTimeout(url, { ua = UA, timeoutMs = 10000 } = {}) {
  const started = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { "user-agent": ua, accept: "text/html,text/plain,application/xml,*/*" },
      redirect: "follow",
      signal: ctrl.signal,
    });
    const text = await res.text();
    return {
      ok: res.ok, status: res.status, finalUrl: res.url, text,
      ms: Date.now() - started, bytes: new TextEncoder().encode(text).length,
      contentType: res.headers.get("content-type") || "",
    };
  } catch (e) {
    return { ok: false, status: 0, finalUrl: url, text: "", ms: Date.now() - started, bytes: 0, error: String(e && e.message || e) };
  } finally {
    clearTimeout(timer);
  }
}

// ---------- robots.txt ----------
export function parseRobots(text) {
  const groups = []; // {agents:[], rules:[{type,pattern}], crawlDelay}
  const sitemaps = [];
  let current = null;
  let lastWasAgent = false;
  for (const rawLine of String(text || "").split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const idx = line.indexOf(":");
    if (idx < 0) continue;
    const field = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();
    if (field === "sitemap") { sitemaps.push(value); continue; }
    if (field === "user-agent") {
      if (!lastWasAgent || !current) { current = { agents: [], rules: [], crawlDelay: null }; groups.push(current); }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!current) continue;
    if (field === "allow" || field === "disallow") current.rules.push({ type: field, pattern: value });
    if (field === "crawl-delay") current.crawlDelay = Number(value);
  }
  return { groups, sitemaps };
}

function patternToRegExp(pattern) {
  let p = pattern;
  const anchored = p.endsWith("$");
  if (anchored) p = p.slice(0, -1);
  const esc = p.replace(/[.*+?^${}()|[\]\\]/g, (c) => (c === "*" ? ".*" : "\\" + c));
  return new RegExp("^" + esc + (anchored ? "$" : ""));
}

// Evaluate whether `bot` may fetch `path` under parsed robots rules.
export function robotsAllows(parsed, bot, path = "/") {
  const b = bot.toLowerCase();
  let group = parsed.groups.find((g) => g.agents.includes(b));
  if (!group) group = parsed.groups.find((g) => g.agents.includes("*"));
  if (!group) return { allowed: true, matched: null, group: null };
  let best = null;
  for (const rule of group.rules) {
    if (rule.pattern === "") continue; // empty Disallow = allow all
    if (patternToRegExp(rule.pattern).test(path)) {
      if (!best || rule.pattern.length > best.pattern.length ||
          (rule.pattern.length === best.pattern.length && rule.type === "allow")) best = rule;
    }
  }
  if (!best) return { allowed: true, matched: null, group: group.agents.join(",") };
  return { allowed: best.type === "allow", matched: `${best.type}: ${best.pattern}`, group: group.agents.join(",") };
}

// ---------- tiny HTML helpers (regex-based, shared Node/Worker) ----------
const stripTags = (s) => String(s || "").replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'").replace(/\s+/g, " ").trim();

function metaMap(html) {
  const map = {};
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = m[0];
    const key = (tag.match(/(?:name|property|http-equiv)\s*=\s*["']([^"']+)["']/i) || [])[1];
    const val = (tag.match(/content\s*=\s*["']([^"']*)["']/i) || [])[1];
    if (key) map[key.toLowerCase()] = val || "";
  }
  return map;
}

function jsonLdTypes(html) {
  const types = [];
  let blocks = 0, parseErrors = 0;
  for (const m of html.matchAll(/<script[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    blocks++;
    try {
      const data = JSON.parse(m[1].trim());
      const walk = (node) => {
        if (Array.isArray(node)) return node.forEach(walk);
        if (node && typeof node === "object") {
          if (node["@type"]) types.push(...[].concat(node["@type"]));
          Object.values(node).forEach(walk);
        }
      };
      walk(data);
    } catch { parseErrors++; }
  }
  return { types: [...new Set(types)], blocks, parseErrors };
}

function headings(html) {
  const out = [];
  for (const m of html.matchAll(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi)) out.push({ level: Number(m[1]), text: stripTags(m[2]).slice(0, 120) });
  return out;
}

function paragraphs(html) {
  const out = [];
  for (const m of html.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)) {
    const t = stripTags(m[1]);
    if (t.length >= 30) out.push(t);
  }
  return out;
}

// ---------- scoring ----------
function check(id, name, category, max, score, detail, fix) {
  const ratio = max ? score / max : 0;
  return { id, name, category, max, score: Math.round(score * 10) / 10, status: ratio >= 0.85 ? "pass" : ratio >= 0.45 ? "warn" : "fail", detail, fix };
}

export async function auditUrl(inputUrl) {
  let url;
  try {
    url = new URL(/^https?:\/\//i.test(inputUrl) ? inputUrl : "https://" + inputUrl);
  } catch {
    return { error: "Invalid URL", input: inputUrl };
  }
  const origin = url.origin;
  const checks = [];

  const [page, robotsRes, llmsRes, botPage] = await Promise.all([
    fetchWithTimeout(url.href),
    fetchWithTimeout(origin + "/robots.txt"),
    fetchWithTimeout(origin + "/llms.txt"),
    fetchWithTimeout(url.href, { ua: BOT_UA }),
  ]);

  if (!page.ok && page.status === 0) {
    return { error: `Could not fetch ${url.href}: ${page.error || "network error"}`, input: inputUrl };
  }
  const html = page.text || "";
  const finalUrl = page.finalUrl || url.href;

  // --- robots presence ---
  const robotsOk = robotsRes.ok && /user-agent|sitemap/i.test(robotsRes.text);
  checks.push(check("robots_present", "robots.txt present & parseable", "Crawler access", 3,
    robotsOk ? 3 : robotsRes.ok ? 1.5 : 0,
    robotsOk ? `robots.txt found (${robotsRes.bytes} bytes).` : robotsRes.ok ? "robots.txt exists but contains no User-agent or Sitemap lines." : `No robots.txt (HTTP ${robotsRes.status}). Crawlers default to full access, but you lose control and sitemap discovery.`,
    "Publish a robots.txt that explicitly allows AI search crawlers and lists your sitemap."));

  // --- AI crawler access ---
  const parsed = parseRobots(robotsRes.ok ? robotsRes.text : "");
  const citation = CITATION_BOTS.map((bot) => ({ bot, ...robotsAllows(parsed, bot, "/") }));
  const training = TRAINING_BOTS.map((bot) => ({ bot, ...robotsAllows(parsed, bot, "/") }));
  const allowedCount = citation.filter((c) => c.allowed).length;
  const edgeBlocked = page.ok && (botPage.status === 403 || botPage.status === 429 || botPage.status === 503);
  let crawlerScore = (allowedCount / CITATION_BOTS.length) * 20;
  if (edgeBlocked) crawlerScore = Math.min(crawlerScore, 4);
  const blockedNames = citation.filter((c) => !c.allowed).map((c) => c.bot);
  checks.push(check("ai_crawlers", "AI citation crawlers allowed", "Crawler access", 20, crawlerScore,
    edgeBlocked
      ? `robots.txt allows ${allowedCount}/${CITATION_BOTS.length} citation bots, BUT fetching as OAI-SearchBot returned HTTP ${botPage.status} while a normal browser got ${page.status} — an edge/WAF rule is blocking AI crawlers despite robots.txt.`
      : `${allowedCount}/${CITATION_BOTS.length} citation bots allowed (OAI-SearchBot, Claude-SearchBot, PerplexityBot, …).${blockedNames.length ? " Blocked: " + blockedNames.join(", ") + "." : ""} Training bots allowed: ${training.filter((t) => t.allowed).length}/${TRAINING_BOTS.length} (informational).`,
    edgeBlocked
      ? "Check Cloudflare/WAF bot rules: allow verified AI search crawlers (OAI-SearchBot, Claude-SearchBot, PerplexityBot) at the edge, not just in robots.txt."
      : blockedNames.length ? `Add explicit Allow rules for: ${blockedNames.join(", ")}.` : "Keep citation bots allowed; review training-bot policy separately."));

  // --- llms.txt ---
  const llmsOk = llmsRes.ok && llmsRes.bytes > 50 && !/<html/i.test(llmsRes.text.slice(0, 200));
  const llmsLinks = llmsOk ? (llmsRes.text.match(/https?:\/\/[^\s)]+/g) || []).length : 0;
  checks.push(check("llms_txt", "llms.txt present", "AI discovery", 7,
    llmsOk ? (llmsLinks >= 3 ? 7 : 5) : 0,
    llmsOk ? `llms.txt found (${llmsRes.bytes} bytes, ${llmsLinks} links).` : `No usable llms.txt (HTTP ${llmsRes.status}).`,
    "Add /llms.txt: one-line site definition, then markdown links to your key pages. Cheap to add; some AI tools read it."));

  // --- sitemap ---
  const sitemapCandidates = [...new Set([...(parsed.sitemaps || []), origin + "/sitemap.xml"])];
  let sitemapInfo = null;
  for (const sm of sitemapCandidates.slice(0, 3)) {
    const r = await fetchWithTimeout(sm);
    if (r.ok && /<urlset|<sitemapindex/i.test(r.text)) {
      const urls = (r.text.match(/<loc>/gi) || []).length;
      sitemapInfo = { url: sm, urls, isIndex: /<sitemapindex/i.test(r.text) };
      break;
    }
  }
  checks.push(check("sitemap", "XML sitemap discoverable", "AI discovery", 8,
    sitemapInfo ? (sitemapInfo.urls > 0 ? 8 : 5) : 0,
    sitemapInfo ? `Sitemap at ${sitemapInfo.url} with ${sitemapInfo.urls} <loc> entries${sitemapInfo.isIndex ? " (index)" : ""}.` : "No valid sitemap found via robots.txt or /sitemap.xml.",
    "Generate an XML sitemap, reference it in robots.txt, and submit it in Google Search Console + Bing Webmaster Tools."));

  // --- structured data ---
  const ld = jsonLdTypes(html);
  const richTypes = ld.types.filter((t) => /Product|FAQPage|Article|HowTo|Organization|WebSite|SoftwareApplication|Review|BreadcrumbList/i.test(t));
  checks.push(check("structured_data", "Structured data (JSON-LD)", "Machine readability", 12,
    ld.blocks === 0 ? 0 : Math.min(12, 5 + richTypes.length * 2 + (ld.types.length > richTypes.length ? 1 : 0) - ld.parseErrors * 2),
    ld.blocks === 0 ? "No JSON-LD blocks found." : `${ld.blocks} JSON-LD block(s); types: ${ld.types.join(", ") || "none parsed"}${ld.parseErrors ? `; ${ld.parseErrors} block(s) failed to parse` : ""}.`,
    "Add JSON-LD: Organization + WebSite site-wide; Product/SoftwareApplication, FAQPage, Article or HowTo per page type. Fix any invalid JSON."));

  // --- FAQ ---
  const hasFaqSchema = ld.types.includes("FAQPage");
  const detailsCount = (html.match(/<details\b/gi) || []).length;
  const qHeadings = headings(html).filter((h) => /\?\s*$/.test(h.text)).length;
  checks.push(check("faq", "FAQ / Q&A structure", "Machine readability", 8,
    hasFaqSchema ? 8 : (detailsCount >= 2 || qHeadings >= 2) ? 5 : (detailsCount === 1 || qHeadings === 1) ? 3 : 0,
    hasFaqSchema ? "FAQPage schema present — answers are directly extractable." : `No FAQPage schema. Found ${detailsCount} <details> block(s) and ${qHeadings} question-style heading(s).`,
    "Add a visible FAQ section (first question defines the topic) plus matching FAQPage JSON-LD."));

  // --- meta / OG ---
  const meta = metaMap(html);
  const title = stripTags((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || "");
  const canonical = (html.match(/<link[^>]*rel\s*=\s*["']canonical["'][^>]*href\s*=\s*["']([^"']+)["']/i) || [])[1] || "";
  const lang = (html.match(/<html[^>]*lang\s*=\s*["']([^"']+)["']/i) || [])[1] || "";
  const metaParts = [
    ["title", title.length >= 10 && title.length <= 70],
    ["meta description", (meta.description || "").length >= 50],
    ["canonical", !!canonical],
    ["og:title", !!meta["og:title"]],
    ["og:description", !!meta["og:description"]],
    ["og:image", !!meta["og:image"]],
    ["twitter:card", !!meta["twitter:card"]],
    ["viewport", !!meta.viewport],
    ["html lang", !!lang],
  ];
  const metaPassed = metaParts.filter(([, v]) => v).length;
  checks.push(check("meta_og", "Title, meta & Open Graph", "Machine readability", 12,
    (metaPassed / metaParts.length) * 12,
    `${metaPassed}/${metaParts.length} present. Missing: ${metaParts.filter(([, v]) => !v).map(([k]) => k).join(", ") || "none"}. Title (${title.length} chars): "${title.slice(0, 80)}"`,
    "Fill missing tags: descriptive title (10–70 chars), 50+ char description, canonical URL, og:title/description/image, twitter:card, viewport, html lang."));

  // --- headings ---
  const hs = headings(html);
  const h1s = hs.filter((h) => h.level === 1);
  let headingScore = h1s.length === 1 ? 4 : h1s.length === 0 ? 0 : 2;
  if (hs.length >= 3) headingScore += 2;
  let orderOk = true, prev = 0;
  for (const h of hs) { if (h.level > prev + 1 && prev !== 0) orderOk = false; prev = h.level; }
  if (orderOk && hs.length) headingScore += 1;
  checks.push(check("headings", "Heading hierarchy", "Content structure", 7, Math.min(7, headingScore),
    `${hs.length} headings; ${h1s.length} H1${h1s[0] ? ` ("${h1s[0].text.slice(0, 60)}")` : ""}; order ${orderOk ? "clean" : "skips levels"}.`,
    "Use exactly one descriptive H1, then H2/H3 in order. Headings are the outline AI engines use to segment your page."));

  // --- citability ---
  const ps = paragraphs(html);
  const firstP = ps[0] || "";
  const hasDefinition = /\b(is|are|refers to|means)\b/i.test(firstP.slice(0, 220)) && firstP.length >= 60;
  const listCount = (html.match(/<(ul|ol|table)\b/gi) || []).length;
  const statsCount = (stripTags(html).match(/\b\d+(\.\d+)?\s?(%|percent|users|customers|days|hours|seconds|x\b)/gi) || []).length;
  const shortParas = ps.filter((p) => p.length <= 320).length;
  let citeScore = 0;
  if (hasDefinition) citeScore += 5; else if (firstP.length >= 60) citeScore += 2;
  if (listCount >= 2) citeScore += 3; else if (listCount === 1) citeScore += 1.5;
  if (statsCount >= 2) citeScore += 3; else if (statsCount === 1) citeScore += 1.5;
  if (ps.length && shortParas / ps.length >= 0.6) citeScore += 2;
  checks.push(check("citability", "Citability (extractable answers)", "Content structure", 13, Math.min(13, citeScore),
    `First paragraph ${hasDefinition ? "opens with a definition-style sentence" : "does not open with a clear definition"} (${firstP.length} chars). Lists/tables: ${listCount}. Concrete stats found: ${statsCount}. Short paragraphs: ${shortParas}/${ps.length}.`,
    "Open with a one-sentence definition of the topic/product, use lists/tables for facts, add concrete numbers, keep paragraphs short — AI engines quote self-contained passages."));

  // --- hreflang ---
  const hreflangs = [...html.matchAll(/<link[^>]*rel\s*=\s*["']alternate["'][^>]*hreflang\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1]);
  checks.push(check("hreflang", "hreflang alternates", "AI discovery", 3,
    hreflangs.length >= 2 ? 3 : hreflangs.length === 1 ? 1.5 : 0,
    hreflangs.length ? `hreflang values: ${[...new Set(hreflangs)].join(", ")}.` : "No hreflang alternates (fine for single-language sites; scored as a minor gap).",
    "If you serve multiple languages/regions, add hreflang alternates including x-default."));

  // --- performance / basics ---
  const isHttps = finalUrl.startsWith("https://");
  let perfScore = isHttps ? 2 : 0;
  perfScore += page.ms <= 1200 ? 3 : page.ms <= 2500 ? 2 : page.ms <= 5000 ? 1 : 0;
  perfScore += page.bytes <= 300_000 ? 2 : page.bytes <= 800_000 ? 1 : 0;
  checks.push(check("performance", "Fetch speed & page weight", "Technical", 7, Math.min(7, perfScore),
    `HTTP ${page.status}, ${isHttps ? "HTTPS" : "not HTTPS"}, fetched in ${page.ms} ms, HTML ${(page.bytes / 1024).toFixed(0)} KB${finalUrl !== url.href ? `, redirected to ${finalUrl}` : ""}.`,
    "Keep HTML lean and server response fast; slow pages get crawled less and cited less."));

  const score = Math.round(checks.reduce((a, c) => a + c.score, 0));
  const grade = score >= 85 ? "A" : score >= 70 ? "B" : score >= 55 ? "C" : score >= 40 ? "D" : "F";
  const issues = [...checks].filter((c) => c.status !== "pass").sort((a, b) => (b.max - b.score) - (a.max - a.score));
  const categories = [...new Set(checks.map((c) => c.category))].map((cat) => {
    const cs = checks.filter((c) => c.category === cat);
    return { category: cat, score: Math.round(cs.reduce((a, c) => a + c.score, 0) * 10) / 10, max: cs.reduce((a, c) => a + c.max, 0) };
  });

  return {
    url: finalUrl, input: inputUrl, score, grade, categories, checks, issues,
    bots: { citation, training }, fetchedAt: new Date().toISOString(),
    upgradeUrl: UPGRADE_URL,
  };
}

// Free-tier view: total score + category bars + top 3 issues in full;
// remaining checks are named but their fix guidance is locked behind the paid report.
export function toFreeReport(report) {
  if (report.error) return report;
  const top = report.issues.slice(0, 3);
  const topIds = new Set(top.map((c) => c.id));
  return {
    url: report.url, score: report.score, grade: report.grade,
    categories: report.categories,
    topIssues: top,
    lockedChecks: report.checks.filter((c) => !topIds.has(c.id)).map((c) => ({ id: c.id, name: c.name, status: c.status, score: c.score, max: c.max, locked: true })),
    issueCount: report.issues.length,
    upgradeUrl: report.upgradeUrl,
    fetchedAt: report.fetchedAt,
    tier: "free",
  };
}
