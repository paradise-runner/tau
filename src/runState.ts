export type RunState = "preparing" | "running" | "waiting" | "done" | "error" | "stopped";

export type RunDisplay = "idle" | "working" | "waiting" | "error" | "stopped" | "unread" | "done";

export interface RunStatusFields {
  state?: RunState;
  status?: RunState;
  isStreaming?: boolean;
  finishedAt?: number;
  readAt?: number;
}

// Sessions persist `status`; review runs persist `state`.
function stateOf(run: { state?: RunState; status?: RunState }): RunState | undefined {
  return run.state ?? run.status;
}

/** A run is active while streaming or still in its preparing/running/waiting lifecycle. */
export function isRunActive(run: { state?: RunState; status?: RunState; isStreaming?: boolean } | undefined): boolean {
  if (run === undefined) return false;
  const state = stateOf(run);
  return run.isStreaming === true || state === "preparing" || state === "running" || state === "waiting";
}

/** Settled and not viewed yet. */
export function isUnread(run: { finishedAt?: number; readAt?: number } | undefined): boolean {
  return run !== undefined && run.finishedAt !== undefined && run.finishedAt > (run.readAt ?? 0);
}

/** Single classification for session badges, review runs and unread dots. */
export function runDisplay(run: RunStatusFields): RunDisplay {
  const state = stateOf(run);
  if (run.isStreaming === true || state === "preparing" || state === "running") return "working";
  if (state === "waiting") return "waiting";
  if (state === "error") return "error";
  if (state === "stopped") return "stopped";
  if (state === "done") return isUnread(run) ? "unread" : "done";
  return "idle";
}
