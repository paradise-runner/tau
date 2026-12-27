import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import {
  createAgentSession,
  type DefaultResourceLoader,
  getAgentDir,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import Fastify from "fastify";
import { WebSocketServer, type WebSocket } from "ws";
import { createAskUserTool } from "./askUserTool.ts";
import { createReviewTools } from "./reviewTools.ts";
import type { ReviewSessionMeta } from "./reviews.ts";
import { hostAllowed, originAllowed } from "./auth.ts";
import { casualDir, piSessionDir, sessionsFile, settingsFile } from "./paths.ts";
import { getProject } from "./projects.ts";
import { filteredSessionResources } from "./skills.ts";
import { readJson, writeJson } from "./store.ts";
import { isUnread } from "./runState.ts";
import { settleStatus, type SessionStatus } from "./status.ts";
import type { AgentSession } from "@earendil-works/pi-coding-agent";

const ALL_THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

export interface SessionRecord {
  id: string;
  kind: "casual" | "project" | "review";
  projectId: string | null;
  review?: ReviewSessionMeta;
  cwd: string;
  file: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  archivedAt?: number;
  status?: SessionStatus;
  finishedAt?: number;
  readAt?: number;
}

export type SessionInfo = SessionRecord & { isStreaming: boolean };

interface DaemonSettings {
  autoArchiveDays: number;
}

export type ClientBlock =
  | { type: "text"; text: string }
  | { type: "thinking"; text: string }
  | { type: "toolCall"; id?: string; name: string; args: string }
  | { type: "image"; data?: string; mimeType?: string };

export interface ClientMessage {
  role: "user" | "assistant" | "toolResult" | "other";
  blocks: ClientBlock[];
  toolName?: string;
  toolCallId?: string;
  details?: unknown;
  isError?: boolean;
  errorMessage?: string;
  stopReason?: string;
  timestamp?: number;
}

export interface ModelInfo {
  provider: string;
  id: string;
  name: string;
  reasoning: boolean;
}

export interface ChatState {
  model: ModelInfo | null;
  thinkingLevel: string;
  thinkingLevels: string[];
}

interface LiveSession {
  session: AgentSession;
  unsubscribe: () => void;
}

const port = Number(process.env["TAU_DAEMON_PORT"] ?? 8605);
const app = Fastify({ logger: { level: "warn" }, bodyLimit: 16 * 1024 * 1024 });
const sockets = new Set<WebSocket>();
const live = new Map<string, LiveSession>();
const opening = new Map<string, Promise<AgentSession>>();
let records: SessionRecord[] = [];
let daemonSettings: DaemonSettings = { autoArchiveDays: 0 };
let saveChain: Promise<void> = Promise.resolve();

function broadcast(message: unknown): void {
  const data = JSON.stringify(message);
  for (const socket of sockets) {
    if (socket.readyState === 1) socket.send(data);
  }
}

function save(): Promise<void> {
  saveChain = saveChain
    .then(() => writeJson(sessionsFile(), records))
    .catch((error: unknown) => {
      console.error("tau daemon: failed to save sessions", error);
    });
  return saveChain;
}

function findRecord(id: string): SessionRecord | undefined {
  return records.find((record) => record.id === id);
}

// Bulk and scheduled archiving skip streaming sessions; manual archive aborts first.
async function archiveOlderThan(days: number): Promise<number> {
  const cutoff = Date.now() - days * 86_400_000;
  let count = 0;
  for (const record of records) {
    if (record.archivedAt !== undefined || record.updatedAt > cutoff) continue;
    if (record.kind === "review") continue;
    if (live.get(record.id)?.session.isStreaming === true) continue;
    record.archivedAt = Date.now();
    count += 1;
  }
  if (count > 0) {
    await save();
    broadcast({ type: "sessions_changed" });
  }
  return count;
}

function notifyReviewSettled(record: SessionRecord): void {
  if (record.kind !== "review" || record.review === undefined) return;
  const base = `http://127.0.0.1:${process.env["TAU_PORT"] ?? 8604}`;
  void fetch(`${base}/api/reviews/internal/session-settled`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      repoPath: record.review.repoPath,
      number: record.review.number,
      sessionId: record.id,
      status: record.status ?? "done",
      finishedAt: record.finishedAt,
    }),
  }).catch(() => undefined);
}

function subscribeSession(record: SessionRecord, session: AgentSession): () => void {
  return session.subscribe((event) => {
    broadcast({ type: "session_event", sessionId: record.id, event });
    if (event.type === "session_info_changed" && typeof event.name === "string" && event.name !== "") {
      record.title = event.name;
      void save().then(() => broadcast({ type: "sessions_changed" }));
    }
    if (event.type === "agent_start") {
      if (record.status !== undefined || record.finishedAt !== undefined) {
        delete record.status;
        delete record.finishedAt;
        void save();
      }
      broadcast({ type: "sessions_changed" });
    } else if (event.type === "agent_settled") {
      record.status = settleStatus(session.messages as unknown[], event.aborted);
      record.finishedAt = Date.now();
      void save().then(() => broadcast({ type: "sessions_changed" }));
      notifyReviewSettled(record);
    }
  });
}

async function projectSkillOptions(projectId: string | null, cwd: string): Promise<Record<string, never> | { settingsManager: SettingsManager; resourceLoader: DefaultResourceLoader }> {
  if (projectId === null) return {};
  const disabled = (await getProject(projectId))?.disabledSkills ?? [];
  if (disabled.length === 0) return {};
  return filteredSessionResources(cwd, disabled);
}

async function ensureSession(record: SessionRecord): Promise<AgentSession> {
  const existing = live.get(record.id);
  if (existing !== undefined) return existing.session;
  const pending = opening.get(record.id);
  if (pending !== undefined) return pending;
  const promise = (async () => {
    const sessionManager = SessionManager.open(record.file, piSessionDir());
    const { session } = await createAgentSession({
      cwd: record.cwd,
      sessionManager,
      modelRuntime,
      customTools: [createAskUserTool(), ...(record.kind === "review" && record.review !== undefined ? createReviewTools(record.review, record.id) : [])],
      ...(await projectSkillOptions(record.projectId, record.cwd)),
    });
    const unsubscribe = subscribeSession(record, session);
    live.set(record.id, { session, unsubscribe });
    return session;
  })();
  opening.set(record.id, promise);
  try {
    return await promise;
  } finally {
    opening.delete(record.id);
  }
}

app.addHook("onRequest", async (request, reply) => {
  const hostHeader = request.headers.host;
  if (!hostAllowed(hostHeader) || !originAllowed(request.headers.origin, hostHeader)) {
    return reply.code(403).send({ error: "Forbidden." });
  }
});

function projectMessage(raw: unknown): ClientMessage | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const message = raw as Record<string, unknown>;
  const role = message["role"];
  if (role === "system") return undefined;
  const blocks: ClientBlock[] = [];
  const content = message["content"];
  if (typeof content === "string" && content !== "") {
    blocks.push({ type: "text", text: content });
  } else if (Array.isArray(content)) {
    for (const block of content) {
      if (typeof block !== "object" || block === null) continue;
      const item = block as Record<string, unknown>;
      if (item["type"] === "text" && typeof item["text"] === "string") {
        blocks.push({ type: "text", text: item["text"] });
      } else if (item["type"] === "thinking" && typeof item["thinking"] === "string") {
        blocks.push({ type: "thinking", text: item["thinking"] });
      } else if (item["type"] === "toolCall") {
        const args = typeof item["arguments"] === "object" ? JSON.stringify(item["arguments"]) : "";
        blocks.push({
          type: "toolCall",
          ...(typeof item["id"] === "string" ? { id: item["id"] } : {}),
          name: String(item["name"] ?? "tool"),
          args: args.length > 300 ? `${args.slice(0, 300)}…` : args,
        });
      } else if (item["type"] === "image") {
        if (typeof item["data"] === "string" && typeof item["mimeType"] === "string") {
          blocks.push({ type: "image", data: item["data"], mimeType: item["mimeType"] });
        } else {
          blocks.push({ type: "image" });
        }
      }
    }
  }
  const projected: ClientMessage = {
    role: role === "user" || role === "assistant" || role === "toolResult" ? role : "other",
    blocks,
    timestamp: typeof message["timestamp"] === "number" ? message["timestamp"] : undefined,
  };
  if (role === "toolResult") {
    projected.toolName = String(message["toolName"] ?? "tool");
    projected.isError = message["isError"] === true;
    if (typeof message["toolCallId"] === "string") projected.toolCallId = message["toolCallId"];
    if (projected.toolName === "ask_user" && typeof message["details"] === "object" && message["details"] !== null) {
      const details = message["details"] as Record<string, unknown>;
      if (typeof details["ask"] === "object" && details["ask"] !== null) projected.details = { ask: details["ask"] };
    }
  }
  if (role === "assistant") {
    if (typeof message["errorMessage"] === "string") projected.errorMessage = message["errorMessage"];
    if (typeof message["stopReason"] === "string") projected.stopReason = message["stopReason"];
  }
  return projected;
}

function deriveTitle(text: string): string {
  const line = text.trim().split("\n")[0]?.trim() ?? "";
  const clean = line.replace(/\s+/g, " ");
  return clean.length > 56 ? `${clean.slice(0, 56)}…` : clean || "New chat";
}

function describeModel(model: { provider: string; id: string; name?: string; reasoning?: boolean } | undefined): ModelInfo | null {
  if (model === undefined) return null;
  return {
    provider: model.provider,
    id: model.id,
    name: model.name ?? model.id,
    reasoning: model.reasoning === true,
  };
}

function levelsForModel(reasoning: boolean): string[] {
  return reasoning ? [...ALL_THINKING_LEVELS] : ["off"];
}

function diskState(record: SessionRecord): ChatState {
  const sessionManager = SessionManager.open(record.file, piSessionDir());
  let selected: { provider: string; id: string } | undefined;
  let thinking: string | undefined;
  for (const entry of sessionManager.getBranch()) {
    if (entry.type === "model_change") selected = { provider: entry.provider, id: entry.modelId };
    else if (entry.type === "thinking_level_change") thinking = entry.thinkingLevel;
  }
  let model = selected === undefined ? undefined : modelRuntime.getModel(selected.provider, selected.id);
  let thinkingLevel = thinking;
  if (model === undefined || thinkingLevel === undefined) {
    const settings = SettingsManager.create(record.cwd, getAgentDir());
    if (model === undefined) {
      const provider = settings.getDefaultProvider();
      const modelId = settings.getDefaultModel();
      model = provider !== undefined && modelId !== undefined
        ? modelRuntime.getModel(provider, modelId)
        : undefined;
      model ??= availableModels[0];
    }
    thinkingLevel ??= settings.getDefaultThinkingLevel() ?? "medium";
  }
  return {
    model: describeModel(model),
    thinkingLevel,
    thinkingLevels: levelsForModel(model?.reasoning === true),
  };
}

function liveState(session: AgentSession): ChatState {
  return {
    model: describeModel(session.model),
    thinkingLevel: session.thinkingLevel,
    thinkingLevels: session.getAvailableThinkingLevels(),
  };
}

interface CostSummary {
  cost: number;
  estimated: boolean;
}

function addUsageCost(summary: CostSummary, usage: unknown): void {
  if (typeof usage !== "object" || usage === null) return;
  const rawCost = (usage as Record<string, unknown>)["cost"];
  if (typeof rawCost !== "object" || rawCost === null) return;
  const cost = rawCost as Record<string, unknown>;
  const value = cost["total"];
  if (typeof value !== "number" || !Number.isFinite(value)) return;
  summary.cost += value;
  // Pi overwrites total only when the provider reports billed cost; otherwise it is a catalog estimate.
  if (value > 0 && cost["totalFromProvider"] !== true) summary.estimated = true;
}

function sumCost(entries: unknown[]): CostSummary {
  const summary: CostSummary = { cost: 0, estimated: false };
  for (const raw of entries) {
    if (typeof raw !== "object" || raw === null) continue;
    const entry = raw as Record<string, unknown>;
    if (entry["type"] === "usage") addUsageCost(summary, entry["usage"]);
    else if (entry["type"] === "branch_summary" || entry["type"] === "compaction") addUsageCost(summary, entry["usage"]);
    else if (entry["type"] === "message") {
      const message = entry["message"];
      if (typeof message !== "object" || message === null) continue;
      const role = (message as Record<string, unknown>)["role"];
      if (role === "assistant" || role === "toolResult") addUsageCost(summary, (message as Record<string, unknown>)["usage"]);
    }
  }
  return summary;
}

function readHistory(record: SessionRecord): { messages: ClientMessage[]; cost: CostSummary } {
  const sessionManager = SessionManager.open(record.file, piSessionDir());
  const raw = sessionManager.buildSessionContext().messages;
  return {
    cost: sumCost(sessionManager.getEntries() as unknown[]),
    messages: raw
      .map((message) => projectMessage(message))
      .filter((message): message is ClientMessage => message !== undefined),
  };
}

export interface CommandInfo {
  name: string;
  description: string;
  argumentHint?: string;
  source: "prompt" | "extension";
}

async function diskPromptTemplates(cwd: string): Promise<CommandInfo[]> {
  const commands: CommandInfo[] = [];
  const dirs = [join(getAgentDir(), "prompts"), join(cwd, ".pi", "prompts")];
  for (const dir of dirs) {
    let files: string[];
    try {
      files = await readdir(dir);
    } catch {
      continue;
    }
    for (const file of files) {
      if (!file.endsWith(".md")) continue;
      let description = "";
      let argumentHint: string | undefined;
      try {
        const text = (await readFile(join(dir, file), "utf8")).slice(0, 4096);
        const frontmatter = /^---\n([\s\S]*?)\n---/.exec(text);
        if (frontmatter !== null) {
          const descriptionMatch = /^description:\s*(.*)$/m.exec(frontmatter[1]);
          if (descriptionMatch !== null) description = descriptionMatch[1].trim().replace(/^["']|["']$/g, "");
          const hintMatch = /^argument-hint:\s*(.*)$/m.exec(frontmatter[1]);
          if (hintMatch !== null) argumentHint = hintMatch[1].trim().replace(/^["']|["']$/g, "");
        }
        if (description === "") {
          const body = frontmatter === null ? text : text.slice(frontmatter[0].length);
          description = body.split("\n").map((line) => line.trim()).find((line) => line !== "") ?? "";
        }
      } catch {
        continue;
      }
      commands.push({ name: file.slice(0, -3), description, ...(argumentHint === undefined ? {} : { argumentHint }), source: "prompt" });
    }
  }
  return commands;
}

function liveCommands(session: AgentSession): CommandInfo[] {
  const commands: CommandInfo[] = [];
  const seen = new Set<string>();
  for (const template of session.promptTemplates) {
    if (seen.has(template.name)) continue;
    seen.add(template.name);
    commands.push({
      name: template.name,
      description: template.description ?? "",
      ...(template.argumentHint === undefined ? {} : { argumentHint: template.argumentHint }),
      source: "prompt",
    });
  }
  try {
    for (const command of session.extensionRunner.getRegisteredCommands()) {
      const name = command.invocationName || command.name;
      if (seen.has(name)) continue;
      seen.add(name);
      commands.push({ name, description: command.description ?? "", source: "extension" });
    }
  } catch {
    // Extension runtime may not be ready; templates are still usable.
  }
  return commands;
}

app.get("/health", async () => ({ ok: true, sessions: records.length }));

app.get("/models", async () => ({
  models: availableModels.map((model) => describeModel(model)),
}));

app.get("/sessions", async () =>
  [...records]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map((record) => ({
      ...record,
      isStreaming: live.get(record.id)?.session.isStreaming ?? false,
    })),
);

app.post("/sessions", async (request, reply) => {
  const body = (request.body ?? {}) as Record<string, unknown>;
  const kind = body["kind"] === "project" ? "project" : body["kind"] === "review" ? "review" : "casual";
  let cwd: string;
  let review: ReviewSessionMeta | undefined;
  if (kind === "project") {
    if (typeof body["cwd"] !== "string" || body["cwd"].trim() === "") {
      return reply.code(400).send({ error: "cwd is required for project sessions." });
    }
    cwd = body["cwd"];
  } else if (kind === "review") {
    const rawReview = typeof body["review"] === "object" && body["review"] !== null ? (body["review"] as Record<string, unknown>) : undefined;
    if (
      typeof body["cwd"] !== "string" || body["cwd"].trim() === "" || rawReview === undefined ||
      typeof rawReview["repoPath"] !== "string" || typeof rawReview["number"] !== "number" ||
      (rawReview["role"] !== "review" && rawReview["role"] !== "plan" && rawReview["role"] !== "apply") ||
      typeof rawReview["repoDisplay"] !== "string" || typeof rawReview["worktreePath"] !== "string" ||
      typeof rawReview["url"] !== "string"
    ) {
      return reply.code(400).send({ error: "cwd and review metadata are required for review sessions." });
    }
    cwd = body["cwd"];
    review = {
      repoPath: rawReview["repoPath"],
      number: rawReview["number"],
      role: rawReview["role"],
      repoDisplay: rawReview["repoDisplay"],
      worktreePath: rawReview["worktreePath"],
      url: rawReview["url"],
    };
  } else {
    cwd = casualDir();
    await mkdir(cwd, { recursive: true });
  }
  await mkdir(piSessionDir(), { recursive: true });
  const sessionManager = SessionManager.create(cwd, piSessionDir());
  const projectId = kind === "project" && typeof body["projectId"] === "string" ? body["projectId"] : null;
  const { session } = await createAgentSession({
    cwd,
    sessionManager,
    modelRuntime,
    customTools: [createAskUserTool(), ...(kind === "review" && review !== undefined ? createReviewTools(review, () => session.sessionId) : [])],
    ...(await projectSkillOptions(projectId, cwd)),
  });
  const id = session.sessionId;
  const file = session.sessionFile ?? sessionManager.getSessionFile();
  if (file === undefined) throw new Error("New Pi session has no session file.");
  const now = Date.now();
  const title = typeof body["title"] === "string" && body["title"].trim() !== "" ? body["title"].trim().slice(0, 120) : "New chat";
  const record: SessionRecord = {
    id,
    kind,
    projectId,
    ...(review === undefined ? {} : { review }),
    cwd,
    file,
    title,
    createdAt: now,
    updatedAt: now,
  };
  records.push(record);
  await save();
  const unsubscribe = subscribeSession(record, session);
  live.set(id, { session, unsubscribe });
  broadcast({ type: "sessions_changed" });
  return record;
});

function contextFromUsage(usage: Record<string, unknown> | undefined, contextWindow: number) {
  if (usage === undefined || !(contextWindow > 0)) return null;
  const total = typeof usage["totalTokens"] === "number" && usage["totalTokens"] > 0
    ? usage["totalTokens"]
    : ["input", "output", "cacheRead", "cacheWrite"].reduce((sum, key) => sum + (typeof usage[key] === "number" ? usage[key] : 0), 0);
  if (!(total > 0)) return null;
  return { tokens: total, percent: (total / contextWindow) * 100, contextWindow };
}

function diskContextUsage(record: SessionRecord) {
  const sessionManager = SessionManager.open(record.file, piSessionDir());
  const raw = sessionManager.buildSessionContext().messages as unknown[];
  let usage: Record<string, unknown> | undefined;
  for (let index = raw.length - 1; index >= 0; index -= 1) {
    const message = raw[index] as Record<string, unknown> | undefined;
    if (message?.["role"] !== "assistant") continue;
    if (message["stopReason"] === "aborted" || message["stopReason"] === "error") continue;
    if (typeof message["usage"] === "object" && message["usage"] !== null) {
      usage = message["usage"] as Record<string, unknown>;
      break;
    }
  }
  const state = diskState(record);
  const model = state.model === null ? undefined : modelRuntime.getModel(state.model.provider, state.model.id);
  return contextFromUsage(usage, model?.contextWindow ?? 0);
}

app.get("/sessions/:id/messages", async (request, reply) => {
  const { id } = request.params as { id: string };
  const record = findRecord(id);
  if (record === undefined) return reply.code(404).send({ error: "Session not found." });
  const loaded = live.get(id);
  if (loaded === undefined) {
    // History is read straight from the Pi session file: no agent session spin-up.
    const history = readHistory(record);
    return { messages: history.messages, cost: history.cost.cost, costEstimated: history.cost.estimated, isStreaming: false, context: diskContextUsage(record) };
  }
  const session = loaded.session;
  // The in-progress assistant message lives outside session.messages until message_end.
  const streaming = session.state.streamingMessage;
  const raw = streaming === undefined ? session.messages : [...session.messages, streaming];
  const messages = raw
    .map((message) => projectMessage(message))
    .filter((message): message is ClientMessage => message !== undefined);
  const usage = session.getContextUsage();
  const cost = sumCost(session.sessionManager.getEntries() as unknown[]);
  return {
    messages,
    cost: cost.cost,
    costEstimated: cost.estimated,
    isStreaming: session.isStreaming,
    context: usage === undefined ? null : { tokens: usage.tokens, percent: usage.percent, contextWindow: usage.contextWindow },
  };
});

app.get("/sessions/:id/commands", async (request, reply) => {
  const { id } = request.params as { id: string };
  const record = findRecord(id);
  if (record === undefined) return reply.code(404).send({ error: "Session not found." });
  const loaded = live.get(id);
  return { commands: loaded === undefined ? await diskPromptTemplates(record.cwd) : liveCommands(loaded.session) };
});

app.get("/sessions/:id/state", async (request, reply) => {
  const { id } = request.params as { id: string };
  const record = findRecord(id);
  if (record === undefined) return reply.code(404).send({ error: "Session not found." });
  const loaded = live.get(id);
  return loaded === undefined ? diskState(record) : liveState(loaded.session);
});

app.post("/sessions/:id/model", async (request, reply) => {
  const { id } = request.params as { id: string };
  const record = findRecord(id);
  if (record === undefined) return reply.code(404).send({ error: "Session not found." });
  const body = (request.body ?? {}) as Record<string, unknown>;
  const provider = typeof body["provider"] === "string" ? body["provider"] : "";
  const modelId = typeof body["id"] === "string" ? body["id"] : "";
  const model = modelRuntime.getModel(provider, modelId);
  if (model === undefined || !availableModels.some((item) => item.provider === provider && item.id === modelId)) {
    return reply.code(404).send({ error: "Unknown or unavailable model." });
  }
  const session = await ensureSession(record);
  await session.setModel(model);
  return liveState(session);
});

app.post("/sessions/:id/thinking", async (request, reply) => {
  const { id } = request.params as { id: string };
  const record = findRecord(id);
  if (record === undefined) return reply.code(404).send({ error: "Session not found." });
  const body = (request.body ?? {}) as Record<string, unknown>;
  const level = typeof body["level"] === "string" ? body["level"] : "";
  const session = await ensureSession(record);
  if (!session.getAvailableThinkingLevels().map(String).includes(level)) {
    return reply.code(400).send({ error: "Unsupported thinking level for this model." });
  }
  session.setThinkingLevel(level as Parameters<AgentSession["setThinkingLevel"]>[0]);
  return liveState(session);
});

app.patch("/sessions/:id", async (request, reply) => {
  const { id } = request.params as { id: string };
  const record = findRecord(id);
  if (record === undefined) return reply.code(404).send({ error: "Session not found." });
  const body = (request.body ?? {}) as Record<string, unknown>;
  const hasTitle = typeof body["title"] === "string";
  const archived = typeof body["archived"] === "boolean" ? body["archived"] : undefined;
  const read = body["read"] === true;
  if (!hasTitle && archived === undefined && !read) return reply.code(400).send({ error: "Title, archived or read is required." });
  let changed = false;
  if (hasTitle) {
    const title = (body["title"] as string).trim().slice(0, 120);
    if (title === "") return reply.code(400).send({ error: "Title is required." });
    record.title = title;
    record.updatedAt = Date.now();
    changed = true;
  }
  if (archived === true && record.archivedAt === undefined) {
    const loaded = live.get(id);
    if (loaded?.session.isStreaming === true) await loaded.session.abort();
    record.archivedAt = Date.now();
    changed = true;
  } else if (archived === false && record.archivedAt !== undefined) {
    delete record.archivedAt;
    changed = true;
  }
  if (read && isUnread(record)) {
    record.readAt = Date.now();
    changed = true;
  }
  if (!changed) return record;
  await save();
  broadcast({ type: "sessions_changed" });
  return record;
});

app.post("/sessions/archive", async (request, reply) => {
  const body = (request.body ?? {}) as Record<string, unknown>;
  const days = body["olderThanDays"];
  if (typeof days !== "number" || !Number.isFinite(days) || days <= 0) {
    return reply.code(400).send({ error: "olderThanDays must be a positive number." });
  }
  return { archived: await archiveOlderThan(days) };
});

app.get("/settings", async () => daemonSettings);

app.patch("/settings", async (request, reply) => {
  const body = (request.body ?? {}) as Record<string, unknown>;
  const days = body["autoArchiveDays"];
  if (typeof days !== "number" || !Number.isFinite(days) || days < 0) {
    return reply.code(400).send({ error: "autoArchiveDays must be zero or a positive number." });
  }
  daemonSettings = { autoArchiveDays: Math.floor(days) };
  await writeJson(settingsFile(), daemonSettings);
  if (daemonSettings.autoArchiveDays > 0) await archiveOlderThan(daemonSettings.autoArchiveDays);
  return daemonSettings;
});

app.post("/sessions/:id/prompt", async (request, reply) => {
  const { id } = request.params as { id: string };
  const body = (request.body ?? {}) as Record<string, unknown>;
  const text = typeof body["text"] === "string" ? body["text"].trim() : "";
  const images: Array<{ type: "image"; data: string; mimeType: string }> = [];
  if (Array.isArray(body["images"])) {
    for (const raw of body["images"]) {
      if (typeof raw !== "object" || raw === null) continue;
      const item = raw as Record<string, unknown>;
      if (typeof item["data"] === "string" && typeof item["mimeType"] === "string") {
        images.push({ type: "image", data: item["data"], mimeType: item["mimeType"] });
      }
    }
  }
  if (text === "" && images.length === 0) return reply.code(400).send({ error: "Prompt text is required." });
  const record = findRecord(id);
  if (record === undefined) return reply.code(404).send({ error: "Session not found." });
  const session = await ensureSession(record);
  if (record.title === "New chat") record.title = deriveTitle(text === "" ? "[image]" : text);
  record.updatedAt = Date.now();
  delete record.status;
  delete record.finishedAt;
  await save();
  broadcast({ type: "sessions_changed" });
  const streamingBehavior = body["mode"] === "steer" ? "steer" : "followUp";
  const run = session.prompt(text, {
    ...(images.length === 0 ? {} : { images }),
    ...(session.isStreaming ? { streamingBehavior } : {}),
  });
  run.catch((error: unknown) => {
    record.status = "error";
    record.finishedAt = Date.now();
    void save().then(() => broadcast({ type: "sessions_changed" }));
    broadcast({
      type: "session_event",
      sessionId: id,
      event: { type: "tau_notice", message: error instanceof Error ? error.message : String(error) },
    });
  });
  return { ok: true, isStreaming: session.isStreaming };
});

app.post("/sessions/:id/queue/remove", async (request, reply) => {
  const { id } = request.params as { id: string };
  const body = (request.body ?? {}) as Record<string, unknown>;
  const kind = body["kind"] === "steer" ? "steer" : body["kind"] === "followUp" ? "followUp" : null;
  const index = typeof body["index"] === "number" ? body["index"] : -1;
  if (kind === null || !Number.isInteger(index) || index < 0) return reply.code(400).send({ error: "Queue item is required." });
  const record = findRecord(id);
  if (record === undefined) return reply.code(404).send({ error: "Session not found." });
  const loaded = live.get(id);
  if (loaded === undefined) return { ok: true, steering: [], followUp: [] };
  // shortcut: pi only exposes clearQueue(); remove one entry from its private arrays until a public dequeue API exists.
  const session = loaded.session as unknown as {
    _steeringMessages: string[];
    _followUpMessages: string[];
    _queuedMessagesWithImages: Set<unknown>;
    _emitQueueUpdate: () => void;
    agent: {
      steeringQueue: { messages: Array<{ content?: unknown }> };
      followUpQueue: { messages: Array<{ content?: unknown }> };
    };
  };
  const texts = kind === "steer" ? session._steeringMessages : session._followUpMessages;
  const queue = kind === "steer" ? session.agent.steeringQueue.messages : session.agent.followUpQueue.messages;
  if (!Array.isArray(texts) || index >= texts.length || !Array.isArray(queue)) {
    return reply.code(404).send({ error: "Queued message not found." });
  }
  const target = texts[index];
  texts.splice(index, 1);
  const messageText = (message: { content?: unknown }): string => {
    if (typeof message.content === "string") return message.content;
    if (!Array.isArray(message.content)) return "";
    const block = message.content.find((item) => typeof item === "object" && item !== null && (item as { type?: unknown }).type === "text");
    return block !== undefined && typeof (block as { text?: unknown }).text === "string" ? (block as { text: string }).text : "";
  };
  let queueIndex = queue.length === texts.length + 1 ? index : queue.findIndex((message) => messageText(message) === target);
  if (queueIndex < 0 || queueIndex >= queue.length) queueIndex = Math.min(index, queue.length - 1);
  if (queueIndex >= 0) {
    const [removed] = queue.splice(queueIndex, 1);
    if (removed !== undefined) session._queuedMessagesWithImages.delete(removed);
  }
  session._emitQueueUpdate();
  return { ok: true, steering: [...session._steeringMessages], followUp: [...session._followUpMessages] };
});

app.post("/sessions/:id/abort", async (request, reply) => {
  const { id } = request.params as { id: string };
  const record = findRecord(id);
  if (record === undefined) return reply.code(404).send({ error: "Session not found." });
  const session = await ensureSession(record);
  await session.abort();
  return { ok: true };
});

app.delete("/sessions/:id", async (request, reply) => {
  const { id } = request.params as { id: string };
  const record = findRecord(id);
  if (record === undefined) return reply.code(404).send({ error: "Session not found." });
  const loaded = live.get(id);
  if (loaded !== undefined) {
    loaded.unsubscribe();
    loaded.session.dispose();
    live.delete(id);
  }
  await unlink(record.file).catch(() => undefined);
  records = records.filter((item) => item.id !== id);
  await save();
  broadcast({ type: "sessions_changed" });
  return { ok: true };
});

records = (await readJson<SessionRecord[]>(sessionsFile(), [])).filter((record) => existsSync(record.file));
await save();
const storedSettings = await readJson<Partial<DaemonSettings>>(settingsFile(), {});
const storedDays = storedSettings.autoArchiveDays;
if (typeof storedDays === "number" && Number.isFinite(storedDays) && storedDays >= 0) {
  daemonSettings = { autoArchiveDays: Math.floor(storedDays) };
}
if (daemonSettings.autoArchiveDays > 0) await archiveOlderThan(daemonSettings.autoArchiveDays);
setInterval(() => {
  if (daemonSettings.autoArchiveDays > 0) void archiveOlderThan(daemonSettings.autoArchiveDays);
}, 6 * 3600_000).unref();

const modelRuntime = await ModelRuntime.create({});
const availableModels = await modelRuntime.getAvailable();

await app.listen({ host: "127.0.0.1", port });
const wss = new WebSocketServer({
  server: app.server,
  path: "/events",
  verifyClient: (info, done) => {
    const hostHeader = info.req.headers.host;
    const ok = hostAllowed(hostHeader) && originAllowed(info.req.headers.origin, hostHeader);
    done(ok, ok ? undefined : 403, ok ? undefined : "Forbidden");
  },
});
wss.on("connection", (socket) => {
  sockets.add(socket);
  socket.on("close", () => sockets.delete(socket));
});
console.log(`tau daemon listening on http://127.0.0.1:${port}`);
