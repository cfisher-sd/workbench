# Workbench

A local mission-control app for one person's workday, after Jack Beh-John's
[Bebop](https://github.com/jbehjohn-sd/bebop). It runs on your Mac at `http://localhost:4646`,
starts at login, and has a sidebar of tabs you can reorder or hide.

**Phase 1 (this):** the skeleton. Server, sidebar, Settings, Keychain secrets, sidebar lights, keyboard
shortcuts and the LaunchAgent. The tabs are placeholders that say what's coming:

| Tab | Phase |
| --- | --- |
| Calendar, with meeting warnings | 2 |
| Slack | 2b |
| TODO | 3 |
| Agents: sessions in worktrees, terminal view, decisions and artifacts, finishing | 4–7 |
| Assistant | 8 |
| Local PR review, Conductor, Bakery | 9–10 |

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

Data lives in `~/Library/Application Support/Workbench/` (`settings.json`, `lights.json`). Set
`WORKBENCH_DATA_DIR` to use another folder and `WORKBENCH_PORT` to change the port.

## Start at login

```sh
! ./scripts/install-launch-agent.sh      # in Claude Code; drop the ! in a terminal
```

It builds the UI, writes `~/Library/LaunchAgents/com.cfisher-sd.workbench.plist` pinned to the `node`
you ran it with, starts Workbench, and waits for it to answer. Logs go to `~/Library/Logs/Workbench/`.
Run it again after moving the repo or changing Node versions. `scripts/uninstall-launch-agent.sh`
removes it and keeps your data.

The power button at the bottom of the sidebar restarts Workbench: the server exits with an error code,
the LaunchAgent starts it again, and the page reloads. It only works under the LaunchAgent. Restart
doesn't rebuild the UI yet: run `npm run build` first after web changes.

## Sidebar lights

Each tab has a light: steady green when there's something new there (opening the tab puts it out), and
flashing red while something is critical. With reduced motion on, red holds still as a diamond. Point at
a light for its reason. Any red light also puts a ● in the window title.

The server works the lights out and pushes them to every open page over `/api/events`. What you've
seen is kept in `lights.json`. Settings → Lights turns each tab's green and red on or off, and has
test buttons until the tabs have real sources.

## Keyboard shortcuts

**⌘1** to **⌘9** open the sidebar's tabs in order, **⌘,** opens Settings, and **⌘/** lists them all.
A normal Chrome tab keeps ⌘1–⌘9 for itself, so use the app window (`npm run open`).

## Security

- The server binds `127.0.0.1` only.
- Requests whose `Host` isn't `localhost:<port>` or `127.0.0.1:<port>` get 421 (blocks DNS rebinding).
- Writes whose `Origin` isn't Workbench's own get 403 (blocks CSRF). No CORS headers are sent.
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
