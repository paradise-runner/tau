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

<img src="docs/screenshots/tau-chat-mobile.png" alt="Tau chat on iPhone" width="220"> <img src="docs/screenshots/tau-reviews-mobile.png" alt="Tau reviews list on iPhone" width="220"> <img src="docs/screenshots/tau-plan-mobile.png" alt="Tau plan screen on iPhone" width="220"> <img src="docs/screenshots/tau-projects-mobile.png" alt="Tau projects on iPhone" width="220"> <img src="docs/screenshots/tau-svg-preview-mobile.png" alt="Live SVG preview in Tau chat on iPhone" width="220">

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

### Reviews tab

A third tab scans git repos under your review roots (default `~/git`), lists open PRs from GitHub (`gh`), Forgejo (REST API token) and GitLab (`glab`, when installed) in three segments — Needs my review, My PRs, Others (only your own repos) — and tracks new comments/commits since you last looked. Reviews, planning and addressing all run in the background (no chat pops open) with state shown on the PR list and detail; on your own PRs you address feedback through the Plan screen's toggleable sections, draft replies, then commits + push + replies in a detached worktree per PR. See [docs/reviews.md](docs/reviews.md) for the full design, API, safety rules and current limits.

## Known limits

- No login. Anyone who can reach the port can use tau, so keep it on a trusted network and never expose it to the open internet.
- No terminal, no general git worktree UI, no plugins yet. Review worktrees are managed under `~/.tau/worktrees` from the Reviews tab.
- Reviews: Forgejo replies are PR conversation comments (no inline thread reply/resolve); GitLab adapter is untested without `glab`; review verdicts are not posted to forges; forge pushes/replies require auth in the gateway environment.
- Empty sessions (never prompted) are pruned on restart.
- Attachments: images only, up to 10 MB each, inline with tap-to-zoom.
- Deleting a session also deletes its Pi transcript from `~/.tau/pi-sessions`; archiving hides it from lists and keeps the transcript.
- Auto-archive is off by default; set 30 or 90 days in Settings.
- Installing as a home-screen app needs HTTPS (or iOS Add to Home Screen).
