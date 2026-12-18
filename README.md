# Workbench

A local mission-control app for one person's workday, after Jack Beh-John's
[Bebop](https://github.com/jbehjohn-sd/bebop). It runs on your Mac at `http://localhost:4646`,
starts at login, and has a sidebar of tabs you can reorder or hide.

It's built in phases. The skeleton came first (server, sidebar, Settings, Keychain secrets, sidebar
lights, keyboard shortcuts and the LaunchAgent), then the tabs:

| Tab | Phase |
| --- | --- |
| Calendar, with meeting warnings | 2 ✅ |
| Slack: mentions, DMs and saved items, through Claude | 2b ✅ |
| Projects and Tasks, with Jira | 3 ✅ |
| Agents: sessions in worktrees, terminal view, finishing with a pull request | 4–7 ✅ |
| Assistant: chats with Claude about code, initiatives and artifacts | 8 ✅ |
| Workbench connector: sessions find and propose tasks, chats start agents | ✅ |
| Plan my day: a headless run lists what needs you, with a schedule | ✅ |
| Wrap up: Jira moves and comments, Slack replies, closing the task, on your click | ✅ |
| Local PR review: sd-code-review in a worktree, drafts, one GitHub review | 9 ✅ |
| Conductor, Bakery | 10 |

The **Calendar**, **Slack**, **Projects**, **Tasks**, **Agents** and **Assistant** tabs
are built: see below. Conductor and Bakery are not.

## Requirements

macOS and Node 24 or newer.

## Run it

```sh
npm install
npm start          # builds the UI, then serves it and the API on http://localhost:4646
npm run open       # opens it as a Chrome app window (⌘1–⌘9 only reach the page there)
```

Development:

```sh
npm run serve      # the server only, without rebuilding the UI
npm run dev:web    # Vite with hot reload on http://localhost:5173 (proxies /api to the server)
npm test           # vitest: shared logic and the API
npm run typecheck
```

Data lives in `~/Library/Application Support/Workbench/workbench.db`, with daily backups next to it
(see [Data and backups](#data-and-backups)). Set `WORKBENCH_DATA_DIR` to use another folder and
`WORKBENCH_PORT` to change the port.

## Start at login

```sh
! ./scripts/install-launch-agent.sh      # in Claude Code; drop the ! in a terminal
```

It builds the UI, writes `~/Library/LaunchAgents/com.cfisher-sd.workbench.plist` pinned to the `node`
you ran it with, starts Workbench, and waits for it to answer. Logs go to `~/Library/Logs/Workbench/`.
Run it again after moving the repo or changing Node versions. `scripts/uninstall-launch-agent.sh`
removes it and keeps your data.

Pressing the logo row (the icon, **Workbench** or its **‹**), or **⌘\**, closes the sidebar: it slides away to nothing, leaving a small **›**
tab at the window's left edge that opens it again (in a meeting warning's colour, flashing red at the
last one, while a warning is due). Workbench remembers which.

A small line of test text sits just above the server button (`TEST_LINE` in
`web/src/components/Sidebar.tsx`); it's there to change often while trying out the work queue, so each
landed change shows in the page. It's hidden when the sidebar is a narrow rail.

The **server button** at the bottom of the sidebar, above Settings, says how the server stands and
restarts it. It reads **Server up 3h 5m** (point at it for the commit it started on). When the server's
code (`server/src` or `shared`, not tests) has changed since it started, it reads **Server: restart**
with a brass pip on its ⏻, and pointing at it says which file changed and when; it's red when the server
isn't answering. It looks every 15 seconds and when the window comes back into focus
(`GET /api/server-status`).

Pressing it restarts the server, and the page reloads once the new one answers. Under the LaunchAgent the
server exits with an error code and the LaunchAgent starts it again. Run any other way (`npm run serve`),
it closes, starts a copy of itself on its own (logging to `server.log` in its data folder), and exits,
so the copy outlives whatever started the first. Agents' terminals keep running either way. Restart
doesn't rebuild the UI: run `npm run build` first after web changes.

It only restarts into code that loads. First it checks that `server/src/index.ts` parses and that the
app and everything it imports load (a syntax error, an enum, a missing import; not type errors). If they
don't, it says where and why and keeps the running server, so a broken change can't leave Workbench, and
your chats, out of reach. The same check runs when the code changes: the button then reads **Server:
code broken** with a red pip, and pointing at it says what's wrong.

While the server is away (a restart, or stopped), a chat's or agent's terminal pane says so and
reattaches by itself once it's back; Claude keeps running in the terminal host meanwhile.

## Calendar

Today and the next 7 days from your primary Google Calendar, read through the Calendar API every 3
minutes (Refresh reads it now). Until you connect it, the tab shows made-up **sample data**, labelled,
which never warns or lights anything. Declined events are struck through, maybe and no-reply ones get
a dashed edge, focus time is blue, and past events fade. Each event has **Join** when it has a video
link, and ↗ to open it in Google Calendar.

The sidebar's notice, under the logo, shows **On now** and **Next up** from live data. The Calendar light
turns green when an accepted meeting starts within 15 minutes.

### Meeting warnings

- The sidebar's notice lights up **10 minutes** (brass) and **2 minutes** (red) before each meeting
  you've accepted (your own events count), then shows **On now** (green) for 5 minutes after it starts,
  with a countdown. It stays until you act on it; nothing floats over the page. Maybe, no reply,
  declined and all-day events never warn. In a narrow window it shrinks to its colour, Join and ✕.
- **Join** opens the meeting and acknowledges it: that warning and the meeting's later ones go.
  **Snooze** hides it for a minute, then it (and its sound) come back. ✕ dismisses that level
  only, so dismissing the 10-minute warning still lets the 2-minute one through.
- The server also sends a silent macOS notification and plays an alert sound with `afplay`, so you
  get them with no Workbench window open. One sound per moment, however many meetings start together.
  macOS lists the notifications under **Script Editor** in System Settings → Notifications. Turn them
  (or the sound) off in Settings → Meetings.
- **Quiet hours:** by default, meetings that start outside Mon–Fri 8 am–7 pm, or during out-of-office
  time, warn on screen only, with no sound or notification.
- Settings → **Meetings** sets the minutes, notifications, the two sounds (macOS's own), the volume
  and quiet hours, and has **Play** buttons and **Send a test warning**.
- What has warned, been dismissed or snoozed is kept in the database, so a restart doesn't
  warn twice.

### Google Calendar setup

One-time setup in Google Cloud, then two clicks in Workbench. The Calendar API is free.

1. **Create a project inside your company's organization.** In the
   [Google Cloud console](https://console.cloud.google.com), pick your Workspace organization in the
   project picker and create a project (say, "Workbench"). Avoid "No organization": such a project can
   only be External, and an External app in testing loses its sign-in every 7 days.
2. **Set up Google Auth Platform.** Open [Google Auth Platform](https://console.cloud.google.com/auth/overview)
   and click **Get started**. Name the app "Workbench", pick your email as the support email, set
   **Audience** to **Internal**, add your contact email, and create it. If **Internal** is missing or
   greyed out, the project isn't inside your organization.
3. **Enable the [Google Calendar API](https://console.cloud.google.com/apis/library/calendar-json.googleapis.com)**
   for the project.
4. **Create a Desktop app client.** Under [Clients](https://console.cloud.google.com/auth/clients),
   click **Create client**, choose **Desktop app**, name it "Workbench" and create it. **Download the
   JSON** from the dialog straight away; Google may not show the secret again.
5. **Import it.** Workbench → Settings → Integrations → Google Calendar → **Import client file**, and
   pick the JSON. The client goes into the Keychain, so delete the downloaded file afterwards.
6. **Sign in.** Click **Sign in with Google**. Google's consent page opens in a new tab and asks for
   read-only calendar access. When it says "Signed in to Google", come back and click **Test**.

How it works and what can go wrong:

- Sign-in is Google's loopback flow for installed apps, with PKCE and a one-time `state`. Google sends
  the browser back to `http://127.0.0.1:4646/oauth/google/callback`.
- Workbench asks for `calendar.readonly` with offline access, keeps the refresh token in the Keychain
  and renews access tokens in memory. It reads your primary calendar from yesterday through the next 8
  days. Cancelled and working-location entries are dropped.
- **"Sign in again"**: Google rejected the stored sign-in, for example after you revoked access.
- **`admin_policy_enforced` or `access_denied`**: your Workspace admin blocks apps they haven't
  approved. Ask them to allow the OAuth client.
- Rate limits back off: Workbench waits as long as Google asks, or doubles its wait.
- **Sign out** revokes the token at Google and deletes it. **Remove client** deletes the client too.

## Slack

Mentions and DMs from the last 48 hours, and your saved items. Turn it on in Settings → Integrations →
Slack (it's off until you do; **Test Slack** checks the connection and learns your Slack user id).

- **How it reads Slack:** Workbench runs Claude headless (`claude -p`) with your claude.ai Slack
  connector, so it keeps no Slack token. Each read is two runs at once: one lists mentions, DMs and
  saved items; the other only lists links to what you wrote. Every run is locked down:
  `--permission-mode dontAsk` with only Slack's read tools allowed (search, read channel and thread,
  user profiles), every Slack
  tool that writes and the built-in file, shell and web tools hidden outright, in Workbench's data
  folder, with a JSON schema for the answer (checked again by Workbench: links must be Slack's), and
  `--no-session-persistence`. It reads every 30 minutes while on (5–120 in Settings; Haiku by default)
  and on **Refresh**. The tab shows when it last read and how long and how much it took.
- **What Workbench decides, not the model:** the channel, timestamp and thread of every message come
  from its Slack link. Anything in a DM conversation counts as a DM, one per conversation (the newest);
  your own messages are dropped.
- **Handled:** the connector can't see what you've read or your reactions, so Workbench works it out
  from what you wrote. A DM is handled once you wrote anything later in it; a mention once you replied in
  its thread. For one you answered with an emoji or elsewhere, press **Done** (undo with **Not done**).
  Handled ones fold into a closed **Handled** group.
- **Lights and briefing:** mentions and DMs you haven't handled light the Slack tab, and go in the
  Assistant's morning briefing. **Add as task** makes a task linked to the message; **Work on this**
  makes that task and opens a new agent session for it, which reads the thread first.
- The last read is kept in the database, so a restart shows it at once.
- **Open in the app:** give your workspace id (the `T…` in `app.slack.com/client/T…/` when Slack is open
  in a browser) in Settings → Integrations → Slack, and Slack links on the Slack tab and the day plan
  open the Slack app directly (`slack://channel?team=…&id=…&message=…`) instead of a browser tab.
  Without it they stay web links.

## Projects and Tasks

Four kinds of item. **Projects**, **initiatives** and **threads** are folders; **tasks** are short-term
to-dos. You don't pick a folder item's kind: it follows from where it sits. A folder at the top is a
project; a folder holding other folder items is an initiative; any other is a thread (a piece of work on
its way from idea to done). So adding something inside a thread, or dragging one into it, makes it an
initiative, and an initiative whose last item moves out is a thread again, keeping its files, artifacts
and Jira tickets. Any of them can hold tasks.

### The projects folder

Projects, initiatives and threads are folders in the projects folder, `~/Workbench` (set
`WORKBENCH_PROJECTS_DIR` to move it; Settings → General shows where it is):

```
~/Workbench/
  Snap/                     about.md
    Draft-swap/             about.md
      Pick-the-UI/          about.md, tasks.md, plus anything else: notes.md, plan.md, mockups/…
```

Each folder item's own file, `about.md` (an older `project.md`, `initiative.md`, `thread.md` or
`entry.md` is renamed to it when it's read), holds its fields as YAML frontmatter
(`id`, `title`, `status`, `stage` (how far it's opened: `exploration` or `execution`), `importance`, `pin`, `links` of `jira:`, `session:` or
`url:` + `label:`, and so on) and its notes as the body. The id lives in the file, so renaming or moving
a folder in Finder keeps the item. Workbench watches the folder: edit a file, add a file, or make a
folder with an `about.md` and it shows up straight away. A folder without one isn't an item: it's
just a folder of its item's files. A folder is named after its item's title with hyphens for spaces (`Draft-swap`; a clash
gets `-2`), and an older folder with spaces in its name is renamed that way the next time Workbench saves.
Renaming an item renames its folder; moving it moves the folder with everything inside. Deleting one moves its folder
(and everything in it) to `~/Workbench/.trash`, and its tasks move up to what held it.
Tracked tasks (below), and every item's history and flags, stay in the database.

**Artifacts** are what a chat (or you) made somewhere else: a published claude.ai artifact, a Google
Doc, a Confluence page. Each has a record in its project's, thread's or initiative's `artifacts/` folder, one
markdown file apiece: frontmatter with `title` and `url`, then a line or two on what it is. When a
project's, thread's or initiative's chat publishes a claude.ai artifact, Workbench writes its record itself, from
the publish tool's answer (through the chat's PostToolUse hook): `artifacts/<title>.md`, once per link,
retitled if it's republished under a new name. The chat is told to add the line on what it is, to
record anything it makes elsewhere (a Google Doc, say) itself, and not to keep a copy of the page. Workbench lists them in a thread's **Documentation**, an initiative's **Artifacts** and a project's **Links**, each
its title (opening its link) and that line. Pointing at Documentation's header shows 📂, which opens the thread's folder in Finder. `artifacts/` is never read as an item, nor are its records
listed as files.
A web link added to a thread or initiative (**+** on Documentation's header opens a dialog: the link, and
a name if you like), or to a project (**Add a link** under its Links) becomes one of its artifacts too, named from its address if you gave no name. A
Jira ticket's link is named by its key, and shows the ticket's summary, with its key, status and
assignee under it: Workbench fetches tickets that artifacts point at with the others (without linking
them, so they don't close anything). Each other artifact shows the line on what it is, or else its site
and when it was recorded; × on one sends its record to `.trash` in the projects folder.

**Simple tasks** (reminders, to-dos) are a folder's `tasks.md`: one per line, `- [ ] text`, ticked as
`- [x] text`, nothing else on the line (no dates, links or Jira). A project, initiative or thread lists
them in its inspector, in the file's order: tick one, double-click to reword it, × to remove it, or add
one at the bottom with Enter. Its header, like a stage's, folds it and shows how many are done of how many. Anything else in the file (headings, prose) is left alone; Workbench changes only the
line it means, and refuses (asking you to look again) if that line changed underneath it. Edit the file
yourself or let a chat do it: it's told that's where its tasks go. `tasks.md` isn't one of a thread's
files, so it doesn't move a thread along.

### Projects

- **The Projects tab** shows a panel per project, each with its open initiatives and
  its threads and initiatives by stage (parents too), the most recently active first. The dashed **+** panel
  asks for a name and makes a new project. Open projects are also listed under the tab in the sidebar.
- **A project** (its panel, or its name in the sidebar) opens as two panels under a header,
  each scrolling on its own above a faint footer naming it.
  Drag the divider between them to size the explorer (at least 200px; arrow keys move it too, and a
  double-click resets it); the width is kept.
  - **The explorer**, on the left, is laid out like its folder, starting at the project's initiatives (the project itself is the breadcrumb above, which opens it in the inspector): its initiatives, their
    sub-initiatives and threads (at each level in the order you put them, initiatives and threads
    mixed, kept as `order:` in each `about.md`; nothing moves as you work), and each thread's
    files (▸ unfolds them). Rows carry no icons. At a row's right end, small rounded counts show what's left: grey for
    unticked tasks, green for work items not done (point at one for what it is), then its agent light. A row's stage (violet parent, grey concept, blue documentation, green work) is
    named when you point at it. An initiative looks like a thread: it is one, holding others.
    Its stage follows the same rules from its own work, and until it has any it's a **Parent** rather
    than a concept. Its needle-and-thread icon, in its stage's colour, shows in the inspector and
    breadcrumbs. Nothing gets a generated colour or pattern: everything uses the standard palette, and a project's box icon is a soft off-white.
    **Right-click** a row (or press the menu key on it) for its actions: **New thread inside…** asks
    only for a name and makes a folder item inside it (on a thread, saying the thread becomes an
    initiative), and selects it; **Open in Finder**; **Rename…**; **Delete…** (with the usual confirm;
    you stay where you are unless what you were looking at went with it). Right-click the empty space
    below the rows for **New thread…** at the project's top level, or **Open project in Finder**; an empty
    project shows **+ New thread** there too.
    **Drag** an initiative or thread onto another row: onto its top quarter to put it just before, its
    bottom quarter just after (a line shows where), or its middle to put it inside (the row lights up),
    which turns a thread into an initiative. To move one up to the project's top level, drop it before or after a top-level row. Its folder moves too,
    nothing moves into itself, and the row that took it unfolds.
  - **The inspector**, on the right, shows what you select (its name is the last breadcrumb, which
    which you right-click to rename it in a dialog). A **project** shows its description (saved when you leave the
    box), its **Tasks** (its `tasks.md`), its **Children** (press one to go there) and an add box (a
    name, then Enter, makes a folder item inside it), then its links if it has any. There's no details
    section: an initiative's **Importance** sits in the row at the top, and the footer holds the
    **History** tab, which opens a panel above it listing what happened to the item, newest first (it
    stays open or closed as you move between items). (Start session, Chat, Wrap up, Mark done and Drop
    stay on the Tasks tab's details, not here.)
    A **thread or initiative** shows its tasks first (a reminder belongs to no one stage), then its
    stages, each folded to its name and a count except the stage it's in now, which is open (Concept and
    Parent in their colour; Documentation and Work plain, uncoloured). **Concept** holds its description, in sections: the first has no name; pointing at Concept's
    header shows **+**, which asks for a name and adds a section (a header and its own text) at the
    end. Pressing a section's header (anywhere but its buttons) folds or unfolds it on its own, and
    Workbench remembers which you folded on each item. Pointing at the header shows ✎ to rename it in place (Enter keeps it, Escape doesn't)
    and a bin to delete it, after asking. In `about.md` each section is a `## Name` heading in the body,
    and the first is the text before any; a chat's `##` headings show up as sections too. Text is saved
    when you leave its box. An initiative's **Children** come next (always unfolded,
    in violet and marked when it's a parent, with the add box). **Documentation** (the exploration stage: its artifacts, web links
    included, **+** on its header adding one in a dialog, and its files, newest first, a markdown file by its first
    heading with its name and when it changed under it) is always there; **Work** (its work items, below) is, while an open one has none, a single dashed
    **Define the work**. Pressing it opens a form for the first work item: what the work is, a brief for
    its agent and, in a Jira project, its Jira ticket (a key or link), which it needs before **Okay, start
    work** lights (the line can be left blank to follow the ticket's summary). Starting makes the work item
    ready to go (entering it is enough to get going: the work queue may start its agent) and opens it, with
    **Start agent**. What you type is kept as you type (in this browser, per thread), so **Not now** or
    going elsewhere and coming back finds it, with the form open; **Clear** empties it. In a Jira project
    with no ticket yet, **No ticket yet? Keep it as a draft** makes it a draft work item instead, whose
    inspector creates the ticket. In a project with no Jira, **Quick start work** sits beside it and skips
    the form: the concept itself (its title, and its description as the brief) becomes the work item, ready
    to go, and opens. There's no Explore or Work button. How far it's opened is kept as `stage:` (`exploration` or
    `execution`) in its `about.md`. A stage also shows by itself once it has what it holds: a chat, an
    artifact or a file puts it in documentation, a ticket opens work. A description alone doesn't: that's the
    concept.
    **Work items** are the Jira tickets that carry a thread or initiative out, as many as it needs, each
    with its own agent. **+** on Work's header asks for a ticket's key or link (or press **Create
    ticket**); any ticket linked to a thread or initiative, by you, a chat or Jira's auto-sort, becomes one.
    Each is a tracked task under it holding the ticket, named after the ticket's summary; there's no
    folder for it (its agent works in a worktree of your repo, not the projects folder), and no work
    item without a ticket, except a draft waiting for its own (see Writing the work, below; a to-do without one belongs in Tasks). Work shows them as cards in
    buckets by the ticket's status in Jira: **To do**, **Ready to go** (still To do in Jira, but marked
    ready to go: see Writing the work, below), **In progress**, **Ready for QA** (an in-progress
    status naming QA or testing, such as Ready for QA, In QA or Testing), **Done**. Jira decides the bucket
    (moving a card between buckets would change the ticket, so that's done in Jira); drag a card up or
    down within its bucket to put them in your order (a line shows where). Each card shows the summary,
    then its type as an icon (a **Bug** is a red bug; its name on hover; as in the inspector and the Jira inbox), key · status ·
    assignee (and its PR), with a dot for what its agent is doing, and lifts when you
    point at it; **Go** on a To do card marks it ready to go without opening it (a Ready to go card's
    **Ready** takes it back); × takes one off (the ticket stays in Jira). While a thread has only one work item there are no buckets: Work is that work item itself, shown whole in the thread's inspector as one panel. Its head says where it stands (its key or Work item, its bucket's name and colour down the panel's edge, and what its agent is doing, in words), with **Open it** (**Open its agent** once it has one, to have its agent beside it) and ×; under it is everything its own inspector shows: its ticket (or, in a project that tracks its own, To do / Ready to go / In progress / Done; a draft's Create ticket), Ready to go, its pull requests while in review or QA, clarifications, the brief to edit, and its agent's branch, PR, Push and Move to. **+ Add another work item** at its foot names a second one (in a Jira project it offers Create ticket, Draft a work item and Add a Jira ticket); a second work item brings the buckets back. Pressing one opens it in the inspector (the
    breadcrumbs end in its key; Escape goes back to the thread): its ticket, a note for the agent, and the
    agent's branch and PR. While the ticket is in review (a status naming review or PR, such as Ready For
    Review or In PR) or in QA, a panel under the ticket links its pull requests: found on GitHub with `gh`
    by the key in their title or branch (asked once per repo, kept two minutes; **Refresh** asks again),
    plus its agent's own, open ones first, each with its state. Workbench also writes two things into a work
    item's ticket by itself, without asking: **clarifications** and **pull requests**. When its agent has
    to ask what the ticket wants (its requirements or acceptance criteria, not how to build it), it records
    the question and your answer with the connector's `record_clarification` tool (its first prompt asks it
    to); when its turn ends, that turn's go to the ticket as one comment ("Clarified while building", each
    as Q and A), since they show where the ticket wasn't clear. They're listed under **Clarifications** in
    the inspector, with whether each is on the ticket yet (one that fails is tried again at the next turn's
    end, and anything left posts when Workbench starts). Its pull requests go at the top of the ticket's
    description, in a `Pull requests:` line Workbench keeps (a second is added to the same line): as soon
    as its agent runs `gh pr create`, when the PR check finds one, or when the ticket's PR panel does.
    Only that line is written; the rest of the description is left as it is, a PR the description already
    links isn't added, and each is added once, so one you take out by hand stays out. Closed PRs aren't
    added. Under its agent's branch, **Push & open PR** (asks first) pushes the branch and opens its pull
    request, titled and described from the ticket and its commits as the Changes panel drafts it (a
    draft if you tick it), then does Jira's part at once: the PR goes into the description as above, and
    the ticket moves to **Ready For Review** (or the nearest review status Jira offers) unless Jira says
    it's already in review, QA or done. It says what happened to each; a Jira step that fails doesn't
    undo the PR. With a PR already open the button is **Push**, sending new commits. The agent panel has **Start agent**: a large card for each place the agent could work, two across,
    each with its own Start. **Directly in <checkout>** (cube, cube2: each repo with a Unity project)
    and **New worktree from <repo>** (the same repos; with none, each repo that makes worktrees). Each
    card says whether that folder is a sparse checkout (and what it holds or leaves out, from git's
    sparse-checkout list) or full, whether Unity can open it (and, for a checkout, whether it's open now),
    what the checkout is on now and that its changes are stashed first, and a checkout another agent
    works in says so (its ticket links to that work item). Opening it asks right then whether that agent is done (its PR from GitHub, its
    ticket from Jira) and frees the checkout if it is; if not, **Park <ticket>'s agent and start here**
    (asks first) parks it, closing its Claude (the conversation is saved), and starts this one there.
    **Done** means its PR is merged or closed, or its ticket is in Ready for QA (or done). An agent
    working in a checkout leaves it by itself when it *becomes* done there (so one moved in on purpose to
    fix a ticket already in QA keeps it, until its PR merges), once its Claude is closed; at startup any
    already done leave. Leaving or parking touches nothing in the checkout: it stays on that branch, and
    the next agent started there switches it to its own (stashing changes first). A parked agent keeps
    its branch, commits, PR and conversation, with no folder: **Resume** makes it a worktree on its
    branch first (letting go of the branch in the checkout if it's still out there, detached at the same
    commit, so no files change), and **Move to <checkout>** puts it back in one. **park it** beside
    "works directly in" on a ticket does the same by hand; work not yet committed there stops either.
    Closing Claude hangs it up as closing its window would, and tells it to quit if it's still there
    a few seconds later (it saves as it goes). Each terminal remembers the folder it started in: while
    an agent that left a checkout still has its Claude running there, nothing else starts or moves in,
    and the card says so, with **Close <ticket> Claude**. The last choice you started with is marked, and its
    button lit. The cards are the project's environments; a project with none says so. Starting makes a Claude Code session on a branch of its own
    (in a worktree, so a thread's tickets can all run at once without touching each other), prompted with the ticket, the thread's description, where its folder
    is, its artifacts, and its other tickets (to keep to this one). Starting it also moves the ticket to **In Progress** in Jira if it's still To Do (Workbench does that itself, not the agent; a ticket already further along is left alone, and if Jira has no such move it says so under the terminal). **More choices** opens the Agents
    tab's form for a branch or folders of your own. Directly in a checkout, the agent works on its branch in
    that checkout itself, not a worktree, so it can check its work in the Unity Editor you have open
    there (its standing rules tell it to stay on its branch, use Unity's `unity` CLI or a Unity MCP server
    to check prefab and component changes, and not stash or switch branches). The checkout's own changes
    are stashed first; only one agent works in a checkout at a time; and finishing or removing the agent
    never removes the checkout. An agent already in a worktree can **move** there with **Move to
    <checkout>** in its inspector (one button per repo with a Unity project, under its branch; shown only
    while it's in a worktree). It asks first, and needs Claude closed and the worktree's work committed
    (otherwise it says which files aren't). Then the worktree goes (the branch stays), the checkout's own
    changes are stashed and it's switched to the branch (fetched from the worktree's repo when it's
    another clone), the conversation comes along, so Resume carries on there (Claude starts in the
    checkout, and its rules tell it the old worktree is gone), and Unity opens on it (the editor version
    the project asks for, from Unity Hub; if Unity already has it open, it's brought forward: refresh it
    to pick up the change), with the server solution in Rider if the checkout has one. That
    environment's card then shows under the buttons, compact as on the Environments tab (what it's on,
    marked when it's the agent's branch; its server and Unity, with their buttons), until you **Hide** it
    from its footer (only the card goes: nothing stops; **Show <checkout>'s environment** brings it
    back; which one is remembered per agent). The Move buttons go once its PR is merged. Until you've chosen one, the checkout the agent works
    in, or one that has its branch checked out, shows by itself. A thread or initiative closes once all its work
    items' tickets are done in Jira. Tickets linked straight on a thread by an older Workbench moved to
    work items when it started.
    Other tracked tasks (from the Tasks tab) aren't shown in the inspector for now; they're kept, and
    still on the Tasks tab.
    **Delete**, at the right of its footer (beside **Reopen** once it's closed), asks first, saying what goes with it: a folder item's folder
    goes to `.trash` in the projects folder with everything in it, and its tasks move up to what held it
    (or to Tasks). Afterwards what held it is selected.
    Its folder is the 📂 on its explorer row, and where it sits is changed by dragging, so neither shows
    there. A project has no
    importance (that belongs to its initiatives). Projects, initiatives and threads have no dates: only
    a tracked task has a due date.
    Selecting a file (in the explorer or its details) shows the file's text; ← goes back to its thread.
    It reads again when the folder changes.
  - **The agent**, a third panel, comes with a selected project, thread or initiative (with its own divider; the
    inspector's width is kept too, the same for all three). Each has one chat with Claude, in its folder. Until it starts, the
    panel is a dashed space: **Chat** for a thread (which then moves to documentation), **Plan** for an
    initiative, **Talk it over** for a project (about it as a whole: where it stands, what's in it and
    what's next; new work it turns up goes inside the project). From then on it's that chat's terminal, with Close, Resume and ⤢ to open it on
    the Assistant tab, where it's listed like any chat (Esc in the terminal interrupts Claude). Claude is told to save what's worth keeping in
    the folder, keep the description (the body of `about.md`) current, and make new
    items with the connector's `add_item` (without asking). A thread's chat
    explores that one line of work in depth; an initiative's plans: where it stands, what's missing and
    how it splits into threads, reading its threads' folders but leaving the digging to their own chats.
    These rules aren't only in the chat's first message: Workbench gives them to Claude Code afresh as an
    extra system prompt (`--append-system-prompt`) each time the chat starts or resumes, so an old
    conversation picks up new rules and knows its folder as it is now.
    A chat follows its item's folder: if the folder was renamed or moved since it last ran, Resume moves
    it there first, with its conversation (Claude Code files conversations by folder, in
    `~/.claude/projects`).
    In the explorer, a row with a chat has a light for it: **red, pulsing** when it needs you (a
    permission or a question), **green** when it's finished its turn, **brass, breathing** while it
    works, grey at the prompt, a hollow ring when it isn't running. A folded row shows a ring in the
    colour of the most pressing running chat under it.
  Selecting something puts it in the address, so the breadcrumbs follow it and a link to it works.
- **Threads** move through three stages, worked out from what they have: **Concept** (just an idea),
  **Documentation** (a chat or session about it, an artifact, or any other file in its folder; `exploration` in its files) and **Work**
  (its Jira tickets): reached by having what the stage holds (its first work item, defined with **Define the work** or written by its chat). **Chat** on a thread (or project or initiative) runs Claude in
  its folder, told to save what's worth keeping there as markdown and to record any artifact it publishes, which moves it into exploration.
- **Breadcrumbs** are the bar at the top of Projects and a project: chevron-shaped tags, the last one (where you are, standing in for the title) running to the right edge: **Projects › the project ›
  each initiative (and thread) down to what's selected**. Press one to go there; Escape goes up one. Right-click a project, initiative or thread crumb for **Rename…**.
- **Tasks** (the tab; tracked tasks, in the database, with dates, Jira tickets and links) are short-term: tasks not under anything, grouped **Due now** (today or overdue),
  **Upcoming** and **No date** (your order, ↑ ↓), plus what you finished or dropped in the last 2 weeks.
  A task under an initiative or thread lives on Projects, and shows on Tasks too only when it's due
  today or overdue, or Jira reopened it; then it names what it's under (click to open it there).

Any item can link to **any number** of Jira tickets (a key like `SNAP-123` or a Jira link), web links,
and agent sessions. Open an item to edit its description (its notes), title, due date and where it sits, add or remove
links, mark it done or dropped, change what kind it is (where it sits and what it holds allow), or
delete it. Each item keeps a short history.

The Tasks light turns green for tasks due today or overdue, for new tickets in the Jira inbox, and for
tasks Jira reopened. The Projects light turns green for projects, initiatives and threads Jira reopened.

### Project setup

Each project says how its work is done, in its `about.md` (and **Setup** at the bottom of its
inspector):

```yaml
tickets: none          # its work items are its own, not Jira tickets (left out: Jira)
icon: icon.png         # its icon: an image at the top of its folder (left out: the box)
```

A project's **icon** shows wherever its box would: on the Projects page, in breadcrumbs and in its
inspector. **Icon → Choose an image…** in its Setup takes a PNG, JPEG, GIF, WebP or SVG (2 MB at most),
writes it into the project's folder as `icon.<ext>` and names it in `about.md`; **Remove** deletes it
and brings the box back. Any other image file at the top of the folder can be named by hand.

### Project environments

Where a project's agents work is its **environments**, kept in `environments.md` in the project's
folder (edit it there, or with **Environments → Edit them** in its Setup, which opens a dialog to add,
change and remove them). Workbench's checkouts are built from every project's file: nothing about them
is in Settings any more.

```yaml
---
queue: true                      # this project's work queue is on (left out: off)
environments:
  - id: cube                     # how agents and the Environments tab name it; kept once it's saved
    type: unity                  # a Unity checkout
    path: /Users/me/code/cube
    unity: CubeUnity             # the Unity project in it
    server: Backend/CubeBackend.sln   # the server's solution, run here and opened in Rider
    prefix: me/                  # put before every branch name (base: main, left out)
  - id: workbench
    type: web                    # a web app's checkout
    path: /Users/me/code/workbench
    url: http://localhost:4646   # its address, up or not answering on its card
    test: npm test               # how its tests run
  - id: cube2-worktrees
    type: worktrees              # a worktree factory
    from: cube2                  # the project's checkout it makes worktrees of
    limit: 4                     # how many may exist at once
    sparse: [Backend, Tools]     # only these folders (left out: the whole repo)
    presets:
      - name: Backend
        dirs: [Backend, SharedDlls]
  - id: workbench-worktrees
    type: worktrees
    from: workbench
    limit: 3
    land: true                   # its work items' agents land their own work on main, then finish
    setup: npm ci                # run in each new worktree before Claude starts
    queue: true                  # the work queue may start work items here (left out: it may not)
---
Notes, if you like.
```

- **The type decides how it behaves** (it isn't a setting). A **Unity checkout** is one you open in
  Unity: an agent there gets a branch of its own (the checkout's changes stashed first) and can use the
  Unity tools; its card has Unity, the server and lingering changes. A **web app**'s checkout keeps its
  branch: an agent there works on `main` as it is, nothing stashed, and when it's parked or done it just
  ends its turn there (`main` can't be out twice, so there's no worktree to park it in); **Move to
  <checkout>** brings it back. Both take one agent at a time.
- **A worktree factory** makes a worktree of one of the project's checkouts for each agent, on a branch
  of its own, and the worktree goes when its work is done. It's never opened in Unity, and its agent is
  told not to use the Unity tools. Its **limit** is a guard rail: once that many worktrees of it exist,
  Start in a worktree (and Resume of a parked agent) is refused until one is removed. A checkout has at
  most one factory. Its **setup** (like `npm ci`) runs in each new worktree before Claude starts.
- **A factory that lands its work** (`land: true`, "When done" in the editor) is for work items you
  fire and forget. A work item's agent there doesn't tell you a plan and wait: it does the work, rebases
  on origin's base, runs the checkout's `test` command, pushes to the base (`git push origin HEAD:main`),
  and calls `finish_work`. That checks nothing on its branch is missing from origin's base and nothing
  is left uncommitted (else it says what and changes nothing), marks the work item done, fast-forwards
  the checkout when it's on the base and git can do it without touching anyone's edits (rebuilding the
  page when that's Workbench's own checkout and the page's code changed, so a reload shows it), then closes the
  session and removes the worktree and branch. If the tests won't pass it doesn't push; it stops and says
  why, and the work item stays in progress. Your chats in the checkout never hold it up, and several
  work items run side by side, up to the limit. Without `land`, a work item's agent still starts
  unattended, commits on its branch, and says when it's done.
- **A checkout belongs to one project.** Saving one another project has (by folder or id) is refused,
  as is taking away or moving a checkout an agent still has. A file edited by hand that claims another
  project's checkout loses it to the project listed first.
- **A project with none** can't start an agent (its Start agent says so, with **Add an environment**);
  its threads still chat, each in its own folder.
- **In the project's inspector**, each environment is a panel saying how it stands now (its branch, the agent there, Unity, the server or app, its last tests; a factory's worktrees against its limit), and pressing one opens it in the inspector in place of the project (‹ goes back): how it's set up, with **Edit**, the agent working in it, and its card as on the Environments tab; a factory's, a tile for each worktree it has made (its agent, linked to its work item; whether Claude is running; its branch and changes; its PR; its server and tests, with its card a press away), against its limit.
- **Its first checkout is where its code is:** a thread's chat runs there, with the thread's folder added.
- **Moving in from Settings:** a Workbench that had checkouts in Settings → Agents moves them, once, into
  the project their agents' work was in (Workbench's own checkout into a new **Workbench** project, as a
  web app at its own address, with its own work items), then forgets them there. Settings → Agents now
  just lists the checkouts, by project.

With `tickets: none`, a thread's work items are its own, not Jira tickets: **+** on Work's header
names one (a tracked task under it), its card shows where it stands, and its inspector has **To do**,
**In progress** and **Done** in place of the ticket. Its agent starts from its title, note and the
thread; nothing goes to Jira, and Done frees the checkout its agent works in once its Claude is
closed, as a ticket reaching QA does. Where agents stay on the checkout's branch, there's no **Push &
open PR**: the agent commits (and pushes) as the repo's own instructions say.

A work item's **Start agent** shows a card to work directly in each of the project's checkouts, and
one for a new worktree from each worktree factory, saying how many of its limit are in use.

### Writing the work, and the work queue

Explain what you want in a thread's (or initiative's) chat, let it explore and write up what you
decide (notes, plans, artifacts), then have it write the **work items** that carry it out. A chat
writes the work in its own item and everything inside it: a project's chat can shape the whole project
from the top, making threads (`add_item`), renaming them or rewriting their descriptions
(`update_item`), and writing and readying their work items (`add_work_item` with the thread's
`parentId`, then `mark_ready`). An initiative's chat can do the same for the threads inside it.

- **The chat writes them** with the connector's `add_work_item`: a title and a **brief**, markdown its
  agent starts from (the goal, what was decided and why, the approach, which of the thread's files and
  artifacts to read, what's out of scope, and how to know it's done). `update_work_item` revises one as
  the conversation goes on. Both run without asking, and only on work items in the chat's scope. Its rules
  (a **Work items** section in its system prompt) say when and how, and list the ones in its scope. Writing the
  first opens that thread's Work stage. The brief is the work item's **Brief for its agent** in the
  inspector, where you can edit it too.
- **In a Jira project they start as drafts:** a work item with no ticket yet (a dashed card, "Draft: no
  ticket yet"). Its inspector has **Create ticket** (the usual dialog, summary and description from its
  title and brief), or the chat creates it with `create_ticket` when you tell it to; Claude Code asks
  you every time. Either way the ticket is linked and the card becomes an ordinary ticket card. You can
  draft one yourself too: **Draft a work item** under Work. A thread doesn't close from Jira while a
  draft is still open. In a project with `tickets: none` there are no drafts: the work item is its own.
- **It's marked ready to go** when its brief (and, in a Jira project, its ticket) is right: by you,
  with **Go** on its card in Work (no need to open it; a ready card's **Ready** takes it back to To do),
  **Ready to go** among an own work item's stages or the **Ready to go** tick under a ticket, or by
  the chat with `mark_ready` when you ask it to, which Claude Code asks you to confirm every time (ready
  is what lets the queue start an agent unattended). A draft can't be ready. A ready card sits in Work's **Ready to go** bucket (brass), between To do and In progress, with a brass edge. Starting
  its agent, however it starts, moves it to In progress.
- **Each project has its own work queue.** It's on with `queue: true` at the top of the project's
  `environments.md` (or **Work queue on** in its environments dialog; off by default, since it spends
  money unattended), and it uses only the environments marked `queue: true` there (**Used by the work
  queue** on each in the dialog), in the file's order. While it's on, it starts the project's ready work
  items with no agent yet, in your order, each in the first of those environments that's free: it looks
  shortly after anything changes and every half minute. A worktree factory is free while it's under its
  limit (each item gets a new worktree). A checkout is free while no agent works there, no Claude that
  left it is still open there, and nothing is left uncommitted there (the queue never stashes or works
  on top of your changes), so a checkout your chats edit is better left out, and a factory that lands
  its work opted in instead. An item whose project's queue is off, or that has no environment opted in,
  says so where it waits. Switching a queue on doesn't pick an environment for it, and Workbench
  doesn't tick one for you: a queue that's on with no environment it can use (one of the project's own,
  and a checkout used in place or a factory that makes worktrees; `usablePlaces` in `shared/queue.ts`)
  can never start anything, so it shows a big red pip wherever the queue shows (the Work queue button,
  the inspector's Work queue panel, the queue view and the Agents tab's card) with a line saying it has
  nothing to start work in and to tick **Used by the work queue** on an environment. Off, it shows none. A start does what Start agent does, moving a To Do ticket to In Progress. One
  that fails says why and isn't tried again for ten minutes, or until the work item changes. The
  decision is `shared/queue.ts`; the page and the server use the same one. `GET /api/queue` gives each
  project's queue (on or off, the environments it uses, failed starts, and its recent starts since
  Workbench started); `PUT /api/queue/<projectId>` with `{ "on": true }` switches it, in the file.
- **A project's queue, in its inspector.** Beside the project's environment panels, a **Work queue**
  panel shows whether it's on, how many work items are ready, how many agents work in the environments
  it uses, and which those are. Pressing it opens the **queue view** in the inspector pane, in place of
  the project's own (‹ back, or Escape, returns to it). The view has the queue's on/off switch; each
  environment it uses, free or what holds it (an agent, linked to its work item; N uncommitted changes;
  a factory at its limit), each opening that environment; the ready items in your order, each with where
  it would start or why it waits (the same `planQueue` answer the server acts on); starts that failed,
  with why; and what it started lately (item, where, when). With no environment opted in, it says how
  to tick one. It follows the queue as it changes, and items and agents as they do. Its address is
  `#/projects/<projectId>/queue`.
- **The Work queue button** sits at the right end of the crumb bar on any page inside a project, apart
  from the crumbs (not on the Projects list or under No project): "Work queue", with the number ready
  when any is, and a green pip while the queue is on (a big red one while it's on with no environment
  it can use). It opens the project with its queue view; pressed
  again, it goes back to the project.
- **The Work queue card** (top of the Agents tab, while anything is ready or any queue is on) lists the
  ready work items by project, each project with whether its queue is on and a link to its queue view,
  and each item with where it's starting or why it waits.

### Jira

Jira is a feed into Projects and Tasks, not a place to work. Workbench reads Jira, and changes a
ticket only from a wrap-up step you press (a status move or a comment; see Assistant → Wrap up).

- **Connect:** Settings → Integrations → Jira. Give the site (default `https://seconddinner.atlassian.net`),
  the email you sign in with and an API token from
  [id.atlassian.com → Security → API tokens](https://id.atlassian.com/manage-profile/security/api-tokens).
  The token goes in the Keychain (account `atlassian-token`) and is never sent back to the page.
  **Test** checks it, **Disconnect** deletes it.
- **Sync:** every 3 minutes Workbench fetches the tickets assigned to you that aren't done, plus every
  ticket an item links. **Sync Jira** at the top of Tasks (or **Sync now** in Settings) fetches now; next to
  it is when it last synced, or that the sync failed. It keeps them in the database, so it can still spot a reopen that happened while
  Workbench was off.
- **Inbox:** at the top of Tasks, a ticket assigned to you that no item links yet waits for you. You
  can add it as a task (on its own or under an initiative), add it as an initiative, add it to an
  existing item, or dismiss it. A dismissed ticket comes back only if it leaves your queue and then
  returns.
- **Auto-sort:** the button on the inbox suggests a home for every ticket from Jira's hierarchy
  (Initiative → Epic → Story → Sub-task), with the reason; accept each or **Accept all**, or skip one to
  file it yourself. Going up from the ticket, the first parent that's on one of your open items decides:
  on a project, initiative or thread, it becomes a task inside it (a folder item, if it's an epic); on a
  task, it's added to that task. A new sub-task whose parent is also new joins whatever the parent
  becomes. With nothing above it on an item, tickets sharing an epic (two or more, or with the epic
  itself new) go under a new project made from the epic; a lone epic becomes a project; anything else becomes a
  task on its own. Jira sub-tasks become links on their parent's task, not separate tasks.
- **Titles:** an item made from a ticket takes the ticket's summary, and follows it until you rename
  the item.
- **Closing:** an item closes ("Closed by Jira") when every ticket it links is Done. An initiative closes only from its own links, not its children's. A ticket Jira can't
  find doesn't count.
- **Reopening:** if Jira closed an item and one of its tickets isn't Done any more, the item reopens. If
  you closed it yourself, it reopens only when a ticket moves from Done back to not done. Either way it
  gets a ⚑ flag until you click **Got it**. Dropped items stay dropped.
- **Status:** each Jira chip shows the ticket's live status, coloured by category: To Do, In Progress
  or Done.

- **Create ticket:** a task or initiative's **Create ticket** makes a ticket from it and links it, so
  the item follows the ticket from then on. It suggests where the ticket goes: under the nearest epic
  linked on the item or above it, in that epic's project (else the nearest linked ticket's project, else
  the project most of your tickets are in), as a Task, or an Epic for an initiative. The types offered
  are the project's own. Summary and description come from the item's title and notes, and it's assigned
  to you unless you untick it. This is the one thing Workbench writes to Jira.

## Agents

A session is a Claude Code session in its own git worktree, on its own branch, so your checkouts are
never touched. Start one with **Start session** on a task or initiative, or **New
session** on the Agents tab.

- **Checkouts** come from the projects' environments (see Project environments): each is a full
  checkout. One with a **worktree factory** hosts new sessions, up to its limit; one without is only
  listed on the Worktrees page. A checkout has its base branch (`main`, so branches start from
  `origin/main`) and branch prefix (`cfish/`); its factory has the worktree folder (default
  `<checkout>-worktrees/`), **sparse** folders and presets.
- **Making a session:** Workbench fetches `origin/<base>`, makes branch
  `<prefix><ticket>-<slug>` (lowercase; the ticket is the item's first Jira link) with no upstream, and a
  worktree at `<worktree folder>/<ticket>-<slug>`. A sparse one is made with
  `worktree add --no-checkout`, `sparse-checkout set --cone <folders>`, then `checkout`; the repo's
  hooks folder (`core.hooksPath`, cube's `Tools/Git/GitHooks`) is always included, so git-lfs doesn't
  write stubs into it and the repo's own hooks run. If a step fails, the branch and worktree it made are
  taken away again. A big repo's checkout takes minutes; the session shows its step meanwhile.
- **Claude runs inside Workbench.** Once the worktree is ready, Workbench starts Claude Code itself, in a
  pseudo-terminal it owns (`node-pty`), with the first prompt: the item's title and notes, its Jira
  tickets with each one's description and five newest comments (read from Jira as the session starts,
  given up after 8 seconds), and its links sorted by kind, each with how to read it: Slack threads
  with the Slack tools, Confluence pages with the Atlassian tools, pull requests with `gh`. It also says
  where it is, which folders it has, to commit only on its branch, not to push, and to start with a
  plan. The session's page draws that terminal with xterm.js: watch it and type into it there. The terminals run in the **terminal host**, a small process of Workbench's own (`server/src/ptyHost.ts`), not in the server: restarting or updating Workbench (or it crashing) leaves agents running, and the next start takes them back, screen, scrollback and hooks included. The server starts the host if it isn't running (through a shell that hands it to the system, so it isn't the server's child: stopping the server along with its children, as a task runner does, leaves agents and environment servers running too) and talks to it over a Unix socket in the data folder (`pty.sock`, yours only; its log is `pty-host.log`). The host serves one server at a time, so a second Workbench started while one is running stops at once (the port is taken) without reaching the host, which would cut the running one off from its terminals. The host quits once it has no terminals and no server for 30 seconds, and a host left over from older code is replaced as soon as it has none running. Agents still end on a reboot or logout; Resume picks the conversation up. Tests run terminals in the server's own process instead. **Drop files** on an agent's terminal (or paste a screenshot with ⌘V) and their paths are typed at the prompt, escaped as a Mac terminal would. A browser never tells a page where a file lives, so the page sends each file to Workbench: if it's exactly a file already in the session's worktree (same name and contents), that file's path is used, else a copy is saved in the data folder (`drops/`, cleared after a week) and its path used, with a note saying so. Up to 50 MB a file. **Shift+Enter** starts a new line in Claude's prompt (it's sent as Esc+Enter, as Claude Code's `/terminal-setup` does for other terminals); Ctrl+Z is ignored, since nothing could bring a suspended Claude back.
  Leaving the page, or closing the browser tab, only detaches; the next page that opens it gets the
  screen as it is. A Workbench restart ends every terminal (Claude saves its conversation).
- **What Claude is doing** comes from Claude Code's hooks. Each session's Claude gets a settings file
  (`--settings`) whose hooks `curl` its events back to Workbench with a token only that terminal has:
  **working** (a prompt went in, or a tool ran), **needs you** (an approval or question; the Agents
  light goes red and the page says what), **finished its turn** (the light goes green) and **not
  running**.
- **Stop** interrupts Claude (Esc) and leaves it running. **Close** ends it as closing a window would:
  the conversation is saved, and **Resume** carries on with `claude --resume`. The launcher is a script
  in the data folder, `sessions/<id>/open.sh`, which picks start or resume by whether Claude Code has the
  conversation; you can run it from any terminal too.
- **Changes and pull request**, the second tab on a session's page, shows what the branch holds
  against `origin/<base>`: commits ahead and behind, uncommitted changes, whether it's pushed, and every
  file that differs (committed or not, plus untracked ones) with its diff a click away. Only files the
  branch changed can be shown.
- **Opening a pull request:** fill in the title and description (drafted from the ticket and commits)
  and **Push and open pull request**: Workbench pushes the branch (never forcing) and runs
  `gh pr create`, a draft unless you untick it. Or **Ask Claude to open it**, which types the request
  into the session's terminal so Claude commits what's left and writes the description itself, following
  the repo's template; **Refresh** finds the pull request it made. Pull requests go through the GitHub
  CLI and its own sign-in (`gh auth login`); Workbench holds no GitHub token. The pull request shows on
  the session and goes on its task or initiative as a link. Later commits get a **Push** button.
- **Finish:** open pull requests are checked every 10 minutes and whenever the tab opens. Once one is
  merged (or the branch has nothing the base lacks), the Agents light goes green and **Finish** closes
  Claude and removes the session, its worktree and its branch. A squash merge's branch counts as merged
  because its pull request says so. Finish still refuses with uncommitted changes or untracked files.
- **Removing a session** needs Claude closed first. It optionally removes its worktree (refused with
  uncommitted changes or untracked files) and its branch (only if merged, in git or by its pull
  request). The item's link to it goes; a pull request link stays.
- **Chats**, on the **Assistant** tab, are Claude Code with no branch: for talking through code,
  architecture, an initiative or an artifact. Start one with **New chat** there, or **Chat** on any task
  or initiative, which gives Claude the item's notes, status, what's under it, its Jira tickets and its links. A chat about a
  project, initiative or thread runs in its folder, told to save notes and plans there; when its
  project's setup names environments, it runs where the code is (the first one's checkout, so the
  repo's CLAUDE.md and Claude's memory for it apply) with its own folder added (`--add-dir`) as the
  place for notes, plans and tasks, and is told not to change code unless asked. If the item's folder
  moves, the added folder follows it the next time the chat starts; any other runs in
  the **chat folder** (Settings → Agents; empty means the folder holding your first repo, so Claude can
  read every repo there), a repo's checkout, or any folder you pick. Claude is told it's a conversation:
  read what helps, change nothing unless asked. Chats have their own permission mode; **Plan** keeps
  Claude to reading and talking. Claude Code brings your connectors, so a chat can read and revise
  claude.ai artifacts: paste a link, or link one on the initiative. A chat runs in the same in-page
  terminal as a session, with the same Stop, Close and Resume; they light the Assistant tab. Removing one only takes it off
  the list; its folder isn't touched and the conversation stays in Claude's history.
- **Worktrees** lists every worktree of every repo: branch, uncommitted changes, ahead/behind the
  base, sparse, merged (no commits beyond the base, or its remote branch was deleted, which is what a
  squash merge on GitHub leaves after **Fetch**), and the session working there. **Safe to remove**
  filters to merged, clean ones with no session; **Prune** tidies worktrees whose folder is gone.
  Removing always asks first, never touches a checkout itself, a locked worktree or one with changes,
  and deletes a branch only if it's merged.
- **Clean up** (on the Agents tab, and **Clean out old environments** on the Environments tab) audits
  what looks dead and cleans out what you tick in one go. Agents that are done keep their worktree, and
  so their place under the factory's limit, until they're finished: that's what stops new work starting
  (the work queue waits on a factory at its limit). The audit first checks open pull requests on GitHub,
  then lists, by checkout (`shared/cleanup.ts`):
  - **Agents that are done**, ticked: PR merged, ticket done, work item done, or a branch with nothing
    beyond the base (or whose remote branch was deleted), unless a PR is still open. **Finish** closes
    Claude if it's idle (the conversation is saved), forgets the session and removes its worktree, and its
    branch if merged; an agent in a checkout is only forgotten (the checkout stays as it is), and a parked
    one, with no folder, too.
  - **Agents that may be done**, not ticked: PR closed without merging, ticket in QA, or untouched for two
    weeks (still open). The branch stays unless it's merged.
  - **Sessions with nothing left**, ticked: failed to start, or their worktree folder is gone.
  - **Worktrees in a factory's folder with no session** (made by hand or by an agent): ticked when merged,
    listed (not ticked) with commits that aren't merged, whose branch stays. Worktrees elsewhere are yours
    and never listed, nor a local PR review's. **Prune** for worktrees whose folder is gone.

  Nothing with uncommitted changes, a locked worktree, or an agent whose Claude is working or waiting on
  you is touched: it's listed with why. What you tick is judged again when you press **Clean out**, and
  each says whether it was cleaned. Run **Fetch** on the Worktrees list first to see squash merges.

## Assistant

Claude, for talking things through rather than changing code. On the tab:

- **Plan my day:** one press and Claude reads everything Workbench knows (today's meetings, open tasks,
  your Jira tickets, agent sessions and chats, review requests, and Slack if it's on). It then answers
  with what needs you, in order (**Now**, **Today**, **This week**), each with a next step, plus a
  schedule for the rest of today. It's a headless run like Slack's (`claude -p`, Sonnet by default;
  Settings → Agents), so there's no session to see or close: it ends when it answers, and the plan
  appears on the card. It takes 10 seconds to a couple of minutes and roughly 10–30¢.
  - It may read Jira, Confluence and Slack to judge urgency. Their write tools are hidden, and
    everything else is denied.
  - **Score:** every entry has a score from 0 to 100 that Workbench works out (`shared/planScore.ts`),
    and the plan is ordered by it. Its parts:
    - **Initiative:** the importance of the initiative it's under (high +20, medium or not set +10,
      low 0), and +10 when it's pinned.
    - **Due date:** the earliest of the task's own and its Jira tickets' due dates. Overdue +30, today
      +25, tomorrow +15, within a week +8.
    - **Jira:** priority (Highest +15, High +10, Medium +4), and +8 when a ticket is in progress.
    - **Who's waiting:** an agent session that needs you +20, a review request +15 (a draft +8), an
      unanswered DM +15 or mention +10.
    - **Today's meetings:** one that's on now or starts within 2 hours +20, later today +10, an invite
      you haven't answered +5. A ticket or initiative named in a meeting still to come today +10.
    - **Flags and recency:** a flag +15. Activity in the last day +8, or in the last 3 days +4.
    - **Tagged by you:** +25 (see Tag for today below).

    Claude sees each score and its parts. It may move one by up to 20 either way, only for something
    it read (a thread that says it's urgent, a ticket comment), and that reason becomes a part of the
    score. Each entry shows its score at the left of its header; press the number to see its parts.
  - Claude only points at the things it was shown, by reference. Every title, link and button on the
    plan (Open, Review in chat, Open in Jira, Open in Slack, Join) comes from Workbench, so it can't
    invent a link.
  - Tasks it thinks you're missing go to **Proposed tasks** below, so you review them first.
  - Each entry has a strip down its left side with an icon for its kind (Slack, Jira, task, meeting,
    session, review). Press it to go there: the task or session in Workbench, or the ticket, message,
    meeting or pull request where it lives.
  - Each card's border is its kind's colour. Mark an entry done (**✓**, a soft green header) or ignored
    (**✕**, a soft red header). Press the same mark again to clear it. Marks are kept with the plan.
  - Press an entry's title to fold it or open it. Marking one folds it.
  - **Tag for today:** **+ Today** on a task, a Jira inbox ticket, a Slack mention or DM, or a review
    request puts it on the plan. Today's plan gets it at once, with no Claude run, as "You tagged it for
    today"; the next **Plan again** must include it, with a next step. A tag adds +25 to its score and
    shows a ★. It carries over to the next day ("carried over from …") until you untag it (★ Today),
    mark it ✓ on the plan, or it's dealt with (the task done, the message answered, the review given).
  - A finished plan lights the Assistant tab. The last plan is kept; **Plan again** replaces it.
- **Today's thread:** on weekday mornings (08:30 by default; Settings → Agents) Workbench starts a chat
  with what it knows about the day: today's meetings (declined ones left out), tasks due or overdue,
  flagged items, new Jira tickets, agent sessions that need you or whose pull request merged, and pull
  requests waiting on your review. Claude writes a short briefing and what it would do first, then waits;
  keep using the same chat through the day. **Start today's thread** starts it any time. If you remove
  the day's thread it doesn't come back until the next day.
- **Waiting on your review:** open pull requests where your review is requested, from
  `gh search prs --review-requested=@me`, checked every 10 minutes (and **Refresh**). New ones light the
  Assistant tab. **Review in chat** opens a chat in your checkout of that repo (matched by its `origin`
  remote; else the chat folder), where Claude reads the pull request with `gh pr view` and
  `gh pr diff` and gives a summary, risks and suggestions. It doesn't check out branches, change files,
  or post anything on GitHub unless you ask.
- **Review locally:** a deeper review with your checkout's `sd-code-review` skill, from a review
  request's **Review locally** button. It needs one of your projects' checkouts with a worktree factory
  whose `origin` is that GitHub repo, and that has `.claude/skills/sd-code-review/run-review.py`.
  - **The worktree:** Workbench fetches the pull request's head (`refs/pull/<n>/head`) and its base, and
    makes a worktree at the head on a local branch `review/pr-<n>` (sparse when the repo is: the PR's
    folders plus your default ones).
  - **Agent review:** runs your checkout's copy of the skill (never the PR's) in the worktree with
    `--no-comments --branch review/pr-<n> --base-branch origin/<base>`. It takes 5 to 30 minutes or more
    and runs several Opus agents, so it starts only after you confirm. The page shows its phase from
    `.sd-code-review/review.log`; **Stop** ends it and every agent it started. When it stops early the
    page names why and offers the re-run that answers it: `--force` (stale branch), `--audit-all-files`
    (nothing in scope) or `--resume` (a decision, or after Stop). A finished run lights the Assistant tab.
  - **Drafts:** each finding its validators upheld becomes a draft, most severe first, on its line when
    that line is in the PR's diff, else in the review's body with its location. Untick, edit or delete
    them, or write your own. A new run replaces only the drafts you haven't touched.
  - **Submit review:** one GitHub review (Comment, Request changes or Approve) with your summary, through
    `gh api`. This is the only thing that reaches GitHub. **Remove** deletes the worktree and its branch.
- **Chats:** see Agents above. Each runs in the same in-page terminal.
- **Wrap up:** once work is done, Workbench drafts the follow-ups where it came from:
  - **When it's drafted:** when an agent session's pull request merges, when you mark a task done, or
    when you press **Wrap up** on a task or on a merged session's Finish box.
  - **Jira:** each linked ticket that isn't done yet gets a status to move it to and a comment naming
    the PR. The status defaults to the first "done" one, and you can change it.
  - **Slack:** each linked Slack message gets a reply in its thread.
  - **The task:** if it's still open, you can mark it done.

  Nothing goes out until you press that step's button, and you can edit each text first. Jira calls go
  through your API token. A Slack reply goes through a headless run whose only tool is Slack's send,
  told to post your text as written. A wrap-up closes itself once every step is done, and lights the
  Assistant tab while it's open.
- **Proposed tasks:** what chats and sessions proposed through the Workbench connector (below), one
  card per batch. Each row is a new task (on its own or under an initiative) or an addition to a task
  you already have (its notes and links go onto that task). Untick rows, fix titles, then **Add**; or
  **Dismiss**. New tasks link back to the chat that proposed them. Open batches light the Assistant tab.

### The Workbench connector

Every Claude session Workbench starts (chats, the day's thread, review chats and agent sessions) gets
an MCP server called `workbench`, so you can say "turn my Slack and reviews into tasks" or "plan the
draft swap work and start an agent on the first part":

- `find_items` searches your items (tasks, threads, initiatives and projects) (title, Jira keys, parent, notes). It runs without asking.
- `propose_tasks` sends one batch of tracked tasks (under an initiative or thread, or added to an item) to the Assistant tab. A chat about a project, initiative or thread doesn't get it (its tasks are its `tasks.md`, which its rules explain in detail, with the list as it stands). It runs without asking, because nothing changes
  until you press **Add**. A row pointing at an item that doesn't exist, or a task as a parent, sends
  the batch back to Claude to fix.
- `start_agent` (chats only) starts an agent session in one of your repos, linked to a task, with the
  chat's instructions as its prompt. Claude Code always asks you before it runs.
- `add_item` makes a folder item inside a project, initiative or thread (a thread holding one becomes
  an initiative), with a description, as a folder in the projects folder. It runs without asking: it only makes a
  folder, and Delete takes it away again.
- `add_work_item`, `update_work_item`, `update_item`, `create_ticket` and `mark_ready` (a project's,
  initiative's or thread's own chat only, on its own item and what's inside it) write work items, rename
  or redescribe threads and initiatives, create a draft's Jira ticket and mark a work item ready to go
  (see Writing the work, above). The first three run without asking; `create_ticket` and `mark_ready`
  always ask.
- `finish_work` (only a work item's agent in a worktree whose factory lands its work) marks its own
  work item done and ends its own session, once its work is on origin's base. It runs without asking.

Apart from `finish_work` on an agent's own work item, it can't close, move or delete anything, or edit anything outside its chat's item and what's inside it. A tool that asks always asks: Claude Code's "don't ask again"
can't outrank it. Claude runs `server/src/mcpShim.ts` (from the session's
`mcp.json`), which passes each message to `POST /api/mcp/<session>` with the session's token.
Sessions started before this existed get it the next time you Resume them.

## Environments

The **Environments** tab shows your projects' checkouts (their environments), like cube and cube2, or
Workbench's own checkout, as places to run things, side by side, each the full height of the
window (a running server's output takes the room that's left). Each card says what it's on (branch, or the
commit when detached, and how many files are changed), and (the one a work item's agent works in
shows in its inspector too, compact, until you hide it). Each card has a footer like the panels' (all
footers are one height):

- **App:** a checkout serving a web app says whether it answers at its address, with **Open it**.
- **Tests:** **Run tests** runs the environment's tests in a terminal in its folder: the project's
  `test` command, or for a Unity checkout with a server solution, `dotnet test` of it. The card says
  whether the last run here passed or failed, and shows a running one's output live and a finished
  one's as text (kept in the data folder, `test-runs/`, one per environment). One run at a time per
  environment.
- **Agents' worktrees:** below the checkouts, each agent working in a worktree of one (made by its
  factory) has a card of its own while it does: what it's on, its server (one at a time across all of
  them, as they share ports; it doesn't restart by itself there) and its tests. Never Unity: a worktree
  isn't opened in it.
- **Lingering changes:** (Unity checkouts; a web app's checkout is yours to work in) what's left uncommitted in a checkout (tracked files; new ones are left alone)
  once no agent works there or the one there is done (PR merged or closed, ticket in QA) shows as a
  prompt on its card (here and in the ticket inspector), never blocking anything. Each file is in a
  group: **Unity noise** (TextMeshPro font assets Unity adds glyphs to, a material whose only change is
  the render queue code sets), **Unsure** (other Unity assets its branch didn't change, deletions,
  anything outside the Unity project that isn't code), and **Maybe work** (code or data, or a file the
  branch changed since origin/<base>). Noise is ticked; you look at any file's diff, tick or untick, and
  **Throw away** restores the ticked ones, saving them as a patch first (in the data folder,
  `discarded/<checkout>/`, kept 30 days): **Thrown away before** lists them, with **Bring back** (git
  apply; refused, changing nothing, if they no longer fit). A start card for a checkout with changes
  says they're stashed when the agent starts, with **Review them**; **Start** there (and Park or Close-and-start) asks first, with the list, so you can throw away what you don't want before it starts. Park stops only for code or data left uncommitted, not Unity's leftovers.
- **Restarting by itself:** a server Workbench runs restarts (stopped, rebuilt, run again with the same
  configuration) when an agent takes the checkout (started or moved there), and when the checkout's code
  or content changes: Workbench watches the checkout, waits until it's been quiet a few seconds and the
  agent working there has ended its turn, then restarts only if the commit, uncommitted changes or new
  files (outside the Unity project) differ from what the server was started on, so build output, logs
  and a file saved unchanged don't. The card says when it last did and why. One started in Rider or
  elsewhere isn't Workbench's to restart: the card says so when an agent takes the checkout. Switching
  the checkout's branch yourself doesn't restart it: that asks first (below).
- **Switching a checkout's branch yourself** (in a terminal, Rider or Fork, outside Workbench): Workbench
  watches each checkout's `.git/HEAD`, and once it has been still a couple of seconds (so a rebase, or
  a checkout and straight back, doesn't count) and it's on another branch or commit, that's a switch.
  Workbench's own switches (an agent starting or moving in, Resume letting go of a branch, **Switch
  back**) never count. Git lets uncommitted edits that don't collide come along to the new branch, so
  an agent's half-done work can now sit on yours, and an agent mid-turn would carry on editing and
  committing there. So, when the checkout is now off the branch of the agent working in it (not in a
  checkout whose agents stay on its own branch, like a web app's):
  - **Its Claude closed:** it's released as a done agent is (branch, commits, PR and conversation kept;
    Resume makes it a worktree).
  - **Idle** (its turn ended): its Claude is closed (conversation saved) and it's released, without asking:
    the switch was deliberate.
  - **Working, or waiting on an approval:** nothing's closed or released. The prompt turns red, and offers
    **Park it** (closed and released as soon as its turn ends) and **Switch back** (the checkout back
    where it was; refused, changing nothing, if git won't).

  An agent released this way gets a note ("Left cube2: you switched it to main"), naming any uncommitted
  files that came along; they're in the checkout's lingering changes as usual. Switching onto a parked
  agent's branch, with no agent in the checkout, offers **Move it back in here**. A server running when
  you switched is still on the old branch's code: **Restart on <branch>** restarts it (as an agent taking
  the checkout does, after its turn ends), **Leave it** keeps it, and its card says "Running <old
  branch>'s code" until it restarts or you switch back. One started in Rider or elsewhere gets the same
  notice, saying to restart it there. It's all one prompt on the checkout's card (on the Environments
  tab, and where the card shows in an inspector), with a desktop notification; switching back before
  answering clears it, and **Dismiss** puts it away. A later switch before you answer updates it (from
  where it started to where it is now). Worktrees aren't watched: agents switch their own branches there.
- **Server:** whether the local server is running from that checkout, and who started it (here, in
  Rider, or elsewhere), with its pid and how long it's been up. **Run server** builds and runs it with
  one of Rider's run configurations from the repo (`Backend/.run/*.run.xml`: CubeService.Local, Shop
  RunLocal, AWS Debug), exactly as Rider would: `dotnet build` of its project, then its program in its
  working folder, with its variables and env files (Shop RunLocal's `.env.local` is written by the shop
  stack's `run-local.sh`; it says so if that hasn't run). It runs in the terminal host, so it keeps going
  while Workbench restarts, and its output shows live in the card (Ctrl+C works there). **Stop server**
  stops it whoever started it: Ctrl+C for one run here, SIGTERM for one from Rider or elsewhere (so you
  can then run it in Rider), and a kill if it hasn't gone after a few seconds. The servers share ports,
  so only one runs at a time: running one while another checkout's is up offers to stop that first.
  **Open in Rider** opens the solution. Recent runs from here are listed with how long they ran.
- **Unity:** whether the editor has the project open; **Open in Unity** opens it in the version it asks
  for, or brings it forward.
- **Clean up…** (in each card's footer) cleans up that one environment by hand, as **Clean out old
  environments** does for all of them (`shared/envCleanup.ts`). It first says what it will do: stop its
  tests and server; in an agent's worktree, finish the agent (Claude closed, conversation saved; the
  worktree removed, the branch deleted if merged, else kept; the session forgotten); in a checkout, the
  agent there leaves: forgotten if it's surely done (PR merged, ticket or work item done), else parked
  (branch, commits, PR and conversation kept). The checkout itself, its branch and its lingering changes
  stay as they are. It pushes back when the environment is still in use:
  - **Refused** until dealt with: an agent's Claude working, or waiting on you (an approval or question);
    uncommitted changes in an agent's worktree (removing it would lose them), or an agent's own work left
    uncommitted in a checkout (as Park); an agent still being set up.
  - **Asks first** (**Clean up anyway**): its Claude open even if idle (its last turn may have asked you
    something), a pull request still open, commits not merged or never pushed, its server or tests
    running, and a checkout's own changed files (which stay).

  What it asked about is judged again when you press it: anything new since asks again.

The tab looks again every few seconds while it's open, so a server started or stopped in Rider shows.
Agent worktrees aren't environments yet.

## Sidebar lights

Each tab has a light: steady green when there's something new there (opening the tab puts it out), and
flashing red while something is critical. With reduced motion on, red holds still as a diamond. Point at
a light for its reason. Any red light also puts a ● in the window title.

The server works the lights out and pushes them to every open page over `/api/events`. What you've
seen is kept in the database. Settings → Lights turns each tab's green and red on or off, and has
test buttons until the tabs have real sources.

## Keyboard shortcuts

**⌘1** to **⌘9** open the sidebar's tabs in order, **⌘,** opens Settings,
and **⌘/** lists them all.
A normal Chrome tab keeps ⌘1–⌘9 for itself, so use the app window (`npm run open`).

## Data and backups

Everything Workbench keeps is in one SQLite file, `workbench.db`, through Node's built-in
`node:sqlite`: no database server, nothing to install. Projects, initiatives and threads are the
exception: they're folders in the projects folder (see above), which backups don't copy. Tasks, their links and Jira tickets
have tables; settings, light acknowledgements and meeting alert state are JSON
documents in a `docs` table. Each change is written in a transaction, and Auto-sort files each ticket
(and any parent it brings along) whole or not at all. Secrets are never in it; they're in the Keychain.

The schema is versioned with SQLite's `user_version`: `server/src/db.ts` runs any newer migrations at
start, and a database from a newer Workbench is refused rather than misread.

Backups go to `backups/` beside it: one the first time Workbench runs each day (checked hourly), and one
whenever you click **Back up now** in Settings → Data, which also shows the files. The newest 14 are kept.
Each is a complete copy, made safely while Workbench runs. To restore, quit Workbench, copy a backup over
`workbench.db`, delete `workbench.db-wal` if it's there, and start Workbench again.

## Security

- The server binds `127.0.0.1` only.
- Requests whose `Host` isn't `localhost:<port>` or `127.0.0.1:<port>` get 421 (blocks DNS rebinding).
- Writes and WebSocket upgrades whose `Origin` isn't Workbench's own get 403 (blocks CSRF and
  cross-site WebSocket hijacking of a session's terminal). No CORS headers are sent.
- Claude Code's hooks and the Workbench connector also need the session's token, made fresh each time
  its terminal starts and dropped when it ends.
- Request bodies must be JSON; `text/plain` gets 415.
- Secrets live only in the macOS Keychain, service `workbench`. Settings → Integrations → **Test the
  Keychain** writes, reads back and deletes a throwaway one.

## Layout

```
server/   Fastify API (TypeScript, run directly by Node)
web/      React + Vite UI
shared/   types and pure logic used by both
scripts/  LaunchAgent install/uninstall, app window
```
