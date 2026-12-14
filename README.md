<img src="design/logo-lockup.svg" alt="tau" width="168">

Chat with Pi Coding Agent from any browser. Your sessions keep running after you close the tab.

```
npm install
npm start
```

Open <http://127.0.0.1:8604>.

**Before you start:** you need Node 24+ and Pi installed and logged in (`~/.pi/agent`).

---

## Screenshots

<img src="docs/screenshots/tau-chat-mobile.png" alt="Tau chat on iPhone" width="240"> <img src="docs/screenshots/tau-projects-mobile.png" alt="Tau projects on iPhone" width="240"> <img src="docs/screenshots/tau-svg-preview-mobile.png" alt="Live SVG preview in Tau chat on iPhone" width="240">

---

## Configuration

See [docs/configuration.md](docs/configuration.md) for environment variables and phone/LAN access.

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
- Deleting a session also deletes its Pi transcript from `~/.tau/pi-sessions`; archiving hides it from lists and keeps the transcript.
- Auto-archive is off by default; set 30 or 90 days in Settings.
- Installing as a home-screen app needs HTTPS (or iOS Add to Home Screen).
