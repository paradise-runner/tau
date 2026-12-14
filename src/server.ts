import { readFile, stat } from "node:fs/promises";
import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, extname, join, resolve, sep } from "node:path";
import Fastify, { type FastifyReply } from "fastify";
import { WebSocket, WebSocketServer } from "ws";
import { hostAllowed, isLoopbackHost, originAllowed, tokenFromHeaders, tokenMatches } from "./auth.ts";
import { listFiles, readTextFile, writeTextFile } from "./files.ts";
import { addProject, expandHome, getProject, listProjects, removeProject } from "./projects.ts";

const port = Number(process.env["TAU_PORT"] ?? 8604);
const host = process.env["TAU_HOST"] ?? "127.0.0.1";
const daemonPort = Number(process.env["TAU_DAEMON_PORT"] ?? 8605);
const daemonBase = `http://127.0.0.1:${daemonPort}`;
const clientDir = join(import.meta.dirname, "..", "dist", "client");
const token = process.env["TAU_TOKEN"] ?? "";
const bodyLimit = 16 * 1024 * 1024;

if (!isLoopbackHost(host) && token === "") {
  console.error("tau: TAU_HOST is not a loopback address; set TAU_TOKEN to a shared secret before exposing tau on the network.");
  process.exit(1);
}

const app = Fastify({ logger: { level: "warn" }, bodyLimit });
const browserSockets = new Set<WebSocket>();

// Browsers and home-screen installers fetch icons/manifest without cookies.
const publicAssets = new Set(["/favicon.svg", "/manifest.webmanifest", "/icon-180.png", "/icon-192.png", "/icon-512.png"]);

app.addHook("onRequest", async (request, reply) => {
  const hostHeader = request.headers.host;
  if (!hostAllowed(hostHeader) || !originAllowed(request.headers.origin, hostHeader)) {
    return reply.code(403).send({ error: "Forbidden." });
  }
  if (token === "") return;
  const path = request.url.split("?")[0] ?? "";
  if ((request.method === "GET" || request.method === "HEAD") && publicAssets.has(path)) return;
  const query = request.query as Record<string, unknown>;
  const queryToken = typeof query["token"] === "string" ? query["token"] : undefined;
  const provided = queryToken ?? tokenFromHeaders(request.headers);
  if (!tokenMatches(token, provided)) return reply.code(401).send({ error: "Unauthorized." });
  if (queryToken !== undefined) {
    reply.header("set-cookie", `tau_token=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/`);
    if (request.method === "GET" && (request.url === "/" || request.url.startsWith("/?"))) return reply.redirect("/");
  }
});

async function daemonJson(path: string, init?: RequestInit): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(`${daemonBase}${path}`, {
      ...init,
      headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
    });
  } catch {
    throw Object.assign(new Error("Session daemon is not running."), { statusCode: 502 });
  }
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    const message = typeof body["error"] === "string" ? body["error"] : `Daemon error ${response.status}`;
    throw Object.assign(new Error(message), { statusCode: response.status >= 500 ? 502 : response.status });
  }
  return body;
}

function fail(reply: FastifyReply, message: string, code = 400) {
  return reply.code(code).send({ error: message });
}

app.setErrorHandler((error, _request, reply) => {
  const message = error instanceof Error ? error.message : String(error);
  const statusCode = (error as { statusCode?: unknown }).statusCode;
  const code = typeof statusCode === "number" ? statusCode : 500;
  if (code >= 500) console.error("tau gateway error:", error);
  void reply.code(code).send({ error: message });
});

// --- projects ---

app.get("/api/projects", async () => ({ projects: await listProjects() }));

app.post("/api/projects", async (request, reply) => {
  const body = (request.body ?? {}) as Record<string, unknown>;
  if (typeof body["path"] !== "string") return fail(reply, "Path is required.");
  try {
    return { project: await addProject(body["path"]) };
  } catch (error) {
    return fail(reply, error instanceof Error ? error.message : String(error));
  }
});

app.delete("/api/projects/:id", async (request, reply) => {
  const { id } = request.params as { id: string };
  const project = await getProject(id);
  if (project === undefined) return fail(reply, "Project not found.", 404);
  const sessions = (await daemonJson("/sessions")) as Array<{ id: string; projectId: string | null }>;
  for (const session of sessions) {
    if (session.projectId === id) {
      await daemonJson(`/sessions/${encodeURIComponent(session.id)}`, { method: "DELETE" }).catch(() => undefined);
    }
  }
  await removeProject(id);
  return { ok: true };
});

// --- sessions ---

app.get("/api/sessions", async () => ({ sessions: await daemonJson("/sessions") }));

app.post("/api/sessions/archive", async (request) =>
  daemonJson("/sessions/archive", { method: "POST", body: JSON.stringify(request.body ?? {}) }),
);

app.get("/api/settings", async () => daemonJson("/settings"));

app.patch("/api/settings", async (request) =>
  daemonJson("/settings", { method: "PATCH", body: JSON.stringify(request.body ?? {}) }),
);

app.get("/api/models", async () => daemonJson("/models"));

app.post("/api/sessions", async (request, reply) => {
  const body = (request.body ?? {}) as Record<string, unknown>;
  let payload: Record<string, unknown>;
  if (body["projectId"] === undefined || body["projectId"] === null) {
    payload = { kind: "casual" };
  } else {
    if (typeof body["projectId"] !== "string") return fail(reply, "Invalid projectId.");
    const project = await getProject(body["projectId"]);
    if (project === undefined) return fail(reply, "Project not found.", 404);
    payload = { kind: "project", projectId: project.id, cwd: project.path };
  }
  const session = await daemonJson("/sessions", { method: "POST", body: JSON.stringify(payload) });
  return { session };
});

app.get("/api/sessions/:id/messages", async (request) => {
  const { id } = request.params as { id: string };
  return daemonJson(`/sessions/${encodeURIComponent(id)}/messages`);
});

app.get("/api/sessions/:id/state", async (request) => {
  const { id } = request.params as { id: string };
  return daemonJson(`/sessions/${encodeURIComponent(id)}/state`);
});

app.get("/api/sessions/:id/commands", async (request) => {
  const { id } = request.params as { id: string };
  return daemonJson(`/sessions/${encodeURIComponent(id)}/commands`);
});

app.post("/api/sessions/:id/model", async (request) => {
  const { id } = request.params as { id: string };
  return daemonJson(`/sessions/${encodeURIComponent(id)}/model`, {
    method: "POST",
    body: JSON.stringify(request.body ?? {}),
  });
});

app.post("/api/sessions/:id/thinking", async (request) => {
  const { id } = request.params as { id: string };
  return daemonJson(`/sessions/${encodeURIComponent(id)}/thinking`, {
    method: "POST",
    body: JSON.stringify(request.body ?? {}),
  });
});

app.post("/api/sessions/:id/prompt", async (request, reply) => {
  const { id } = request.params as { id: string };
  const body = (request.body ?? {}) as Record<string, unknown>;
  const hasText = typeof body["text"] === "string" && body["text"].trim() !== "";
  const hasImages = Array.isArray(body["images"]) && body["images"].length > 0;
  if (!hasText && !hasImages) return fail(reply, "Prompt text is required.");
  return daemonJson(`/sessions/${encodeURIComponent(id)}/prompt`, {
    method: "POST",
    body: JSON.stringify({ text: body["text"] ?? "", images: body["images"] ?? [], mode: body["mode"] }),
  });
});

app.patch("/api/sessions/:id", async (request) => {
  const { id } = request.params as { id: string };
  return daemonJson(`/sessions/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(request.body ?? {}),
  });
});

app.post("/api/sessions/:id/queue/remove", async (request) => {
  const { id } = request.params as { id: string };
  return daemonJson(`/sessions/${encodeURIComponent(id)}/queue/remove`, {
    method: "POST",
    body: JSON.stringify(request.body ?? {}),
  });
});

app.post("/api/sessions/:id/abort", async (request) => {
  const { id } = request.params as { id: string };
  return daemonJson(`/sessions/${encodeURIComponent(id)}/abort`, { method: "POST" });
});

app.delete("/api/sessions/:id", async (request) => {
  const { id } = request.params as { id: string };
  return daemonJson(`/sessions/${encodeURIComponent(id)}`, { method: "DELETE" });
});

// --- files ---

function queryString(request: { query: unknown }, key: string): string {
  const query = request.query as Record<string, unknown>;
  return typeof query[key] === "string" ? query[key] : "";
}

app.get("/api/projects/:id/files", async (request, reply) => {
  const { id } = request.params as { id: string };
  const project = await getProject(id);
  if (project === undefined) return fail(reply, "Project not found.", 404);
  return { entries: await listFiles(project.path, queryString(request, "path")) };
});

app.get("/api/projects/:id/file", async (request, reply) => {
  const { id } = request.params as { id: string };
  const project = await getProject(id);
  if (project === undefined) return fail(reply, "Project not found.", 404);
  return readTextFile(project.path, queryString(request, "path"));
});

app.put("/api/projects/:id/file", async (request, reply) => {
  const { id } = request.params as { id: string };
  const project = await getProject(id);
  if (project === undefined) return fail(reply, "Project not found.", 404);
  const body = (request.body ?? {}) as Record<string, unknown>;
  if (typeof body["path"] !== "string" || typeof body["content"] !== "string") {
    return fail(reply, "Path and content are required.");
  }
  await writeTextFile(project.path, body["path"], body["content"]);
  return { ok: true };
});

// --- directory suggestions for the project path field ---

function tildePath(path: string): string {
  const home = homedir();
  if (path === home) return "~";
  return path.startsWith(home + sep) ? `~${path.slice(home.length)}` : path;
}

app.get("/api/dirs", async (request) => {
  const q = queryString(request, "q");
  const root = queryString(request, "root") || "~";
  const input = q.startsWith("/") || q.startsWith("~") ? q : join(expandHome(root), q);
  const expanded = resolve(expandHome(input));
  const trailing = q === "" || q === "~" || q.endsWith("/");
  const dir = trailing ? expanded : dirname(expanded);
  const prefix = trailing ? "" : (expanded.slice(dir.length).replace(/^\//, "")).toLowerCase();
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const dirs = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter((name) => (prefix.startsWith(".") || !name.startsWith(".")) && name.toLowerCase().startsWith(prefix))
    .sort((a, b) => a.localeCompare(b))
    .slice(0, 12)
    .map((name) => tildePath(join(dir, name)));
  return { dirs };
});

// --- static client ---

const contentTypes: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

app.get("/api/version", async (_request, reply) => {
  const files = ["index.html", "app.js", "styles.css"];
  const times = await Promise.all(files.map(async (name) => (await stat(join(clientDir, name))).mtimeMs));
  return reply.header("cache-control", "no-store").send({ version: String(Math.max(...times)) });
});

app.get("/", async (_request, reply) =>
  reply.header("cache-control", "no-store").type("text/html; charset=utf-8").send(await readFile(join(clientDir, "index.html"))),
);

app.get("/:file", async (request, reply) => {
  const { file } = request.params as { file: string };
  if (file.includes("..") || file.includes("/")) return fail(reply, "Not found.", 404);
  const type = contentTypes[extname(file)];
  if (type === undefined) return fail(reply, "Not found.", 404);
  try {
    return reply.header("cache-control", "no-store").type(type).send(await readFile(join(clientDir, file)));
  } catch {
    return fail(reply, "Not found.", 404);
  }
});

await app.listen({ host, port });

// Relay daemon session events to browser clients.
const wss = new WebSocketServer({
  server: app.server,
  path: "/ws",
  verifyClient: (info, done) => {
    const hostHeader = info.req.headers.host;
    const ok =
      hostAllowed(hostHeader) &&
      originAllowed(info.req.headers.origin, hostHeader) &&
      (token === "" || tokenMatches(token, tokenFromHeaders(info.req.headers)));
    done(ok, ok ? undefined : 403, ok ? undefined : "Forbidden");
  },
});
wss.on("connection", (socket) => {
  browserSockets.add(socket);
  socket.on("close", () => browserSockets.delete(socket));
});

function connectDaemon(): void {
  const socket = new WebSocket(`ws://127.0.0.1:${daemonPort}/events`);
  socket.on("message", (raw) => {
    const text = raw.toString();
    for (const client of browserSockets) {
      if (client.readyState === 1) client.send(text);
    }
  });
  socket.on("close", () => setTimeout(connectDaemon, 1000));
  socket.on("error", () => socket.close());
}
connectDaemon();

console.log(`tau listening on http://${host}:${port}`);
