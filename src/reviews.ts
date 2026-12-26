import { randomUUID } from "node:crypto";
import { chmod, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import {
  approvePullRequest,
  detectRepo,
  fetchDetail,
  fetchPr,
  forgeStatus,
  latestByOthers,
  listPrs,
  mergePullRequest,
  prKey,
  replyToThread,
  resolveThread,
  viewerFor,
  type ForgeConfig,
  type ForgeId,
  type ForgeStatus,
  type MergeMethod,
  type NormalizedPr,
  type PrComment,
  type PrDetail,
  type PrThread,
  type RepoInfo,
} from "./forges.ts";
import {
  cleanupWorktrees as cleanupWorktreesImpl,
  discardWorktree,
  ensureWorktree,
  getWorktreeStatus,
  listWorktrees,
  pushWorktree,
  worktreePathFor,
  type WorktreeStatus,
} from "./worktrees.ts";
import { isRunActive, isUnread, type RunState } from "./runState.ts";
import { reviewsFile } from "./paths.ts";
import { readJson, writeJson } from "./store.ts";

export interface ReviewsConfig {
  roots: string[];
  tokens: Record<string, string>;
  types: Record<string, ForgeId>;
}

export interface PublicReviewsConfig {
  roots: string[];
  tokenHosts: string[];
  types: Record<string, ForgeId>;
}

export interface Watermark {
  seenHeadSha?: string;
  seenCommentAt?: number;
  lastSeenAt?: number;
}

export interface PlanSection {
  id: string;
  title: string;
  summary: string;
  files: string[];
  threads: string[];
  reply: string;
  status: "pending" | "applied" | "failed";
  selected: boolean;
  appliedAt?: number;
  commit?: string;
  error?: string;
}

export interface Plan {
  repoPath: string;
  number: number;
  createdAt: number;
  updatedAt: number;
  sessionId?: string;
  reviewRunId?: string;
  sections: PlanSection[];
}

export interface SentEntry {
  at: number;
  type: "push" | "reply" | "resolve" | "approve" | "merge";
  detail: string;
  url?: string;
}

export interface ReviewSessionMeta {
  repoPath: string;
  number: number;
  role: "review" | "plan" | "apply";
  repoDisplay: string;
  worktreePath: string;
  url: string;
}

export interface ReviewFinding {
  title: string;
  severity: string;
  file?: string;
  line?: number;
  body?: string;
}

export type RunRole = "review" | "plan" | "apply";

export interface ReviewRun {
  id: string;
  repoPath: string;
  number: number;
  role: RunRole;
  headSha: string;
  baseRefName: string;
  state: RunState;
  sessionId?: string;
  sectionIds?: string[];
  startedAt: number;
  finishedAt?: number;
  error?: string;
  summary?: string;
  findings?: ReviewFinding[];
  readAt?: number;
  resultChecked?: boolean;
}

export interface ReviewRunView extends ReviewRun {
  unread: boolean;
  stale: boolean;
}

export interface PlanSummary {
  total: number;
  pending: number;
  selected: number;
  applied: number;
  failed: number;
  updatedAt: number;
  reviewRunId?: string;
}

export interface PrView extends NormalizedPr {
  unseenCommits: boolean;
  unseenComments: boolean;
  review?: ReviewRunView;
  planRun?: ReviewRunView;
  applyRun?: ReviewRunView;
  plan?: PlanSummary;
}

export interface ReviewsSnapshot {
  updatedAt: number;
  refreshing: boolean;
  roots: string[];
  repos: RepoInfo[];
  prs: PrView[];
  forges: ForgeStatus[];
  errors: string[];
}

interface CachedSnapshot {
  repos: RepoInfo[];
  prs: NormalizedPr[];
  forges: ForgeStatus[];
  updatedAt: number;
  errors: string[];
}

interface ReviewsData {
  config: ReviewsConfig;
  watermarks: Record<string, Watermark>;
  plans: Record<string, Plan>;
  sent: Record<string, SentEntry[]>;
  runs: Record<string, ReviewRun[]>;
  cache?: CachedSnapshot;
}

export interface PrDetailView {
  pr: PrView;
  detail: PrDetail;
  threads: PrThread[];
  delta: {
    comments: PrComment[];
    commitsChanged: boolean;
    previousHeadSha?: string;
  };
  plan?: Plan;
  review?: ReviewRunView;
  planRun?: ReviewRunView;
  applyRun?: ReviewRunView;
  worktree: WorktreeStatus;
  sent: SentEntry[];
}

const DEFAULT_CONFIG: ReviewsConfig = { roots: ["~/git"], tokens: {}, types: {} };

let data: ReviewsData = { config: DEFAULT_CONFIG, watermarks: {}, plans: {}, sent: {}, runs: {} };
const PROCESS_STARTED_AT = Date.now();
const INTERRUPTED_GRACE_MS = 60_000;
let loadPromise: Promise<void> | undefined;
let refreshPromise: Promise<void> | undefined;
let onChange: () => void = () => undefined;
let refreshing = false;
let reconcileAt = 0;

function daemonBase(): string {
  return `http://127.0.0.1:${process.env["TAU_DAEMON_PORT"] ?? 8605}`;
}

export function initReviews(changeCallback: () => void): void {
  onChange = changeCallback;
}

async function loadData(): Promise<ReviewsData> {
  if (loadPromise === undefined) {
    loadPromise = (async () => {
      const raw = await readJson<Partial<ReviewsData>>(reviewsFile(), {});
      data = {
        config: {
          roots: Array.isArray(raw.config?.roots) ? raw.config.roots : DEFAULT_CONFIG.roots,
          tokens: typeof raw.config?.tokens === "object" && raw.config.tokens !== null ? raw.config.tokens : {},
          types: typeof raw.config?.types === "object" && raw.config.types !== null ? raw.config.types : {},
        },
        watermarks: raw.watermarks ?? {},
        plans: raw.plans ?? {},
        sent: raw.sent ?? {},
        runs: raw.runs ?? {},
        ...(raw.cache === undefined ? {} : { cache: raw.cache }),
      };
    })();
  }
  await loadPromise;
  return data;
}

async function saveData(): Promise<void> {
  await writeJson(reviewsFile(), data);
  await chmod(reviewsFile(), 0o600).catch(() => undefined);
}

function forgeConfig(): ForgeConfig {
  return { tokens: data.config.tokens, types: data.config.types };
}

export function forgeConfigForTests(config: ReviewsConfig): ForgeConfig {
  return { tokens: config.tokens, types: config.types };
}

function expandRoot(root: string): string {
  if (root === "~") return homedir();
  if (root.startsWith("~/")) return join(homedir(), root.slice(2));
  return resolve(root);
}

export async function scanRepos(roots: string[], config: ForgeConfig): Promise<RepoInfo[]> {
  const repoPaths: string[] = [];
  const seen = new Set<string>();
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 4 || repoPaths.length >= 500) return;
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      const child = join(dir, entry.name);
      if (repoPaths.length >= 500) return;
      const gitMeta = await stat(join(child, ".git")).catch(() => undefined);
      if (gitMeta !== undefined) {
        if (!seen.has(child)) {
          seen.add(child);
          repoPaths.push(child);
        }
        continue;
      }
      if (entry.name.startsWith(".")) continue;
      await walk(child, depth + 1);
    }
  };
  for (const root of roots) await walk(expandRoot(root), 0);
  repoPaths.sort();
  const repos: RepoInfo[] = [];
  for (const path of repoPaths) {
    repos.push(await detectRepo(path, basename(path), config));
  }
  return repos;
}

export function unseenFlags(
  pr: Pick<NormalizedPr, "headSha" | "latestCommentAt">,
  wm: Watermark | undefined,
): { unseenCommits: boolean; unseenComments: boolean } {
  return {
    unseenCommits: wm?.seenHeadSha !== undefined && pr.headSha !== "" && pr.headSha !== wm.seenHeadSha,
    unseenComments: wm?.seenCommentAt !== undefined && pr.latestCommentAt !== undefined && pr.latestCommentAt > wm.seenCommentAt,
  };
}

function withUnseen(pr: NormalizedPr, watermarks: Record<string, Watermark>): PrView {
  return { ...pr, ...unseenFlags(pr, watermarks[pr.key]) };
}

export function reviewView(run: ReviewRun, prHeadSha: string): ReviewRunView {
  return {
    ...run,
    unread: !isRunActive(run) && isUnread(run),
    stale: run.state === "done" && run.headSha !== "" && prHeadSha !== "" && run.headSha !== prHeadSha,
  };
}

function latestRunByRole(key: string, role: RunRole): ReviewRun | undefined {
  const runs = data.runs[key] ?? [];
  for (let index = runs.length - 1; index >= 0; index -= 1) {
    if (runs[index]?.role === role) return runs[index];
  }
  return undefined;
}

function latestReviewRun(key: string): ReviewRun | undefined {
  return latestRunByRole(key, "review");
}

/** Latest completed review run on the given head commit (skips failed/stopped and stale runs). */
function currentReviewRun(key: string, headSha?: string): ReviewRun | undefined {
  const runs = data.runs[key] ?? [];
  for (let index = runs.length - 1; index >= 0; index -= 1) {
    const run = runs[index];
    if (run === undefined || run.role !== "review" || run.state !== "done") continue;
    if (headSha !== undefined && headSha !== "" && run.headSha !== "" && run.headSha !== headSha) continue;
    return run;
  }
  return undefined;
}

function latestActiveRun(key: string): ReviewRun | undefined {
  const runs = data.runs[key] ?? [];
  for (let index = runs.length - 1; index >= 0; index -= 1) {
    const run = runs[index];
    if (run !== undefined && isRunActive(run)) return run;
  }
  return undefined;
}

function planSummaryFor(key: string): PlanSummary | undefined {
  const plan = data.plans[key];
  if (plan === undefined) return undefined;
  const pending = plan.sections.filter((section) => section.status === "pending");
  return {
    total: plan.sections.length,
    pending: pending.length,
    selected: pending.filter((section) => section.selected).length,
    applied: plan.sections.filter((section) => section.status === "applied").length,
    failed: plan.sections.filter((section) => section.status === "failed").length,
    updatedAt: plan.updatedAt,
    ...(plan.reviewRunId === undefined ? {} : { reviewRunId: plan.reviewRunId }),
  };
}

function roleNoun(role: RunRole): string {
  return role === "plan" ? "Planning" : role === "apply" ? "Addressing" : "Review";
}

function mapSettledStatus(status: string): RunState {
  if (status === "waiting") return "waiting";
  if (status === "error") return "error";
  if (status === "stopped") return "stopped";
  return "done";
}

function buildPrView(pr: NormalizedPr): PrView {
  const base = withUnseen(pr, data.watermarks);
  const review = latestReviewRun(pr.key);
  const planRun = latestRunByRole(pr.key, "plan");
  const applyRun = latestRunByRole(pr.key, "apply");
  const plan = planSummaryFor(pr.key);
  return {
    ...base,
    ...(review === undefined ? {} : { review: reviewView(review, pr.headSha) }),
    ...(planRun === undefined ? {} : { planRun: reviewView(planRun, pr.headSha) }),
    ...(applyRun === undefined ? {} : { applyRun: reviewView(applyRun, pr.headSha) }),
    ...(plan === undefined ? {} : { plan }),
  };
}

function markReviewFinished(run: ReviewRun, state: ReviewRun["state"], finishedAt: number, errorMessage?: string): boolean {
  let changed = false;
  if (run.state !== state) {
    run.state = state;
    changed = true;
  }
  if (run.finishedAt !== finishedAt) {
    run.finishedAt = finishedAt;
    changed = true;
  }
  if (state === "error" && run.error === undefined) {
    run.error = errorMessage ?? `${roleNoun(run.role)} session ended with an error.`;
    changed = true;
  }
  if (state === "stopped" && run.error === undefined) {
    run.error = errorMessage ?? `${roleNoun(run.role)} was stopped.`;
    changed = true;
  }
  return changed;
}

async function captureRunSummary(run: ReviewRun): Promise<boolean> {
  if (run.sessionId === undefined) return false;
  const body = await daemonJson<{ messages?: Array<{ role?: string; blocks?: Array<{ type?: string; text?: string }> }> }>(
    `/sessions/${encodeURIComponent(run.sessionId)}/messages`,
  ).catch(() => undefined);
  if (body === undefined) return false;
  let changed = false;
  if (run.resultChecked !== true) {
    run.resultChecked = true;
    changed = true;
  }
  if ((run.summary === undefined || run.summary === "") && (run.findings === undefined || run.findings.length === 0)) {
    for (let index = (body.messages?.length ?? 0) - 1; index >= 0; index -= 1) {
      const message = body.messages?.[index];
      if (message?.role !== "assistant") continue;
      const text = (message.blocks ?? [])
        .filter((block) => block.type === "text" && typeof block.text === "string")
        .map((block) => block.text ?? "")
        .join("\n")
        .trim();
      if (text !== "") {
        run.summary = text.slice(0, 2000);
        changed = true;
        break;
      }
    }
  }
  return changed;
}

async function reconcileRuns(force = false): Promise<void> {
  await loadData();
  if (!force && Date.now() - reconcileAt < 2000) return;
  reconcileAt = Date.now();
  const sessions = await daemonSessions();
  let changed = false;
  for (const runs of Object.values(data.runs)) {
    for (const run of runs) {
      if (run.state === "preparing" && run.sessionId === undefined) {
        // Orphaned prep: from a previous gateway process, or stuck past two minutes.
        if (run.startedAt < PROCESS_STARTED_AT || Date.now() - run.startedAt > 120_000) {
          run.state = "error";
          run.error = `${roleNoun(run.role)} was interrupted while preparing.`;
          run.finishedAt = Date.now();
          changed = true;
        }
        continue;
      }
      if (isRunActive(run) && run.sessionId !== undefined) {
        if (sessions === undefined) continue;
        const session = sessions.find((item) => item.id === run.sessionId);
        if (session === undefined) {
          if (Date.now() - run.startedAt > INTERRUPTED_GRACE_MS) {
            changed = markReviewFinished(run, "error", Date.now(), `${roleNoun(run.role)} session was not found.`) || changed;
          }
          continue;
        }
        if (session.isStreaming === true) {
          if (run.state === "preparing") {
            run.state = "running";
            changed = true;
          }
          continue;
        }
        if (session.status !== undefined) {
          const state = mapSettledStatus(session.status);
          changed = markReviewFinished(run, state, session.finishedAt ?? Date.now()) || changed;
        } else if (run.state === "running" && Date.now() - run.startedAt > INTERRUPTED_GRACE_MS) {
          changed = markReviewFinished(run, "error", Date.now(), `${roleNoun(run.role)} was interrupted (the session is no longer running).`) || changed;
        }
      }
      if (run.role === "review" && run.state === "done" && run.resultChecked !== true && run.sessionId !== undefined && sessions !== undefined) {
        if (sessions.some((item) => item.id === run.sessionId)) {
          if (await captureRunSummary(run)) changed = true;
        }
      }
    }
  }
  if (changed) {
    await saveData();
    onChange();
  }
}

export async function submitReviewResult(
  repoPath: string,
  number: number,
  sessionId: string | undefined,
  rawSummary: unknown,
  rawFindings: unknown,
): Promise<{ ok: true; review: ReviewRunView }> {
  await loadData();
  const key = prKey(repoPath, number);
  const runs = (data.runs[key] ?? []).filter((candidate) => candidate.role === "review");
  const run =
    runs.find((candidate) => sessionId !== undefined && candidate.sessionId === sessionId) ??
    [...runs].reverse().find((candidate) => isRunActive(candidate)) ??
    runs[runs.length - 1];
  if (run === undefined) throw Object.assign(new Error("No review run found for this PR."), { statusCode: 404 });
  const findings: ReviewFinding[] = [];
  if (Array.isArray(rawFindings)) {
    for (const raw of rawFindings) {
      if (typeof raw !== "object" || raw === null) continue;
      const item = raw as Record<string, unknown>;
      const title = typeof item["title"] === "string" ? item["title"].trim() : "";
      if (title === "") continue;
      findings.push({
        title: title.slice(0, 200),
        severity: typeof item["severity"] === "string" && item["severity"].trim() !== "" ? item["severity"].trim().toLowerCase().slice(0, 24) : "note",
        ...(typeof item["file"] === "string" && item["file"] !== "" ? { file: item["file"] } : {}),
        ...(typeof item["line"] === "number" && Number.isFinite(item["line"]) ? { line: item["line"] } : {}),
        ...(typeof item["body"] === "string" && item["body"] !== "" ? { body: item["body"].slice(0, 2000) } : {}),
      });
      if (findings.length >= 50) break;
    }
  }
  if (typeof rawSummary === "string" && rawSummary.trim() !== "") run.summary = rawSummary.trim().slice(0, 4000);
  run.findings = findings;
  run.resultChecked = true;
  await saveData();
  onChange();
  const pr = data.cache?.prs.find((item) => item.repoPath === repoPath && item.number === number);
  return { ok: true, review: reviewView(run, pr?.headSha ?? run.headSha) };
}

export async function markReviewSettled(input: {
  repoPath: string;
  number: number;
  sessionId: string;
  status: string;
  finishedAt?: number;
}): Promise<{ ok: true }> {
  await loadData();
  const key = prKey(input.repoPath, input.number);
  const runs = data.runs[key] ?? [];
  const run =
    [...runs].reverse().find((candidate) => candidate.sessionId === input.sessionId && isRunActive(candidate)) ??
    [...runs].reverse().find((candidate) => candidate.sessionId === input.sessionId) ??
    [...runs].reverse().find((candidate) => isRunActive(candidate));
  if (run === undefined) return { ok: true };
  const state = mapSettledStatus(input.status);
  markReviewFinished(run, state, input.finishedAt ?? Date.now());
  if (run.role === "review" && state === "done" && run.resultChecked !== true) await captureRunSummary(run);
  await saveData();
  onChange();
  return { ok: true };
}

export async function getSnapshot(): Promise<ReviewsSnapshot> {
  await loadData();
  await reconcileRuns();
  const cache = data.cache;
  const repos = cache?.repos ?? [];
  const prs = (cache?.prs ?? []).filter((pr) => pr.state !== "merged" && pr.state !== "closed").map((pr) => buildPrView(pr));
  return {
    updatedAt: cache?.updatedAt ?? 0,
    refreshing,
    roots: data.config.roots,
    repos,
    prs,
    forges: cache?.forges ?? [],
    errors: cache?.errors ?? [],
  };
}

export async function getConfigPublic(): Promise<PublicReviewsConfig> {
  await loadData();
  return { roots: data.config.roots, tokenHosts: Object.keys(data.config.tokens), types: data.config.types };
}

export async function updateConfig(patch: { roots?: unknown; token?: { host?: unknown; token?: unknown }; type?: { host?: unknown; forge?: unknown }; removeTokenHost?: unknown }): Promise<PublicReviewsConfig> {
  await loadData();
  if (Array.isArray(patch.roots)) {
    const roots = patch.roots.filter((item): item is string => typeof item === "string").map((item) => item.trim()).filter((item) => item !== "");
    const unique = [...new Set(roots)];
    data.config.roots = unique.length === 0 ? ["~/git"] : unique;
  }
  if (typeof patch.removeTokenHost === "string") delete data.config.tokens[patch.removeTokenHost];
  if (typeof patch.token === "object" && patch.token !== null) {
    const host = typeof patch.token.host === "string" ? patch.token.host.trim().toLowerCase() : "";
    const token = typeof patch.token.token === "string" ? patch.token.token.trim() : "";
    if (host === "") throw Object.assign(new Error("Host is required."), { statusCode: 400 });
    if (token === "") delete data.config.tokens[host];
    else data.config.tokens[host] = token;
  }
  if (typeof patch.type === "object" && patch.type !== null) {
    const host = typeof patch.type.host === "string" ? patch.type.host.trim().toLowerCase() : "";
    const forge = patch.type.forge;
    if (host !== "" && (forge === "github" || forge === "forgejo" || forge === "gitlab")) {
      data.config.types[host] = forge;
    }
  }
  await saveData();
  void refreshReviews();
  return getConfigPublic();
}

async function mapLimit<T, R>(items: T[], limit: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, Math.max(items.length, 1)) }, async () => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      results[index] = await worker(items[index]!);
    }
  });
  await Promise.all(runners);
  return results;
}

export function refreshReviews(): Promise<void> {
  if (refreshPromise !== undefined) return refreshPromise;
  refreshing = true;
  refreshPromise = (async () => {
    await loadData();
    const config = forgeConfig();
    const errors: string[] = [];
    const repos = await scanRepos(data.config.roots, config);
    const groups = new Map<string, { forge: ForgeId | "local" | "unsupported"; host: string; repos: RepoInfo[] }>();
    for (const repo of repos) {
      const groupKey = `${repo.forge}|${repo.host}`;
      const group = groups.get(groupKey) ?? { forge: repo.forge, host: repo.host, repos: [] };
      group.repos.push(repo);
      groups.set(groupKey, group);
    }
    const forges: ForgeStatus[] = [];
    const prs: NormalizedPr[] = [];
    const forgeGroupKeys = [...groups.keys()];
    await mapLimit(forgeGroupKeys, 4, async (groupKey) => {
      const group = groups.get(groupKey)!;
      if (group.forge === "local" || group.forge === "unsupported") {
        for (const repo of group.repos) {
          forges.push({ forge: group.forge, host: repo.host, ok: true, message: group.forge === "local" ? "local repository (skipped)" : `unsupported forge ${group.host} (skipped)` });
        }
        return;
      }
      const sample = group.repos[0];
      const status = await forgeStatus(group.forge, group.host, sample, config);
      forges.push({ ...status, message: status.message });
      if (!status.ok) {
        errors.push(`${group.forge}${group.host === "" ? "" : ` (${group.host})`}: ${status.message} — ${group.repos.length} repo${group.repos.length === 1 ? "" : "s"} skipped`);
        return;
      }
      const viewer = status.viewer ?? "";
      const perRepo = await mapLimit(group.repos, 3, async (repo) => {
        try {
          return await listPrs(repo, viewer, config);
        } catch (error) {
          errors.push(`${repo.display}: ${error instanceof Error ? error.message : String(error)}`);
          return [] as NormalizedPr[];
        }
      });
      for (const list of perRepo) prs.push(...list);
    });
    prs.sort((a, b) => b.updatedAt - a.updatedAt);
    data.cache = { repos, prs, forges: dedupeForgeStatuses(forges), updatedAt: Date.now(), errors };
    await saveData();
  })()
    .catch((error: unknown) => {
      errorsPush(error);
    })
    .finally(() => {
      refreshing = false;
      refreshPromise = undefined;
      onChange();
    });
  return refreshPromise;
}

function errorsPush(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  if (data.cache === undefined) data.cache = { repos: [], prs: [], forges: [], updatedAt: Date.now(), errors: [] };
  data.cache.errors = [...data.cache.errors, `refresh failed: ${message}`];
}

function dedupeForgeStatuses(statuses: ForgeStatus[]): ForgeStatus[] {
  const map = new Map<string, ForgeStatus>();
  for (const status of statuses) map.set(`${status.forge}|${status.host}|${status.message}`, status);
  return [...map.values()];
}

async function findRepoInfo(repoPath: string): Promise<RepoInfo> {
  const known = data.cache?.repos.find((repo) => repo.path === repoPath);
  if (known !== undefined) return known;
  const gitMeta = await stat(join(repoPath, ".git")).catch(() => undefined);
  if (gitMeta === undefined) throw Object.assign(new Error(`Not a git repository: ${repoPath}`), { statusCode: 404 });
  return detectRepo(repoPath, basename(repoPath), forgeConfig());
}

async function contextFor(repoPath: string, number: number): Promise<{ repo: RepoInfo; pr: NormalizedPr; viewer: string }> {
  await loadData();
  const repo = await findRepoInfo(repoPath);
  if (repo.forge !== "github" && repo.forge !== "forgejo" && repo.forge !== "gitlab") {
    throw Object.assign(new Error(`Unsupported forge for ${repo.display}.`), { statusCode: 400 });
  }
  const viewer = await viewerFor(repo, forgeConfig());
  const fresh = await fetchPr(repo, number, viewer, forgeConfig());
  const cache = data.cache;
  if (cache !== undefined) {
    const index = cache.prs.findIndex((item) => item.key === fresh.key);
    if (index === -1) cache.prs.push(fresh);
    else cache.prs[index] = fresh;
  }
  return { repo, pr: fresh, viewer };
}

async function loadPrForRead(repoPath: string, number: number): Promise<{ repo: RepoInfo; pr: NormalizedPr; viewer: string }> {
  await loadData();
  const repo = await findRepoInfo(repoPath);
  if (repo.forge !== "github" && repo.forge !== "forgejo" && repo.forge !== "gitlab") {
    throw Object.assign(new Error(`Unsupported forge for ${repo.display}.`), { statusCode: 400 });
  }
  const viewer = await viewerFor(repo, forgeConfig());
  const cached = data.cache?.prs.find((item) => item.repoPath === repoPath && item.number === number);
  return { repo, pr: cached ?? (await fetchPr(repo, number, viewer, forgeConfig())), viewer };
}

/** Live PR detail; marks the PR seen and returns what changed since the previous watermark. */
export async function getPrDetail(repoPath: string, number: number): Promise<PrDetailView> {
  await loadData();
  await reconcileRuns(true);
  const { repo, pr: fresh, viewer } = await contextFor(repoPath, number);
  const detail = await fetchDetail(fresh, forgeConfig());
  const key = prKey(repoPath, number);
  const wm = data.watermarks[key];
  const newComments = wm?.seenCommentAt === undefined
    ? []
    : detail.comments.filter((comment) => comment.author !== viewer && comment.createdAt > (wm.seenCommentAt ?? 0)).sort((a, b) => a.createdAt - b.createdAt);
  const commitsChanged = wm?.seenHeadSha !== undefined && fresh.headSha !== "" && fresh.headSha !== wm.seenHeadSha;
  const latest = latestByOthers(detail.comments, viewer);
  data.watermarks[key] = {
    seenHeadSha: fresh.headSha === "" ? wm?.seenHeadSha : fresh.headSha,
    seenCommentAt: Math.max(wm?.seenCommentAt ?? 0, latest ?? 0),
    lastSeenAt: Date.now(),
  };
  // Opening PR detail shows the review result; acknowledge the run and its session there.
  const latestRun = latestReviewRun(key);
  if (
    latestRun !== undefined &&
    !isRunActive(latestRun) &&
    isUnread(latestRun)
  ) {
    latestRun.readAt = Date.now();
    if (latestRun.sessionId !== undefined) {
      void daemonJson(`/sessions/${encodeURIComponent(latestRun.sessionId)}`, { method: "PATCH", body: { read: true } }).catch(() => undefined);
    }
  }
  if (latestRun !== undefined && latestRun.state === "done" && latestRun.resultChecked !== true) {
    await captureRunSummary(latestRun);
  }
  await saveData();
  const worktree = await getWorktreeStatus(repoPath, number, fresh.headSha);
  const planRun = latestRunByRole(key, "plan");
  const applyRun = latestRunByRole(key, "apply");
  const prView: PrView = {
    ...withUnseen(fresh, data.watermarks),
    ...(latestRun === undefined ? {} : { review: reviewView(latestRun, fresh.headSha) }),
    ...(planRun === undefined ? {} : { planRun: reviewView(planRun, fresh.headSha) }),
    ...(applyRun === undefined ? {} : { applyRun: reviewView(applyRun, fresh.headSha) }),
  };
  const planSummary = planSummaryFor(key);
  if (planSummary !== undefined) prView.plan = planSummary;
  return {
    pr: prView,
    detail,
    threads: detail.threads,
    delta: {
      comments: newComments,
      commitsChanged,
      ...(wm?.seenHeadSha === undefined ? {} : { previousHeadSha: wm.seenHeadSha }),
    },
    ...(data.plans[key] === undefined ? {} : { plan: data.plans[key] }),
    ...(latestRun === undefined ? {} : { review: reviewView(latestRun, fresh.headSha) }),
    ...(planRun === undefined ? {} : { planRun: reviewView(planRun, fresh.headSha) }),
    ...(applyRun === undefined ? {} : { applyRun: reviewView(applyRun, fresh.headSha) }),
    worktree,
    sent: data.sent[key] ?? [],
  };
}

export async function submitPlan(repoPath: string, number: number, sessionId: string | undefined, rawSections: unknown): Promise<Plan> {
  await loadData();
  if (!Array.isArray(rawSections)) throw Object.assign(new Error("sections must be an array."), { statusCode: 400 });
  const key = prKey(repoPath, number);
  const existing = data.plans[key];
  const kept = (existing?.sections ?? []).filter((section) => section.status === "applied");
  let nextId = 1;
  const idOf = (): string => {
    let candidate = `s${nextId}`;
    while ((existing?.sections ?? []).some((section) => section.id === candidate) || kept.some((section) => section.id === candidate)) {
      nextId += 1;
      candidate = `s${nextId}`;
    }
    nextId += 1;
    return candidate;
  };
  const sections: PlanSection[] = [];
  for (const raw of rawSections) {
    if (typeof raw !== "object" || raw === null) continue;
    const item = raw as Record<string, unknown>;
    const title = typeof item["title"] === "string" ? item["title"].trim() : "";
    if (title === "") continue;
    const files = Array.isArray(item["files"]) ? item["files"].filter((v): v is string => typeof v === "string") : [];
    const threads = Array.isArray(item["threads"]) ? item["threads"].filter((v): v is string => typeof v === "string") : [];
    sections.push({
      id: idOf(),
      title,
      summary: typeof item["summary"] === "string" ? item["summary"].trim() : "",
      files,
      threads,
      reply: typeof item["reply"] === "string" ? item["reply"].trim() : "",
      status: "pending",
      selected: true,
    });
  }
  const now = Date.now();
  const cachedHead = data.cache?.prs.find((item) => item.repoPath === repoPath && item.number === number)?.headSha;
  const reviewRun = currentReviewRun(key, cachedHead) ?? latestReviewRun(key);
  const plan: Plan = {
    repoPath,
    number,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    ...(sessionId === undefined ? (existing?.sessionId === undefined ? {} : { sessionId: existing.sessionId }) : { sessionId }),
    ...(reviewRun === undefined ? {} : { reviewRunId: reviewRun.id }),
    sections: [...kept, ...sections],
  };
  data.plans[key] = plan;
  await saveData();
  onChange();
  return plan;
}

export async function togglePlan(repoPath: string, number: number, selectedIds: unknown): Promise<Plan> {
  await loadData();
  const key = prKey(repoPath, number);
  const plan = data.plans[key];
  if (plan === undefined) throw Object.assign(new Error("No plan for this PR."), { statusCode: 404 });
  if (!Array.isArray(selectedIds)) throw Object.assign(new Error("selected must be an array."), { statusCode: 400 });
  const ids = new Set(selectedIds.filter((item): item is string => typeof item === "string"));
  for (const section of plan.sections) {
    if (section.status === "pending") section.selected = ids.has(section.id);
  }
  plan.updatedAt = Date.now();
  await saveData();
  onChange();
  return plan;
}

export async function completePlanSections(repoPath: string, number: number, updates: unknown): Promise<Plan> {
  await loadData();
  const key = prKey(repoPath, number);
  const plan = data.plans[key];
  if (plan === undefined) throw Object.assign(new Error("No plan for this PR."), { statusCode: 404 });
  if (!Array.isArray(updates)) throw Object.assign(new Error("sections must be an array."), { statusCode: 400 });
  for (const raw of updates) {
    if (typeof raw !== "object" || raw === null) continue;
    const item = raw as Record<string, unknown>;
    const id = typeof item["id"] === "string" ? item["id"] : "";
    const section = plan.sections.find((candidate) => candidate.id === id);
    if (section === undefined) continue;
    const status = item["status"] === "failed" ? "failed" : "applied";
    section.status = status;
    section.appliedAt = Date.now();
    if (typeof item["commit"] === "string" && item["commit"] !== "") section.commit = item["commit"];
    if (typeof item["error"] === "string" && item["error"] !== "") section.error = item["error"];
  }
  plan.updatedAt = Date.now();
  await saveData();
  onChange();
  return plan;
}

async function addSent(key: string, entry: SentEntry): Promise<void> {
  const existing = data.sent[key] ?? [];
  data.sent[key] = [...existing, entry].slice(-50);
  await saveData();
  onChange();
}

export async function internalThreads(repoPath: string, number: number): Promise<{ threads: PrThread[]; commentsCount: number }> {
  const { pr } = await loadPrForRead(repoPath, number);
  const detail = await fetchDetail(pr, forgeConfig());
  return { threads: detail.threads, commentsCount: detail.commentsCount };
}

function requireOwnPr(pr: NormalizedPr): void {
  if (!pr.authorIsMe) throw Object.assign(new Error("Only PRs you author can be addressed."), { statusCode: 403 });
}

export async function internalReply(repoPath: string, number: number, threadId: string, body: string): Promise<{ ok: true }> {
  const { pr } = await loadPrForRead(repoPath, number);
  requireOwnPr(pr);
  if (pr.replyMode === "none") throw Object.assign(new Error(`Replies are not supported on ${pr.forge}.`), { statusCode: 400 });
  const text = body.trim();
  if (text === "") throw Object.assign(new Error("Reply body is required."), { statusCode: 400 });
  await replyToThread(pr, threadId, text, forgeConfig());
  await addSent(pr.key, { at: Date.now(), type: "reply", detail: `Replied to ${threadId}: ${text.slice(0, 120)}` });
  return { ok: true };
}

export async function internalResolve(repoPath: string, number: number, threadId: string): Promise<{ ok: true }> {
  const { pr } = await loadPrForRead(repoPath, number);
  requireOwnPr(pr);
  if (!pr.canResolve) throw Object.assign(new Error(`Resolving threads is not supported on ${pr.forge}.`), { statusCode: 400 });
  await resolveThread(pr, threadId, forgeConfig());
  await addSent(pr.key, { at: Date.now(), type: "resolve", detail: `Resolved thread ${threadId}` });
  return { ok: true };
}

export async function internalPush(repoPath: string, number: number): Promise<{ ok: boolean; sha?: string; error?: string }> {
  const { pr } = await loadPrForRead(repoPath, number);
  requireOwnPr(pr);
  if (!pr.canPushHead) throw Object.assign(new Error("You cannot push to this PR's head repository."), { statusCode: 400 });
  const path = worktreePathFor(repoPath, number);
  const target = pr.crossRepo ? pr.headRepoUrl ?? "" : "origin";
  if (target === "") throw Object.assign(new Error("No push target for this fork PR."), { statusCode: 400 });
  const result = await pushWorktree(path, target, pr.headRefName);
  if (result.ok) {
    await addSent(pr.key, { at: Date.now(), type: "push", detail: `Pushed ${result.sha ?? "HEAD"} → ${pr.crossRepo ? "fork" : "origin"}/${pr.headRefName}` });
  }
  return result;
}

export function assertExpectedHead(expectedHeadSha: unknown, actualHeadSha: string): string {
  const expected = typeof expectedHeadSha === "string" ? expectedHeadSha.trim() : "";
  if (expected === "") throw Object.assign(new Error("expectedHeadSha is required."), { statusCode: 400 });
  if (actualHeadSha !== "" && expected !== actualHeadSha) {
    throw Object.assign(new Error("The PR head changed. Refresh and review the new commits before continuing."), { statusCode: 409 });
  }
  return expected;
}

export function pickMergeMethod(available: MergeMethod[], requested: unknown): MergeMethod {
  const methods = available.length > 0 ? available : (["merge"] as MergeMethod[]);
  if (requested === undefined || requested === null || requested === "") {
    return methods.includes("merge") ? "merge" : methods[0]!;
  }
  if (typeof requested !== "string" || !methods.includes(requested as MergeMethod)) {
    throw Object.assign(new Error(`Merge method ${String(requested)} is not allowed for this PR.`), { statusCode: 400 });
  }
  return requested as MergeMethod;
}

async function assertPrIdle(repoPath: string, number: number): Promise<void> {
  await loadData();
  const key = prKey(repoPath, number);
  if (latestActiveRun(key) !== undefined) {
    throw Object.assign(new Error("Another action is running for this PR. Wait for it to finish."), { statusCode: 409 });
  }
  const busy = await activeStreamingForPr(repoPath, number);
  if (busy !== undefined) {
    throw Object.assign(new Error("A session is running for this PR. Wait for it to finish."), { statusCode: 409 });
  }
}

function updateCachedPr(pr: NormalizedPr, remove = false): void {
  const cache = data.cache;
  if (cache === undefined) return;
  const index = cache.prs.findIndex((item) => item.key === pr.key);
  if (remove || pr.state !== "open") {
    if (index !== -1) cache.prs.splice(index, 1);
    return;
  }
  if (index === -1) cache.prs.push(pr);
  else cache.prs[index] = pr;
}

export async function approvePr(repoPath: string, number: number, expectedHeadSha: unknown): Promise<{ ok: true; pr: PrView }> {
  await loadData();
  await assertPrIdle(repoPath, number);
  const { repo, pr, viewer } = await contextFor(repoPath, number);
  const sha = assertExpectedHead(expectedHeadSha, pr.headSha);
  if (pr.state !== "open") throw Object.assign(new Error(pr.state === "merged" ? "PR is already merged." : "PR is closed."), { statusCode: 409 });
  if (pr.authorIsMe) throw Object.assign(new Error("You cannot approve your own PR."), { statusCode: 403 });
  if (!pr.canApprove) throw Object.assign(new Error(pr.approveDisabledReason ?? "Approval is not available for this PR."), { statusCode: 409 });
  if (!pr.approvedByMe) {
    await approvePullRequest(pr, forgeConfig());
    await addSent(pr.key, { at: Date.now(), type: "approve", detail: `Approved PR #${number} at ${sha.slice(0, 7)}` });
  }
  const refreshed = await fetchPr(repo, number, viewer, forgeConfig()).catch(() => ({ ...pr, approvedByMe: true }));
  const updated = refreshed.approvedByMe ? refreshed : { ...refreshed, approvedByMe: true };
  updateCachedPr(updated);
  await saveData();
  onChange();
  return { ok: true, pr: buildPrView(updated) };
}

export async function mergePr(repoPath: string, number: number, expectedHeadSha: unknown, rawMethod: unknown): Promise<{ ok: true; pr: PrView }> {
  await loadData();
  await assertPrIdle(repoPath, number);
  const { repo, pr, viewer } = await contextFor(repoPath, number);
  const sha = assertExpectedHead(expectedHeadSha, pr.headSha);
  if (pr.state !== "open") throw Object.assign(new Error(pr.state === "merged" ? "PR is already merged." : "PR is closed."), { statusCode: 409 });
  const method = pickMergeMethod(pr.mergeMethods ?? [], rawMethod);
  if (!pr.canMerge) throw Object.assign(new Error(pr.mergeDisabledReason ?? "This PR cannot be merged right now."), { statusCode: 409 });
  await mergePullRequest(pr, method, sha, forgeConfig());
  await addSent(pr.key, { at: Date.now(), type: "merge", detail: `Merged PR #${number} via ${method} at ${sha.slice(0, 7)}` });
  const refreshed = await fetchPr(repo, number, viewer, forgeConfig()).catch(() => ({ ...pr, state: "merged" as const }));
  const updated = refreshed.state === "open" ? { ...refreshed, state: "merged" as const } : refreshed;
  updateCachedPr(updated, true);
  await saveData();
  onChange();
  return { ok: true, pr: buildPrView(updated) };
}

export async function internalSubmitPlan(repoPath: string, number: number, sessionId: string | undefined, sections: unknown): Promise<Plan> {
  const { pr } = await loadPrForRead(repoPath, number);
  requireOwnPr(pr);
  return submitPlan(repoPath, number, sessionId, sections);
}

export async function internalCompletePlan(repoPath: string, number: number, sections: unknown): Promise<Plan> {
  const { pr } = await loadPrForRead(repoPath, number);
  requireOwnPr(pr);
  return completePlanSections(repoPath, number, sections);
}

export async function resolveWorktreeRoot(repoPath: string, number: number): Promise<string> {
  const path = worktreePathFor(repoPath, number);
  const info = await stat(path).catch(() => undefined);
  if (info === undefined || !info.isDirectory()) {
    throw Object.assign(new Error("Worktree not found."), { statusCode: 404 });
  }
  return path;
}

export async function discardPrWorktree(repoPath: string, number: number): Promise<{ removed: boolean }> {
  const result = await discardWorktree(repoPath, number);
  onChange();
  return result;
}

export async function cleanupAllWorktrees(): Promise<{ removed: string[]; kept: string[] }> {
  await loadData();
  const openKeys = new Set((data.cache?.prs ?? []).filter((pr) => pr.state !== "merged" && pr.state !== "closed").map((pr) => `${pr.repoPath}#${pr.number}`));
  for (const runs of Object.values(data.runs)) {
    for (const run of runs) {
      if (isRunActive(run)) openKeys.add(`${run.repoPath}#${run.number}`);
    }
  }
  for (const session of (await daemonSessions()) ?? []) {
    if (session.isStreaming === true && session.review !== undefined) {
      openKeys.add(`${session.review.repoPath}#${session.review.number}`);
    }
  }
  const result = await cleanupWorktreesImpl(openKeys);
  onChange();
  return result;
}

export interface WorktreeView extends WorktreeStatus {
  repoPath: string;
  number: number;
  createdAt: number;
}

export async function getWorktreesView(): Promise<WorktreeView[]> {
  const entries = await listWorktrees();
  const out: WorktreeView[] = [];
  for (const entry of entries) {
    const remoteSha = await loadData().then(() => data.cache?.prs.find((pr) => pr.repoPath === entry.repoPath && pr.number === entry.number)?.headSha);
    out.push({ ...entry, ...(await getWorktreeStatus(entry.repoPath, entry.number, remoteSha)) });
  }
  return out;
}

async function daemonJson<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${daemonBase()}${path}`, {
      method: init?.method ?? "GET",
      headers: init?.body === undefined ? {} : { "content-type": "application/json" },
      ...(init?.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
  } catch {
    throw Object.assign(new Error("Session daemon is not running."), { statusCode: 502 });
  }
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    const message = typeof body["error"] === "string" ? body["error"] : `Daemon error ${response.status}`;
    throw Object.assign(new Error(message), { statusCode: response.status >= 500 ? 502 : response.status });
  }
  return body as T;
}

interface DaemonSessionSummary {
  id: string;
  kind: string;
  title: string;
  archivedAt?: number;
  isStreaming?: boolean;
  status?: string;
  finishedAt?: number;
  review?: ReviewSessionMeta;
}

async function daemonSessions(): Promise<DaemonSessionSummary[] | undefined> {
  return daemonJson<DaemonSessionSummary[]>("/sessions").catch(() => undefined);
}

async function activeStreamingForPr(repoPath: string, number: number): Promise<DaemonSessionSummary | undefined> {
  const sessions = await daemonSessions();
  return sessions?.find((session) => session.isStreaming === true && session.review?.repoPath === repoPath && session.review.number === number);
}

async function createReviewDaemonSession(payload: {
  cwd: string;
  review: ReviewSessionMeta;
  title: string;
}): Promise<{ id: string }> {
  const record = await daemonJson<{ id: string; kind?: string; review?: { repoPath?: string; number?: number } }>("/sessions", {
    method: "POST",
    body: { kind: "review", ...payload },
  });
  // Old daemon builds silently create a casual session in the wrong cwd; refuse and clean up.
  if (record.kind !== "review" || record.review?.repoPath !== payload.review.repoPath || record.review?.number !== payload.review.number) {
    void daemonJson(`/sessions/${encodeURIComponent(record.id)}`, { method: "DELETE" }).catch(() => undefined);
    throw new Error("The session daemon is running old code. Restart dev.tau.daemon, then try again.");
  }
  return record;
}

async function findReviewSession(repoPath: string, number: number, roles: string[]): Promise<string | undefined> {
  const sessions = await daemonJson<DaemonSessionSummary[]>("/sessions").catch(() => [] as DaemonSessionSummary[]);
  const matches = sessions
    .filter((session) => session.archivedAt === undefined && session.review?.repoPath === repoPath && session.review.number === number && roles.includes(session.review.role))
    .sort((a, b) => 0);
  return matches[0]?.id;
}

function reviewPrompt(pr: NormalizedPr, meta: ReviewSessionMeta, worktreeState: WorktreeStatus, headSha: string): string {
  const stateNote = worktreeState.state === "local-changes" ? "\nThe worktree has local edits or unpushed commits from an earlier session; leave them untouched.\n" : "";
  return `Review PR #${pr.number} "${pr.title}" in ${pr.repoDisplay}: ${pr.url}

Worktree: ${meta.worktreePath} (detached at ${headSha}, compare against origin/${pr.baseRefName}).
${stateNote}This is a read-only review: do NOT modify files, commit, push, or post comments/replies. You may run commands and tests that don't change tracked files.

When finished, call submit_review ONCE with:
- summary: 1-2 sentence overall assessment
- findings: concrete issues, each with title, severity ("blocker" | "major" | "minor" | "nit"), file, line, and body explaining the problem and suggested fix

The findings are stored locally on the PR (never posted to the forge). Also report the same concise findings in your final message.`;
}

function planPrompt(pr: NormalizedPr, meta: ReviewSessionMeta, worktreeState: WorktreeStatus, regenerate: boolean, reviewRun?: ReviewRun): string {
  const stateNote = worktreeState.state === "local-changes" ? "\nThe worktree has local edits or unpushed commits from an earlier session; leave them untouched.\n" : "";
  const findings = reviewRun?.findings ?? [];
  const reviewBlock = findings.length > 0 || reviewRun?.summary !== undefined
    ? `Latest local review findings for this PR (also valid feedback to address; threads array may be empty for these):
${reviewRun?.summary === undefined || reviewRun.summary === "" ? "" : `Summary: ${reviewRun.summary}\n`}${findings.map((finding) => `- [${finding.severity}] ${finding.title}${finding.file === undefined ? "" : ` (${finding.file}${finding.line === undefined ? "" : `:${finding.line}`})`}${finding.body === undefined ? "" : `: ${finding.body.slice(0, 400)}`}`).join("\n")}`
    : "No local review findings yet; rely on unresolved forge threads and your own analysis of the PR diff.";
  return `${regenerate ? "Regenerate the address plan" : "Draft an address plan"} for PR #${pr.number} "${pr.title}" in ${pr.repoDisplay}: ${pr.url}

Worktree: ${meta.worktreePath} (PR head ${pr.headSha}, base origin/${pr.baseRefName}).
${stateNote}Use list_review_threads to read all unresolved forge review threads and inline comments. Group the feedback into plan sections, each covering one coherent change (and its reply).

${reviewBlock}

Call submit_plan ONCE with all sections:
- title: short imperative name (under ~70 chars)
- summary: 1-2 short sentences (under ~240 chars) describing the change; no code dumps or long analysis — those belong in your chat reply
- files: likely touched file paths
- threads: thread ids from list_review_threads that the section addresses
- reply: concise reply text to post on those threads when the section is applied (1-2 sentences)

Do NOT modify code, commit, push, or post replies yet. The user will toggle sections and apply them.`;
}

function applyPrompt(plan: Plan, selected: PlanSection[], worktreePath: string, worktreeState: WorktreeStatus): string {
  const stateNote = worktreeState.state === "local-changes" ? "\nThe worktree already has local edits or commits from an earlier session; build on them, do not discard them.\n" : "";
  const lines = selected.map((section) => {
    const parts = [`[${section.id}] ${section.title}`, `Change: ${section.summary}`];
    if (section.files.length > 0) parts.push(`Files: ${section.files.join(", ")}`);
    if (section.threads.length > 0) parts.push(`Threads: ${section.threads.join(", ")}`);
    if (section.reply !== "") parts.push(`Reply to post: ${section.reply}`);
    return parts.join("\n");
  });
  return `Apply ONLY these approved plan sections for PR #${plan.number} in worktree ${worktreePath}:${stateNote}
${lines.join("\n\n")}

For the approved sections:
1. Implement the changes and commit them (do not implement toggled-off sections).
2. Push with push_pr_commits (never force-push; if the remote moved, stop and report).
3. Post each section's reply on its threads with reply_to_review_thread.
4. Call complete_plan_sections with each section id, status "applied" (or "failed" with error) and the commit sha.`;
}

export interface StartSessionResult {
  sessionId: string;
  created: boolean;
  worktree: WorktreeStatus;
}

function makeRun(repoPath: string, number: number, role: RunRole, pr: NormalizedPr, extra: { sectionIds?: string[] } = {}): ReviewRun {
  return {
    id: randomUUID().slice(0, 8),
    repoPath,
    number,
    role,
    headSha: pr.headSha,
    baseRefName: pr.baseRefName,
    state: "preparing",
    startedAt: Date.now(),
    ...(extra.sectionIds === undefined ? {} : { sectionIds: extra.sectionIds }),
  };
}

async function recordRun(key: string, run: ReviewRun): Promise<void> {
  const runs = data.runs[key] ?? (data.runs[key] = []);
  runs.push(run);
  if (runs.length > 20) runs.splice(0, runs.length - 20);
  await saveData();
  onChange();
}

async function failRun(run: ReviewRun, error: unknown): Promise<void> {
  if (run.state === "preparing" || run.state === "running" || run.state === "waiting") {
    run.state = "error";
    run.error = error instanceof Error ? error.message : String(error);
    run.finishedAt = Date.now();
    await saveData();
    onChange();
  }
}

export async function startReviewSession(repoPath: string, number: number, action: "review" | "plan" | "apply" | "regenerate"): Promise<StartSessionResult> {
  await loadData();
  const key = prKey(repoPath, number);
  const { pr } = await contextFor(repoPath, number);
  if (action !== "review" && !pr.authorIsMe) {
    throw Object.assign(new Error("Addressing is only available on PRs you author."), { statusCode: 403 });
  }
  const activeRun = latestActiveRun(key);

  if (action === "review") {
    if (activeRun !== undefined) {
      if (activeRun.role === "review" && activeRun.sessionId !== undefined) {
        const worktree = await getWorktreeStatus(repoPath, number, pr.headSha);
        return { sessionId: activeRun.sessionId, created: false, worktree };
      }
      throw Object.assign(new Error(activeRun.role === "review" ? "A review is already starting for this PR." : "Another action is running for this PR. Wait for it to finish."), { statusCode: 409 });
    }
    const busy = await activeStreamingForPr(repoPath, number);
    if (busy !== undefined) {
      throw Object.assign(new Error("Another session is running for this PR. Wait for it to finish."), { statusCode: 409 });
    }
    const run = makeRun(repoPath, number, "review", pr);
    await recordRun(key, run);
    try {
      const wt = await ensureWorktree({ repoPath, number, fetchRef: pr.fetchRef, baseRefName: pr.baseRefName });
      const worktree = wt.status;
      const worktreePath = worktree.path;
      run.headSha = wt.headSha;
      const meta: ReviewSessionMeta = { repoPath, number, role: "review", repoDisplay: pr.repoDisplay, worktreePath, url: pr.url };
      const record = await createReviewDaemonSession({ cwd: worktreePath, review: meta, title: `Review — ${pr.repoDisplay}#${number}` });
      run.sessionId = record.id;
      run.state = "running";
      await saveData();
      onChange();
      await daemonJson(`/sessions/${encodeURIComponent(record.id)}/prompt`, {
        method: "POST",
        body: { text: reviewPrompt(pr, meta, worktree, run.headSha), images: [] },
      });
      onChange();
      return { sessionId: record.id, created: true, worktree };
    } catch (error) {
      await failRun(run, error);
      throw error;
    }
  }

  if (activeRun !== undefined) {
    throw Object.assign(new Error("Another action is running for this PR. Wait for it to finish."), { statusCode: 409 });
  }
  const busy = await activeStreamingForPr(repoPath, number);
  if (busy !== undefined) {
    throw Object.assign(new Error("Another session is running for this PR. Wait for it to finish."), { statusCode: 409 });
  }

  if (action === "apply") {
    const plan = data.plans[key];
    if (plan === undefined) throw Object.assign(new Error("No plan yet — start with Address feedback."), { statusCode: 400 });
    const selected = plan.sections.filter((section) => section.status === "pending" && section.selected);
    if (selected.length === 0) throw Object.assign(new Error("No plan sections selected."), { statusCode: 400 });
    const run = makeRun(repoPath, number, "apply", pr, { sectionIds: selected.map((section) => section.id) });
    await recordRun(key, run);
    try {
      const wt = await ensureWorktree({ repoPath, number, fetchRef: pr.fetchRef, baseRefName: pr.baseRefName });
      const worktree = wt.status;
      const worktreePath = worktree.path;
      run.headSha = wt.headSha;
      let sessionId = plan.sessionId;
      if (sessionId === undefined || !(await daemonSessions() ?? []).some((session) => session.id === sessionId)) {
        sessionId = await findReviewSession(repoPath, number, ["plan", "apply"]);
      }
      if (sessionId === undefined) {
        const meta: ReviewSessionMeta = { repoPath, number, role: "apply", repoDisplay: pr.repoDisplay, worktreePath, url: pr.url };
        const record = await createReviewDaemonSession({ cwd: worktreePath, review: meta, title: `Address — ${pr.repoDisplay}#${number}` });
        sessionId = record.id;
      }
      run.sessionId = sessionId;
      run.state = "running";
      await saveData();
      onChange();
      await daemonJson(`/sessions/${encodeURIComponent(sessionId)}/prompt`, {
        method: "POST",
        body: { text: applyPrompt(plan, selected, worktreePath, worktree), images: [] },
      });
      onChange();
      return { sessionId, created: false, worktree };
    } catch (error) {
      await failRun(run, error);
      throw error;
    }
  }

  // plan / regenerate: background run; continues the PR's plan session when possible.
  const run = makeRun(repoPath, number, "plan", pr);
  await recordRun(key, run);
  try {
    const wt = await ensureWorktree({ repoPath, number, fetchRef: pr.fetchRef, baseRefName: pr.baseRefName });
    const worktree = wt.status;
    const worktreePath = worktree.path;
    run.headSha = wt.headSha;
    let sessionId = await findReviewSession(repoPath, number, ["plan"]);
    let created = false;
    if (sessionId === undefined) {
      const meta: ReviewSessionMeta = { repoPath, number, role: "plan", repoDisplay: pr.repoDisplay, worktreePath, url: pr.url };
      const record = await createReviewDaemonSession({ cwd: worktreePath, review: meta, title: `Plan — ${pr.repoDisplay}#${number}` });
      sessionId = record.id;
      created = true;
    }
    run.sessionId = sessionId;
    run.state = "running";
    await saveData();
    onChange();
    const meta: ReviewSessionMeta = { repoPath, number, role: "plan", repoDisplay: pr.repoDisplay, worktreePath, url: pr.url };
    await daemonJson(`/sessions/${encodeURIComponent(sessionId)}/prompt`, {
      method: "POST",
      body: { text: planPrompt(pr, meta, worktree, action === "regenerate", currentReviewRun(key, pr.headSha) ?? latestReviewRun(key)), images: [] },
    });
    onChange();
    return { sessionId, created, worktree };
  } catch (error) {
    await failRun(run, error);
    throw error;
  }
}
