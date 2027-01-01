# CLI and configuration reference

`bin/comb` works on macOS only and needs Node 24 or newer. You can run it from any folder.

[Commands](#commands) · [Environment variables](#environment-variables) · [State recovery](#state-recovery) · [What is not included](#what-is-not-included)

## Commands

### Build and publish

| Command | What it does |
| --- | --- |
| `bin/comb sync` | Build for the installed app version and publish. It publishes nothing if Comb's edits to T3 Code's sidebar do not fit that version. It also refuses to build if `overlay/` or `patches/` do not match the last `bin/comb save`. See the [flags](#sync-flags) |
| `bin/comb prebuild` | Build for the newest Nightly before the app updates to it, without publishing |
| `bin/comb status` | Show versions, builds, whether the published build has the current Comb source, the background jobs (the optional GitHub ones too), and the last failure |
| `bin/comb rollback` | Publish the build before this one. The background job [skips only the exact build](./install.md#roll-back) you left |
| `bin/comb install-agent` | Rebuild in the background after each app update |
| `bin/comb uninstall-agent` | Stop the background rebuild |

### GitHub cards

Optional. See the [GitHub guide](./github-integrations.md).

| Command | What it does |
| --- | --- |
| `bin/comb github-inbox` | Check GitHub notifications once. `--force` checks now instead of waiting. If that check works, it ends a wait left by earlier failures. A wait that GitHub asked for still holds for the checks after it. So does a wait saved by an older Comb version, which did not record who asked for it |
| `bin/comb install-inbox-agent` | Check GitHub notifications every minute in the background |
| `bin/comb uninstall-inbox-agent` | Stop the background notification check |
| `bin/comb github-profile` | Check GitHub pull request and contribution stats once. `--force` skips the 15-minute wait, but not a wait after a failure or rate limit |
| `bin/comb install-profile-agent` | Check GitHub pull request and contribution stats every 15 minutes in the background |
| `bin/comb uninstall-profile-agent` | Stop the background stats check |

### Development

| Command | What it does |
| --- | --- |
| `bin/comb save` | Copy the Comb source from the dev worktree into this repo, or into `T3_COMB_SOURCE` when it is set. It refuses uncommitted dev changes, and refuses to replace files in `overlay/` or the seam patch that are not committed; `--force` skips those checks, so it can discard edits and extra files in `overlay/`. Commit one save before the next one that changes the same file. It takes only `.ts`, `.tsx`, and `.css` files. See [what it needs](./install.md#make-it-your-own) |
| `bin/comb watch-run` | Internal: what the background rebuild job runs. Do not run it by hand |
| `npm test` | Run this repo's tests |

### Sync flags

| Flag | What it does |
| --- | --- |
| `--version X` | Build and publish for that Nightly version instead |
| `--stage-only` | Build without publishing |
| `--force` | Rebuild even if a build exists |
| `--browser-tests` | For releases: also run the sidebar, bulk settle, and composer browser tests, and publish nothing if one fails. A build made without them is built again. After a failure, the background job does not publish that build either, until the tests pass or you publish it yourself with a plain `bin/comb sync`. Needs the Chromium that T3 Code's own browser tests use. Background rebuilds never run these tests |

`bin/comb --help` (or `-h`) lists the commands. Commands not shown with a flag here take none.

## Environment variables

You do not need to set any of these for a normal install.

| Variable | Default | What it sets |
| --- | --- | --- |
| `T3_COMB_APP` | `/Applications/T3 Code (Nightly).app` | The app bundle to build for |
| `T3_COMB_HOME` | `~/.local/share/t3-comb` | The folder for builds, state, and publishing |
| `T3_COMB_SOURCE` | This checkout | The folder that holds `overlay/` and `patches/` |
| `T3_COMB_DEV_TREE` | `~/repos/.worktrees/t3code/custom-frontend` | The worktree that `bin/comb save` copies from |
| `T3_COMB_AGENT_LABEL` | `local.t3-comb` | The launchd label of the background rebuild |
| `VITE_T3_COMB_REPO` | Set by the build | The repo path the frontend looks for. Do not set it by hand |

### Shared rules

- Relative paths in these variables start from the folder where you run the command.
- If any `T3_COMB_*` variable above is set but blank, every command stops with an error.
- The six install and uninstall commands refuse to run while `T3_COMB_HOME` is set.
- Never set `VITE_HTTP_URL` or `VITE_WS_URL`. The desktop app supplies the backend address.

### T3_COMB_HOME

When set, builds, state, and publishing stay in that folder (`save` still writes inside this repo checkout unless `T3_COMB_SOURCE` is set). The GitHub inbox and profile files go there too, where the cards do not look for them. Tests use it.

It does not isolate builds: every run shares one build worktree and one lock, so two runs cannot build at the same time.

### T3_COMB_SOURCE

Use it to try another overlay. `save` writes the overlay and seam patch to `T3_COMB_SOURCE` when it is set, otherwise inside this checkout.

A build made with `T3_COMB_SOURCE` looks for the T3 Code project and the GitHub inbox and profile files in that folder, but `bin/comb github-inbox` and `bin/comb github-profile` still write to this one.

### T3_COMB_AGENT_LABEL

The GitHub jobs always use `local.t3-comb.github-inbox` and `local.t3-comb.github-profile`, so every command stops with an error if you set either label here.

### VITE_T3_COMB_REPO

The absolute path of this repo. `lib/build.mjs` sets it at build time so the optional GitHub cards can find the T3 Code project for this repo and read their files there. Nothing else uses it.

### GitHub CLI folders

`GH_CONFIG_DIR` and `XDG_CONFIG_HOME` are passed on to the GitHub checks. `GH_TOKEN` is ignored. See [before you start](./github-integrations.md#before-you-start).

## State recovery

If `state.json` is corrupt, Comb renames it to `state.json.corrupt.<time>` and rebuilds it from the live build. Rollback pins, builds held back by failed browser tests, and earlier history are lost.

## What is not included

These parts of the author's setup were left out of this public reference on purpose:

- automatic Git backup of themes and settings
- system health collection

Optional extra: `examples/themes/kurofoam-slate.json` is an example theme, KuroFoam Slate. See [how to install it](./usage.md#themes).

Next: [Install and lifecycle](./install.md) · [Back to README](../README.md)
