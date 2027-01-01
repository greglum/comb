import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { COMB_DIR, LOCATION_FILE, ROUTE_FILE, SIDEBAR_FILE } from "../lib/config.mjs";
import { listFiles, writeFile } from "../lib/files.mjs";
import { checksumOf } from "../lib/overlay.mjs";

const COMB = fileURLToPath(new URL("../bin/comb", import.meta.url));
export const lib = (name) => JSON.stringify(new URL(`../lib/${name}.mjs`, import.meta.url).href);
export const V1 = "0.1.19-nightly.20261230.1";
export const V2 = "0.1.19-nightly.20261231.2";
export const V3 = "0.1.19-nightly.20261231.3";
/** The installed version is read with plutil. */
export const MAC_ONLY = { skip: process.platform !== "darwin" && "needs /usr/bin/plutil" };

/** Every path lib/ uses is below a temporary home, so no test can reach the real clone, app or builds. */
export function withRoot(run) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "t3-comb-pipeline-")));
  try {
    const box = {
      root,
      home: root,
      source: join(root, "source"),
      data: join(root, "data"),
      app: join(root, "T3 Code (Nightly).app"),
      tree: join(root, "dev tree"),
      clone: join(root, "repos/t3code"),
      buildTree: join(root, "repos/.worktrees/t3code/comb-build"),
    };
    const start = (args) =>
      spawnSync(process.execPath, args, {
        env: {
          ...process.env,
          HOME: box.home,
          T3_COMB_HOME: box.data,
          T3_COMB_SOURCE: box.source,
          T3_COMB_APP: box.app,
          T3_COMB_DEV_TREE: box.tree,
          // lockf is only on macOS, and nothing else uses these folders.
          T3_COMB_LOCKED: "1",
        },
        encoding: "utf8",
      });
    box.comb = (...args) => start([COMB, ...args]);
    box.script = (code) => start(["--input-type=module", "-e", code]);
    return run(box);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export function git(folder, ...args) {
  const identity = ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "core.hooksPath=/dev/null"];
  const run = spawnSync("git", ["-C", folder, ...identity, ...args], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  return run.stdout;
}

export function makeRepo(folder, files) {
  for (const [path, content] of Object.entries(files)) writeFile(join(folder, path), content);
  git(folder, "init", "-q");
  // Forced, because a global ignore file on the test machine can name some of these.
  git(folder, "add", "-f", ".");
  git(folder, "commit", "-q", "--no-gpg-sign", "-m", "base");
  git(folder, "tag", "--no-sign", `v${V1}`);
}

/** A dev worktree with one Comb file, saved once. */
export function makeDevTree(box) {
  makeRepo(box.tree, { [SIDEBAR_FILE]: "upstream\n", [LOCATION_FILE]: "upstream\n" });
  writeFile(join(box.tree, SIDEBAR_FILE), "upstream with Comb\n");
  writeFile(join(box.tree, ROUTE_FILE), "route\n");
  writeFile(join(box.tree, COMB_DIR, "keep.ts"), "keep\n");
}

/** Staged from nothing, because where the disk ignores case Git does not see a rename that changes only that. */
export function commitDevTree(box) {
  git(box.tree, "rm", "-rq", "--cached", "apps");
  git(box.tree, "add", "-f", "apps");
  git(box.tree, "commit", "-q", "--no-gpg-sign", "--allow-empty", "-m", "comb");
}

/** Commits what was saved, as `save` asks before it replaces any of it. */
export function commitSource(box) {
  if (!existsSync(join(box.source, ".git"))) git(box.source, "init", "-q");
  git(box.source, "add", "-Af", ".");
  git(box.source, "commit", "-q", "--no-gpg-sign", "--allow-empty", "-m", "overlay");
}

export function makeOverlay(box) {
  writeFile(join(box.source, "patches/seams.patch"), "patch\n");
  editOverlay(box, { [ROUTE_FILE]: "route\n" });
}

/** Changes the overlay as a save does, with the checksum last. */
export function editOverlay(box, files) {
  const overlay = join(box.source, "overlay");
  for (const [path, content] of Object.entries(files)) writeFile(join(overlay, path), content);
  const all = listFiles(overlay).map((path) => ({ path, content: readFileSync(join(overlay, path)) }));
  const patch = readFileSync(join(box.source, "patches/seams.patch"));
  writeFile(join(box.source, "patches/overlay.sha256"), checksumOf(all, patch));
}

export function installApp(box, version) {
  writeFile(
    join(box.app, "Contents/Info.plist"),
    `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>${version}</string></dict></plist>`,
  );
}

export function assertFails(run, ...parts) {
  assert.equal(run.status, 1, run.stdout + run.stderr);
  for (const part of parts) assert.ok(run.stderr.includes(part), `${part}\n---\n${run.stderr}`);
}
