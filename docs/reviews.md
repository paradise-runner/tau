# Reviews tab — design & implementation

Tracks open PRs across the git repos under your review roots, lets you start Pi review sessions, see new comments/commits, and address feedback on your own PRs through a local toggleable plan that ends in commits and replies.

Status: implemented in `src/reviews.ts`, `src/forges.ts`, `src/worktrees.ts`, `src/reviewTools.ts`, `src/server.ts`, `src/daemon.ts`, `src/client/views/reviews.ts`, `src/client/main.ts`, `src/client/views/settings.ts`, `src/client/views/chat.ts`, `src/client/styles.css`. UI mockups live in `design/reviews-mockup.html`.

<img src="screenshots/tau-reviews-mobile.png" alt="Reviews list on iPhone" width="220"> <img src="screenshots/tau-plan-mobile.png" alt="Plan screen on iPhone" width="220">

## Architecture

Tau still runs two processes, with clear ownership:

| Owner | Responsibility |
| --- | --- |
| **Gateway** (`src/server.ts` + `src/reviews.ts`) | Repo scan, forge access, PR cache, watermarks, plans, sent log, worktrees, review HTTP API, worktree file API, WS `reviews_changed` broadcasts. |
| **Daemon** (`src/daemon.ts`) | `kind: "review"` sessions in PR worktrees, review-only Pi tools (`src/reviewTools.ts`). Tools call the gateway's internal endpoints, so forge/worktree/plan logic has one home. |

Files under `TAU_DATA_DIR` (default `~/.tau`):

- `data/reviews.json` — config (roots, forge tokens, host→forge overrides), watermarks, plans, sent log, last PR snapshot cache. Written with mode `0600` because it can hold forge tokens.
- `data/worktrees.json` — worktree index (`repoPath`, PR number, path, createdAt).
- `worktrees/<repo>-<hash>/pr-<N>/` — detached git worktree per PR.
- `data/sessions.json` — daemon sessions, now including `kind: "review"` and `review` metadata.

Gateway restart keeps sessions alive; daemon restart resumes review sessions from disk (metadata persists). `reviews.json` cache makes the tab render instantly after restart.

## Forge adapters (`src/forges.ts`)

One normalized PR shape across forges; segments and badges are computed locally from one per-repo list call.

| Forge | Transport | Auth | Thread replies | Resolve thread | Status here |
| --- | --- | --- | --- | --- | --- |
| GitHub | `gh` CLI (`gh pr list/view`, `gh api graphql`) | `gh auth` | Inline reply (`addPullRequestReviewThreadReply`) | Yes (`resolveReviewThread`) | Implemented, live-tested |
| Forgejo | REST API `/api/v1` (no client CLI needed) | Per-host access token | PR conversation comment (`issues/{n}/comments`) — Forgejo's API has no reply-to-comment field | No (API has none) | Implemented; live-tested against Forgejo 13.0.4 detection/degradation, needs a token |
| GitLab | `glab api` CLI | `glab auth` per host | Inline (`discussions/{id}/notes`) | Yes (`PUT discussions/{id}`) | Implemented; **untested** because `glab` is not installed on this machine |

Notes:

- **Detection** parses the `origin` remote (ssh, https, with embedded credentials stripped before storage/logging). `github.com` → GitHub; `gitlab` in host → GitLab; configured overrides (`config.types`) win; otherwise the host is probed once (`/api/v1/version` = Forgejo, `/api/v4/version` = GitLab) and cached. Local/non-forge repos are counted and skipped.
- **Forgejo** needs an access token per host (Settings → Reviews → Forgejo host + token; stored in `reviews.json`). `TAU_FORGEJO_TOKEN` is an env fallback for localhost/IP hosts. Forgejo list has no comment timestamps, so its adapter fetches comments per open PR (bounded) to compute new-activity badges.
- **GitLab** adapter is written against the documented REST API through `glab api`. It reports "glab not installed" safely when absent; verify it once `glab` is installed and logged in.
- **Failure states are per forge/host**: missing CLI/token/auth degrades only that forge's repos and shows a note in the Reviews footer and Settings. Repo-level failures (e.g. deleted remote repo) are captured in `errors`.
- Fork PRs: GitHub can push when `maintainerCanModify` is true (push target = fork URL); GitLab/Forgejo cross-project PRs are marked `canPushHead: false` and addressing keeps commits local.

## Repo discovery

`scanRepos()` walks configured review roots (default `~/git`, depth ≤ 4, skips `node_modules`/hidden dirs, stops at a repo root, max 500 repos) and detects each repo's forge. All supported repos under the roots are included; nothing needs to be added as a Project. Roots are edited in Settings → Reviews.

## PR list, segments, refresh, new activity

- One `listPrs` call per repo, concurrency 3 across repos, concurrency 3 per forge group for forge auth checks. `TTL` is 5 minutes: the client refreshes on Reviews tab open when stale, on manual refresh, and on pull-to-refresh. No background timer.
- Segments computed client-side: **Needs my review** (`reviewRequestedOfMe`), **My PRs** (`authorIsMe`, not already in needs), **Others** (other authors' PRs in repos whose owner matches your forge login — `ownerIsMe`; upstream clones you don't own are excluded). Others is collapsed by default and fetched with the same list call.
- **Unseen activity** uses watermarks `{seenHeadSha, seenCommentAt}`:
  - `headSha !== seenHeadSha` → *new commits*.
  - Latest comment/review by someone other than me newer than `seenCommentAt` → *new comments*.
  - First sight of a PR has no watermark, so no badge until you have opened it once; opening PR detail advances both watermarks (and returns what changed since the previous watermark). Force-pushes appear as new commits (indistinguishable at list level).
- WS event `reviews_changed` is broadcast after refresh, plan changes, sent actions, session start, worktree discard/cleanup; the client re-fetches the snapshot and open detail.

## Review run state (gateway-owned)

Every background action (Review, Plan/Regenerate, Apply) creates a persisted **run** in `reviews.json` (keyed by PR, up to 20 per PR), separate from the daemon session that executes it:

```
ReviewRun { id, repoPath, number, role: "review" | "plan" | "apply",
            headSha, baseRefName,
            state: preparing | running | waiting | done | error | stopped,
            sessionId?, sectionIds?,            // sectionIds for apply runs
            startedAt, finishedAt?, error?,
            summary?, findings?: [{title, severity, file?, line?, body?}],   // review only
            readAt?, resultChecked? }
```

- **preparing** is written *before* the slow worktree fetch/session create, so leaving/reloading the page, switching tabs, or a second tab still shows the run and cannot start a duplicate.
- The session daemon stays the execution authority. On `agent_settled` it POSTs `/api/reviews/internal/session-settled`; the gateway maps the status into the run and captures a fallback summary from the transcript if `submit_review` was not called.
- **Reconcile** (`getSnapshot`, `getPrDetail`): looks at daemon `/sessions`; maps persisted session status; marks orphaned `preparing` runs (created before this gateway process or older than 2 min) and `running` runs whose session is no longer streaming (past a 60s grace) as `error` ("interrupted…"), so crashes/restarts never leave a run blank or stuck.
- **Structured findings**: review sessions get only read-only tools (`list_review_threads`, `submit_review`). The review prompt ends by calling `submit_review(summary, findings[])`; findings are stored locally on the PR and never posted. If it was not called, the last assistant message becomes the summary excerpt.
- **Guards**: one active run/session per PR at a time. Starting Review while a run is active returns the existing run (idempotent) or 409 while preparing; plan/regenerate/apply are rejected while a review run is active and vice versa (shared worktree safety). The gateway also verifies the daemon created a real `kind:"review"` session and cleans up/errors if the daemon is an old build.
- **Staleness**: `run.headSha` is the commit actually checked out; `stale` = done run whose `headSha` differs from the current PR head. UI offers "Review new commits" while keeping the old findings labelled Outdated.
- **Read semantics**: opening PR detail marks the latest finished run read (`readAt`), and also PATCHes its session `read:true`; the session chat opening still marks it read too. The Reviews tab badge includes unread runs.
- **Session lifecycle**: auto-archive skips `kind:"review"` sessions; archiving/deleting a session leaves the run record (summary/findings) and its `headSha`; worktree cleanup protects PRs with active runs or streaming sessions.
- **Navigation restore**: the open PR and screen (`detail`/`plan`) persist in `localStorage` (`tau.reviewsLocation`); returning to the Reviews tab or reloading restores that screen and refreshes the detail in the background.
- **Plan / Apply are background too**: starting a plan or apply never opens chat. Planning switches to the Plan screen (the toggle interface is the interaction surface) with a `Planning…` spinner; toggles disable and Apply shows `Applying N sections` with spinner while addressing runs; completion updates section toggles (Applied/Failed notes), apply errors render a retryable status card, and the Plan screen is restored on return. Runs for roles `plan`/`apply` follow the same preparing → running → done/error lifecycle and reconciliation as reviews (`planRun`, `applyRun` on snapshot/detail).
- **PR list state** (server-provided via snapshot): `Review starting/running/waiting`, `Planning`, `Applying N sections` with spinner; `Review finished · N findings` (unread dot), `Review outdated · N findings`, `Reviewed · N findings`, `Review failed`, `Review stopped`, `Plan failed`, `Apply failed`; plan summary `Plan · X/Y applied` / `Plan applied · X/Y` / `Plan · new findings to address`. Priority: live session/running run > unread finished > failure/stale/reviewed, plus the plan summary chip when idle.
- **PR detail state card**: always shows the latest run on re-entry — active spinner + "Open session"; done with findings/summary, reviewed commit, stale warning, "Open session" (plus "Address findings" on your own PR when findings are not in the plan); failed/stopped with error + retry. The Review action adapts: `Review` → `Starting`/`Reviewing` (disabled) → `Review again` / `Review new commits` / `Retry review`. The main action on your own PR adapts: `Address feedback` → `Updating plan` → `Open plan`, or `Address new findings` when a completed non-stale review has findings not yet covered by the plan. `Address feedback` only appears when there is feedback to address: unresolved threads or comments/reviews from someone other than you (bot authors such as `copilot-pull-request-reviewer` and `*[bot]` are ignored), `changes_requested`, or findings from a completed review. On your own PR the Review button only appears once a review run exists (until then it is the primary action only when there is no feedback).

## PR detail

`GET /api/reviews/pr` fetches live PR metadata plus detail from the forge (threads, issue comments, review comments), then marks the PR seen. The response includes:

- `pr` (fresh normalized PR, including `review` state), `detail` (`threads`, `comments`), `delta` (new comments since previous watermark, `commitsChanged`, previous head SHA), `plan`, `review` (latest run, after being marked read), `worktree` status, `sent` log.
- Everything is local; nothing is posted to the forge when viewing.

## Worktrees (`src/worktrees.ts`)

- One detached worktree per PR: `~/.tau/worktrees/<basename>-<hash6>/pr-<N>`.
- `ensureWorktree`: serialized per repo; `git fetch origin <fetchRef>` (GitHub/Forgejo `refs/pull/N/head`, GitLab `refs/merge-requests/N/head`), best-effort base branch fetch; creates worktree at fetched head.
- Reuse rules: clean worktrees move to the latest PR head; worktrees with local edits or unpushed commits are **never** reset — sessions start on top and the UI shows `local changes`.
- Discard: `git worktree remove --force` + prune + index removal (explicit user action, confirms first).
- Cleanup: removes clean worktrees whose PR is not in the current open list; dirty worktrees are kept (`removed`/`kept` reported). Available from Settings and PR detail.
- Push (`pushWorktree`): `git push <target> HEAD:<headRefName>` with **no force**. Target is `origin` for same-repo PRs, the fork URL for pushable GitHub forks. Non-fast-forward is returned as a clear error telling the agent to pull the moved head; it never overwrites.
- Git identity and remote auth come from the user's git repo config and ssh/credential helper in the gateway environment.

## Sessions, prompts, and tools

Sessions created for a PR have `kind: "review"` and `review: { repoPath, number, role, repoDisplay, worktreePath, url }`; `cwd` is the worktree. They do not appear in Casual or Projects inboxes; they are listed on the PR detail and in the Reviews chat's PR context bar. Files sheet works in review chats through worktree-scoped file endpoints.

Actions (`POST /api/reviews/sessions`):

- **review**: new session, role `review`, seeded read-only review prompt (compare against `origin/<base>`, no writes, concise findings). It runs in the background: the UI stays on the PR (or list) with a spinner on the Review button and a "Review running" indicator; it does not open chat. When the run finishes, the PR row shows "Review finished" and the session row shows an unread dot until you open that session.
- **plan** / **regenerate**: continues the PR's existing plan session when present (else creates role `plan`), seeded prompt that reads feedback via `list_review_threads` and calls `submit_plan` once with all sections (title, summary, files, thread ids, draft reply). No code changes/posts until applied.
- **apply**: requires a plan with selected pending sections; runs in the background (Plan screen stays open, toggles disable, Apply shows a spinner). Sends the approved sections (ids, summaries, files, threads, reply text) to the plan session (or the PR's existing plan/apply session) with instructions to implement only those, commit, push (`push_pr_commits`), reply (`reply_to_review_thread`), and call `complete_plan_sections`.
- **Own-PR enforcement**: plan/regenerate/apply are rejected with `403` for PRs you do not author, and the write tool endpoints (plan submit, complete, reply, resolve, push) also require `authorIsMe`. Review sessions are read-only by prompt; the UI shows Review on others' PRs, and on your own PRs only once a review run exists.

Review-only Pi tools (registered only when `kind === "review"`, same `customTools` mechanism as `ask_user`):

| Tool | Endpoint | What it does |
| --- | --- | --- |
| `list_review_threads` | `GET /api/reviews/internal/threads` | Stable thread ids + bodies (review + plan/apply roles) |
| `submit_review` | `POST /api/reviews/internal/review-result` | Save summary + structured findings on the active run (review role only) |
| `submit_plan` | `POST /api/reviews/internal/plan` | Save structured plan sections (plan/apply roles) |
| `complete_plan_sections` | `POST /api/reviews/internal/complete` | Mark sections applied/failed with commit/error |
| `reply_to_review_thread` | `POST /api/reviews/internal/reply` | Post reply (inline GitHub/GitLab; PR comment on Forgejo) |
| `resolve_review_thread` | `POST /api/reviews/internal/resolve` | Resolve where supported (plan/apply roles) |
| `push_pr_commits` | `POST /api/reviews/internal/push` | Push worktree HEAD without force (plan/apply roles) |

Review-role sessions get only `list_review_threads` + `submit_review` (no write tools); plan/apply roles get the write tools. The daemon also notifies `POST /api/reviews/internal/session-settled` on `agent_settled`.

Every successful reply/resolve/push is recorded in the per-PR **sent log** (shown in PR detail).

## Plan artifact

Stored in `reviews.json` per PR key. Sections: `{id, title, summary, files, threads, reply, status: pending|applied|failed, selected, appliedAt?, commit?, error?}`.

- Toggling updates `selected` for pending sections (persisted server-side). Applied sections keep their commit and replies.
- Applying sends only selected pending sections; toggled-off sections stay in the plan for a later round. Regenerate replaces unapplied sections and preserves applied history.
- Draft reply text is part of the section and visible before applying; toggling a section approves both its change and its reply.
- The plan is local to the user: nothing is posted until apply runs.
- `plan.reviewRunId` records which completed review run on the current head the plan was generated from. A newer non-stale review with findings marks the plan as needing an update everywhere: the list shows `Plan · new findings to address`, detail offers `Address new findings`, the review card offers `Address findings`, and the Plan screen shows a regenerate banner (and turns the main footer action into `Address new findings` when nothing is pending). Regenerate keeps applied sections, replaces pending ones, and stamps the new review run.
- Edge cases: stale reviews (head moved) never prompt planning; failed/stopped reviews do not mark a plan outdated; clean reviews (no findings) do not require a plan update; plan runs absorb the latest completed review on the current head, skipping failed/stopped/stale runs.

## Approve & merge

PR detail shows capability-driven forge actions, not author-based guesses:

- **Approve** (someone else's open PR): `Approve PR` → `Approved` once your latest review is an approval. Own PRs and merged/closed PRs are blocked with a reason; already-approved shows a disabled `Approved` state.
- **Merge** (when the forge says you can): `Merge PR` with an allowed-method picker when the repo allows more than one (merge commit / squash / rebase). Draft, conflicting, unknown mergeability, blocked-by-protection, no-push-access, and already-merged/closed states show a disabled button with the reason.

Both actions confirm first, send `expectedHeadSha`, and are rejected server-side if:

- the PR head moved since the page loaded (`409`, "refresh and review the new commits"),
- another local run or streaming session is active for the PR (`409`),
- the forge says the action is not allowed (draft, conflicts, protection, permission, own-PR approval) (`403`/`409`),
- the requested merge method is not allowed (`400`).

Successful actions are recorded in the per-PR sent log; merge removes the PR from the open cache/list and detail shows `Merged`. Stale capability fields from an older cache are ignored by the gateway filter; detail always re-fetches the live PR.

Forge support:

- **GitHub**: approve via `gh pr review --approve`; merge via the pull merge API with `sha` + `merge_method`. Repo merge methods and push permission come from the repo API.
- **Forgejo**: approve via `POST .../pulls/{n}/reviews` (`APPROVED`); merge via `POST .../pulls/{n}/merge` (`Do`, `head_commit_id`). Approval state is now parsed from reviews; approve/merge endpoints still need live verification on the 13.0.4 instance.
- **GitLab**: approve via `POST .../merge_requests/{n}/approve`; merge via `PUT .../merge_requests/{n}/merge` with `sha` + `squash`. Still unverified without `glab`.

## HTTP API

| Method | Route | Purpose |
| --- | --- | --- |
| GET | `/api/reviews` | Snapshot (`prs` with unseen flags, `repos`, `forges`, `errors`, `updatedAt`, `refreshing`) + public config |
| POST | `/api/reviews/refresh` | Start a refresh (single-flight) and return current snapshot |
| PATCH | `/api/reviews/config` | Update roots, add/remove per-host token, set host→forge override |
| GET | `/api/reviews/pr?repoPath=&number=` | Live PR detail (marks seen) + plan, worktree, sent log, approve/merge capabilities |
| POST | `/api/reviews/approve` | Approve a PR (`repoPath`, `number`, `expectedHeadSha`) |
| POST | `/api/reviews/merge` | Merge a PR (`repoPath`, `number`, `expectedHeadSha`, optional `method: merge\|squash\|rebase`) |
| PATCH | `/api/reviews/plan` | Persist selected section ids |
| POST | `/api/reviews/sessions` | `{repoPath, number, action: review\|plan\|apply\|regenerate}` |
| GET | `/api/reviews/worktrees` | Worktree list with status |
| POST | `/api/reviews/worktrees/discard` | Remove one worktree |
| POST | `/api/reviews/worktrees/cleanup` | Remove clean worktrees for PRs no longer open |
| GET/PUT | `/api/reviews/worktree/files`, `/api/reviews/worktree/file` | Worktree-scoped file browsing/editing for review chats |
| internal | `/api/reviews/internal/{threads,plan,complete,reply,resolve,push}` | Called only by daemon review tools |

## Client UI

- Bottom nav / desktop rail: **Casual · Reviews · Projects · Settings**, Reviews badge = PRs in Needs my review or My PRs with unseen commits/comments.
- Reviews list: search, refresh, segmented rows (Needs my review / My PRs / Others collapsed), badges (new comments/commits, draft, review decision, checks), running session indicator, footer with per-forge problems and last update.
- PR detail (pushed): metadata, activity banner, adaptive actions (own PR: Open plan/Address feedback, plus Review once a review run exists; others: Review), approve/merge control with capability reason and merge-method picker, plan card, sessions linked to the PR, new-activity delta, worktree path/state with discard, sent log, forge link. Review starts in the background with a spinner instead of opening chat; plan/apply still open their session.
- Plan screen: toggle switches, linked thread/file tags, draft replies, applied/failed notes, selected summary, Apply button, Regenerate and Review again.
- Review chat: standard chat plus slim PR context bar (role, PR link, worktree) and Files access.
- Settings → Reviews: roots, forge statuses, Forgejo host/token form, worktree list + cleanup.

## Configuration

- Review roots and forge tokens: Settings UI, persisted in `~/.tau/reviews.json`; token values are write-only from the API (only host names are returned).
- `TAU_FORGEJO_TOKEN`: optional env fallback for localhost/IP Forgejo hosts when no per-host token is saved.
- `TAU_DATA_DIR`: moves all review state (`reviews.json`, `worktrees.json`, `worktrees/`).

## Limits & security

- No login: anyone on the LAN can open PRs, start sessions, and (after you configure forge auth) trigger pushes and replies. Keep tau on a trusted network. Status screens (Claude/Codex/ACP) show no auth per existing tau design.
- Only approval verdicts are posted (no Request changes / dismiss review yet); local review findings are never auto-posted.
- Merge/approve endpoints are unverified live on Forgejo 13.0.4 and GitLab (glab absent); GitHub was capability-checked against live PRs but no real merge was performed during implementation.
- Forgejo replies are top-level PR comments, not inline thread replies (API limitation in 13.0.4); thread resolving is unavailable there.
- GitLab adapter is unverified locally (`glab` absent).
- Review worktree file browsing writes into the worktree only; the main checkout is untouched.
- Worktrees are full checkouts; clean up closed PRs from Settings.
- `git` auth for push depends on the gateway/LaunchAgent environment having access to the user's ssh key/credential helper; verify on this machine when first pushing.

## Implementation checklist (design → shipped)

| Design part | Where | Status / verification |
| --- | --- | --- |
| Third tab `Casual · Reviews · Projects` + badge | `client/main.ts`, `views/reviews.ts`, `styles.css` | Done; UI verified mobile + desktop |
| Repo scan from roots, forge detection, degradation | `reviews.ts`, `forges.ts` | Done; live scan found 26 repos (15 GitHub, Forgejo + local) |
| Cross-forge PR list + segments (Others limited to owned repos) | `forges.ts`, `reviews.ts`, `views/reviews.ts` | Done; live 36 GitHub PRs, 9 own, Forgejo signed in; upstream-clone PRs excluded from Others |
| GitHub via gh (list/detail/threads/reply/resolve) | `forges.ts` | Done; live list + detail (16 threads, 63 comments) verified |
| Forgejo REST API (list/detail/comments/PR-comment reply, no resolve) | `forges.ts`, Settings token form | Done; detection + auth-needed state live; needs token to exercise data |
| GitLab via glab (list/detail/discussions/reply/resolve) | `forges.ts` | Implemented; untested (glab not installed) |
| New-activity watermarks + badges + delta | `reviews.ts` (`unseenFlags`), detail | Done; unit test + live open cleared unseen |
| Worktree per PR: fetch, reuse, protect local changes, discard, cleanup | `worktrees.ts` | Done; integration test incl. non-force rejection |
| Push to PR head (no force, fork target, clear rejection) | `worktrees.ts`, `reviews.ts` | Done; unit-tested push + rejection |
| Review session kind + metadata persisted | `daemon.ts` | Done; daemon restart test |
| Gateway-owned review runs (preparing/running/done/error, recovery, guards, staleness, read) | `reviews.ts`, `server.ts`, `daemon.ts` | Done; unit tests for view flags/results/settle; live UI verified via mocked session API |
| Structured findings (`submit_review`) + transcript fallback | `reviewTools.ts`, `reviews.ts`, `views/reviews.ts` | Done; not exercised with a live model run |
| PR list + detail review state card; adaptive Review button; background spinner | `views/reviews.ts`, `styles.css` | Done; Chromium verified finished/stale/error/preparing states, Planning/Applying list states and plan summary |
| Restore last PR screen on tab return/reload | `main.ts`, localStorage `tau.reviewsLocation` | Done; reload restore verified in Chromium |
| Plan artifact, toggles, draft replies, regenerate, keep toggled-off | `reviews.ts`, `views/reviews.ts` | Done; plan API/unit tested; UI toggle round-trip verified |
| Plan/Apply run in background via toggle interface (spinners, disabled toggles, status/errors, run records) | `reviews.ts`, `views/reviews.ts`, `main.ts`, `styles.css` | Done; Chromium verified planning→toggles→applying→applied flow with no chat opened |
| Plan-local / nothing posted before apply | prompt + apply prompt + sent log | Done |
| Address own-PRs only (UI + server + write endpoints) | `views/reviews.ts`, `reviews.ts` | Done; enforced with 403 |
| Sessions continue plan → apply; new review sessions per review | `reviews.ts` | Done |
| Files sheet in review chats | server worktree file routes, `main.ts`, `views/files.ts` | Done; typechecked |
| Settings: roots, forge statuses/tokens, worktrees/cleanup | `views/settings.ts` | Done; UI verified |
| Docs + mockups | `docs/reviews.md`, `design/reviews-mockup.html`, README, DESIGN, configuration docs | Done |
| Tests | `forges.test.ts`, `worktrees.test.ts`, `reviews.test.ts`, `daemon.test.ts` | 19 passing |

## Checks run

```bash
npm test        # 19 pass
npm run typecheck
npm run build
```

Plus manual live smoke: gateway+daemon on temp `TAU_DATA_DIR`, refresh from real `~/git` via `gh` (36 PRs, 26 repos, Forgejo signed in), PR detail fetch + seen watermark, UI screenshots for list/detail/plan/toggle/settings at mobile and desktop widths, and mocked review-state runs verified for list states, detail review card, stale/error/preparing states, and reload navigation restore.

Live end-to-end UX drive on `paradise-runner/playnice#3` (real model run): background Review produced 6 structured findings via `submit_review` (no chat opened, button became "Review again"); background Plan produced 5 concise sections from those findings; toggling 2 sections off persisted through a reload; background Apply implemented the 3 selected sections, pushed commit `8263779` to `origin/fix/session-ttl`, marked them Applied, left the 2 off sections pending, and made the review stale ("Review outdated · 6 findings" / "Review new commits"). UX fixes from the drive: collapsed long plan summary/reply text behind "Show full text", collapsed review findings beyond 3 behind "Show N more findings", all-applied / nothing-selected footer states, clear stale notices on toggle/back, refresh detail on WS reconnect + before showing start errors, and sync Reviews detail when returning from chat. Mobile 390px overflow checks passed on list/detail/plan.
