# Configuration

| Env | Default | What it does |
| --- | --- | --- |
| `TAU_PORT` | `8604` | Web port |
| `TAU_HOST` | `127.0.0.1` | Bind address (use `0.0.0.0` for LAN) |
| `TAU_DAEMON_PORT` | `8605` | Internal session daemon port |
| `TAU_DATA_DIR` | `~/.tau` | Projects, sessions, casual dir |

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
