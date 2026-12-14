# Configuration

| Env | Default | What it does |
| --- | --- | --- |
| `TAU_PORT` | `8604` | Web port |
| `TAU_HOST` | `127.0.0.1` | Bind address (use `0.0.0.0` for LAN) |
| `TAU_DAEMON_PORT` | `8605` | Internal session daemon port |
| `TAU_DATA_DIR` | `~/.tau` | Projects, sessions, casual dir |
| `TAU_TOKEN` | unset | Shared password for browser access. Required when `TAU_HOST` is not loopback. |

## Phone and LAN access

```bash
TAU_TOKEN=pick-a-long-secret TAU_HOST=0.0.0.0 npm start
```

Open `http://<this-machine-ip>:8604/?token=pick-a-long-secret` once. Tau sets an HttpOnly cookie, redirects to `/`, and the phone stays logged in. Sharing the plain URL without the token shows a 401. Tau refuses to bind a non-loopback address when `TAU_TOKEN` is empty. Requests are also rejected unless the `Host` header is a loopback or IP address and any `Origin` matches it, which blocks DNS rebinding and cross-site browser attacks.
