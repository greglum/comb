# Prompt kit

Copy a prompt and paste it into your coding agent. On GitHub, each block has a copy button.

| Prompt | Works on | Use it to |
| --- | --- | --- |
| [1. Install Comb](#1-install-comb-on-macos) | macOS | Build Comb and get it ready to turn on |
| [2. Turn on GitHub inbox and shipping](#2-turn-on-github-inbox-and-shipping) | macOS | Add the two optional GitHub cards |
| [3. Build your own custom frontend](#3-build-your-own-custom-frontend) | macOS, Linux, or Windows | Make a frontend that fits how you work |

Prefer to do it by hand? See the [install guide](./docs/install.md) and the [GitHub guide](./docs/github-integrations.md).

## 1. Install Comb on macOS

Your agent checks your setup, builds Comb, and stops before the trust step. You turn it on yourself, because a custom frontend runs with your desktop permissions.

The short version:

```markdown
Help me install Comb, a custom frontend for T3 Code Nightly on macOS: https://github.com/greglum/comb

Follow the README, explain the permissions, and let me decide whether to switch.

Then ask what I'd like to change, and help me make it my own.
```

The longer version spells out each step:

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

## 2. Turn on GitHub inbox and shipping

Run this after Comb works, in your `comb` folder.

```markdown
Turn on Comb's optional GitHub cards in this comb folder. First read docs/github-integrations.md and follow it.

1. Ask me which I want: the GitHub inbox (my unread notifications, including private repos), GitHub shipping (my public pull request work, plus some totals that include private work such as contributions, lifetime merges, and total open PRs), or both.
2. Ask me to add this comb folder as a T3 Code project if it is not one yet. The cards read their files through that project.
3. Run `env -u GH_TOKEN -u GITHUB_TOKEN gh auth status` so you check for a saved GitHub CLI login independently of environment tokens. If I am not signed in, ask me to run `gh auth login` myself and stop. Never ask me for a token.
4. Check once with `bin/comb github-inbox`, `bin/comb github-profile`, or both. Show me the one-line result. If an initial check fails, stop and show me the error before offering any background job.
5. Ask before you install a background check. If I agree, run `bin/comb install-inbox-agent` (every minute), `bin/comb install-profile-agent` (every 15 minutes), or both.
6. Run `bin/comb status` and confirm that each job I chose is loaded.
7. Tell me how to turn each one off again.

Do not open agent/github-inbox.json. It holds private repo names and titles written by strangers. Never commit it or agent/github-profile.json.
```

## 3. Build your own custom frontend

You do not need to run this repo. Your agent can read it as an optional reference.

```markdown
Help me build my own frontend for my installed T3 Code desktop app.

First, ask me what slows me down when I manage coding threads.

T3 Code already runs agents and shows single threads well. Do not rebuild those parts. Add what is missing above them.

Then read T3 Code's docs/user/custom-frontends.md (in https://github.com/pingdotgg/t3code) and follow it for my installed version and OS.

Build the smallest useful version of my UI. If I have no strong preference, start with a queue across projects that keeps my place while I inspect a thread.

Once the queue works, offer these one at a time and build only what I pick:
- live counts for threads that need me, failed, are unread, or are working, which filter the queue when pressed
- filters I can combine, such as state, account, model, provider, pull request, tag, and age
- an overview with the limit left on each account, idle accounts included, and the thread load of each project, with a one-line live status under each non-quiet project worked out by fixed rules
- a constellation map of providers, accounts or projects, threads, and delegated work that I can pan and zoom, with urgent, active, and all views, a key that jumps to the next urgent thread, and no animation while idle
- on that map: the limit left on each account, a live thread preview beside the map on one press, the full thread on a double press, and safe actions such as snooze, new thread, and filter the queue
- a review for settling many quiet threads at once, opened from a menu and never from permanent checkboxes. It lets me untick threads, leaves out anything that needs me, is working, failed, stopped on a limit, pinned, unread, snoozed, or placed by hand, or has running subagents or an open or draft pull request, or is in a disconnected environment. It keeps an undo notice until I dismiss it
- a composer at the bottom that starts a new thread in a project, model, and workspace I pick, and either opens it or leaves it in the background
- a menu to hide or show the optional overview cards
- a notifications tab for recent thread activity on this device (approvals, questions, failures, usage limits, completions), with unread and history views, recorded while the app is open on routes that show the sidebar, without server changes and without storing prompts or thread titles
- a panel of my GitHub notifications, off by default, read by a local script that uses no model tokens. It opens the linked thread, or drafts a prompt without the notification title and never sends it for me
- a card of my public pull requests by week and by repo, off by default and collected the same way, that never stores private repo names

Take all colors, on canvas too, from T3 Code's active theme, built-in or custom, and update them when I switch themes.

Give each thread state a calm mark with its own shape, in theme colors, so I never have to rely on color alone: a soft diamond for needs me, a neutral square for blocked, a disc in the primary color for unread, an open ring for working, and a check for settled.

Use the existing T3 client, providers, and desktop bridge. Keep custom code isolated and upstream edits small. Never modify the installed app, start a separate backend, read the live T3 database, or set VITE_HTTP_URL or VITE_WS_URL.

Build and test against the release tag that matches my installed version. If that tag is missing, stop and tell me.

When it works, give me the absolute path of the build folder and explain:
- how to load it with View > Use Custom Frontend (on Windows and Linux, press Alt to open the menu)
- which desktop permissions it gets
- that I should save unsent work before switching
- how to switch back to the bundled frontend

Show me how to rebuild after a T3 Code update. Offer automatic rebuilds only after the basic version works.

Optional reference: https://github.com/greglum/comb. On Windows or Linux, do not run its bin/comb command, which works only on macOS. Read the source for ideas and follow T3 Code's custom frontend guide instead.
```

[Back to README](./README.md)
