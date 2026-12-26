import { isRunActive, isUnread, runDisplay } from "../../runState.ts";
import {
  state,
  type PlanSection,
  type PrDetail,
  type ReviewFinding,
  type ReviewPr,
  type ReviewRunView,
  type ReviewThread,
  type SessionInfo,
} from "../state.ts";
import { esc, icon, timeAgo } from "../ui.ts";

const FORGE_LABELS: Record<string, string> = {
  github: "GitHub",
  forgejo: "Forgejo",
  gitlab: "GitLab",
  local: "local",
  unsupported: "unsupported",
};

export function forgeLabel(forge: string): string {
  return FORGE_LABELS[forge] ?? forge;
}

export function prNeedsAttention(pr: ReviewPr): boolean {
  return pr.unseenCommits || pr.unseenComments || isUnread(pr.review);
}

export function reviewUnseenCount(): number {
  const snapshot = state.reviews.snapshot;
  if (snapshot === null) return 0;
  return snapshot.prs.filter((pr) => (pr.reviewRequestedOfMe || pr.authorIsMe) && prNeedsAttention(pr)).length;
}

function prAttrs(pr: { repoPath: string; number: number }): string {
  return `data-repo="${esc(pr.repoPath)}" data-number="${pr.number}"`;
}

function decisionBadge(pr: ReviewPr): string {
  if (pr.isDraft) return `<span class="badge mute">Draft</span>`;
  if (pr.reviewDecision === "changes_requested") return `<span class="badge red">Changes requested</span>`;
  if (pr.reviewDecision === "approved") return `<span class="badge green">Approved</span>`;
  if (pr.reviewDecision === "review_required") return `<span class="badge mute">Review required</span>`;
  return "";
}

function checksBadge(pr: ReviewPr): string {
  if (pr.checks === "fail") return `<span class="badge red">Checks failing</span>`;
  if (pr.checks === "pending") return `<span class="badge mute">Checks pending</span>`;
  if (pr.checks === "pass") return `<span class="badge green">Checks pass</span>`;
  return "";
}

function prBadges(pr: ReviewPr): string {
  const parts: string[] = [];
  if (pr.unseenComments) parts.push(`<span class="badge soft">new comments${pr.commentsCount > 0 ? ` · ${pr.commentsCount}` : ""}</span>`);
  if (pr.unseenCommits) parts.push(`<span class="badge soft">new commits</span>`);
  const decision = decisionBadge(pr);
  if (decision !== "") parts.push(decision);
  const checks = checksBadge(pr);
  if (checks !== "") parts.push(checks);
  return parts.join("");
}

function sessionsForPr(pr: { repoPath: string; number: number }): SessionInfo[] {
  return state.sessions
    .filter((session) => session.archivedAt === undefined && session.review?.repoPath === pr.repoPath && session.review.number === pr.number)
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

function runningSession(pr: { repoPath: string; number: number }): SessionInfo | undefined {
  return sessionsForPr(pr).find((session) => session.isStreaming === true);
}

function roleLabelOf(role: string | undefined): string {
  return role === "plan" ? "Plan" : role === "apply" ? "Address" : "Review";
}

function readySession(pr: { repoPath: string; number: number }): SessionInfo | undefined {
  return sessionsForPr(pr).find((session) => session.isStreaming !== true && isUnread(session));
}

function activeReview(pr: ReviewPr): ReviewRunView | undefined {
  return isRunActive(pr.review) ? pr.review : undefined;
}

type PlanCoverLike = { updatedAt: number; reviewRunId?: string };

function planCoversReview(plan: PlanCoverLike | undefined, review: ReviewRunView | undefined): boolean {
  if (plan === undefined || review === undefined) return false;
  if (plan.reviewRunId !== undefined) return plan.reviewRunId === review.id;
  return plan.updatedAt >= (review.finishedAt ?? 0);
}

/** Completed, non-stale review with findings that the current plan does not cover yet. */
function unaddressedReview(pr: ReviewPr, review: ReviewRunView | undefined, plan: PlanCoverLike | undefined): ReviewRunView | undefined {
  if (pr.authorIsMe !== true || review === undefined || review.state !== "done" || review.stale) return undefined;
  if ((review.findings?.length ?? 0) === 0) return undefined;
  return planCoversReview(plan, review) ? undefined : review;
}

function isBotAuthor(author: string): boolean {
  const name = author.toLowerCase();
  return name.endsWith("[bot]") || name.endsWith("-bot") || name.startsWith("copilot-pull-request-reviewer");
}

/** Unresolved threads, comments/reviews from other people (not bots), requested changes, or review findings. */
export function hasFeedbackToAddress(pr: ReviewPr, detail: Pick<PrDetail, "threads" | "detail" | "review">): boolean {
  const review = detail.review ?? pr.review;
  if (review?.state === "done" && (review.findings?.length ?? 0) > 0) return true;
  if (pr.reviewDecision === "changes_requested") return true;
  const fromOthers = (author: string): boolean => author !== pr.author && !isBotAuthor(author);
  if (detail.threads.some((thread) => !thread.resolved && (thread.authors ?? [thread.author]).some(fromOthers))) return true;
  return detail.detail.comments.some((comment) => comment.kind !== "review-comment" && fromOthers(comment.author));
}

function startingFor(pr: { repoPath: string; number: number }, actions: string[]): boolean {
  const starting = state.reviews.starting;
  return starting !== null && starting.key === `${pr.repoPath}#${pr.number}` && actions.includes(starting.action);
}

function activeAddressRun(pr: ReviewPr): ReviewRunView | undefined {
  if (isRunActive(pr.applyRun)) return pr.applyRun;
  if (isRunActive(pr.planRun)) return pr.planRun;
  return undefined;
}

function reviewBusy(pr: ReviewPr): boolean {
  return (
    startingFor(pr, ["review"]) ||
    activeReview(pr) !== undefined ||
    sessionsForPr(pr).some((session) => session.isStreaming === true && session.review?.role === "review")
  );
}

/** True while any work for this PR is running (preparing/running runs or any streaming session). */
function prBusy(pr: ReviewPr): boolean {
  const starting = state.reviews.starting;
  return (
    (starting !== null && starting.key === `${pr.repoPath}#${pr.number}`) ||
    isRunActive(pr.review) ||
    isRunActive(pr.planRun) ||
    isRunActive(pr.applyRun) ||
    sessionsForPr(pr).some((session) => session.isStreaming === true)
  );
}

function reviewButtonHtml(pr: ReviewPr, cls: string): string {
  const busy = reviewBusy(pr);
  const starting = startingFor(pr, ["review"]);
  const run = pr.review;
  let label = "Review";
  if (busy) label = starting || run?.state === "preparing" ? "Starting" : "Reviewing";
  else if (run?.state === "done") label = run.stale ? "Review new commits" : "Review again";
  else if (run?.state === "error") label = "Retry review";
  else if (run?.state === "stopped") label = "Review again";
  return `<button class="btn ${cls}" data-action="start-review" ${prAttrs(pr)} ${busy ? "disabled" : ""}>${busy ? `<span class="work-spinner" role="status" aria-label="${esc(label)}"></span>${esc(label)}` : esc(label)}</button>`;
}

const MERGE_METHOD_LABELS: Record<string, string> = {
  merge: "Merge commit",
  squash: "Squash",
  rebase: "Rebase",
};

function mutatingFor(pr: { repoPath: string; number: number }, action: "approve" | "merge"): boolean {
  const mutating = state.reviews.mutating;
  return mutating !== null && mutating.key === `${pr.repoPath}#${pr.number}` && mutating.action === action;
}

function decisionControlsHtml(pr: ReviewPr): string {
  const prState = pr.state ?? "open";
  if (prState === "merged") return `<div class="decision-row"><span class="badge green">Merged</span></div>`;
  if (prState === "closed") return `<div class="decision-row"><span class="badge mute">Closed</span></div>`;
  const busy = prBusy(pr);
  if (pr.authorIsMe) {
    const mutating = mutatingFor(pr, "merge");
    const methods = pr.mergeMethods !== undefined && pr.mergeMethods.length > 0 ? pr.mergeMethods : ["merge" as const];
    const methodSelect = methods.length > 1
      ? `<select id="merge-method" class="mini-select" aria-label="Merge method" ${busy || mutating ? "disabled" : ""}>${methods.map((method) => `<option value="${esc(method)}">${esc(MERGE_METHOD_LABELS[method] ?? method)}</option>`).join("")}</select>`
      : "";
    const disabled = !pr.canMerge || busy || mutating;
    const label = mutating ? `<span class="work-spinner" role="status" aria-label="Merging"></span>Merging` : "Merge PR";
    const reason = !pr.canMerge && pr.mergeDisabledReason !== undefined && pr.mergeDisabledReason !== "" ? `<p class="review-note">${esc(pr.mergeDisabledReason)}</p>` : "";
    return `<div class="decision-row">${methodSelect}<button class="btn ${pr.canMerge ? "" : "ghost"} small" data-action="merge-pr" ${prAttrs(pr)} ${disabled ? "disabled" : ""}>${label}</button></div>${reason}`;
  }
  if (pr.approvedByMe === true) {
    return `<div class="decision-row"><button class="btn ghost small" disabled>${icon("check", "sm")}Approved</button></div>`;
  }
  const mutating = mutatingFor(pr, "approve");
  const disabled = !pr.canApprove || busy || mutating;
  const label = mutating ? `<span class="work-spinner" role="status" aria-label="Approving"></span>Approving` : "Approve PR";
  const reason = !pr.canApprove && pr.approveDisabledReason !== undefined && pr.approveDisabledReason !== "" ? `<p class="review-note">${esc(pr.approveDisabledReason)}</p>` : "";
  return `<div class="decision-row"><button class="btn ${pr.canApprove ? "" : "ghost"} small" data-action="approve-pr" ${prAttrs(pr)} ${disabled ? "disabled" : ""}>${label}</button></div>${reason}`;
}

function activeRunLabel(run: ReviewRunView, hasPlan: boolean): string {
  if (run.role === "apply") {
    const count = run.sectionIds?.length ?? 0;
    return count > 0 ? `Applying ${count} section${count === 1 ? "" : "s"}` : "Applying changes";
  }
  if (run.role === "plan") return hasPlan ? "Updating plan" : "Planning";
  return run.state === "preparing" ? "Review starting" : run.state === "waiting" ? "Review waiting" : "Review running";
}

function reviewListStateHtml(pr: ReviewPr): string {
  const run = pr.review;
  if (run === undefined) return "";
  const display = runDisplay(run);
  const dot = isUnread(run) ? `<span class="unread"></span>` : "";
  if (display === "error") return `<span class="pr-ready failed">${dot}Review failed</span>`;
  if (display === "stopped") return `<span class="pr-ready">${dot}Review stopped</span>`;
  if (display !== "done" && display !== "unread") return "";
  const count = run.findings?.length ?? 0;
  const detail = count > 0 ? ` · ${count} finding${count === 1 ? "" : "s"}` : "";
  if (display === "unread") return `<span class="pr-ready"><span class="unread"></span>Review finished${detail}</span>`;
  if (run.stale) return `<span class="pr-ready">Review outdated${detail}</span>`;
  return `<span class="pr-ready muted">Reviewed${detail}</span>`;
}

function listStatusHtml(pr: ReviewPr): string {
  const parts: string[] = [];
  const running = runningSession(pr);
  const activeAddr = activeAddressRun(pr);
  if (running !== undefined) {
    const role = running.review?.role;
    const label = role === "plan" ? "Planning" : role === "apply" ? "Applying" : "Review";
    parts.push(`<span class="pr-running"><span class="work-spinner" role="status" aria-label="Working"></span>${label} running</span>`);
  } else if (activeAddr !== undefined) {
    parts.push(`<span class="pr-running"><span class="work-spinner" role="status" aria-label="Working"></span>${esc(activeRunLabel(activeAddr, pr.plan !== undefined))}</span>`);
  } else {
    const active = activeReview(pr);
    if (active !== undefined) {
      parts.push(`<span class="pr-running"><span class="work-spinner" role="status" aria-label="Working"></span>${esc(activeRunLabel(active, false))}</span>`);
    } else {
      const ready = readySession(pr);
      if (ready !== undefined && ready.review?.role !== "review") {
        const label = ready.review?.role === "plan" ? "Plan" : "Address";
        parts.push(`<span class="pr-ready"><span class="unread"></span>${label} finished</span>`);
      }
      parts.push(reviewListStateHtml(pr));
      for (const [run, label] of [[pr.applyRun, "Apply"], [pr.planRun, "Plan"]] as const) {
        if (run !== undefined && !isRunActive(run) && (run.state === "error" || run.state === "stopped")) {
          parts.push(`<span class="pr-ready failed">${label} ${run.state === "error" ? "failed" : "stopped"}</span>`);
        }
      }
    }
  }
  const addrBusy =
    activeAddr !== undefined ||
    activeReview(pr) !== undefined ||
    startingFor(pr, ["plan", "regenerate", "apply", "review"]) ||
    running !== undefined;
  if (pr.plan !== undefined && !addrBusy) {
    const { applied, total, pending, selected, failed } = pr.plan;
    if (unaddressedReview(pr, pr.review, pr.plan) !== undefined) {
      parts.push(`<span class="pr-ready"><span class="unread"></span>Plan · new findings to address</span>`);
    } else if (pending === 0 && failed === 0 && applied === total && total > 0) {
      parts.push(`<span class="pr-ready muted">Plan applied · ${applied}/${total}</span>`);
    } else if (total > 0) {
      const off = pending - selected;
      parts.push(`<span class="pr-ready muted">Plan · ${applied}/${total} applied${off > 0 ? ` · ${off} off` : ""}</span>`);
    }
  }
  return parts.join("");
}

function prRowHtml(pr: ReviewPr): string {
  return `<button class="pr-row" data-action="open-pr" ${prAttrs(pr)}>
    <span class="pr-main">
      <span class="pr-top"><span class="pr-repo">${esc(pr.repoDisplay)} · #${pr.number}</span><span class="forge">${esc(forgeLabel(pr.forge))}</span></span>
      <span class="pr-title">${esc(pr.title)}</span>
      <span class="pr-meta">
        ${prBadges(pr)}
        ${listStatusHtml(pr)}
      </span>
    </span>
    <span class="row-right">
      ${prNeedsAttention(pr) ? `<span class="unread"></span>` : ""}
      <span class="time">${timeAgo(pr.updatedAt)}</span>
    </span>
  </button>`;
}

function findingHtml(finding: ReviewFinding): string {
  const severity = finding.severity.toLowerCase();
  const sevClass = severity === "blocker" || severity === "critical" ? "red" : severity === "major" || severity === "high" ? "soft" : "mute";
  const location = finding.file === undefined ? "" : `<span class="path">${esc(finding.file)}${finding.line === undefined ? "" : `:${finding.line}`}</span>`;
  return `<div class="finding">
      <div class="finding-head"><span class="badge ${sevClass}">${esc(finding.severity)}</span><span class="finding-title">${esc(finding.title)}</span></div>
      ${location}
      ${finding.body === undefined || finding.body === "" ? "" : `<div class="quote">${esc(finding.body)}</div>`}
    </div>`;
}

function reviewCardHtml(pr: ReviewPr, review: ReviewRunView | undefined, plan: PlanCoverLike | undefined): string {
  if (review === undefined) return "";
  const sessionExists = review.sessionId !== undefined && state.sessions.some((session) => session.id === review.sessionId);
  const sessionButton = sessionExists ? `<button class="btn ghost small" data-action="open-session" data-id="${esc(review.sessionId ?? "")}">Open session</button>` : "";
  if (isRunActive(review)) {
    const label = review.state === "preparing" ? "Review starting…" : review.state === "waiting" ? "Review waiting for input" : "Review running";
    return `<div class="review-card active">
      <div class="review-card-head"><span class="work-spinner" role="status" aria-label="Working"></span><span class="card-title">${label}</span><span class="time">started ${timeAgo(review.startedAt)}</span></div>
      ${sessionButton === "" ? "" : `<div class="review-card-actions">${sessionButton}</div>`}
    </div>`;
  }
  const findings = review.findings ?? [];
  const needsPlan = pr.authorIsMe === true && unaddressedReview(pr, review, plan) !== undefined;
  const addressButton = !needsPlan
    ? ""
    : `<button class="btn small" data-action="${plan === undefined ? "start-plan" : "start-regenerate"}" ${prAttrs(pr)} ${prBusy(pr) ? "disabled" : ""}>${plan === undefined ? "Address feedback" : "Address findings"}</button>`;
  const actions = `${addressButton}${sessionButton}`;
  const actionsHtml = actions === "" ? "" : `<div class="review-card-actions">${actions}</div>`;
  const hasBlocker = findings.some((finding) => ["blocker", "critical"].includes(finding.severity.toLowerCase()));
  const badge = review.state === "error"
    ? `<span class="badge red">Failed</span>`
    : review.state === "stopped"
      ? `<span class="badge mute">Stopped</span>`
      : findings.length > 0
        ? `<span class="badge ${hasBlocker ? "red" : "soft"}">${findings.length} finding${findings.length === 1 ? "" : "s"}</span>`
        : `<span class="badge green">No findings</span>`;
  const head = `<div class="review-card-head"><span class="card-title">Review</span>${badge}${review.stale ? `<span class="badge mute">Outdated</span>` : ""}<span class="time">${review.finishedAt === undefined ? "" : timeAgo(review.finishedAt)}</span></div>`;
  const commitLabel = review.state === "done" ? "Reviewed commit" : review.state === "error" || review.state === "stopped" ? "PR head" : "Commit";
  const meta = `<div class="review-card-meta">${commitLabel} <span class="mono-s">${esc(review.headSha.slice(0, 7) || "unknown")}</span>${sessionExists ? ` · session <span class="mono-s">${esc((review.sessionId ?? "").slice(0, 8))}</span>` : ""}</div>`;
  const errorText = review.error === undefined || review.error === "" ? "" : `<p class="review-note">${esc(review.error)}</p>`;
  const staleNote = review.stale ? `<p class="review-note">PR head is now <span class="mono-s">${esc(pr.headSha.slice(0, 7))}</span> — review new commits to refresh.</p>` : "";
  const summary = review.summary === undefined || review.summary === "" ? "" : `<div class="review-summary">${esc(review.summary)}</div>`;
  const shownFindings = findings.slice(0, 3);
  const extraFindings = findings.slice(3);
  const list = findings.length === 0
    ? ""
    : `<div class="finding-list">${shownFindings.map(findingHtml).join("")}</div>${extraFindings.length === 0 ? "" : `<details class="plan-more findings-more"><summary>Show ${extraFindings.length} more finding${extraFindings.length === 1 ? "" : "s"}</summary><div class="finding-list">${extraFindings.map(findingHtml).join("")}</div></details>`}`;
  return `<div class="review-card">
      ${head}
      ${meta}
      ${errorText}${staleNote}${summary}${list}
      ${actionsHtml}
    </div>`;
}

function listScreenHtml(): string {
  const reviews = state.reviews;
  const snapshot = reviews.snapshot;
  const refreshing = reviews.refreshing || snapshot?.refreshing === true;
  const header = `<header class="screen-head">
      <div class="screen-head-main">
        <span class="screen-title">Reviews</span>
        <span class="count">${snapshot === null ? "" : `${snapshot.repos.length} repo${snapshot.repos.length === 1 ? "" : "s"} · ${uniqueForges(snapshot).length} forge${uniqueForges(snapshot).length === 1 ? "" : "s"}`}</span>
      </div>
      <div class="topbar-actions">
        ${refreshing ? `<span class="catchup"><span class="work-spinner" aria-hidden="true"></span>Updating</span>` : ""}
        <button class="iconbtn muted" data-action="refresh-reviews" aria-label="Refresh PRs" title="Refresh PRs">${icon("restore", "sm")}</button>
      </div>
    </header>
    <div class="search-bar">${icon("search", "sm")}<input id="reviews-search" type="text" placeholder="Search PRs, repos, authors" value="${esc(reviews.search)}" autocomplete="off" /></div>`;
  if (snapshot === null) {
    return `${header}<p class="empty">${reviews.error === "" ? "Loading repositories…" : esc(reviews.error)}</p>`;
  }
  const query = reviews.search.trim().toLowerCase();
  const matches = (pr: ReviewPr): boolean =>
    query === "" ||
    pr.title.toLowerCase().includes(query) ||
    pr.repoDisplay.toLowerCase().includes(query) ||
    pr.author.toLowerCase().includes(query) ||
    `#${pr.number}`.includes(query);
  const all = snapshot.prs.filter(matches);
  const needs = all.filter((pr) => pr.reviewRequestedOfMe);
  const mine = all.filter((pr) => pr.authorIsMe && !pr.reviewRequestedOfMe);
  // Others = peers' PRs on repos I own; PRs in upstream clones I don't own stay out of the inbox.
  const others = all.filter((pr) => !pr.authorIsMe && !pr.reviewRequestedOfMe && pr.ownerIsMe);
  const section = (label: string, prs: ReviewPr[]): string =>
    prs.length === 0
      ? ""
      : `<div class="section-head"><span class="group-name">${label} · ${prs.length}</span></div>
         <div class="pr-list">${prs.map(prRowHtml).join("")}</div>`;
  const othersHtml = others.length === 0
    ? ""
    : `<div class="section-head">
         <button class="group-toggle pr-others-toggle" data-action="toggle-others">
           <span class="chevron">${icon(reviews.othersOpen ? "chevronDown" : "chevronRight", "xs")}</span>
           <span class="group-name">Others · ${others.length}</span>
           <span class="count">${reviews.othersOpen ? "" : "tap to expand"}</span>
         </button>
       </div>
       ${reviews.othersOpen ? `<div class="pr-list">${others.map(prRowHtml).join("")}</div>` : ""}`;
  const body = needs.length + mine.length + others.length === 0
    ? `<p class="empty">${query === "" ? "No open PRs found." : "No matching PRs."}</p>`
    : `${section("Needs my review", needs)}${section("My PRs", mine)}${othersHtml}`;
  const problems = [...snapshot.errors];
  for (const status of snapshot.forges) {
    if (!status.ok && !problems.some((item) => item.includes(status.message))) {
      problems.push(`${forgeLabel(status.forge)}${status.host === "" ? "" : ` (${status.host})`}: ${status.message}`);
    }
  }
  const foot = `<div class="review-foot">
      ${problems.length === 0 ? "" : `<div class="review-problems">${problems.map((item) => `<div><span class="dot-warn"></span>${esc(item)}</div>`).join("")}</div>`}
      <span class="count">Updated ${snapshot.updatedAt === 0 ? "never" : `${timeAgo(snapshot.updatedAt)}`}</span>
    </div>`;
  return `${header}${reviews.error === "" ? "" : `<p class="notice">${esc(reviews.error)}</p>`}${body}${foot}`;
}

function uniqueForges(snapshot: { forges: Array<{ forge: string; ok: boolean }> }): string[] {
  return [...new Set(snapshot.forges.filter((status) => status.forge !== "local" && status.forge !== "unsupported" && status.ok).map((status) => status.forge))];
}

function detailHeader(pr: ReviewPr): string {
  return `<header class="screen-head pushed">
      <button class="head-back" data-action="back-reviews">${icon("chevronLeft", "sm")}Reviews</button>
      <span class="screen-sub" style="margin-left:auto">${esc(pr.repoDisplay)} #${pr.number} · ${esc(forgeLabel(pr.forge))}</span>
    </header>`;
}

function sessionRowHtml(session: SessionInfo): string {
  const role = session.review?.role ?? "review";
  const roleLabel = role === "plan" ? "Plan" : role === "apply" ? "Address" : "Review";
  const roleIcon = role === "review" ? "review" : role === "plan" ? "pencil" : "check";
  const live = session.isStreaming === true;
  const unread = isUnread(session);
  const status = live ? `<span class="status"><span class="work-spinner" role="status" aria-label="Working"></span>running</span>` : `<span class="status">${unread ? `<span class="unread"></span>` : ""}${timeAgo(session.updatedAt)}</span>`;
  return `<button class="session-item" data-action="open-session" data-id="${session.id}">
      <span class="role-icon">${icon(roleIcon, "sm")}</span>
      <span class="session-info"><span class="name">${esc(session.title)}</span><span class="role-label">${roleLabel}</span></span>
      ${status}
    </button>`;
}

function detailScreenHtml(): string {
  const detail = state.reviews.detail;
  const open = state.reviews.open;
  if (detail === null || open === null) {
    return `<header class="screen-head pushed">
        <button class="head-back" data-action="back-reviews">${icon("chevronLeft", "sm")}Reviews</button>
      </header>
      <p class="empty">${state.reviews.detailLoading ? "Loading PR…" : state.reviews.notice === "" ? "PR not loaded." : esc(state.reviews.notice)}</p>`;
  }
  const pr = detail.pr;
  const plan = detail.plan;
  const deltaParts: string[] = [];
  if (detail.delta.comments.length > 0) deltaParts.push(`${detail.delta.comments.length} new comment${detail.delta.comments.length === 1 ? "" : "s"}`);
  if (detail.delta.commitsChanged) deltaParts.push("new commits");
  const bannerText = deltaParts.join(" · ");
  const unresolved = detail.threads.filter((thread) => !thread.resolved);
  const sessions = sessionsForPr(pr);
  const busy = prBusy(pr);
  const planningHere = startingFor(pr, ["plan", "regenerate"]) || activeAddressRun(pr)?.role === "plan";
  const needsPlan = unaddressedReview(pr, detail.review ?? pr.review, plan) !== undefined;
  const feedback = pr.authorIsMe === true && hasFeedbackToAddress(pr, detail);
  const primaryAction = pr.authorIsMe
    ? planningHere
      ? `<button class="btn" disabled><span class="work-spinner" role="status" aria-label="Planning"></span>${plan === undefined ? "Planning" : "Updating plan"}</button>`
      : plan === undefined
        ? feedback
          ? `<button class="btn" data-action="start-plan" ${prAttrs(pr)} ${busy ? "disabled" : ""}>Address feedback</button>`
          : reviewButtonHtml(pr, "")
        : needsPlan
          ? `<button class="btn" data-action="start-regenerate" ${prAttrs(pr)} ${busy ? "disabled" : ""}>Address new findings</button>`
          : `<button class="btn" data-action="open-plan">Open plan</button>`
    : reviewButtonHtml(pr, "");
  const secondary = pr.authorIsMe && pr.review !== undefined ? reviewButtonHtml(pr, "ghost") : "";
  const planPills = plan === undefined ? "" : plan.sections.map((section) => {
    if (section.status === "applied") return `<span class="mini-pill done">Applied</span>`;
    if (section.status === "failed") return `<span class="mini-pill failed">Failed</span>`;
    return `<span class="mini-pill ${section.selected ? "on" : ""}">${section.selected ? "On" : "Off"}</span>`;
  }).join("");
  const planCard = plan === undefined
    ? ""
    : `<button class="card plan-card" data-action="open-plan">
        <span class="card-link">
          <span>
            <span class="card-title">Plan · ${plan.sections.length} section${plan.sections.length === 1 ? "" : "s"}</span>
            <span class="card-sub" style="display:block">${plan.sections.filter((section) => section.status === "applied").length} applied · ${plan.sections.filter((section) => section.status === "pending" && !section.selected).length} toggled off · updated ${timeAgo(plan.updatedAt)}</span>
          </span>
          <span class="chev">${icon("chevronRight", "sm")}</span>
        </span>
        <span class="mini-toggle-row">${planPills}</span>
      </button>`;
  const activityComments = detail.delta.comments.map((comment) => `<div class="activity-item">
      <span class="who">${esc(comment.author)}</span>${comment.path === undefined ? "" : ` <span class="path">${esc(comment.path)}${comment.line === undefined ? "" : `:${comment.line}`}</span>`}
      <div class="quote">${esc(comment.body)}</div>
    </div>`).join("");
  const activityCommit = detail.delta.commitsChanged
    ? `<div class="activity-item"><span class="who mono-s">${esc(pr.headSha.slice(0, 7))}</span> <span class="path">new commits${detail.delta.previousHeadSha === undefined ? "" : ` since ${esc(detail.delta.previousHeadSha.slice(0, 7))}`}</span></div>`
    : "";
  const activity = activityComments + activityCommit !== ""
    ? activityComments + activityCommit
    : `<p class="empty small-empty">Nothing new since your last look.</p>`;
  const worktree = detail.worktree;
  const worktreeLabel = worktree.state === "clean" ? `clean${worktree.headSha === undefined ? "" : ` · at ${worktree.headSha.slice(0, 7)}`}` : worktree.state === "local-changes" ? `local changes${worktree.aheadOfRemote > 0 ? ` · ${worktree.aheadOfRemote} unpushed commit${worktree.aheadOfRemote === 1 ? "" : "s"}` : ""}` : "not created yet";
  const sent = detail.sent.length === 0
    ? ""
    : `<div class="sent-log">${[...detail.sent].reverse().slice(0, 5).map((entry) => `<div class="kv-row"><span class="k">${entry.type}</span><span class="v">${esc(entry.detail)} · ${timeAgo(entry.at)}</span></div>`).join("")}</div>`;
  const pushWarning = pr.authorIsMe && !pr.canPushHead
    ? `<p class="review-note">This PR's head is a fork you cannot push to — addressing keeps commits local.</p>`
    : "";
  return `${detailHeader(pr)}
    <div class="review-scroll">
      <div class="pr-head">
        <div class="pr-title">${esc(pr.title)}</div>
        <div class="meta-line">
          <span>by <b>${pr.authorIsMe ? "you" : esc(pr.author)}</b></span><span>·</span><span>updated ${timeAgo(pr.updatedAt)}</span>
          ${decisionBadge(pr)} ${checksBadge(pr)}
        </div>
        <div class="meta-line">
          ${pr.additions + pr.deletions > 0 ? `<span class="diffstat"><span class="add">+${pr.additions}</span> <span class="del">−${pr.deletions}</span></span><span>·</span>` : ""}
          <span class="mono-s">head ${esc(pr.headSha.slice(0, 7) || "unknown")}</span>
          <span>·</span><span>${unresolved.length} unresolved thread${unresolved.length === 1 ? "" : "s"}</span>
          <span>·</span><span>${detail.detail.commentsCount} comment${detail.detail.commentsCount === 1 ? "" : "s"}</span>
        </div>
      </div>

      ${bannerText === "" ? "" : `<div class="banner">
          <span><b>${esc(bannerText)}</b> since your last look</span>
          ${pr.authorIsMe && plan !== undefined ? (planningHere ? `<button class="btn small" disabled><span class="work-spinner" role="status" aria-label="Planning"></span>Planning</button>` : `<button class="btn small" data-action="start-regenerate" ${prAttrs(pr)} ${busy ? "disabled" : ""}>Regenerate</button>`) : ""}
        </div>`}

      <div class="actions">
        ${primaryAction}
        ${secondary}
      </div>
      ${decisionControlsHtml(pr)}
      ${pushWarning}
      ${pr.authorIsMe ? "" : `<p class="review-note">Addressing is only available on PRs you author.</p>`}
      ${state.reviews.notice === "" ? "" : `<p class="notice">${esc(state.reviews.notice)}</p>`}
      ${reviewCardHtml(pr, detail.review, plan)}
      ${planCard}

      <div class="list-head"><span class="group-name">Sessions</span></div>
      <div class="plain-list">
        ${sessions.length === 0 ? `<p class="empty small-empty">No sessions yet.</p>` : sessions.map(sessionRowHtml).join("")}
      </div>

      <div class="list-head"><span class="group-name">New activity</span><span class="count">since your last look</span></div>
      <div class="activity-list">${activity}</div>

      <div class="list-head"><span class="group-name">Worktree</span></div>
      <div class="kv-row"><span class="k">Path</span><span class="v mono-s">${esc(worktree.path.replace(/^.*\/\.tau\//, "~/.tau/"))}</span></div>
      <div class="kv-row"><span class="k">State</span><span class="v">${esc(worktreeLabel)}</span></div>
      ${worktree.state === "missing" ? "" : `<div class="kv-row"><span class="k">Actions</span><span class="v"><button class="btn ghost small" data-action="discard-worktree" ${prAttrs(pr)}>Discard worktree</button></span></div>`}
      ${sent}
      <a class="link-out" href="${esc(pr.url)}" target="_blank" rel="noopener noreferrer"><span>Open on ${esc(forgeLabel(pr.forge))}</span>${icon("chevronRight", "sm")}</a>
    </div>`;
}

function longTextHtml(className: string, text: string, limit = 240): string {
  if (text.length <= limit) return `<div class="${className}">${esc(text)}</div>`;
  const cut = text.slice(0, limit - 20);
  const boundary = cut.lastIndexOf(" ");
  const preview = boundary > limit / 2 ? cut.slice(0, boundary) : cut;
  return `<div class="${className}"><span class="clamp-preview">${esc(preview)}…</span><details class="plan-more"><summary>Show full text</summary><div class="plan-more-body">${esc(text)}</div></details></div>`;
}

function planSectionHtml(section: PlanSection, key: string, busy = false): string {
  const applied = section.status === "applied";
  const failed = section.status === "failed";
  const checkboxId = `plan-${key.replace(/[^a-zA-Z0-9]/g, "-")}-${section.id}`;
  const toggle = applied
    ? `<input class="toggle-input" type="checkbox" checked disabled id="${esc(checkboxId)}" /><label class="switch" for="${esc(checkboxId)}"></label>`
    : `<input class="toggle-input" type="checkbox" ${section.selected ? "checked" : ""} ${busy ? "disabled" : ""} data-action="toggle-plan-section" data-id="${esc(section.id)}" id="${esc(checkboxId)}" /><label class="switch" for="${esc(checkboxId)}"></label>`;
  const replyLabel = applied ? "Draft reply · posted" : failed ? "Draft reply · not posted" : section.selected ? "Draft reply · posts on apply" : "Draft reply · skipped";
  const threads = section.threads.length === 0 ? "" : section.threads.map((threadId) => `<span class="thread-ref">${esc(threadId.length > 26 ? `${threadId.slice(0, 24)}…` : threadId)}</span>`).join("");
  const files = section.files.map((file) => `<span class="file-tag">${esc(file)}</span>`).join("");
  const statusNote = applied
    ? `<div class="applied-note">${icon("check", "xs")}Applied${section.commit === undefined || section.commit === "" ? "" : ` · commit <span class="mono-s">${esc(section.commit.slice(0, 7))}</span>`}${section.appliedAt === undefined ? "" : ` · ${timeAgo(section.appliedAt)}`}</div>`
    : failed
      ? `<div class="applied-note failed">${icon("alert", "xs")}Failed${section.error === undefined || section.error === "" ? "" : ` · ${esc(section.error)}`}</div>`
      : "";
  return `<div class="plan-section${section.selected || applied ? "" : " off"}${applied || failed ? " applied" : ""}">
      <div class="plan-row">
        ${toggle}
        <div class="plan-body">
          <div class="plan-title">${esc(section.title)}</div>
          ${section.summary === "" ? "" : longTextHtml("plan-desc", section.summary)}
          ${threads + files === "" ? "" : `<div class="plan-tags">${threads}${files}</div>`}
          ${section.reply === "" ? "" : `<div class="reply-draft"><span class="lbl">${replyLabel}</span>${longTextHtml("reply-text", section.reply, 300)}</div>`}
          ${statusNote}
        </div>
      </div>
    </div>`;
}

function planStatusHtml(pr: ReviewPr, detail: PrDetail): string {
  const key = `${pr.repoPath}#${pr.number}`;
  const planRun = detail.planRun;
  const applyRun = detail.applyRun;
  const planningActive = isRunActive(planRun) || startingFor(pr, ["plan", "regenerate"]);
  const applyingActive = isRunActive(applyRun) || startingFor(pr, ["apply"]);
  const sessionAction = (run: ReviewRunView | undefined): string => {
    if (run?.sessionId === undefined) return "";
    if (!state.sessions.some((session) => session.id === run.sessionId)) return "";
    return `<div class="review-card-actions"><button class="btn ghost small" data-action="open-session" data-id="${esc(run.sessionId)}">Open session</button></div>`;
  };
  const cards: string[] = [];
  if (applyingActive) {
    const selectedCount = detail.plan?.sections.filter((section) => section.status === "pending" && section.selected).length ?? 0;
    const count = applyRun?.sectionIds?.length ?? selectedCount;
    const label = count > 0 ? `Applying ${count} section${count === 1 ? "" : "s"}…` : "Applying changes…";
    cards.push(`<div class="review-card active"><div class="review-card-head"><span class="work-spinner" role="status" aria-label="Working"></span><span class="card-title">${label}</span><span class="time">started ${applyRun === undefined ? "just now" : timeAgo(applyRun.startedAt)}</span></div>${sessionAction(applyRun)}</div>`);
  } else if (applyRun !== undefined && (applyRun.state === "error" || applyRun.state === "stopped")) {
    cards.push(`<div class="review-card"><div class="review-card-head"><span class="card-title">Apply</span><span class="badge ${applyRun.state === "error" ? "red" : "mute"}">${applyRun.state === "error" ? "Failed" : "Stopped"}</span><span class="time">${applyRun.finishedAt === undefined ? "" : timeAgo(applyRun.finishedAt)}</span></div>${applyRun.error === undefined || applyRun.error === "" ? "" : `<p class="review-note">${esc(applyRun.error)}</p>`}${sessionAction(applyRun)}</div>`);
  }
  if (planningActive) {
    const label = detail.plan !== undefined ? "Updating plan…" : "Planning…";
    cards.push(`<div class="review-card active"><div class="review-card-head"><span class="work-spinner" role="status" aria-label="Working"></span><span class="card-title">${label}</span><span class="time">started ${planRun === undefined ? "just now" : timeAgo(planRun.startedAt)}</span></div>${sessionAction(planRun)}</div>`);
  } else if (planRun !== undefined && (planRun.state === "error" || planRun.state === "stopped")) {
    cards.push(`<div class="review-card"><div class="review-card-head"><span class="card-title">Plan</span><span class="badge ${planRun.state === "error" ? "red" : "mute"}">${planRun.state === "error" ? "Failed" : "Stopped"}</span><span class="time">${planRun.finishedAt === undefined ? "" : timeAgo(planRun.finishedAt)}</span></div>${planRun.error === undefined || planRun.error === "" ? "" : `<p class="review-note">${esc(planRun.error)}</p>`}${sessionAction(planRun)}</div>`);
  }
  return cards.join("");
}

function planScreenHtml(): string {
  const detail = state.reviews.detail;
  const plan = detail?.plan;
  if (detail === null || detail === undefined) {
    const number = state.reviews.open?.number;
    return `<header class="screen-head pushed">
        <button class="head-back" data-action="back-reviews">${icon("chevronLeft", "sm")}${number === undefined ? "Reviews" : `#${number}`}</button>
        <span class="screen-title">Plan</span>
        <span class="screen-sub" style="margin-left:auto">local · not posted</span>
      </header><p class="empty">${state.reviews.detailLoading ? "Loading PR…" : state.reviews.notice === "" ? "PR not loaded." : esc(state.reviews.notice)}</p>`;
  }
  const pr = detail.pr;
  const header = `<header class="screen-head pushed">
      <button class="head-back" data-action="back-plan">${icon("chevronLeft", "sm")}#${pr.number}</button>
      <span class="screen-title">Plan</span>
      <span class="screen-sub" style="margin-left:auto">local · not posted</span>
    </header>`;
  const busy = prBusy(pr);
  const planningHere = startingFor(pr, ["plan", "regenerate"]) || isRunActive(detail.planRun);
  const applyingHere = startingFor(pr, ["apply"]) || isRunActive(detail.applyRun);
  const notice = state.reviews.notice === "" ? "" : `<p class="notice">${esc(state.reviews.notice)}</p>`;
  const status = planStatusHtml(pr, detail);
  if (plan === undefined) {
    const feedback = pr.authorIsMe === true && hasFeedbackToAddress(pr, detail);
    return `${header}
      <div class="review-scroll">
        ${notice}
        ${status}
        <p class="empty">${planningHere ? "Generating plan sections from feedback…" : "No plan yet."}</p>
      </div>
      ${planningHere || feedback ? `<div class="plan-footer">
        <button class="btn block" data-action="start-plan" ${prAttrs(pr)} ${busy ? "disabled" : ""}>${planningHere ? `<span class="work-spinner" role="status" aria-label="Planning"></span>Planning` : "Address feedback"}</button>
      </div>` : ""}`;
  }
  const pending = plan.sections.filter((section) => section.status === "pending");
  const selected = pending.filter((section) => section.selected);
  const unaddressed = pr.authorIsMe === true ? unaddressedReview(pr, detail.review ?? pr.review, plan) : undefined;
  const needsPlanUpdate = unaddressed !== undefined;
  const newFindingCount = unaddressed?.findings?.length ?? 0;
  const updateBanner = needsPlanUpdate
    ? `<div class="banner"><span><b>${newFindingCount} new review finding${newFindingCount === 1 ? "" : "s"}</b> not in this plan yet</span><button class="btn small" data-action="start-regenerate" ${prAttrs(pr)} ${busy ? "disabled" : ""}>Regenerate</button></div>`
    : "";
  const selectedReplies = selected.filter((section) => section.reply !== "").length;
  const appliedCount = plan.sections.filter((section) => section.status === "applied").length;
  const offCount = pending.length - selected.length;
  const key = `${plan.repoPath}${plan.number}`;
  const applyCount = applyingHere ? detail.applyRun?.sectionIds?.length ?? selected.length : selected.length;
  const applyLabel = applyingHere
    ? `<span class="work-spinner" role="status" aria-label="Applying"></span>Applying ${applyCount} section${applyCount === 1 ? "" : "s"}`
    : planningHere
      ? `<span class="work-spinner" role="status" aria-label="Planning"></span>Waiting for plan`
      : pending.length === 0
        ? "All sections applied"
        : selected.length === 0
          ? "Select sections to apply"
          : `Apply ${selected.length} section${selected.length === 1 ? "" : "s"}`;
  const regenerateLabel = planningHere
    ? `<span class="work-spinner" role="status" aria-label="Planning"></span>Planning`
    : "Regenerate from feedback";
  const updatePlanButton = needsPlanUpdate && pending.length === 0
    ? `<button class="btn block" data-action="start-regenerate" ${prAttrs(pr)} ${busy ? "disabled" : ""}>${planningHere ? `<span class="work-spinner" role="status" aria-label="Planning"></span>Updating plan` : "Address new findings"}</button>`
    : `<button class="btn block" data-action="apply-plan" ${selected.length === 0 || busy ? "disabled" : ""}>${applyLabel}</button>`;
  const footerHint = applyingHere
    ? `<b>Applying ${applyCount} section${applyCount === 1 ? "" : "s"}…</b>`
    : planningHere
      ? `<b>Planning…</b>`
      : needsPlanUpdate && pending.length === 0
        ? `<b>${newFindingCount} new review finding${newFindingCount === 1 ? "" : "s"}</b> not in this plan yet`
        : pending.length === 0
          ? `<b>All sections applied</b>`
          : selected.length === 0
            ? `<b>${offCount} toggled off</b> · toggle a section on to apply later`
            : `<b>${selected.length} selected</b> → will push commits and post ${selectedReplies} repl${selectedReplies === 1 ? "y" : "ies"}`;
  return `${header}
    <div class="review-scroll">
      ${notice}
      ${status}
      ${updateBanner}
      <div class="plan-summary">
        <b>${plan.sections.length} section${plan.sections.length === 1 ? "" : "s"}</b>${appliedCount > 0 ? ` · ${appliedCount} applied` : ""}${offCount > 0 ? ` · ${offCount} toggled off` : ""}${pending.length === 0 && plan.sections.length > 0 ? " · all done" : " · toggling approves both the change and its reply."}
      </div>
      <div class="plan-list">${plan.sections.map((section) => planSectionHtml(section, key, busy)).join("")}</div>
      <p class="review-note">Plan stays local to you — nothing is pushed or posted until you apply. Toggled-off sections stay in the plan for a later round.</p>
    </div>
    <div class="plan-footer">
      <div class="hint">${footerHint}</div>
      ${updatePlanButton}
      <div class="plan-footer-actions">
        ${needsPlanUpdate && pending.length === 0 ? "" : `<button class="btn ghost small" data-action="start-regenerate" ${prAttrs(pr)} ${busy ? "disabled" : ""}>${regenerateLabel}</button>`}
        ${(detail.review ?? pr.review) === undefined ? "" : reviewButtonHtml(pr, "ghost small")}
      </div>
    </div>`;
}

export function reviewsViewHtml(): string {
  if (state.reviews.screen === "plan") return planScreenHtml();
  if (state.reviews.screen === "detail") return detailScreenHtml();
  return listScreenHtml();
}
