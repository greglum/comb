import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { COMB_DIR, ROUTE_FILE, SIDEBAR_FILE } from "../lib/config.mjs";
import { listFiles, writeFile } from "../lib/files.mjs";
import { assertFails, commitDevTree, commitSource, git, lib, makeDevTree, makeOverlay, withRoot } from "./sandbox.mjs";

test("save carries renames that change only letter case, also of a folder, tracked files, and unchanged content", () =>
  withRoot((box) => {
    makeDevTree(box);
    const comb = (name) => join(box.tree, COMB_DIR, name);
    for (const name of ["Same.ts", "Edited.ts", "Detail/part.ts", "Detail/gone.ts", "Tracked.ts", "TrackedDir/item.ts"]) {
      writeFile(comb(name), "old\n");
    }
    commitDevTree(box);
    assert.equal(box.comb("save").status, 0);
    commitSource(box);

    renameSync(comb("Same.ts"), comb("same.ts"));
    renameSync(comb("Edited.ts"), comb("edited.ts"));
    writeFileSync(comb("edited.ts"), "new\n");
    renameSync(comb("Detail"), comb("detail"));
    rmSync(comb("detail/gone.ts"));
    renameSync(comb("Tracked.ts"), comb("tracked.ts"));
    renameSync(comb("TrackedDir"), comb("trackeddir"));
    assertFails(box.comb("save"), "uncommitted changes", `\n  ${COMB_DIR}same.ts\n`);
    commitDevTree(box);
    const run = box.comb("save");
    assert.equal(run.status, 0, run.stderr);

    // listFiles gives the names on the disk. existsSync would accept the old spelling on a Mac.
    const overlay = join(box.source, "overlay");
    const names = ["detail/part.ts", "edited.ts", "keep.ts", "same.ts", "tracked.ts", "trackeddir/item.ts"];
    assert.deepEqual(listFiles(overlay), [ROUTE_FILE, ...names.map((name) => COMB_DIR + name)].sort());
    assert.equal(readFileSync(join(overlay, COMB_DIR, "same.ts"), "utf8"), "old\n");
    assert.equal(readFileSync(join(overlay, COMB_DIR, "edited.ts"), "utf8"), "new\n");
    assert.equal(readFileSync(join(overlay, COMB_DIR, "tracked.ts"), "utf8"), "old\n");
    assert.equal(readFileSync(join(overlay, COMB_DIR, "trackeddir/item.ts"), "utf8"), "old\n");
    assert.match(run.stdout, /added {3}\S*\/same\.ts/);
    assert.match(run.stdout, /removed {1}\S*\/Same\.ts/);
    assert.match(run.stdout, /added {3}\S*\/tracked\.ts/);
    assert.match(run.stdout, /removed {1}\S*\/Tracked\.ts/);
  }));

test("save removes an old file only after the new ones are written", () =>
  withRoot((box) => {
    makeDevTree(box);
    writeFile(join(box.tree, COMB_DIR, "old.ts"), "old\n");
    assert.equal(box.comb("save", "--force").status, 0);
    rmSync(join(box.tree, COMB_DIR, "old.ts"));
    writeFile(join(box.tree, COMB_DIR, "new.ts"), "new\n");
    // A folder where the temporary file goes makes this one write fail.
    const blocker = join(box.source, "overlay", COMB_DIR, "new.ts.tmp");
    mkdirSync(blocker);
    assertFails(box.comb("save", "--force"), "EISDIR");
    assert.ok(existsSync(join(box.source, "overlay", COMB_DIR, "old.ts")));
    rmSync(blocker, { recursive: true });
    assert.equal(box.comb("save", "--force").status, 0);
    assert.ok(!existsSync(join(box.source, "overlay", COMB_DIR, "old.ts")));
  }));

test("save refuses unfinished dev work, uncommitted overlay files it would replace, and artifacts", () =>
  withRoot((box) => {
    makeDevTree(box);
    const keep = join(box.tree, COMB_DIR, "keep.ts");
    const saved = join(box.source, "overlay", COMB_DIR, "keep.ts");
    const extra = join(box.source, "overlay", COMB_DIR, "extra.ts");
    const patch = join(box.source, "patches/seams.patch");
    const passes = (...flags) => {
      const run = box.comb("save", ...flags);
      assert.equal(run.status, 0, run.stderr);
    };
    assertFails(box.comb("save"), "uncommitted changes", `\n  ${COMB_DIR}keep.ts\n`, `\n  ${SIDEBAR_FILE}\n`);
    assert.ok(!existsSync(box.source));
    commitDevTree(box);
    passes();
    // Nothing would be replaced, so it does not matter that the overlay is not committed yet.
    passes();

    writeFileSync(keep, "second\n");
    writeFileSync(join(box.tree, SIDEBAR_FILE), "upstream with more Comb\n");
    commitDevTree(box);
    // Outside a repository nothing says that the older copy is safe to drop.
    assertFails(box.comb("save"), "would lose", `\n  overlay/${COMB_DIR}keep.ts\n`, "\n  patches/seams.patch\n");
    commitSource(box);

    // The dev worktree's Git holds this edit, because it was staged there once, but no commit does.
    writeFileSync(saved, "only here\n");
    writeFileSync(keep, "only here\n");
    git(box.tree, "add", "-f", keep);
    writeFileSync(keep, "second\n");
    git(box.tree, "add", "-f", keep);
    writeFile(extra, "only here too\n");
    const refused = [`\n  overlay/${COMB_DIR}keep.ts\n`, `\n  overlay/${COMB_DIR}extra.ts\n`];
    assertFails(box.comb("save"), ...refused);
    git(box.source, "add", "-f", ".");
    assertFails(box.comb("save"), ...refused);
    // Staged, with the file itself put back.
    writeFileSync(saved, "keep\n");
    assertFails(box.comb("save"), ...refused);
    assert.ok(existsSync(extra));
    writeFileSync(join(box.source, ".git/index"), "broken");
    assertFails(box.comb("save"), ...refused);

    passes("--force");
    assert.equal(readFileSync(saved, "utf8"), "second\n");
    assert.ok(!existsSync(extra));
    rmSync(join(box.source, ".git/index"));
    commitSource(box);
    writeFileSync(patch, "by hand\n");
    assertFails(box.comb("save"), "\n  patches/seams.patch\n");
    assert.equal(readFileSync(patch, "utf8"), "by hand\n");
    passes("--force");

    writeFile(join(box.tree, COMB_DIR, "detail/proof.png"), "png");
    writeFile(join(box.tree, COMB_DIR, "axe.txt"), "axe");
    assertFails(box.comb("save", "--force"), "not .ts, .tsx or .css", "detail/proof.png", "axe.txt");
    assert.ok(!listFiles(box.source).some((path) => path.endsWith("proof.png")));
  }));

test("save refuses every other state that Git would call uncommitted", () =>
  withRoot((box) => {
    makeDevTree(box);
    commitDevTree(box);
    assert.equal(box.comb("save").status, 0);
    commitSource(box);
    const seam = join(box.tree, SIDEBAR_FILE);
    const other = join(dirname(seam), "sidebarChrome.tsx");
    renameSync(seam, other);
    // Where the disk minds case, the new spelling is another file.
    if (existsSync(seam)) assertFails(box.comb("save"), "uncommitted changes", `\n  ${SIDEBAR_FILE}\n`);
    else assertFails(box.comb("save"), "does not carry them", "sidebarChrome.tsx");
    renameSync(other, seam);

    const keep = `overlay/${COMB_DIR}keep.ts`;
    const patch = "patches/seams.patch";
    const at = (path) => join(box.source, path);
    const reset = () => git(box.source, "reset", "-q", "--hard");
    const refuses = (...paths) => {
      const before = git(box.source, "status", "--porcelain");
      assertFails(box.comb("save"), "saving would lose", ...paths.map((path) => `\n  ${path}\n`));
      assert.equal(git(box.source, "status", "--porcelain"), before);
      reset();
    };
    rmSync(at(keep));
    rmSync(at(patch));
    refuses(keep, patch);
    for (const path of [keep, patch]) {
      rmSync(at(path));
      symlinkSync(join(box.root, "nowhere"), at(path));
    }
    refuses(keep, patch);

    writeFileSync(join(box.tree, COMB_DIR, "keep.ts"), "second\n");
    commitDevTree(box);
    chmodSync(at(keep), 0o755);
    refuses(keep);
    const folder = at(`overlay/${COMB_DIR.slice(0, -1)}`);
    renameSync(folder, join(box.root, "elsewhere"));
    symlinkSync(join(box.root, "elsewhere"), folder);
    writeFileSync(join(box.root, "elsewhere/draft.ts"), "draft\n");
    for (const flags of [[], ["--force"]]) assertFails(box.comb("save", ...flags), `${folder} is not a real folder`);
    assert.equal(readFileSync(join(box.root, "elsewhere/keep.ts"), "utf8"), "keep\n");
    assert.ok(existsSync(join(box.root, "elsewhere/draft.ts")));
    rmSync(folder);
    reset();

    // Also not with --force, which would write to wherever the link leads.
    for (const name of ["overlay", "patches"]) {
      renameSync(at(name), join(box.root, name));
      symlinkSync(join(box.root, name), at(name));
      assertFails(box.comb("save", "--force"), `${at(name)} is not a real folder`);
      rmSync(at(name));
      renameSync(join(box.root, name), at(name));
    }
    // A folder where a new file goes, found before anything is written.
    writeFile(join(box.tree, COMB_DIR, "new.ts"), "new\n");
    commitDevTree(box);
    mkdirSync(at(`overlay/${COMB_DIR}new.ts`));
    assertFails(box.comb("save"), "saving would lose", `\n  overlay/${COMB_DIR}new.ts\n`);
    rmSync(at(`overlay/${COMB_DIR}new.ts`), { recursive: true });

    // A new spelling must not bring back a file whose deletion is not committed.
    renameSync(join(box.tree, COMB_DIR, "keep.ts"), join(box.tree, COMB_DIR, "Keep.ts"));
    commitDevTree(box);
    rmSync(at(keep));
    refuses(keep);
    renameSync(join(box.tree, COMB_DIR, "Keep.ts"), join(box.tree, COMB_DIR, "keep.ts"));
    commitDevTree(box);

    // A conflict can leave the file as it is in the last commit.
    const id = git(box.source, "rev-parse", `HEAD:${keep}`).trim();
    const info = `0 ${"0".repeat(40)}\t${keep}\n100644 ${id} 1\t${keep}\n100644 ${id} 2\t${keep}\n`;
    const run = spawnSync("git", ["-C", box.source, "update-index", "--index-info"], { input: info, encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    assert.match(git(box.source, "status", "--porcelain"), /^UD /);
    refuses(keep);
    const draft = join(box.root, "draft.ts");
    writeFileSync(draft, "unrelated\n");
    symlinkSync(draft, `${at(keep)}.tmp`);
    assert.equal(box.comb("save").status, 0);
    assert.equal(readFileSync(draft, "utf8"), "unrelated\n");
    assert.equal(readFileSync(at(keep), "utf8"), "second\n");
  }));

test("save exports only the commit and removes only what it checked when files change under it", () =>
  withRoot((box) => {
    makeDevTree(box);
    writeFile(join(box.tree, COMB_DIR, "old.ts"), "old\n");
    commitDevTree(box);
    assert.equal(box.comb("save").status, 0);
    commitSource(box);
    const overlay = (name) => join(box.source, "overlay", COMB_DIR, name);
    const keep = join(box.tree, COMB_DIR, "keep.ts");
    // Runs `act` once, right after `method` first touches a path that ends in `name`.
    const saveWhile = (method, name, act) =>
      box.script(`import fs from "node:fs";
        import { syncBuiltinESMExports } from "node:module";
        const real = fs.${method};
        const write = fs.writeFileSync;
        let done = false;
        fs.${method} = (...args) => {
          const result = real(...args);
          if (!done && args.some((arg) => String(arg).endsWith(${JSON.stringify(name)}))) {
            done = true;
            (${act})(write);
          }
          return result;
        };
        syncBuiltinESMExports();
        const { save } = await import(${lib("overlay")});
        try { save(); } catch (error) { console.error(error.message); process.exitCode = 1; }
        if (!done) throw new Error("The change never happened");`);

    // A draft that is dropped again right after it was read leaves Git clean.
    writeFileSync(keep, "draft\n");
    const draft = saveWhile("readFileSync", `custom-frontend/${COMB_DIR}keep.ts`, `(write) => write(${JSON.stringify(keep)}, "keep\\n")`);
    assertFails(draft, "uncommitted changes", `\n  ${COMB_DIR}keep.ts\n`);
    assert.equal(git(box.tree, "status", "--porcelain"), "");
    assert.equal(readFileSync(overlay("keep.ts"), "utf8"), "keep\n");

    writeFileSync(keep, "second\n");
    rmSync(join(box.tree, COMB_DIR, "old.ts"));
    commitDevTree(box);
    const late = saveWhile("renameSync", "keep.ts", `(write) => write(${JSON.stringify(overlay("later.ts"))}, "late")`);
    assert.equal(late.status, 0, late.stderr);
    assert.equal(readFileSync(overlay("keep.ts"), "utf8"), "second\n");
    assert.ok(!existsSync(overlay("old.ts")));
    assert.ok(existsSync(overlay("later.ts")));
    const checksum = box.script(`const { overlayChecksum } = await import(${lib("overlay")}); process.stdout.write(overlayChecksum());`);
    assert.notEqual(checksum.stdout, readFileSync(join(box.source, "patches/overlay.sha256"), "utf8"), "a file save did not write");

    rmSync(overlay("later.ts"));
    writeFile(overlay("old.ts"), "old\n");
    commitSource(box);
    writeFileSync(keep, "third\n");
    commitDevTree(box);
    const edit = saveWhile("renameSync", "keep.ts", `(write) => write(${JSON.stringify(overlay("old.ts"))}, "late edit")`);
    assertFails(edit, `${overlay("old.ts")} changed while it ran`);
    assert.equal(readFileSync(overlay("old.ts"), "utf8"), "late edit");

    // The same for a new file, one whose spelling changes, and the patch. The route is written first.
    const patch = join(box.source, "patches/seams.patch");
    const setUp = (text) => {
      git(box.source, "reset", "-q", "--hard");
      git(box.source, "clean", "-fdq");
      assert.equal(box.comb("save", "--force").status, 0);
      commitSource(box);
      writeFileSync(join(box.tree, ROUTE_FILE), `route ${text}\n`);
    };
    const keepsLateEdit = (file, method = "renameSync", name = ROUTE_FILE) => {
      commitDevTree(box);
      const run = saveWhile(method, name, `(write) => write(${JSON.stringify(file)}, "late edit")`);
      assertFails(run, `${file} changed while it ran`);
      assert.equal(readFileSync(file, "utf8"), "late edit");
    };
    setUp("one");
    writeFileSync(join(box.tree, COMB_DIR, "zadded.ts"), "added\n");
    keepsLateEdit(overlay("zadded.ts"));
    assert.ok(!existsSync(`${overlay("zadded.ts")}.tmp`));
    // Also while the new content is being written beside it.
    setUp("one and a half");
    writeFileSync(join(box.tree, COMB_DIR, "zadded.ts"), "added again\n");
    keepsLateEdit(overlay("zadded.ts"), "writeFileSync", "zadded.ts.tmp");
    setUp("two");
    renameSync(join(box.tree, COMB_DIR, "zadded.ts"), join(box.tree, COMB_DIR, "Zadded.ts"));
    keepsLateEdit(overlay("Zadded.ts"));
    // A late deletion where the disk ignores case, and a late copy under the new name where it does not.
    writeFileSync(join(box.tree, COMB_DIR, "late.ts"), "late\n");
    commitDevTree(box);
    setUp("two again");
    renameSync(join(box.tree, COMB_DIR, "late.ts"), join(box.tree, COMB_DIR, "Late.ts"));
    commitDevTree(box);
    const [from, to] = [overlay("late.ts"), overlay("Late.ts")].map((file) => JSON.stringify(file));
    const sameFile = existsSync(overlay("Late.ts"));
    const act = sameFile ? `() => fs.rmSync(${to})` : `() => fs.copyFileSync(${from}, ${to})`;
    assertFails(saveWhile("renameSync", ROUTE_FILE, act), `${overlay("Late.ts")} changed while it ran`);
    assert.equal(existsSync(overlay("Late.ts")), !sameFile);
    setUp("three");
    writeFileSync(join(box.tree, SIDEBAR_FILE), "upstream with more Comb\n");
    keepsLateEdit(patch);
  }));

test("save refuses links, also broken ones, and the user's own home folder, before it writes anything", () =>
  withRoot((box) => {
    makeDevTree(box);
    const path = `${COMB_DIR}extra.ts`;
    const file = join(box.tree, path);
    const refused = (...parts) => {
      assertFails(box.comb("save", "--force"), ...parts);
      assert.ok(!existsSync(box.source));
    };

    symlinkSync(join(box.root, "nowhere"), file);
    refused(`Not a regular file: ${path}`);
    rmSync(file);

    const seam = join(box.tree, SIDEBAR_FILE);
    rmSync(seam);
    symlinkSync(join(box.root, "nowhere"), seam);
    refused(`Not a regular file: ${SIDEBAR_FILE}`);
    rmSync(seam);
    writeFile(seam, "upstream with Comb\n");

    // Git lists the tracked file, and not the ignored link that took the place of its folder.
    const detail = join(box.tree, COMB_DIR, "detail");
    writeFile(join(detail, "a.ts"), "tracked\n");
    git(box.tree, "add", "-f", join(COMB_DIR, "detail/a.ts"));
    renameSync(detail, join(box.root, "outside"));
    symlinkSync(join(box.root, "outside"), detail);
    writeFile(join(box.tree, ".git/info/exclude"), "detail\n");
    refused(`Not a real folder: ${COMB_DIR}detail`);
    // Also where the link leads to an empty folder, so that the file looks deleted.
    rmSync(join(box.root, "outside/a.ts"));
    refused(`Not a real folder: ${COMB_DIR}detail`);
    git(box.tree, "rm", "-q", "--cached", join(COMB_DIR, "detail/a.ts"));
    rmSync(detail);

    const combRoot = join(box.tree, COMB_DIR.slice(0, -1));
    const upperRoot = join(dirname(combRoot), "Comb");
    git(box.tree, "add", "-f", join(COMB_DIR, "keep.ts"));
    renameSync(combRoot, upperRoot);
    if (existsSync(combRoot)) {
      refused("Not an overlay file: apps/web/src/Comb/keep.ts");
    } else {
      refused("does not carry them", "apps/web/src/Comb/keep.ts");
    }
    renameSync(upperRoot, combRoot);

    writeFile(file, `export const at = "file://${box.root}/notes";\n`);
    refused("Nothing was saved.", "your home folder", `\n  ${path}\n`);
    rmSync(file);

    writeFile(join(box.tree, SIDEBAR_FILE), `upstream with Comb from ${box.root}\n`);
    refused("your home folder", "\n  patches/seams.patch\n");
    writeFile(join(box.tree, SIDEBAR_FILE), "upstream with Comb\n");

    // A made-up home, a longer name that starts the same, and a tracked file that is really gone.
    writeFile(file, `"/Users/demo/x" "/Users/dev" "${box.root}2/x"\n`);
    writeFile(join(box.tree, COMB_DIR, "deleted.ts"), "x\n");
    git(box.tree, "add", "-f", join(COMB_DIR, "deleted.ts"));
    rmSync(join(box.tree, COMB_DIR, "deleted.ts"));
    const run = box.comb("save", "--force");
    assert.equal(run.status, 0, run.stderr);
    assert.ok(!listFiles(join(box.source, "overlay")).includes(`${COMB_DIR}deleted.ts`));
  }));

test("Finder and temporary files change neither the overlay nor its hash, and other strays and a half-written save are refused", () =>
  withRoot((box) => {
    const load = () =>
      box.script(`const { loadOverlay } = await import(${lib("overlay")});
        const { files, hash } = loadOverlay();
        console.log(JSON.stringify([hash, files.map(({ path }) => path)]));`);
    makeOverlay(box);
    const clean = load();
    assert.equal(clean.status, 0, clean.stderr);
    for (const name of [".DS_Store", "apps/.DS_Store", `${COMB_DIR}.DS_Store`, `${COMB_DIR}a.ts.tmp`]) {
      writeFile(join(box.source, "overlay", name), "junk");
    }
    assert.equal(load().stdout, clean.stdout);
    // A save that was killed has written some files and not yet the checksum.
    writeFile(join(box.source, "overlay", ROUTE_FILE), "next route\n");
    assertFails(load(), "do not fit patches/overlay.sha256");
    // Git replaces the checksum during an update, and between the two there is none.
    writeFile(join(box.source, "overlay", ROUTE_FILE), "route\n");
    rmSync(join(box.source, "patches/overlay.sha256"));
    assertFails(load(), "do not fit patches/overlay.sha256");
    writeFile(join(box.source, "overlay/apps/web/src/other.ts"), "x");
    assertFails(load(), "Not an overlay file: apps/web/src/other.ts");

    makeDevTree(box);
    writeFile(join(box.tree, COMB_DIR, ".DS_Store"), "junk");
    writeFile(join(box.tree, COMB_DIR, "a.ts.tmp"), "junk");
    rmSync(box.source, { recursive: true });
    assert.equal(box.comb("save", "--force").status, 0);
    assert.deepEqual(listFiles(join(box.source, "overlay")), [ROUTE_FILE, `${COMB_DIR}keep.ts`].sort());
  }));
