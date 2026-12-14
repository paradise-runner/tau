# tau

Chat with Pi Coding Agent from any browser. Your sessions keep running after you close the tab.

```
npm install
npm start
```

Open <http://127.0.0.1:8604>.

**Before you start:** you need Node 24+ and Pi installed and logged in (`~/.pi/agent`).

---

## What you get

- **Casual tab** — quick chats, no project.
- **Projects tab** — a folder on disk. Sessions run in that folder.
- **Chat** — streaming replies, tool calls, cancel, queue, model picker, image paste.
- **Files** — browse, read and edit text files inside a project, with a live SVG preview.
- **Survives** — close the browser, restart the server: sessions pick up where they left off.

On your own machine no login is needed. For phone/laptop access on your LAN, set `TAU_TOKEN` (see below).

---

## Daily use

| I want to… | Do this |
| --- | --- |
| Quick question | Casual → New chat |
| Work on a repo | Projects → Add folder → New session |
| Stop a reply | Cancel / stop button in chat |
| Reopen something | Tap the session in its list |
| Change port | `TAU_PORT=9000 npm start` |

---

## Configuration

| Env | Default | What it does |
| --- | --- | --- |
| `TAU_PORT` | `8604` | Web port |
| `TAU_HOST` | `127.0.0.1` | Bind address (use `0.0.0.0` for LAN) |
| `TAU_DAEMON_PORT` | `8605` | Internal session daemon port |
| `TAU_DATA_DIR` | `~/.tau` | Projects, sessions, casual dir |
| `TAU_TOKEN` | unset | Shared password for browser access. Required when `TAU_HOST` is not loopback. |

---

## Phone and LAN access

```bash
TAU_TOKEN=pick-a-long-secret TAU_HOST=0.0.0.0 npm start
```

Open `http://<this-machine-ip>:8604/?token=pick-a-long-secret` once. Tau sets an HttpOnly cookie, redirects to `/`, and the phone stays logged in. Sharing the plain URL without the token shows a 401. Tau refuses to bind a non-loopback address when `TAU_TOKEN` is empty. Requests are also rejected unless the `Host` header is a loopback or IP address and any `Origin` matches it, which blocks DNS rebinding and cross-site browser attacks.

---

## Checks

```bash
npm test
npm run typecheck
```

## How it works

Two processes:
- **Gateway** (`src/server.ts`) — HTTP, files, WebSocket, serves the browser app.
- **Daemon** (`src/daemon.ts`) — owns the live Pi sessions.

Restart the gateway/UI and your agent keeps working.

## Known limits

- Localhost needs no login. LAN binding requires `TAU_TOKEN`.
- No terminal, no git worktree UI, no plugins yet.
- Empty sessions (never prompted) are pruned on restart.
- Attachments: images only, up to 10 MB each, inline with tap-to-zoom.
- Deleting a session also deletes its Pi transcript from `~/.tau/pi-sessions`.
- Installing as a home-screen app needs HTTPS (or iOS Add to Home Screen).

Want the full picture? See [VISION.md](VISION.md) and [DESIGN.md](DESIGN.md).
