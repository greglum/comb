import { constants, copyFileSync, lstatSync, mkdirSync, readdirSync, realpathSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";

/** Regular files below root, as sorted relative paths. */
export function listFiles(root) {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)))
    .sort();
}

/** Finder metadata, or what a stopped writeFile left behind. Never source. */
export const isJunkFile = (path) => basename(path) === ".DS_Store" || path.endsWith(".tmp");

/** Whether a build file is there and whole enough to load. Only a page, metadata or asset is never empty. */
export function isIntactBuildFile(root, path) {
  try {
    const stat = lstatSync(join(root, path));
    const needsContent = path.startsWith("assets/") || /^[^/]+\.(?:html|json)$/.test(path);
    return stat.isFile() && (stat.size > 0 || !needsContent);
  } catch {
    return false;
  }
}

/** Symlinks or file-named/empty folders inside a build tree that could hide damaged output. */
export function listDamagedBuildEntries(root) {
  const damaged = [];
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    const full = join(entry.parentPath, entry.name);
    const rel = relative(root, full);
    if (entry.isSymbolicLink()) {
      damaged.push(rel);
    } else if (entry.isDirectory()) {
      const looksLikeFile = /\.(?:js|css|html|json)$/i.test(entry.name);
      if (looksLikeFile || readdirSync(full).length === 0) damaged.push(rel);
    }
  }
  return damaged.sort();
}

/** The path with links and letter case as they are on disk, or null when there is nothing there. */
export function canonicalPath(path) {
  try {
    return realpathSync.native(path);
  } catch {
    return null;
  }
}

/** Remove a file, symlink, or empty directory. Refuses non-empty directories so unrelated contents stay intact. */
export function removeFileOrEmptyDir(path) {
  let stat;
  try {
    stat = lstatSync(path);
  } catch (error) {
    // Anything else does not say that it is gone.
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return;
    throw error;
  }
  if (stat.isDirectory()) {
    try {
      rmdirSync(path);
    } catch {
      throw new Error(`${path} is a non-empty folder and was left alone.`);
    }
    return;
  }
  rmSync(path, { force: true });
}

/** Never visible half-written. A full copy on macOS, where Node does not clone files. */
export function copyFile(from, to) {
  mkdirSync(dirname(to), { recursive: true });
  const tmp = `${to}.tmp`;
  copyFileSync(from, tmp, constants.COPYFILE_FICLONE);
  try {
    if (lstatSync(to).isDirectory()) removeFileOrEmptyDir(to);
  } catch (err) {
    if (err?.code !== "ENOENT") {
      rmSync(tmp, { force: true });
      throw err;
    }
  }
  renameSync(tmp, to);
}

/** `check` runs right before the new file goes live, and stops it by throwing. */
export function writeFile(path, content, check = () => {}) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  // Removed and made anew, because writing to a link left here would change the file it points to.
  rmSync(tmp, { force: true });
  writeFileSync(tmp, content, { flag: "wx" });
  try {
    check();
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
  renameSync(tmp, path);
}

export const writeJson = (path, value) => writeFile(path, `${JSON.stringify(value, null, 2)}\n`);
