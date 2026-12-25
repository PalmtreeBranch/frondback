import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { test } from "node:test";

const read = (path) => readFileSync(path, "utf8");
const isFile = (path) => existsSync(path) && statSync(path).isFile();

test("every link on the website and in the docs leads somewhere", () => {
  execFileSync("node", ["scripts/site.mjs"]);
  const pages = readdirSync("site/dist", { recursive: true }).filter((file) => file.endsWith(".html"));
  assert.ok(pages.length >= 7);
  for (const page of pages) {
    for (const [, link] of read(`site/dist/${page}`).matchAll(/(?:href|src|srcset)="([^"]*)"/g)) {
      const repo = link.match(/^https:\/\/github\.com\/PalmtreeBranch\/frondback\/blob\/main\/([^#]*)/);
      if (repo) assert.ok(isFile(repo[1]), `${page} links to ${link}`);
      if (/^(https?:|data:)/.test(link)) continue;
      const [path, hash] = link.split("#");
      const target = path ? normalize(join("site/dist", dirname(page), path)) : `site/dist/${page}`;
      const file = isFile(target) ? target : join(target, "index.html");
      assert.ok(isFile(file), `${page} links to ${link}`);
      if (hash) assert.ok(read(file).includes(`id="${hash}"`), `${page} links to ${link}`);
    }
  }
  for (const file of ["README.md", "CONTRIBUTING.md", "SECURITY.md", ...readdirSync("docs").filter((name) => name.endsWith(".md")).map((name) => `docs/${name}`)]) {
    for (const [, link] of read(file).matchAll(/(?:\]\(|src="|srcset=")((?!https?:|#)[^)"]+)/g)) {
      assert.ok(existsSync(join(dirname(file), link.split("#")[0])), `${file} links to ${link}`);
    }
  }
});

test("the setup prompt is the same everywhere", () => {
  const prompt = read("src/views/shared.tsx").match(/SELF_HOST = "([^"]+)"/)[1];
  for (const file of ["README.md", "docs/README.md", "site/dist/index.html"]) assert.ok(read(file).includes(prompt), file);
});

test("the Next.js guide and MIT widget bundle build cleanly", () => {
  assert.ok(isFile("site/dist/docs/nextjs-integration/index.html"));
  assert.match(read("src/widget/LICENSE"), /MIT License/);
  const widget = read("site/dist/widget.js");
  for (const feature of ["destroy", "excludePaths", "data-frondback", "Escape"]) {
    assert.ok(widget.includes(feature), `widget.js includes ${feature}`);
  }
});
