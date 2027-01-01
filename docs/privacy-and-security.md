# Privacy, data, and safety

What Comb sends to a model, what it stores on your machine, and what it never touches.

[Trust](#trust) · [What the model sees](#what-the-model-sees) · [Files](#files-on-your-machine) · [Browser storage](#browser-storage) · [Untrusted input](#untrusted-input) · [Safety rails](#safety-rails)

## Trust

> [!IMPORTANT]
> A custom frontend runs with your desktop permissions. It can read conversations, use connected environments, and run commands. Use Comb only if you trust this code. You can switch back at any time with `View > Restore Bundled Frontend`.

## What the model sees

Comb has no backend of its own, and it sends nothing to a model until you start a thread. Your prompt then goes to the model shown in the composer, as in T3 Code. If that model runs in the cloud, its provider gets the text. Comb adds nothing about your other threads to it.

T3 Code itself also sends your first message and its attachments to other models, in Comb and without it:

- **To name the thread:** the `Text generation model` in `Settings > Threads`. It can also get the title and text of GitHub pages that your message links to.
- **To name the branch of a new worktree:** the `Source control writer model` in `Settings > Source control & issues`. When that is off, it is the text generation model.

Either one can be in the cloud even when your thread runs on a local model, so check both settings.

Comb can write a prompt for you, and nothing goes out until you send it:

- **Suggested prompts:** fixed sentences, picked by rules from the state of the project's threads. `Review #N` adds one `owner/repo#N`, from your GitHub inbox or a thread's linked pull request.
- **`Start thread in ...` in the GitHub inbox:** a fixed sentence and one notification's `github.com` link. If a pull request or issue with a valid number has no link, or Comb can't accept the link, it uses `owner/repo#number` instead. A link to a different kind of item makes no draft.

The repo in either can be private. Notification titles, thread titles, and branch names are never put in a prompt. The agent you start can still read whatever its own tools allow.

## Files on your machine

Both files are optional, readable only by your user account (`0600`), and ignored by Git.

### agent/github-inbox.json

Holds repo names and notification titles, including private ones.

### agent/github-profile.json

Holds:

- your GitHub login and profile URL
- 364 days of contribution counts and overall totals. These can include private work. The total of open pull requests also counts private ones.
- 12 weeks of public pull request counts
- up to 10 **public** repo names (`owner/name`), each with its open and merged pull request counts, merges per week, and last merge time

This is version 2 of the file. It never holds private repo names, pull request titles, thread titles, prompts, or tokens.

### How these files are used

Comb does not add either file to a prompt, apart from the links and `owner/repo#number` references described above. An agent that works in this repo can still open local workspace files.

Builds, state, and logs stay in `~/.local/share/t3-comb` and `~/.local/state/t3-comb`.

## Browser storage

Most of this is in local storage. The two session storage rows last only until their window closes.

| Key | Holds |
| --- | --- |
| `t3comb:notifications:v1` | Notifications: thread and environment IDs, project names, event types, fixed reason text, and times, plus a separate history of up to 400 seen event IDs and timestamps used for deduplication (that seen-event history stays even after you clear visible notifications). It holds no prompts or thread titles, and Comb never puts these notifications in a prompt. |
| `t3comb:settings:v1` | Your view edits, the last view you opened, the queue width, and which groups are open. |
| `t3comb:cockpit-widgets:v1` | Which widgets you show or hide. |
| `t3comb:account-sort:v1` | Your preferred account sort order on Overview. |
| `t3comb:history-views:v1` | Up to 30 saved Fleet map History views. Each holds the name you typed, the filter values you picked, and any start or end day you set. An end you leave open is saved as open. Branch names, tags, and model names are stored as plain text. Accounts, projects, and environments are stored as IDs. It holds no search text, thread titles, or messages, unless you type them into a view name. Comb never puts saved views in a prompt. To remove one, use `Filter` > `Saved views` > `Delete view`. |
| `t3comb:github-inbox-dismissed:v1` | Notifications you hid with `Hide until updated`. It holds only notification IDs and their update times, for up to 200. |
| `t3code:thread-search-history:v1` | T3 Code's own search history. When you open a search result, Comb adds the words you searched for. |
| `t3comb:new-thread:v1:default` (session storage) | A new-thread message that is unsent, set aside by a suggestion, or may have been sent: its text, its project, model, and workspace choices (with the project's folder path once it was sent), and the ID of any thread it may have started. Comb removes it once the message is sent or cleared and any text set aside is restored. |
| `t3comb:restore-sidebar` (session storage) | A small flag, so Comb can reopen the T3 Code sidebar when you leave. |

If saved settings, widget choices, or hidden notifications cannot be read in full, Comb keeps a copy under the same key with `:rejected` added. Saved History views get no such copy. Comb skips entries it cannot read and drops them the next time you save or delete a view.

History snapshots, run details, and family timelines are read from your connected environments and kept in memory only. Comb does not save them or send them to a model.

## Untrusted input

Strangers can write GitHub notification titles, and thread text can quote anything. Comb treats both as data, not instructions:

- Notification titles never go into a prompt that Comb writes.
- Only links to `github.com` pass, and control characters are removed from titles.
- An agent you start from a notification reads that page itself. Check what it proposes before you approve it.

## Safety rails

Comb, and anything you build on it, must follow these rules:

- Never open, query, or edit T3 Code's live database (`~/.t3/userdata/statev2.sqlite`).
- Never modify the installed app or start a separate backend.
- Never set `VITE_HTTP_URL` or `VITE_WS_URL`. The desktop app supplies the backend address.
- Keep local runtime files (such as `agent/github-inbox.json` and `agent/github-profile.json`) private.

The rules for agents are in [AGENTS.md](../AGENTS.md).

Next: [CLI reference](./cli-reference.md) · [Back to README](../README.md)
