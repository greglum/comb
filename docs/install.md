# Install and lifecycle

Install, update, roll back, and remove Comb on macOS. `bin/comb` does not work on Linux or Windows. There, [build your own frontend](../PROMPT.md#3-build-your-own-custom-frontend) instead.

[Prerequisites](#prerequisites) · [First run](#first-run) · [Make it your own](#make-it-your-own) · [Updates](#update-after-a-new-nightly) · [Roll back](#roll-back) · [Remove](#remove-comb) · [Troubleshooting](#troubleshooting)

## Prerequisites

| You need | Details |
| --- | --- |
| T3 Code [**Nightly**](https://t3.codes/download?channel=nightly) | An up-to-date copy at `/Applications/T3 Code (Nightly).app`. If it is somewhere else, set `T3_COMB_APP` to its path. Stable builds do not work. |
| Git and `pnpm` 10 or newer | In a folder that [Comb searches](#where-comb-looks-for-tools). |
| Node 24 or newer | See [Node and pnpm versions](#node-and-pnpm-versions). |
| About 10 GB of free disk space | About 5.7 GB for the build worktree, plus the T3 Code clone and the package cache. |
| A T3 Code clone at `~/repos/t3code` | Made in step 1 of the [first run](#first-run). The path is set in `lib/config.mjs`. |

`sync` makes its own build worktree, `~/repos/.worktrees/t3code/comb-build`, and installs `vp` there.

### Node and pnpm versions

T3 Code asks for its own Node and pnpm versions. pnpm 10 and newer fetch the right pnpm by themselves. Node 24 works, but the install can print an `Unsupported engine` warning.

### Where Comb looks for tools

Comb does not use your shell's `PATH`:

- **Builds you start** search the folder of the Node that runs Comb, then the fnm default alias (`~/.local/share/fnm/aliases/default/bin`), `~/.local/bin`, pnpm's own folder (`~/Library/pnpm`), `/opt/homebrew/bin`, `/usr/local/bin`, and the macOS system folders. They use your shell's proxy settings (`HTTPS_PROXY` and the like). Git alone can also use your SSH agent, in case your T3 Code clone fetches over SSH.
- **Background builds** pick a lasting Node from the fnm default alias, `/opt/homebrew/bin`, or `/usr/local/bin`, then search the same way. They do not see your shell's proxy settings.

Tools that only your shell finds, such as those from nvm, Volta, or mise, are not found unless they are also in one of these folders.

### Optional: heavy-job

If `~/.local/bin/heavy-job` exists (a job queue some setups use), Comb runs the install, check, test, and build steps through it. Without it, they run directly. You do not need to install it.

## First run

> [!IMPORTANT]
> Know what you are about to allow. A custom frontend runs with your desktop permissions. It can read conversations, use connected environments, and run commands. Continue only if you trust this code.

1. Clone T3 Code to the path Comb expects:

   ```sh
   git clone --filter=blob:none https://github.com/pingdotgg/t3code.git ~/repos/t3code
   ```

   `--filter=blob:none` downloads old file versions only when they are needed, which makes the clone about a third of the size. Skip this step if you already have a clone there. Its `origin` must serve the Nightly tags, as `pingdotgg/t3code` does. A fork often does not have them.

2. Clone this repo into a folder you will keep, then build and publish Comb for your installed app version:

   ```sh
   git clone https://github.com/greglum/comb.git && cd comb
   bin/comb sync
   ```

   The first build takes a few minutes, mostly to install packages. Later ones take about a minute.

3. Check that `Match` says `yes` and `Sidebar edits` says `in place` (including fallback edits):

   ```sh
   bin/comb status
   ```

4. Save any unsent work, because switching frontends reloads the window.
5. In T3 Code, choose `View > Use Custom Frontend…`, paste `~/.local/share/t3-comb/current`, and choose `Trust and Use`. If you use `Browse…` instead, press `Cmd+Shift+G` and paste the path, because Finder hides `.local`.
6. Press `Shift+Cmd+U` to open Comb.

The optional GitHub cards need a few more steps. See the [GitHub guide](./github-integrations.md#before-you-start). To go back at any time, choose `View > Restore Bundled Frontend`.

See also T3 Code's own guide: [docs/user/custom-frontends.md](https://github.com/pingdotgg/t3code/blob/main/docs/user/custom-frontends.md).

## Make it your own

Comb is yours to change. You, or your agent, edit its source in a T3 Code worktree, then build it again. Do this after the [first run](#first-run), from your `comb` folder.

1. Make the worktree once. It starts at the Nightly you have installed, with Comb added. The commands stop if the folder already exists:

   ```sh
   (
     set -e
     DEV=~/repos/.worktrees/t3code/custom-frontend
     TAG="v$(plutil -extract CFBundleShortVersionString raw "/Applications/T3 Code (Nightly).app/Contents/Info.plist")"
     test ! -e "$DEV"
     git -C ~/repos/t3code fetch origin tag "$TAG" --no-tags
     git -C ~/repos/t3code worktree add -b my-comb "$DEV" "$TAG"
     cp -R overlay/. "$DEV"/
     git -C "$DEV" apply "$PWD/patches/seams.patch"
     git -C "$DEV" add apps/web/src
     git -C "$DEV" commit -m "Add Comb"
   )
   ```

2. Edit the files in `apps/web/src/comb/` there. To see changes live, follow [T3 Code's guide](https://github.com/pingdotgg/t3code/blob/main/docs/user/custom-frontends.md).
3. Commit your edits in that worktree. Then save them into your `comb` folder, commit, and build:

   ```sh
   bin/comb save
   git add overlay patches && git commit -m "Change Comb"
   bin/comb sync
   ```

Do not edit `overlay/` by hand, because `save` replaces it. To keep the worktree somewhere else, set [`T3_COMB_DEV_TREE`](./cli-reference.md#environment-variables) when you run `save`.

A new Nightly needs only `bin/comb sync`, as below. To move your changes onto a new **Comb** version, do not use `git pull`, because both sides changed the generated files. Commit your work in both folders, then run this from your `comb` folder. It starts a new branch in each folder, adds the new Comb, and copies your commits on top. Your old branches stay.

```sh
(
  set -e
  DEV=~/repos/.worktrees/t3code/custom-frontend
  TAG="v$(plutil -extract CFBundleShortVersionString raw "/Applications/T3 Code (Nightly).app/Contents/Info.plist")"
  NEW="my-comb-$(date +%Y%m%d-%H%M)"
  test -z "$(git status --porcelain)$(git -C "$DEV" status --porcelain)"
  OLD="$(git -C "$DEV" rev-parse HEAD)"
  BASE="$(git -C "$DEV" log -1 --format=%H --grep='^Add Comb$')"
  test -n "$BASE"
  git fetch origin
  git switch --no-track -c "$NEW" origin/main
  git -C "$DEV" fetch origin tag "$TAG" --no-tags
  git -C "$DEV" switch --no-track -c "$NEW" "$TAG"
  cp -R overlay/. "$DEV"/
  git -C "$DEV" apply "$PWD/patches/seams.patch"
  git -C "$DEV" add apps/web/src
  git -C "$DEV" commit -m "Add Comb"
  git -C "$DEV" cherry-pick "$BASE..$OLD"
)
```

If `cherry-pick` stops on a conflict, fix it in the worktree and run `git cherry-pick --continue` there. Then do step 3 again.

## Update after a new Nightly

Each build fits one app version. After T3 Code updates, run this from your `comb` folder:

```sh
bin/comb status
```

Then run the command that `Match` names. It is usually `bin/comb sync`. If a release failed its browser tests, it is `bin/comb sync --browser-tests`, because a plain `sync` publishes that build anyway.

Nightly watches the selected folder and reloads when a new build appears there.
`Match` checks the published files against the installed Nightly. `Comb source` checks whether the published build has this checkout's current source. `Saved frontend` reads the saved preference. Neither tells you which folder the open window is using.

If the old UI persists, save drafts and open `View > Use Custom Frontend…`. Check the prefilled folder. If it points elsewhere, select `~/.local/share/t3-comb/current` and choose `Trust and Use` if you trust the build. Reloading alone keeps the old folder. Press `Shift+Cmd+U` and check Overview for single-line account rows.

### Rebuild automatically

To rebuild after each app update, run this once:

```sh
bin/comb install-agent
```

It adds a `launchd` job that:

- runs when the app changes, and every 30 minutes
- builds newer Nightlies ahead of time while your Mac is on AC power
- keeps the last good build live if a new one fails, and shows a macOS notification

If you move or replace the checkout, run `bin/comb install-agent` again from the new folder. Otherwise the previous checkout can overwrite your build on the next check. Run `bin/comb status` to check for a warning.

Stop it with `bin/comb uninstall-agent`.

## Roll back

To publish the build before this one:

```sh
bin/comb rollback
```

The background job will not publish the build you rolled back from again. A manual `bin/comb sync` does, unless the app or the Comb source changed since. Run `bin/comb status` first to see what a sync publishes.

The hold covers only that exact build: one Nightly version with one state of the Comb source. After a newer Nightly, or a change to the source, the background job builds and publishes again, even if the problem you rolled back from is still there. To stay on the older build, run `bin/comb uninstall-agent` too.

The build before this one can be for an older Nightly. Then `Match` says `NO` until you sync or a newer build is published. If no earlier build is kept, use `View > Restore Bundled Frontend`.

## Remove Comb

1. In T3 Code, choose `View > Restore Bundled Frontend`.
2. From your `comb` folder, stop the background jobs you turned on:

   ```sh
   bin/comb uninstall-agent
   bin/comb uninstall-inbox-agent
   bin/comb uninstall-profile-agent
   ```

3. If you want the disk space back, check these folders for anything you need, then remove them yourself:
   - `~/.local/share/t3-comb` (builds and state)
   - `~/.local/state/t3-comb` (logs)
   - `~/repos/.worktrees/t3code/comb-build` (the build worktree). Then run `git -C ~/repos/t3code worktree prune` so Git forgets it.
   - the worktree from [Make it your own](#make-it-your-own) and its branches, if you made one
   - `~/repos/t3code`, if you cloned it only for Comb
   - your `comb` checkout. Remove it last, because step 2 runs from it.

   Then `pnpm store prune` frees the downloaded packages that no other project uses. Comb's view settings stay in T3 Code's [browser storage](./privacy-and-security.md#browser-storage), where nothing else reads them.

## Troubleshooting

Start with `bin/comb status`. It shows versions, `Match`, `Comb source`, the background jobs, and the last failure with its log path.

| What you see | What to do |
| --- | --- |
| `Match` says `NO, Comb is on another version than the app` | Run the command that `Match` names. If it names none, you rolled back: see [Roll back](#roll-back). |
| Comb says `T3 version changed` | The versions differ. Run `bin/comb status` to check the updater. The notice alone cannot tell whether an update is in progress. |
| `Comb source` says `CHANGED` | The published build is not from this checkout's current source, for example after `git pull`. Run the command that row names. |
| `Comb source` says `HELD, you rolled back` | See [Roll back](#roll-back). |
| `Comb source` names failed browser tests | Fix the source, or run `bin/comb sync --browser-tests` again. `HELD` means the build is not live: the background run skips it, and a plain `bin/comb sync` publishes it anyway. `current` means it is already live, and a plain `bin/comb sync` leaves it there. |
| A job says its last run `exited with code ...` | For `Background run`, check `Last failure` and `Problems` in the same output, then `agent.log` in the [log folder](#troubleshooting). For a GitHub job, check `github-inbox.log` or `github-profile.log` there. |
| `Match` says `NO, published files are missing or damaged` | Run the command that `Match` names. It is `bin/comb sync --browser-tests` if that build failed the browser tests of a release. |
| `Comb needs T3 Code Nightly` | Install Nightly in `/Applications`, or set `T3_COMB_APP`. The app may also be updating, so try again in a moment. |
| `This is Node ...`, or `env: node: No such file or directory` | Install Node 24 or newer, then open a new terminal. |
| Comb needs `pnpm` and did not find it, or it is too old | Install or update it with `brew install pnpm` or `npm install -g pnpm`. See [where Comb looks](#where-comb-looks-for-tools). |
| `The background run needs Node 24 or newer at a lasting path` | Install Node with Homebrew, or set an fnm default, then run the command again. |
| `There is no T3 Code clone` | Do step 1 of the [first run](#first-run). |
| Comb cannot fetch the Nightly tag | The message lists the likely reasons: your `origin` is a fork without the tags, the tag is not published yet, or you are offline. |
| `Another Comb run is busy` | Wait for it to finish, then try again. |
| `Comb cannot add its sidebar entry`, or `This Comb may not fit T3 Code` | Your Nightly and this Comb may be incompatible. Nothing was published, and the build you had stays in use. Update T3 Code if it is not the newest Nightly, run `git pull`, then `bin/comb sync`. If you changed Comb yourself, do not use `git pull`; follow [the steps for a new Comb version](#make-it-your-own) instead. Until there is a fix, use `View > Restore Bundled Frontend` if the old build does not work. |
| The page is blank or stuck | Choose `View > Restore Bundled Frontend`. The desktop app owns this menu, so it still works. |
| The GitHub cards do not show | See [If a card does not show](./github-integrations.md#if-a-card-does-not-show). |

Logs are in `~/.local/state/t3-comb/logs`.

Next: [Usage guide](./usage.md) · [CLI reference](./cli-reference.md) · [Back to README](../README.md)
