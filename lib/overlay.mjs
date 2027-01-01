import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative, resolve } from "node:path";
import {
  COMB_DIR,
  DEV_TREE,
  GENERATED_FILES,
  ROUTE_FILE,
  SEAM_FILES,
  SOURCE,
  isOverlayPath,
} from "./config.mjs";
import { canonicalPath, isJunkFile, listFiles, writeFile } from "./files.mjs";
import { capture, probe } from "./run.mjs";

const OVERLAY = join(SOURCE, "overlay");
const PATCH = join(SOURCE, "patches/seams.patch");
/** Of what the last save wrote, and written last. Files that do not fit it are a mix of two versions or edited by hand. */
const CHECKSUM = join(SOURCE, "patches/overlay.sha256");
/**
 * Modules, repo names and settings of a private overlay. Matches any file name or content with one of
 * these in it. The repo name matches only with its separator.
 */
const PRIVATE_NAME = /fleetMemoryWrite|systemHealth|t3[-_]deck/i;

/** What Comb is written in. Screenshots, logs and test reports beside the source are not part of it. */
const SOURCE_FILE = /\.(?:ts|tsx|css)$/;

const overlayFiles = () => listFiles(OVERLAY).filter((path) => !isJunkFile(path));

/** Whether the text names the user's own home folder. `/home/ann` is not in `/home/anna`. */
function namesHome(text) {
  const home = resolve(homedir());
  if (home === "/") return false;
  const homes = new Set([home, canonicalPath(home) ?? home]);
  return [...homes].some((path) => new RegExp(`${RegExp.escape(path)}(?![\\w-])`).test(text));
}

const foldCase = (path) => path.normalize().toLowerCase();

/** Resolves the exact on-disk spelling of a relative path without following symlinks. */
function diskPath(root, path, entries) {
  let dir = root;
  const actual = [];
  for (const part of path.split("/")) {
    let names = entries.get(dir);
    if (!names) {
      names = readdirSync(dir);
      entries.set(dir, names);
    }
    const hit = names.includes(part) ? part : names.find((name) => foldCase(name) === foldCase(part));
    if (!hit) return null;
    actual.push(hit);
    dir = join(dir, hit);
  }
  return actual.join("/");
}

/** Two spellings of one file or folder. A Mac disk can hold only one of them. */
function findCaseClash(paths) {
  const seen = new Map();
  for (const path of paths) {
    const parts = path.split("/");
    for (let end = 1; end <= parts.length; end += 1) {
      const part = parts.slice(0, end).join("/");
      const known = seen.get(foldCase(part));
      if (known && known !== part) return [known, part];
      seen.set(foldCase(part), part);
    }
  }
  return null;
}

/**
 * Where the disk ignores case, an old spelling of this path is the same file. It is renamed, because
 * removing it later would remove the new file.
 */
function adoptCase(root, path) {
  let dir = root;
  for (const part of path.split("/")) {
    const target = join(dir, part);
    if (!existsSync(target)) return;
    const names = readdirSync(dir);
    if (!names.includes(part)) {
      const old = names.find((name) => foldCase(name) === foldCase(part));
      if (old) renameSync(join(dir, old), target);
    }
    dir = target;
  }
}

export function checksumOf(files, patch) {
  const hash = createHash("sha256");
  const sorted = files.toSorted((a, b) => (a.path < b.path ? -1 : 1));
  for (const { path, content } of [...sorted, { path: "seams.patch", content: Buffer.from(patch) }]) {
    hash.update(`${path}\0${content.length}\0`).update(content);
  }
  return `${hash.digest("hex")}\n`;
}

/** The checksum of what is in overlay/ and patches/ now. It is the saved one unless something was edited since. */
export const overlayChecksum = () =>
  checksumOf(overlayFiles().map((path) => ({ path, content: readFileSync(join(OVERLAY, path)) })), readFileSync(PATCH));

/** Reads the overlay once, so a `save` during a build cannot mix two versions. */
export function loadOverlay() {
  if (!existsSync(OVERLAY) || !existsSync(PATCH)) {
    throw new Error("There is no saved overlay yet. Run `bin/comb save` first.");
  }
  const files = overlayFiles().map((path) => {
    if (!isOverlayPath(path)) throw new Error(`Not an overlay file: ${path}`);
    return { path, content: readFileSync(join(OVERLAY, path)) };
  });
  if (!files.some(({ path }) => path === ROUTE_FILE)) {
    throw new Error(`The overlay has no ${ROUTE_FILE}`);
  }
  const patch = readFileSync(PATCH);
  // Git removes a file for a moment when it updates it, so a missing one is no better than a wrong one.
  if (!existsSync(CHECKSUM) || readFileSync(CHECKSUM, "utf8") !== checksumOf(files, patch)) {
    throw new Error(
      `overlay/ and patches/ in ${SOURCE} do not fit patches/overlay.sha256. A save or a Git update stopped halfway or is still running, or a file was edited by hand. Run \`bin/comb save\`, or restore both folders with Git.`,
    );
  }
  const hash = createHash("sha256");
  // The build bakes this path in, so another checkout needs its own build.
  hash.update(`source\0${SOURCE}\0`);
  for (const { path, content } of [...files, { path: "seams.patch", content: patch }]) {
    hash.update(`${path}\0${content.length}\0`).update(content);
  }
  return { files, patch, hash: hash.digest("hex").slice(0, 10) };
}

/** Mode and content id as Git would record them, for the bytes that were read and not for a later version. */
function gitEntry(info, content) {
  const mode = info.isSymbolicLink() ? "120000" : info.mode & 0o100 ? "100755" : "100644";
  return `${mode} ${createHash("sha1").update(`blob ${content.length}\0`).update(content).digest("hex")}`;
}

/** Path to mode and content id, from `git ls-tree -z` or `git ls-files -s -z`. A conflict equals nothing. */
const parseEntries = (output) =>
  new Map(
    output
      .split("\0")
      .filter(Boolean)
      .map((line) => {
        const tab = line.indexOf("\t");
        const [mode, second, third] = line.slice(0, tab).split(" ");
        const id = second === "blob" ? third : third === "0" ? second : "conflict";
        return [line.slice(tab + 1), `${mode} ${id}`];
      }),
  );

/**
 * What of these paths is not the same on disk, in this repo's last commit and in its index, so that writing or
 * removing it could lose work. A missing file is a state too: a deletion can be uncommitted. That Git holds the
 * content somewhere is no proof. Where Git cannot answer, every file that exists counts.
 */
function findUncommitted(paths) {
  const git = (...args) => parseEntries(probe("git", ["-C", SOURCE, ...args, "--", "overlay", "patches"]) ?? "");
  const head = git("ls-tree", "-r", "-z", "HEAD");
  const index = git("ls-files", "-s", "-z");
  // Exact names, with links, which are not followed.
  const disk = new Map();
  const wantedNames = new Set(paths.map(foldCase));
  const spellings = new Map();
  const spell = (path) => spellings.set(foldCase(path), [...(spellings.get(foldCase(path)) ?? []), path]);
  // A deleted file is only known here, and a new spelling of it would bring it back.
  for (const path of new Set([...head.keys(), ...index.keys()])) spell(path);
  for (const folder of ["overlay", "patches"].filter((name) => existsSync(join(SOURCE, name)))) {
    for (const entry of readdirSync(join(SOURCE, folder), { recursive: true, withFileTypes: true })) {
      const path = relative(SOURCE, join(entry.parentPath, entry.name));
      if (entry.isDirectory() && !wantedNames.has(foldCase(path))) continue;
      disk.set(path, join(SOURCE, path));
      spell(path);
    }
  }
  const onDisk = (path) => {
    const file = disk.get(path);
    if (!file) return undefined;
    const info = lstatSync(file);
    if (info.isSymbolicLink()) return gitEntry(info, Buffer.from(readlinkSync(file)));
    return info.isFile() ? gitEntry(info, readFileSync(file)) : "other";
  };
  const isClean = (path) => onDisk(path) === head.get(path) && head.get(path) === index.get(path);
  // Another spelling can be the same file, and a link in place of a folder would lead the write elsewhere.
  const touched = paths.flatMap((path) => {
    const parts = path.split("/");
    const above = parts.slice(1).map((_, at) => parts.slice(0, at + 1).join("/"));
    return [path, ...(spellings.get(foldCase(path)) ?? []), ...above.flatMap((dir) => spellings.get(foldCase(dir)) ?? [])];
  });
  const isFolder = (path) => paths.some((each) => foldCase(each).startsWith(`${foldCase(path)}/`));
  return [...new Set(touched)].filter((path) => isFolder(path) || !isClean(path));
}

/** Writes and removals would follow such a link out of this repo, so not even `force` allows one. */
function refuseLinkedFolders() {
  for (const root of [OVERLAY, join(SOURCE, "patches")]) {
    const info = lstatSync(root, { throwIfNoEntry: false });
    if (!info) continue;
    const entries = info.isDirectory() ? readdirSync(root, { recursive: true, withFileTypes: true }) : [];
    const link = entries
      .filter((entry) => entry.isSymbolicLink())
      .map((entry) => join(entry.parentPath, entry.name))
      .find((path) => statSync(path, { throwIfNoEntry: false })?.isDirectory());
    const wrong = info.isDirectory() ? link : root;
    if (wrong) throw new Error(`Nothing was saved. ${wrong} is not a real folder, and a link would lead the save elsewhere.`);
  }
}

/** `force` skips only the two checks for unfinished and unsaved work, never what may be published. */
export function save({ force = false } = {}) {
  if (!existsSync(DEV_TREE)) {
    throw new Error(
      `There is no dev worktree at ${DEV_TREE}. Make it with "Make it your own" in docs/install.md, or set T3_COMB_DEV_TREE to yours.`,
    );
  }
  refuseLinkedFolders();
  const git = (...args) => capture("save", "git", ["-C", DEV_TREE, ...args]);
  const paths = (...args) => git(...args).split("\0").filter(Boolean);
  // Another agent can commit or edit during a save, so everything is compared with this one commit.
  const head = git("rev-parse", "HEAD").trim();
  const base = git("describe", "--tags", "--abbrev=0", "--match", "v*nightly*", head).trim();

  const changed = [
    ...paths("diff", "--name-only", "-z", base),
    ...paths("ls-files", "--others", "--exclude-standard", "-z"),
  ];
  const strays = changed.filter(
    (path) => !isOverlayPath(path) && !SEAM_FILES.includes(path) && !GENERATED_FILES.includes(path),
  );
  if (strays.length) {
    throw new Error(
      `These files changed since ${base} but the pipeline does not carry them:\n  ${strays.join("\n  ")}\nMove the change into ${COMB_DIR}, or extend the lists in lib/config.mjs.`,
    );
  }

  // Looks at a link itself, so a broken one is refused below. Only a deleted file has no answer.
  const stat = (path) => lstatSync(join(DEV_TREE, path), { throwIfNoEntry: false });
  const listed = paths("ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", COMB_DIR, ROUTE_FILE);
  // Git still lists a tracked file whose folder became a link. Reading it would leave the worktree, and where the
  // link leads to no such file it would pass for deleted.
  const folders = [...listed, ...SEAM_FILES].flatMap((path) =>
    path.split("/").slice(0, -1).map((_, at, parts) => parts.slice(0, at + 1).join("/")),
  );
  const linkedFolder = [...new Set(folders)].find((path) => stat(path)?.isSymbolicLink());
  if (linkedFolder) throw new Error(`Nothing was saved. Not a real folder: ${linkedFolder}`);
  const entries = new Map();
  const wanted = [
    ...new Set(
      listed
        .filter((path) => !isJunkFile(path) && stat(path))
        .map((path) => diskPath(DEV_TREE, path, entries))
        .filter((path) => path && !isJunkFile(path) && stat(path)),
    ),
  ];
  const link = wanted.find((path) => !stat(path).isFile());
  if (link) throw new Error(`Not a regular file: ${link}`);
  const invalid = wanted.find((path) => !isOverlayPath(path));
  if (invalid) throw new Error(`Not an overlay file: ${invalid}`);
  const artifacts = wanted.filter((path) => !SOURCE_FILE.test(path));
  if (artifacts.length) {
    throw new Error(
      `Nothing was saved. These are not .ts, .tsx or .css source files:\n  ${artifacts.join("\n  ")}\nMove them out of ${COMB_DIR}, or extend SOURCE_FILE in lib/overlay.mjs.`,
    );
  }
  const seamLink = SEAM_FILES.find((path) => {
    const info = stat(path);
    return info && !info.isFile();
  });
  if (seamLink) throw new Error(`Not a regular file: ${seamLink}`);
  const clash = findCaseClash(wanted);
  if (clash) throw new Error(`Nothing was saved. These differ only in upper and lower case:\n  ${clash.join("\n  ")}`);
  if (!wanted.includes(ROUTE_FILE)) throw new Error(`${ROUTE_FILE} is missing in ${DEV_TREE}`);
  const patch = git("diff", "--no-color", "--no-ext-diff", "--full-index", base, ...(force ? [] : [head]), "--", ...SEAM_FILES);

  const files = wanted.map((path) => ({ path, content: readFileSync(join(DEV_TREE, path)) }));
  const isPrivate = ({ path, content }) => PRIVATE_NAME.test(path) || PRIVATE_NAME.test(content.toString());
  const inputs = [...files, { path: "patches/seams.patch", content: patch }];
  const refused = inputs.filter(isPrivate);
  if (refused.length) {
    throw new Error(
      `Nothing was saved. This public overlay must not carry private modules or names, but these files do:\n  ${refused.map(({ path }) => path).join("\n  ")}`,
    );
  }

  const personal = inputs.filter(({ content }) => namesHome(content.toString()));
  if (personal.length) {
    throw new Error(
      `Nothing was saved. This public overlay must not name your home folder, but these files do:\n  ${personal.map(({ path }) => path).join("\n  ")}`,
    );
  }

  // Exact names from the disk: existsSync would find a file under another spelling.
  const before = new Map(
    (existsSync(OVERLAY) ? overlayFiles() : []).map((path) => [path, readFileSync(join(OVERLAY, path))]),
  );
  const added = files.filter(({ path }) => !before.has(path));
  const edited = files.filter(({ path, content }) => before.has(path) && !content.equals(before.get(path)));
  const keep = new Set(wanted);
  const removed = [...before.keys()].filter((path) => !keep.has(path));
  const oldPatch = existsSync(PATCH) ? readFileSync(PATCH) : undefined;
  // Asked of the disk now, which finds a new spelling only where it ignores case.
  const atTarget = new Map(
    [...edited, ...added].map(({ path }) => {
      const file = join(OVERLAY, path);
      return [path, lstatSync(file, { throwIfNoEntry: false })?.isFile() ? readFileSync(file) : undefined];
    }),
  );
  // Looked at again right before each file is replaced or removed, because an edit can arrive after the check.
  // One that arrives between this look and the next system call is still lost. Nothing here can lock out an editor.
  const refuseNewEdit = (file, expected) => {
    if (force) return;
    const now = lstatSync(file, { throwIfNoEntry: false });
    const same = now ? now.isFile() && expected !== undefined && readFileSync(file).equals(expected) : expected === undefined;
    if (!same) {
      throw new Error(`The save stopped. ${file} changed while it ran and was left as it is. Commit or move that edit, then save again.`);
    }
  };
  const patchChanged = oldPatch?.toString() !== patch;

  if (!force) {
    const committed = parseEntries(git("ls-tree", "-r", "-z", head, "--", COMB_DIR, ROUTE_FILE, ...SEAM_FILES));
    const seams = SEAM_FILES.map((path) => diskPath(DEV_TREE, path, entries))
      .filter(Boolean)
      .map((path) => ({ path, content: readFileSync(join(DEV_TREE, path)) }));
    const onDisk = new Map(
      [...files, ...seams].map(({ path, content }) => {
        const info = stat(path);
        return [path, info && gitEntry(info, content)];
      }),
    );
    const unfinished = [...new Set([...onDisk.keys(), ...committed.keys()])].filter(
      (path) => !isJunkFile(path) && onDisk.get(path) !== committed.get(path),
    );
    if (unfinished.length) {
      throw new Error(
        `Nothing was saved. The dev worktree has uncommitted changes, maybe another agent's:\n  ${unfinished.join("\n  ")}\nCommit them there first, or use \`save --force\` to copy them as they are.`,
      );
    }
    const touched = [...[...added, ...edited].map(({ path }) => path), ...removed].map((path) => `overlay/${path}`);
    if (patchChanged) touched.push("patches/seams.patch");
    const lost = findUncommitted(touched);
    if (lost.length) {
      throw new Error(
        `Nothing was saved. These have uncommitted changes in ${SOURCE}, which saving would lose:\n  ${lost.join("\n  ")}\nCommit or restore them, or move an edit you want to keep to the dev worktree. \`save --force\` drops them.`,
      );
    }
  }

  if (!patch) throw new Error("The two sidebar files have no Comb edits, so there is nothing to patch.");

  // Everything is read and checked. Only now does the overlay change, with the removals last.
  for (const { path } of added) adoptCase(OVERLAY, path);
  for (const { path, content } of [...edited, ...added]) {
    const file = join(OVERLAY, path);
    writeFile(file, content, () => refuseNewEdit(file, atTarget.get(path)));
  }
  if (patchChanged) {
    writeFile(PATCH, patch, () => refuseNewEdit(PATCH, oldPatch));
  }
  // Only what was checked above. A folder that changed case took its old files along, so the spelling is looked up.
  for (const path of removed) {
    const now = diskPath(OVERLAY, path, new Map());
    if (!now || keep.has(now)) continue;
    refuseNewEdit(join(OVERLAY, now), before.get(path));
    rmSync(join(OVERLAY, now));
  }
  // Of what was exported, not of the disk, where another edit may have arrived.
  writeFile(CHECKSUM, checksumOf(files, patch));

  const names = (list) => list.map(({ path }) => path);
  return { base, total: wanted.length, patchChanged, added: names(added), changed: names(edited), removed };
}
