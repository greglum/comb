import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { copyFile, isIntactBuildFile, listFiles, removeFileOrEmptyDir, writeJson } from "./files.mjs";

/** Builds whose files stay in the publish folder, so an open window can still load its chunks. */
const KEEP_GENERATIONS = 3;
const BUILD_FILE = "comb-build.json";

function readGenerations(manifest) {
  if (!existsSync(manifest)) return { ok: false, entries: [] };
  try {
    const parsed = JSON.parse(readFileSync(manifest, "utf8"));
    if (!Array.isArray(parsed)) return { ok: false, entries: [] };
    const valid = parsed.every(
      (entry) =>
        entry &&
        typeof entry === "object" &&
        typeof entry.id === "string" &&
        Array.isArray(entry.files) &&
        entry.files.length > 0 &&
        entry.files.every((file) => typeof file === "string"),
    );
    return valid ? { ok: true, entries: parsed } : { ok: false, entries: [] };
  } catch {
    return { ok: false, entries: [] };
  }
}

/**
 * Equal for every two names that a Mac disk can take for one file, and for some that it cannot. Other
 * letters than ASCII are left out, because their rules are the disk's own. A wrong match only keeps a file longer.
 */
const anyCase = (path) => path.toLowerCase().toUpperCase().normalize("NFKD").replace(/[^\x00-\x7f]/g, "");

/**
 * Updates the folder the app is watching. The app reloads when index.html changes, so
 * index.html goes last and by rename. The folder itself is never replaced.
 * After that rename the build is live, so a failed cleanup is returned as `leftovers`, not thrown.
 */
export function publish(build, current, id) {
  mkdirSync(current, { recursive: true });
  if (lstatSync(current).isSymbolicLink()) {
    throw new Error(`${current} is a symlink. The app only accepts a real folder.`);
  }
  const files = listFiles(build);
  if (!files.includes("index.html")) throw new Error(`${build} has no index.html`);

  const last = [BUILD_FILE, "index.html"];
  for (const path of files.filter((path) => !last.includes(path))) {
    const [from, to] = [join(build, path), join(current, path)];
    const toStat = existsSync(to) ? lstatSync(to) : null;
    const sameAsset =
      path.startsWith("assets/") &&
      toStat?.isFile() &&
      toStat.size === statSync(from).size &&
      readFileSync(from).equals(readFileSync(to));
    if (!sameAsset) copyFile(from, to);
  }

  const manifest = `${current}.generations.json`;
  const { ok, entries: earlier } = readGenerations(manifest);
  const all = ok ? [{ id, files }, ...earlier.filter((entry) => entry.id !== id)] : [{ id, files }];
  const generations = all.slice(0, KEEP_GENERATIONS);
  const dropped = ok ? all.slice(KEEP_GENERATIONS) : [];
  // Keeps every file on record until it is gone, so a run that stops here cleans up next time.
  writeJson(manifest, [...generations, ...dropped]);
  if (files.includes(BUILD_FILE)) copyFile(join(build, BUILD_FILE), join(current, BUILD_FILE));

  // A plain write, not a clone: a clone keeps the old modification time and the app would miss it.
  const indexDest = join(current, "index.html");
  const pending = join(current, ".index.html.tmp");
  writeFileSync(pending, readFileSync(join(build, "index.html")));
  try {
    if (lstatSync(indexDest).isDirectory()) removeFileOrEmptyDir(indexDest);
  } catch (err) {
    if (err?.code !== "ENOENT") {
      rmSync(pending, { force: true });
      throw err;
    }
  }
  renameSync(pending, indexDest);

  // Only what an earlier publish put there. One file that cannot go must not keep the rest.
  const keep = new Set(generations.flatMap((entry) => entry.files));
  // Where the disk ignores letter case, an old name can be a kept file. It waits until that one goes too.
  const keepAnyCase = new Set([...keep].map(anyCase));
  const waiting = new Set();
  let leftovers = null;
  for (const path of new Set(dropped.flatMap((entry) => entry.files))) {
    if (keep.has(path)) continue;
    if (keepAnyCase.has(anyCase(path))) {
      waiting.add(path);
      continue;
    }
    try {
      removeFileOrEmptyDir(join(current, path));
    } catch (error) {
      waiting.add(path);
      leftovers ??= error;
    }
  }
  const remaining = dropped
    .map((entry) => ({ ...entry, files: entry.files.filter((path) => waiting.has(path)) }))
    .filter((entry) => entry.files.length > 0);
  try {
    writeJson(manifest, [...generations, ...remaining]);
  } catch (error) {
    leftovers ??= error;
  }
  return { leftovers };
}

/** Whether the folder still holds every file of the build it was last given, none of them emptied. */
export function isPublishedWhole(current, id) {
  const { ok, entries } = readGenerations(`${current}.generations.json`);
  if (!ok || entries.length === 0) return false;
  const [live] = entries;
  return (
    live.id === id &&
    live.files.includes("index.html") &&
    live.files.every((path) => isIntactBuildFile(current, path))
  );
}
