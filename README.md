<img src="./docs/media/comb-logo.png" alt="Comb logo" width="128" height="128">

# Comb for T3 Code

**Filter and group your T3 Code threads, then drill down from accounts, projects, and notifications.** Comb uses [T3 Code](https://t3.codes) Nightly's built-in Custom Frontend feature. No fork or server changes required.

![T3 Code Nightly](https://img.shields.io/badge/T3%20Code-Nightly-555?style=flat-square&labelColor=333)
![macOS CLI, any OS prompt](https://img.shields.io/badge/macOS%20CLI%20%C2%B7%20Any%20OS%20Prompt-555?style=flat-square)
![Two-file seam](https://img.shields.io/badge/Two--File%20Seam-555?style=flat-square)
![Zero server changes](https://img.shields.io/badge/Zero%20Server%20Changes-555?style=flat-square)
[![MIT License](https://img.shields.io/badge/License-MIT-555?style=flat-square&labelColor=333)](./LICENSE)

[Quick start](#quick-start) · [Features](#features) · [Prompts](#agent-prompts) · [Guides](#guides) · [Architecture](#architecture-and-safety) · [Privacy](#privacy)

![The Overview pans across its cards: Needs you, Accounts, Projects, GitHub shipping, and GitHub inbox.](./docs/media/comb-overview.gif)

*The Overview: threads that need you, account limits, projects, and optional GitHub cards.*

Unofficial. Not affiliated with T3 Tools, Inc.

## Why Comb

T3 Code already runs your agents, lists your threads, and filters them by project and environment. With 30 or more threads across repos and accounts, you may want more ways to slice that list. Comb adds them on one screen:

- **More filters:** narrow threads by state, account, model, provider, pull request, tag, or age. Mix them with plain words.
- **More groupings:** group by urgency, account, or family (a thread and the work it delegated), as well as by project.
- **Drill down:** start from an account, a project, or a notification, and open the thread behind it. See what is left of each account's limit on the way.

## Quick start

| Path | Works on | Best if |
| --- | --- | --- |
| [1. Let your agent install Comb](#path-1-let-your-agent-install-comb) | macOS | You want the fastest setup |
| [2. Install it yourself](#path-2-install-it-yourself) | macOS | You prefer the command line |
| [3. Build your own frontend](#path-3-build-your-own-frontend) | macOS, Linux, or Windows | You want something of your own |

Paths 1 and 2 need T3 Code [**Nightly**](https://t3.codes/download?channel=nightly), Git, `pnpm`, Node 24 or newer, and about 10 GB of free disk space. See the [full prerequisites](./docs/install.md#prerequisites).

> [!IMPORTANT]
> A custom frontend runs with your desktop permissions. It can read conversations, use connected environments, and run commands. Continue only if you trust this code, and save any unsent work first, because switching reloads the window.

### Path 1: let your agent install Comb

Paste this into your T3 Code agent:

```markdown
Help me install Comb, a custom frontend for T3 Code Nightly on macOS: https://github.com/greglum/comb

Follow the README, explain the permissions, and let me decide whether to switch.

Then ask what I'd like to change, and help me make it my own.
```

Your agent should follow the steps below. To spell them out yourself, paste this longer version instead:

```markdown
Install Comb for T3 Code on this Mac. Comb is an unofficial custom frontend: https://github.com/greglum/comb

First read docs/install.md in that repo and follow it.

1. Check the prerequisites: T3 Code Nightly, Git, pnpm, Node 24 or newer, and about 10 GB of free disk space. Tell me what is missing and ask before you install anything.
2. If ~/repos/t3code does not exist, clone https://github.com/pingdotgg/t3code.git there. If it exists, leave my work in it alone.
3. Ask me where to keep the comb folder, clone the repo there, and run `bin/comb sync` from it.
4. Run `bin/comb status`. Require `Match` to say `yes` and `Sidebar edits` to say `in place` (including fallback edits). If either is missing, show me the output and stop.
5. Do not turn Comb on for me. Remind me that a custom frontend runs with my desktop permissions, and that I should save unsent work first. Then tell me to choose View > Use Custom Frontend…, paste ~/.local/share/t3-comb/current, and choose Trust and Use.

Never modify the installed app, open ~/.t3/userdata/statev2.sqlite, or set VITE_HTTP_URL or VITE_WS_URL. Do not install background jobs. When Comb works, tell me about `bin/comb install-agent` and let me decide. Then ask what I would like to change, and follow "Make it your own" in docs/install.md.
```

### Path 2: install it yourself

1. Clone T3 Code (skipped if you have it) and Comb, then build:

   ```sh
   [ -d ~/repos/t3code ] || git clone https://github.com/pingdotgg/t3code.git ~/repos/t3code
   git clone https://github.com/greglum/comb.git && cd comb
   bin/comb sync
   bin/comb status
   ```

2. Check that `Match` says `yes` and `Sidebar edits` says `in place` (including fallback edits).
3. In T3 Code, choose `View > Use Custom Frontend…`, paste `~/.local/share/t3-comb/current`, and choose `Trust and Use`.
4. Press `Shift+Cmd+U` to open Comb.

After T3 Code updates, run `bin/comb sync` again, or run `bin/comb install-agent` once to rebuild automatically. To go back, choose `View > Restore Bundled Frontend`. The [install guide](./docs/install.md) covers rollback, removal, and fixes.

To change how Comb looks or works, follow [Make it your own](./docs/install.md#make-it-your-own).

### Path 3: build your own frontend

You do not need to run this repo. Paste this starter into your coding agent, or use the [full prompt](./PROMPT.md#3-build-your-own-custom-frontend), which offers more features to pick from:

```markdown
Help me build my own frontend for my installed T3 Code desktop app. First ask me what slows me down when I manage coding threads.

Read docs/user/custom-frontends.md in https://github.com/pingdotgg/t3code and follow it for my installed version and OS. Build against the release tag that matches my version. If that tag is missing, stop and tell me.

Start with the smallest useful version: a queue across projects that keeps my place while I inspect a thread. Take all colors from my active T3 Code theme.

Keep custom code isolated and upstream edits small. Never modify the installed app, start a separate backend, read the live T3 database, or set VITE_HTTP_URL or VITE_WS_URL.

When it works, tell me how to load it, which desktop permissions it gets, and how to switch back.

Optional reference: https://github.com/greglum/comb. Its bin/comb command works only on macOS.
```

## Features

### Filter and group every thread

Threads from every project sit in one list. Mix filters with plain words, which also search message text in your connected environments:

| Filter | Example | Filter | Example |
| --- | --- | --- | --- |
| `state:` | `state:blocked` | `tag:` | `tag:release` |
| `acct:` | `acct:work` | `age:` | `age:today` |
| `model:` | `model:astra` | `project:` | `project:website` |
| `provider:` | `provider:codex` | `env:` (environment) | `env:laptop` |
| `pr:` | `pr:yes` or `pr:no` | | |

- **Four groupings:** Urgency, Project, Account, or Family. Press `G` to pick one, or `V` to flip between Urgency and Project. Your search, filters, and open thread stay.
- **One-press counts:** press a count to see only what needs you, is blocked, is unread, or is working.
- **Steady list:** a thread you have read keeps its place, so the list does not jump under you.
- **Pinned on top:** active pinned threads share one foldable section in every view.
- **Compact rows:** most threads take one line. Those that need you or failed add a second line with the reason. CI checks, pull request, age, and provider line up on the right.
- **Environment icons:** they show only when T3 Code knows two or more environments.

### Interactive cockpit

- **Overview:** account limits, project load, queue health, threads that need you, and optional [GitHub cards](./docs/github-integrations.md).
- **Fleet map:** providers, accounts or projects, and threads on one map. Providers show their logos where they have one. Each account shows its thread count, with a ring for what is left of its limit when that is known. Threads that are working, unread, blocked, or need you get flat state marks like the sidebar's. Press a thread to work in its live chat beside the map. History shows when each account or project was last active, compares two periods, and opens the threads behind a change.
- **Notifications:** recent completions, failures, limits, questions, and approvals on this device, from every project in one list. Switch between unread and history, and press one to open its thread.

![Fleet map history shows each account with its thread count, room left, and trend bars. Compare sets the last 7 days beside the 7 before. Pressing an account opens its threads. Grouped by account, a finished thread opens in a drawer beside the map. Its last line asks for a decision, and a reply is sent.](./docs/media/comb-fleet-map.gif)

*Fleet map: see every account and its trend, open its threads, and reply beside the map.*

### One floating composer

Start a normal T3 Code thread in any project, model, and workspace without leaving Comb. `Enter` opens it, and `Cmd+Enter` starts it in the background. Up to three [suggested prompts](./docs/usage.md#suggested-prompts) come from your live threads and GitHub inbox.

### Safe bulk settle

Review quiet threads as a batch. Comb leaves out anything unread, pinned, working, or with an open pull request, among [other rules](./docs/usage.md#what-is-eligible). It checks each thread again before it settles it, and offers `Undo` for the whole batch.

![A settle review leaves one of three quiet threads unchecked, settles the other two, and offers Undo.](./docs/media/comb-triage-bulk.gif)

*Settle quiet threads after a review, and undo the whole batch.*

### Follows your theme

Comb takes its colors from your T3 Code theme, built-in or custom. Try the example, [KuroFoam Slate](./docs/usage.md#themes). Each thread state has a calm mark with its own shape: a diamond for Needs you, a square for Blocked, a disc for unread, an open ring for Working, and a check for Settled. In the queue, a thread that needs you shows an icon for the reason instead of the diamond.

### Keyboard shortcuts

| Key | Action | Key | Action |
| --- | --- | --- | --- |
| `Shift+Cmd+U` | Open or close Comb | `Shift+N` | New thread, project first |
| `J` / `K` | Move through the queue | `G` | Display menu |
| `O` | Open the full thread | `T` | Next urgent thread (Fleet map) |
| `N` | New thread | `/` | Search |
| `V` | Switch between Urgency and Project | | |

Outside macOS, use `Ctrl+Shift+U`. See [all shortcuts](./docs/usage.md#keyboard-shortcuts).

## Agent prompts

- **Install Comb (macOS):** copy it from [Path 1](#path-1-let-your-agent-install-comb).
- **Turn on the GitHub inbox and shipping cards (macOS):** copy it from the [prompt kit](./PROMPT.md#2-turn-on-github-inbox-and-shipping).
- **Build your own frontend (any OS):** copy the [starter](#path-3-build-your-own-frontend) or the [full prompt](./PROMPT.md#3-build-your-own-custom-frontend).

## Guides

| Guide | Read it to |
| --- | --- |
| [Install and lifecycle](./docs/install.md) | Install, update, roll back, remove, or fix Comb |
| [Usage, filters, and shortcuts](./docs/usage.md) | Learn every screen and key |
| [GitHub inbox and shipping](./docs/github-integrations.md) | Turn the optional GitHub cards on or off |
| [Privacy, data, and safety](./docs/privacy-and-security.md) | See what is sent, stored, and never touched |
| [CLI and configuration](./docs/cli-reference.md) | Look up commands and `T3_COMB_*` variables |
| [Agent instructions](./AGENTS.md) | See the rules for agents that work in this repo |
| [Prompt kit](./PROMPT.md) | Copy prompts for your coding agent |

## Architecture and safety

Comb needs no server changes. Custom code lives in `overlay/`, and only two upstream files are edited by hand (see `patches/seams.patch`):

| Upstream file | Edit |
| --- | --- |
| `SidebarChrome.tsx` | Adds the Comb entry to the sidebar |
| `mainAppLocation.ts` | Recognizes the `/comb` route |

The router plugin also regenerates `routeTree.gen.ts` on every build. Comb never modifies the installed app or opens T3 Code's live database. `bin/comb rollback` publishes the build before this one, and `View > Restore Bundled Frontend` always brings back the original.

## Privacy

Comb has no backend of its own and sends nothing to a model until you start a thread. Then your prompt goes to the model you picked, as in T3 Code. A prompt that Comb suggests can name a repo, which may be private. Read [exactly what is sent and stored](./docs/privacy-and-security.md).

## Related

[Lessons KB](https://github.com/greglum/lessons-kb) is an optional companion. It checks your diffs against saved project lessons and lets you look up lessons and closed PRs. Comb works independently and does not need it.

## License

MIT. See [LICENSE](./LICENSE).
