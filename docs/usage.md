# Using Comb

How to work the queue, read the cockpit, and start work.

[The queue](#the-queue) · [Filters](#filters) · [Bulk settle](#settle-quiet-threads-in-bulk) · [Overview](#overview) · [Fleet map](#fleet-map) · [Notifications](#notifications) · [Composer](#the-composer) · [Themes](#themes) · [Shortcuts](#keyboard-shortcuts)

Open Comb from its row in the T3 Code sidebar, or press `Shift+Cmd+U` on macOS (`Ctrl+Shift+U` elsewhere). The same shortcut closes it.

## The queue

Threads from every project sit in one list, grouped by urgency by default. The button beside the search box names the current grouping and opens the [Display menu](#display-menu).

1. Press a count in the title bar to show only those threads. It counts four live states: Needs you, Blocked, To read, and Working.
2. Move with `J` and `K`. A thread you have read keeps its place while you work down the list, so the queue does not jump under you.
3. Settle, snooze, or pin a thread, or press `O` to open it in full.

Drag the line beside the queue to change its width, or double-click it to reset the width.

When a thread belongs to a family, the agent count in its header opens a list of the whole family. Press one to switch to it.

T3 Code's own Undo notice still shows after you settle a thread. Threads that stopped on a usage limit are protected from settling: they offer no Settle button, and neither do Blocked rows in `Overview`.

### Switch views

Press `V` to switch between Urgency and Project. From Account or Family, `V` goes to Urgency. Your search, filters, and open thread stay as they are. To pick any of the four groupings, use the Display menu.

In Project view, a faint background marks the project of the open thread, across its heading and the rows on show. If the open thread is an active pin, it sits under Pinned and no project is marked (snoozed and settled pins stay in their project).

### Pinned threads

Active pinned threads sit in a `Pinned` section at the top of all four views. Each one shows there once, and not again in its usual group. The section is open by default, you can fold it, and it is gone when no active pinned thread matches your search and filters.

- **Order:** with the `Needs attention` sort, threads keep the pin order you set in T3 Code. With any other sort, they follow that sort.
- **Snoozed and settled pins:** they stay in their usual group, such as `Snoozed` or `Settled` in Urgency view. A pin icon marks the row.
- **The heading:** it only folds. It has no `New thread` button, no `Show only`, and no settle review.

### Reading a row

Most threads take one line. Threads that need you or failed add a second line with the reason, such as `Wants your approval` or `Usage limit reached`. Quiet, snoozed, and settled titles are muted until hovered or open.

The right side of each row has fixed columns, so they line up down the list:

1. **CI checks:** for open pull requests only. Failing comes before pending, and pending before passing. It stays empty while no result is known, and never says passing if one open pull request has an unknown result.
2. **Pull request:** its state, with a count when there is more than one (shown as `+` above nine, with the full count in the tooltip).
3. **Age:** time since the last activity, or how long a working thread has run.
4. **Provider:** its icon, at the far right.

Point at a row to get `Snooze` or `Wake`, and `Settle` or `Unsettle` (unsettled usage-limit threads omit `Settle`). They take the place of the age and provider, so the title does not move.

### Environment icons

An environment is a computer or server that runs your threads in T3 Code. With one environment, Comb shows no environment icons. When T3 Code knows two or more, connected or not, an icon shows where each thread runs. Point at it to see the name.

- **Project view:** the icon is on the project heading, not repeated on its rows.
- **Urgency, Account, Family, and the Pinned section:** the icon is on each row.

This device's icon uses a neutral, muted color from your theme. Other environments get calm, cool tints that adapt to it. There are five tints, so a sixth remote environment shares one.

### State marks

Each state has its own shape, so you can tell them apart without relying on color. The marks are calm and take their colors from your T3 Code theme.

Rows in the queue differ in two ways. A thread that needs you, or that stopped on a usage limit, shows an icon for the reason instead of its shape. A quiet row has no mark.

| State | Mark | Meaning |
| --- | --- | --- |
| Needs you | Soft diamond | Waiting on your answer, approval, or action |
| Blocked | Crisp square in the text color | Stopped on an error or a usage limit. In History, each row says which: `Failed` or `Limit` |
| To read | Solid disc in the theme's primary color | Has news since your last visit, such as finished work |
| Working | Open ring | Starting, running, or waiting to reconnect |
| Quiet | Small dot | Stopped, with nothing new for you |
| Snoozed | Short dash | Set aside until a time you picked |
| Settled | Check | Marked as settled. Left out of the list unless you ask for settled threads |

### Display menu

Press `G` to open it. It can:

- group the list by Urgency, Project, Account, or Family (a thread and the work it delegated)
- sort by what needs attention or by newest activity
- show or hide subagents and settled threads
- expand, collapse, or reset all groups
- mark the matching threads as read
- start a [bulk settle review](#settle-quiet-threads-in-bulk)
- reset the column width
- list the keyboard shortcuts

Marking as read and the settle review are not offered while you search for plain words.

**Saved groups:** Comb remembers which groups you opened or closed for each grouping. While a search or filter is on, your changes last only until it changes.

### Drafts strip

Your unsent T3 Code drafts, folded into one line above the list. Open it to resume or discard one.

### Right-click menus

- **On a thread:** settle, snooze, pin, mark as read or unread, open it, or start a new thread in its project.
- **On a group heading:** show only that group, review its eligible threads, expand or collapse groups, or start a new thread there (not on Urgency headings).
- **On the Pinned heading:** only expand, collapse, or reset groups.

Project and Account headings also have a `New thread` button. An account with several projects asks you which one to use.

## Filters

Type filters in the search box and mix them with plain words. Press `/` to search.

Plain words also search message text in your connected environments, and a match shows a snippet. Open it to jump to that message with Find.

| Filter | Matches | Example |
| --- | --- | --- |
| `state:` | Thread state | `state:blocked`, `state:quiet` |
| `acct:` | Account | `acct:work` |
| `model:` | Model | `model:astra` |
| `provider:` | Provider | `provider:codex` |
| `pr:` | Whether it has a pull request | `pr:yes` or `pr:no` |
| `tag:` | Thread tag | `tag:release` |
| `age:` | Last activity (`age:hour` matches activity less than an hour old since local midnight) | `age:hour`, `age:today`, `age:yesterday`, `age:week`, `age:month`, `age:older` |
| `project:` | Project | `project:website` |
| `env:` | Environment | `env:laptop` |

- Different filters narrow the list together: `state:blocked provider:codex pr:yes`.
- Repeat one filter to match either value: `acct:work acct:personal`.
- Put quotes around a value with spaces: `project:"my site"`.
- `proj:` and `account:` also work, as other names for `project:` and `acct:`.
- Two or more plain words, such as `failed claude with pr`, can bring up a suggestion that turns them into filters.
- With the box empty, press `Backspace` twice to remove the last filter.

## Settle quiet threads in bulk

![A settle review leaves one of three quiet threads unchecked, settles the other two, and offers Undo.](./media/comb-triage-bulk.gif)

*Settle quiet threads after a review, and undo the whole batch.*

The sidebar shows no checkboxes or bulk bar while you work. Start a review in one of two places:

- **Display menu (`G`):** `Review threads to settle…` covers the threads in the current view, with its filters.
- **Right-click a group heading:** `Review N eligible threads…` covers only that group. It opens the review and settles nothing by itself. The Pinned heading does not offer it.

The review lists what would be settled. Pick `Quiet for 7 days` (the default), `Merged PRs`, or `All eligible`, then untick any thread you want to keep. If the thread you have open is listed, it starts unticked.

### What is eligible

Only read, quiet threads are eligible. Comb leaves out threads that:

- need you, are working, failed, or stopped on a usage limit
- are pinned, unread, snoozed, or placed in the list by hand
- have a plan that waits for your answer
- have running subagents, or an open or draft pull request
- are in an environment that is not connected

Comb checks each thread again right before it settles it, and skips any that changed. If an environment disconnects partway, its threads are listed as failed. Choose `Retry failed` once it is back.

### Undo a batch

A notice in the sidebar then offers `Undo` for the batch. It stays until you undo or dismiss it, even when other Undo notices come and go. It does not survive an app reload.

## Overview

The home screen has three tabs: `Overview | Fleet map | Notifications`.

On desktop, `Overview` is a full-width, multi-column cockpit. Its panels are plain, with no divider lines between header, list, and footer, and each one scrolls on its own.

- **Fleet Health Strip:** the whole queue as one bar, split by state. Press a state to filter the queue.
- **Needs you and Blocked cards:** the threads waiting on you or stopped. Each card shows only when it has threads. On a thread that wants an approval or asked a question, the arrow shows the request without opening the thread.
- **Account capacity bars:** what is left of each account's limit, always drawn from 0 to 100%. Accounts at 100% with no threads are listed too, so you can see where there is room. With two or more accounts, you can sort them by capacity left, next reset, or working threads. The model picker shows the limit that applies to each model.
- **Projects card:** how many threads each project has and how many are urgent, or else working and unread. Press one to filter. If something needs you or is blocked, a second line names the most urgent thread, such as `Approval · ...`, `Limit · ...`, or `Failed · ...`. Fixed rules pick it, not a model. While a project is picked, the card also lists the pull requests linked to its threads, open ones and ones with an unknown state first, with their state, checks, and review. Press a title to open the pull request, or a thread name to open the thread. These are only the pull requests T3 Code has linked to a thread, not every one in the repository. `State unknown` means T3 Code has not synced it yet. On a narrow window, picking a project shows the queue, so press `Comb home` to see the list.
- **GitHub shipping:** optional, and hidden until you turn it on. See [GitHub shipping](./github-integrations.md#github-shipping).
- **GitHub inbox:** optional, and hidden until you turn it on. See [GitHub inbox](./github-integrations.md#github-inbox).

### Widgets menu

The `Widgets` menu shows or hides the Accounts, Projects, GitHub shipping, and GitHub inbox cards. `Reset defaults` brings them all back. The Fleet Health Strip and the Needs you and Blocked cards are not in this menu.

## Fleet map

![Fleet map history shows each account with its thread count, room left, and trend bars. Compare sets the last 7 days beside the 7 before. Pressing an account opens its threads. Grouped by account, a finished thread opens in a drawer beside the map. Its last line asks for a decision, and a reply is sent.](./media/comb-fleet-map.gif)

*Fleet map: see every account and its trend, open its threads, and reply beside the map.*

`Fleet map` draws your fleet as one map: providers, accounts or projects, threads, and the work they delegated. It has no idle animation and paints only when something changes.

### Choose what shows

- **Urgent** shows threads that need you or are blocked.
- **Live** adds work in progress. **Open** also includes unread, quiet and snoozed threads.
- **History** includes settled and archived threads from connected environments. See [Explore history](#explore-history).

**Dates** select threads by their most recent activity. Drag either handle or use the arrow keys. Both dates count in your local time zone. Choose `All dates` to reset. Outside History, open them with the calendar button.

Group by `Accounts` or `Projects` in any view except a family. Outside History, you can also use these controls.

- **Clusters:** press a row in `Clusters` to show or hide it, or use `All` and `None`. The crosshair at the end of a row goes to that cluster.
- **Next problem:** `Next urgent`, or `T` while the map has focus, steps through the threads that need you or are blocked.

With the map in focus, the arrow keys move between nodes and `Enter` or `Space` selects one. `+` and `-` zoom, `0` fits the map, and `Esc` clears the selection.

### Explore history

History is a snapshot. Use refresh to update it, along with any open run details or timeline. `Some history unavailable` means that part of it did not load, so counts can be low.

**Summary and threads.** With more than 96 matches, or while you compare periods, the map shows one node per account or project with its thread count. Press a node, or its row in the side panel, to narrow History to it. Each summary page shows up to 48 accounts or projects, largest first, with arrows to page. The thread total and the provider counts still cover every matching thread, not just that page. `Show threads` maps the threads instead, 96 at a time, with arrows to page. After you press `Show threads`, changing the search, filters, or dates keeps you in the thread list. Changing the grouping goes back to totals. Otherwise History picks for you: totals above 96 matches or while you compare periods, and threads at 96 or fewer. Opening a project from the totals also keeps you in its thread list. Parents can appear for context without adding to the result count. In the summary, `live` counts threads that are working, blocked, or need you, and account room is what is left now, not in the dates you picked. The small bars in each row show when its threads were last active over the dates shown, like the bars above the dates, and each row is scaled to its own peak. With `Compare` on, the muted bars are the previous period.

**Find your way.** `Back` returns from a node, `Show threads`, `View family`, or `Compare`. The line beside it names where you are. Press `/` to search History. `Esc` takes one step at a time: it clears the search you are typing or the selected thread first, then goes back a level. Comb keeps your place when you open a thread from History or switch to `Urgent`, `Live`, or `Open`, until the app reloads. Archived threads are read-only.

**On a narrow screen.** Switch between `List` and `Map`, or `Timeline` in a family. Press a thread in the list to see its details, then `All threads` to return. On the map, press a thread and then `Details`.

**Search and filter.** Search matches titles and labels, not message text, tags, or branches. `Filter` covers provider, account, project, model, state, agent type, attention reason, branch, tag, environment, and pull request. Turn on `Exclude` to leave a value out. The bars above the dates show when matching threads were last active, before the date filter.

**Compare periods.** `Compare` sets the selected dates beside the period of equal length just before them. With no dates selected, it uses the last 7 days. Each thread counts once, by its last activity, so a thread active in both periods counts only in the later one. Read it as where threads were last active, not how much work was done. Press either count to narrow History to that account or project in that period. Accounts or projects with threads only in the previous period are listed last in the side panel and are not on the map.

If some history has not loaded, or the previous period starts before your history does, Comb says so and hides the `Up`, `Down`, and `Unchanged` labels. The counts still show. Either can be low if history has not loaded, and the previous one is low if your history starts partway through it. Changing the dates or loading a saved view turns `Compare` off. The `Compare` button is hidden when no earlier history exists and in a family.

**Saved views.** `Filter` > `Saved views` keeps up to 30 named sets of filters and dates in this browser. Saving under the same name replaces the view.

- Search text, grouping, and `Compare` are not saved. Loading a view leaves your current search in place.
- If you move one date handle, the view saves that fixed day and leaves the other end open, so new history still shows up. If you move both, it saves both days. Saved days do not roll forward.

**Run details.** Select a thread, then press `Run details` to load its runs, run time, continuations, model and account switches, and last reported context. Run time adds up finished runs only. Retries and recoveries show only if T3 Code reported any, so a missing row does not mean there were none. Context shows `Not reported` if the provider gave no figure. For compactions, press `Check recent`. It counts completed ones in recent history only, so `None` does not mean there were never any.

**Families.** Select a thread and choose `View family` to follow its parent and subagents across accounts. This clears your search, filters, and dates until you go `Back`. It includes only threads that History loaded.

Switch from `Map` to `Timeline` to see the family's runs, newest first, with handoffs and continuations. It checks the 12 most recently active threads first, plus the selected one. Use `Load N more threads` for the rest. The run count covers only the threads checked so far, and 100 runs show at a time. `Retry unavailable` tries failed threads again.

The dates are hidden while `Timeline` shows. Dates you picked still apply: they select threads by last activity, and the timeline then shows runs from those threads, including runs outside the dates.

### Move around

| Action | Input |
| --- | --- |
| Pan | Drag or scroll |
| Zoom | Pinch, or `Cmd`/`Ctrl`+scroll |
| Tilt | `Shift`+drag |
| Show everything again | `Fit`, or `0` while the map has focus |
| Search nodes | `/` |

The side panel holds search, details, and clusters. You can collapse it.

### See account room

In `Accounts` mode, a ring around each account shows how much of its limit is left now, in History too. When the limit is unknown, the ring is a thin plain outline. Outside History, `Clusters` in the side panel shows the same number as a percentage, and a dock at the bottom lists every account, most room left first. On a narrow map it folds to `Accounts · N`.

### Work on a thread

In History, press a thread to select it, then press `Open thread` to open it in full. On the map you can also double-press it. The steps below apply to the other views.

- Press a thread to open its live chat, composer included, in a drawer beside the map. The thread stays on the map while its chat is open, unless you settle or snooze it. On a narrow map the drawer covers it. Comb's own composer is hidden while the drawer is open, and keeps your text.
- Double-press a thread, or press `Open full`, to open the full thread.
- The drawer offers `Settle`, and `Snooze` or `Wake`. `Settle` is left out for failed and limit-stopped threads.
- `Neighbors` lists linked threads, marked `Parent`, `Subagent`, or `Child`.
- Press `/` to return to the side panel with the thread still selected. `Node info` then shows its details and an `Open thread` button.
- **GitHub mark:** a small dot on a thread means it has an open pull request or an unread notification about one of its linked pull requests or issues. The map makes no extra GitHub checks for it.

### Work on an account or project

Outside History, press it for `New thread`, `Filter queue`, and `Isolate on map`. Providers have only the last one. `Filter queue` filters the sidebar queue. `Isolate on map` changes only the map. To go back to it after moving the map, find it in search, or press the crosshair at the end of its row in `Clusters`.

A project in `Node info` also shows its active providers and models and its GitHub activity.

**Spawn a peer:** `Spawn peer with ...` opens a new-thread draft in the project on another provider, using the account in the same environment with the most room left. It shows only when there is such an account, and it sends no prompt.

## Notifications

`Notifications` shows recent thread activity on this device: approvals, questions, actions you need to take, guest requests, failures, usage limits, permission denials, and completions.

- Switch between `Unread` and `History`. Use `Mark all read`, `Dismiss`, or `Clear all`, or press a row to open its thread. Opening a thread marks its notifications read.
- Comb's sidebar entry records events on every T3 Code route that shows the sidebar, not only on the Comb page. It needs no server changes.
- It is not an exact copy of your system notifications or the app's badge count. It keeps the newest 100 items and does not backfill successful completions that finished while T3 Code was closed. Completions follow T3 Code's own alert setting.

## The composer

The composer floats at the bottom of all three tabs, on the same surface as T3 Code's own composer. On the Fleet map it folds to one row while idle.

It starts a normal T3 Code thread without leaving Comb:

- Pick the project, model, and workspace. `Local` works in the project folder. `Worktree` makes a separate checkout and lets you search all branches for its base.
- `Plan` asks the agent to plan before it edits. It shows when the provider supports it. In a narrow composer it is in a menu, as `Plan before editing`.
- `Enter` starts the thread and opens it. `Cmd+Enter` on macOS, or `Ctrl+Enter` elsewhere, starts it in the background.
- The picker lists models from your ready providers, except Cursor, where only some models are allowed.
- A draft stays with the project you typed it for. It survives a reload, unless the browser storage is full, but not quitting the app.
- `Full draft` moves your text to T3 Code's own composer.

To ask about a thread, use T3 Code itself: `/side` in the thread starts a [side chat](https://github.com/pingdotgg/t3code/blob/main/docs/user/thread-sidebar.md#side-chats) with its context and does not interrupt it, and `@` mentions a thread in any prompt.

### Suggested prompts

The composer offers up to three, based on your live threads and GitHub inbox. A click fills the box and sends nothing. If that replaces text you had typed, `Restore draft` brings it back. While the box is empty, `Tab` accepts the one it shows.

To see what each feature sends to a model, read [Privacy, data, and safety](./privacy-and-security.md#what-the-model-sees).

## Themes

Comb takes its colors from your active T3 Code theme, built-in or custom. That covers panels, charts, the shipping bars, badges, state marks, and the Fleet map. When you switch themes, the map repaints to match. Nothing animates while idle.

This repo includes an example theme, KuroFoam Slate, with dark and light colors:

1. In T3 Code, open **Settings → Appearance** and choose **Create theme**.
2. Import [`examples/themes/kurofoam-slate.json`](../examples/themes/kurofoam-slate.json) from your `comb` folder.
3. If it is not active yet, select it in **Settings → Appearance**.

It includes a little custom CSS, so look at the file first, as with any theme. See T3 Code's [appearance guide](https://github.com/pingdotgg/t3code/blob/main/docs/user/appearance.md) for more on themes.

## Keyboard shortcuts

The Display menu (`G`) lists the queue shortcuts (it omits the Fleet map `T` shortcut and composer shortcuts). These work while no text box, menu, or chat has the keyboard.

| Key | Action |
| --- | --- |
| `Shift+Cmd+U` (macOS), `Ctrl+Shift+U` (elsewhere) | Open or close Comb |
| `J` / `K` | Move through the queue |
| `Enter` | Go into the thread, or open or close a group |
| `O` | Open the full thread |
| `E` | Settle or unsettle |
| `S` | Snooze or wake |
| `P` | Pin or unpin |
| `U` | Mark as read or unread |
| `N` | New thread for where you are |
| `Shift+N` | New thread, choosing the project first |
| `G` | Open the Display menu |
| `V` | Switch between Urgency and Project, or go back to Urgency from Account or Family |
| `/` | Search the queue, the nodes on the Fleet map, or History |
| `T` | Go to the next urgent thread, on the Fleet map |
| `Space` | Focus view, or open or close a group |
| `Esc` | Go back one step |

In the composer:

| Key | Action |
| --- | --- |
| `Enter` | Start the thread and open it |
| `Cmd+Enter` (macOS), `Ctrl+Enter` (elsewhere) | Start the thread in the background |
| `Shift+Enter` | New line |

Next: [GitHub guide](./github-integrations.md) · [Privacy](./privacy-and-security.md) · [Back to README](../README.md)
