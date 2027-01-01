import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isIntactBuildFile, listDamagedBuildEntries, listFiles } from "./files.mjs";

const HTML_LINK = /(?:src|href)="\/([^"?#]+)"/g;
const PRELOADED = /"(assets\/[\w.-]+\.(?:js|css))"/g;
const IMPORTED = /(?:from|import|import\()\s*["'`]\.\/([\w.-]+\.js)["'`]/g;
const BAKED_VERSION = /APP_VERSION:["'`]([^"'`]*)["'`]/g;
const COMB_ROUTE = /path:["'`]\/comb["'`]/;

/** Throws unless the build is complete, has the /comb route and was made for this version. */
export function verifyBuild(dist, version) {
  const damaged = listDamagedBuildEntries(dist);
  if (damaged.length) throw new Error(`Files in the build are damaged:\n${damaged.slice(0, 10).join("\n")}`);
  const files = new Set(listFiles(dist));
  if (!files.has("index.html")) throw new Error("The build has no index.html");
  const empty = [...files].filter((path) => !isIntactBuildFile(dist, path));
  if (empty.length) throw new Error(`Files in the build are empty:\n${empty.slice(0, 10).join("\n")}`);

  const missing = new Set();
  const versions = new Set();
  let hasCombRoute = false;
  const need = (path, from) => files.has(path) || missing.add(`${path} (used by ${from})`);
  for (const file of files) {
    const isScript = /^assets\/[^/]+\.js$/.test(file);
    if (!isScript && !/^[^/]+\.html$/.test(file)) continue;
    const text = readFileSync(join(dist, file), "utf8");
    if (!isScript) {
      for (const [, path] of text.matchAll(HTML_LINK)) need(path, file);
      continue;
    }
    if (text.includes("__vite__mapDeps")) {
      for (const [, path] of text.matchAll(PRELOADED)) need(path, file);
    }
    for (const [, name] of text.matchAll(IMPORTED)) need(`assets/${name}`, file);
    for (const [, baked] of text.matchAll(BAKED_VERSION)) versions.add(baked);
    hasCombRoute ||= COMB_ROUTE.test(text);
  }
  if (missing.size) throw new Error(`Files the build needs are missing:\n${[...missing].slice(0, 10).join("\n")}`);
  if (!hasCombRoute || ![...files].some((file) => file.startsWith("assets/_chat.comb-"))) {
    throw new Error("The /comb route is not in the build");
  }
  if (versions.size !== 1 || !versions.has(version)) {
    throw new Error(`The bundle says version ${[...versions].join(", ") || "nothing"}, expected ${version}`);
  }
}
