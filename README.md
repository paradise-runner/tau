<p>
  <img src="design/tau-logo.svg" alt="tau dot-matrix logo" width="200">
</p>

**Chat with Pi Coding Agent from any browser. Your sessions keep running after you close the tab.**

~~AI-powered~~ ~~10× faster~~ ~~blazing fast~~ ~~all-in-one platform~~ — tau does the core loop and gets out of the way.

```bash
npm install
npm start
```

Open <http://127.0.0.1:8604>. You need Node 24+ and Pi installed and logged in (`~/.pi/agent`).

[Product page](https://paradise-runner.github.io/tau/) · [Configuration](docs/configuration.md) · [Reviews design](docs/reviews.md)

---

## Demo

<video src="https://raw.githubusercontent.com/paradise-runner/tau/main/site/assets/tau-demo.mp4" poster="https://raw.githubusercontent.com/paradise-runner/tau/main/site/assets/tau-demo-poster.png" autoplay muted loop playsinline controls width="720"></video>

[Download the demo video](site/assets/tau-demo.mp4)

---

## The core loop

| | |
|---|---|
| **Sessions that survive** | Owned by the server, not the browser. Close the tab, restart the gateway — the agent is still going. |
| **Real-time chat** | Streaming text, tool calls, ask-user prompts, cancel, queued prompts, image attachments, model and thinking picker. |
| **Files, built in** | Browse, read and write text files from the chat header. Open SVGs with a live preview. |
| **Phone first** | Mobile-first layout, bottom tabs, safe areas. Add it to your home screen and code from the couch. |
| **Trusted network access** | Localhost by default. One shared token (`TAU_TOKEN`) plus Host/Origin checks when you put it on your LAN. |
| **No hidden state** | Everything lives as plain files under `~/.tau`. Read it, back it up, move it. |

## How it works

Two processes, clean split:

- **Gateway** (`src/server.ts`, `:8604`) — HTTP, files, WebSocket, serves the browser app.
- **Daemon** (`src/daemon.ts`, `:8605`) — owns the live Pi sessions.

Restart the gateway/UI and your agent keeps working. Restarts resume sessions from plain files on disk instead of losing them.

### Reviews tab

A third tab scans git repos under your review roots (default `~/git`), lists open PRs from GitHub (`gh`), Forgejo (REST API token) and GitLab (`glab`, when installed) in three segments — Needs my review, My PRs, Others (only your own repos) — and tracks new comments/commits since you last looked. Reviews, planning and addressing all run in the background (no chat pops open) with state shown on the PR list and detail; on your own PRs you address feedback through the Plan screen's toggleable sections, draft replies, then commits + push + replies in a detached worktree per PR. See [docs/reviews.md](docs/reviews.md) for the full design, API, safety rules and current limits.

## Configuration and checks

Environment variables and phone/LAN access: [docs/configuration.md](docs/configuration.md).

```bash
npm test
npm run typecheck
```

## Known limits

- No login. Anyone who can reach the port can use tau, so keep it on a trusted network and never expose it to the open internet.
- No terminal, no general git worktree UI, no plugins yet. Review worktrees are managed under `~/.tau/worktrees` from the Reviews tab.
- Reviews: Forgejo replies are PR conversation comments (no inline thread reply/resolve); GitLab adapter is untested without `glab`; review verdicts are not posted to forges; forge pushes/replies require auth in the gateway environment.
- Empty sessions (never prompted) are pruned on restart.
- Attachments: images only, up to 10 MB each, inline with tap-to-zoom.
- Deleting a session also deletes its Pi transcript from `~/.tau/pi-sessions`; archiving hides it from lists and keeps the transcript.
- Auto-archive is off by default; set 30 or 90 days in Settings.
- Skills: settings lists discovered skills and Projects has per-project on/off toggles. Changes apply when a session starts or is reopened; an already-live session keeps the skills it was created with.
- Installing as a home-screen app needs HTTPS (or iOS Add to Home Screen).
- Streaming tokens/sec is an estimate from streamed characters (~4 chars/token), not a tokenizer or provider-reported rate.
