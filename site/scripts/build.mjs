#!/usr/bin/env node
// Static build for the feezify site. Replaces the old Jekyll step:
// copy /docs, rewrite off-site links, render markdown + the small template
// subset the pages use, and write site/_site for GitHub Pages.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Marked } from "marked";

const siteDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoDir = path.resolve(siteDir, "..");
const outDir = path.join(siteDir, "_site");

export function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&" + "amp;")
    .replaceAll("<", "&" + "lt;")
    .replaceAll(">", "&" + "gt;")
    .replaceAll('"', "&" + "quot;");
}

export function plainHeading(text) {
  return text
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[*_`]/g, "");
}

// Kramdown-style ids: drop punctuation, turn each space into a hyphen
// (so "B — Developer path" stays "b--developer-path").
export function slugify(text) {
  return plainHeading(text)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/ /g, "-");
}

function parseFrontMatter(raw) {
  if (!raw.startsWith("---\n")) return { data: {}, body: raw };
  const end = raw.indexOf("\n---\n", 4);
  if (end < 0) return { data: {}, body: raw };
  return { data: parseScalars(raw.slice(4, end)), body: raw.slice(end + 5) };
}

function parseScalars(block) {
  const data = {};
  const lines = block.split("\n");
  let i = 0;
  while (i < lines.length) {
    const match = lines[i].match(/^([A-Za-z0-9_]+):\s*(.*)$/);
    if (!match) {
      i += 1;
      continue;
    }
    const key = match[1];
    const inline = match[2].trim();
    if (inline === ">-" || inline === ">" || inline === "|" || inline === "|-") {
      const parts = [];
      i += 1;
      while (i < lines.length && (/^\s+\S/.test(lines[i]) || lines[i].trim() === "")) {
        if (lines[i].trim() !== "") parts.push(lines[i].trim());
        i += 1;
      }
      data[key] = parts.join(inline.startsWith("|") ? "\n" : " ");
      continue;
    }
    data[key] = unquote(inline);
    i += 1;
  }
  return data;
}

function unquote(value) {
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }
  return value;
}

function lookup(expr, ctx) {
  let cur = ctx;
  for (const part of expr.trim().split(".")) {
    if (cur == null) return undefined;
    cur = cur[part];
  }
  return cur;
}

function relativeUrl(site, urlPath) {
  const base = site.baseurl || "";
  const normalized = urlPath.startsWith("/") ? urlPath : `/${urlPath}`;
  return `${base.replace(/\/$/, "")}${normalized}`;
}

function absoluteUrl(site, urlPath) {
  return `${site.url.replace(/\/$/, "")}${relativeUrl(site, urlPath)}`;
}

function evalOutput(expr, ctx) {
  const parts = expr.split("|").map((part) => part.trim());
  let value = readValue(parts[0], ctx);
  for (const filter of parts.slice(1)) {
    const match = filter.match(/^(\w+)(?::\s*(?:"([^"]*)"|'([^']*)'))?$/);
    if (!match) throw new Error(`Unknown filter in {{ ${expr} }}`);
    const arg = match[2] ?? match[3];
    if (match[1] === "relative_url") value = relativeUrl(ctx.site, value ?? "");
    else if (match[1] === "absolute_url") value = absoluteUrl(ctx.site, value ?? "");
    else if (match[1] === "default") {
      if (value === undefined || value === null || value === "") value = arg ?? "";
    } else throw new Error(`Unknown filter ${match[1]}`);
  }
  return value ?? "";
}

function readValue(token, ctx) {
  if (/^(['"]).*\1$/.test(token)) return token.slice(1, -1);
  return lookup(token, ctx);
}

function evalCond(expr, ctx) {
  const eq = expr.match(/^([\w.]+)\s*==\s*(?:"([^"]*)"|'([^']*)')$/);
  if (eq) return String(lookup(eq[1], ctx) ?? "") === (eq[2] ?? eq[3]);
  const contains = expr.match(/^([\w.]+)\s+contains\s+(?:"([^"]*)"|'([^']*)')$/);
  if (contains) return String(lookup(contains[1], ctx) ?? "").includes(contains[2] ?? contains[3]);
  if (/^[\w.]+$/.test(expr)) {
    const value = lookup(expr, ctx);
    return value !== undefined && value !== null && value !== "" && value !== false;
  }
  throw new Error(`Unsupported condition: ${expr}`);
}

function seoTags(ctx) {
  const { site, page } = ctx;
  const title = page.title && page.title !== site.title ? `${page.title} | ${site.title}` : site.title;
  const description = page.description || site.description || "";
  const canonical = absoluteUrl(site, page.url);
  const locale = page.lang === "fr" ? "fr_FR" : "en_US";
  const jsonLd = JSON.stringify({
    "@context": "https://schema.org",
    "@type": "WebPage",
    headline: page.title || site.title,
    url: canonical,
    description,
  }).replaceAll("<", "\\u003c");
  return [
    `<title>${escapeHtml(title)}</title>`,
    `<meta name="description" content="${escapeHtml(description)}">`,
    `<link rel="canonical" href="${escapeHtml(canonical)}">`,
    `<meta property="og:title" content="${escapeHtml(page.title || site.title)}">`,
    `<meta property="og:description" content="${escapeHtml(description)}">`,
    `<meta property="og:url" content="${escapeHtml(canonical)}">`,
    `<meta property="og:site_name" content="${escapeHtml(site.title)}">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:locale" content="${locale}">`,
    `<meta name="twitter:card" content="summary">`,
    `<meta name="twitter:title" content="${escapeHtml(title)}">`,
    `<meta name="twitter:description" content="${escapeHtml(description)}">`,
    `<script type="application/ld+json">${jsonLd}</script>`,
  ].join("\n");
}

export function renderLiquid(src, ctx, includesDir = path.join(siteDir, "_includes")) {
  let i = 0;
  function parseBlock(stops) {
    let html = "";
    while (i < src.length) {
      const next = src.indexOf("{", i);
      if (next < 0) {
        html += src.slice(i);
        i = src.length;
        break;
      }
      html += src.slice(i, next);
      if (src.startsWith("{{", next)) {
        const end = src.indexOf("}}", next + 2);
        if (end < 0) throw new Error("Unclosed {{");
        const expr = src.slice(next + 2, end).trim();
        const value = String(evalOutput(expr, ctx) ?? "");
        html += expr === "content" ? value : escapeHtml(value);
        i = end + 2;
        continue;
      }
      if (!src.startsWith("{%", next)) {
        html += "{";
        i = next + 1;
        continue;
      }
      const end = src.indexOf("%}", next + 2);
      if (end < 0) throw new Error("Unclosed {%");
      const tag = src.slice(next + 2, end).trim();
      i = end + 2;
      const name = tag.split(/\s+/)[0];
      if (stops?.includes(name)) return { html, tag: name };
      if (name === "if") {
        const taken = evalCond(tag.slice(2).trim(), ctx);
        const inner = parseBlock(["else", "endif"]);
        let other = "";
        if (inner.tag === "else") other = parseBlock(["endif"]).html;
        html += taken ? inner.html : other;
      } else if (name === "include") {
        const file = tag.match(/^include\s+(\S+)/)?.[1];
        if (!file) throw new Error(`Bad include: ${tag}`);
        html += renderLiquid(fs.readFileSync(path.join(includesDir, file), "utf8"), ctx, includesDir);
      } else if (name === "seo") {
        html += seoTags(ctx);
      } else {
        throw new Error(`Unsupported tag {% ${tag} %}`);
      }
    }
    if (stops?.length) throw new Error(`Missing {% ${stops.join(" or ")} %}`);
    return { html, tag: null };
  }
  return parseBlock(null).html;
}

function createMarked() {
  const used = new Set();
  const marked = new Marked({ gfm: true });
  marked.use({
    renderer: {
      heading({ tokens, depth, text }) {
        const inner = this.parser.parseInline(tokens);
        let id = slugify(text) || "section";
        let unique = id;
        let n = 2;
        while (used.has(unique)) unique = `${id}-${n++}`;
        used.add(unique);
        return `<h${depth} id="${escapeHtml(unique)}">${inner}</h${depth}>\n`;
      },
    },
  });
  return marked;
}

function renderMarkdown(body) {
  return createMarked().parse(body);
}

function rewriteMdLinks(html, fromFile, pages) {
  return html.replace(/href="([^"]+)"/g, (all, href) => {
    if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith("//") || href.startsWith("#")) return all;
    const hashAt = href.indexOf("#");
    const pathPart = hashAt >= 0 ? href.slice(0, hashAt) : href;
    const hash = hashAt >= 0 ? href.slice(hashAt) : "";
    if (!pathPart.endsWith(".md")) return all;
    const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), pathPart));
    const page = pages.get(resolved);
    if (!page) throw new Error(`Unresolved link ${href} from ${fromFile}`);
    return `href="${page.url}${hash}"`;
  });
}

function destination(urlPath) {
  if (urlPath.endsWith("/")) return path.join(outDir, urlPath.slice(1), "index.html");
  return path.join(outDir, urlPath.slice(1));
}

function writePage(urlPath, html) {
  if (html.includes("{{") || html.includes("{%")) {
    throw new Error(`Template left unrendered in ${urlPath}`);
  }
  const file = destination(urlPath);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, html);
}

export function build() {
  const site = parseScalars(fs.readFileSync(path.join(siteDir, "_config.yml"), "utf8"));
  const docsDest = path.join(siteDir, "docs");
  fs.rmSync(docsDest, { recursive: true, force: true });
  fs.cpSync(path.join(repoDir, "docs"), docsDest, { recursive: true });
  const prepared = spawnSync("sh", ["scripts/prepare-docs.sh"], { cwd: siteDir, stdio: "inherit" });
  if (prepared.status !== 0) throw new Error("prepare-docs.sh failed");

  const mdFiles = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(abs);
      else if (entry.name.endsWith(".md")) mdFiles.push(abs);
    }
  }
  walk(docsDest);

  const pages = new Map();
  const docs = [];
  for (const abs of mdFiles) {
    const rel = path.posix.relative(siteDir, abs).split(path.sep).join("/");
    const { data, body } = parseFrontMatter(fs.readFileSync(abs, "utf8"));
    const heading = body.match(/^#\s+(.+)$/m)?.[1];
    if (!heading) throw new Error(`No title heading in ${rel}`);
    const page = {
      rel,
      body,
      url: data.permalink || defaultDocUrl(rel),
      lang: data.lang || (rel.startsWith("docs/fr/") ? "fr" : "en"),
      title: plainHeading(heading).trim(),
      description: data.description || "",
      alternate: data.alternate || "",
    };
    pages.set(rel, page);
    docs.push(page);
  }

  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  fs.cpSync(path.join(siteDir, "assets"), path.join(outDir, "assets"), { recursive: true });
  fs.writeFileSync(path.join(outDir, ".nojekyll"), "");

  const layout = fs.readFileSync(path.join(siteDir, "_layouts/docs.html"), "utf8");
  for (const page of docs) {
    let content = renderMarkdown(page.body);
    content = content.replace(/<h1\b[^>]*>[\s\S]*?<\/h1>\s*/, "");
    content = rewriteMdLinks(content, page.rel, pages);
    const html = renderLiquid(layout, { site, page, content });
    writePage(page.url, html);
  }

  for (const rel of ["index.html", "fr/index.html"]) {
    const raw = fs.readFileSync(path.join(siteDir, rel), "utf8");
    const { data, body } = parseFrontMatter(raw);
    const url = data.permalink || `/${rel}`;
    const html = renderLiquid(body, {
      site,
      page: { ...data, url, lang: data.lang || site.lang },
      content: "",
    });
    writePage(url, html);
  }

  const locs = ["/", "/fr/", ...docs.map((page) => page.url)].sort();
  const sitemap = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...locs.map((loc) => `  <url><loc>${escapeHtml(absoluteUrl(site, loc))}</loc></url>`),
    "</urlset>",
    "",
  ].join("\n");
  fs.writeFileSync(path.join(outDir, "sitemap.xml"), sitemap);
  assertBuilt();
}

function defaultDocUrl(rel) {
  const inside = rel.slice("docs/".length);
  if (inside === "README.md") return "/docs/";
  if (inside === "fr/README.md") return "/docs/fr/";
  return `/${rel.replace(/\.md$/, ".html")}`;
}

function assertBuilt() {
  const read = (rel) => fs.readFileSync(path.join(outDir, rel), "utf8");
  const home = read("index.html");
  const install = read("docs/install.html");
  const frInstall = read("docs/fr/installation.html");
  const index = read("docs/index.html");
  for (const [name, html] of Object.entries({ home, install, frInstall, index })) {
    if (html.includes("{{") || html.includes("{%")) throw new Error(`Unrendered template in ${name}`);
  }
  if (!home.includes("https://design.nicolasjouanno.com/design-system.css")) {
    throw new Error("Design system stylesheet missing from the home page");
  }
  if (!home.includes('href="https://feezify.nicolasjouanno.com/"')) {
    throw new Error("Canonical URL missing from the home page");
  }
  if (!install.includes('id="b--developer-path"') || !install.includes('id="a--no-terminal-3-steps"')) {
    throw new Error("Install page heading ids drifted");
  }
  if (!frInstall.includes('id="b--parcours-développeur"')) {
    throw new Error("French install page heading id drifted");
  }
  if (!index.includes('href="/docs/what-is-feezify.html"') || index.includes('href="what-is-feezify.md"')) {
    throw new Error("Docs index links were not rewritten");
  }
  if (!install.includes("https://github.com/jn-prod/feezify/blob/master/AGENTS.md")) {
    throw new Error("Off-site docs links were not rewritten to GitHub");
  }
  if (!fs.existsSync(path.join(outDir, ".nojekyll"))) throw new Error(".nojekyll missing");
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  build();
}
