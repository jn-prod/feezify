import assert from "node:assert/strict";
import test from "node:test";
import { slugify, renderLiquid } from "./build.mjs";

test("heading ids match the anchors already published in the pages", () => {
  assert.equal(slugify("B — Developer path"), "b--developer-path");
  assert.equal(slugify("A — No terminal (3 steps)"), "a--no-terminal-3-steps");
  assert.equal(slugify("B — Parcours développeur"), "b--parcours-développeur");
  assert.equal(
    slugify("Step 1 — Connect Strava *(optional but recommended)*"),
    "step-1--connect-strava-optional-but-recommended",
  );
});

test("renders the template subset used by the pages", () => {
  const site = {
    url: "https://feezify.nicolasjouanno.com",
    baseurl: "",
    title: "feezify",
    github_url: "https://github.com/jn-prod/feezify",
    design_css: "https://design.example/design-system.css",
    description: "desc",
  };
  const html = renderLiquid(
    `<a href="{{ '/' | relative_url }}">{{ site.title }}</a>{% if page.lang == 'fr' %}FR{% else %}EN{% endif %}{% seo %}`,
    {
      site,
      page: { lang: "en", title: "Install", url: "/docs/install.html", description: "How", alternate: "" },
      content: "",
    },
    "/tmp/does-not-exist",
  );
  assert.match(html, /href="\/"/);
  assert.match(html, />feezify</);
  assert.match(html, /EN/);
  assert.doesNotMatch(html, /FR/);
  assert.match(html, /<link rel="canonical" href="https:\/\/feezify\.nicolasjouanno\.com\/docs\/install\.html">/);
  assert.doesNotMatch(html, /\{\{|\{\%/);
});
