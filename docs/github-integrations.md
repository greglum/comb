# GitHub inbox and shipping

Two optional `Overview` cards for macOS. Both are off until you turn them on, and collecting the data uses no model tokens.

| | [GitHub inbox](#github-inbox) | [GitHub shipping](#github-shipping) |
| --- | --- | --- |
| Shows | Your unread notifications | Your public pull request work over 12 weeks |
| Check once | `bin/comb github-inbox` | `bin/comb github-profile` |
| Keep current | `bin/comb install-inbox-agent` (every minute) | `bin/comb install-profile-agent` (every 15 minutes) |
| Turn off | `bin/comb uninstall-inbox-agent` | `bin/comb uninstall-profile-agent` |
| Local file | `agent/github-inbox.json` | `agent/github-profile.json` |

## Before you start

1. **Add your `comb` folder as a project in T3 Code.** Both cards read their file through that project, and stay hidden without it. The rest of Comb does not need it.
2. **Sign in with the [GitHub CLI](https://cli.github.com):**

   ```sh
   gh auth login
   ```

The scripts use that saved sign-in and ignore `GH_TOKEN`.

If a card stops updating, run `bin/comb status`. A collector can be running from another checkout and updating a different file. Run the indicated install command in the Comb project that the card reads.

If you keep `gh` config in a custom folder via `GH_CONFIG_DIR` or `XDG_CONFIG_HOME`, the check and install commands forward those folder paths (never tokens). Run `bin/comb install-inbox-agent` and `bin/comb install-profile-agent` again after changing them.

## GitHub inbox

This panel lists your unread GitHub notifications in `Overview`.

### Turn on the inbox

1. Check once:

   ```sh
   bin/comb github-inbox
   ```

2. To keep it current, check every minute in the background:

   ```sh
   bin/comb install-inbox-agent
   ```

The panel appears once `agent/github-inbox.json` exists. Until then it stays hidden, and the `Widgets` menu shows it as unavailable.

### What a press does

| The notification | What happens |
| --- | --- |
| Its pull request or issue is linked to one of your threads | Opens that thread |
| Only its repo matches one of your projects | Opens a small triage menu |
| Neither matches | Opens GitHub |

The triage menu lets you:

- open a suggested thread
- filter the queue to the project (`Filter in queue`)
- draft a new thread (`Start thread in ...`)
- choose `Open on GitHub`

**Drafts are never sent for you.** A draft holds a fixed sentence and a checked `github.com` link, never the notification title. If a pull request or issue with a valid number has no link, or Comb can't accept the link, the draft uses its `owner/repo#number` instead. A link to a different kind of item makes no draft. It does not replace a draft you already have.

### Hide and focus

- **`Hide until updated`** hides a notification until GitHub updates it. It does not mark it as read on GitHub. Press `N hidden` to see hidden ones and restore them.
- **`Direct`** shows only mentions (yours or your team's), review requests, assignments, comments, and CI activity.

### How the inbox checks

A small script calls `gh api`, sends the last `ETag` back, and GitHub answers `304` when nothing changed. It waits as long as GitHub asks between checks, at least 60 seconds.

### Turn off the inbox

Stop the background check and delete the file:

```sh
bin/comb uninstall-inbox-agent
rm agent/github-inbox.json
```

## GitHub shipping

This card in `Overview` shows your public pull request work over the last 12 weeks:

- **Each week:** pull requests merged, pull requests opened that week that are still open, and how many repos you merged into.
- **Top public repos:** the two most active, with up to 10 in a list. Pressing a repo filters the queue to its local project, or opens GitHub if you have none.
- **Streak and craft marks:** your current streak and six small geometric marks: `Streak Flame`, `Multi-Repo Voyager`, `PR Shipper`, `Code Reviewer`, `Open Source Crafter`, and `First Merge`. Point at a mark to see its count and next tier.

> [!NOTE]
> Counts marked `≥` may be higher, because each search reads at most 100 pull requests.

### Turn on shipping

1. Check once:

   ```sh
   bin/comb github-profile
   ```

2. To keep it current, check every 15 minutes in the background:

   ```sh
   bin/comb install-profile-agent
   ```

The card appears once `agent/github-profile.json` exists. That file lists public repo names and pull request counts. See [files on your machine](./privacy-and-security.md#files-on-your-machine).

### How shipping checks

A small script makes two `gh` calls at most every 15 minutes during normal runs (`--force` checks now). After a failure it backs off for 15, 30, and 60 minutes, and after a rate limit it keeps the wait GitHub asks for.

### Turn off shipping

Stop the background check and delete the file:

```sh
bin/comb uninstall-profile-agent
rm agent/github-profile.json
```

To hide the card but keep the data, use the `Widgets` menu.

## If a card does not show

- Check that your `comb` folder is a project in T3 Code.
- Run `bin/comb status`. `GitHub inbox` and `GitHub profile` show whether each background job is loaded.
- Run the check command once by hand. It prints a one-line result, such as `gh is not signed in`. Once you fixed the cause, add `--force` to check at once.
- Check that the card is on in the `Widgets` menu.
- Read the job logs, which hold only failures: `~/.local/state/t3-comb/logs/github-inbox.log` and `github-profile.log`.

Next: [What these files hold](./privacy-and-security.md#files-on-your-machine) · [CLI reference](./cli-reference.md) · [Back to README](../README.md)
