import { run } from "./exec.ts";

export type ForgeId = "github" | "forgejo" | "gitlab";
export type ForgeSupport = ForgeId | "local" | "unsupported";
export type ReviewDecision = "approved" | "changes_requested" | "review_required" | "none";
export type ChecksState = "pass" | "fail" | "pending" | "none";
export type ReplyMode = "inline" | "pr-comment" | "none";
export type PrState = "open" | "merged" | "closed";
export type MergeMethod = "merge" | "squash" | "rebase";

export interface ForgeConfig {
  /** Per-host access tokens (Forgejo; optional Forgejo/GitLab env fallbacks live in the adapters). */
  tokens: Record<string, string>;
  /** Host -> forge overrides for self-hosted instances that cannot be probed. */
  types: Record<string, ForgeId>;
}

export interface RepoInfo {
  path: string;
  display: string;
  forge: ForgeSupport;
  host: string;
  owner: string;
  repo: string;
  baseUrl: string;
  remoteUrl: string;
}

export interface NormalizedPr {
  key: string;
  repoPath: string;
  repoDisplay: string;
  forge: ForgeId;
  host: string;
  owner: string;
  repo: string;
  number: number;
  title: string;
  url: string;
  author: string;
  authorIsMe: boolean;
  ownerIsMe: boolean;
  isDraft: boolean;
  reviewDecision: ReviewDecision;
  requestedReviewers: string[];
  reviewRequestedOfMe: boolean;
  headSha: string;
  headRefName: string;
  baseRefName: string;
  updatedAt: number;
  additions: number;
  deletions: number;
  checks: ChecksState;
  commentsCount: number;
  latestCommentAt?: number;
  crossRepo: boolean;
  maintainerCanModify: boolean;
  canPushHead: boolean;
  headRepoUrl?: string;
  fetchRef: string;
  replyMode: ReplyMode;
  canResolve: boolean;
  baseUrl: string;
  state: PrState;
  approvedByMe: boolean;
  canApprove: boolean;
  approveDisabledReason?: string;
  canMerge: boolean;
  mergeDisabledReason?: string;
  mergeMethods: MergeMethod[];
}

export interface PrComment {
  id: string;
  author: string;
  body: string;
  createdAt: number;
  path?: string;
  line?: number;
  url?: string;
  kind: "comment" | "review" | "review-comment";
}

export interface PrThread {
  id: string;
  author: string;
  path?: string;
  line?: number;
  body: string;
  createdAt: number;
  url?: string;
  resolved: boolean;
  authors?: string[];
}

export interface PrDetail {
  threads: PrThread[];
  comments: PrComment[];
  commentsCount: number;
  latestCommentAt?: number;
}

export interface ForgeStatus {
  forge: ForgeSupport;
  host: string;
  ok: boolean;
  message: string;
  viewer?: string;
}

export function prKey(repoPath: string, number: number): string {
  return `${repoPath}#${number}`;
}

/** Parse a git remote URL into host/owner/repo without keeping any embedded credentials. */
export function parseRemote(remoteUrl: string): { host: string; owner: string; repo: string; scheme: string; local: boolean } | undefined {
  const raw = remoteUrl.trim();
  if (raw === "") return undefined;
  if (raw.startsWith("/") || raw.startsWith("file:") || raw.startsWith(".")) {
    return { host: "", owner: "", repo: "", scheme: "", local: true };
  }
  let scheme = "";
  let host = "";
  let path = "";
  const sshMatch = /^(?:ssh:\/\/)?(?:[^@/]+@)?([^/:]+)(?::\d+)?[/:](.+)$/.exec(raw);
  const httpMatch = /^(https?):\/\/(?:[^@/]+@)?([^/:]+(?::\d+)?)\/(.+)$/.exec(raw);
  if (httpMatch !== null) {
    scheme = httpMatch[1] ?? "https";
    host = httpMatch[2] ?? "";
    path = httpMatch[3] ?? "";
  } else if (sshMatch !== null && /^([a-z+]+:\/\/|[^@/]+@)/.test(raw)) {
    const rest = raw.startsWith("ssh://") ? (/^ssh:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+)$/.exec(raw) ?? []) : sshMatch;
    host = (rest[1] ?? sshMatch[1] ?? "").toLowerCase();
    path = rest[2] ?? sshMatch[2] ?? "";
    scheme = raw.startsWith("ssh://") ? "https" : "https";
  } else {
    return { host: "", owner: "", repo: "", scheme: "", local: true };
  }
  if (host === "") return undefined;
  const trimmed = path.replace(/^\/+/, "").replace(/\.git$/i, "").replace(/\/+$/, "");
  const parts = trimmed.split("/").filter((part) => part !== "");
  if (parts.length < 2) return undefined;
  const repo = parts[parts.length - 1] ?? "";
  const owner = parts.slice(0, -1).join("/");
  return { host: host.toLowerCase(), owner, repo, scheme, local: false };
}

const probeCache = new Map<string, Promise<{ forge: ForgeSupport; baseUrl: string }>>();

async function probeHost(host: string, scheme: string): Promise<{ forge: ForgeSupport; baseUrl: string }> {
  const cacheKey = `${host}|${scheme}`;
  const cached = probeCache.get(cacheKey);
  if (cached !== undefined) return cached;
  const promise = (async (): Promise<{ forge: ForgeSupport; baseUrl: string }> => {
    const schemes = scheme === "" ? ["https", "http"] : [scheme, scheme === "http" ? "https" : "http"];
    for (const proto of schemes) {
      const base = `${proto}://${host}`;
      try {
        const response = await fetch(`${base}/api/v1/version`, { signal: AbortSignal.timeout(1500) });
        if (response.ok) {
          const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
          if (typeof body["version"] === "string") return { forge: "forgejo", baseUrl: base };
        }
      } catch {
        // try next scheme
      }
      try {
        const response = await fetch(`${base}/api/v4/version`, { signal: AbortSignal.timeout(1500) });
        if (response.ok || response.status === 401) return { forge: "gitlab", baseUrl: base };
      } catch {
        // try next scheme
      }
    }
    return { forge: "unsupported", baseUrl: `${schemes[0] ?? "https"}://${host}` };
  })();
  probeCache.set(cacheKey, promise);
  return promise;
}

export async function readOriginRemote(repoPath: string): Promise<string | undefined> {
  const result = await run("git", ["-C", repoPath, "remote", "get-url", "origin"], { timeoutMs: 5000 });
  if (result.code !== 0) return undefined;
  const url = result.stdout.trim();
  return url === "" ? undefined : url;
}

export async function detectRepo(repoPath: string, displayName: string, config: ForgeConfig): Promise<RepoInfo> {
  const remote = await readOriginRemote(repoPath);
  const parsed = remote === undefined ? undefined : parseRemote(remote);
  if (parsed === undefined) {
    return { path: repoPath, display: displayName, forge: "local", host: "", owner: "", repo: "", baseUrl: "", remoteUrl: "" };
  }
  if (parsed.local) {
    return { path: repoPath, display: displayName, forge: "local", host: "", owner: "", repo: "", baseUrl: "", remoteUrl: "" };
  }
  const { host, owner, repo } = parsed;
  const configured = config.types[host];
  if (configured !== undefined) {
    const baseUrl = `${schemeForHost(parsed.scheme, host)}://${host}`;
    return { path: repoPath, display: `${owner}/${repo}`, forge: configured, host, owner, repo, baseUrl, remoteUrl: redactRemote(remote ?? "") };
  }
  if (host === "github.com" || host.endsWith(".github.com")) {
    return { path: repoPath, display: `${owner}/${repo}`, forge: "github", host, owner, repo, baseUrl: `https://${host}`, remoteUrl: redactRemote(remote ?? "") };
  }
  if (host === "gitlab.com" || host.includes("gitlab")) {
    return { path: repoPath, display: `${owner}/${repo}`, forge: "gitlab", host, owner, repo, baseUrl: `${schemeForHost(parsed.scheme, host)}://${host}`, remoteUrl: redactRemote(remote ?? "") };
  }
  const probed = await probeHost(host, parsed.scheme);
  return { path: repoPath, display: `${owner}/${repo}`, forge: probed.forge, host, owner, repo, baseUrl: probed.baseUrl, remoteUrl: redactRemote(remote ?? "") };
}

function schemeForHost(scheme: string, host: string): string {
  if (scheme === "http" || scheme === "https") return scheme;
  const bare = host.split(":")[0] ?? host;
  return bare === "localhost" || /^\d+\.\d+\.\d+\.\d+$/.test(bare) ? "http" : "https";
}

export function redactRemote(url: string): string {
  return url.replace(/^([a-z+]+:\/\/)[^@/]+@/i, "$1");
}

// --- viewer identity cache ---

interface CachedViewer {
  login: string;
  expiresAt: number;
}
const viewerCache = new Map<string, CachedViewer>();

export function resetForgeCaches(): void {
  viewerCache.clear();
  probeCache.clear();
}

function tokenFor(repo: RepoInfo, config: ForgeConfig): string {
  return config.tokens[repo.host] ?? (repo.host.split(":")[0] === "localhost" || /^\d+\.\d+\.\d+\.\d+$/.test(repo.host.split(":")[0] ?? "") ? process.env["TAU_FORGEJO_TOKEN"] ?? "" : "");
}

async function clientError(result: { code: number; stderr: string; stdout: string }, fallback: string): Promise<Error> {
  const message = (result.stderr || result.stdout).trim().split("\n").slice(-3).join(" ").slice(0, 300);
  return new Error(message === "" ? fallback : message);
}

// --- GitHub (gh CLI) ---

async function gh(args: string[], cwd?: string, input?: string): Promise<string> {
  const result = await run("gh", args, { cwd, input, timeoutMs: 25_000 });
  if (result.code !== 0) throw await clientError(result, `gh ${args[0] ?? ""} failed`);
  return result.stdout;
}

export async function githubViewer(): Promise<string> {
  const key = "github:github.com";
  const cached = viewerCache.get(key);
  if (cached !== undefined && cached.expiresAt > Date.now()) return cached.login;
  const login = (await gh(["api", "user", "--jq", ".login"])).trim();
  viewerCache.set(key, { login, expiresAt: Date.now() + 60_000 });
  return login;
}

interface GithubPrJson {
  number?: unknown;
  title?: unknown;
  url?: unknown;
  author?: { login?: unknown };
  isDraft?: unknown;
  reviewDecision?: unknown;
  reviewRequests?: unknown;
  latestReviews?: unknown;
  comments?: unknown;
  updatedAt?: unknown;
  headRefOid?: unknown;
  headRefName?: unknown;
  baseRefName?: unknown;
  additions?: unknown;
  deletions?: unknown;
  isCrossRepository?: unknown;
  maintainerCanModify?: unknown;
  labels?: unknown;
  statusCheckRollup?: unknown;
  headRepository?: { name?: unknown };
  headRepositoryOwner?: { login?: unknown };
  state?: unknown;
  mergeable?: unknown;
  mergeStateStatus?: unknown;
  mergedAt?: unknown;
}

const GH_LIST_FIELDS =
  "number,title,url,author,isDraft,reviewDecision,reviewRequests,latestReviews,comments,updatedAt,headRefOid,headRefName,baseRefName,additions,deletions,isCrossRepository,maintainerCanModify,labels,statusCheckRollup,headRepository,headRepositoryOwner,state,mergeable,mergeStateStatus,mergedAt";

function githubDecision(value: unknown): ReviewDecision {
  if (value === "APPROVED") return "approved";
  if (value === "CHANGES_REQUESTED") return "changes_requested";
  if (value === "REVIEW_REQUIRED") return "review_required";
  return "none";
}

function githubChecks(rollup: unknown): ChecksState {
  if (!Array.isArray(rollup) || rollup.length === 0) return "none";
  let pending = false;
  for (const item of rollup) {
    if (typeof item !== "object" || item === null) continue;
    const entry = item as Record<string, unknown>;
    const conclusion = String(entry["conclusion"] ?? "").toUpperCase();
    const status = String(entry["status"] ?? "").toUpperCase();
    const state = String(entry["state"] ?? "").toUpperCase();
    if (["FAILURE", "ERROR", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE"].includes(conclusion)) return "fail";
    if (status !== "" && status !== "COMPLETED") pending = true;
    if (state === "FAILURE" || state === "ERROR") return "fail";
    if (state === "PENDING" || state === "EXPECTED") pending = true;
  }
  return pending ? "pending" : "pass";
}

function isoMs(value: unknown): number {
  if (typeof value === "number") return value > 1e12 ? value : value * 1000;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function githubRequestedLogins(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const logins: string[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as Record<string, unknown>;
    if (typeof record["login"] === "string") logins.push(record["login"]);
  }
  return logins;
}

interface GithubRepoMeta {
  mergeMethods: MergeMethod[];
  canMergeRepo: boolean;
  mergeRepoReason?: string;
}

async function githubRepoMeta(repo: RepoInfo): Promise<GithubRepoMeta> {
  try {
    const raw = JSON.parse(await gh(["api", `repos/${repo.owner}/${repo.repo}`])) as Record<string, unknown>;
    const methods: MergeMethod[] = [];
    if (raw["allow_merge_commit"] !== false) methods.push("merge");
    if (raw["allow_squash_merge"] !== false) methods.push("squash");
    if (raw["allow_rebase_merge"] !== false) methods.push("rebase");
    const perms = (raw["permissions"] ?? {}) as Record<string, unknown>;
    const hasPerms = typeof raw["permissions"] === "object" && raw["permissions"] !== null;
    const canMergeRepo = !hasPerms || perms["push"] === true || perms["maintain"] === true || perms["admin"] === true;
    return {
      mergeMethods: methods.length === 0 ? ["merge"] : methods,
      canMergeRepo,
      ...(canMergeRepo ? {} : { mergeRepoReason: "No push access to this repository" }),
    };
  } catch {
    return { mergeMethods: ["merge", "squash", "rebase"], canMergeRepo: true };
  }
}

function githubApprovedByMe(raw: GithubPrJson, viewer: string): boolean {
  if (viewer === "" || !Array.isArray(raw.latestReviews)) return false;
  for (const review of raw.latestReviews) {
    if (typeof review !== "object" || review === null) continue;
    const entry = review as Record<string, unknown>;
    const login = (entry["author"] as Record<string, unknown> | undefined)?.["login"];
    if (login !== viewer) continue;
    return String(entry["state"] ?? "").toUpperCase() === "APPROVED";
  }
  return false;
}

function mapGithubPr(repo: RepoInfo, viewer: string, raw: GithubPrJson, meta?: GithubRepoMeta): NormalizedPr {
  const number = typeof raw.number === "number" ? raw.number : 0;
  const author = typeof raw.author?.login === "string" ? raw.author.login : "";
  const requestedReviewers = githubRequestedLogins(raw.reviewRequests);
  const crossRepo = raw.isCrossRepository === true;
  const maintainerCanModify = raw.maintainerCanModify === true;
  const headOwner = typeof raw.headRepositoryOwner?.login === "string" ? raw.headRepositoryOwner.login : "";
  const headName = typeof raw.headRepository?.name === "string" ? raw.headRepository.name : "";
  const headRepoUrl = crossRepo && headOwner !== "" && headName !== "" ? `https://github.com/${headOwner}/${headName}.git` : undefined;
  let latestCommentAt: number | undefined;
  let commentsCount = 0;
  if (Array.isArray(raw.comments)) {
    commentsCount += raw.comments.length;
    for (const comment of raw.comments) {
      if (typeof comment !== "object" || comment === null) continue;
      const entry = comment as Record<string, unknown>;
      const commentAuthor = (entry["author"] as Record<string, unknown> | undefined)?.["login"];
      if (commentAuthor === viewer) continue;
      const at = isoMs(entry["createdAt"]);
      if (at > 0 && (latestCommentAt === undefined || at > latestCommentAt)) latestCommentAt = at;
    }
  }
  if (Array.isArray(raw.latestReviews)) {
    for (const review of raw.latestReviews) {
      if (typeof review !== "object" || review === null) continue;
      const entry = review as Record<string, unknown>;
      const reviewAuthor = (entry["author"] as Record<string, unknown> | undefined)?.["login"];
      if (reviewAuthor === viewer) continue;
      const at = isoMs(entry["submittedAt"]);
      if (at > 0 && (latestCommentAt === undefined || at > latestCommentAt)) latestCommentAt = at;
    }
  }
  const labels = Array.isArray(raw.labels)
    ? raw.labels.map((label) => (typeof label === "object" && label !== null ? String((label as Record<string, unknown>)["name"] ?? "") : "")).filter((name) => name !== "")
    : [];
  const state: PrState = raw.state === "MERGED" || typeof raw.mergedAt === "string" ? "merged" : raw.state === "CLOSED" ? "closed" : "open";
  const isDraft = raw.isDraft === true;
  const mergeMethods = meta?.mergeMethods ?? ["merge", "squash", "rebase"];
  const mergeable = String(raw.mergeable ?? "UNKNOWN").toUpperCase();
  const mergeState = String(raw.mergeStateStatus ?? "UNKNOWN").toUpperCase();
  let approveDisabledReason: string | undefined;
  if (state !== "open") approveDisabledReason = state === "merged" ? "PR is already merged" : "PR is closed";
  else if (author === viewer) approveDisabledReason = "You cannot approve your own PR";
  const canApprove = approveDisabledReason === undefined;
  let mergeDisabledReason: string | undefined;
  if (state === "merged") mergeDisabledReason = "PR is already merged";
  else if (state === "closed") mergeDisabledReason = "PR is closed";
  else if (isDraft) mergeDisabledReason = "Draft PRs cannot be merged";
  else if (mergeable === "CONFLICTING" || mergeState === "DIRTY") mergeDisabledReason = "Merge conflicts";
  else if (mergeable === "UNKNOWN" || mergeState === "UNKNOWN") mergeDisabledReason = "Mergeability is still being computed";
  else if (mergeState === "BLOCKED") mergeDisabledReason = "Blocked by branch protection, checks, or required reviews";
  else if (meta !== undefined && !meta.canMergeRepo) mergeDisabledReason = meta.mergeRepoReason ?? "No permission to merge this PR";
  const canMerge = mergeDisabledReason === undefined;
  return {
    key: prKey(repo.path, number),
    repoPath: repo.path,
    repoDisplay: repo.display,
    forge: "github",
    host: repo.host,
    owner: repo.owner,
    repo: repo.repo,
    number,
    title: String(raw.title ?? ""),
    url: String(raw.url ?? `https://github.com/${repo.owner}/${repo.repo}/pull/${number}`),
    author,
    authorIsMe: author === viewer,
    ownerIsMe: repo.owner.toLowerCase() === viewer.toLowerCase(),
    isDraft,
    reviewDecision: githubDecision(raw.reviewDecision),
    requestedReviewers,
    reviewRequestedOfMe: requestedReviewers.includes(viewer),
    headSha: String(raw.headRefOid ?? ""),
    headRefName: String(raw.headRefName ?? ""),
    baseRefName: String(raw.baseRefName ?? "main"),
    updatedAt: isoMs(raw.updatedAt),
    additions: typeof raw.additions === "number" ? raw.additions : 0,
    deletions: typeof raw.deletions === "number" ? raw.deletions : 0,
    checks: githubChecks(raw.statusCheckRollup),
    commentsCount,
    ...(latestCommentAt === undefined ? {} : { latestCommentAt }),
    crossRepo,
    maintainerCanModify,
    canPushHead: crossRepo ? maintainerCanModify : true,
    ...(headRepoUrl === undefined ? {} : { headRepoUrl }),
    fetchRef: `refs/pull/${number}/head`,
    replyMode: "inline",
    canResolve: true,
    baseUrl: repo.baseUrl === "" ? `https://${repo.host}` : repo.baseUrl,
    state,
    approvedByMe: githubApprovedByMe(raw, viewer),
    canApprove,
    ...(approveDisabledReason === undefined ? {} : { approveDisabledReason }),
    canMerge,
    ...(mergeDisabledReason === undefined ? {} : { mergeDisabledReason }),
    mergeMethods,
  };
}

export async function listGithubPrs(repo: RepoInfo, viewer: string): Promise<NormalizedPr[]> {
  const out = await gh(["pr", "list", "--repo", `${repo.owner}/${repo.repo}`, "--state", "open", "--limit", "50", "--json", GH_LIST_FIELDS]);
  const parsed = JSON.parse(out) as GithubPrJson[];
  return parsed.map((raw) => mapGithubPr(repo, viewer, raw));
}

export async function fetchGithubPr(repo: RepoInfo, number: number, viewer: string): Promise<NormalizedPr> {
  const out = await gh(["pr", "view", String(number), "--repo", `${repo.owner}/${repo.repo}`, "--json", GH_LIST_FIELDS]);
  return mapGithubPr(repo, viewer, JSON.parse(out) as GithubPrJson, await githubRepoMeta(repo));
}

export async function githubDetail(pr: NormalizedPr): Promise<PrDetail> {
  const query = `query($owner:String!,$repo:String!,$number:Int!){
    repository(owner:$owner,name:$repo){ pullRequest(number:$number){
      reviewThreads(first:50){ nodes{ id isResolved path line
        comments(first:30){ nodes{ id body author{login} createdAt url } } } }
      comments(first:100){ nodes{ id body author{login} createdAt url } }
      reviews(first:50){ nodes{ author{login} body state submittedAt } }
    } }
  }`;
  const out = await gh([
    "api", "graphql",
    "-f", `query=${query}`,
    "-F", `owner=${pr.owner}`,
    "-F", `repo=${pr.repo}`,
    "-F", `number=${pr.number}`,
  ]);
  const parsed = JSON.parse(out) as { data?: { repository?: { pullRequest?: Record<string, unknown> } } };
  const pull = parsed.data?.repository?.pullRequest ?? {};
  const threads: PrThread[] = [];
  const comments: PrComment[] = [];
  const threadNodes = ((pull["reviewThreads"] as { nodes?: unknown[] } | undefined)?.nodes ?? []) as unknown[];
  for (const rawNode of threadNodes) {
    if (typeof rawNode !== "object" || rawNode === null) continue;
    const node = rawNode as Record<string, unknown>;
    const threadComments = ((node["comments"] as { nodes?: unknown[] } | undefined)?.nodes ?? []) as unknown[];
    const mapped: Array<{ id: string; author: string; body: string; createdAt: number; url?: string }> = [];
    for (const rawComment of threadComments) {
      if (typeof rawComment !== "object" || rawComment === null) continue;
      const comment = rawComment as Record<string, unknown>;
      const mappedComment = {
        id: String(comment["id"] ?? ""),
        author: String((comment["author"] as Record<string, unknown> | undefined)?.["login"] ?? ""),
        body: String(comment["body"] ?? ""),
        createdAt: isoMs(comment["createdAt"]),
        ...(typeof comment["url"] === "string" ? { url: comment["url"] } : {}),
      };
      mapped.push(mappedComment);
      comments.push({ ...mappedComment, kind: "review-comment", ...(typeof node["path"] === "string" ? { path: node["path"] } : {}), ...(typeof node["line"] === "number" ? { line: node["line"] } : {}) });
    }
    if (mapped.length === 0) continue;
    const first = mapped[0]!;
    threads.push({
      id: String(node["id"] ?? ""),
      author: first.author,
      ...(typeof node["path"] === "string" ? { path: node["path"] } : {}),
      ...(typeof node["line"] === "number" ? { line: node["line"] } : {}),
      body: mapped.map((item) => `${item.author}: ${item.body}`).join("\n\n"),
      createdAt: first.createdAt,
      ...(first.url === undefined ? {} : { url: first.url }),
      resolved: node["isResolved"] === true,
      authors: [...new Set(mapped.map((item) => item.author))],
    });
  }
  const issueComments = ((pull["comments"] as { nodes?: unknown[] } | undefined)?.nodes ?? []) as unknown[];
  for (const rawComment of issueComments) {
    if (typeof rawComment !== "object" || rawComment === null) continue;
    const comment = rawComment as Record<string, unknown>;
    comments.push({
      id: String(comment["id"] ?? ""),
      author: String((comment["author"] as Record<string, unknown> | undefined)?.["login"] ?? ""),
      body: String(comment["body"] ?? ""),
      createdAt: isoMs(comment["createdAt"]),
      ...(typeof comment["url"] === "string" ? { url: comment["url"] } : {}),
      kind: "comment",
    });
  }
  const reviews = ((pull["reviews"] as { nodes?: unknown[] } | undefined)?.nodes ?? []) as unknown[];
  for (const rawReview of reviews) {
    if (typeof rawReview !== "object" || rawReview === null) continue;
    const review = rawReview as Record<string, unknown>;
    const body = String(review["body"] ?? "");
    if (body.trim() === "") continue;
    comments.push({
      id: `review:${String(review["submittedAt"] ?? "")}:${String((review["author"] as Record<string, unknown> | undefined)?.["login"] ?? "")}`,
      author: String((review["author"] as Record<string, unknown> | undefined)?.["login"] ?? ""),
      body,
      createdAt: isoMs(review["submittedAt"]),
      kind: "review",
    });
  }
  return summarizeDetail(threads, comments);
}

export function summarizeDetail(threads: PrThread[], comments: PrComment[]): PrDetail {
  const latest = latestByOthers(comments);
  return { threads, comments, commentsCount: comments.length, ...(latest === undefined ? {} : { latestCommentAt: latest }) };
}

export function latestByOthers(comments: PrComment[], viewer?: string): number | undefined {
  let latest: number | undefined;
  for (const comment of comments) {
    if (viewer !== undefined && comment.author === viewer) continue;
    if (comment.createdAt > 0 && (latest === undefined || comment.createdAt > latest)) latest = comment.createdAt;
  }
  return latest;
}

export async function githubReply(pr: NormalizedPr, threadId: string, body: string): Promise<void> {
  const mutation = `mutation($threadId:ID!,$body:String!){ addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$threadId, body:$body}){ comment{ url } } }`;
  await gh(["api", "graphql", "-f", `query=${mutation}`, "-F", `threadId=${threadId}`, "-f", `body=${body}`]);
}

export async function githubResolve(pr: NormalizedPr, threadId: string): Promise<void> {
  const mutation = `mutation($threadId:ID!){ resolveReviewThread(input:{threadId:$threadId}){ thread{ isResolved } } }`;
  await gh(["api", "graphql", "-f", `query=${mutation}`, "-F", `threadId=${threadId}`]);
}

export async function githubApprove(pr: NormalizedPr): Promise<void> {
  await gh(["pr", "review", String(pr.number), "--repo", `${pr.owner}/${pr.repo}`, "--approve"]);
}

export async function githubMerge(pr: NormalizedPr, method: MergeMethod, expectedHeadSha: string): Promise<void> {
  await gh([
    "api",
    "-X",
    "PUT",
    `repos/${pr.owner}/${pr.repo}/pulls/${pr.number}/merge`,
    "-f",
    `sha=${expectedHeadSha}`,
    "-f",
    `merge_method=${method}`,
  ]);
}

// --- Forgejo / Gitea (REST API) ---

function apiBase(repo: RepoInfo): string {
  return repo.baseUrl === "" ? `https://${repo.host}` : repo.baseUrl;
}

async function forgejoJson<T>(repo: RepoInfo, config: ForgeConfig, path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const token = tokenFor(repo, config);
  if (token === "") throw new Error(`Forgejo token missing for ${repo.host}`);
  const response = await fetch(`${apiBase(repo)}/api/v1${path}`, {
    method: init?.method ?? "GET",
    headers: {
      authorization: `token ${token}`,
      ...(init?.body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(init?.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`Forgejo ${response.status}${text === "" ? "" : `: ${text.slice(0, 200)}`}`);
  }
  return (await response.json().catch(() => ({}))) as T;
}

export async function forgejoViewer(repo: RepoInfo, config: ForgeConfig): Promise<string> {
  const key = `forgejo:${repo.host}`;
  const cached = viewerCache.get(key);
  if (cached !== undefined && cached.expiresAt > Date.now()) return cached.login;
  const user = await forgejoJson<{ login?: unknown }>(repo, config, "/user");
  const login = String(user.login ?? "");
  if (login === "") throw new Error("Forgejo user has no login.");
  viewerCache.set(key, { login, expiresAt: Date.now() + 60_000 });
  return login;
}

function forgejoRepo(pr: NormalizedPr): RepoInfo {
  return { path: pr.repoPath, display: pr.repoDisplay, forge: "forgejo", host: pr.host, owner: pr.owner, repo: pr.repo, baseUrl: pr.baseUrl, remoteUrl: "" };
}

async function forgejoReviewState(
  repo: RepoInfo,
  config: ForgeConfig,
  number: number,
  viewer: string,
): Promise<{ approvedByMe: boolean; decision: ReviewDecision }> {
  const raw = await forgejoJson<unknown[]>(repo, config, `/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}/pulls/${number}/reviews?limit=50`).catch(() => []);
  const latest = new Map<string, string>();
  for (const item of Array.isArray(raw) ? raw : []) {
    if (typeof item !== "object" || item === null) continue;
    const review = item as Record<string, unknown>;
    const author = String((review["user"] as Record<string, unknown> | undefined)?.["login"] ?? "");
    const state = String(review["state"] ?? "").toUpperCase();
    if (author === "" || (state !== "APPROVED" && state !== "REQUEST_CHANGES")) continue;
    latest.set(author, state);
  }
  const states = [...latest.values()];
  return {
    approvedByMe: latest.get(viewer) === "APPROVED",
    decision: states.includes("REQUEST_CHANGES") ? "changes_requested" : states.includes("APPROVED") ? "approved" : "none",
  };
}

function mapForgejoPr(
  repo: RepoInfo,
  viewer: string,
  raw: Record<string, unknown>,
  reviewState?: { approvedByMe: boolean; decision: ReviewDecision },
): NormalizedPr {
  const number = typeof raw["number"] === "number" ? raw["number"] : 0;
  const user = (raw["user"] ?? {}) as Record<string, unknown>;
  const author = String(user["login"] ?? "");
  const head = (raw["head"] ?? {}) as Record<string, unknown>;
  const base = (raw["base"] ?? {}) as Record<string, unknown>;
  const requested = Array.isArray(raw["requested_reviewers"])
    ? raw["requested_reviewers"].map((item) => (typeof item === "object" && item !== null ? String((item as Record<string, unknown>)["login"] ?? "") : "")).filter((login) => login !== "")
    : [];
  const headRepo = (head["repo"] ?? {}) as Record<string, unknown>;
  const baseRepo = (base["repo"] ?? {}) as Record<string, unknown>;
  const headFull = String(headRepo["full_name"] ?? "");
  const baseFull = String(baseRepo["full_name"] ?? `${repo.owner}/${repo.repo}`);
  const crossRepo = headFull !== "" && headFull !== baseFull;
  const commentsCount = typeof raw["comments"] === "number" ? raw["comments"] : 0;
  const state: PrState = raw["merged"] === true || typeof raw["merged_at"] === "string"
    ? "merged"
    : raw["state"] === "closed" ? "closed" : "open";
  const isDraft = raw["draft"] === true;
  let approveDisabledReason: string | undefined;
  if (state !== "open") approveDisabledReason = state === "merged" ? "PR is already merged" : "PR is closed";
  else if (author === viewer) approveDisabledReason = "You cannot approve your own PR";
  const canApprove = approveDisabledReason === undefined;
  let mergeDisabledReason: string | undefined;
  if (state === "merged") mergeDisabledReason = "PR is already merged";
  else if (state === "closed") mergeDisabledReason = "PR is closed";
  else if (isDraft) mergeDisabledReason = "Draft PRs cannot be merged";
  else if (raw["mergeable"] === false) mergeDisabledReason = "PR has conflicts or cannot be merged";
  const canMerge = mergeDisabledReason === undefined;
  return {
    key: prKey(repo.path, number),
    repoPath: repo.path,
    repoDisplay: repo.display,
    forge: "forgejo",
    host: repo.host,
    owner: repo.owner,
    repo: repo.repo,
    number,
    title: String(raw["title"] ?? ""),
    url: String(raw["html_url"] ?? `${apiBase(repo)}/${repo.owner}/${repo.repo}/pulls/${number}`),
    author,
    authorIsMe: author === viewer,
    ownerIsMe: repo.owner.toLowerCase() === viewer.toLowerCase(),
    isDraft,
    reviewDecision: reviewState?.decision ?? "none",
    requestedReviewers: requested,
    reviewRequestedOfMe: requested.includes(viewer),
    headSha: String(head["sha"] ?? ""),
    headRefName: String(head["ref"] ?? ""),
    baseRefName: String(base["ref"] ?? "main"),
    updatedAt: isoMs(raw["updated_at"]),
    additions: typeof raw["additions"] === "number" ? raw["additions"] : 0,
    deletions: typeof raw["deletions"] === "number" ? raw["deletions"] : 0,
    checks: "none",
    commentsCount,
    crossRepo,
    maintainerCanModify: false,
    canPushHead: !crossRepo,
    fetchRef: `refs/pull/${number}/head`,
    replyMode: "pr-comment",
    canResolve: false,
    baseUrl: repo.baseUrl === "" ? `https://${repo.host}` : repo.baseUrl,
    state,
    approvedByMe: reviewState?.approvedByMe === true,
    canApprove,
    ...(approveDisabledReason === undefined ? {} : { approveDisabledReason }),
    canMerge,
    ...(mergeDisabledReason === undefined ? {} : { mergeDisabledReason }),
    mergeMethods: ["merge", "squash", "rebase"],
  };
}

export async function listForgejoPrs(repo: RepoInfo, viewer: string, config: ForgeConfig): Promise<NormalizedPr[]> {
  const raw = await forgejoJson<unknown[]>(repo, config, `/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}/pulls?state=open&limit=50&page=1`);
  const prs = (Array.isArray(raw) ? raw : []).map((item) => mapForgejoPr(repo, viewer, item as Record<string, unknown>));
  // Forgejo's list has no comment timestamps; fetch issue comments to spot new activity (bounded by open PR count).
  for (const pr of prs) {
    const detail = await forgejoDetail(pr, config).catch(() => undefined);
    if (detail === undefined) continue;
    const latest = latestByOthers(detail.comments, viewer);
    if (latest !== undefined) pr.latestCommentAt = latest;
    pr.commentsCount = detail.commentsCount;
  }
  return prs;
}

export async function fetchForgejoPr(repo: RepoInfo, number: number, viewer: string, config: ForgeConfig): Promise<NormalizedPr> {
  const raw = await forgejoJson<Record<string, unknown>>(repo, config, `/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}/pulls/${number}`);
  const pr = mapForgejoPr(repo, viewer, raw, await forgejoReviewState(repo, config, number, viewer));
  const detail = await forgejoDetail(pr, config).catch(() => undefined);
  if (detail !== undefined) {
    const latest = latestByOthers(detail.comments, viewer);
    if (latest !== undefined) pr.latestCommentAt = latest;
    pr.commentsCount = detail.commentsCount;
  }
  return pr;
}

export async function forgejoDetail(pr: NormalizedPr, config: ForgeConfig): Promise<PrDetail> {
  const repo: RepoInfo = {
    path: pr.repoPath,
    display: pr.repoDisplay,
    forge: "forgejo",
    host: pr.host,
    owner: pr.owner,
    repo: pr.repo,
    baseUrl: pr.baseUrl,
    remoteUrl: "",
  };
  const basePath = `/repos/${encodeURIComponent(pr.owner)}/${encodeURIComponent(pr.repo)}`;
  const comments: PrComment[] = [];
  const threads: PrThread[] = [];
  const issueComments = await forgejoJson<unknown[]>(repo, config, `${basePath}/issues/${pr.number}/comments?limit=100`);
  for (const raw of Array.isArray(issueComments) ? issueComments : []) {
    const item = raw as Record<string, unknown>;
    const author = String((item["user"] as Record<string, unknown> | undefined)?.["login"] ?? "");
    comments.push({
      id: `issue:${String(item["id"] ?? "")}`,
      author,
      body: String(item["body"] ?? ""),
      createdAt: isoMs(item["created_at"]),
      ...(typeof item["html_url"] === "string" ? { url: item["html_url"] } : {}),
      kind: "comment",
    });
  }
  const reviews = await forgejoJson<unknown[]>(repo, config, `${basePath}/pulls/${pr.number}/reviews?limit=50`);
  for (const raw of Array.isArray(reviews) ? reviews : []) {
    const review = raw as Record<string, unknown>;
    const reviewId = review["id"];
    const reviewAuthor = String((review["user"] as Record<string, unknown> | undefined)?.["login"] ?? "");
    const submittedAt = isoMs(review["submitted_at"]);
    const body = String(review["body"] ?? "");
    if (body.trim() !== "") {
      comments.push({
        id: `review:${String(reviewId ?? "")}`,
        author: reviewAuthor,
        body,
        createdAt: submittedAt,
        ...(typeof review["html_url"] === "string" ? { url: review["html_url"] } : {}),
        kind: "review",
      });
    }
    if (typeof reviewId !== "number") continue;
    const reviewComments = await forgejoJson<unknown[]>(repo, config, `${basePath}/pulls/${pr.number}/reviews/${reviewId}/comments?limit=100`);
    for (const rawComment of Array.isArray(reviewComments) ? reviewComments : []) {
      const comment = rawComment as Record<string, unknown>;
      const author = String((comment["user"] as Record<string, unknown> | undefined)?.["login"] ?? "");
      const createdAt = isoMs(comment["created_at"]);
      const path = typeof comment["path"] === "string" ? comment["path"] : undefined;
      const line = typeof comment["position"] === "number" && comment["position"] > 0 ? comment["position"] : undefined;
      const url = typeof comment["html_url"] === "string" ? comment["html_url"] : undefined;
      const mapped = {
        id: `review-comment:${String(comment["id"] ?? "")}`,
        author,
        body: String(comment["body"] ?? ""),
        createdAt,
        ...(path === undefined ? {} : { path }),
        ...(line === undefined ? {} : { line }),
        ...(url === undefined ? {} : { url }),
      };
      comments.push({ ...mapped, kind: "review-comment" });
      threads.push({
        id: String(comment["id"] ?? `${reviewId}:${String(comment["id"] ?? "")}`),
        author,
        ...(path === undefined ? {} : { path }),
        ...(line === undefined ? {} : { line }),
        body: mapped.body,
        createdAt,
        ...(url === undefined ? {} : { url }),
        resolved: false,
        authors: [author],
      });
    }
  }
  return summarizeDetail(threads, comments);
}

export async function forgejoReply(pr: NormalizedPr, config: ForgeConfig, body: string): Promise<void> {
  const repo = forgejoRepo(pr);
  // Forgejo API has no in-reply-to review comment; post a conversation comment on the PR instead.
  await forgejoJson(repo, config, `/repos/${encodeURIComponent(pr.owner)}/${encodeURIComponent(pr.repo)}/issues/${pr.number}/comments`, {
    method: "POST",
    body: { body },
  });
}

export async function forgejoApprove(pr: NormalizedPr, config: ForgeConfig): Promise<void> {
  const repo = forgejoRepo(pr);
  await forgejoJson(repo, config, `/repos/${encodeURIComponent(pr.owner)}/${encodeURIComponent(pr.repo)}/pulls/${pr.number}/reviews`, {
    method: "POST",
    body: { event: "APPROVED", body: "" },
  });
}

export async function forgejoMerge(pr: NormalizedPr, method: MergeMethod, expectedHeadSha: string, config: ForgeConfig): Promise<void> {
  const repo = forgejoRepo(pr);
  await forgejoJson(repo, config, `/repos/${encodeURIComponent(pr.owner)}/${encodeURIComponent(pr.repo)}/pulls/${pr.number}/merge`, {
    method: "POST",
    body: { Do: method, head_commit_id: expectedHeadSha },
  });
}

// --- GitLab (glab CLI, best-effort when installed) ---

async function glabJson<T>(repo: RepoInfo, args: string[], fields?: Record<string, string>): Promise<T> {
  const cliArgs = ["api", "--hostname", repo.host, ...args];
  if (fields !== undefined) {
    for (const [key, value] of Object.entries(fields)) cliArgs.push("-f", `${key}=${value}`);
  }
  const result = await run("glab", cliArgs, { timeoutMs: 25_000 });
  if (result.code !== 0) throw await clientError(result, "glab api failed");
  try {
    return JSON.parse(result.stdout) as T;
  } catch {
    throw new Error("glab returned non-JSON output.");
  }
}

export async function gitlabViewer(repo: RepoInfo): Promise<string> {
  const key = `gitlab:${repo.host}`;
  const cached = viewerCache.get(key);
  if (cached !== undefined && cached.expiresAt > Date.now()) return cached.login;
  const user = await glabJson<{ username?: unknown }>(repo, ["/user"]);
  const login = String(user.username ?? "");
  if (login === "") throw new Error("GitLab user has no username.");
  viewerCache.set(key, { login, expiresAt: Date.now() + 60_000 });
  return login;
}

function glabDecision(mr: Record<string, unknown>): ReviewDecision {
  const detailed = String(mr["detailed_merge_status"] ?? mr["merge_status"] ?? "");
  if (detailed === "not_approved") return "review_required";
  if (mr["approved"] === true) return "approved";
  return "none";
}

function mapGitlabMr(repo: RepoInfo, viewer: string, raw: Record<string, unknown>): NormalizedPr {
  const iid = typeof raw["iid"] === "number" ? raw["iid"] : 0;
  const author = String((raw["author"] as Record<string, unknown> | undefined)?.["username"] ?? "");
  const reviewers = Array.isArray(raw["reviewers"])
    ? raw["reviewers"].map((item) => (typeof item === "object" && item !== null ? String((item as Record<string, unknown>)["username"] ?? "") : "")).filter((name) => name !== "")
    : [];
  const crossRepo = typeof raw["source_project_id"] === "number" && typeof raw["target_project_id"] === "number"
    ? raw["source_project_id"] !== raw["target_project_id"]
    : false;
  const rawState = String(raw["state"] ?? "opened");
  const state: PrState = rawState === "merged" ? "merged" : rawState === "closed" ? "closed" : "open";
  const isDraft = raw["draft"] === true || raw["work_in_progress"] === true;
  const approvedBy = Array.isArray(raw["approved_by"])
    ? raw["approved_by"].map((item) => (typeof item === "object" && item !== null ? String(((item as Record<string, unknown>)["user"] as Record<string, unknown> | undefined)?.["username"] ?? "") : ""))
    : [];
  const approvedByMe = approvedBy.includes(viewer);
  let approveDisabledReason: string | undefined;
  if (state !== "open") approveDisabledReason = state === "merged" ? "PR is already merged" : "PR is closed";
  else if (author === viewer) approveDisabledReason = "You cannot approve your own PR";
  const canApprove = approveDisabledReason === undefined;
  const detailed = String(raw["detailed_merge_status"] ?? raw["merge_status"] ?? "").toLowerCase();
  let mergeDisabledReason: string | undefined;
  if (state === "merged") mergeDisabledReason = "PR is already merged";
  else if (state === "closed") mergeDisabledReason = "PR is closed";
  else if (isDraft) mergeDisabledReason = "Draft PRs cannot be merged";
  else if (detailed === "conflict" || detailed === "cannot_be_merged" || detailed === "broken") mergeDisabledReason = "Merge conflicts";
  else if (detailed === "not_approved") mergeDisabledReason = "Requires approval";
  else if (detailed === "ci_must_pass" || detailed === "ci_still_running") mergeDisabledReason = "Checks must pass";
  else if (detailed === "discussions_not_resolved") mergeDisabledReason = "Unresolved discussions";
  else if (detailed !== "" && detailed !== "mergeable") mergeDisabledReason = `GitLab merge status: ${detailed.replace(/_/g, " ")}`;
  const canMerge = mergeDisabledReason === undefined;
  return {
    key: prKey(repo.path, iid),
    repoPath: repo.path,
    repoDisplay: repo.display,
    forge: "gitlab",
    host: repo.host,
    owner: repo.owner,
    repo: repo.repo,
    number: iid,
    title: String(raw["title"] ?? ""),
    url: String(raw["web_url"] ?? `${apiBase(repo)}/${repo.owner}/${repo.repo}/-/merge_requests/${iid}`),
    author,
    authorIsMe: author === viewer,
    ownerIsMe: repo.owner.toLowerCase() === viewer.toLowerCase(),
    isDraft,
    reviewDecision: glabDecision(raw),
    requestedReviewers: reviewers,
    reviewRequestedOfMe: reviewers.includes(viewer),
    headSha: String(raw["sha"] ?? ""),
    headRefName: String(raw["source_branch"] ?? ""),
    baseRefName: String(raw["target_branch"] ?? "main"),
    updatedAt: isoMs(raw["updated_at"]),
    additions: 0,
    deletions: 0,
    checks: "none",
    commentsCount: typeof raw["user_notes_count"] === "number" ? raw["user_notes_count"] : 0,
    crossRepo,
    maintainerCanModify: false,
    canPushHead: !crossRepo,
    fetchRef: `refs/merge-requests/${iid}/head`,
    replyMode: "inline",
    canResolve: true,
    baseUrl: repo.baseUrl === "" ? `https://${repo.host}` : repo.baseUrl,
    state,
    approvedByMe,
    canApprove,
    ...(approveDisabledReason === undefined ? {} : { approveDisabledReason }),
    canMerge,
    ...(mergeDisabledReason === undefined ? {} : { mergeDisabledReason }),
    mergeMethods: ["merge", "squash"],
  };
}

export async function listGitlabPrs(repo: RepoInfo, viewer: string): Promise<NormalizedPr[]> {
  const project = encodeURIComponent(`${repo.owner}/${repo.repo}`);
  const raw = await glabJson<unknown[]>(repo, [`/projects/${project}/merge_requests?state=opened&per_page=50&order_by=updated_at`]);
  return (Array.isArray(raw) ? raw : []).map((item) => mapGitlabMr(repo, viewer, item as Record<string, unknown>));
}

export async function fetchGitlabPr(repo: RepoInfo, number: number, viewer: string): Promise<NormalizedPr> {
  const project = encodeURIComponent(`${repo.owner}/${repo.repo}`);
  const raw = await glabJson<Record<string, unknown>>(repo, [`/projects/${project}/merge_requests/${number}`]);
  return mapGitlabMr(repo, viewer, raw);
}

export async function gitlabDetail(pr: NormalizedPr): Promise<PrDetail> {
  const repo: RepoInfo = { path: pr.repoPath, display: pr.repoDisplay, forge: "gitlab", host: pr.host, owner: pr.owner, repo: pr.repo, baseUrl: pr.baseUrl, remoteUrl: "" };
  const project = encodeURIComponent(`${pr.owner}/${pr.repo}`);
  const discussions = await glabJson<unknown[]>(repo, [`/projects/${project}/merge_requests/${pr.number}/discussions?per_page=100`]);
  const threads: PrThread[] = [];
  const comments: PrComment[] = [];
  for (const rawDiscussion of Array.isArray(discussions) ? discussions : []) {
    const discussion = rawDiscussion as Record<string, unknown>;
    const notes = Array.isArray(discussion["notes"]) ? discussion["notes"] : [];
    const discussionId = String(discussion["id"] ?? "");
    const authors: string[] = [];
    for (const rawNote of notes) {
      const note = (typeof rawNote === "object" && rawNote !== null ? rawNote : {}) as Record<string, unknown>;
      const author = String((note["author"] as Record<string, unknown> | undefined)?.["username"] ?? "");
      if (author !== "" && !authors.includes(author)) authors.push(author);
    }
    let first: { author: string; body: string; createdAt: number; path?: string; line?: number; url?: string; resolved: boolean } | undefined;
    for (const rawNote of notes) {
      const note = (typeof rawNote === "object" && rawNote !== null ? rawNote : {}) as Record<string, unknown>;
      if (note["system"] === true) continue;
      const author = String((note["author"] as Record<string, unknown> | undefined)?.["username"] ?? "");
      const mapped = {
        id: String(note["id"] ?? ""),
        author,
        body: String(note["body"] ?? ""),
        createdAt: isoMs(note["created_at"]),
        ...(typeof note["web_url"] === "string" ? { url: note["web_url"] } : {}),
      };
      const position = (note["position"] ?? {}) as Record<string, unknown>;
      const path = typeof position["new_path"] === "string" ? position["new_path"] : undefined;
      const line = typeof position["new_line"] === "number" ? position["new_line"] : undefined;
      comments.push({ ...mapped, kind: path === undefined ? "comment" : "review-comment", ...(path === undefined ? {} : { path }), ...(line === undefined ? {} : { line }) });
      if (first === undefined) {
        first = { author, body: mapped.body, createdAt: mapped.createdAt, ...(path === undefined ? {} : { path }), ...(line === undefined ? {} : { line }), ...(mapped.url === undefined ? {} : { url: mapped.url }), resolved: note["resolved"] === true };
      }
      if (path !== undefined) {
        threads.push({
          id: discussionId,
          author,
          ...(path === undefined ? {} : { path }),
          ...(line === undefined ? {} : { line }),
          body: mapped.body,
          createdAt: mapped.createdAt,
          ...(mapped.url === undefined ? {} : { url: mapped.url }),
          resolved: note["resolved"] === true,
          authors,
        });
      }
    }
  }
  return summarizeDetail(threads, comments);
}

export async function gitlabReply(pr: NormalizedPr, threadId: string, body: string): Promise<void> {
  const repo: RepoInfo = { path: pr.repoPath, display: pr.repoDisplay, forge: "gitlab", host: pr.host, owner: pr.owner, repo: pr.repo, baseUrl: pr.baseUrl, remoteUrl: "" };
  const project = encodeURIComponent(`${pr.owner}/${pr.repo}`);
  await glabJson(repo, ["-X", "POST", `/projects/${project}/merge_requests/${pr.number}/discussions/${encodeURIComponent(threadId)}/notes`], { body });
}

export async function gitlabResolve(pr: NormalizedPr, threadId: string): Promise<void> {
  const repo: RepoInfo = { path: pr.repoPath, display: pr.repoDisplay, forge: "gitlab", host: pr.host, owner: pr.owner, repo: pr.repo, baseUrl: pr.baseUrl, remoteUrl: "" };
  const project = encodeURIComponent(`${pr.owner}/${pr.repo}`);
  await glabJson(repo, ["-X", "PUT", `/projects/${project}/merge_requests/${pr.number}/discussions/${encodeURIComponent(threadId)}`], { resolved: "true" });
}

export async function gitlabApprove(pr: NormalizedPr): Promise<void> {
  const repo: RepoInfo = { path: pr.repoPath, display: pr.repoDisplay, forge: "gitlab", host: pr.host, owner: pr.owner, repo: pr.repo, baseUrl: pr.baseUrl, remoteUrl: "" };
  const project = encodeURIComponent(`${pr.owner}/${pr.repo}`);
  await glabJson(repo, ["-X", "POST", `/projects/${project}/merge_requests/${pr.number}/approve`]);
}

export async function gitlabMerge(pr: NormalizedPr, method: MergeMethod, expectedHeadSha: string): Promise<void> {
  const repo: RepoInfo = { path: pr.repoPath, display: pr.repoDisplay, forge: "gitlab", host: pr.host, owner: pr.owner, repo: pr.repo, baseUrl: pr.baseUrl, remoteUrl: "" };
  const project = encodeURIComponent(`${pr.owner}/${pr.repo}`);
  await glabJson(repo, ["-X", "PUT", `/projects/${project}/merge_requests/${pr.number}/merge`], {
    sha: expectedHeadSha,
    squash: method === "squash" ? "true" : "false",
  });
}

// --- dispatch helpers ---

export async function viewerFor(repo: RepoInfo, config: ForgeConfig): Promise<string> {
  if (repo.forge === "github") return githubViewer();
  if (repo.forge === "forgejo") return forgejoViewer(repo, config);
  if (repo.forge === "gitlab") return gitlabViewer(repo);
  throw new Error("Unsupported forge.");
}

export async function listPrs(repo: RepoInfo, viewer: string, config: ForgeConfig): Promise<NormalizedPr[]> {
  if (repo.forge === "github") return listGithubPrs(repo, viewer);
  if (repo.forge === "forgejo") return listForgejoPrs(repo, viewer, config);
  if (repo.forge === "gitlab") return listGitlabPrs(repo, viewer);
  return [];
}

export async function fetchPr(repo: RepoInfo, number: number, viewer: string, config: ForgeConfig): Promise<NormalizedPr> {
  if (repo.forge === "github") return fetchGithubPr(repo, number, viewer);
  if (repo.forge === "forgejo") return fetchForgejoPr(repo, number, viewer, config);
  if (repo.forge === "gitlab") return fetchGitlabPr(repo, number, viewer);
  throw new Error(`PR #${number} not found in ${repo.display}.`);
}

export async function fetchDetail(pr: NormalizedPr, config: ForgeConfig): Promise<PrDetail> {
  if (pr.forge === "github") return githubDetail(pr);
  if (pr.forge === "forgejo") return forgejoDetail(pr, config);
  return gitlabDetail(pr);
}

export async function replyToThread(pr: NormalizedPr, threadId: string, body: string, config: ForgeConfig): Promise<void> {
  if (pr.forge === "github") return githubReply(pr, threadId, body);
  if (pr.forge === "forgejo") return forgejoReply(pr, config, `Re: ${threadId}\n\n${body}`);
  return gitlabReply(pr, threadId, body);
}

export async function resolveThread(pr: NormalizedPr, threadId: string, config: ForgeConfig): Promise<void> {
  if (pr.forge === "github") return githubResolve(pr, threadId);
  if (pr.forge === "gitlab") return gitlabResolve(pr, threadId);
  throw new Error(`Resolving threads is not supported on ${pr.forge}.`);
}

export async function approvePullRequest(pr: NormalizedPr, config: ForgeConfig): Promise<void> {
  if (pr.forge === "github") return githubApprove(pr);
  if (pr.forge === "forgejo") return forgejoApprove(pr, config);
  if (pr.forge === "gitlab") return gitlabApprove(pr);
  throw new Error(`Approvals are not supported on ${pr.forge}.`);
}

export async function mergePullRequest(pr: NormalizedPr, method: MergeMethod, expectedHeadSha: string, config: ForgeConfig): Promise<void> {
  if (pr.forge === "github") return githubMerge(pr, method, expectedHeadSha);
  if (pr.forge === "forgejo") return forgejoMerge(pr, method, expectedHeadSha, config);
  if (pr.forge === "gitlab") return gitlabMerge(pr, method, expectedHeadSha);
  throw new Error(`Merging is not supported on ${pr.forge}.`);
}

export async function forgeStatus(
  forge: ForgeSupport,
  host: string,
  sampleRepo: RepoInfo | undefined,
  config: ForgeConfig,
): Promise<ForgeStatus> {
  if (forge === "github") {
    try {
      const viewer = await githubViewer();
      return { forge, host, ok: true, message: `gh · signed in as ${viewer}`, viewer };
    } catch (error) {
      return { forge, host, ok: false, message: error instanceof Error ? error.message : "gh not available" };
    }
  }
  if (forge === "forgejo") {
    if (sampleRepo === undefined) return { forge, host, ok: false, message: "no repo" };
    if (tokenFor(sampleRepo, config) === "") {
      return { forge, host, ok: false, message: "access token required" };
    }
    try {
      const viewer = await forgejoViewer(sampleRepo, config);
      return { forge, host, ok: true, message: `REST API · signed in as ${viewer}`, viewer };
    } catch (error) {
      return { forge, host, ok: false, message: error instanceof Error ? error.message : "Forgejo request failed" };
    }
  }
  if (forge === "gitlab") {
    const exists = await run("which", ["glab"], { timeoutMs: 3000 });
    if (exists.code !== 0) return { forge, host, ok: false, message: "glab not installed" };
    if (sampleRepo === undefined) return { forge, host, ok: false, message: "no repo" };
    try {
      const viewer = await gitlabViewer(sampleRepo);
      return { forge, host, ok: true, message: `glab · signed in as ${viewer}`, viewer };
    } catch (error) {
      return { forge, host, ok: false, message: error instanceof Error ? error.message : "glab failed" };
    }
  }
  return { forge, host, ok: true, message: "local repository (skipped)" };
}
