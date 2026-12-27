# Configuration

| Env | Default | What it does |
| --- | --- | --- |
| `TAU_PORT` | `8604` | Web port |
| `TAU_HOST` | `127.0.0.1` | Bind address (use `0.0.0.0` for LAN) |
| `TAU_DAEMON_PORT` | `8605` | Internal session daemon port |
| `TAU_DATA_DIR` | `~/.tau` | Projects, sessions, review state (`reviews.json`, `worktrees.json`, `worktrees/`) |
| `TAU_FORGEJO_TOKEN` | — | Optional Forgejo access token fallback for localhost/LAN hosts; Settings → Reviews saves per-host tokens instead |

## Run in the background (macOS)

```bash
TAU_HOST=0.0.0.0 npm run service
```

Installs two LaunchAgents: `dev.tau.daemon` (live sessions) and `dev.tau.web` (gateway). Both start at login and restart if they crash, keeping the `TAU_*` env vars from the install command. Restarting the gateway does not touch running sessions. Logs go to `~/Library/Logs/tau/`. Stop both with `launchctl bootout gui/$(id -u)/dev.tau.web; launchctl bootout gui/$(id -u)/dev.tau.daemon`.

## Phone and LAN access

```bash
TAU_HOST=0.0.0.0 npm start
```

Open `http://<this-machine-ip>:8604` from the phone. There is no login: anyone who can reach the port can use tau, so keep it on a trusted network and never expose it to the open internet. Requests are still rejected unless the `Host` header is a loopback, IP address, or `TAU_ALLOWED_HOST`, and any `Origin` matches it, which blocks DNS rebinding and cross-site browser attacks.


## Reviews configuration

Review roots (default `~/git`), Forgejo access tokens and host→forge overrides are edited in **Settings → Reviews** and stored in `~/.tau/reviews.json` (mode `0600`). Token values are write-only from the API. GitHub uses the `gh` CLI login; GitLab uses `glab`; Forgejo talks to the server's REST API directly (the installed `forgejo` binary is the server, not a client CLI).

Review worktrees live under `~/.tau/worktrees`, one detached worktree per PR; cleanup and discard are in Settings → Reviews and PR detail.

Skills are discovered by Pi from user and project folders (`~/.pi/agent/skills`, `~/.agents/skills`, `<project>/.pi/skills`, `<project>/.agents/skills`, plus configured packages). Settings → Projects & Skills lists them with any diagnostics; each project's skills panel toggles skills off per project. Disabled skill names are stored on the project in `~/.tau/data/projects.json` and applied when a session is created or reopened.
