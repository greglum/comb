import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { listFiles } from "../lib/files.mjs";
import { overlayChecksum } from "../lib/overlay.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(join(REPO, path), "utf8");
const withoutCode = (text) => text.replace(/^ *```[\s\S]*?^ *```/gm, "");
const filesIn = (...dirs) => dirs.flatMap((dir) => listFiles(join(REPO, dir)).map((path) => `${dir}/${path}`));

test("overlay/ and patches/ are exactly what bin/comb save wrote", () => {
  assert.equal(
    overlayChecksum(),
    read("patches/overlay.sha256"),
    "overlay/ or patches/ was edited by hand. They are a generated copy: make the change in the dev worktree, commit it there, and run `bin/comb save`.",
  );
});

test("no Comb source sets a server origin, which would break remote and desktop windows", () => {
  const origin = /VITE_(?:HTTP|WS)_URL/;
  const found = [...filesIn("lib", "bin", "overlay", "patches")].filter((path) => origin.test(read(path)));
  assert.deepEqual(found, [], "T3 Code finds its own server. Remove the origin.");
});

test("relative links in the docs point at files and headings that exist", () => {
  const docs = ["README.md", "AGENTS.md", "PROMPT.md", ...filesIn("docs").filter((path) => path.endsWith(".md"))];
  const slugs = (path) => {
    const seen = new Map();
    return withoutCode(read(path))
      .split("\n")
      .filter((line) => /^#{1,6} /.test(line))
      .map((line) => {
        const text = line.replace(/^#+ /, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").trim().toLowerCase();
        const slug = text.replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-");
        const count = seen.get(slug) ?? 0;
        seen.set(slug, count + 1);
        return count ? `${slug}-${count}` : slug;
      });
  };
  const broken = docs.flatMap((doc) =>
    [...withoutCode(read(doc)).matchAll(/\]\((?!https?:|mailto:)([^)\s]*)(?:\s+"[^"]*")?\)/g)].flatMap(([, link]) => {
      const [file, heading] = link.split("#");
      const target = file ? join(dirname(doc), file) : doc;
      const ok = existsSync(join(REPO, target)) && (!heading || slugs(target).includes(heading));
      return ok ? [] : [`${doc}: ${link}`];
    }),
  );
  assert.deepEqual(broken, []);
});
