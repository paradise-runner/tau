import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { ReviewSessionMeta } from "./reviews.ts";

function gatewayBase(): string {
  return `http://127.0.0.1:${process.env["TAU_PORT"] ?? 8604}`;
}

async function call(path: string, body?: unknown): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetch(`${gatewayBase()}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: body === undefined ? {} : { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new Error("tau gateway is not reachable; review tools need the web process.");
  }
  const parsed = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    throw new Error(typeof parsed["error"] === "string" ? parsed["error"] : `Request failed (${response.status})`);
  }
  return parsed;
}

function text(value: unknown): { content: Array<{ type: "text"; text: string }>; details: unknown } {
  return {
    content: [{ type: "text" as const, text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }],
    details: value,
  };
}

/** Tools registered only on review-kind sessions. Review sessions are read-only; plan/apply roles get write tools. */
export function createReviewTools(meta: ReviewSessionMeta, sessionId: string | (() => string)) {
  const currentSessionId = typeof sessionId === "string" ? () => sessionId : sessionId;
  const base = { repoPath: meta.repoPath, number: meta.number };
  const ListParams = Type.Object({});
  const listThreadsTool = defineTool<typeof ListParams, unknown>({
    name: "list_review_threads",
    label: "List review threads",
    description: "List unresolved review threads and inline comments on this PR with stable thread ids.",
    parameters: ListParams,
    async execute() {
      const result = await call(`/api/reviews/internal/threads?repoPath=${encodeURIComponent(meta.repoPath)}&number=${meta.number}`);
      return text({ threads: result["threads"] ?? [], commentsCount: result["commentsCount"] ?? 0 });
    },
  });

  if (meta.role === "review") {
    const SubmitReviewParams = Type.Object({
      summary: Type.Optional(Type.String({ description: "1-2 sentence overall assessment" })),
      findings: Type.Optional(
        Type.Array(
          Type.Object({
            title: Type.String({ description: "Short finding title" }),
            severity: Type.String({ description: 'One of "blocker", "major", "minor", "nit"' }),
            file: Type.Optional(Type.String({ description: "File path" })),
            line: Type.Optional(Type.Number({ description: "Line number" })),
            body: Type.Optional(Type.String({ description: "Problem and suggested fix" })),
          }),
          { maxItems: 50 },
        ),
      ),
    });
    const submitReviewTool = defineTool<typeof SubmitReviewParams, unknown>({
      name: "submit_review",
      label: "Submit review",
      description: "Save review findings locally on the PR (never posted to the forge). Call once when the review is done.",
      parameters: SubmitReviewParams,
      async execute(_toolCallId, params) {
        const result = await call("/api/reviews/internal/review-result", {
          ...base,
          sessionId: currentSessionId(),
          summary: params.summary,
          findings: params.findings ?? [],
        });
        return text(result);
      },
    });
    return [listThreadsTool, submitReviewTool];
  }

  const SubmitPlanParams = Type.Object({
    sections: Type.Array(
      Type.Object({
        title: Type.String({ description: "Short imperative section name" }),
        summary: Type.String({ description: "What will change and why" }),
        files: Type.Optional(Type.Array(Type.String(), { description: "Likely touched file paths" })),
        threads: Type.Optional(Type.Array(Type.String(), { description: "Thread ids this section addresses" })),
        reply: Type.Optional(Type.String({ description: "Exact reply text to post on those threads when applied" })),
      }),
      { minItems: 1, maxItems: 20 },
    ),
  });
  const CompleteParams = Type.Object({
    sections: Type.Array(
      Type.Object({
        id: Type.String(),
        status: Type.Union([Type.Literal("applied"), Type.Literal("failed")]),
        commit: Type.Optional(Type.String()),
        error: Type.Optional(Type.String()),
      }),
      { minItems: 1 },
    ),
  });
  const ReplyParams = Type.Object({
    threadId: Type.String({ description: "Thread id from list_review_threads" }),
    body: Type.String({ description: "Reply text to post" }),
  });
  const ResolveParams = Type.Object({
    threadId: Type.String({ description: "Thread id from list_review_threads" }),
  });
  const PushParams = Type.Object({});

  return [
    listThreadsTool,
    defineTool<typeof SubmitPlanParams, unknown>({
      name: "submit_plan",
      label: "Submit plan",
      description: "Save the structured address plan for this PR (local to tau; nothing is posted). Call once with all sections.",
      parameters: SubmitPlanParams,
      async execute(_toolCallId, params) {
        const result = await call("/api/reviews/internal/plan", { ...base, sessionId: currentSessionId(), sections: params.sections });
        return text(result);
      },
    }),
    defineTool<typeof CompleteParams, unknown>({
      name: "complete_plan_sections",
      label: "Complete plan sections",
      description: "Mark applied plan sections as done or failed after implementing, pushing and replying.",
      parameters: CompleteParams,
      async execute(_toolCallId, params) {
        const result = await call("/api/reviews/internal/complete", { ...base, sections: params.sections });
        return text(result);
      },
    }),
    defineTool<typeof ReplyParams, unknown>({
      name: "reply_to_review_thread",
      label: "Reply to review thread",
      description: "Post a reply on a PR review thread. GitHub/GitLab reply inline; Forgejo posts a PR conversation comment.",
      parameters: ReplyParams,
      async execute(_toolCallId, params) {
        const result = await call("/api/reviews/internal/reply", { ...base, threadId: params.threadId, body: params.body });
        return text(result);
      },
    }),
    defineTool<typeof ResolveParams, unknown>({
      name: "resolve_review_thread",
      label: "Resolve review thread",
      description: "Resolve a PR review thread where the forge supports it. Only resolve threads you were asked to.",
      parameters: ResolveParams,
      async execute(_toolCallId, params) {
        const result = await call("/api/reviews/internal/resolve", { ...base, threadId: params.threadId });
        return text(result);
      },
    }),
    defineTool<typeof PushParams, unknown>({
      name: "push_pr_commits",
      label: "Push PR commits",
      description: "Push the worktree's HEAD to the PR head branch. Never force-pushes; fails if the remote moved.",
      parameters: PushParams,
      async execute() {
        const result = await call("/api/reviews/internal/push", base);
        if (result["ok"] !== true) throw new Error(String(result["error"] ?? "Push failed."));
        return text(result);
      },
    }),
  ];
}
